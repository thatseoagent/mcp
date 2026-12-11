import { describe, it, expect, afterEach, vi } from "vitest";
import { handler as runSiteAudit } from "@/tools/run-site-audit";
import { handler as metricTrend } from "@/tools/seo-metric-trend";
import { fakeGoogleReader } from "@/lib/google/fake-reader";
import { findSite, listSites } from "@/lib/sites";
import { readSeries, readMonths } from "@/lib/metric-history";
import { listRefreshes } from "@/lib/site-refresh";
import { database, resetPersistence } from "@/lib/db/runtime";
import { siteMetricHistory } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { DB_PATH_VARIABLE } from "@/lib/db/database";
import { MissingConfigError } from "@/lib/required-config";
import { useTempDatabase } from "@tests/helpers/temp-database";
import { serve } from "@tests/helpers/serve";

const originalFetch = globalThis.fetch;
let temp: ReturnType<typeof useTempDatabase> | null = null;

/** The public-surface half of the audit reaches the site over HTTP. */
function servePublicSurface(): void {
  serve({
    "example.com/robots.txt": { status: 404, body: "" },
    "https://example.com/": {
      headers: { "content-type": "text/html", "x-frame-options": "DENY" },
      body: "<html><head><title>Example</title></head><body></body></html>",
    },
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  temp?.dispose();
  temp = null;
  delete process.env[DB_PATH_VARIABLE];
  resetPersistence();
  vi.restoreAllMocks();
});

const textOf = (result: { content: Array<{ text: string }> }): string =>
  result.content.map((part) => part.text).join("\n");

const audit = (
  args: Partial<{ domain: string; ga4PropertyId: string; days: number }> = {},
  google = fakeGoogleReader(),
) =>
  runSiteAudit(
    {
      force_refresh: undefined,
      domain: "example.com",
      ga4PropertyId: undefined,
      days: undefined,
      ...args,
    },
    google,
  );

describe("run_site_audit with Property Access", () => {
  it("registers the Site and produces the Full Report", async () => {
    temp = useTempDatabase();
    servePublicSurface();

    const text = textOf(await audit());

    expect(listSites().map((site) => site.domain)).toEqual(["example.com"]);
    expect(text).toContain("=== SITE AUDIT ===");
    expect(text).toContain("Included: Search Console — sc-domain:example.com");
    expect(text).toContain("=== SEARCH CONSOLE ===");
    expect(text).toContain("=== PUBLIC SURFACE ===");
  });

  it("reads Analytics over the same dates as Search Console", async () => {
    // It was `28daysAgo` to yesterday, three days off the Search Console window.
    temp = useTempDatabase();
    servePublicSurface();
    const ranges: unknown[] = [];
    const google = fakeGoogleReader({
      analytics: {
        runReport: async (query) => {
          ranges.push(query.dateRanges[0]);
          return { rows: [], rowCount: 0 };
        },
      },
    });

    const text = textOf(await audit({ ga4PropertyId: "123456789" }, google));
    const window = /Window: (\S+) to (\S+)/.exec(text)!;

    expect(text).toContain("Report: full");
    expect(ranges[0]).toEqual({ startDate: window[1], endDate: window[2] });
  });

  it("does not compare a run with one over a different number of days", async () => {
    temp = useTempDatabase();
    servePublicSurface();

    await audit({ days: 7 });
    const second = textOf(await audit());

    expect(second).not.toContain("Search clicks:");
  });

  it("records the run's numbers so the next one can be compared against it", async () => {
    temp = useTempDatabase();
    servePublicSurface();

    await audit();
    const site = findSite("example.com")!;

    expect(readSeries(site.id, "gsc.clicks")).toHaveLength(1);
    expect(readSeries(site.id, "gsc.clicks")[0].value).toBe(494);
  });

  it("accumulates readings across runs rather than replacing them", async () => {
    temp = useTempDatabase();
    servePublicSurface();

    await audit();
    await audit();
    const site = findSite("example.com")!;

    // Two refreshes, so two rows: the idempotence key is `(refresh_id, metric)`,
    // which corrects a re-run of *one* refresh without collapsing history.
    expect(listRefreshes(site.id)).toHaveLength(2);
    expect(readSeries(site.id, "gsc.clicks")).toHaveLength(2);
  });

  it("shows movement once there is something to compare against", async () => {
    temp = useTempDatabase();
    servePublicSurface();

    const first = textOf(await audit());
    expect(first).toContain("Nothing to compare against yet");

    const google = fakeGoogleReader({
      searchConsole: {
        searchAnalytics: async () => [{ clicks: 410, impressions: 700, ctr: 0.58, position: 1.1 }],
      },
    });
    const second = textOf(await audit({}, google));

    // With the value and the moment it was compared with, so the line can be
    // checked against the run it came from.
    expect(second).toMatch(/Search clicks: 410 \(-84\.00 vs 494 on \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC, worse\)/);
  });

  it("names a metric measured for the first time instead of calling it flat", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    await audit();
    const site = findSite("example.com")!;
    // An earlier run that read Search Console but not the home page's scores.
    for (const metric of ["geo.score", "eeat.score", "security.score"]) {
      for (const row of readSeries(site.id, metric)) {
        database()!.delete(siteMetricHistory).where(eq(siteMetricHistory.id, row.id)).run();
      }
    }

    const text = textOf(await audit());

    expect(text).toContain("First reading over this window, nothing to compare yet: Security header score");
    expect(text).not.toContain("Security header score: ");
  });

  it("records an unanswered section as unmeasured rather than as zero", async () => {
    // A timed-out section stored as 0 is an invented collapse, and the trend
    // built on it shows a cliff that never happened.
    temp = useTempDatabase();
    servePublicSurface();
    const google = fakeGoogleReader({ searchConsole: { searchAnalytics: async () => [] } });

    const text = textOf(await audit({}, google));
    const site = findSite("example.com")!;

    expect(text).toContain("No search data in this window");
    expect(readSeries(site.id, "gsc.clicks")[0].value).toBeNull();
  });

  it("builds the monthly rollup as it goes", async () => {
    temp = useTempDatabase();
    servePublicSurface();

    await audit();
    const site = findSite("example.com")!;
    const months = readMonths(site.id);

    expect(months).toHaveLength(1);
    expect(months[0].readings).toBe(1);
    expect(months[0].metrics["gsc.clicks"].last).toBe(494);
  });

  it("says Analytics was not run rather than reporting zero sessions", async () => {
    // GA4 has no identifier carrying a domain, so it genuinely cannot be
    // inferred — which is different from being unavailable.
    temp = useTempDatabase();
    servePublicSurface();

    const text = textOf(await audit());

    expect(text).toContain("Not included: Analytics — no GA4 property is linked");
    expect(text).toContain("cannot be guessed");
    expect(text).toContain("Report: basic");
    expect(text).not.toContain("Sessions: 0");
  });

  it("reads Analytics when a property is named, and remembers it", async () => {
    temp = useTempDatabase();
    servePublicSurface();

    await audit({ ga4PropertyId: "properties/123456789" });

    expect(findSite("example.com")?.ga4PropertyId).toBe("properties/123456789");
    const site = findSite("example.com")!;
    expect(readSeries(site.id, "ga4.sessions")).toHaveLength(1);
  });

  it("records sessions as unmeasured when GA4 reports no total, rather than as zero", async () => {
    // The total used to be read off a report that never asked for one, so every
    // run stored a site with no visits.
    temp = useTempDatabase();
    servePublicSurface();
    const google = fakeGoogleReader({
      analytics: {
        runReport: async () => ({
          dimensionHeaders: [{ name: "sessionSource" }, { name: "sessionMedium" }],
          metricHeaders: [{ name: "sessions" }],
          rows: [{ dimensionValues: [{ value: "chatgpt.com" }, { value: "ai-assistant" }], metricValues: [{ value: "12" }] }],
          rowCount: 1,
        }),
      },
    });

    const text = textOf(await audit({ ga4PropertyId: "properties/123456789" }, google));
    const site = findSite("example.com")!;

    expect(text).toContain("Sessions: not measured");
    expect(text).toContain("From AI assistants: 12");
    expect(readSeries(site.id, "ga4.sessions")[0].value).toBeNull();
    expect(readSeries(site.id, "ga4.aiSessions")[0].value).toBe(12);
  });
});

describe("run_site_audit with less access", () => {
  // ADR-0007: missing access is not a failure. The audit runs what it can and
  // says, section by section, what it left out and why.

  it("runs the public surface alone without the Google login, and says why the rest is missing", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    const google = fakeGoogleReader({
      searchConsole: {
        listProperties: async () => {
          throw new MissingConfigError({
            variable: "GOOGLE_LOGIN",
            purpose: "read Search Console and Analytics",
            howToGet: "Run pnpm mcp-auth.",
          });
        },
      },
    });

    const text = textOf(await audit({}, google));

    expect(text).toContain("Report: basic");
    expect(text).toContain("Not included: Search Console — GOOGLE_LOGIN is not set");
    expect(text).toContain("Not included: Analytics — GOOGLE_LOGIN is not set");
    expect(text).toContain("Included: Public surface");
    expect(text).toContain("Security headers:");
    expect(text).not.toContain("=== SEARCH CONSOLE ===");
  });

  it("runs the public surface alone without Property Access", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    const google = fakeGoogleReader({ searchConsole: { listProperties: async () => [] } });

    const text = textOf(await audit({}, google));
    const site = findSite("example.com")!;

    expect(text).toContain("Not included: Search Console");
    expect(text).toContain("=== PUBLIC SURFACE ===");
    // Not run is not recorded: no row, rather than a row saying it could not answer.
    expect(readSeries(site.id, "gsc.clicks")).toHaveLength(0);
    expect(readSeries(site.id, "security.score")).toHaveLength(1);
    expect(listRefreshes(site.id)[0].status).toBe("done");
  });

  it("names an unverified property with the sentence for that case", async () => {
    temp = useTempDatabase();
    serve({ "unverified.example.net/robots.txt": { status: 404, body: "" } });

    const text = textOf(await audit({ domain: "unverified.example.net" }));

    expect(text).toContain("Not included: Search Console");
    expect(text).toContain("not verified");
  });

  it("reports a section Google failed on, and keeps the rest of the report", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    const google = fakeGoogleReader({
      searchConsole: {
        searchAnalytics: async () => {
          throw new Error("Google fell over");
        },
      },
    });

    const text = textOf(await audit({}, google));
    const site = findSite("example.com")!;

    expect(text).toContain("Search Console could not be read on this run");
    expect(text).toContain("=== PUBLIC SURFACE ===");
    expect(readSeries(site.id, "gsc.clicks")[0].value).toBeNull();
    expect(listRefreshes(site.id)[0].status).toBe("done");
  });

  it("still reports without a database, and says the run was not recorded", async () => {
    process.env[DB_PATH_VARIABLE] = "off";
    resetPersistence();
    servePublicSurface();

    const text = textOf(await audit());

    expect(text).toContain("=== SITE AUDIT ===");
    expect(text).toContain("Not recorded:");
  });
});

describe("seo_metric_trend", () => {
  const trend = (args: Partial<{ domain: string; metric: string; months: boolean }> = {}) =>
    metricTrend({
      domain: "example.com",
      metric: undefined,
      months: undefined,
      ...args,
    });

  it("shows the series and its movement", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    await audit();
    await audit(
      {},
      fakeGoogleReader({
        searchConsole: {
          searchAnalytics: async () => [{ clicks: 200, impressions: 400, ctr: 0.5, position: 2 }],
        },
      }),
    );

    const text = textOf(await trend({ metric: "gsc.clicks" }));

    expect(text).toContain("=== Search clicks (gsc.clicks) ===");
    expect(text).toContain("Latest: 200");
    expect(text).toContain("worse");
  });

  it("dates each run to the minute and says a repeated value is not a duplicate", async () => {
    // Read as one run recorded three times: three audits on one day, same value,
    // each dated only to the day.
    temp = useTempDatabase();
    servePublicSurface();
    await audit();
    await audit();

    const text = textOf(await trend({ metric: "gsc.clicks" }));

    expect(text).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC — 494/);
    expect(text).toContain("Repeated values are separate audit runs");
  });

  it("does not explain repeats when the value moved", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    await audit();
    await audit(
      {},
      fakeGoogleReader({
        searchConsole: {
          searchAnalytics: async () => [{ clicks: 200, impressions: 400, ctr: 0.5, position: 2 }],
        },
      }),
    );

    expect(textOf(await trend({ metric: "gsc.clicks" }))).not.toContain("Repeated values");
  });

  it("reads a falling average position as an improvement", async () => {
    // The one metric where a bare arrow lies: a *rising* average position is a
    // site moving down the results page, so the direction has to be stated.
    temp = useTempDatabase();
    servePublicSurface();
    await audit();
    await audit(
      {},
      fakeGoogleReader({
        searchConsole: {
          searchAnalytics: async () => [{ clicks: 310, impressions: 520, ctr: 0.596, position: 5 }],
        },
      }),
    );

    const text = textOf(await trend({ metric: "gsc.position" }));

    expect(text).toContain("Lower is better for this one");
    expect(text).toContain("better");
  });

  it("reads the monthly rollups back", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    await audit();

    const text = textOf(await trend({ months: true }));

    expect(text).toContain("=== BY MONTH (1) ===");
    expect(text).toContain("built from 1 run(s)");
  });

  it("tells an Operator with one run that the comparison starts with the second", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    await audit();

    const text = textOf(await trend({ metric: "gsc.clicks" }));

    expect(text).toContain("first one that answered");
  });

  it("keeps 'not registered' apart from 'no history'", async () => {
    // The fixes differ: one is a Tool call away, the other is time.
    temp = useTempDatabase();

    await expect(trend({ domain: "never-seen.example" })).rejects.toThrow(
      /is not a registered Site/,
    );
  });

  it("refuses a metric key it does not record", async () => {
    temp = useTempDatabase();
    servePublicSurface();
    await audit();

    await expect(trend({ metric: "invented.metric" })).rejects.toThrow(/Known keys/);
  });
});
