# Security and Privacy: Exora

> Threats, controls and the RBAC matrix. The target is OWASP ASVS Level 1, plus the tenant-isolation and privacy controls specific to Exora.
> Related: [ARCHITECTURE.md §6](ARCHITECTURE.md#6-multi-tenancy) · [TRACEABILITY_PRIVACY.md](TRACEABILITY_PRIVACY.md) · [AI_REPORTING.md §7](AI_REPORTING.md#7-privacy-and-safety)

---

## 1. Assets to protect

| Asset | Why it matters |
|---|---|
| Exporter's vendor network | The exporter's commercial edge (buyers could bypass them) |
| Order prices, buyers, payment status | Commercially sensitive |
| Worker personal data (name, phone) | Personal data |
| Verification documents (NTN, chamber certificate) | Identity fraud risk |
| Trace history integrity | Buyer trust |
| LLM spend and messaging quota | Cost abuse |

## 2. Threat model (STRIDE summary)

| Threat | Example | Controls |
|---|---|---|
| **S**poofing | Stolen worker phone, OTP brute force | OTP rate limit (5/hour/phone), PIN lockout after 5 tries, device revocation, short-lived JWT |
| **T**ampering | Edit a progress event to hide a delay | Append-only events, hash chain, audit log, DB role without UPDATE/DELETE on `trace_events` |
| **R**epudiation | "I never approved that report" | Audit log with actor, IP and device. Approvals recorded with user ID. |
| **I**nformation disclosure | Buyer sees vendor names. Tenant A sees tenant B's data. | Buyer projection allow-list, tenant-scoped Prisma client, RLS (S), leak tests |
| **D**enial of service | Flood `/sync/push`, LLM cost abuse | Rate limits, payload limits, per-org LLM budget, queue concurrency |
| **E**levation of privilege | A worker calls a manager endpoint | RBAC guards on every route (deny by default), tests per role |

## 3. RBAC matrix

✓ = allowed · own = only records assigned to or created by them · — = denied

| Permission | owner | manager | supervisor | worker | vendor_admin | vendor_worker | buyer_admin | buyer_viewer | qc_agent | platform_admin |
|---|---|---|---|---|---|---|---|---|---|---|
| Org settings, billing, verification submit | ✓ | — | — | — | — | — | — | — | — | — |
| Invite/manage team | ✓ | ✓ (not owner) | — | — | own vendor team | — | own buyer team | — | — | ✓ |
| Templates | ✓ | ✓ | — | — | — | — | — | — | — | — |
| Create/confirm/edit orders | ✓ | ✓ | — | — | — | — | — | — | — | — |
| View all orders (internal) | ✓ | ✓ | section | — | — | — | — | — | — | support (audited) |
| Assign stages to vendors | ✓ | ✓ | section | — | — | — | — | — | — | — |
| Record progress / issues | ✓ | ✓ | ✓ | own tasks | own vendor | own tasks | — | — | — | — |
| Vendor directory | ✓ | ✓ | read | — | — | — | — | — | — | — |
| Payments: view | ✓ | ✓ | — | — | — | — | own orders | own orders | — | — |
| Payments: record receipt | ✓ | ✓ (configurable) | — | — | — | — | — | — | — | — |
| Approve buyer reports | ✓ | ✓ | — | — | — | — | — | — | — | — |
| Disclosure settings | ✓ | — | — | — | — | — | — | — | — | — |
| Buyer projection of orders | — | — | — | — | — | — | ✓ | ✓ | assigned | — |
| Comment on order | ✓ | ✓ | — | — | — | — | ✓ | ✓ | ✓ | — |
| Audit log | ✓ | — | — | — | — | — | — | — | — | ✓ |
| Verification review, DLQ, usage | — | — | — | — | — | — | — | — | — | ✓ |

Implemented as a permission map in `packages/shared/src/permissions.ts`, used by API guards and also by the UI (hiding buttons). The UI check is never the only check.

## 4. Controls checklist

**Auth and sessions**
- [x] Passwords hashed with argon2id. Minimum 10 characters, checked against a short list of very common passwords (a full breached-password check is not done).
- [x] Access JWT 15 min. Refresh token rotating and stored hashed. Reuse detection revokes the whole family.
- [ ] Mobile tokens in `expo-secure-store` (available in Expo Go). PIN hash stored only on the device and the server-side device record.
- [ ] Web: httpOnly, Secure, SameSite=Lax cookies for refresh. CSRF token for cookie-auth mutations.

**Multi-tenancy**
- [x] Every Prisma query on a tenant table goes through the tenant-scoped client extension in `packages/db`.
- [ ] A lint rule or code review checklist flags raw Prisma queries (`$queryRaw`) without `org_id`.
- [ ] Integration test: user of org A requests every list/detail endpoint for org B IDs → 404. (Done for reports, deliveries, channels, invites and members; extend as endpoints are added.)
- [ ] (S) PostgreSQL RLS policies, added through a raw-SQL Prisma migration.

**Input and output**
- [x] zod validation on every request body, query and param.
- [x] Output DTOs are also allow-listed. Never return Prisma models directly.
- [ ] File uploads: MIME sniffing, size limits, image re-encoding (strips EXIF and payloads), private bucket, short-lived signed URLs.
- [ ] Markdown from the LLM or users is sanitised before HTML rendering.

**Secrets and infrastructure**
- [ ] No secrets in git. `.env` is ignored (already in `.gitignore`). Production secrets go in the secrets manager.
- [ ] Only `EXPO_PUBLIC_*` variables reach the mobile app, and those must never hold secrets (they are bundled into the JavaScript).
- [ ] TLS everywhere. HSTS. Security headers (CSP) on web.
- [ ] Least-privilege DB roles: the migration role (used by `prisma migrate deploy`) is separate from the app runtime role.
- [ ] Dependency scanning (Dependabot / `npm audit`) in CI.
- [ ] Daily DB backups. Restore tested once before the pilot.

**Webhooks**
- [ ] Verify the WhatsApp webhook signature. Make email webhooks idempotent.

**LLM**
- [ ] Only fact packs and buyer projections are sent. No vendor or worker PII.
- [ ] Untrusted text (chats, comments) is delimited, and there's no tool access in extraction.
- [ ] Per-org token budget and global kill switch (`LLM_ENABLED=false` → template reports).

## 5. Privacy

- **Pakistan:** keep an eye on the status of the Personal Data Protection Bill and follow its principles (consent, purpose limitation, security).
- **EU buyers:** buyer contact data falls under GDPR expectations. Have a privacy notice and a data processing summary, with deletion and export on request.
- **Retention:** raw LLM prompts are kept for 90 days. Progress photos are kept for the order lifetime + 2 years (configurable). Deactivated worker PII is deleted after 30 days, and their events stay with a pseudonymous actor ID.
- Consent screen in the worker app (Urdu) explaining what is collected.

## 6. Security testing plan

- Unit tests for permission checks per role and endpoint (table-driven from §3).
- Integration tests for tenant isolation and the buyer projection leak test.
- OWASP ZAP baseline scan against staging (P5).
- A manual review of the ASVS L1 checklist, recorded in `docs/security-review.md` *(planned)*.

## Linked accounts and automation (December 2026)

- [x] Connection credentials are AES-256-GCM encrypted, bound to their row, never returned by the API, and wiped on disconnect.
- [x] Outbound webhook targets must be public HTTPS; private ranges and names resolving to them are refused (SSRF); redirects are not followed; calls are HMAC signed.
- [x] OAuth `state` is a signed 10 minute token naming the organisation, user and provider; the one-time code is stored encrypted and exchanged by the worker.
- [x] Message templates see only allow-listed customer facts, and a missing value stops the step.
- [x] Inbound hook URLs are bearer secrets: hashed at rest, rotatable, rate limited.
- [ ] Tokens refreshed by providers (Google) are re-encrypted on every refresh: built, proven only against a stand-in.
- [ ] Rotating `ENCRYPTION_KEY` without making everyone reconnect (key versioning) is not built.

## Security hardening and monitoring (Chunk 17, F-SEC-01)

The full findings, fixes, thresholds and residual risks are in [SECURITY_REPORT.md](SECURITY_REPORT.md). In short:

- [x] Every route is rate limited per caller (token hash, or address when anonymous); 429 with `Retry-After`; health exempt. `RATE_LIMIT_PER_MIN`, `RATE_LIMIT_ANON_PER_MIN`, `TRUST_PROXY=1` behind the web proxy. In memory per process.
- [x] Security headers and an `X-Correlation-Id` on every answer; the id is stored on each audit row. A caller-supplied id is kept only if it is 8 to 64 plain characters.
- [x] The audit trail records outcome (`success`, `denied`, `failed`) and correlation id; its `meta` is redacted, including credentials written in running text; refused attempts by real members are recorded as `access.denied`; it stays append-only.
- [x] Agents: everything a model reads is escaped so it cannot close its data block; an answer that contains a credential is discarded (`unsafe_output`).
- [x] `GET /v1/ops/health` and public `GET /v1/health/ready`; worker `health watch` logs `ALERT` lines.
- [x] A test fails if any route lacks an access rule, if a public route is added without review, if any role can reach a route it lacks the permission for, or if one company can reach another's data.
- [ ] Rate limit counts shared across API processes (Redis or database).
- [ ] RLS policies exercised by a non-superuser test role.
- [ ] Dependency scan, penetration test, web app header review.
