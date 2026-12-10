import { describe, it, expect, afterEach, vi } from "vitest";
import seoHreflangValidator from "@/tools/seo-hreflang-validator";
import { serve } from "@tests/helpers/serve";
import { resetAllSingleFlightCaches } from "@/lib/single-flight";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetAllSingleFlightCaches();
  vi.restoreAllMocks();
});

const textOf = (result: Awaited<ReturnType<typeof seoHreflangValidator>>): string =>
  result.content.map((part) => part.text).join("\n");

const withLinks = (links: string) => ({
  headers: { "content-type": "text/html" },
  body: `<html><head>${links}</head><body></body></html>`,
});

const alternate = (lang: string, href: string) =>
  `<link rel="alternate" hreflang="${lang}" href="${href}" />`;

/**
 * The handler's arguments as xmcp hands them over: every key present, optional
 * ones explicitly undefined. Calling the handler directly skips the schema, so
 * the defaults have to be written out.
 */
const run = (args: {
  url: string;
  checkBidirectional?: boolean;
  checkAccessibility?: boolean;
  sitemapUrl?: string;
}) =>
  seoHreflangValidator({
    checkBidirectional: undefined,
    checkAccessibility: undefined,
    sitemapUrl: undefined,
    ...args,
  });

describe("seo_hreflang_validator", () => {
  it("reads the tags and names the languages", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(
        alternate("en", "https://example.com/en") + alternate("fr", "https://example.com/fr"),
      ),
      "https://example.com/fr": withLinks(
        alternate("en", "https://example.com/en") + alternate("fr", "https://example.com/fr"),
      ),
    });

    const text = textOf(await run({ url: "https://example.com/en" }));

    expect(text).toContain("Total hreflang tags: 2");
    expect(text).toContain("From HTML <link> tags:");
    expect(text).toContain("(fr): https://example.com/fr");
  });

  it("says a sitemap it could not use was not checked, rather than reading it as empty", async () => {
    // A 404, an index and a sitemap missing the page all used to come back as
    // "no sitemap hreflang".
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(alternate("en", "https://example.com/en")),
      "https://example.com/index.xml": {
        headers: { "content-type": "application/xml" },
        body: `<sitemapindex><sitemap><loc>https://example.com/a.xml</loc></sitemap></sitemapindex>`,
      },
      "https://example.com/missing.xml": { status: 404, body: "" },
    });

    const index = textOf(
      await run({ url: "https://example.com/en", sitemapUrl: "https://example.com/index.xml", checkAccessibility: false, checkBidirectional: false }),
    );
    const missing = textOf(
      await run({ url: "https://example.com/en", sitemapUrl: "https://example.com/missing.xml", checkAccessibility: false, checkBidirectional: false }),
    );

    expect(index).toContain("was not checked: it is a sitemap index");
    expect(missing).toContain("was not checked: it could not be read");
  });

  it("finds the page in the sitemap whatever the host's case", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(alternate("en", "https://example.com/en")),
      "https://example.com/sitemap.xml": {
        headers: { "content-type": "application/xml" },
        body:
          `<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>https://Example.com/en</loc>` +
          `<xhtml:link rel="alternate" hreflang="en" href="https://example.com/en"/></url></urlset>`,
      },
    });

    const text = textOf(
      await run({ url: "https://example.com/en", sitemapUrl: "https://example.com/sitemap.xml", checkAccessibility: false, checkBidirectional: false }),
    );

    expect(text).not.toContain("was not checked");
    expect(text).toContain("From sitemap");
  });

  it("reports a missing self-reference", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(alternate("fr", "https://example.com/fr")),
      "https://example.com/fr": withLinks(alternate("fr", "https://example.com/fr")),
    });

    const text = textOf(
      await run({
        url: "https://example.com/en",
        checkBidirectional: false,
        checkAccessibility: false,
      }),
    );

    expect(text).toContain("Self-referencing present: ✗");
  });

  it.each<[string, string]>([
    ["https://example.com/en/", "✓"],
    ["http://example.com/en", "✗"],
    ["https://www.example.com/en", "✗"],
    // Path case counts, as it does to the server. The old comparison lowercased
    // the whole URL and accepted this as the page itself.
    ["https://example.com/EN", "✗"],
  ])("reads a self-reference to %j as %s: the scheme and host count", async (self, mark) => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(alternate("en", self) + alternate("fr", "https://example.com/fr")),
    });

    const text = textOf(
      await run({
        url: "https://example.com/en",
        checkBidirectional: false,
        checkAccessibility: false,
      }),
    );

    expect(text).toContain(`Self-referencing present: ${mark}`);
  });

  it("rejects an underscore where Google wants a hyphen", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(alternate("en_US", "https://example.com/en")),
    });

    const text = textOf(
      await run({
        url: "https://example.com/en",
        checkBidirectional: false,
        checkAccessibility: false,
      }),
    );

    expect(text).toContain("Language codes valid: ✗");
    expect(text).toContain("Invalid hreflang value: en_US");
  });

  it("says the accessibility check did not run rather than passing it", async () => {
    // The bug this pins: the field used to start at `true`, so a run that never
    // made a request still claimed every alternate was reachable.
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(
        alternate("en", "https://example.com/en") + alternate("fr", "https://example.com/fr"),
      ),
    });

    const text = textOf(
      await run({
        url: "https://example.com/en",
        checkBidirectional: false,
        checkAccessibility: false,
      }),
    );

    expect(text).toContain("URLs accessible: ? (not checked)");
  });

  it("flags an alternate that is not there", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(
        alternate("en", "https://example.com/en") + alternate("fr", "https://example.com/fr"),
      ),
      "https://example.com/fr": { status: 404, body: "Not Found" },
    });

    const text = textOf(
      await run({
        url: "https://example.com/en",
        checkBidirectional: false,
        checkAccessibility: true,
      }),
    );

    expect(text).toContain("URLs accessible: ✗");
  });

  it("warns when an international setup has no x-default", async () => {
    serve({
      "example.com/robots.txt": { status: 404, body: "" },
      "https://example.com/en": withLinks(
        alternate("en", "https://example.com/en") + alternate("fr", "https://example.com/fr"),
      ),
    });

    const text = textOf(
      await run({
        url: "https://example.com/en",
        checkBidirectional: false,
        checkAccessibility: false,
      }),
    );

    expect(text).toContain("Has x-default: ✗");
    expect(text).toContain("Missing x-default");
  });

  it("says a page with no hreflang has nothing to validate, instead of failing checks", async () => {
    // A site in one language: no tag is the correct state, not a missing one.
    serve({ "example.com": withLinks("") });

    const text = textOf(await run({ url: "https://example.com/" }));

    expect(text).toContain("=== NOT APPLICABLE ===");
    expect(text).toContain("correct for a page published in one language");
    expect(text).not.toContain("✗");
    expect(text).not.toContain("=== VALIDATION STATUS ===");
  });

  it("returns an error naming the input when the URL is not one", async () => {
    const result = await run({ url: "not-a-url" });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Invalid URL format");
  });
});
