# Phase 5 status: pre-Phase 5A baseline evidence

> This records the initial Phase 5 assessment before PostgreSQL implementation. It is historical and superseded by [phase-5a-status.md](./phase-5a-status.md) for current branch state.

## Result: PARTIAL — Phase 5 acceptance gates not met

This is an evidence-based status update, not a claim that the application has been migrated. Existing local SQLite workflows remain intact. Production and hosted staging remain blocked; use synthetic data only.

## Database and storage evidence

- The application database entry point at `lib/db.ts` imports `better-sqlite3`, opens a local SQLite file and applies SQLite-specific migrations from `migrations/`.
- Application API routes, auth and server-rendered pages issue synchronous SQLite `prepare().get/all/run` queries and use the SQLite transaction API. There is no PostgreSQL runtime adapter or shared async repository layer.
- The repository has no PostgreSQL-compatible schema/migration runner, SQLite-to-PostgreSQL data migration utility, RLS policies, or PostgreSQL integration test.
- `lib/document-storage.ts` writes quarantined and approved document objects to local filesystem directories and reads them by path. There is no S3-compatible client, MinIO configuration, signed-URL flow, or storage/database reconciliation job.
- The app has no Compose configuration for a PostgreSQL-backed application or object-storage service. Environment configuration does not connect application queries to `DATABASE_URL` or object storage.
- Docker Desktop was available and started during assessment (Docker 29.7.2, Compose 5.4.0). The Docker host had no running PostgreSQL or object-storage service to which this app was connected; `psql` is not installed on the Windows host. The presence of a local PostgreSQL image does not establish application compatibility.
- No Phase 5 migration, data-count comparison, backup/restore, storage persistence, RLS, signed-URL expiry, or object-isolation verification was performed. Existing SQLite test data and unrelated containers were not changed or deleted.

Adding a Compose file or PostgreSQL tables without converting and exercising the synchronous application data path would not satisfy the runtime requirement and could falsely imply that customer workflows use PostgreSQL. No such disconnected substitute is presented as a completed migration.

## Current local verification

The following checks passed against the existing SQLite-based implementation:

| Check | Command | Result |
|---|---|---|
| Unit/schema/scanner/persistence | `npm test` | PASS — 4 tests |
| Playwright workflows | `npm run test:e2e` | PASS — 2 scenarios |
| ESLint | `npm run lint` | PASS |
| TypeScript | `npx tsc --noEmit` | PASS |
| Production build | `npm run build` | PASS |
| Dependency audit | `npm audit` | PASS — 0 vulnerabilities |

These results are not PostgreSQL, private object-storage, backup/restore, or production-security evidence. The browser suite uses its isolated SQLite database and local filesystem.

## GitHub Actions

Runs `51835579843`, `51838719903`, and `51838802352` are marked failed. The available Actions API reports zero jobs for all three, and log retrieval for the most recent run returns 404. The repository-controlled workflow file defines a `validate` job, but there is no job-level evidence to identify whether the runs failed before runner allocation, due to repository Actions policy, or for another platform reason.

Owner checks required:

1. In repository **Settings → Actions → General**, confirm Actions are enabled and the repository is permitted to run the workflow.
2. Confirm organization/enterprise Actions policy permits the selected `ubuntu-latest` runner and the workflow's referenced actions.
3. Inspect the affected run's UI and repository/organization billing and usage for a disabled Actions policy, runner-queue issue, payment/quota restriction, or organization policy denial. Save the first visible error or audit event; rerunning without that evidence is not useful.
4. Confirm the run corresponds to the current pushed commit and branch before interpreting its result.

The Copilot usage meter and GitHub Actions runner status are separate systems; a Copilot usage percentage is not evidence that a workflow job ran.

## Current local startup

For the current implementation, use synthetic data and run:

```powershell
npm ci
npm run dev
```

This starts the existing local SQLite/filesystem application. It does **not** start PostgreSQL, object storage, a malware-scanner service, a background worker, or a local email-capture service.

## Release decision and remaining blockers

- **PostgreSQL app runtime:** NOT VERIFIED; application remains SQLite-bound.
- **Private object storage:** NOT IMPLEMENTED; current documents use local filesystem storage.
- **Migration/data reconciliation:** NOT IMPLEMENTED or tested.
- **Backup/restore:** NOT PERFORMED for Phase 5.
- **Business workflows:** Existing local SQLite customer, staff, document, referral, CRM, support and notification tests pass; they have not been ported to PostgreSQL/object storage.
- **Hosted CI:** FAILED with no jobs/logs available; owner-level Actions diagnostics are required.
- **Staging/production:** NOT READY. No hosted environment or approved release is configured.

A safe implementation must convert the application's full query/transaction path and migrate the existing schema/data model before the application can run against PostgreSQL. The private object-storage adapter and tests must then be integrated into the actual document routes. Do not enable production workflows or claim staging readiness until those runtime and security tests, backups, and independent reviews pass.
