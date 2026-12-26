# Local review guide

## Safe local startup

Use synthetic data only. Do not expose the local server to the public internet.

```powershell
npm ci
npx playwright install chromium
npm run dev
```

Open `http://localhost:3000`. If port 3000 is already occupied, Next.js may select another port; use the URL printed by the dev server. The Playwright suite starts its own server at `http://localhost:3100` with a temporary SQLite database and data directory, separate from your regular development database.

To run the automated checks:

```powershell
npm test
npm run test:e2e
npm run lint
npx tsc --noEmit
npm run build
npm audit
```

The local document flow requires Microsoft Defender on Windows or ClamAV configured with `PROTAXFILER_CLAMSCAN_PATH`. Uploads fail closed if the scanner is unavailable or cannot confirm a clean result. Test files must be synthetic PDF/JPEG/PNG files no larger than 10 MiB. The local health endpoint is `/api/health`; production readiness remains blocked and is reported by `/api/health?readiness=1`.

## Local demo accounts

Seeded demo accounts use password `demo` and contain fictional data:

| Role | Email |
|---|---|
| Customer | `demo@protaxfiler.test` |
| Tax preparer | `preparer@protaxfiler.test` |
| Tax reviewer | `reviewer@protaxfiler.test` |
| Administrator | `admin@protaxfiler.test` |

Use independent browser contexts to verify the role boundaries. Demo identities are rejected in production. For registration/recovery tests, use the local development link displayed by the application; no external email is sent.

## Customer workflow

Sign in as the customer, create a filing under **My tax filings**, save the household and conditional tax questionnaire, review the personalized document checklist, and upload only synthetic documents. A preparer must be assigned before staff requests can be answered. The preparer can request documents and upload a synthetic prepared-return file; the separately assigned reviewer must approve it before it becomes available in the customer review center. Customer review records a view receipt only—it is not a signature, consent, or legal filing authorization.

## Staff and administrator workflows

The administrator assigns a preparer and a different reviewer to a filing. The preparer reviews uploaded documents, requests missing items, records preparation tasks, and advances the application to independent quality review. The reviewer approves or rejects documents and controls the next status transition. Admin workflow panels also support local leads, referral campaigns/reviews, support records, and invoice tracking. General sample cards on content pages are not persisted operational records.

## Data isolation and cleanup

By default, the SQLite database, session secret, and private document objects live outside the project under `~/.protaxfiler/`. Set `PROTAXFILER_DB_PATH` to choose the SQLite file, or `PROTAXFILER_DATA_DIR` to choose the local data root. Keep private data outside the project. The Playwright test config uses a process-specific temporary directory, `.next-e2e`, and local port 3100; test traces and JSON results are written under the ignored `test-results/` folder.

Never use the existing local database for synthetic tests or remove it as cleanup. The browser suite owns only its isolated temporary test data.

## PostgreSQL mode

Setting `DATABASE_URL` (in `.env.local`) switches the application to PostgreSQL. Start the database with `npm run db:pg:up`, apply migrations with `npm run db:pg:migrate`, and provision the first staff account as described in [phase-5a3-status.md](./phase-5a3-status.md). Demo accounts do not exist in this mode. The workflow and its statuses are described in [phase-5a4-status.md](./phase-5a4-status.md), and the business modules in [phase-5a5-status.md](./phase-5a5-status.md). To move a synthetic SQLite dataset into PostgreSQL, see [phase-5a6-status.md](./phase-5a6-status.md). Private object storage for PostgreSQL-mode documents is described in [phase-5b-status.md](./phase-5b-status.md).

## Production boundary

This review package describes local implementation only. Document uploads, registration, password recovery, and workflow changes are disabled in production. Managed PostgreSQL hosting and managed object storage are not implemented. Do not enable them or deploy without approved infrastructure and independent security, privacy/compliance, legal, and operational review. No staging URL is available for this phase.
