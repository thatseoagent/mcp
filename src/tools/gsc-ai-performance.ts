import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { defineGoogleTool } from "../lib/define-tool";
import { toolText } from "../lib/tool-result";
import { basisSection } from "../lib/render-basis";
import { withheld } from "../lib/render-list";
import { fetchRows, gscWindowSchema, readAgain } from "../lib/google/gsc-tool-shape";
import {
  beforeGenerativeAiData,
  generativeAiWindow,
  GENERATIVE_AI_TYPES,
} from "../lib/google/generative-ai-scope";
import { ctrText, metricsOf, percentOf } from "../lib/google/gsc-analysis";
import { joinByPage } from "../lib/google/surface-join";
import type { GoogleReader } from "../lib/google/reader";

export const schema = {
  ...gscWindowSchema,
  type: z
    .enum(GENERATIVE_AI_TYPES)
    .optional()
    .describe(
      "Which surface's AI features to read. `web` (default) is AI Overviews and AI Mode on " +
        "text search, `webMultimodal` the same for searches made with an image, `discover` " +
        "the generative features in the Discover feed.",
    ),
};

export const metadata: ToolMetadata = {
  name: "gsc_ai_performance",
  description:
    "How the site does in Google's AI features, measured by Google: clicks, impressions " +
    "and CTR from AI Overviews and AI Mode (or Discover's generative features), per page, " +
    "set against the same pages' whole search numbers. This is Search Console's own " +
    "generative AI data, not an estimate from page signals. No average position and no " +
    "queries: Google does not report either for AI features. Data starts 2026-05-18. " +
    "Needs the Google login; without it this Tool says so.",
  annotations: {
    title: "Read Google AI Overviews and AI Mode performance",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "read this site's performance in Google's AI features";

const MAX_SHOWN = 25;

export async function handler(args: InferSchema<typeof schema>, google: GoogleReader) {
  const type = args.type ?? "web";

  const ai = await fetchRows(google.searchConsole, args, {
    dimensions: ["page"],
    type,
    scope: "generativeAi",
    title: "GOOGLE AI FEATURES PERFORMANCE",
  });

  const lines = [...ai.header];
  lines.push(`Surface: ${type}, generative AI features only`);
  const early = beforeGenerativeAiData(ai.startDate);
  if (early) lines.push(early);
  lines.push("");

  if (ai.rows.length === 0) {
    lines.push("No generative AI impressions for this property in this window.");
    lines.push("");
    lines.push("Google returns no rows when none of the property's pages was shown in its AI");
    lines.push("features in these dates. That is a fact about this window rather than about the");
    lines.push("site: widen it before concluding anything.");
    lines.push(...ai.footer);
    return toolText(lines.join("\n"));
  }

  // The comparison reads cover only the days Google has AI data for. Over the
  // whole window, overall numbers from before 2026-05-18 would sit in the
  // denominator with no AI numbers to match, and every share would come out low.
  const compared = generativeAiWindow(ai);
  const [aiTotalRows, overallTotalRows, overallPages] = await Promise.all([
    readAgain(google.searchConsole, ai, { type, scope: "generativeAi", rowLimit: 1 }),
    readAgain(google.searchConsole, ai, { type, rowLimit: 1, window: compared }),
    readAgain(google.searchConsole, ai, { dimensions: ["page"], type, window: compared }),
  ]);

  const aiTotal = metricsOf(aiTotalRows);
  const overall = metricsOf(overallTotalRows);

  lines.push("=== SITE ===");
  if (compared.startDate !== ai.startDate) {
    lines.push(`Shares compare ${compared.startDate} to ${compared.endDate}, the days with AI data.`);
  }
  lines.push(`AI features: ${aiTotal.clicks} clicks, ${aiTotal.impressions} impressions, ${ctrText(aiTotal)} CTR`);
  lines.push(`All of ${type}: ${overall.clicks} clicks, ${overall.impressions} impressions, ${ctrText(overall)} CTR`);
  lines.push(
    `Share from AI features: ${percentOf(aiTotal.impressions, overall.impressions)} of impressions, ` +
      `${percentOf(aiTotal.clicks, overall.clicks)} of clicks`,
  );

  const pages = joinByPage(ai.rows, overallPages);
  lines.push("");
  lines.push(`=== PAGES SHOWN IN AI FEATURES (${pages.length}) ===`);
  lines.push("page — AI impressions / AI clicks / AI CTR — share of the page's impressions / page CTR overall");
  for (const page of pages.slice(0, MAX_SHOWN)) {
    const whole = page.other
      ? `${percentOf(page.focus.impressions, page.other.impressions)} / ${ctrText(page.other)}`
      : "not in the overall read";
    lines.push(
      `  ${page.page} — ${page.focus.impressions} / ${page.focus.clicks} / ${ctrText(page.focus)} — ${whole}`,
    );
  }
  lines.push(...withheld(pages.length, MAX_SHOWN, { noun: "pages" }));

  lines.push("");
  lines.push("=== READING THESE ===");
  lines.push("No position column and no queries: Google reports neither for its AI features.");
  lines.push("The share columns set AI numbers beside the whole surface for the same page and");
  lines.push("days, which is the comparison that says how much of a page's visibility comes");
  lines.push("from AI features.");

  lines.push(
    ...basisSection(ai.basis, {
      read: [
        `${overallPages.length} page row(s) for the whole ${type} surface, ${compared.startDate} to ` +
          `${compared.endDate}, read to compare against.`,
      ],
      limits: [
        "These are Google's figures for its own AI features. They say nothing about other " +
          "AI assistants; ga4_ai_traffic and site_ai_crawler_traffic cover those.",
      ],
    }),
  );
  return toolText(lines.join("\n"));
}

export default defineGoogleTool(
  FAILURE_CONTEXT,
  { toolName: "gsc_ai_performance", domainOf: (args) => args.siteUrl ?? null },
  handler,
);
