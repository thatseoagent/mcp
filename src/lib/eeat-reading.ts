/**
 * A page's E-E-A-T score, read the one way.
 *
 * Out of `seo_eeat_score` so `run_site_audit` scores the home page the same way
 * the Tool does.
 *
 * The I/O lives here, not in the analyzer. It used to sit inside it, so an
 * Analyzer — pure, stateless and network-free by GLOSSARY.md — fetched twice:
 * the page, and then the site home for the trust-page questions.
 */
import { scoreEeat, type EeatAnalysisResult } from "./analyzers/eeat-analyzer";
import { readPage } from "./analyzers/parsed-page";
import { fetchHtml, validateUrl } from "./http-client";
import { resolveTrustPages, showsTrustPage } from "./site-trust-pages";

export async function readEeat(url: string): Promise<EeatAnalysisResult> {
  validateUrl(url);
  const html = await fetchHtml(url);

  // One read of the document, shared by the trust-page check here and every
  // scorer inside `scoreEeat`.
  const page = readPage(url, html);

  // A link on this page settles it; only its absence sends us to the home. See
  // `site-trust-pages.ts` for why the evidence is asymmetric.
  const trustPages = await resolveTrustPages(url, {
    privacy: showsTrustPage(page, "privacy"),
    about: showsTrustPage(page, "about"),
    contact: showsTrustPage(page, "contact"),
  });

  return scoreEeat({ page, trustPages });
}
