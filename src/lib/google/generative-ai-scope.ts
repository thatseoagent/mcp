/**
 * What Google says about `scope: generativeAi` in the Search Analytics API.
 *
 * One place for the date, the surfaces and the dimensions, so the raw read and
 * the Tools built on it cannot disagree about any of them.
 *
 * Google's reference: `generativeAi` is "Supported when `type` is `web`,
 * `webMultimodal`, or `discover`. Data is available starting May 18, 2026", and
 * `position` is "Not returned … when `scope` is `generativeAi`". The
 * announcement: "Pull clicks, impressions, and CTR by page, country, device, or
 * date", and "query-level breakdowns aren't included".
 */
import { InvalidInputError } from "@/lib/invalid-input-error";

/** The first day Google reports generative AI performance for. */
export const GENERATIVE_AI_START = "2026-05-18";

/** The surfaces Google accepts `scope: generativeAi` for, in the order a schema lists them. */
export const GENERATIVE_AI_TYPES = ["web", "webMultimodal", "discover"] as const;

/** The dimensions Google documents for it. */
export const GENERATIVE_AI_DIMENSIONS = ["page", "country", "device", "date"] as const;

/**
 * Refuse a generative AI read Google documents as unsupported, before asking.
 *
 * Google would answer with an error or with nothing, and an empty table for
 * "AI Mode by query" reads as "no AI Mode traffic" rather than "that question
 * cannot be asked".
 */
export function checkGenerativeAiRead(type: string, dimensions: readonly string[]): void {
  if (!(GENERATIVE_AI_TYPES as readonly string[]).includes(type)) {
    throw new InvalidInputError(
      `scope "generativeAi" is only available for type ${GENERATIVE_AI_TYPES.join(", ")}, not "${type}".`,
    );
  }
  const unsupported = dimensions.filter(
    (dimension) => !(GENERATIVE_AI_DIMENSIONS as readonly string[]).includes(dimension),
  );
  if (unsupported.length > 0) {
    throw new InvalidInputError(
      `scope "generativeAi" cannot be broken down by ${unsupported.join(", ")}: Google reports AI ` +
        `features by ${GENERATIVE_AI_DIMENSIONS.join(", ")} only.`,
    );
  }
}

/**
 * The part of a window Google has generative AI data for.
 *
 * A comparison against the whole surface has to use this window too: dividing
 * AI numbers that start on 2026-05-18 by overall numbers that start earlier
 * understates every share.
 */
export function generativeAiWindow(window: { startDate: string; endDate: string }): {
  startDate: string;
  endDate: string;
} {
  return {
    startDate: window.startDate < GENERATIVE_AI_START ? GENERATIVE_AI_START : window.startDate,
    endDate: window.endDate,
  };
}

/** The line a Tool prints when its window starts before Google has any of this data. */
export function beforeGenerativeAiData(startDate: string): string | null {
  return startDate < GENERATIVE_AI_START
    ? `Google has generative AI data from ${GENERATIVE_AI_START} on; the days before it in this ` +
        "window are empty, not zero."
    : null;
}
