/**
 * A page's GEO score, with everything read to reach it.
 *
 * Out of `seo_geo_score` so `run_site_audit` scores the home page the same way
 * the Tool does: two copies of this gathering would be two GEO scores that
 * disagree about one page.
 */
import { readOptionalConfig } from "./required-config";
import { scoreGeo, type GeoReading } from "./analyzers/geo-analyzer";
import { readContentAge, type ContentAge } from "./analyzers/content-age";
import { publishingEntity } from "./analyzers/publishing-entity";
import { readPage, type ParsedPage } from "./analyzers/parsed-page";
import { fetchAuditablePage, type PageReachability } from "./page-reachability";
import { readWellKnown, type WellKnownRead } from "./well-known";
import { findSitemaps, listingFor, readSitemaps, type SitemapListing } from "./site-sitemap";
import { lookupKnowledgeGraph, type KnowledgeGraphMatch } from "./knowledge-graph";
import { hostKey } from "./url-match";

/**
 * How many sitemap files the freshness check opens: an index and five of its
 * children, as when this Tool followed the index itself. Bounded because a large
 * site can list hundreds, and the freshness check is worth a few extra round
 * trips, not fifty. A page past the cap comes back "not all of them were
 * searched", never "not listed".
 */
const SITEMAP_FILES = 6;

/**
 * What the site's sitemaps say about this page.
 *
 * Through the one sitemap reader, so the sitemaps robots.txt declares are read
 * and `/sitemap.xml` is guessed at only when it declares none, an index is
 * followed into its children and gzip is inflated. The answer reaches the analyzer interpreted: listed or
 * not, with its `<lastmod>`, or "no sitemap", or why we do not know.
 */
async function sitemapListing(origin: string, pageUrl: string): Promise<SitemapListing> {
  const read = await readSitemaps(await findSitemaps(origin), { maxFiles: SITEMAP_FILES });
  return listingFor(read, pageUrl);
}

export type GeoRead =
  | { ok: false; page: Extract<PageReachability, { ok: false }> }
  | {
      ok: true;
      reading: GeoReading;
      doc: ParsedPage;
      httpStatus: number;
      responseHeaders: Record<string, string>;
      robotsRead: WellKnownRead;
      brandName: string;
      contentAge: ContentAge;
    };

/** Read a page and score it, or say the page could not be read. */
export async function readGeo(url: string): Promise<GeoRead> {
  const parsedUrl = new URL(url);
  const origin = parsedUrl.origin;

  // The Reachability Gate runs alone and first. Everything below reads the page,
  // so scoring before knowing the page exists produced a full report about a 404:
  // 24 findings, 23 of them consequences of there being no page.
  const page = await fetchAuditablePage(url);
  if (!page.ok) return { ok: false, page };

  const html = page.html;
  // A Parsed Page, and this file still imports no cheerio: every field is lazy, so
  // it depends on `readPage` rather than on a parser, and the parse happens once
  // when something downstream actually needs the tree. ADR-0022 in the retired
  // repo; the reasoning travels with `parsed-page.ts`.
  const doc = readPage(url, html);
  const schemas = doc.schemas;
  // The brand is read above the lookup rather than below it. It used to be the
  // bare hostname, TLD and all, so the Knowledge Graph was searched for "bbva.es"
  // while the page's own `Organization.name` sat unparsed twenty lines down.
  const hostGuess = (hostKey(parsedUrl.hostname) ?? parsedUrl.hostname).split(".")[0];
  const publisher = publishingEntity(schemas, html);
  const brandName = publisher?.name ?? hostGuess;

  const [robotsResult, sitemapResult, kgResult, llmsTxtResult] = await Promise.allSettled([
    readWellKnown(origin, "/robots.txt"),
    sitemapListing(origin, url),
    lookupKnowledgeGraph(brandName),
    readWellKnown(origin, "/llms.txt", { method: "HEAD", timeout: 6_000 }),
  ]);

  // A rejection is "we did not find out", never "the answer is no". These helpers
  // absorb their own failures, so a rejection here means something unforeseen threw
  // — and mapping that to `""` or `false` is the outermost layer of the mistake
  // this whole shape exists to prevent.
  const unforeseen = (what: string): WellKnownRead => ({
    outcome: "unavailable",
    reason: `the ${what} read did not complete`,
    status: 0,
  });

  const robotsRead =
    robotsResult.status === "fulfilled" ? robotsResult.value : unforeseen("robots.txt");
  // The one foreseen rejection: the sitemap reader lets our own crawl budget
  // through rather than calling it a file the site failed to serve. Here it is a
  // read that did not complete, like any other.
  const sitemap: SitemapListing =
    sitemapResult.status === "fulfilled"
      ? sitemapResult.value
      : { outcome: "unread", reason: "the sitemap read did not complete" };
  // The record, not just `found`: the reason it carries is the difference between
  // "retry now" and "this deployment has no key".
  const kgLookup: KnowledgeGraphMatch =
    kgResult.status === "fulfilled"
      ? kgResult.value
      : { found: null, reason: "the Knowledge Graph lookup did not complete" };
  // llms.txt is the exception, and legitimately: its check is worth 0 points and
  // says so, so there is no score for a failed read to distort.
  const llmsTxtExists =
    llmsTxtResult.status === "fulfilled" && llmsTxtResult.value.outcome === "found";

  // Read once, next to the Page Kind it is composed with. Scores nothing: it
  // decides how loudly an age-sensitive finding is reported, not what the page
  // earned. See `content-age.ts`.
  const contentAge = readContentAge(schemas, html, doc.identity.kind);

  // One call. Which categories exist and in what order is the analyzer's
  // decision. Checks that do not apply to this page kind, and checks we could
  // not evaluate, leave both the earned total and the achievable maximum, so the
  // grade reflects only what this page could actually be scored on.
  const reading = scoreGeo({
    page: doc,
    html,
    httpStatus: page.status,
    responseHeaders: page.headers,
    robotsRead,
    sitemap,
    llmsTxtExists,
    knowledgeGraph: {
      lookup: kgLookup,
      keyConfigured: Boolean(readOptionalConfig("GOOGLE_KG_API_KEY")),
    },
  });

  return {
    ok: true,
    reading,
    doc,
    httpStatus: page.status,
    responseHeaders: page.headers,
    robotsRead,
    brandName,
    contentAge,
  };
}
