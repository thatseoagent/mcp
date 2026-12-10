import { describe, it, expect } from "vitest";
import { detectBotChallenge } from "@/lib/analyzers/bot-challenge";

const headers = (entries: Record<string, string> = {}) => new Headers(entries);

describe("detectBotChallenge", () => {
  it.each<[string, Record<string, string>, string]>([
    ["Cloudflare", { "cf-mitigated": "challenge" }, "cf-mitigated: challenge"],
    ["Vercel", { "x-vercel-mitigated": "challenge" }, "x-vercel-mitigated: challenge"],
    ["AWS WAF", { "x-amzn-waf-action": "captcha" }, "x-amzn-waf-action: captcha"],
  ])("recognises %s by the header it sets on a challenge", (vendor, set, evidence) => {
    expect(detectBotChallenge(403, headers(set), "")).toEqual({ vendor, evidence });
  });

  it("reads a block page's body only when the status is a refusal", () => {
    const body = '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/jsch/v1"></script>';

    expect(detectBotChallenge(403, headers(), body)?.vendor).toBe("Cloudflare");
    // The same script on a 200 is a page that loaded, not a challenge.
    expect(detectBotChallenge(200, headers(), body)).toBeNull();
  });

  it.each<[string, string]>([
    ["DataDome", '<iframe src="https://geo.captcha-delivery.com/captcha/"></iframe>'],
    ["HUMAN (PerimeterX)", '<div id="px-captcha"></div>'],
    ["Akamai", "<html><head><title>Access Denied</title></head><body>Reference #18.abc</body></html>"],
  ])("recognises a %s block page", (vendor, body) => {
    expect(detectBotChallenge(403, headers(), body)?.vendor).toBe(vendor);
  });

  it("finds nothing on an ordinary page or an ordinary error", () => {
    expect(detectBotChallenge(200, headers({ server: "cloudflare" }), "<h1>Hello</h1>")).toBeNull();
    expect(detectBotChallenge(403, headers({ server: "nginx" }), "<h1>Forbidden</h1>")).toBeNull();
  });
});
