import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { defineGoogleTool } from "@/lib/define-tool";
import { ga4Property, ga4PropertySchema } from "@/lib/google/ga4-tool-shape";
import { toolText } from "@/lib/tool-result";
import { readReport, renderReport, reportBasis } from "@/lib/google/ga4-report";
import { basisSection } from "@/lib/render-basis";
import type { GoogleReader } from "@/lib/google/reader";

export const schema = {
  ...ga4PropertySchema,
  dimensions: z
    .array(z.string())
    .optional()
    .describe("Realtime API dimension names, e.g. ['unifiedScreenName','country']. Realtime has far fewer fields than reports. Default ['unifiedScreenName']: the page title on a website (screen name in an app), not its URL."),
  metrics: z
    .array(z.string())
    .optional()
    .describe("Realtime API metric names, e.g. ['activeUsers','eventCount']. Realtime has no `sessions`. Default ['activeUsers']."),
  limit: z.number().int().min(1).optional().describe("How many rows, all of them printed. Default 20."),
};

export const metadata: ToolMetadata = {
  name: "ga4_get_realtime",
  description:
    "Who is on the site right now, from Analytics' realtime report — active users by " +
    "page or country over the last 30 minutes. Realtime is a different dataset from " +
    "the reporting one and supports far fewer dimensions and metrics; it answers 'is " +
    "anything happening', not 'what happened'. Needs the Google login.",
  annotations: {
    title: "Read Analytics realtime",
    readOnlyHint: true,
    destructiveHint: false,
    // Genuinely not idempotent: the answer is about this minute.
    idempotentHint: false,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "read the Analytics realtime report";

export async function handler(
  { propertyId, dimensions, metrics, limit }: InferSchema<typeof schema>,
  google: GoogleReader,
) {
  const { property, header } = ga4Property(propertyId, {
    title: "ANALYTICS REALTIME",
    windowLine: "the last 30 minutes, which is all realtime covers.",
  });

  const report = await google.analytics.runRealtimeReport({
    property,
    dimensions: dimensions ?? ["unifiedScreenName"],
    metrics: metrics ?? ["activeUsers"],
    limit: limit ?? 20,
  });

  const table = readReport(report, { more: "Raise `limit` to see the rest." });

  const lines: string[] = [...header];
  lines.push("");
  lines.push(...renderReport(table, { shown: limit ?? 20 }));

  lines.push(
    ...basisSection(reportBasis(table), {
      read: [],
      limits: [
        "Realtime is a separate dataset with its own, much smaller, set of dimensions and",
        "metrics. Its numbers will not add up to the reporting API's for the same period,",
        "and that is expected rather than a discrepancy to chase.",
      ],
    }),
  );

  return toolText(lines.join("\n"));
}

export default defineGoogleTool(
  FAILURE_CONTEXT,
  {
    toolName: "ga4_get_realtime",
    domainOf: () => null,
    // Half a minute. A realtime report cached for an hour is not a realtime
    // report, and caching it for nothing at all would let an agent polling in a
    // loop spend the property's quota.
    ttlMs: 30_000,
  },
  handler,
);
