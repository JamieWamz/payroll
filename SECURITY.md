# Security Policy

ZamPayroll implements monthly payroll workflows and has not been declared
production-ready. Account creation is invitation-only. Operator-issued company
invitations, tenant team invitations, login, cookie sessions, CSRF, credential
lockout, audit and tenant isolation are active security boundaries. Hosting,
backup restoration and deployment controls require commissioning before live use.

## Supported versions

During pre-release development, security fixes are made only on the latest
`main` branch.

| Version                                        | Supported      |
| ---------------------------------------------- | -------------- |
| Latest `main`                                  | Yes            |
| Older commits, forks, and unreleased snapshots | No             |
| Production releases                            | None exist yet |

This table will be revised when versioned releases are published.

## Report a vulnerability privately

Do not disclose a suspected vulnerability in a public issue, discussion, pull
request, commit message, screenshot, or social-media post.

Use the repository's
[private vulnerability reporting form](https://github.com/JamieWamz/payroll/security/advisories/new)
when it is available. It creates a private draft security advisory visible to
the repository's security maintainers. If GitHub does not offer the form, use a
private channel you already have with the repository owner to request a secure
reporting route **without including vulnerability details publicly**.

Include, where safe and relevant:

- the affected commit, component, route, or configuration;
- the vulnerability class and practical impact;
- minimal reproducible steps or a proof of concept using synthetic data;
- required privileges and deployment assumptions;
- whether exploitation may have exposed secrets or personal/payroll data;
- suggested mitigations, if known; and
- how you would like to be credited.

Do not include live credentials, access tokens, real employee information,
production database contents, or more data than is necessary to validate the
report. Encrypt sensitive supporting material using a method agreed with the
maintainer before sending it.

The maintainer will assess scope and coordinate validation, remediation, and
disclosure through the private report. Please allow time for a safe fix and
dependency or deployment coordination before publishing details. Do not test a
suspected issue against systems or data you do not own or have explicit
permission to assess.

## Data and credential handling

- Never use real payroll, employee, bank, tax, national-identifier, company, or
  customer data in development, tests, fixtures, logs, screenshots, issues, or
  pull requests.
- Never commit `.env`, credentials, tokens, private keys, certificates,
  database dumps, or production configuration. `.env.example` contains local
  placeholders only.
- Treat database connection URLs as secrets because they contain passwords.
- Minimize log fields and diagnostic exports. Do not log authentication secrets
  or complete payroll/request payloads.
- Never log passwords, encoded password verifiers, opaque session tokens, CSRF
  tokens, cookies, authorization headers, or raw client IP addresses. The audit
  contract deliberately rejects secret-bearing metadata keys.
- If a secret is exposed, revoke or rotate it at its source; deleting Git
  history or closing an issue is not sufficient.
- If personal or payroll data may be exposed, stop further disclosure,
  preserve minimal incident evidence, and escalate privately for legal and
  incident-response assessment.

## Employee bank-detail changes

Changing where pay goes is the main payroll-diversion risk, so employees can
only suggest a new bank account (ADR 0020). A reviewer with access to bank
details approves it, never the person it is about or the person who asked.
The employee's sign-in address is emailed when a bank change is requested,
approved or rejected. Notifications and emails carry no account numbers or
other personal values, and employees only ever see the last four digits.
Reviewers should confirm a bank change with the employee by another route
before approving it.

## API response headers

The API sends this baseline on every response, including errors and 404s
(`apps/api/src/config/security-headers.ts`, tested in
`apps/api/test/security-headers.test.ts`):

| Header                         | Value                                                                                                       | Why                                                                           |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `Content-Security-Policy`      | `default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'`                              | The API serves JSON and downloads, never pages; nothing may load or frame it. |
| `X-Frame-Options`              | `DENY`                                                                                                      | Framing protection for older browsers.                                        |
| `X-Content-Type-Options`       | `nosniff`                                                                                                   | Browsers must not reinterpret JSON, CSV or PDF as script or HTML.             |
| `Referrer-Policy`              | `no-referrer`                                                                                               | API URLs contain company, employee and run ids.                               |
| `Cross-Origin-Resource-Policy` | `same-origin`                                                                                               | Other sites cannot embed API responses.                                       |
| `Cross-Origin-Opener-Policy`   | `same-origin`                                                                                               | Isolates the browsing context.                                                |
| `Cache-Control`                | `no-store` unless the route sets its own                                                                    | Every answer is per-user payroll or account data.                             |
| `Strict-Transport-Security`    | `max-age=31536000`, only when `DEPLOYMENT_ENV` is `staging`/`production` and the request arrived over HTTPS | HSTS over HTTP is meaningless, and local or CI HTTP must keep working.        |

Helmet's remaining defaults (`Origin-Agent-Cluster`, `X-DNS-Prefetch-Control`,
`X-Download-Options`, `X-Permitted-Cross-Domain-Policies`, `X-XSS-Protection: 0`)
are also sent. "Arrived over HTTPS" uses `X-Forwarded-Proto`, which Fastify
believes only with `TRUST_PROXY=true`; staging and production set it (see
DEPLOYMENT.md), so HSTS is sent there. `includeSubDomains` and `preload` are left
to the operator, who knows what else runs under the domain; add them at the
public HTTPS proxy if wanted.

The web Nginx (`apps/web/docker/default.conf`) sends the page policy (CSP,
`X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) for the React app
only. Its `/api/` location has its own `add_header` lines, which stops Nginx
from also adding the page headers to API answers; before this, proxied API
answers carried two conflicting `X-Frame-Options` and `Referrer-Policy`
values. That location sets the API's CSP, `X-Frame-Options: DENY` and
`X-Content-Type-Options: nosniff` with `always`, so Nginx's own 429, 502 and
504 pages carry them too, and hides the API's copies of those three so each
appears once (checked against a stand-in upstream; the values are kept equal
to the API's by `security-headers.test.ts`). It also returns `X-Request-Id`.

Client addresses: per-address rate limits (sign-up, sign-in, password reset,
two-step) and Nginx's `/api/` limit need the real client address. The public
HTTPS proxy overwrites `X-Real-IP` with the address it saw; the web Nginx
believes it only from loopback and private hops (`real_ip`), keys its rate
limit on the result, and overwrites `X-Forwarded-For` with it. With
`TRUST_PROXY=true` the API believes forwarded headers only from its immediate
peer and only when that peer has a loopback or private address
(`config/trusted-proxy.ts`). Before 12 December 2026 the API trusted every hop
and Nginx keyed its limit on the raw `X-Forwarded-For`, so a client could
choose its own address and escape both limits.

Request ids: the API uses a random UUID per request. Behind the trusted proxy
(`TRUST_PROXY=true`) it reuses Nginx's `$request_id` when the header has
Nginx's 32-hex format, so the `X-Request-Id` a user reports matches the API log
line and the `request_id` of any audit event. A client behind the bundled
Nginx can't choose the id, because Nginx overwrites the header. If the API is
reached directly with `TRUST_PROXY=true`, a client could send any 32-hex value,
so only enable that setting behind a proxy that overwrites `X-Request-Id`.

## Deployment responsibility

The Compose files are a local and foundation deployment baseline. Example
passwords are unsafe, PostgreSQL passwords stored in an initialized named
volume do not change merely because `.env` changes, and the repository does not
provide production TLS termination, external secret management, backup and
restore operations, monitoring/alerting, tenant authorization enforcement, or
compliance certification. Authentication endpoints have local throttling, but
deployment-level abuse and denial-of-service protection remain required.

Anyone deploying the software is responsible for threat modeling the target
environment, replacing all credentials, restricting ingress, configuring TLS
and trusted proxies, managing secrets and keys, patching dependencies and base
images, backing up and testing recovery, monitoring security events, and
meeting applicable Zambian legal and regulatory obligations. Enabling
`TRUST_PROXY` without a known trusted proxy boundary can make forwarded client
metadata untrustworthy.
Set `SESSION_COOKIE_SECURE=true` for HTTPS deployments; the false local default
exists only so loopback HTTP development remains usable.

An application's use of this repository or successful test results must not be
represented as proof of payroll correctness, statutory compliance, or security
certification.

## Dependency reports

Reports for a vulnerability that affects an upstream package or container
image are welcome when they explain whether ZamPayroll's pinned version and
reachable code or image path are affected. Prefer coordinated disclosure with
the upstream project when the flaw is not specific to this repository.

Copyright 2026 Wamz Wamu. This policy is documentation, not a guarantee of
service or a waiver of legal rights.
