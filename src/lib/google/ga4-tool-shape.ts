/**
 * The shape every GA4 Tool shares: a property, a window, and a header.
 *
 * ── Why this file exists ──
 *
 * `gsc-tool-shape.ts` opens by saying that fifteen Tools asking Search Console
 * the same three questions is "fifteen chances for one of them to forget the lag
 * note and report a two-day dip as a collapse". The Search Console family got
 * that module. The Analytics family never did, and the predicted thing happened:
 *
 *   - The `propertyId` argument's description was copy-pasted into eight Tools.
 *   - `Property: ${propertyId}` was written out in seven, `Window: …` in five.
 *   - `startDate ?? DEFAULT_START` was written out in three.
 *   - The defaults and the fourteen lines of timezone reasoning behind them lived
 *     in **a Tool file**, `ga4-run-report.ts`, imported by three of its siblings —
 *     the only Tool-to-Tool imports anywhere in `src/tools/`. Understanding
 *     `ga4_pivot_report`'s default window meant opening a different Tool.
 *   - **The lag note appeared exactly once.** `ga4_run_report` explained why its
 *     window ends yesterday; `ga4_pivot_report`, `ga4_key_events` and
 *     `ga4_ai_traffic` printed the same yesterday-ending window with no
 *     explanation at all. On the Search Console side that cannot happen, because
 *     the note is produced inside `resolveWindow` and travels in `window.notes`.
 *
 * ── The asymmetry that is not fixed here ──
 *
 * `ga4-report.ts` is the deep half of the response side and stays as it is. This
 * is the missing front half: everything a `ga4_*` Tool must settle before it has
 * rows to interpret.
 */
import { z } from "zod";
import { refreshable } from "@/lib/with-cache";
import { InvalidInputError } from "@/lib/invalid-input-error";
import { findSite, type Site } from "@/lib/sites";
import { isIsoDate, shiftDate } from "./gsc-dates";

/**
 * The date range every GA4 Tool defaults to, in GA4's own relative form.
 *
 * `NdaysAgo` and `yesterday` rather than dates computed here, and the reason is
 * a bug worth not repeating: computed dates come from `new Date()`, which is
 * UTC, while GA4 resolves a range in the **property's** reporting timezone. For
 * anyone west of Greenwich the window was off by a day.
 *
 * Ending at `yesterday` rather than `today` because Google processes a day's
 * data over the following 24 to 48 hours, so today is always a partial day being
 * compared against whole ones.
 *
 * This reasoning was stated twice — here and in `ga4-ai-traffic.ts` — while the
 * constants themselves lived in a Tool file that three siblings imported from.
 */
export const DEFAULT_DAYS = 28;
export const DEFAULT_START = `${DEFAULT_DAYS}daysAgo`;
export const DEFAULT_END = "yesterday";

/**
 * The sentence a defaulted window owes the reader.
 *
 * Four of the five windowed Tools printed a window ending yesterday without it,
 * so a reader could not tell a quiet day from a day Google has not finished
 * processing. It travels in {@link Ga4Window.header} now, which is the only way
 * a Tool cannot forget it.
 */
const LAG_NOTE = [
  "The window ends yesterday: Google processes a day's data over the following 24 to 48",
  "hours, so today is always a partial day being compared against whole ones.",
];

/** The property argument, described once. */
export const ga4PropertySchema = {
  ...refreshable,
  propertyId: z
    .string()
    .describe(
      "The GA4 property: `123456789` or `properties/123456789`. Both work. A bare " +
        "domain works too, once the site has been registered with `run_site_audit` " +
        "and its GA4 property recorded.",
    ),
};

/**
 * A GA4 date: what the Data API takes, checked here so a malformed one is
 * refused with its name rather than returned by Google as an anonymous 400.
 */
const ga4Date = () =>
  z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2}|today|yesterday|\d+daysAgo)$/, "must be YYYY-MM-DD, today, yesterday or NdaysAgo")
    .refine((value) => !/^\d{4}/.test(value) || isIsoDate(value), "must be a real calendar date");

/** The arguments every windowed GA4 Tool takes. */
export const ga4WindowSchema = {
  ...ga4PropertySchema,
  startDate: ga4Date()
    .optional()
    .describe("First day: YYYY-MM-DD, 'today', 'yesterday' or 'NdaysAgo'. Default: 28 days ending at `endDate`."),
  endDate: ga4Date()
    .optional()
    .describe(`Last day, in the same forms as \`startDate\`. Default ${DEFAULT_END}.`),
};

/** How many days back a relative GA4 date is: `today` 0, `yesterday` 1, `7daysAgo` 7. `null` for a calendar date. */
function daysBack(value: string): number | null {
  if (value === "today") return 0;
  if (value === "yesterday") return 1;
  const relative = /^(\d+)daysAgo$/.exec(value);
  return relative ? Number(relative[1]) : null;
}

/**
 * The first day of a window `span` days long that ends at `endDate`, in the
 * same form as `endDate`: relative stays relative, so GA4 still resolves it in
 * the property's time zone.
 */
function startFor(endDate: string, span: number): string {
  const back = daysBack(endDate);
  return back === null ? shiftDate(endDate, -(span - 1)) : `${back + span - 1}daysAgo`;
}

/**
 * Refuses a start after its end, where that can be told without the property's
 * time zone: both calendar dates, or both relative. GA4 rejects the rest itself.
 */
function checkOrder(startDate: string, endDate: string): void {
  const [start, end] = [daysBack(startDate), daysBack(endDate)];
  const inverted = start === null && end === null ? startDate > endDate : start !== null && end !== null && start < end;
  if (inverted) throw new InvalidInputError(`\`startDate\` ${startDate} is after \`endDate\` ${endDate}.`);
}

export interface Ga4WindowArgs {
  propertyId: string;
  startDate?: string;
  endDate?: string;
  /**
   * Window length in days, when no explicit dates are given.
   *
   * `ga4_ai_traffic` takes `days` rather than dates and built `${days}daysAgo`
   * itself, which is how it ended up restating the timezone reasoning that
   * `DEFAULT_START` already carried.
   */
  days?: number;
}

/** Is this already a GA4 property identifier? */
function isPropertyId(input: string): boolean {
  return /^(properties\/)?\d+$/.test(input.trim());
}

/**
 * No GA4 property is known for what the Operator named.
 *
 * ADR-0003: a Tool that cannot do its whole job returns an error naming what to
 * configure. Without this, a bare `example.com` — which is what a person says to
 * an agent, and what every `gsc_*` Tool accepts — reached the Data API and came
 * back as a raw Google 400. That is not "an error naming what to configure"; it
 * is Google's complaint about an argument the Operator never knowingly supplied.
 *
 * An {@link InvalidInputError} because the caller supplied the value and the
 * caller can fix it on the next call, which is also what makes the message safe
 * to publish through the Tool failure seam.
 */
function ga4ResolutionError(input: string): InvalidInputError {
  return new InvalidInputError(
    `No GA4 property is known for "${input}". Unlike Search Console, Google's Analytics ` +
      `Admin API does not say which site a property measures — a property has a display name ` +
      `the Operator chose, not a domain — so a bare domain cannot be matched to one reliably, ` +
      `and guessing would report another site's traffic as this one's. ` +
      `Run ga4_list_properties to see the properties this Google account can read, then either ` +
      `pass the identifier directly (\`properties/123456789\`) or record it once with ` +
      `run_site_audit's \`ga4PropertyId\`, after which "${input}" will resolve on its own.`,
  );
}

/**
 * `properties/123456789`, from an identifier or from a domain already recorded.
 *
 * A bare numeric id is normalised, a full identifier passes through, and a domain
 * is looked up in the Site the Operator registered — never matched against
 * `displayName`, which is free text and would silently answer about the wrong
 * site. Anything else refuses; see {@link ga4ResolutionError}.
 *
 * Deliberately **not** the Search Console `resolveSiteUrl` treatment.
 * `listProperties` there returns identifiers that carry the domain, so matching
 * is exact; here it returns names an Operator typed, so there is nothing to
 * match on and a heuristic would be a guess dressed as an answer.
 */
export function resolveGa4Property(input: string): string {
  const trimmed = input.trim();
  if (isPropertyId(trimmed)) {
    return trimmed.startsWith("properties/") ? trimmed : `properties/${trimmed}`;
  }

  // A domain, then. `findSite` normalises and reads the local database, which is
  // where `run_site_audit` records the property the Operator named once. It
  // returns `null` rather than throwing when there is no database at all, and
  // throws `InvalidInputError` on something that is not a domain — both of which
  // mean the same thing here, so both arrive at the same refusal.
  let site: Site | null;
  try {
    site = findSite(trimmed);
  } catch {
    throw ga4ResolutionError(input);
  }

  if (!site?.ga4PropertyId) throw ga4ResolutionError(input);

  return resolveGa4Property(site.ga4PropertyId);
}

/** What a windowed GA4 Tool settles before it has rows. */
export interface Ga4Window {
  /** `properties/123456789`, which is the form every Data API call wants. */
  property: string;
  startDate: string;
  endDate: string;
  /** The date range, shaped as the Data API takes it. */
  dateRange: { startDate: string; endDate: string };
  /** The header lines every windowed GA4 Tool opens with, lag note included. */
  header: string[];
}

/**
 * Resolve the property and the window, and open the report.
 *
 * The counterpart of `fetchRows`, minus the fetch: the Analytics Tools read five
 * different endpoints — reports, pivots, realtime, metadata, compatibility — so
 * there is no one read to share, and `ga4-report.ts` already owns the response
 * side. What they do share is everything up to the request.
 */
export function ga4Window(args: Ga4WindowArgs, options: { title: string }): Ga4Window {
  const property = resolveGa4Property(args.propertyId);
  const endDate = args.endDate ?? DEFAULT_END;
  // Counted back from the end the window actually has. It was `28daysAgo`
  // whatever the end, so an `endDate` months back gave a start after its end.
  const startDate = args.startDate ?? startFor(endDate, Math.max(1, args.days ?? DEFAULT_DAYS));
  checkOrder(startDate, endDate);

  const header = [`=== ${options.title} ===`];
  header.push(`Property: ${property}`);
  header.push(`Window: ${startDate} to ${endDate}`);
  // Only when the end date is ours. A caller who named one asked for something
  // specific, and explaining our default to them would be answering a question
  // they did not ask.
  if (!args.endDate) header.push(...LAG_NOTE);

  return { property, startDate, endDate, dateRange: { startDate, endDate }, header };
}

/**
 * The same, for the Tools that read no window.
 *
 * `ga4_metadata`, `ga4_custom_definitions` and `ga4_get_realtime` ask about a
 * property rather than a period. They still owe the reader the property they
 * resolved, and realtime owes the one sentence about what "now" covers.
 *
 * @param windowLine what this Tool's window is, where it has one that is not a
 *        date range — realtime's is "the last 30 minutes, which is all realtime
 *        covers."
 */
export function ga4Property(
  propertyId: string,
  options: { title: string; windowLine?: string },
): { property: string; header: string[] } {
  const property = resolveGa4Property(propertyId);

  const header = [`=== ${options.title} ===`];
  header.push(`Property: ${property}`);
  if (options.windowLine) header.push(`Window: ${options.windowLine}`);

  return { property, header };
}

/**
 * A GA4 window date, as a calendar date in the property's own time zone.
 *
 * For the few Tools that filter something GA4 does not filter for them —
 * `ga4_annotations` reads every annotation on a property and has to decide
 * locally which fall in the window. They take the same `28daysAgo` /
 * `yesterday` / `YYYY-MM-DD` a report does, so an Operator can pass one window
 * to both; and they resolve it in the property's time zone rather than UTC,
 * which is the bug {@link DEFAULT_START} exists to avoid repeating.
 *
 * `null` for anything GA4 would not accept either, so the caller can refuse
 * with the argument's name.
 *
 * @param timeZone the property's reporting time zone, an IANA name. Absent or
 *        unknown falls back to UTC, and {@link Ga4ResolvedDate.timeZone} says
 *        which was used so the caller can say so.
 */
export function resolveGa4Date(
  value: string,
  timeZone: string | undefined,
  now: Date = new Date(),
): Ga4ResolvedDate | null {
  const trimmed = value.trim();
  const today = todayIn(timeZone, now);

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return { date: trimmed, timeZone: today.timeZone };
  if (trimmed === "today") return today;
  if (trimmed === "yesterday") return { ...today, date: shiftDate(today.date, -1) };

  const relative = /^(\d+)daysAgo$/.exec(trimmed);
  if (relative) return { ...today, date: shiftDate(today.date, -Number(relative[1])) };

  return null;
}

export interface Ga4ResolvedDate {
  /** `YYYY-MM-DD`. */
  date: string;
  /** The time zone "today" was read in: the property's, or `UTC` when it had none we could use. */
  timeZone: string;
}

function todayIn(timeZone: string | undefined, now: Date): Ga4ResolvedDate {
  if (timeZone) {
    try {
      // `en-CA` formats as `YYYY-MM-DD`, which is the only reason it is here.
      const date = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now);
      return { date, timeZone };
    } catch {
      // An IANA name this runtime does not know. UTC, and the caller says so.
    }
  }
  return { date: now.toISOString().slice(0, 10), timeZone: "UTC" };
}
