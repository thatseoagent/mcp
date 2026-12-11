import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { defineGoogleTool } from "@/lib/define-tool";
import { refreshable } from "@/lib/with-cache";
import { toolText } from "@/lib/tool-result";
import { basisSection, type Basis } from "@/lib/render-basis";
import { InvalidInputError } from "@/lib/invalid-input-error";
import { resolveWindow } from "@/lib/google/gsc-dates";
import { fetchRows, gscDatesSchema, readAgain } from "@/lib/google/gsc-tool-shape";
import { isPlatformProperty, platformLabel } from "@/lib/google/property";
import { ctrText, keyOf, metricsOf, positionText } from "@/lib/google/gsc-analysis";
import type { GoogleReader, GscProperty } from "@/lib/google/reader";

export const schema = {
  ...refreshable,
  // `profile` rather than `siteUrl`: every other gsc_* Tool accepts a bare
  // domain under that name, and a profile is never one.
  profile: z
    .string()
    .optional()
    .describe(
      "One Platform Property, exactly as gsc_list_properties prints it " +
        "(`sc-creator-profile:...`). Omit to read every one this account holds.",
    ),
  ...gscDatesSchema,
};

export const metadata: ToolMetadata = {
  name: "gsc_platform_performance",
  description:
    "How the Operator's social profiles do in Google Search: clicks, impressions, CTR and " +
    "the top queries for each YouTube, Instagram, TikTok or X profile verified in Search " +
    "Console as a Platform Property. Reads every one the account holds, or the one named. " +
    "Needs the Google login.",
  annotations: {
    title: "Read social profile performance in Google Search",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "read your social profiles' performance in Google Search";

const TOP_QUERIES = 10;

/** A query Google returned as `<number>: <text>`. */
const NUMBERED_QUERY = /^\d+: /;

/** The profiles to read: the one named, or all of them. */
function chosen(platforms: readonly GscProperty[], profile: string | undefined): readonly GscProperty[] {
  if (!profile) return platforms;

  const match = platforms.find((property) => property.siteUrl === profile);
  if (match) return [match];

  throw new InvalidInputError(
    `"${profile}" is not a Platform Property this Google account holds. ` +
      (platforms.length > 0
        ? `Platform Properties it can read: ${platforms.map((property) => property.siteUrl).join(", ")}.`
        : "It holds none."),
  );
}

export async function handler(
  { profile, startDate, endDate, days }: InferSchema<typeof schema>,
  google: GoogleReader,
) {
  const platforms = (await google.searchConsole.listProperties()).filter((property) =>
    isPlatformProperty(property.siteUrl),
  );

  const lines: string[] = ["=== SOCIAL PROFILES IN GOOGLE SEARCH ==="];

  if (platforms.length === 0 && !profile) {
    lines.push("");
    lines.push("This Google account holds no Platform Properties, so there is nothing to read.");
    lines.push("");
    lines.push("A YouTube, Instagram, TikTok or X profile becomes one when it is added and verified");
    lines.push("in Search Console. Google does not allow adding them through the API, so that step");
    lines.push("is in https://search.google.com/search-console.");
    return toolText(lines.join("\n"));
  }

  const profiles = chosen(platforms, profile);
  const window = resolveWindow({ startDate, endDate, days });
  lines.push(`Window: ${window.startDate} to ${window.endDate}`);
  for (const note of window.notes) {
    lines.push("");
    lines.push(`Note: ${note}`);
  }

  // Every query for each profile, not the top ten: a read cut at ten rows would
  // be a truncated read, and the basis would have to say so. The top ten are
  // chosen from the whole answer.
  const reads = await Promise.all(
    profiles.map(async (property) => {
      const args = { siteUrl: property.siteUrl, startDate, endDate, days };
      const queries = await fetchRows(google.searchConsole, args, {
        dimensions: ["query"],
        title: "PROFILE",
      });
      const total = await readAgain(google.searchConsole, queries, { rowLimit: 1 });
      return { property, total, queries };
    }),
  );

  for (const { property, total, queries } of reads) {
    lines.push("");
    lines.push(`Property: ${property.siteUrl}`);
    lines.push(`  Platform: ${platformLabel(property)}`);
    if (total.length === 0) {
      lines.push("  No search impressions in this window.");
      continue;
    }
    const metrics = metricsOf(total);
    lines.push(
      `  ${metrics.clicks} clicks, ${metrics.impressions} impressions, ${ctrText(metrics)} CTR, ` +
        `position ${positionText(total[0])}`,
    );
    const top = [...queries.rows].sort((a, b) => b.clicks - a.clicks).slice(0, TOP_QUERIES);
    if (top.length > 0) {
      lines.push(`  Top queries of ${queries.rows.length} — clicks / impressions / CTR / avg position:`);
      for (const row of top) {
        lines.push(
          `    ${keyOf(row)} — ${row.clicks} / ${row.impressions} / ${ctrText(metricsOf([row]))} / ${positionText(row)}`,
        );
      }
      // Google returns some profile queries as `10083: analytics seo team`, and
      // the same text under two numbers. It does not document the prefix, so the
      // rows are printed as Google sent them, and said so, rather than stripped
      // and summed on a guess about what the number means.
      if (top.some((row) => NUMBERED_QUERY.test(keyOf(row)))) {
        lines.push(
          "  Some queries come back from Google with a numeric prefix (`12345: text`) that it does not " +
            "document, so the same words can appear on more than one row. They are shown as Google sent them.",
        );
      }
    }
  }

  // One limit about Search Console's withheld queries, however many profiles fed
  // it: it is owned by the rows' basis, and said once.
  const parts: Basis[] = reads.map(({ property, queries }, index) => ({
    read: queries.basis.read.map((line) => `${property.siteUrl}: ${line}`),
    ...(index === 0 ? { limits: queries.basis.limits } : {}),
  }));
  lines.push(...basisSection(...parts));
  return toolText(lines.join("\n"));
}

export default defineGoogleTool(
  FAILURE_CONTEXT,
  { toolName: "gsc_platform_performance", domainOf: () => null },
  handler,
);
