/**
 * Two Search Analytics reads by page, side by side.
 *
 * `gsc_ai_performance` sets the pages Google showed in its AI features beside
 * the same pages' web numbers, and `gsc_multimodal_performance` sets the pages
 * found by image search beside their text search. Both are "read A by page,
 * read B by page, line them up", and both must survive the same two traps:
 *
 *   - A page in A can be absent from B, and a ratio against an absent row is a
 *     number nobody measured. It is `null` here, never `0` or `NaN`.
 *   - The generative AI read has no `position`, so the join carries only the
 *     metrics every read has.
 */
import { keyOf, metricsOf, type Metrics } from "./gsc-analysis";
import type { SearchAnalyticsRow } from "./reader";

export interface JoinedPage {
  page: string;
  /** The read this join is about, e.g. the generative AI scope. */
  focus: Metrics;
  /** The same page in the comparison read, or `null` when it is not there. */
  other: Metrics | null;
}

/**
 * Every page in `focus`, with its row from `other` when there is one, busiest
 * in `focus` first.
 */
export function joinByPage(
  focus: readonly SearchAnalyticsRow[],
  other: readonly SearchAnalyticsRow[],
): JoinedPage[] {
  const byPage = new Map(other.map((row) => [keyOf(row), row]));
  return focus
    .map((row) => {
      const match = byPage.get(keyOf(row));
      return {
        page: keyOf(row),
        focus: metricsOf([row]),
        other: match ? metricsOf([match]) : null,
      };
    })
    .sort((a, b) => b.focus.impressions - a.focus.impressions);
}
