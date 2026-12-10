import { type ToolMetadata, type InferSchema } from "xmcp";
import { defineGoogleTool } from "../lib/define-tool";
import { toolText } from "../lib/tool-result";
import { basisSection } from "../lib/render-basis";
import { withheld } from "../lib/render-list";
import { fetchRows, gscWindowSchema, readAgain } from "../lib/google/gsc-tool-shape";
import { ctrText, metricsOf } from "../lib/google/gsc-analysis";
import { joinByPage } from "../lib/google/surface-join";
import type { GoogleReader } from "../lib/google/reader";

export const schema = { ...gscWindowSchema };

export const metadata: ToolMetadata = {
  name: "gsc_multimodal_performance",
  description:
    "Which pages people reach by searching with an image or the camera (Google Lens, " +
    "Circle to Search on Android, image uploads), set beside the same pages' ordinary text " +
    "search, and which of them image search sees more than text search does. Needs the " +
    "Google login; without it this Tool says so.",
  annotations: {
    title: "Read image and camera search performance",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "read this site's image and camera search performance";

const MAX_SHOWN = 25;

export async function handler(args: InferSchema<typeof schema>, google: GoogleReader) {
  const multimodal = await fetchRows(google.searchConsole, args, {
    dimensions: ["page"],
    type: "webMultimodal",
    title: "IMAGE AND CAMERA SEARCH",
  });

  const lines = [...multimodal.header];
  lines.push("Surface: webMultimodal (Google Lens, Circle to Search, image uploads)");
  lines.push("");

  if (multimodal.rows.length === 0) {
    lines.push("No image or camera search impressions for this property in this window.");
    lines.push("");
    lines.push("Google returns no rows when none of the property's pages appeared for a search");
    lines.push("made with an image in these dates. Widen the window before concluding anything.");
    lines.push(...multimodal.footer);
    return toolText(lines.join("\n"));
  }

  const web = await readAgain(google.searchConsole, multimodal, { dimensions: ["page"], type: "web" });
  const total = metricsOf(multimodal.rows);
  const pages = joinByPage(multimodal.rows, web);

  lines.push("=== ACROSS THE PAGES SHOWN ===");
  lines.push(`${total.clicks} clicks, ${total.impressions} impressions, ${ctrText(total)} CTR`);
  lines.push("Summed over the page rows, so a search that showed two pages counts twice.");

  lines.push("");
  lines.push(`=== PAGES FOUND BY IMAGE (${pages.length}) ===`);
  lines.push("page — image impressions / clicks / CTR — text search impressions / CTR");
  for (const page of pages.slice(0, MAX_SHOWN)) {
    const text = page.other ? `${page.other.impressions} / ${ctrText(page.other)}` : "none in text search";
    lines.push(
      `  ${page.page} — ${page.focus.impressions} / ${page.focus.clicks} / ${ctrText(page.focus)} — ${text}`,
    );
  }
  lines.push(...withheld(pages.length, MAX_SHOWN, { noun: "pages" }));

  const visualOnly = pages.filter(
    (page) => page.other === null || page.other.impressions < page.focus.impressions,
  );
  if (visualOnly.length > 0) {
    lines.push("");
    lines.push(`=== SEEN MORE BY IMAGE THAN BY TEXT (${visualOnly.length}) ===`);
    lines.push("More impressions from searches made with an image than from typed ones, in this window.");
    for (const page of visualOnly.slice(0, MAX_SHOWN)) lines.push(`  ${page.page}`);
    lines.push(...withheld(visualOnly.length, MAX_SHOWN, { noun: "pages" }));
  }

  lines.push(
    ...basisSection(multimodal.basis, {
      read: [`${web.length} page row(s) from text search over the same window, read to compare against.`],
    }),
  );
  return toolText(lines.join("\n"));
}

export default defineGoogleTool(
  FAILURE_CONTEXT,
  { toolName: "gsc_multimodal_performance", domainOf: (args) => args.siteUrl ?? null },
  handler,
);
