import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { defineGoogleTool } from "@/lib/define-tool";
import { refreshable } from "@/lib/with-cache";
import { basisSection } from "@/lib/render-basis";
import { toolText } from "@/lib/tool-result";
import { describeToolFailure } from "@/lib/tool-failure";
import { persistenceStatus } from "@/lib/db/runtime";
import { registerSite, rememberGoogleProperty, type Site } from "@/lib/sites";
import { normaliseDomain } from "@/lib/url-match";
import { accessFor } from "@/lib/google/property-access";
import { resolveWindow } from "@/lib/google/gsc-dates";
import { positionOf } from "@/lib/google/gsc-analysis";
import { resolveGa4Property } from "@/lib/google/ga4-tool-shape";
import { aiReferred } from "@/lib/google/traffic-segments";
import {
  recordReadings,
  rollUpMonths,
  movementOf,
  STANDARD_WINDOW_DAYS,
  type Reading,
} from "@/lib/metric-history";
import { failRefresh, finishRefresh, startRefresh } from "@/lib/site-refresh";
import { analyzeSecurityHeaders } from "@/lib/analyzers/security-analyzer";
import { analyzeOnPageSeo } from "@/lib/analyzers/onpage-seo";
import { analyzeRobotsTxt } from "@/lib/analyzers/robots-analyzer";
import { readGeo } from "@/lib/geo-reading";
import { readEeat } from "@/lib/eeat-reading";
import { renderCoverage } from "@/lib/render-scored-checks";
import { withheld } from "@/lib/render-list";
import type { GoogleReader } from "@/lib/google/reader";

export const schema = {
  ...refreshable,
  domain: z
    .string()
    .describe("The Site to audit, e.g. `example.com`. Registered automatically if it is new."),
  ga4PropertyId: z
    .string()
    .optional()
    .describe(
      "The GA4 property for this Site, e.g. `properties/123456789` or `123456789`. Analytics " +
        "has no identifier carrying a domain, so it cannot be inferred: run ga4_list_properties " +
        "to see the candidates. Remembered for later runs.",
    ),
  days: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      `How many days the Search Console and Analytics figures cover. Default ${STANDARD_WINDOW_DAYS}. ` +
        "A run is only compared with earlier runs over the same number of days.",
    ),
};

export const metadata: ToolMetadata = {
  name: "run_site_audit",
  description:
    "The entry point. Audits a Site with whatever access this server has: the public " +
    "surface always (on-page basics, robots.txt, security headers, GEO and E-E-A-T on the " +
    "home page), plus Search Console and Analytics when the Google login can read them. " +
    "The report lists which sections it included and why any was left out; missing " +
    "Google access is not an error. Each run is recorded, when the database is available, " +
    "so the next one can be compared against it.",
  annotations: {
    title: "Run a site audit",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "run the audit for this Site";

/** How many on-page issues to print before pointing at the Tool that lists them all. */
const MAX_ISSUES = 8;

/** `value` rounded to a sane precision for storage, or `null` if it is not a number. */
function measured(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

/**
 * Why a section is in the report or not, said once in the coverage list.
 *
 * ADR-0007: the audit runs what this server can run and says what it left out.
 * A missing section is named with its reason, so a basic report can never be
 * read as a full one.
 */
interface Coverage {
  section: string;
  included: boolean;
  note: string;
}

/** A section's own lines and the readings it recorded. */
interface Section {
  lines: string[];
  readings: Reading[];
}

/** A reading's moment to the minute, in UTC so it reads the same in any client. */
function whenOf(at: Date | null): string {
  return at ? `${at.toISOString().slice(0, 16).replace("T", " ")} UTC` : "an earlier run";
}

/** One failed part of a section, said the way the failure seam would say it. */
function couldNotRead(error: unknown, what: string): string {
  return `could not be read on this run. ${describeToolFailure(error, `read ${what}`)}`;
}

// ── Google access ───────────────────────────────────────────────────────────

interface GoogleAccess {
  /** The Search Console property to read, or why there is none. */
  searchConsole: { siteUrl: string } | { reason: string };
  /** The GA4 property to read, or why there is none. */
  analytics: { property: string } | { reason: string };
}

/**
 * What this server can read about the Site from Google, asked before anything
 * is read. Every way of not having access is a reason, never a thrown error.
 */
async function googleAccess(
  google: GoogleReader,
  domain: string,
  site: Site | null,
  ga4PropertyId: string | undefined,
): Promise<GoogleAccess> {
  let loginReason: string | null = null;
  let searchConsole: GoogleAccess["searchConsole"];
  try {
    const access = accessFor(domain, await google.searchConsole.listProperties());
    if (site) rememberGoogleProperty(site.domain, { gscSiteUrl: access.siteUrl });
    searchConsole =
      access.state === "granted" && access.siteUrl
        ? { siteUrl: access.siteUrl }
        : { reason: access.explanation };
  } catch (error) {
    // Not logged in, or Google refused this login. Either way the same reason
    // stands for Analytics: it is the same login.
    loginReason = describeToolFailure(error, "read the Search Console properties this login holds");
    searchConsole = { reason: loginReason };
  }

  let analytics: GoogleAccess["analytics"];
  if (loginReason) {
    analytics = { reason: loginReason };
  } else {
    try {
      const named = ga4PropertyId ?? site?.ga4PropertyId ?? null;
      analytics = named
        ? { property: resolveGa4Property(named) }
        : {
            reason:
              "no GA4 property is linked to this Site, and Analytics identifies a property by a " +
              "number rather than a domain, so it cannot be guessed. Run ga4_list_properties, then " +
              "pass `ga4PropertyId` here once; it is remembered.",
          };
    } catch (error) {
      analytics = { reason: describeToolFailure(error, "resolve the GA4 property") };
    }
  }

  return { searchConsole, analytics };
}

// ── Sections ────────────────────────────────────────────────────────────────

const GSC_METRICS = ["gsc.clicks", "gsc.impressions", "gsc.ctr", "gsc.position"];

async function searchConsoleSection(
  google: GoogleReader,
  siteUrl: string,
  window: { startDate: string; endDate: string },
  windowDays: number,
): Promise<Section> {
  const lines = ["", "=== SEARCH CONSOLE ===", `Property: ${siteUrl}`];
  // Unanswered, not zero: the section ran and could not say.
  const unanswered = GSC_METRICS.map((metric) => ({ metric, value: null, windowDays }));
  try {
    const [totals, topQueries] = await Promise.all([
      google.searchConsole.searchAnalytics({ siteUrl, ...window, rowLimit: 1 }),
      google.searchConsole.searchAnalytics({ siteUrl, ...window, dimensions: ["query"], rowLimit: 10 }),
    ]);
    const whole = totals[0];
    if (!whole) {
      // A window with no data is a real answer, and not the same as a site with
      // no clicks.
      lines.push("No search data in this window.");
      return { lines, readings: unanswered };
    }

    lines.push(`Clicks: ${whole.clicks}`);
    lines.push(`Impressions: ${whole.impressions}`);
    lines.push(`CTR: ${(whole.ctr * 100).toFixed(2)}%`);
    lines.push(`Average position: ${positionOf(whole).toFixed(1)}`);
    if (topQueries.length > 0) {
      lines.push("");
      lines.push("Top queries — clicks / impressions / position");
      for (const row of topQueries) {
        lines.push(
          `  ${row.keys?.[0] ?? "(all)"} — ${row.clicks} / ${row.impressions} / ${positionOf(row).toFixed(1)}`,
        );
      }
    }
    return {
      lines,
      readings: [
        { metric: "gsc.clicks", value: measured(whole.clicks), windowDays },
        { metric: "gsc.impressions", value: measured(whole.impressions), windowDays },
        { metric: "gsc.ctr", value: measured(whole.ctr * 100), windowDays },
        { metric: "gsc.position", value: measured(positionOf(whole)), windowDays },
      ],
    };
  } catch (error) {
    lines.push(`Search Console ${couldNotRead(error, "Search Console")}`);
    return { lines, readings: unanswered };
  }
}

async function analyticsSection(
  google: GoogleReader,
  property: string,
  window: { startDate: string; endDate: string },
  windowDays: number,
  caveats: string[],
): Promise<Section> {
  const lines = ["", "=== ANALYTICS ===", `Property: ${property}`];
  try {
    // The site's sessions and its AI-referred ones from one reading, the same
    // one ga4_ai_traffic makes, so the two Tools cannot disagree about a
    // property. Over Search Console's dates, so the two sections describe one
    // period: it was `28daysAgo` to yesterday, three days off the other.
    const ai = await aiReferred(google, { property, dateRange: window });
    const total = ai.siteSessions ?? undefined;
    lines.push(
      total === undefined
        ? "Sessions: not measured — GA4 reported no total for this window"
        : `Sessions: ${Math.round(total)}`,
    );
    lines.push(`From AI assistants: ${Math.round(ai.sessions)}`);
    caveats.push(...ai.caveats.map((caveat) => `GA4: ${caveat}`));
    return {
      lines,
      readings: [
        { metric: "ga4.sessions", value: measured(total), windowDays },
        { metric: "ga4.aiSessions", value: measured(ai.sessions), windowDays },
      ],
    };
  } catch (error) {
    lines.push(`Analytics ${couldNotRead(error, "Analytics")}`);
    return {
      lines,
      readings: [
        { metric: "ga4.sessions", value: null, windowDays },
        { metric: "ga4.aiSessions", value: null, windowDays },
      ],
    };
  }
}

/** On-page basics, robots.txt, security headers, GEO and E-E-A-T, of the home page. */
async function publicSurfaceSection(home: string): Promise<Section> {
  const lines = ["", "=== PUBLIC SURFACE ===", `Page read: ${home}`];
  const readings: Reading[] = [];

  // Independent reads of one page, so one failing leaves the others standing.
  // Each fetches through the shared single-flight cache, so the page is asked
  // for once.
  const [onPage, robots, security, geo, eeat] = await Promise.allSettled([
    analyzeOnPageSeo(home),
    analyzeRobotsTxt(home),
    analyzeSecurityHeaders(home),
    readGeo(home),
    readEeat(home),
  ]);

  lines.push("");
  if (onPage.status === "fulfilled") {
    const { meta, headings, content, images, issues } = onPage.value;
    lines.push("On-page:");
    lines.push(`  Title: ${meta.title ?? "(missing)"} (${meta.titleLength} chars)`);
    lines.push(`  Description: ${meta.description ? `${meta.descriptionLength} chars` : "(missing)"}`);
    lines.push(`  Canonical: ${meta.canonical ?? "(missing)"}`);
    lines.push(
      `  H1 headings: ${(headings.h1 ?? []).length}, words: ${content.wordCount}, ` +
        `images without alt: ${images.withoutAlt.length}`,
    );
    for (const issue of issues.slice(0, MAX_ISSUES)) lines.push(`  - ${issue}`);
    lines.push(...withheld(issues.length, MAX_ISSUES, { noun: "issues", hint: "seo_analyze_page lists them all." }));
  } else {
    lines.push(`On-page: ${couldNotRead(onPage.reason, "the home page")}`);
  }

  lines.push("");
  if (robots.status === "fulfilled" && robots.value.success) {
    const data = robots.value.data;
    lines.push("robots.txt:");
    if (!data.exists) {
      lines.push("  None found, so nothing is disallowed.");
    } else {
      lines.push(`  Blocks the whole site: ${data.summary.blocksSiteWide ? "yes" : "no"}`);
      lines.push(`  Googlebot allowed: ${data.summary.allowsGooglebot ? "yes" : "no"}`);
      lines.push(`  Blocks AI crawlers: ${data.summary.blocksAiCrawlers ? "some or all" : "no"}`);
      lines.push(`  Sitemaps declared: ${data.sitemaps.length}`);
      for (const issue of data.issues.slice(0, 5)) lines.push(`  - ${issue.message}`);
    }
  } else {
    const error = robots.status === "rejected" ? robots.reason : robots.value.success ? null : robots.value.error;
    lines.push(`robots.txt: ${couldNotRead(error, "robots.txt")}`);
  }

  lines.push("");
  if (security.status === "fulfilled" && security.value.success) {
    const data = security.value.data;
    lines.push(`Security headers: ${data.grade} (${data.score}/${data.maxScore})`);
    readings.push({
      metric: "security.score",
      value: measured((data.score / data.maxScore) * 100),
      grade: data.grade,
    });
  } else {
    // The section ran and could not answer. `null`, not zero — a site that was
    // briefly unreachable did not lose its headers.
    lines.push("Security headers: could not be read on this run.");
    readings.push({ metric: "security.score", value: null });
  }

  if (geo.status === "fulfilled" && geo.value.ok) {
    const { score, grade, naPoints, unevaluatedPoints } = geo.value.reading;
    lines.push(`GEO score: ${score}/100 (${grade}), a directional reading of signals, not of how any AI behaves`);
    // ADR-0003: a score says what it was measured on.
    lines.push(
      ...renderCoverage(
        { notApplicable: naPoints, notEvaluated: unevaluatedPoints },
        { subject: "the home page" },
      ).map((line) => `  ${line}`),
    );
    readings.push({ metric: "geo.score", value: measured(score), grade });
  } else {
    lines.push(
      geo.status === "fulfilled" && !geo.value.ok
        ? `GEO score: not scored, the page could not be read. ${geo.value.page.reason}`
        : `GEO score: ${couldNotRead(geo.status === "rejected" ? geo.reason : null, "the GEO signals")}`,
    );
    readings.push({ metric: "geo.score", value: null });
  }

  if (eeat.status === "fulfilled") {
    const data = eeat.value;
    lines.push(
      `E-E-A-T score: ${data.score}/${data.maxScore} (${Math.round(data.percentage)}%, ${data.grade}), ` +
        "from on-page proxies only",
    );
    lines.push(...renderCoverage(data, { subject: "the home page" }).map((line) => `  ${line}`));
    readings.push({ metric: "eeat.score", value: measured(data.percentage), grade: data.grade });
  } else {
    lines.push(`E-E-A-T score: ${couldNotRead(eeat.reason, "the E-E-A-T signals")}`);
    readings.push({ metric: "eeat.score", value: null });
  }

  lines.push("");
  lines.push("The detail behind each line: seo_analyze_page, seo_robots_validator,");
  lines.push("seo_security_headers, seo_geo_score and seo_eeat_score on the same URL.");

  return { lines, readings };
}

// ── The audit ───────────────────────────────────────────────────────────────

export async function handler(
  { domain, ga4PropertyId, days }: InferSchema<typeof schema>,
  google: GoogleReader,
) {
  const status = persistenceStatus();
  // Without a database the audit still runs; it is only not recorded. ADR-0007.
  const site = status.available ? registerSite(domain) : null;
  const siteDomain = site?.domain ?? normaliseDomain(domain);
  const windowDays = days ?? STANDARD_WINDOW_DAYS;

  const access = await googleAccess(google, siteDomain, site, ga4PropertyId);
  const refresh = site ? startRefresh(site.id) : null;

  try {
    const coverage: Coverage[] = [];
    const caveats: string[] = [];
    const sections: Section[] = [];
    const reads = "siteUrl" in access.searchConsole || "property" in access.analytics;
    const resolved = reads ? resolveWindow({ days: windowDays }) : null;
    // The dates alone: the notes are for the reader, not for Google's request body.
    const window = resolved ? { startDate: resolved.startDate, endDate: resolved.endDate } : null;

    if ("siteUrl" in access.searchConsole) {
      coverage.push({ section: "Search Console", included: true, note: access.searchConsole.siteUrl });
      if (window) sections.push(await searchConsoleSection(google, access.searchConsole.siteUrl, window, windowDays));
    } else {
      coverage.push({ section: "Search Console", included: false, note: access.searchConsole.reason });
    }

    if ("property" in access.analytics) {
      coverage.push({ section: "Analytics", included: true, note: access.analytics.property });
      if (window) {
        sections.push(await analyticsSection(google, access.analytics.property, window, windowDays, caveats));
      }
      if (site) rememberGoogleProperty(site.domain, { ga4PropertyId: access.analytics.property });
    } else {
      coverage.push({ section: "Analytics", included: false, note: access.analytics.reason });
    }

    sections.push(await publicSurfaceSection(`https://${siteDomain}/`));
    coverage.push({ section: "Public surface", included: true, note: "needs no access" });

    const full = coverage.every((entry) => entry.included);
    const lines: string[] = ["=== SITE AUDIT ==="];
    lines.push(`Site: ${siteDomain}`);
    lines.push(
      full
        ? "Report: full — public surface, Search Console and Analytics."
        : "Report: basic — the sections this server could read. A section left out is not a finding about the site.",
    );
    if (resolved) {
      lines.push(`Window: ${resolved.startDate} to ${resolved.endDate} (${windowDays} days)`);
      for (const note of resolved.notes) lines.push(`Note: ${note}`);
    }

    lines.push("");
    lines.push("=== WHAT THIS REPORT COVERS ===");
    for (const entry of coverage) {
      lines.push(`${entry.included ? "Included" : "Not included"}: ${entry.section} — ${entry.note}`);
    }

    for (const section of sections) lines.push(...section.lines);
    const readings = sections.flatMap((section) => section.readings);

    // ── History ──────────────────────────────────────────────────────────
    lines.push("");
    lines.push("=== AGAINST LAST TIME ===");
    if (!site) {
      lines.push(`Not recorded: ${status.reason ?? "persistence is unavailable"}. This run is not`);
      lines.push("kept, so a later run cannot be compared with it.");
    } else {
      const stored = recordReadings(site.id, refresh?.id ?? null, readings);
      rollUpMonths(site.id);

      // Only what this run answered: a metric it could not read would otherwise
      // show the movement between two older runs as if it were this one's.
      const all = readings
        .filter((reading) => reading.value !== null)
        .map((reading) => movementOf(site.id, reading.metric))
        .filter((movement): movement is NonNullable<typeof movement> => movement !== null);
      const movements = all.filter((movement) => movement.change !== null);
      const firsts = all.filter((movement) => movement.change === null);

      if (movements.length === 0) {
        lines.push("Nothing to compare against yet: no earlier run recorded these numbers over the");
        lines.push(`same window. ${stored} reading(s) were stored, and the next run will show movement.`);
      } else {
        for (const movement of movements) {
          const direction = movement.improved ? "better" : movement.improved === false ? "worse" : "flat";
          const sign = (movement.change ?? 0) >= 0 ? "+" : "";
          // The value and the moment compared with, so a "flat" can be checked
          // against the run it came from.
          lines.push(
            `  ${movement.metric.label}: ${movement.latest} (${sign}${(movement.change ?? 0).toFixed(2)} ` +
              `vs ${movement.previous} on ${whenOf(movement.previousAt)}, ${direction})`,
          );
        }
        if (firsts.length > 0) {
          lines.push(
            `  First reading over this window, nothing to compare yet: ${firsts.map((movement) => movement.metric.label).join(", ")}`,
          );
        }
        lines.push("");
        lines.push("seo_metric_trend shows the whole series for any of these.");
      }
    }

    lines.push(...basisSection({ read: [], caveats }));

    const report = lines.join("\n");
    if (refresh) finishRefresh(refresh.id, report);
    return toolText(report);
  } catch (error) {
    // A refresh left `pending` forever is how an Operator ends up unable to tell
    // a run that is still going from one that died halfway.
    if (refresh) failRefresh(refresh.id);
    throw error;
  }
}

export default defineGoogleTool(
  FAILURE_CONTEXT,
  {
    toolName: "run_site_audit",
    domainOf: (args) => args.domain ?? null,
    // Short, because this Tool writes history: a cached answer would mean a run
    // the Operator asked for that recorded nothing, and a gap in the series they
    // cannot see.
    ttlMs: 60_000,
  },
  handler,
);
