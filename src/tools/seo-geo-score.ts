import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { describeCheck, KNOWLEDGE_GRAPH_POINTS } from "@/lib/analyzers/geo-analyzer";
import { checkTechnicalRequirements } from "@/lib/analyzers/technical-requirements";
import { refusalText } from "@/lib/page-reachability";
import { textOrEmpty } from "@/lib/well-known";
import { readGeo } from "@/lib/geo-reading";
import { renderVerdict } from "@/lib/render-check";
import { renderCoverage } from "@/lib/render-scored-checks";
import { defineCachedTool } from "@/lib/define-tool";
import { domainFromUrl, refreshable } from "@/lib/with-cache";
import { toolError, toolText } from "@/lib/tool-result";

export const schema = {
  ...refreshable,
  url: z
    .url()
    .describe("The full URL of the page, e.g. https://example.com/pricing."),
};

export const metadata: ToolMetadata = {
  name: "seo_geo_score",
  description:
    "Score a page on the signals that correlate with being cited by AI answer " +
    "engines: structured data, freshness, content structure, AI crawler access, " +
    "authorship, technical health, citability and query coverage. A directional " +
    "reading of signals we can see, not a measurement of how any AI system behaves. " +
    "Needs no credentials and no database; one further check, whether Google holds a " +
    "Knowledge Graph entity for the brand, runs only where GOOGLE_KG_API_KEY is set " +
    "and is left out of the score entirely where it is not.",
  annotations: {
    title: "Score GEO signals",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "compute the GEO score for this URL";

/** The score is always reported out of this, whatever was applicable. */
const MAX_SCORE = 100;

export default defineCachedTool(FAILURE_CONTEXT, { toolName: "seo_geo_score", domainOf: domainFromUrl }, async ({ url }: InferSchema<typeof schema>) => {
  const read = await readGeo(url);
  if (!read.ok) {
    return toolError(
      refusalText(
        "=== GEO SCORE ===",
        url,
        read.page,
        "No GEO checks were run. Every one of them measures the page's content,\n" +
          "so scoring an unreadable URL would describe an error page, not the site.",
      ),
    );
  }

  const { doc, httpStatus, responseHeaders, robotsRead, brandName, contentAge } = read;
  const pageType = doc.identity.kind;
  const {
    score,
    grade,
    earned,
    applicableMax,
    naPoints,
    unevaluatedPoints,
    categories,
    recommendations,
    knowledgeGraph,
  } = read.reading;

  // Google's three technical requirements, evaluated once and reported first. They
  // are prerequisites, not improvements: the GEO score still runs, because a 500
  // today does not make the analysis wrong, only premature — but a reader told
  // "GEO 62 / Moderate" who finds the blocker thirty checks down has been told the
  // wrong thing first.
  const requirements = checkTechnicalRequirements({
    httpStatus,
    // `textOrEmpty` here keeps the retired behaviour exactly, and that is a limit
    // on this port rather than an endorsement: `googlebotAllowed` reads an empty
    // string as "no robots.txt, so nothing is disallowed", which is right for a 404
    // and a claim we did not establish for a 5xx. It is a gate rather than a scored
    // check, so it neither moves a number nor blocks an audit.
    robotsTxt: textOrEmpty(robotsRead),
    page: doc,
    url,
    responseHeaders,
  });

  const lines: string[] = [];
  if (!requirements.met) {
    lines.push("=== BEFORE ANYTHING ELSE ===");
    lines.push(requirements.blocker!);
    for (const requirement of requirements.requirements) {
      lines.push(`  ${requirement.met ? "✓" : "✗"} ${requirement.label} — ${requirement.detail}`);
    }
    lines.push("");
  }

  lines.push("Note: GEO (Generative Engine Optimization) is an emerging concept without");
  lines.push("official scoring guidelines from Google, Bing, or other AI engines. This score");
  lines.push("is a heuristic based on observed factors that correlate with AI citation patterns.");
  lines.push("Treat as directional guidance, not a validated metric.\n");

  lines.push("=== GEO SCORE ===");
  lines.push(`Grade: ${grade}`);
  lines.push(`Score: ${score} / ${MAX_SCORE} (${score}%)`);
  lines.push(`Applicable: ${earned} / ${applicableMax} raw points earned`);
  // Both sentences come from `renderCoverage` now. They were written out here, and
  // in `ai-visibility-score`, and in `seo-llms-txt`, and by the two agent tiers via
  // the shared renderer — five surfaces, four wordings for two facts. The only
  // difference that carried meaning was the page type, which is the detail clause.
  lines.push(
    ...renderCoverage(
      { notApplicable: naPoints, notEvaluated: unevaluatedPoints },
      {
        subject: "this page",
        notApplicableDetail: `They were N/A for '${pageType}' pages, so this score is not comparable to a run on a different page type.`,
      },
    ),
  );
  lines.push(`Page Type: ${pageType}`);
  // Said out loud because it changes how the findings below should be read.
  lines.push(`Content Age: ${contentAge.tier} — ${contentAge.evidence}`);

  // `null` means no key configured, so there is no check to report. The points
  // come from the check rather than from a literal: `+5 pts` here was the fourth
  // place the number 5 was written.
  if (knowledgeGraph) {
    lines.push(
      `Knowledge Graph: ${
        knowledgeGraph.status === "not-evaluated"
          ? `? not run — ${knowledgeGraph.detail} (0 pts, excluded)`
          : knowledgeGraph.passed
            ? `✓ "${brandName}" found (+${KNOWLEDGE_GRAPH_POINTS} pts)`
            : `✗ "${brandName}" not found (0 pts)`
      }`,
    );
  }

  lines.push("\n=== CATEGORY BREAKDOWN ===");
  for (const category of categories) {
    lines.push(`\n${category.name}: ${category.score} / ${category.maxScore}`);
    for (const check of category.checks) {
      const { mark, words } = renderVerdict(check);
      lines.push(`  ${mark} ${describeCheck(check)} (${words ?? `${check.points} pts`})`);
      if (check.detail) lines.push(`     ${check.detail}`);
    }
  }

  lines.push("\n=== RECOMMENDATIONS ===");
  for (const recommendation of recommendations) {
    lines.push(recommendation);
  }

  return toolText(lines.join("\n"));
});
