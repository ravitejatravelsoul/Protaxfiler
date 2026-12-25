# Protaxfiler

Local development prototype for reviewing a customer-to-tax-preparer workflow. This application is **not approved for production or real taxpayer data**.

## Start locally

```powershell
npm ci
npm run dev
```

Open `http://localhost:3000`. Use only synthetic information. Keep the local server private.

## Local demo access

The seeded local accounts use password `demo`:

| Role | Email |
|---|---|
| Customer | `demo@protaxfiler.test` |
| Tax preparer | `preparer@protaxfiler.test` |
| Tax reviewer | `reviewer@protaxfiler.test` |
| Administrator | `admin@protaxfiler.test` |

Demo identities are rejected in production. Local registration and password recovery show development-only verification/reset links; no email is sent.

## Workflow overview

- Customer: `/dashboard` → `/filings` or `/new-filing` → `/questionnaire` → `/documents` → `/messages` and `/help` → `/filing-review` → `/payments`.
- Staff: `/workspace` → assigned applications → requests/documents/tasks → preparation → independent quality review → customer return review.
- Administrator: `/admin`, `/leads`, `/referral-admin` for local assignment, lead, and referral workflows.

Application data, household information, questionnaire answers, status history, document records, staff tasks, support, lead and referral records, and invoices persist locally. General sample cards, authorization guidance, filing confirmation, and some reports/admin pages are previews. Customer review is only a receipt, not filing authorization. The app does not calculate or file returns.

## Document security boundary

Local development supports synthetic PDF/JPEG/PNG uploads up to 10 MiB. Files are stored outside the project in a private local directory and remain quarantined until Microsoft Defender or a configured ClamAV scanner explicitly confirms a clean result. Uploads fail closed if the scanner is missing or ambiguous. Production uploads are disabled. Never use real taxpayer documents.

## Validation

```powershell
npm test
npm run test:e2e
npm run lint
npx tsc --noEmit
npm run build
npm audit
```

For Playwright browser coverage, install Chromium once with `npx playwright install chromium`. The suite uses an isolated temporary database/data directory and a separate local port. It captures screenshots under `docs/review/screenshots/` and writes detailed traces/results to the ignored `test-results/` folder.

## Local data and production status

The default SQLite database, local session secret, and private document data are stored outside the project under `~/.protaxfiler/`. `PROTAXFILER_DB_PATH` selects a database file; `PROTAXFILER_DATA_DIR` selects the data root. ClamAV may be configured with `PROTAXFILER_CLAMSCAN_PATH`. Set `SESSION_SECRET` to a random value of at least 32 characters if running production-mode checks; that does not make this prototype production-ready.

This is a local implementation foundation. Production use requires approved managed identity/MFA, email, storage, scanning, database/backups, monitoring, retention and incident-response controls; legal and privacy/compliance review; and independent security review. Payment processing, e-signature/authorization, tax calculation/return generation, and IRS/state filing integrations are not implemented. No authorized staging URL is available.

## Review package

See [`docs/review/index.html`](./docs/review/index.html) for the local guide, route map, feature status, browser QA evidence, screenshots, and security blockers.
