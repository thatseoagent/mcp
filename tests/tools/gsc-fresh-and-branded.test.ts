import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { handler as searchAnalytics, metadata as searchAnalyticsMetadata, schema } from "@/tools/gsc-search-analytics";
import { handler as brandedSplit, metadata as brandedMetadata } from "@/tools/gsc-branded-split";
import { fakeGoogleReader } from "@/lib/google/fake-reader";
import { UpstreamApiError } from "@/lib/upstream-api-error";
import { pacificToday } from "@/lib/google/gsc-dates";
import { resetPersistence } from "@/lib/db/runtime";
import { resetAllSingleFlightCaches } from "@/lib/single-flight";
import type { SearchAnalyticsQuery, SearchAnalyticsResult, SearchAnalyticsRow } from "@/lib/google/reader";

beforeEach(() => {
  resetAllSingleFlightCaches();
});

afterEach(() => {
  resetPersistence();
  vi.restoreAllMocks();
});

const textOf = (result: { content: Array<{ text: string }> }): string =>
  result.content.map((part) => part.text).join("\n");

const args = {
  force_refresh: undefined,
  siteUrl: "example.com",
  dimensions: undefined,
  startDate: undefined,
  endDate: undefined,
  days: undefined,
  type: undefined,
  scope: undefined,
  countries: undefined,
  devices: undefined,
  rowLimit: undefined,
  freshData: undefined,
};

function day(date: string, clicks: number): SearchAnalyticsRow {
  return { keys: [date], clicks, impressions: clicks * 10, ctr: 0.1, position: 4 };
}

/** Records which method was called and with what, answering fresh reads with `fresh`. */
function recordingReader(fresh: SearchAnalyticsResult) {
  const finished: SearchAnalyticsQuery[] = [];
  const withMetadata: SearchAnalyticsQuery[] = [];
  const reader = fakeGoogleReader({
    searchConsole: {
      searchAnalytics: async (query) => {
        finished.push(query);
        return [day("2026-09-01", 5)];
      },
      searchAnalyticsWithMetadata: async (query) => {
        withMetadata.push(query);
        return fresh;
      },
    },
  });
  return { reader, finished, withMetadata };
}

describe("gsc_search_analytics with freshData", () => {
  it("sends exactly the old request when fresh data is not asked for", async () => {
    const { reader, finished, withMetadata } = recordingReader({ rows: [] });
    const text = textOf(await searchAnalytics(args, reader));

    expect(withMetadata).toHaveLength(0);
    expect(finished[0]).not.toHaveProperty("dataState");
    expect(text).not.toContain("Data: fresh");
    expect(text).toContain("data lags by two to");
  });

  it("asks for the `all` data state and ends the default window today, Pacific", async () => {
    const { reader, withMetadata } = recordingReader({ rows: [day("2026-09-20", 3)] });
    const text = textOf(await searchAnalytics({ ...args, freshData: true }, reader));

    expect(withMetadata[0].dataState).toBe("all");
    expect(withMetadata[0].endDate).toBe(pacificToday());
    expect(text).toContain("Data: fresh — includes days Google is still collecting");
    expect(text).toContain("today in Pacific Time");
  });

  it("names the partial days Google reported and marks their rows", async () => {
    const { reader } = recordingReader({
      rows: [day("2026-09-21", 40), day("2026-09-22", 38), day("2026-09-23", 12)],
      firstIncompleteDate: "2026-09-23",
    });
    const text = textOf(
      await searchAnalytics(
        { ...args, freshData: true, dimensions: ["date"], startDate: "2026-09-21", endDate: "2026-09-23" },
        reader,
      ),
    );

    expect(text).toContain("Partial: 2026-09-23 to 2026-09-23");
    expect(text).toContain("will still rise");
    expect(text).toContain("2026-09-23 — 12 / 120 / 10.00% / 4.0 — partial");
    expect(text).not.toContain("2026-09-22 — 38 / 380 / 10.00% / 4.0 — partial");
  });

  it("does not read Google's silence as an all-clear when the rows are not grouped by date", async () => {
    const { reader } = recordingReader({ rows: [{ clicks: 9, impressions: 90, ctr: 0.1, position: 3 }] });
    const text = textOf(await searchAnalytics({ ...args, freshData: true }, reader));

    expect(text).toContain("Partial: not stated");
    expect(text).toContain("add `date` to the dimensions");
  });

  it("says so when grouped by date and Google reported no partial day", async () => {
    const { reader } = recordingReader({ rows: [day("2026-09-01", 4)] });
    const text = textOf(await searchAnalytics({ ...args, freshData: true, dimensions: ["date"] }, reader));
    expect(text).toContain("Partial: none");
  });

  it("leaves the hour dimension to gsc_hourly_performance and says why", () => {
    expect(schema.dimensions.safeParse(["hour"]).success).toBe(false);
    expect(schema.dimensions.description).toContain("gsc_hourly_performance");
    expect(searchAnalyticsMetadata.description).toContain("freshData");
  });
});

describe("gsc_branded_split says whose split it is", () => {
  const window = { force_refresh: undefined, siteUrl: "example.com", startDate: undefined, endDate: undefined, days: undefined };

  /** A reader whose property Google has not classified: no rows for the dimension. */
  const unclassified = () =>
    fakeGoogleReader({
      searchConsole: {
        searchAnalytics: async (query: SearchAnalyticsQuery) =>
          query.dimensions?.includes("brandedClassification")
            ? []
            : [
                { keys: ["example shop"], clicks: 300, impressions: 500, ctr: 0.6, position: 1.1 },
                { keys: ["seo tool"], clicks: 20, impressions: 4000, ctr: 0.005, position: 9 },
              ],
      },
    });

  it("asks Google for its own classification, grouped by the dimension", async () => {
    const asked: SearchAnalyticsQuery[] = [];
    const google = fakeGoogleReader({
      searchConsole: {
        searchAnalytics: async (query: SearchAnalyticsQuery) => {
          asked.push(query);
          return [];
        },
      },
    });

    await brandedSplit({ ...window, brandTerms: ["example"] }, google);

    expect(asked[0].dimensions).toEqual(["brandedClassification"]);
    // And only falls back to the queries when Google had nothing.
    expect(asked[1].dimensions).toEqual(["query"]);
  });

  it("uses Google's split when the property has it, and says so", async () => {
    const text = textOf(await brandedSplit({ ...window, brandTerms: ["example"] }, fakeGoogleReader()));

    expect(text).toContain("Google's own branded-query classification");
    expect(text).toContain("Branded: 310 clicks");
    expect(text).toContain("Unbranded: 184 clicks");
    expect(text).toContain("The brand terms given were not needed");
    expect(text).not.toContain("this server's approximation");
  });

  it("needs no brand terms when Google has classified the property", async () => {
    const text = textOf(await brandedSplit({ ...window, brandTerms: undefined }, fakeGoogleReader()));

    expect(text).toContain("=== SPLIT ===");
    expect(text).not.toContain("nothing to split on");
  });

  it("says when the window starts before Google classified anything", async () => {
    const text = textOf(
      await brandedSplit(
        { ...window, startDate: "2026-01-01", endDate: "2026-03-31", brandTerms: undefined },
        fakeGoogleReader(),
      ),
    );

    expect(text).toContain("from 2026-02-21 on, so the days before it");
  });

  it("falls back to the brand terms, and names why, when Google has no classification", async () => {
    const text = textOf(await brandedSplit({ ...window, brandTerms: ["example"] }, unclassified()));

    expect(text).toContain("this server's approximation");
    expect(text).toContain("Google's branded classification gave nothing");
    expect(text).toContain("Branded: 300 clicks");
    expect(text).toContain("Counted as branded, for example: example shop");
  });

  it("falls back too when Google rejects the classification for this property", async () => {
    // A URL-path or subdomain property never gets the classification; a 400 for
    // it means the same as no rows.
    const google = fakeGoogleReader({
      searchConsole: {
        searchAnalytics: async (query: SearchAnalyticsQuery) => {
          if (query.dimensions?.includes("brandedClassification")) {
            throw new UpstreamApiError("Google Search Console", 400);
          }
          return [{ keys: ["example shop"], clicks: 300, impressions: 500, ctr: 0.6, position: 1.1 }];
        },
      },
    });

    const text = textOf(await brandedSplit({ ...window, brandTerms: ["example"] }, google));

    expect(text).toContain("this server's approximation");
    expect(text).toContain("Branded: 300 clicks");
  });

  it("does not fall back from a refusal, which stands", async () => {
    const google = fakeGoogleReader({
      searchConsole: {
        searchAnalytics: async () => {
          throw new UpstreamApiError("Google Search Console", 429);
        },
      },
    });

    await expect(brandedSplit({ ...window, brandTerms: ["example"] }, google)).rejects.toBeInstanceOf(
      UpstreamApiError,
    );
  });

  it("refuses to guess the brand when neither is available, without reading the queries", async () => {
    const asked: SearchAnalyticsQuery[] = [];
    const google = fakeGoogleReader({
      searchConsole: {
        searchAnalytics: async (query: SearchAnalyticsQuery) => {
          asked.push(query);
          return [];
        },
      },
    });

    const text = textOf(await brandedSplit({ ...window, brandTerms: [] }, google));

    expect(text).toContain("nothing to split on");
    // Nothing to match them against, so they are not asked for.
    expect(asked.map((query) => query.dimensions)).toEqual([["brandedClassification"]]);
  });

  it("describes both methods", () => {
    expect(brandedMetadata.description).toContain("Google's own branded-query classification");
    expect(brandedMetadata.description).toContain("falls back to matching the brand terms");
  });
});
