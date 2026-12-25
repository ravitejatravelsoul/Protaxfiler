# Phase 5A — PostgreSQL customer vertical slice

## Result: PARTIAL

This branch delivers and verifies a real local PostgreSQL runtime for customer registration, email verification, login/session lookup, profile updates, tax-year filing creation, questionnaire/household persistence, and customer isolation. It does not complete the requested migration of the rest of the application. Use synthetic data only; production activation remains blocked.

## PostgreSQL setup and startup

Requirements: Node.js 24, npm dependencies, and Docker Desktop with Compose.

On a new local checkout:

```powershell
npm ci
npm run db:pg:configure
npm run db:pg:up
npm run db:pg:migrate
npm run dev
```

`db:pg:configure` creates random local credentials in ignored `infra/postgres/.env` and `.env.local`; it refuses to overwrite either file. Keep both files private and out of Git. The PostgreSQL service is `postgres:17-alpine`, bound only to `127.0.0.1:54329`, with the named `protaxfiler-postgres-data` volume and a health check. `DATABASE_URL` uses the restricted `protaxfiler_app` role; migrations use the separate local administrator URL. `npm run db:pg:down` stops/removes the Compose container and network but preserves the named volume.

The configured local account flow is synthetic-only:

1. Open `http://localhost:3000/register`, create a fictional customer using a reserved `.test` email, and follow the local verification link displayed after registration.
2. Sign in at `/login`.
3. Use `/profile`, `/new-filing`, and `/questionnaire`.

No email is sent. Do not use a real customer's email, password, identity, or tax information. PostgreSQL runtime mode has demo seeding disabled.

## PostgreSQL route map and current coverage

PostgreSQL-backed paths exercised by the browser suite:

- `POST /api/register`, `GET /api/verify-email`, `POST/DELETE /api/auth`
- `GET /api/health`
- `GET /api/workflows?resource=profile|filings|application`
- `POST /api/workflows` actions `profile.update`, `filing.create`, and `questionnaire.save`
- Customer pages `/dashboard`, `/profile`, `/new-filing`, `/questionnaire`, and the filing list used by the workflow

Other operational modules are not PostgreSQL-migrated. They must not be treated as supported in PostgreSQL mode; legacy SQLite access is guarded and throws instead of opening or falling back to SQLite. Staff sign-in is explicitly denied in PostgreSQL mode until staff authentication and authorization are migrated.

The current `/api/security`, `/api/password-reset`, and `/api/documents` endpoints explicitly return `501 Not Implemented` in PostgreSQL mode rather than attempting SQLite access. Unsupported actions through `/api/workflows` likewise return `501`.

## Implemented

- PostgreSQL 17 Compose service, health check, persistent project-specific volume, local connection settings, restricted runtime role, and separate migration credentials.
- Versioned PostgreSQL migration `postgres/migrations/0001_customer_vertical_slice.sql` for users, profiles, applications, questionnaire JSON, spouse/dependent rows, application events, sessions, verification tokens, rate-limit records, email capture, audit records, indexes, and RLS policies for the supported slice.
- Request-scoped actor context is set transaction-locally on the checked-out pool connection. The runtime role is verified as non-superuser, without `CREATEDB`, `CREATEROLE`, or `BYPASSRLS`.
- Synthetic browser registration, verification, login, profile update, filing creation, questionnaire save/resume, page refresh, application-server process restart, reauthentication, and post-restart data reads.
- Cross-customer read/write denial is checked using the restricted application database role and separate browser customer contexts.

## Not migrated or not verified

- Staff/admin login, MFA, password recovery, staff assignments, preparer/reviewer tasks, documents and review metadata, messaging, support, referrals/credits, CRM/leads, notifications, invoices, reports, and remaining audit/account settings.
- A SQLite-to-PostgreSQL synthetic-record transfer/reconciliation utility. `db:pg:migrate` applies PostgreSQL schema migrations only; it does not copy SQLite records.
- Full schema conversion for the application's SQLite migrations, complete PostgreSQL query/repository layer, and PostgreSQL regression coverage for all existing business workflows.
- Application authorization checks for staff roles and RLS policies across unported domains.
- Object storage remains out of scope; the existing local filesystem implementation is not migrated. Do not use production document uploads.

The acceptance fallback was used: the working customer vertical slice was prioritized. This is not a complete Phase 5A migration.

## Verification evidence

Run the PostgreSQL tests after setup:

```powershell
npm run db:pg:migrate:test
npm run test:postgres
npm run test:e2e:postgres
```

The integration suite checks migrations, restricted-role privileges, transaction-local actor context, RLS cross-customer reads, and cross-customer writes. Playwright uses a separate PostgreSQL test database and records traces under the ignored `test-results/` directory. The workflow screenshot is [postgres-customer-questionnaire.png](./screenshots/postgres-customer-questionnaire.png).

The existing SQLite regression suite remains available with `npm test` and `npm run test:e2e`. Its Playwright server explicitly clears `DATABASE_URL` and uses a temporary SQLite database, even when the PostgreSQL `.env.local` file exists. The PostgreSQL Playwright configuration instead points the app at the isolated PostgreSQL test database.

Final local verification on this branch:

| Check | Result |
|---|---|
| PostgreSQL schema migrations (development and isolated test DB) | PASS; repeat run is idempotent |
| PostgreSQL integration/RLS tests | PASS — 2 tests |
| PostgreSQL browser workflow, customer isolation, process restart and fail-closed routes | PASS — 2 tests |
| Existing Node/SQLite tests | PASS — 4 tests |
| Existing SQLite Playwright regression suite | PASS — 2 tests |
| TypeScript (`npx tsc --noEmit`) | PASS |
| ESLint (`npm run lint`) | PASS |
| Production build (`npm run build`) | PASS |
| Dependency audit (`npm audit`) | PASS — 0 vulnerabilities |

## Security and release readiness

- **Local PostgreSQL:** running and health-checked; host port is loopback-only.
- **Application DB connection:** verified through actual application registration, verification, login, profile, filing, and questionnaire queries using the restricted app role.
- **RLS evidence:** customer-to-customer application reads and writes are denied; actor context is transaction-local to prevent pooled connection leakage.
- **Scope limits:** these tests are not an independent security/compliance review, and they do not certify unported API routes, staff authorization, MFA, recovery, production secret handling, backups, or operational resilience.
- **Production:** blocked. Production credentials, managed PostgreSQL, full migration/reconciliation, production-approved identity/email/MFA, private storage, backups, monitoring, and independent security/compliance review remain outstanding.
- **External integrations:** no paid services, hosted database, staging URL, public deployment, live email, payment processing, tax calculation, or IRS/state filing was used.
- **GitHub Actions:** the existing external Actions blocker remains documented in [phase-5-status.md](./phase-5-status.md); no additional Actions investigation was performed.
