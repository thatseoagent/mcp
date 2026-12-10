import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { defineGoogleTool } from "@/lib/define-tool";
import { toolText } from "@/lib/tool-result";
import { ga4Property, ga4PropertySchema } from "@/lib/google/ga4-tool-shape";
import type { GoogleReader } from "@/lib/google/reader";

export const schema = {
  ...ga4PropertySchema,
  metrics: z.array(z.string()).describe("GA4 metric API names to check together, e.g. ['sessions','keyEvents']."),
  dimensions: z
    .array(z.string())
    .optional()
    .describe("GA4 dimension API names to check together, e.g. ['landingPage','country']."),
};

export const metadata: ToolMetadata = {
  name: "ga4_check_compatibility",
  description:
    "Ask Analytics whether a set of dimensions and metrics can be reported together " +
    "before running the report. GA4 refuses some combinations outright — a scope " +
    "mismatch between a user-scoped dimension and an event-scoped metric, for " +
    "instance — and this says which field is the problem rather than leaving you with " +
    "a rejected report. Needs the Google login.",
  annotations: {
    title: "Check an Analytics combination",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "check whether these Analytics fields can be combined";

/** Google's own verdict, translated into what the caller should do. */
const VERDICTS: Record<string, string> = {
  COMPATIBLE: "can be used with the rest of this combination",
  INCOMPATIBLE: "cannot — drop it, or drop what conflicts with it",
};

interface Verdict {
  name: string;
  /** `undefined` when Google's answer did not mention the field at all. */
  compatibility?: string;
}

/**
 * Google's verdict on each field the caller named, in the caller's order.
 *
 * Google answers for its whole catalog — every dimension and metric the property
 * has, each marked against the fields asked about — so a combination GA4
 * accepts still comes back with unrelated fields marked INCOMPATIBLE. Reading
 * every INCOMPATIBLE entry as the verdict blamed the caller's combination on
 * fields they never asked about.
 */
function verdictsFor(
  catalog: Array<{ apiName?: string; compatibility?: string }>,
  asked: readonly string[],
): Verdict[] {
  return asked.map((name) => ({
    name,
    compatibility: catalog.find((entry) => entry.apiName === name)?.compatibility,
  }));
}

export async function handler(
  { propertyId, metrics, dimensions }: InferSchema<typeof schema>,
  google: GoogleReader,
) {
  const { property, header } = ga4Property(propertyId, { title: "ANALYTICS COMPATIBILITY" });

  const result = await google.analytics.checkCompatibility({ property, metrics, dimensions });

  const dimensionVerdicts = verdictsFor(
    (result.dimensionCompatibilities ?? []).map((entry) => ({
      apiName: entry.dimensionMetadata?.apiName,
      compatibility: entry.compatibility,
    })),
    dimensions ?? [],
  );
  const metricVerdicts = verdictsFor(
    (result.metricCompatibilities ?? []).map((entry) => ({
      apiName: entry.metricMetadata?.apiName,
      compatibility: entry.compatibility,
    })),
    metrics,
  );

  const asked = [...dimensionVerdicts, ...metricVerdicts];
  const incompatible = asked.filter((entry) => entry.compatibility === "INCOMPATIBLE").map((entry) => entry.name);
  const unreported = asked.filter((entry) => entry.compatibility === undefined).map((entry) => entry.name);

  const lines: string[] = [...header];
  lines.push(`Metrics asked about: ${metrics.join(", ")}`);
  if (dimensions && dimensions.length > 0) {
    lines.push(`Dimensions asked about: ${dimensions.join(", ")}`);
  }

  lines.push("");
  if (incompatible.length > 0) {
    lines.push(`GA4 will refuse this combination because of: ${incompatible.join(", ")}.`);
    lines.push("");
    lines.push("This is a scope conflict rather than a missing field: GA4 will not report a");
    lines.push("user-scoped dimension alongside an event-scoped metric, and similar pairs.");
    lines.push("Drop one side, or run two reports.");
  } else if (unreported.length > 0) {
    // Not "reportable": a field GA4 did not mention is usually a name this
    // property does not have, and ga4_run_report would refuse that too.
    lines.push(`GA4 gave no verdict for: ${unreported.join(", ")}.`);
    lines.push("A field missing from its answer is usually a name this property does not have;");
    lines.push("check the spelling with ga4_metadata. Nothing else asked about conflicts.");
  } else {
    lines.push("This combination is reportable. Every field GA4 was asked about works with the");
    lines.push("others, so ga4_run_report will accept it.");
  }

  const detail = (heading: string, entries: Verdict[]): string[] => {
    if (entries.length === 0) return [];
    const out = ["", `=== ${heading} ===`];
    for (const entry of entries) {
      const verdict = entry.compatibility ?? "not reported";
      out.push(`  ${entry.name}: ${verdict}${VERDICTS[verdict] ? ` — ${VERDICTS[verdict]}` : ""}`);
    }
    return out;
  };

  lines.push(...detail("DIMENSIONS", dimensionVerdicts));
  lines.push(...detail("METRICS", metricVerdicts));

  return toolText(lines.join("\n"));
}

export default defineGoogleTool(
  FAILURE_CONTEXT,
  { toolName: "ga4_check_compatibility", domainOf: () => null },
  handler,
);
