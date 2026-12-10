import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { defineGoogleTool } from "@/lib/define-tool";
import { toolText } from "@/lib/tool-result";
import { UpstreamApiError } from "@/lib/upstream-api-error";
import { fetchAgain, fetchRows, gscWindowSchema, type FetchedRows } from "@/lib/google/gsc-tool-shape";
import {
  brandedSplit,
  ctrText,
  isBranded,
  keyOf,
  percentOf,
  totalsOf,
  type Totals,
} from "@/lib/google/gsc-analysis";
import type { GoogleReader, SearchAnalyticsRow } from "@/lib/google/reader";

export const schema = {
  ...gscWindowSchema,
  brandTerms: z
    .array(z.string())
    .optional()
    .describe(
      "What your brand is called, including misspellings people search for. Only used when " +
        "Google's own branded classification is not available for this property: then the " +
        "split is word matching against these terms, and without them there is nothing to " +
        "split on. Deriving them from the domain gets `johndoe` right and `acme-group-uk` wrong.",
    ),
};

export const metadata: ToolMetadata = {
  name: "gsc_branded_split",
  description:
    "Split search performance into people looking for you by name and people who found " +
    "you some other way. The unbranded half is what SEO actually moved; the branded " +
    "half mostly follows what marketing did elsewhere. Uses Google's own branded-query " +
    "classification from the Search Console API when the property has it, and says so; " +
    "otherwise falls back to matching the brand terms given, and says that instead. " +
    "Needs the Google login.",
  annotations: {
    title: "Split branded from unbranded search",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "split this site's branded and unbranded search performance";

/**
 * The first day Google's branded classification covers.
 *
 * The API reference: "Data is available starting February 21, 2026, and only
 * for top-level properties with sufficient query and impression volume."
 */
const CLASSIFICATION_START = "2026-02-21";

/** Google's two values for the `brandedClassification` dimension. */
const BRANDED = "BRANDED";
const NON_BRANDED = "NON_BRANDED";

const GOOGLE_METHOD_NOTE =
  "Method: Google's own branded-query classification (`brandedClassification` in the Search " +
  "Console API).";

/**
 * Why a split is ours rather than Google's.
 *
 * Google answers with no rows when it has not classified the property, and does
 * not say why. The reasons it documents are named, so a reader does not take
 * "no classification" for "no branded search".
 */
const APPROXIMATION_NOTE =
  "Method: this server's approximation, matching the brand terms given. Google's branded " +
  "classification gave nothing for this property and window, and its numbers can differ " +
  "from these. Google only classifies top-level properties with enough query and impression " +
  `volume, from ${CLASSIFICATION_START} on: a URL-prefix property under a path, or a subdomain ` +
  "property, never gets it.";

function splitLine(label: string, totals: Totals, clicksWhole: number, queries?: number): string {
  return (
    `${label}: ${Math.round(totals.clicks)} clicks (${percentOf(totals.clicks, clicksWhole)}), ` +
    `${Math.round(totals.impressions)} impressions, ` +
    `${ctrText(totals)} CTR, position ${totals.position.toFixed(1)}` +
    (queries === undefined ? "" : ` — ${queries} queries`)
  );
}

/**
 * Google's classification, or `null` when Google will not classify this
 * property.
 *
 * Google documents "no rows" for a property it has not classified. A 400 is
 * treated the same way, because the request is well formed for every property
 * and the only thing that can make it bad is the property: a URL-path or
 * subdomain property, which never gets the classification. Every other failure,
 * including a refusal, stands.
 */
async function readClassification(
  google: GoogleReader,
  args: InferSchema<typeof schema>,
): Promise<FetchedRows | null> {
  try {
    return await fetchRows(google.searchConsole, args, {
      dimensions: ["brandedClassification"],
      rowLimit: 10,
      title: "BRANDED AND UNBRANDED SEARCH",
    });
  } catch (error) {
    if (error instanceof UpstreamApiError && error.status === 400) return null;
    throw error;
  }
}

/** Said under either method, because the reading does not depend on who split it. */
const WHAT_THIS_IS_FOR = [
  "",
  "=== WHAT THIS IS FOR ===",
  "Branded search mostly measures how many people already know the name, so it moves",
  "with advertising, press and word of mouth rather than with anything done to the",
  "pages. The unbranded half is the one SEO work shows up in — and it is the half to",
  "watch when judging whether a change helped.",
  "",
  "A high branded share is not a fault. It is normal for a well-known business, and",
  "normal for a very small site whose only visitors are people who were told about",
  "it. The number to compare is this site against itself over time.",
];

function rowsFor(rows: readonly SearchAnalyticsRow[], value: string): SearchAnalyticsRow[] {
  return rows.filter((row) => keyOf(row) === value);
}

export async function handler(args: InferSchema<typeof schema>, google: GoogleReader) {
  // Google's classification first: one request, grouped by the dimension, so
  // each half comes back as one row.
  const classified = await readClassification(google, args);

  const terms = (args.brandTerms ?? []).filter((term) => term.trim().length > 0);
  const known = (classified?.rows ?? []).filter((row) => [BRANDED, NON_BRANDED].includes(keyOf(row)));

  if (classified && known.length > 0) {
    const branded = totalsOf(rowsFor(known, BRANDED));
    const unbranded = totalsOf(rowsFor(known, NON_BRANDED));
    const clicks = branded.clicks + unbranded.clicks;
    const impressions = branded.impressions + unbranded.impressions;

    const lines = [...classified.header];
    lines.push("");
    lines.push(GOOGLE_METHOD_NOTE);
    if (classified.startDate < CLASSIFICATION_START) {
      lines.push(
        `Google classifies queries from ${CLASSIFICATION_START} on, so the days before it in this ` +
          "window are not in either half.",
      );
    }
    if (terms.length > 0) {
      lines.push("The brand terms given were not needed: Google's classification is used instead.");
    }
    lines.push("");
    lines.push("=== SPLIT ===");
    lines.push(splitLine("Branded", branded, clicks));
    lines.push(splitLine("Unbranded", unbranded, clicks));
    lines.push("");
    lines.push(`Impression split: ${percentOf(branded.impressions, impressions)} branded.`);
    lines.push(...WHAT_THIS_IS_FOR);
    lines.push(...classified.footer);
    return toolText(lines.join("\n"));
  }

  // Google has not classified this property for this window. Without terms there
  // is nothing to match the queries against, so they are not asked for.
  if (terms.length === 0) {
    const lines = classified ? [...classified.header, ""] : ["=== BRANDED AND UNBRANDED SEARCH ===", ""];
    lines.push(APPROXIMATION_NOTE);
    lines.push("");
    lines.push("No brand terms were given, so there is nothing to split on.");
    lines.push("Pass `brandTerms`, including the misspellings people actually type.");
    return toolText(lines.join("\n"));
  }

  // Read the queries, against the property already resolved when there is one,
  // so both reads are about one site.
  const queryRead = { dimensions: ["query"], title: "BRANDED AND UNBRANDED SEARCH" };
  const { rows, header, footer } = classified
    ? await fetchAgain(google.searchConsole, classified, args, queryRead)
    : await fetchRows(google.searchConsole, args, queryRead);

  const lines = [...header];
  lines.push("");
  lines.push(APPROXIMATION_NOTE);

  const split = brandedSplit(rows, terms);
  const clicks = split.branded.clicks + split.unbranded.clicks;
  const impressions = split.branded.impressions + split.unbranded.impressions;

  lines.push(`Brand terms: ${terms.join(", ")}`);
  lines.push("");
  lines.push("=== SPLIT ===");
  lines.push(splitLine("Branded", split.branded, clicks, split.brandedQueries));
  lines.push(splitLine("Unbranded", split.unbranded, clicks, split.unbrandedQueries));
  lines.push("");
  lines.push(`Impression split: ${percentOf(split.branded.impressions, impressions)} branded.`);
  lines.push(...WHAT_THIS_IS_FOR);

  // Named because the split is only as good as the terms, and a reader should be
  // able to see whether the matching did what they meant.
  const brandedExamples = rows
    .filter((row) => isBranded(row.keys?.[0] ?? "", terms))
    .slice(0, 5)
    .map((row) => row.keys?.[0] ?? "");
  if (brandedExamples.length > 0) {
    lines.push("");
    lines.push(`Counted as branded, for example: ${brandedExamples.join(", ")}`);
  }

  lines.push(...footer);
  return toolText(lines.join("\n"));
}

export default defineGoogleTool(
  FAILURE_CONTEXT,
  { toolName: "gsc_branded_split", domainOf: (args) => args.siteUrl ?? null },
  handler,
);
