# Phase 3 feature status

This status describes the local development implementation. It is not a production-readiness certification and applies only to synthetic data in an isolated local environment.

Phase 4 changes and the current deployment decision are recorded in [phase-4-status.md](./phase-4-status.md). The Phase 3 items below remain the baseline; Phase 4 additionally implements local notification preferences/inbox, support case triage/replies, admin customer/staff/report/audit views, one-time MFA recovery codes, timezone-aware lead appointment conflict checks, and a fail-closed health/readiness endpoint.

PostgreSQL mode covers the business modules as of Phase 5A.5 and can import synthetic SQLite datasets as of Phase 5A.6; see [phase-5a5-status.md](./phase-5a5-status.md) and [phase-5a6-status.md](./phase-5a6-status.md). Private object storage for PostgreSQL-mode documents is described in [phase-5b-status.md](./phase-5b-status.md). The lists below describe the SQLite baseline.

## Implemented and verified locally

- Registration, one-time email-verification link capture, login/logout, password-reset link capture, eight-hour signed sessions backed by revocable database session records, role checks, login throttling, and optional authenticator-app TOTP MFA.
- Production isolation for seeded demo identities and local-only registration, password recovery, workflow writes, and document uploads.
- Persistent customer profiles, multiple annual application records, spouse/dependent details, conditional questionnaire answers, save/resume, personalized document checklists, application status history, and customer review receipts.
- Local-only private document storage outside the project directory; PDF/JPEG/PNG type and size checks; quarantine before antivirus scanning; fail-closed behavior if a supported scanner cannot confirm a clean result; document categories, multiple documents, replacement/version history, authorized access, and staff review/request actions.
- Role-scoped staff assignment, document requests and responses, preparation tasks, independent reviewer approval, prepared-return upload, customer review/download, and local invoice tracking.
- Existing CRM and support functions: public inquiry/lead capture, staff status/assignment/appointment notes, and customer support records.
- Referral attribution, administrator qualification/approval, local referral credit ledger, redemption, and duplicate-redemption prevention.
- Playwright coverage with isolated temporary storage/database and distinct customer, preparer, reviewer, administrator, and referrer contexts. Desktop/mobile screenshots are in `screenshots/`.

## Preview-only or incomplete

- General cards and actions on content pages are examples, not persisted records. Staff workflow actions are available through the assigned-application panel; adjacent sample cards are not professional decisions.
- Authorization guidance, filing-confirmation examples, and content management remain informational. Phase 4 adds local aggregate reports, an audit-event view, notifications, support triage, and customer/staff directories; these do not create external filing confirmation or a compliance-grade audit service.
- Invoice records are local tracking only; there is no payment processing. Referral credits are local ledger entries, not cash or a production reward obligation.
- Tax calculations, professional return generation, electronic signatures, and IRS/state transmission are not implemented. Prepared-return PDFs in tests are synthetic files, not calculated tax returns.
- Profile collection is limited to non-sensitive local fields. Do not enter SSNs, real taxpayer information, or real tax documents.

## Production blockers

- Managed PostgreSQL and private object storage, production secrets/session infrastructure, email delivery and managed identity/MFA, malware-scanning operations, production backups, monitoring, incident response, and retention/deletion controls.
- Payment, e-signature/authorization, tax preparation/calculation, and IRS/state filing integrations, each subject to provider selection, legal review, and operational approval.
- Independent security and privacy/compliance review, production hardening, accessibility and cross-browser review, and approved operational procedures.
- No authorized staging environment or staging URL was found or used for this phase.

## Phase 2 acceptance audit summary

The existing homepage, referral, CRM/lead, and support workflows were preserved. Referral, lead, support, customer portal, staff portal, administrator portal, and mobile navigation were checked through the local browser suite. The audit found and fixed spoofable forwarded-IP login throttling, non-revocable sessions, plaintext demo-password seeding, session-token collisions, and preparer self-approval of prepared returns. The full acceptance and security evidence is in `qa.md` and `security-status.md`.
