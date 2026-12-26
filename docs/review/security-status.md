# Security status

The statements below describe SQLite mode. PostgreSQL identity controls are in [phase-5a3-status.md](./phase-5a3-status.md); document, workflow and messaging controls, and the trust boundary, are in [phase-5a4-status.md](./phase-5a4-status.md); business-module, financial, public-form and MFA recovery controls are in [phase-5a5-status.md](./phase-5a5-status.md); data import, imported-account activation and list paging are in [phase-5a6-status.md](./phase-5a6-status.md). Private object storage for PostgreSQL-mode documents is described in [phase-5b-status.md](./phase-5b-status.md).

## Local protections implemented

- Passwords use scrypt hashes. Login throttling does not trust caller-supplied `X-Forwarded-For` values.
- Signed HTTP-only, `SameSite=Strict` cookies are backed by hashed session records in SQLite. Sessions expire after eight hours, are checked against the database for each request, and can be revoked on logout or password reset. Random session IDs prevent same-second token collisions.
- Customer, preparer, reviewer, administrator, and super-administrator authorization is checked server-side. Customer records are scoped to the authenticated customer; staff applications are scoped to assignment; cross-customer/year and unassigned-staff requests are denied.
- Registration verification and password-reset tokens are hashed at rest and expire. Password recovery links are only captured in the local development response. Local TOTP MFA secrets are encrypted with AES-256-GCM using a separate local encryption key; production requires a separately managed `MFA_ENCRYPTION_KEY`. MFA recovery codes are single-use and stored hashed.
- Mutation routes check same-host Origin where required. Production mode disables demo accounts, local registration, local recovery, workflow mutations, and document uploads.
- Documents are limited to 10 MiB and PDF/JPEG/PNG signatures; private local storage is required to be outside the project tree. New files remain in quarantine until the local scanner explicitly confirms clean. Unavailable scanner, timeout, ambiguous output, and detected threats prevent publication. Stored-document authorization checks enforce customer/application isolation and the current document version.
- SQLite migrations add tenant-integrity constraints/triggers for application, customer, tax year, document, household, invoice, and referral relationships.
- Notification reads/preferences and support cases/replies enforce user ownership and staff assignment checks. Audit rows are append-only in SQLite; this is not an independently protected compliance log.
- Staff suspension revokes active sessions. Only super-administrators can grant administrator-level roles, and the last active super-administrator cannot be removed by this workflow.
- Production readiness stays explicitly blocked in `/api/health?readiness=1` until hosted database and storage adapters and independent release approval are available.

## Verification performed

- Browser tests exercise two independent synthetic customers plus preparer, reviewer, administrator, and referrer roles; tenant and role denial; secure registration/recovery/session controls; upload type/size rejection; approved document review/replacement; referral credit attribution/redemption/duplicate prevention; leads, support, and invoice views.
- Unit tests validate explicit clean/infected/unknown antivirus verdict handling, including Microsoft Defender's detected-threat output, plus migration, foreign-key, tenant-integrity, and redemption constraints.
- Scanner absence and ambiguous scanner output fail closed by implementation. Test malware-shaped bytes are rejected before storage unless they pass document validation; no claim is made that the lightweight PDF checks replace a production document parser or antivirus certification.
- See `qa.md` for command-level results and `screenshots/` for browser evidence.

## Limitations and production blockers

- Local SQLite, local filesystem storage, local session signing, and the machine's antivirus command are not a managed production architecture. No independent penetration test, compliance assessment, or production threat-model review has been completed.
- Local authenticator TOTP and single-use recovery codes are not a managed MFA service. Operational account recovery and verified external notification are not integrated. Email is not sent.
- The PDF acceptance check is structural and intentionally lightweight. It does not provide parser hardening, content disarm/reconstruction, or a malware-scanning SLA.
- No production object-storage policy, key management, encrypted backup/restore, retention/deletion workflow, incident response, security monitoring, or privacy/compliance controls are established.
- Payment processing, e-signature/legal authorization, tax calculation/return generation, and IRS/state filing are absent. No external submission is simulated.
- Independent security, privacy/compliance, legal, and operations reviews and approved infrastructure are required before any production use.

## Credential hygiene

Never paste a GitHub token or other credential into chat or source. Any credential already exposed must be revoked with its provider. Use a credential manager or approved secret store; do not put credentials in Git remotes or review documents.
