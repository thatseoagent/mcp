import { z } from "zod";
import { type ToolMetadata, type InferSchema } from "xmcp";
import { generateSchema, type SchemaType } from "@/lib/schema-generator";
import { type SchemaDataByType } from "@/lib/schema-types";
import { isRecord } from "@/lib/type-guards";
import { InvalidInputError } from "@/lib/invalid-input-error";
import { defineTool } from "@/lib/define-tool";
import { toolText } from "@/lib/tool-result";

/**
 * The field names `generateSchema` can actually read, across all ten types.
 *
 * `data` used to be `z.record(z.string(), z.unknown())` — an unbounded bag. That
 * is the widest input surface in the server, and the `type` enum below includes
 * `LocalBusiness` and `Person`, so the Tool was effectively inviting a model to
 * put street addresses, phone numbers and people's names into a field with no
 * declared shape. Schema markup is published by the Operator on their own site,
 * so carrying that data is the Tool's purpose — but accepting *arbitrary* keys is
 * not, and an unknown key was silently discarded rather than generated.
 *
 * Listing the keys makes the schema state what it collects, and `.strict()` turns
 * a field we cannot use into an error the caller can see rather than data we
 * quietly accept and drop.
 *
 * Value shapes stay `unknown` on purpose: `generateSchema` and its validator
 * already own per-type validation, and duplicating it here would give two places
 * to disagree about what a valid `offers` looks like.
 *
 * The keys come from {@link FIELDS_BY_TYPE}, which is also what the `data`
 * description shows a caller, so the two cannot drift apart.
 */

const ADDRESS = "{streetAddress, addressLocality, addressRegion, postalCode, addressCountry}";
const IMAGE = "image URL or [URLs]";

/**
 * Each type's fields, with the shape of any value that is not a plain string.
 *
 * Typed against `SchemaDataByType`, so a field added to an interface in
 * `schema-types.ts` and not listed here fails the typecheck: an agent can only
 * pass what this map tells it exists.
 */
const FIELDS_BY_TYPE: { [T in SchemaType]: { [K in keyof SchemaDataByType[T]]-?: string } } = {
  Organization: {
    name: "", url: "", logo: "image URL", description: "", email: "", telephone: "",
    address: ADDRESS, sameAs: "profile URL or [URLs]", contactPoint: "{telephone, contactType, email}",
  },
  LocalBusiness: {
    businessType: "schema.org subtype, e.g. Restaurant; default LocalBusiness", name: "", image: IMAGE,
    id: "", url: "", telephone: "", priceRange: "e.g. $$", address: ADDRESS,
    geo: "{latitude, longitude} numbers", openingHours: "[{dayOfWeek, opens, closes}], e.g. opens 09:00",
  },
  Article: {
    articleType: "Article | NewsArticle | BlogPosting", headline: "", image: IMAGE, author: "{name, url}",
    publisher: "{name, logo}", datePublished: "ISO 8601 date", dateModified: "ISO 8601 date", description: "",
  },
  Product: {
    name: "", image: IMAGE, description: "", sku: "", mpn: "", brand: "",
    offers: "{price, priceCurrency, availability, url, priceValidUntil, itemCondition}",
    aggregateRating: "{ratingValue, reviewCount} numbers, from real reviews only",
  },
  BreadcrumbList: { items: "[{name, url}], from the home page down; required" },
  WebSite: {
    name: "", url: "", description: "",
    searchUrl: "the site's search page, e.g. https://example.com/search; q={search_term_string} is appended",
  },
  Person: {
    name: "", url: "", image: "image URL", jobTitle: "", worksFor: "organization name",
    sameAs: "profile URL or [URLs]", description: "",
  },
  Event: {
    name: "", startDate: "ISO 8601 date-time", endDate: "ISO 8601 date-time",
    eventAttendanceMode: "schema.org URL; default OfflineEventAttendanceMode",
    eventStatus: "schema.org URL; default EventScheduled",
    location: "{name, streetAddress, city, postalCode, country}", image: IMAGE, description: "",
    organizer: "organization name",
  },
  FAQPage: { questions: "[{question, answer}]; required" },
  Recipe: {
    name: "", image: IMAGE, author: "{name, url}", datePublished: "ISO 8601 date", description: "",
    prepTime: "ISO 8601 duration, e.g. PT20M", cookTime: "ISO 8601 duration", totalTime: "ISO 8601 duration",
    recipeYield: "e.g. 4 servings", recipeCategory: "", recipeCuisine: "",
    recipeIngredient: "ingredient or [ingredients]", recipeInstructions: "step or [steps]",
    nutrition: "{calories}",
  },
};

/** `Organization: name, logo (image URL), …` — the per-type reference the `data` description carries. */
function describeFields(): string {
  return Object.entries(FIELDS_BY_TYPE)
    .map(([type, fields]) => {
      const list = Object.entries(fields).map(([name, shape]) => (shape ? `${name} (${shape})` : name));
      return `${type}: ${list.join(", ")}.`;
    })
    .join(" ");
}

const SCHEMA_DATA_FIELDS = z
  .object(
    Object.fromEntries(
      [...new Set(Object.values(FIELDS_BY_TYPE).flatMap((fields) => Object.keys(fields)))]
        .sort()
        .map((field) => [field, z.unknown().optional()]),
    ),
  )
  .strict();

export const schema = {
  type: z
    .enum([
      "Organization",
      "LocalBusiness",
      "Article",
      "Product",
      "BreadcrumbList",
      "WebSite",
      "Person",
      "Event",
      "FAQPage",
      "Recipe",
    ])
    .describe("The schema.org type to generate. Decides which `data` fields are read."),
  data: SCHEMA_DATA_FIELDS.describe(
    "The values for the chosen `type`. Strings unless a shape is given; `{}` is an object, " +
      "`[]` an array. A required field left out becomes a placeholder like [ORGANIZATION_NAME], " +
      "listed in the answer; an optional one is left out of the markup. A field not listed for " +
      "the chosen type is rejected. " +
      describeFields(),
  ),
};

export const metadata: ToolMetadata = {
  name: "seo_schema_generator",
  description:
    "Generate valid JSON-LD structured data for one of ten schema.org types, with " +
    "the HTML snippet to paste into the page and a list of the placeholder fields " +
    "left to fill in. Needs no credentials, no database and no network. Returns an " +
    "error naming the field when the data given cannot make a valid payload.",
  annotations: {
    title: "Generate schema markup",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

/** Completes the sentence "Could not …" for every failure this Tool can return. */
const FAILURE_CONTEXT = "generate the schema markup";

export default defineTool(
  FAILURE_CONTEXT,
  async ({ type, data }: InferSchema<typeof schema>) => {
    // Belt and braces, and the braces are worth stating: zod rejects a non-object
    // `data` at the MCP boundary, so this only fires for a caller reaching the
    // handler directly. It costs one line and it names the argument, where the
    // alternative is `generateSchema` reading properties off a string and the
    // reader being told the failure was unexpected.
    if (!isRecord(data)) {
      throw new InvalidInputError("data must be an object of schema fields");
    }

    // zod knows every field of every type, not which belong to this one, so a
    // Recipe's `prepTime` sent with `type: "Article"` was accepted and dropped.
    const known = FIELDS_BY_TYPE[type as SchemaType];
    const foreign = Object.keys(data).filter((field) => data[field] !== undefined && !(field in known));
    if (foreign.length > 0) {
      throw new InvalidInputError(
        `${type} does not read ${foreign.map((field) => `\`${field}\``).join(", ")}. ` +
          `Its fields are: ${Object.keys(known).join(", ")}.`,
      );
    }

    // The cast is what the schema above buys: zod has already established that
    // `data` holds only fields this generator reads, and the per-type shape of
    // each one is the generator's own to validate.
    const result = generateSchema(type as SchemaType, data as SchemaDataByType[SchemaType]);
    const lines: string[] = [];

    lines.push("=== GENERATED SCHEMA ===");
    lines.push(`Type: ${type}`);
    lines.push(`Valid: ${result.validation.valid ? "✓" : "✗"}`);

    if (result.missingFields.length > 0) {
      lines.push("\nPlaceholder fields (replace before use):");
      for (const field of result.missingFields) lines.push(`  - ${field}`);
    }

    if (result.validation.errors.length > 0) {
      lines.push("\n=== VALIDATION ERRORS ===");
      for (const error of result.validation.errors) lines.push(`- ${error}`);
    }

    if (result.validation.warnings.length > 0) {
      lines.push("\n=== WARNINGS ===");
      for (const warning of result.validation.warnings) lines.push(`- ${warning}`);
    }

    lines.push("\n=== JSON-LD ===");
    lines.push(result.jsonLd);

    lines.push("\n=== HTML SNIPPET ===");
    lines.push("Copy and paste into <head> section:");
    lines.push("```html");
    lines.push(result.htmlSnippet);
    lines.push("```");

    lines.push("\n=== INSTRUCTIONS ===");
    lines.push(
      result.missingFields.length > 0
        ? "1. Replace all placeholder values in [BRACKETS] with actual data"
        : "1. Schema is complete and ready to use",
    );
    lines.push(
      "2. Validate with Google Rich Results Test: https://search.google.com/test/rich-results",
    );
    lines.push("3. Add to <head> section of your HTML");
    lines.push("4. Test live pages with Rich Results Test after deployment");

    return toolText(lines.join("\n"));
  },
);
