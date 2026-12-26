# Route map

The application uses `/[slug]` for the content, customer, staff, and administrator routes below. Server-side role checks redirect users who do not have access to a portal. API authorization is enforced separately.

Runtime coverage differs by database mode. The default local mode uses the existing SQLite workflows below. When `DATABASE_URL` selects PostgreSQL, the customer registration/profile/tax-year/questionnaire slice ([phase-5a-status.md](./phase-5a-status.md)) identity, MFA, password recovery, staff administration and assignment ([phase-5a3-status.md](./phase-5a3-status.md)), documents, filing lifecycle, preparation, quality review, customer return review and application messaging ([phase-5a4-status.md](./phase-5a4-status.md)), and notifications, support, CRM, referrals, invoices, reports, audit history, content and customer MFA recovery ([phase-5a5-status.md](./phase-5a5-status.md)) are migrated. The route and action parity matrix is in [phase-5a6-status.md](./phase-5a6-status.md). Private object storage for PostgreSQL-mode documents is described in [phase-5b-status.md](./phase-5b-status.md). Nothing falls back to SQLite. `/billing` and `/mfa-recovery` exist only in PostgreSQL mode, as does `/api/content` published content.

## Public and authentication

- `/` — redesigned public homepage.
- `/about`, `/services`, `/how-it-works`, `/checklist`, `/faq`, `/contact`, `/privacy`, `/terms`, `/security`.
- `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email?token=...`.
- Local registration and recovery links are shown in the local development flow; no external email is delivered. Privacy and terms content are drafts, not approved production disclosures.

## Customer

- `/dashboard`, `/profile`, `/filings`, `/new-filing`, `/questionnaire`, `/documents`, `/messages`, `/referrals`, `/filing-review`, `/authorization`, `/payments`, `/notifications`, `/account-settings`, `/help`.
- Persistent local workflow routes: profile, annual filing creation, questionnaire/household save and resume, document upload/list/replacement, secure-message records, referral view/redemption, customer review receipt, invoices, support.
- `/notifications` persists private in-app notifications and category preferences. `/help` supports local customer/staff cases and replies. `/authorization` remains informational only; customer review does not constitute filing authorization.

## Tax preparer and reviewer

- `/workspace`, `/queue`, `/review`, `/preparation`, `/quality-review`, `/file-confirmation`, `/tasks`.
- The assigned-application panel provides role-scoped queue and workflow operations, document requests/review, tasks, and status transitions. Sample cards on these pages are not operational records.
- Preparers cannot approve their own prepared returns. Quality review requires the separately assigned reviewer. Filing-confirmation pages do not represent an IRS/state submission.

## Administration

- `/admin`, `/customers`, `/staff`, `/leads`, `/referral-admin`, `/reports`, `/audit`, `/content`, `/support`, `/support-queue`.
- Local administration supports staff access/role updates, customer directory and aggregate reports, lead status and time-zone-aware appointment notes, referral campaign and reward review, support triage, audit-event viewing, and permitted workflow actions. These are local operations only; staff invitations, content management and live external business operations are not available.

## API routes

- `/api/register`, `/api/verify-email`, `/api/auth`, `/api/password-reset`, `/api/security`.
- `/api/workflows` — customer, staff, and admin workflow reads/writes, subject to action-specific role and tenant authorization.
- `/api/documents` and `/api/documents/[id]` — local upload, authorized preview/download, and replacement.
- `/api/health` — local database health; production readiness reports blocked until the required adapters and approval are present.
- Local-only registration, recovery, workflow mutations, and document uploads are explicitly unavailable in production.
