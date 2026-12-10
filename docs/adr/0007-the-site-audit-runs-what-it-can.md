# The site audit runs what it can, and says what it left out

Supersedes the part of [ADR-0003](./0003-tools-fail-rather-than-degrade.md) that
made `run_site_audit` refuse without Google access. The rest of ADR-0003 stands:
every other Tool that cannot do its job returns an error naming what to configure,
and a scored Tool states its coverage.

`run_site_audit` asks first what this server can read for the Site, then runs that:

- **The public surface, always**: on-page basics, robots.txt, security headers, and
  the GEO and E-E-A-T scores of the home page. It needs no access of any kind.
- **Search Console**, when the Google login can read a property covering the domain.
- **Analytics**, when the login works and a GA4 property is known for the Site.
- **History**, when the database is available. Without one the report is still
  given, and says the run was not recorded.

The report opens with what it covers: each section included, or not included with
the reason (no login, no property, an unverified property, no GA4 property linked,
Google failing on this run). It calls itself **full** when every section ran and
**basic** otherwise. Missing access is not an error, and neither is a section
Google failed on: that section says so and the rest of the report stands.

## Why

ADR-0003 assumed the Operator usually has the access, so a smaller report was more
likely an unsurfaced misconfiguration than a choice. The Operator decided
otherwise: auditing a domain without its Google access — a prospect's site, a
quick basic report — is an ordinary job, and refusing it sent them to assemble the
same public-surface checks by hand.

What ADR-0003 guarded against still matters: a partial result that looks
complete. That is now answered by the coverage list rather than by refusing. A
basic report says it is basic and names each missing section with its reason, in
the first lines a reader sees.

## Consequences

- Readings are recorded only for sections that ran. A section that ran and could
  not answer records `null`; a section left out records nothing.
- A windowed reading stores its window (`window_days`), and runs are compared only
  over the same window, so a 7-day run is never set against a 28-day one.
- The home page's GEO and E-E-A-T scores are now recorded, read through the same
  code as `seo_geo_score` and `seo_eeat_score`.
