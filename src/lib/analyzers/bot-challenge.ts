/**
 * Did a CDN or WAF answer our request with a bot challenge instead of the page?
 *
 * Google's post on moving to a CDN names the failure: blanket bot protection
 * and CAPTCHA challenges block Googlebot too, unless the CDN or WAF is set to
 * let verified bots through. We cannot ask as Googlebot — a request from our IP
 * with its user agent is exactly what such a rule is built to stop, and a pass
 * or fail there says nothing about the real crawler. What we can see is whether
 * *this* request was challenged, which is the one fact that makes the question
 * worth checking in the CDN's settings.
 *
 * Every signature below is one the vendor sets on a challenge or block response
 * and not on an ordinary page, so a match is evidence rather than a guess. A
 * miss is not an all-clear: plenty of protection challenges only after several
 * requests, or only some user agents.
 */

export interface BotChallenge {
  /** Who answered, as far as the response says. */
  vendor: string;
  /** The header or marker that gave it away, quoted so a reader can check it. */
  evidence: string;
}

/** A response header that only the vendor's challenge or block response carries. */
const HEADER_SIGNATURES: ReadonlyArray<{ vendor: string; header: string; matches: (value: string) => boolean }> = [
  // Cloudflare sets `cf-mitigated: challenge` on every challenge page.
  { vendor: "Cloudflare", header: "cf-mitigated", matches: (value) => /challenge/i.test(value) },
  // Vercel's firewall marks a challenged request the same way.
  { vendor: "Vercel", header: "x-vercel-mitigated", matches: (value) => /challenge/i.test(value) },
  // AWS WAF names the action it took.
  { vendor: "AWS WAF", header: "x-amzn-waf-action", matches: (value) => /captcha|challenge/i.test(value) },
];

/** Markers in a block page's body, checked only on a refusal status. */
const BODY_SIGNATURES: ReadonlyArray<{ vendor: string; marker: RegExp; label: string }> = [
  { vendor: "Cloudflare", marker: /\/cdn-cgi\/challenge-platform\//, label: "Cloudflare challenge script" },
  { vendor: "Cloudflare", marker: /<title>Just a moment\.\.\.<\/title>/i, label: "\"Just a moment...\" challenge page" },
  { vendor: "DataDome", marker: /captcha-delivery\.com/i, label: "DataDome captcha" },
  { vendor: "HUMAN (PerimeterX)", marker: /px-captcha|_pxCaptcha/, label: "PerimeterX captcha" },
  { vendor: "Akamai", marker: /<title>Access Denied<\/title>[\s\S]*Reference #/i, label: "Akamai \"Access Denied\" page" },
];

/** Statuses a challenge or block page is served with. */
const REFUSAL_STATUSES = new Set([401, 403, 405, 429, 503]);

export function detectBotChallenge(status: number, headers: Headers, body: string): BotChallenge | null {
  for (const signature of HEADER_SIGNATURES) {
    const value = headers.get(signature.header);
    if (value !== null && signature.matches(value)) {
      return { vendor: signature.vendor, evidence: `${signature.header}: ${value}` };
    }
  }

  if (!REFUSAL_STATUSES.has(status)) return null;

  for (const signature of BODY_SIGNATURES) {
    if (signature.marker.test(body)) {
      return { vendor: signature.vendor, evidence: `HTTP ${status} with a ${signature.label}` };
    }
  }

  return null;
}
