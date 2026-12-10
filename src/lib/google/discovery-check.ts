/**
 * Checking a request against Google's own description of the API.
 *
 * Google publishes a **discovery document** for every API: each method's URL,
 * its query parameters, the schema of its request body and the values each
 * enum accepts. The `googleapis` packages are generated from these documents,
 * and lag them by weeks — at the time of writing no release carries Search
 * Console's `scope`, `webMultimodal`, `brandedClassification` or Platform
 * Properties, all of which the live documents describe. So this reads the live
 * documents rather than a package.
 *
 * Pure: the documents are fetched by the caller, which is `pnpm smoke:google`.
 * What this catches is a request Google would refuse for its *shape* — a field
 * the method does not have, a value outside an enum. It cannot catch a request
 * that is well formed and still wrong, such as a field name a funnel step does
 * not support; only calling Google finds those, which is why the smoke test
 * calls it.
 */

export interface DiscoverySchema {
  type?: string;
  $ref?: string;
  properties?: Record<string, DiscoverySchema>;
  items?: DiscoverySchema;
  additionalProperties?: DiscoverySchema;
  enum?: string[];
}

interface DiscoveryMethod {
  id: string;
  path: string;
  flatPath?: string;
  httpMethod: string;
  parameters?: Record<string, { location: string; enum?: string[] }>;
  request?: { $ref: string };
}

interface DiscoveryResource {
  methods?: Record<string, DiscoveryMethod>;
  resources?: Record<string, DiscoveryResource>;
}

export interface DiscoveryDocument extends DiscoveryResource {
  name: string;
  version: string;
  revision?: string;
  rootUrl: string;
  servicePath: string;
  schemas?: Record<string, DiscoverySchema>;
}

/** One method, and the pattern its URL matches. */
interface Route {
  document: DiscoveryDocument;
  method: DiscoveryMethod;
  pattern: RegExp;
}

/** What one request was, by Google's name for the method, and what is wrong with it. */
export interface RequestCheck {
  /** `webmasters.searchanalytics.query`, or `null` when no method matches the URL. */
  methodId: string | null;
  problems: string[];
}

function methodsOf(resource: DiscoveryResource): DiscoveryMethod[] {
  return [
    ...Object.values(resource.methods ?? {}),
    ...Object.values(resource.resources ?? {}).flatMap(methodsOf),
  ];
}

/**
 * A method's URL template as a pattern. `{siteUrl}` and `{+name}` take one
 * path segment each: an identifier is always percent-encoded into its segment,
 * so it never spans two.
 */
function patternFor(document: DiscoveryDocument, method: DiscoveryMethod): RegExp {
  const template = method.flatPath ?? method.path;
  const escaped = template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{\+?[^}]+\}/g, "[^/?]+");
  return new RegExp(`^${document.rootUrl}${document.servicePath}${escaped}$`);
}

/**
 * Is this value one of the enum's?
 *
 * Google spells enum values in upper snake case (`GENERATIVE_AI`) and the
 * Search Console API has always accepted them in the camel case its reference
 * pages use (`generativeAi`) — the two return identical data, and an unknown
 * value is refused with a 400. Both spellings are accepted here for that reason.
 */
function inEnum(value: string, allowed: readonly string[]): boolean {
  const upper = value.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
  return allowed.includes(value) || allowed.includes(upper);
}

function checkValue(
  document: DiscoveryDocument,
  schema: DiscoverySchema | undefined,
  value: unknown,
  path: string,
  problems: string[],
): void {
  if (!schema) return;
  if (schema.$ref) {
    checkValue(document, document.schemas?.[schema.$ref], value, path, problems);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkValue(document, schema.items, item, `${path}[${index}]`, problems));
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      if (schema.additionalProperties) {
        checkValue(document, schema.additionalProperties, inner, `${path}.${key}`, problems);
        continue;
      }
      const field = schema.properties?.[key];
      if (!field) problems.push(`${path}.${key} is not a field of this request`);
      else checkValue(document, field, inner, `${path}.${key}`, problems);
    }
    return;
  }
  if (schema.enum && typeof value === "string" && !inEnum(value, schema.enum)) {
    problems.push(`${path} is "${value}", which is not one of ${schema.enum.join(", ")}`);
  }
}

/** A checker over these documents. Build it once per run; it compiles every method's pattern. */
export function discoveryChecker(documents: readonly DiscoveryDocument[]) {
  const routes: Route[] = documents.flatMap((document) =>
    methodsOf(document).map((method) => ({ document, method, pattern: patternFor(document, method) })),
  );

  return function check(httpMethod: string, url: URL, body: unknown): RequestCheck {
    const bare = `${url.origin}${url.pathname}`;
    const route = routes.find((r) => r.method.httpMethod === httpMethod && r.pattern.test(bare));
    if (!route) return { methodId: null, problems: [`no ${httpMethod} method in the discovery documents matches ${bare}`] };

    const problems: string[] = [];
    for (const [name, value] of url.searchParams) {
      const parameter = route.method.parameters?.[name];
      if (parameter?.location !== "query") problems.push(`?${name} is not a parameter of this method`);
      else if (parameter.enum && !inEnum(value, parameter.enum)) problems.push(`?${name}=${value} is not one of ${parameter.enum.join(", ")}`);
    }
    if (body !== undefined) {
      if (!route.method.request) problems.push("a body was sent to a method that takes none");
      else checkValue(route.document, { $ref: route.method.request.$ref }, body, "body", problems);
    }
    return { methodId: route.method.id, problems };
  };
}

/** Where Google publishes the documents for the APIs this server calls. */
export const DISCOVERY_URLS = [
  "https://searchconsole.googleapis.com/$discovery/rest?version=v1",
  "https://analyticsdata.googleapis.com/$discovery/rest?version=v1beta",
  "https://analyticsdata.googleapis.com/$discovery/rest?version=v1alpha",
  "https://analyticsadmin.googleapis.com/$discovery/rest?version=v1beta",
  "https://analyticsadmin.googleapis.com/$discovery/rest?version=v1alpha",
] as const;
