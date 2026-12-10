/**
 * Rendering one sitemap's record, shared by the two sitemap Tools.
 *
 * ── The counts are strings, and that is Google's doing ──
 *
 * `submitted`, `warnings` and `errors` all arrive as strings from the Search
 * Console API. Comparing them as numbers without converting is how `"9" > "10"`
 * becomes true, so the conversion happens here once rather than at each
 * reader's discretion.
 *
 * ── An absent count is not zero ──
 *
 * Google omits `contents` for a sitemap it has not downloaded yet. Printing
 * `0 submitted` then reports a sitemap Google has not looked at as an empty
 * one, so it is said as "not reported yet" instead.
 *
 * ── `indexed` is never read ──
 *
 * Google's reference marks `contents[].indexed` "Deprecated; do not use", and
 * the API sends `0` in it for sitemaps whose pages are indexed. Reading it
 * reported "229 submitted, 0 indexed" for a site whose pages URL Inspection
 * found indexed, and called that worth looking at. Indexing is said to be
 * unreported here, with the Tools that do measure it.
 */
import type { Sitemap } from "./reader";

function count(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function orNotReported(value: number | null, unit: string): string {
  return value === null ? `not reported yet` : `${value} ${unit}`;
}

/** One sitemap, as lines. */
export function renderSitemap(sitemap: Sitemap): string[] {
  const lines: string[] = [];

  lines.push(sitemap.path ?? "(no path reported)");
  if (sitemap.isSitemapsIndex) {
    // Worth saying: an index's own counts describe its children collectively,
    // and an Operator comparing it against one child's numbers is comparing
    // different things.
    lines.push("  This is a sitemap index; the counts below cover the sitemaps it lists.");
  }
  lines.push(`  Type: ${sitemap.type ?? "not reported"}`);
  lines.push(`  Last submitted: ${sitemap.lastSubmitted ?? "not reported"}`);
  lines.push(
    `  Last downloaded by Google: ${sitemap.lastDownloaded ?? "never — Google has not fetched it yet"}`,
  );

  if (sitemap.isPending) {
    lines.push("  Google has this sitemap queued and has not processed it yet.");
  }

  const warnings = count(sitemap.warnings);
  const errors = count(sitemap.errors);
  lines.push(`  Warnings: ${orNotReported(warnings, "")}`.trimEnd());
  lines.push(`  Errors: ${orNotReported(errors, "")}`.trimEnd());
  if (errors !== null && errors > 0) {
    lines.push("  Errors mean Google could not read part of this sitemap; open it in Search");
    lines.push("  Console to see which lines.");
  }

  const contents = sitemap.contents ?? [];
  if (contents.length === 0) {
    lines.push("  URL counts: not reported yet — Google reports these once it has processed the file.");
    return lines;
  }

  for (const entry of contents) {
    lines.push(`  ${entry.type ?? "urls"}: ${orNotReported(count(entry.submitted), "submitted")}`);
  }
  lines.push(
    "  Indexed: not reported. Google retired this API's indexed count and sends 0 in its place;",
  );
  lines.push(
    "  gsc_index_coverage_analysis and gsc_bulk_url_inspection ask Google page by page.",
  );

  return lines;
}
