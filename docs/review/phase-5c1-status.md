# Phase 5C.1 — Security and operational hardening

## Scope of this evidence

One developer machine and CI, synthetic data only. Every destination, including the "secondary" one, is on the same hardware. Nothing here shows production availability, off-site durability or an approved recovery objective. Production activation remains blocked.

This note replaces the "Limitations" about scheduling, key rotation, memory use and alerting in `phase-5c-status.md`.

## Old profile copies

Filings created before migration 0015 hold a copy of the whole profile in `applications.taxpayer_json`.

```bash
npm run legacy:data -- inventory [--backups <dir> --keyring <file>] [--plan <file>]
npm run legacy:data -- remove --plan <file> --approved-by <name> --confirm <phrase>
```

- The inventory is read-only and reports counts and field names, never values.
- A filing is kept if it is under legal hold, or is still active and its customer has not confirmed filing information.
- Removal needs the plan file, a named approver and the confirmation phrase. It refuses if the affected records changed after the plan was made.
- A database not named `protaxfiler_synthetic_*` or `protaxfiler_import_test_*` also needs `PROTAXFILER_ALLOW_LEGACY_REMOVAL=<database name>`.
- Removal runs in one transaction, compares every other table and column before and after, and audits the approver and counts.

Removal was exercised only on disposable synthetic databases. Nothing was removed from the development or test databases.

| Database (dry run, 27 December 2026) | Holding a copy | Eligible | Kept: not yet confirmed | Kept: legal hold |
|---|---|---|---|---|
| Development | 0 | 0 | 0 | 0 |
| Test (synthetic) | 383 | 60 | 323 | 0 |

Limits:

- Removal does not rewrite existing backups, and old row versions stay in PostgreSQL files until vacuumed.
- Backups made before this phase do not record how many copies they hold; restore one in isolation to count.
- The SQLite importer still carries `taxpayer_json` across, so a new import creates new copies.

## Step-up before revealing a field

An assigned preparer or reviewer enters a current authenticator code before a masked phone number or street address is shown.

- The grant lasts 5 minutes and belongs to one session.
- A code cannot be used twice. Five failures in 15 minutes block further attempts.
- The database function checks the grant together with the live session and assignment, so reassignment, suspension and session revocation apply at once.
- Administrators still cannot reveal. The runtime role gained no table access.
- The grant covers every filing assigned to that person for the 5 minutes.

Migration 0017 adds the grant, job, state and alert tables. It is additive.

## Backup keys

```bash
npm run backup -- keyring init   --keyring <file outside project and backups>
npm run backup -- keyring rotate --keyring <file>
npm run backup -- keyring list   --keyring <file>
npm run backup -- keyring revoke --keyring <file> --version <n>
```

Each backup records its key version. Retired keys still decrypt their backups; revoked keys do not. `list` prints no key material. Keep a copy of the keyring somewhere other than the backups: losing it makes them unreadable. No existing secret was rotated.

## Streaming backup and restore

Backups are written in a new format: each file has its own derived key and is encrypted and authenticated in 1 MiB chunks. Truncated, reordered, extended or corrupted files are refused. Backups in the earlier format can still be restored, but are read whole into memory.

| Data set | Backup | Verification | Restore | Peak memory of the Node process |
|---|---|---|---|---|
| 4 documents, 108 rows | 1.1 s | under 0.1 s | 2.0 s | 73 MiB |
| 110 documents (1.10 GB), 147 MB database dump, 10,016 rows | 28.8 s | 3.8 s | 41 s | 193 MiB |

The larger backup used 1.25 GB on disk. Restore reconciled 48 tables with 0 differences: 110 invoices, 330 ledger entries, outstanding balance 1,375,000 cents and referral credit 82,500 cents. Memory used by `pg_dump` and `pg_restore` inside the database container was not measured.

To repeat the larger run:

```bash
PROTAXFILER_RECOVERY_CUSTOMERS=55 PROTAXFILER_RECOVERY_DOCUMENT_BYTES=10000000 \
PROTAXFILER_RECOVERY_DATABASE_ROWS=8000 npm run test:recovery
```

## Scheduled backups

```bash
npm run backup:scheduler -- run     --config <file>     # keeps running
npm run backup:scheduler -- once    --config <file> [--force]
npm run backup:scheduler -- monitor --config <file>
npm run backup:scheduler -- status  --config <file>
```

Start from `infra/backup/schedule.example.json`. Its four-hour interval is a proposed test setting, **not an approved service level**.

- A database lock prevents two jobs running together. A job whose process died is marked abandoned.
- Each backup is verified before it counts as successful, then copied to the secondary destination and verified again.
- Failures are retried as configured. After downtime one catch-up backup runs.
- Administrators see history and overdue status at `/operations`.

The secondary destination is a local directory adapter. **It is not off-site storage.**

## Alerts

Alerts cover: failed or overdue backup, failed restore verification, database or storage unavailable, scanner unavailable or signatures outdated, document reconciliation failure and missing configuration. A repeat updates the open alert. Recovery closes it and notifies. History stays at `/operations`. Notifications are in-application only; no email is sent.

While the database is down nothing can be stored in it. The monitor keeps the alert in its state directory and records it when the database returns.

## Limitations

- Nothing installs the scheduler as an operating-system service. If it is not running, no backups run and no new alerts are raised; `/operations` warns when the monitor is stale.
- Failed attempts leave `*.partial` directories, and successful backups are never cleaned up. Disk use grows without limit.
- The secondary copy shares the machine, the keyring and the operator with the primary.
- No point-in-time recovery or immutable storage.

## Owner decisions

1. Approve removal of old profile copies, per database, and decide what happens to earlier backups.
2. Recovery point and time objectives, backup interval, real off-site destination and who holds each key.
3. Retention of backups and failed attempts, and whether any deletion is automated.
4. Who receives alerts and by what external channel.
5. Whether 5 minutes is the right step-up window.
6. Hosted infrastructure, monitoring and independent security, legal and privacy review.
