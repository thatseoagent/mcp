import { describe, it, expect, afterEach, vi } from "vitest";
import seoCrawlabilityAudit from "@/tools/seo-crawlability-audit";
import { serve } from "@tests/helpers/serve";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const textOf = (result: Awaited<ReturnType<typeof seoCrawlabilityAudit>>): string =>
  result.content.map((part) => part.text).join("\n");

const html = (head: string) => ({
  headers: { "content-type": "text/html" },
  body: `<html><head>${head}</head><body><h1>Page</h1></body></html>`,
});

describe("seo_crawlability_audit", () => {
  it("does not call a canonical pointing elsewhere on the same site a fault", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/page?filter=1": html(
        '<link rel="canonical" href="https://example.com/page">',
      ),
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/page?filter=1" }));

    expect(text).toContain("✓ No canonical conflicts");
  });

  it("calls out a relative canonical, which Google discards", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/page": html('<link rel="canonical" href="/page">'),
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/page" }));

    expect(text).toContain("relative URL");
    expect(text).toContain("CRITICAL:");
  });

  it.each<[string, string, boolean]>([
    ["https://example.com/page/", "https://example.com/page", false],
    ["https://example.com/page", "http://example.com/page", true],
    ["https://example.com/page", "https://www.example.com/page", true],
    // Path case counts, as it does to the server. The old comparison lowercased
    // the whole URL and read these two as one.
    ["https://example.com/Page", "https://example.com/page", true],
  ])("compares an HTML canonical %j with a Link header naming %j: differ = %j", async (inHtml, inHeader, differ) => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/page": {
        headers: { "content-type": "text/html", link: `<${inHeader}>; rel="canonical"` },
        body: `<html><head><link rel="canonical" href="${inHtml}"></head><body><h1>Page</h1></body></html>`,
      },
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/page" }));

    expect(text.includes("differs from HTTP header canonical")).toBe(differ);
  });

  it("reports a missing canonical as information, not as a defect", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/page": html("<title>Page</title>"),
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/page" }));

    expect(text).toContain("INFO:");
    expect(text).toContain("Google will choose one");
    expect(text).not.toMatch(/CRITICAL:[\s\S]*canonical/);
  });

  it("prints the redirect chain hop by hop", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/old": { status: 301, headers: { location: "https://example.com/new" } },
      "https://example.com/new": html("<title>New</title>"),
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/old" }));

    expect(text).toContain("[301] https://example.com/old");
    expect(text).toContain("Location: https://example.com/new");
    expect(text).toContain("Final URL: https://example.com/new");
  });

  it("names the trap of a noindex on a page Googlebot may not fetch", async () => {
    serve({
      "example.com/robots.txt": { body: "User-agent: Googlebot\nDisallow: /hidden\n" },
      "https://example.com/hidden": html('<meta name="robots" content="noindex">'),
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/hidden" }));

    expect(text).toContain("noindex will never be seen");
  });

  it("reads X-Robots-Tag as well as the meta tag", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/page": {
        headers: { "content-type": "text/html", "x-robots-tag": "noindex" },
        body: "<html><head></head><body></body></html>",
      },
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/page" }));

    expect(text).toContain("Blocked from indexing: Yes");
    expect(text).toContain("X-Robots-Tag header: noindex");
  });

  it("says when a CDN answered with a bot challenge instead of the page", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/page": {
        status: 403,
        headers: { "content-type": "text/html", "cf-mitigated": "challenge" },
        body: "<html><head><title>Just a moment...</title></head><body></body></html>",
      },
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/page" }));

    expect(text).toContain("Challenged by: Cloudflare (cf-mitigated: challenge)");
    expect(text).toContain("Googlebot gets the same challenge");
    // The challenge page's canonical and directives are the CDN's, not the page's.
    expect(text).toContain("=== NOT CHECKED (2) ===");
    expect(text).toContain("Canonical tags — the response was the challenge page");
    expect(text).not.toContain("=== CANONICAL TAGS ===");
    expect(text).not.toContain("=== INDEXABILITY ===");
    expect(text).not.toContain("[canonical]");
    expect(text).not.toContain("[indexability]");
  });

  it("does not call one unchallenged request proof of no bot protection", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/page": html(""),
    });

    const text = textOf(await seoCrawlabilityAudit({ url: "https://example.com/page" }));

    expect(text).toContain("No bot challenge recognised on this request");
    expect(text).toContain("not a test of");
  });

  it("returns an error naming the input when the URL is not one", async () => {
    const result = await seoCrawlabilityAudit({ url: "not-a-url" });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Invalid URL format");
  });
});
