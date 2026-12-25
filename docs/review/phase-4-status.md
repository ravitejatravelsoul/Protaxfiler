# Phase 4 status: local business-platform extension

## Overall result: PARTIAL

Phase 4 adds useful, persistent local workflow surfaces on top of the Phase 3 SQLite implementation. It does **not** deliver the managed database, storage, operational integrations, or independently reviewed deployment required for a production/staging business platform. Use synthetic data only.

## Implemented locally

- Persistent in-app notification inbox and per-category preferences, with owner-scoped reads and idempotent event creation.
- Support case triage, priority/status management, assignment to authorized staff, customer-visible replies, internal notes, customer reopening, and notification events.
- Aggregate administrative reports, an audit-event view, customer directory, and staff directory with privilege-aware role/access updates and session revocation on suspension.
- Local MFA recovery codes are one-time and stored hashed. MFA encryption uses a distinct local key; production requires a separately managed `MFA_ENCRYPTION_KEY`.
- Admin lead appointment time-zone conversion to UTC with transactional conflict checking.
- Local health endpoint with database/migration information and explicit blocked production readiness checks.
- Homepage copy now describes functional local workflows accurately and distinguishes them from consultation booking, payments, tax calculations, and filing.
- CI workflow now runs Playwright and full dependency audit and retains browser artifacts.

## Partial, preview-only, or not implemented

- The production database and managed private object storage remain unimplemented. The app still runs on local SQLite and local filesystem storage; no PostgreSQL adapter, RLS policy set, production object-storage adapter, or tested managed migration path exists.
- Staging deployment, an authorized staging URL, production release approval, operational metrics/alerting, backup/restore, retention/deletion/export controls, and independent security/privacy/compliance/legal review remain unavailable.
- Email delivery, staff invitations, managed identity/MFA, SMS/push delivery, payment processing, tax calculation, return generation, e-signature, and federal/state e-file integrations are not enabled.
- Appointment scheduling is a lead follow-up field, not a complete customer/staff booking calendar with availability, rescheduling, reminders, or cancellation.
- In-app notifications do not send email, SMS, or push alerts. Support has no external service desk integration.
- Referral reversal/chargeback operations and a customer promotion-redemption checkout are not implemented.
- Knowledge-center content management, localization, formal accessibility certification, broad performance budgets, a written incident response plan, and a completed threat model/WISP require additional work and review.
- Core content/status examples that are explicitly marked as informational remain examples, not submitted tax, authorization, payment, or filing actions.

## External workflow failure investigation

GitHub Actions runs `51835579843` and post-push run `51838719903` were reported as failed. The latest workflow-run API response exposed zero jobs, and the log endpoint returned 404, so neither failure could be attributed to a particular job or command. CI configuration has been expanded; a successful hosted run with job-level evidence must still be observed before relying on CI as release evidence.

## Release decision

**Local development/review:** usable with synthetic data and the safe demo instructions in `guide.md`.

**Staging:** not ready; no authorized staging environment/URL or production-equivalent adapters are configured.

**Production:** blocked. Keep production document uploads and local-only account/workflow operations disabled until architecture, infrastructure, reviews, and release approvals are complete.
