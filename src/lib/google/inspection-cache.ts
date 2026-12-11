/**
 * One URL Inspection per URL per window, however it is asked for.
 *
 * ── Why this exists on top of the Tool cache ──
 *
 * The Tool cache keys on a Tool's whole argument list, so it saves a repeat of
 * the *same* call. URL Inspection is not asked for that way. `gsc_inspect_url`
 * takes one URL and `gsc_bulk_url_inspection` takes a list, and the lists
 * overlap: an Operator inspects twenty URLs, adds one, and asks again. To the
 * Tool cache that is a different call, so all twenty-one go to Google.
 *
 * That matters more than an ordinary cache miss because URL Inspection is
 * **rationed**: Google allows a fixed number of inspections per property per
 * day, and unlike a slow request a spent one does not come back. An Operator who
 * re-runs a bulk inspection twice can exhaust a day's budget on a question they
 * already had the answer to.
 *
 * So the unit of caching here is the URL, not the call. Both Tools go through
 * this, and neither knows which of its URLs were actually fetched.
 *
 * ── In process, not in the database ──
 *
 * An inspection is a statement about how Google sees a URL *right now*, and
 * "right now" moves: an Operator who fixes a `noindex` and re-inspects wants the
 * new verdict, not yesterday's. An hour is long enough to cover the working
 * session that spends the budget and short enough that a fix is visible within
 * one. Persisting it would make the stale window survive restarts, which is the
 * opposite of what an Operator debugging indexing wants.
 */
import { createSingleFlightCache } from "@/lib/single-flight";
import { InvalidInputError } from "@/lib/invalid-input-error";
import { inProperty, propertyDomain } from "@/lib/url-match";
import type { SearchConsoleReader, UrlInspection } from "./reader";

/** How long one URL's verdict is reused. See the module header for why an hour. */
const INSPECTION_TTL_MS = 60 * 60 * 1000;

const inspections = createSingleFlightCache<UrlInspection>({
  ttlMs: INSPECTION_TTL_MS,
  // A bulk inspection can carry a lot of URLs, and an Operator may work across
  // several properties in a session. Generous, and still bounded.
  maxEntries: 2_000,
});

/**
 * Inspect a URL, or reuse a verdict from this window.
 *
 * The property is part of the key as well as the URL: the same URL can sit under
 * more than one property an Operator holds, and Google's answer is scoped to the
 * property it was asked about.
 *
 * Holding the in-flight promise rather than the resolved value is what makes a
 * bulk inspection that lists one URL twice spend one inspection rather than two.
 */
export function inspectUrlOnce(
  reader: SearchConsoleReader,
  siteUrl: string,
  url: string,
): Promise<UrlInspection> {
  // Google refuses a URL outside the property with a 403 that reads "You do not
  // own this site", which sends an Operator who does own it off to re-run the
  // login. Asked here instead, it costs no inspection and says what is wrong.
  if (!inProperty(url, siteUrl)) return Promise.reject(outsideProperty(url, siteUrl));
  return inspections.run(`${siteUrl} ${url}`, () => reader.inspectUrl(siteUrl, url));
}

/**
 * The sentence for a URL its property does not cover.
 *
 * The usual case is `https://example.com/` under `https://www.example.com/`: the
 * same site, spelt the way the prefix does not. That spelling is offered, since
 * it is almost always the URL Google indexes.
 */
function outsideProperty(url: string, siteUrl: string): InvalidInputError {
  let suggestion = "";
  if (propertyDomain(siteUrl) === null) {
    try {
      const page = new URL(url);
      const prefix = new URL(siteUrl);
      const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");
      if (bare(page.hostname) === bare(prefix.hostname)) {
        suggestion = ` Inspect ${prefix.origin}${page.pathname}${page.search} instead, the spelling this property covers.`;
      }
    } catch {
      // No suggestion for a property that is not a URL; the sentence stands alone.
    }
  }

  return new InvalidInputError(
    `${url} is not inside the property ${siteUrl}, so Google cannot inspect it there. ` +
      "A URL-Prefix Property covers only URLs that start with it, scheme and www included; a " +
      `Domain Property (sc-domain:) covers every host of the domain.${suggestion}`,
  );
}
