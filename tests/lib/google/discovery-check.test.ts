import { describe, expect, it } from "vitest";
import { discoveryChecker, type DiscoveryDocument } from "@/lib/google/discovery-check";

/** A cut-down discovery document in Google's shape: one resource, two methods. */
const DOCUMENT: DiscoveryDocument = {
  name: "searchconsole",
  version: "v1",
  rootUrl: "https://searchconsole.googleapis.com/",
  servicePath: "",
  resources: {
    searchanalytics: {
      methods: {
        query: {
          id: "webmasters.searchanalytics.query",
          path: "webmasters/v3/sites/{siteUrl}/searchAnalytics/query",
          httpMethod: "POST",
          parameters: { siteUrl: { location: "path" } },
          request: { $ref: "SearchAnalyticsQueryRequest" },
        },
      },
    },
    sites: {
      methods: {
        list: { id: "webmasters.sites.list", path: "webmasters/v3/sites", httpMethod: "GET" },
      },
    },
  },
  schemas: {
    SearchAnalyticsQueryRequest: {
      type: "object",
      properties: {
        startDate: { type: "string" },
        dimensions: { type: "array", items: { type: "string", enum: ["DATE", "QUERY", "PAGE"] } },
        scope: { type: "string", enum: ["SCOPE_UNSPECIFIED", "GENERATIVE_AI"] },
        dimensionFilterGroups: { type: "array", items: { $ref: "ApiDimensionFilterGroup" } },
      },
    },
    ApiDimensionFilterGroup: {
      type: "object",
      properties: { groupType: { type: "string", enum: ["AND"] } },
    },
  },
};

const check = discoveryChecker([DOCUMENT]);
const QUERY_URL = new URL(
  "https://searchconsole.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query",
);

describe("checking a request against a discovery document", () => {
  it("names the method and finds nothing wrong with a well-formed request", () => {
    const result = check("POST", QUERY_URL, { startDate: "2026-01-01", dimensions: ["QUERY"] });
    expect(result).toEqual({ methodId: "webmasters.searchanalytics.query", problems: [] });
  });

  it("flags a field the method does not have, however deep", () => {
    const result = check("POST", QUERY_URL, {
      dateRanges: [],
      dimensionFilterGroups: [{ groupType: "AND", filterz: [] }],
    });
    expect(result.problems).toEqual([
      "body.dateRanges is not a field of this request",
      "body.dimensionFilterGroups[0].filterz is not a field of this request",
    ]);
  });

  it("accepts an enum value in the camel case Search Console takes, and refuses an invented one", () => {
    // `generativeAi` and `GENERATIVE_AI` return the same data from Google; `generative` is a 400.
    expect(check("POST", QUERY_URL, { scope: "generativeAi", dimensions: ["query"] }).problems).toEqual([]);
    expect(check("POST", QUERY_URL, { scope: "generative" }).problems).toEqual([
      'body.scope is "generative", which is not one of SCOPE_UNSPECIFIED, GENERATIVE_AI',
    ]);
  });

  it("flags a query parameter the method does not take, and a body sent to one that takes none", () => {
    const url = new URL("https://searchconsole.googleapis.com/webmasters/v3/sites?pageSize=10");
    expect(check("GET", url, { any: 1 }).problems).toEqual([
      "?pageSize is not a parameter of this method",
      "a body was sent to a method that takes none",
    ]);
  });

  it("says so when no method matches the URL, rather than passing it", () => {
    const url = new URL("https://searchconsole.googleapis.com/webmasters/v3/sitez");
    expect(check("GET", url, undefined)).toEqual({
      methodId: null,
      problems: ["no GET method in the discovery documents matches https://searchconsole.googleapis.com/webmasters/v3/sitez"],
    });
  });
});
