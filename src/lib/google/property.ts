/**
 * Turning what an Operator typed into the property identifier Google wants.
 *
 * ── The two shapes, and why neither wins ──
 *
 * A **Domain Property** is `sc-domain:example.com` and covers every subdomain
 * and both schemes. A **URL-Prefix Property** is `https://example.com/` and
 * covers exactly what its prefix says. Google gives an Operator whichever they
 * set up, and plenty of Operators have both for one site.
 *
 * An agent, meanwhile, will pass `example.com`, because that is what a person
 * said to it. So a bare domain is matched against the properties the account
 * actually holds, preferring the Domain Property when both exist — it is the
 * broader of the two, and an Operator who wanted the narrower one can name it.
 *
 * ── The fallback, and its one honest use ──
 *
 * Holding a property is not the same as being able to read it. An Operator can
 * have `https://example.com/` verified and `sc-domain:example.com` not, or the
 * reverse, and Search Console answers 403 for the one they cannot read. When the
 * *other* shape of the same site is available, retrying with it turns a refusal
 * into the report the Operator asked for.
 *
 * This is a fallback between two spellings of one Site, and deliberately not a
 * fallback to a smaller answer: ADR-0003 forbids degrading, and nothing here
 * returns less than was asked for. If both shapes refuse, the refusal stands.
 */
import { getDomain } from "tldts";
import { InvalidInputError } from "@/lib/invalid-input-error";
import { UpstreamApiError } from "@/lib/upstream-api-error";
import { inProperty, propertyDomain, propertyRoot } from "@/lib/url-match";
import type { GscProperty, SearchConsoleReader } from "./reader";

/**
 * Is this already a property identifier?
 *
 * A bare domain like `example.com` is not: it is what a person says, and Google
 * has never heard of it.
 */
export function isFormattedSiteUrl(input: string): boolean {
  return input.startsWith("sc-domain:") || isPlatformProperty(input) || /^https?:\/\//.test(input);
}

/** The prefix Google gives a Platform Property, e.g. `sc-creator-profile:tiktok.com/user/xyz`. */
export const PLATFORM_PROPERTY_PREFIX = "sc-creator-profile:";

/**
 * Is this a Platform Property: a YouTube, Instagram, TikTok or X profile
 * verified in Search Console, rather than a website?
 *
 * Search Analytics answers for one like any other property, but nothing that
 * fetches pages, sitemaps or robots.txt applies to it, and it is never the
 * answer to "which property covers example.com".
 */
export function isPlatformProperty(siteUrl: string): boolean {
  return siteUrl.startsWith(PLATFORM_PROPERTY_PREFIX);
}

/** How a Platform Property is named to a reader: its platform, and its handle when Google has one. */
export function platformLabel(property: GscProperty): string {
  const platform = property.platformProperty?.platform ?? "unnamed platform";
  const handle = property.platformProperty?.handle;
  return handle ? `${platform} profile ${handle}` : `${platform} profile`;
}

/**
 * Refuse a Platform Property where a Tool needs a website.
 *
 * Sitemaps, URL Inspection and anything that fetches pages have nothing to work
 * on for a social profile. Said before asking Google, so the answer names the
 * mismatch instead of whatever error Google gives for it.
 */
export function requireWebsiteProperty(siteUrl: string, needs: string): void {
  if (isPlatformProperty(siteUrl)) {
    throw new InvalidInputError(
      `"${siteUrl}" is a Platform Property (a social profile), and this Tool needs a website: ` +
        `${needs}. Use gsc_platform_performance or gsc_search_analytics for a profile.`,
    );
  }
}

/**
 * The registrable domain of either property shape, for comparison.
 *
 * Registrable rather than `hostKey`'s host, because a bare domain is matched to
 * every property of its site: `shop.example.com/` answers for `example.com`.
 */
function domainOfProperty(siteUrl: string): string | null {
  return getDomain(propertyDomain(siteUrl) ?? siteUrl);
}

/**
 * The property matching a bare domain, or `null`.
 *
 * Pure, so the matching rule can be tested without a reader. Preferred, in order:
 * a property this account can read over one it cannot (`siteUnverifiedUser`,
 * which Google answers with nothing), the Domain Property over a URL-Prefix one,
 * and the shortest URL-Prefix — the site's root — over a section of it.
 *
 * Readable first because the Domain Property won outright, so an account holding
 * an unverified `sc-domain:` beside a verified `https://www.` prefix had every
 * Tool answer about the one that returns nothing.
 */
export function matchSiteUrl(input: string, properties: readonly GscProperty[]): string | null {
  if (isFormattedSiteUrl(input)) return input;

  const wanted = getDomain(input);
  if (!wanted) return null;

  // A Platform Property is a social profile, never the property for a domain,
  // even when its identifier spells one (`sc-creator-profile:tiktok.com/...`).
  const candidates = properties.filter(
    (property) => !isPlatformProperty(property.siteUrl) && domainOfProperty(property.siteUrl) === wanted,
  );
  if (candidates.length === 0) return null;

  const rank = (property: GscProperty): [number, number, number] => [
    property.permissionLevel === "siteUnverifiedUser" ? 1 : 0,
    propertyDomain(property.siteUrl) !== null ? 0 : 1,
    property.siteUrl.length,
  ];
  const [best] = [...candidates].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
  return best.siteUrl;
}

/**
 * No property matches what the Operator named.
 *
 * The message lists what they *do* have and names the Tools that still work,
 * because the common cause is not a typo: it is a site the Operator does not
 * hold in Search Console at all, and the useful next step is the
 * credential-free surface rather than a retry.
 *
 * An {@link InvalidInputError} because the caller supplied the value and the
 * caller is who can fix it on the next call — which also makes the message safe
 * to publish through the Tool failure seam.
 */
function siteResolutionError(input: string, available: readonly string[]): InvalidInputError {
  const list = available.length > 0 ? available.join(", ") : "(none)";
  return new InvalidInputError(
    `No Search Console property found for "${input}". Properties this Google account can read: ${list}. ` +
      `Google only exposes properties the account has access to, so the gsc_* Tools cannot run for this site. ` +
      `You can still audit "${input}" with no Google access at all: seo_analyze_page, seo_crawlability_audit, ` +
      `seo_schema_detection, seo_eeat_score, seo_geo_score, seo_security_headers, seo_llms_txt and crawl_site. ` +
      `If you do own this site, pass one of the identifiers above exactly as printed.`,
  );
}

/**
 * The property identifier to use for what the Operator named.
 *
 * An already-formatted identifier is returned untouched and costs no API call —
 * an agent that pasted one from `gsc_list_properties` should not pay for a
 * lookup.
 */
export async function resolveSiteUrl(
  reader: SearchConsoleReader,
  input: string,
): Promise<string> {
  if (isFormattedSiteUrl(input)) return input;

  const properties = await reader.listProperties();
  const matched = matchSiteUrl(input, properties);
  if (matched) return matched;

  throw siteResolutionError(
    input,
    properties.map((property) => property.siteUrl),
  );
}

/**
 * The property that covers a page, for a Tool handed a page URL rather than a
 * property.
 *
 * Not {@link resolveSiteUrl}: a page URL starts with `https://`, so it passed as
 * an already-formatted URL-Prefix Property and `https://example.com/pricing` went
 * to Google *as the property*. Google refused it with a 403 for every page but
 * the site's root, which is the one URL that happens to spell its own property.
 *
 * Only properties that can return data are candidates: a Platform Property is a
 * profile, and an unverified one answers 403 for everything. The Domain Property
 * is preferred, as {@link matchSiteUrl} prefers it; among URL-Prefix Properties
 * the longest prefix wins, because it is the one the Operator set up for that
 * section of the site.
 */
export async function resolvePropertyForUrl(
  reader: SearchConsoleReader,
  url: string,
): Promise<string> {
  const properties = await reader.listProperties();
  const covering = properties.filter(
    (property) =>
      !isPlatformProperty(property.siteUrl) &&
      property.permissionLevel !== "siteUnverifiedUser" &&
      inProperty(url, property.siteUrl),
  );
  const domainProperty = covering.find((property) => propertyDomain(property.siteUrl) !== null);
  if (domainProperty) return domainProperty.siteUrl;

  const longest = covering.sort((a, b) => b.siteUrl.length - a.siteUrl.length)[0];
  if (longest) return longest.siteUrl;

  throw siteResolutionError(
    url,
    properties.map((property) => property.siteUrl),
  );
}

/** The other spelling of the same Site, or `null` when there is none. */
export function alternateProperty(siteUrl: string): string | null {
  // A profile has no other spelling: it is not a website.
  if (isPlatformProperty(siteUrl)) return null;
  if (propertyDomain(siteUrl) !== null) return propertyRoot(siteUrl);
  const domain = domainOfProperty(siteUrl);
  return domain ? `sc-domain:${domain}` : null;
}

/**
 * Run a Search Console read against the property the Operator named, retrying
 * once with the other shape of the same Site if Google refuses this one.
 *
 * The retry is only attempted on a refusal — 403 — and never on a 429, a 5xx or
 * a timeout. Retrying those would spend a second request against a quota that is
 * already exhausted, or ask a struggling API the same question twice, and in
 * neither case is the property the problem.
 *
 * If the alternate also refuses, the **original** error is what surfaces. The
 * Operator asked about the property they named, and a message about a property
 * they never mentioned would send them looking in the wrong place.
 */
export async function withPropertyFallback<T>(
  reader: SearchConsoleReader,
  input: string,
  read: (siteUrl: string) => Promise<T>,
): Promise<{ result: T; siteUrl: string }> {
  const siteUrl = await resolveSiteUrl(reader, input);

  try {
    return { result: await read(siteUrl), siteUrl };
  } catch (error) {
    // Not a refusal about the property when Google said the API is disabled:
    // the other shape would be refused for the same reason, and the second
    // request would only delay the sentence that names the fix.
    const refused =
      error instanceof UpstreamApiError &&
      (error.status === 403 || error.status === 401) &&
      error.refusal === null;
    const alternate = refused ? alternateProperty(siteUrl) : null;
    if (!alternate) throw error;

    try {
      return { result: await read(alternate), siteUrl: alternate };
    } catch {
      throw error;
    }
  }
}
