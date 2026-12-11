import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { handler as searchAnalytics } from "@/tools/gsc-search-analytics";
import { handler as aiPerformance, metadata as aiMetadata } from "@/tools/gsc-ai-performance";
import { handler as platformPerformance } from "@/tools/gsc-platform-performance";
import { handler as multimodal } from "@/tools/gsc-multimodal-performance";
import { handler as listSitemaps } from "@/tools/gsc-list-sitemaps";
import { handler as indexCoverage } from "@/tools/gsc-index-coverage-analysis";
import { fakeGoogleReader, FAKE_GSC_PROPERTIES } from "@/lib/google/fake-reader";
import { isPlatformProperty, matchSiteUrl, alternateProperty, isFormattedSiteUrl } from "@/lib/google/property";
import { InvalidInputError } from "@/lib/invalid-input-error";
import { resetPersistence } from "@/lib/db/runtime";
import { resetAllSingleFlightCaches } from "@/lib/single-flight";
import type { SearchAnalyticsQuery, SearchAnalyticsRow } from "@/lib/google/reader";

/**
 * What the Search Console API added in late 2026: the generative AI scope, the
 * multimodal search type, filter lists and Platform Properties.
 */

beforeEach(() => {
  resetAllSingleFlightCaches();
});

afterEach(() => {
  resetPersistence();
  vi.restoreAllMocks();
});

const textOf = (result: { content: Array<{ text: string }> }): string =>
  result.content.map((part) => part.text).join("\n");

const window = { force_refresh: undefined, siteUrl: "example.com", startDate: undefined, endDate: undefined, days: undefined };

function row(keys: string[], clicks: number, impressions: number, position?: number): SearchAnalyticsRow {
  const base = { keys, clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0 };
  return (position === undefined ? base : { ...base, position }) as SearchAnalyticsRow;
}

/** A reader that records every query and answers through `answer`. */
function recording(answer: (query: SearchAnalyticsQuery) => SearchAnalyticsRow[]) {
  const asked: SearchAnalyticsQuery[] = [];
  const google = fakeGoogleReader({
    searchConsole: {
      searchAnalytics: async (query: SearchAnalyticsQuery) => {
        asked.push(query);
        return answer(query);
      },
    },
  });
  return { asked, google };
}

describe("Platform Properties are not websites", () => {
  const tiktok = "sc-creator-profile:tiktok.com/user/example";

  it("are recognised by their prefix and accepted as identifiers", () => {
    expect(isPlatformProperty(tiktok)).toBe(true);
    expect(isPlatformProperty("sc-domain:example.com")).toBe(false);
    expect(isFormattedSiteUrl(tiktok)).toBe(true);
  });

  it("never answer for a domain, even the platform's own", () => {
    expect(matchSiteUrl("tiktok.com", FAKE_GSC_PROPERTIES)).toBeNull();
    expect(matchSiteUrl("example.com", FAKE_GSC_PROPERTIES)).toBe("sc-domain:example.com");
  });

  it("have no other spelling to fall back to", () => {
    expect(alternateProperty(tiktok)).toBeNull();
  });
});

describe("gsc_search_analytics, new arguments", () => {
  const args = {
    ...window,
    dimensions: undefined,
    type: undefined,
    scope: undefined,
    countries: undefined,
    devices: undefined,
    rowLimit: undefined,
    freshData: undefined,
  };

  it("sends the generative AI scope and prints no position for it", async () => {
    const { asked, google } = recording(() => [row(["https://example.com/a"], 3, 120)]);

    const text = textOf(await searchAnalytics({ ...args, scope: "generativeAi", dimensions: ["page"] }, google));

    expect(asked[0].scope).toBe("generativeAi");
    expect(text).toContain("Scope: generative AI features only");
    expect(text).toContain("https://example.com/a — 3 / 120 / 2.50% / n/a");
    expect(text).not.toMatch(/\bundefined\b|\bNaN\b/);
  });

  it("sends no scope when none was asked, so old reads are unchanged", async () => {
    const { asked, google } = recording(() => []);

    await searchAnalytics(args, google);

    expect("scope" in asked[0]).toBe(false);
    expect("dimensionFilterGroups" in asked[0]).toBe(false);
  });

  it("refuses the generative AI scope on a surface Google does not have it for", async () => {
    await expect(
      searchAnalytics({ ...args, scope: "generativeAi", type: "image" }, fakeGoogleReader()),
    ).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("refuses a query breakdown of AI features, which Google does not report", async () => {
    await expect(
      searchAnalytics({ ...args, scope: "generativeAi", dimensions: ["query"] }, fakeGoogleReader()),
    ).rejects.toThrow(/cannot be broken down by query/);
  });

  it("refuses any breakdown Google does not report AI features by, not only query", async () => {
    await expect(
      searchAnalytics({ ...args, scope: "generativeAi", dimensions: ["searchAppearance"] }, fakeGoogleReader()),
    ).rejects.toThrow(/cannot be broken down by searchAppearance/);
  });

  it("says the days before 2026-05-18 have no generative AI data", async () => {
    const text = textOf(
      await searchAnalytics(
        { ...args, scope: "generativeAi", startDate: "2026-05-01", endDate: "2026-05-31" },
        fakeGoogleReader(),
      ),
    );

    expect(text).toContain("from 2026-05-18 on");
  });

  it("asks for multimodal search by Google's type name", async () => {
    const { asked, google } = recording(() => []);

    await searchAnalytics({ ...args, type: "webMultimodal" }, google);

    expect(asked[0].type).toBe("webMultimodal");
  });

  it("filters several countries and devices in one request, with filterLists", async () => {
    const { asked, google } = recording(() => []);

    await searchAnalytics({ ...args, countries: ["DEU", "esp"], devices: ["MOBILE", "TABLET"] }, google);

    expect(asked).toHaveLength(1);
    expect(asked[0].dimensionFilterGroups).toEqual([
      {
        groupType: "and",
        filterLists: [
          { dimension: "country", expressions: ["deu", "esp"] },
          { dimension: "device", expressions: ["MOBILE", "TABLET"] },
        ],
      },
    ]);
  });
});

describe("gsc_ai_performance", () => {
  const args = { ...window, type: undefined };

  it("reads Google's generative AI scope and sets it against the whole surface", async () => {
    const { asked, google } = recording((query) => {
      const ai = query.scope === "generativeAi";
      if (!query.dimensions) return [ai ? row([], 40, 2_000) : row([], 400, 20_000, 6)];
      return ai
        ? [row(["https://example.com/guide"], 30, 1_500), row(["https://example.com/cited"], 0, 400)]
        : [row(["https://example.com/guide"], 300, 6_000, 4), row(["https://example.com/cited"], 20, 800, 9)];
    });

    const text = textOf(await aiPerformance(args, google));

    expect(asked.some((query) => query.scope === "generativeAi" && query.dimensions?.includes("page"))).toBe(true);
    expect(text).toContain("AI features: 40 clicks, 2000 impressions, 2.00% CTR");
    expect(text).toContain("Share from AI features: 10.0% of impressions, 10.0% of clicks");
    expect(text).toContain("https://example.com/guide — 1500 / 30 / 2.00% — 25.0% / 5.00%");
    expect(text).not.toContain("NEVER CLICKED");
    expect(text).not.toMatch(/\bundefined\b|\bNaN\b/);
  });

  it("compares shares only over the days that have AI data", async () => {
    const { asked, google } = recording((query) => {
      const ai = query.scope === "generativeAi";
      if (query.dimensions) return [ai ? row(["https://example.com/a"], 10, 500) : row(["https://example.com/a"], 100, 5_000, 6)];
      return [ai ? row([], 10, 500) : row([], 100, 5_000, 6)];
    });

    const text = textOf(await aiPerformance({ ...args, startDate: "2026-05-01", endDate: "2026-05-31" }, google));

    const whole = asked.filter((query) => query.scope === undefined);
    expect(whole.length).toBeGreaterThan(0);
    for (const query of whole) expect(query.startDate).toBe("2026-05-18");
    expect(text).toContain("Shares compare 2026-05-18 to 2026-05-31");
  });

  it("says no AI impressions is a fact about the window", async () => {
    const text = textOf(await aiPerformance(args, recording(() => []).google));

    expect(text).toContain("No generative AI impressions for this property in this window.");
  });

  it("describes itself as Google's measurement, without position or queries", () => {
    expect(aiMetadata.description).toContain("not an estimate");
    expect(aiMetadata.description).toContain("No average position and no queries");
  });
});

describe("gsc_platform_performance", () => {
  const args = { force_refresh: undefined, profile: undefined, startDate: undefined, endDate: undefined, days: undefined };

  it("reads each Platform Property and only those", async () => {
    const { asked, google } = recording((query) =>
      query.dimensions ? [row(["example dance"], 12, 300, 2.5)] : [row([], 50, 900, 3.1)],
    );

    const text = textOf(await platformPerformance(args, google));

    expect(new Set(asked.map((query) => query.siteUrl))).toEqual(
      new Set(["sc-creator-profile:tiktok.com/user/example"]),
    );
    expect(text).toContain("Property: sc-creator-profile:tiktok.com/user/example");
    expect(text).toContain("Platform: tiktok profile example");
    expect(text).toContain("50 clicks, 900 impressions");
    expect(text).toContain("example dance — 12 / 300 / 4.00% / 2.5");
    expect(text).toContain("=== WHAT THIS IS BASED ON ===");
    expect(text).not.toMatch(/\bundefined\b|\bNaN\b/);
  });

  it("prints numbered queries as Google sent them, and says why the text repeats", async () => {
    const { google } = recording((query) =>
      query.dimensions
        ? [row(["16783: analytics seo team"], 0, 5, 17.2), row(["10083: analytics seo team"], 0, 1, 10)]
        : [row([], 0, 6, 15)],
    );

    const text = textOf(await platformPerformance(args, google));

    expect(text).toContain("16783: analytics seo team");
    expect(text).toContain("10083: analytics seo team");
    expect(text).toContain("numeric prefix (`12345: text`) that it does not document");
  });

  it("says plainly when the account holds no profiles", async () => {
    const google = fakeGoogleReader({
      searchConsole: { listProperties: async () => FAKE_GSC_PROPERTIES.filter((p) => !isPlatformProperty(p.siteUrl)) },
    });

    const text = textOf(await platformPerformance(args, google));

    expect(text).toContain("holds no Platform Properties");
  });

  it("refuses a profile the account does not hold, naming the ones it does", async () => {
    await expect(
      platformPerformance({ ...args, profile: "sc-creator-profile:youtube.com/@nobody" }, fakeGoogleReader()),
    ).rejects.toThrow(/sc-creator-profile:tiktok\.com\/user\/example/);
  });
});

describe("gsc_multimodal_performance", () => {
  it("sets image search beside text search for the same pages", async () => {
    const { asked, google } = recording((query) =>
      query.type === "webMultimodal"
        ? [row(["https://example.com/lamp"], 8, 900, 5), row(["https://example.com/sofa"], 2, 100, 7)]
        : [row(["https://example.com/sofa"], 40, 2_000, 6)],
    );

    const text = textOf(await multimodal(window, google));

    expect(asked[0].type).toBe("webMultimodal");
    expect(text).toContain("https://example.com/lamp — 900 / 8 / 0.89% — none in text search");
    expect(text).toContain("https://example.com/sofa — 100 / 2 / 2.00% — 2000 / 2.00%");
    expect(text).toContain("=== SEEN MORE BY IMAGE THAN BY TEXT (1) ===");
  });

  it("says when the window has no image search data", async () => {
    const text = textOf(await multimodal(window, recording(() => []).google));

    expect(text).toContain("No image or camera search impressions for this property in this window.");
  });
});

describe("site-only Tools refuse a Platform Property by name", () => {
  const tiktok = "sc-creator-profile:tiktok.com/user/example";

  it("before listing sitemaps", async () => {
    await expect(listSitemaps({ force_refresh: undefined, siteUrl: tiktok }, fakeGoogleReader())).rejects.toThrow(
      /is a Platform Property/,
    );
  });

  it("before reading rows for a Tool that inspects pages", async () => {
    const { asked, google } = recording(() => []);

    await expect(indexCoverage({ ...window, siteUrl: tiktok }, google)).rejects.toThrow(/is a Platform Property/);
    expect(asked).toHaveLength(0);
  });
});
