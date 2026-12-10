/**
 * Every Tool that reads Google with the Operator's login, for `pnpm smoke:google`.
 *
 * Written out rather than discovered, because the smoke test is bundled and a
 * bundle cannot list a directory. `tests/cli/smoke-google-tools.test.ts` fails
 * when a Tool built with `defineGoogleTool` is missing here, so a new one cannot
 * ship without the smoke test calling it.
 */
import type { ToolResult } from "../lib/tool-result";

export interface SmokeModule {
  /** The Tool's argument schema; its keys decide which arguments it is given. */
  schema: Record<string, unknown>;
  /**
   * The Tool exactly as the server runs it: cache, failure seam and all. Called
   * rather than the bare `handler`, so an error reads the way an MCP client sees it.
   */
  default: (args: never) => Promise<ToolResult>;
}

export const SMOKE_TOOLS: Record<string, () => Promise<SmokeModule>> = {
  "ga4-ai-traffic": () => import("../tools/ga4-ai-traffic"),
  "ga4-annotations": () => import("../tools/ga4-annotations"),
  "ga4-check-compatibility": () => import("../tools/ga4-check-compatibility"),
  "ga4-custom-definitions": () => import("../tools/ga4-custom-definitions"),
  "ga4-funnel-report": () => import("../tools/ga4-funnel-report"),
  "ga4-get-realtime": () => import("../tools/ga4-get-realtime"),
  "ga4-key-events": () => import("../tools/ga4-key-events"),
  "ga4-list-properties": () => import("../tools/ga4-list-properties"),
  "ga4-metadata": () => import("../tools/ga4-metadata"),
  "ga4-pivot-report": () => import("../tools/ga4-pivot-report"),
  "ga4-run-report": () => import("../tools/ga4-run-report"),
  "ga4-setup-audit": () => import("../tools/ga4-setup-audit"),
  "gsc-ai-performance": () => import("../tools/gsc-ai-performance"),
  "gsc-branded-split": () => import("../tools/gsc-branded-split"),
  "gsc-bulk-url-inspection": () => import("../tools/gsc-bulk-url-inspection"),
  "gsc-content-decay": () => import("../tools/gsc-content-decay"),
  "gsc-country-opportunity": () => import("../tools/gsc-country-opportunity"),
  "gsc-crawl-freshness": () => import("../tools/gsc-crawl-freshness"),
  "gsc-detect-anomalies": () => import("../tools/gsc-detect-anomalies"),
  "gsc-detect-cannibalization": () => import("../tools/gsc-detect-cannibalization"),
  "gsc-detect-featured-snippets": () => import("../tools/gsc-detect-featured-snippets"),
  "gsc-detect-lost-queries": () => import("../tools/gsc-detect-lost-queries"),
  "gsc-detect-quick-wins": () => import("../tools/gsc-detect-quick-wins"),
  "gsc-detect-trends": () => import("../tools/gsc-detect-trends"),
  "gsc-device-gap": () => import("../tools/gsc-device-gap"),
  "gsc-discover-performance": () => import("../tools/gsc-discover-performance"),
  "gsc-get-sitemap": () => import("../tools/gsc-get-sitemap"),
  "gsc-hourly-performance": () => import("../tools/gsc-hourly-performance"),
  "gsc-index-coverage-analysis": () => import("../tools/gsc-index-coverage-analysis"),
  "gsc-inspect-url": () => import("../tools/gsc-inspect-url"),
  "gsc-list-properties": () => import("../tools/gsc-list-properties"),
  "gsc-list-sitemaps": () => import("../tools/gsc-list-sitemaps"),
  "gsc-multimodal-performance": () => import("../tools/gsc-multimodal-performance"),
  "gsc-page-query-map": () => import("../tools/gsc-page-query-map"),
  "gsc-page-value": () => import("../tools/gsc-page-value"),
  "gsc-platform-performance": () => import("../tools/gsc-platform-performance"),
  "gsc-rich-results": () => import("../tools/gsc-rich-results"),
  "gsc-search-analytics": () => import("../tools/gsc-search-analytics"),
  "gsc-search-appearance": () => import("../tools/gsc-search-appearance"),
  "gsc-serp-features-gap": () => import("../tools/gsc-serp-features-gap"),
  "gsc-sites-health-check": () => import("../tools/gsc-sites-health-check"),
  "run-site-audit": () => import("../tools/run-site-audit"),
  "site-ai-crawler-traffic": () => import("../tools/site-ai-crawler-traffic"),
  "site-ai-landing-signals": () => import("../tools/site-ai-landing-signals"),
  "site-hreflang-country-gap": () => import("../tools/site-hreflang-country-gap"),
  "site-lastmod-accuracy": () => import("../tools/site-lastmod-accuracy"),
  "site-orphan-pages": () => import("../tools/site-orphan-pages"),
  "site-schema-detection-gap": () => import("../tools/site-schema-detection-gap"),
  "site-title-query-fit": () => import("../tools/site-title-query-fit"),
  "site-vitals-by-traffic": () => import("../tools/site-vitals-by-traffic"),
  "sync-gsc-properties": () => import("../tools/sync-gsc-properties"),
};
