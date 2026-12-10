/**
 * `pnpm smoke:google`: every Google Tool, against the Operator's real data.
 *
 * The unit suite runs offline against `fakeGoogleReader()`, so it proves what a
 * Tool does with an answer and nothing about whether Google would give one. The
 * bugs that reach an Operator live in that gap: a field a funnel step does not
 * support, a page URL sent where a property belongs, a count the API retired.
 * Each is a well-formed request, and only Google can say it is wrong.
 *
 * So this calls every Tool built with `defineGoogleTool`, with the Operator's
 * own login, and watches each request on its way to Google:
 *
 * - the status Google answered with, and for a refusal the first part of its
 *   body, which the server never forwards (see `upstream-api-error.ts`) and
 *   which is the one place the real reason is written;
 * - the request's shape against Google's live discovery documents, which
 *   describe the API as it is today rather than as the last `googleapis`
 *   release does (see `discovery-check.ts`).
 *
 * Needs the network and the Google login, so it is not part of `pnpm verify`.
 * Run it after touching anything that talks to Google, and when Google
 * announces a change to an API.
 *
 * Tools are called with `force_refresh`, so they reach Google rather than the
 * Tool cache, and like any refreshed call they write their result to it.
 */
import { DISCOVERY_URLS, discoveryChecker, type DiscoveryDocument } from "../lib/google/discovery-check";
import { SMOKE_TOOLS } from "./smoke-google-tools";

interface Options {
  site: string;
  page: string;
  sitemap: string;
  ga4: string | undefined;
  only: string[];
}

const USAGE = `Usage: pnpm smoke:google --site <Search Console property> [options]

  --site <url>       A property this login can read, as gsc_list_properties shows it,
                     e.g. https://www.example.com/ or sc-domain:example.com
  --ga4 <id>         A GA4 property id. Without it the ga4_* Tools are skipped.
  --page <url>       A page on the site for the URL-level Tools. Defaults to the home page.
  --sitemap <url>    A submitted sitemap. Defaults to /sitemap.xml on the site.
  --only <a,b>       Only these Tools, by name (gsc-list-sitemaps or gsc_list_sitemaps).`;

function parseOptions(argv: readonly string[]): Options {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (!arg.startsWith("--") || i + 1 >= argv.length) throw new Error(`Unexpected argument: ${arg}`);
    flags.set(arg.slice(2), argv[++i]);
  }
  const site = flags.get("site");
  if (!site) throw new Error("--site is required.");

  // A Domain property names no scheme, so the pages under it are read over https.
  const origin = site.startsWith("sc-domain:") ? `https://${site.slice("sc-domain:".length)}` : new URL(site).origin;
  return {
    site,
    page: flags.get("page") ?? `${origin}/`,
    sitemap: flags.get("sitemap") ?? `${origin}/sitemap.xml`,
    ga4: flags.get("ga4"),
    only: (flags.get("only") ?? "")
      .split(",")
      .map((name) => name.trim().replaceAll("_", "-"))
      .filter(Boolean),
  };
}

/** Values that do not depend on the site. */
const STANDARD_ARGUMENTS: Record<string, unknown> = {
  force_refresh: true,
  metrics: ["sessions"],
  dimensions: ["country"],
  rowDimension: "country",
  columnDimension: "deviceCategory",
  steps: [
    { name: "Any page", eventName: "page_view", pagePathPrefix: "/" },
    { name: "Engaged", eventName: "user_engagement" },
  ],
};

/** Where one Tool needs something else. The Realtime API has no `sessions` metric. */
const PER_TOOL: Record<string, Record<string, unknown>> = {
  "ga4-get-realtime": { metrics: ["activeUsers"] },
};

/**
 * The arguments a Tool is given, picked from its schema's keys.
 *
 * Values every Tool accepts, chosen to exercise the requests that have broken
 * before: the funnel filters on a page path, inspection takes a page rather than
 * the property. Keys not listed here are left out, which suits every optional one;
 * a Tool with a required key this does not know is reported as not run.
 */
function argumentsFor(name: string, schema: Record<string, unknown>, options: Options): Record<string, unknown> | string {
  const host = new URL(options.page).hostname;
  const known: Record<string, unknown> = {
    ...STANDARD_ARGUMENTS,
    siteUrl: options.site,
    site: options.site,
    url: options.page,
    urls: [options.page],
    domain: host.replace(/^www\./, ""),
    domains: [host.replace(/^www\./, "")],
    feedpath: options.sitemap,
    propertyId: options.ga4,
    ...PER_TOOL[name],
  };

  const args: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema)) {
    const optional = (field as { isOptional?: () => boolean }).isOptional?.() ?? false;
    const value = known[key];
    if (value === undefined && !optional) {
      return key === "propertyId" ? "needs a GA4 property: pass --ga4" : `needs \`${key}\`, which this does not supply`;
    }
    if (value !== undefined) args[key] = value;
  }
  return args;
}

/** What one Google method was asked, and what came back. */
interface MethodReport {
  calls: number;
  statuses: Set<number>;
  problems: Set<string>;
}

async function loadDiscovery(): Promise<DiscoveryDocument[] | string> {
  try {
    return await Promise.all(
      DISCOVERY_URLS.map(async (url) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`${url} answered ${response.status}`);
        return (await response.json()) as DiscoveryDocument;
      }),
    );
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Wraps `fetch` so every call to a Google API is recorded and checked.
 *
 * Only hosts a discovery document describes are checked for shape. The others
 * this server calls with an API key (PageSpeed, CrUX) are recorded by status.
 * The OAuth token endpoint is skipped: its traffic is the login, not a Tool.
 */
function watchGoogle(documents: readonly DiscoveryDocument[]): Map<string, MethodReport> {
  const reports = new Map<string, MethodReport>();
  const check = discoveryChecker(documents);
  const described = new Set(documents.map((document) => new URL(document.rootUrl).hostname));
  const realFetch = globalThis.fetch;

  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const response = await realFetch(input, init);
    if (!url.hostname.endsWith(".googleapis.com") || url.hostname === "oauth2.googleapis.com") return response;

    const method = init?.method ?? "GET";
    const problems: string[] = [];
    let key = `${method} ${url.hostname}${url.pathname.replace(/\/[^/]*\d[^/]*/g, "/…")}`;
    if (described.has(url.hostname)) {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const result = check(method, url, body);
      if (result.methodId) key = result.methodId;
      problems.push(...result.problems);
    }
    if (!response.ok) {
      const text = (await response.clone().text()).replace(/\s+/g, " ").slice(0, 300);
      problems.push(`HTTP ${response.status}: ${text}`);
    }

    const report = reports.get(key) ?? { calls: 0, statuses: new Set<number>(), problems: new Set<string>() };
    report.calls++;
    report.statuses.add(response.status);
    for (const problem of problems) report.problems.add(problem);
    reports.set(key, report);
    return response;
  };

  return reports;
}

/** The sentence `MissingConfigError` opens with: a Tool that needs a variable set, not a failure. */
const NEEDS_CONFIG = /is not set, and it is needed to/;

async function main(): Promise<number> {
  let options: Options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }

  const names = options.only.length > 0 ? options.only : Object.keys(SMOKE_TOOLS);
  const unknown = names.filter((name) => !(name in SMOKE_TOOLS));
  if (unknown.length > 0) {
    console.error(`Not a Google Tool: ${unknown.join(", ")}`);
    return 2;
  }

  const documents = await loadDiscovery();
  if (typeof documents === "string") {
    console.log(`Discovery documents not read (${documents}); requests are checked by status only.\n`);
  } else {
    const revisions = documents.map((d) => `${d.name} ${d.version} ${d.revision ?? "?"}`).join(", ");
    console.log(`Checking requests against: ${revisions}\n`);
  }
  const reports = watchGoogle(typeof documents === "string" ? [] : documents);

  let failed = 0;
  const skipped: string[] = [];
  console.log("=== TOOLS ===");
  for (const name of names) {
    const tool = await SMOKE_TOOLS[name]();
    const args = argumentsFor(name, tool.schema, options);
    if (typeof args === "string") {
      skipped.push(`${name}: ${args}`);
      continue;
    }

    const started = Date.now();
    let line: string;
    try {
      const result = await tool.default(args as never);
      const text = result.content.map((part) => part.text).join("\n");
      if (!result.isError) line = "ok";
      else if (NEEDS_CONFIG.test(text)) {
        skipped.push(`${name}: ${text.split(". ")[0]}`);
        continue;
      } else {
        failed++;
        line = `ERROR ${text.replace(/\s+/g, " ").slice(0, 400)}`;
      }
    } catch (error) {
      failed++;
      line = `THREW ${(error as Error).message}`;
    }
    console.log(`${name.padEnd(32)} ${line} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  }

  if (skipped.length > 0) {
    console.log(`\n=== NOT RUN (${skipped.length}) ===`);
    for (const line of skipped) console.log(line);
  }

  let flagged = 0;
  console.log("\n=== REQUESTS TO GOOGLE ===");
  for (const [key, report] of [...reports].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`${key} ×${report.calls} → ${[...report.statuses].sort().join(", ")}`);
    for (const problem of report.problems) {
      flagged++;
      console.log(`   ! ${problem}`);
    }
  }

  const ran = names.length - skipped.length;
  console.log(
    `\n${ran} Tool(s) run, ${failed} failed, ${skipped.length} not run; ` +
      `${reports.size} Google method(s) called, ${flagged} problem(s) in the requests.`,
  );
  return failed > 0 || flagged > 0 ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);
