# Phase 5C — Filing information, field protection, recovery and operations

## Scope of this evidence

One developer machine and CI, synthetic data only. Restores go to a separate database and separate buckets **on the same local servers**, not to separate hardware. Nothing here shows managed-service durability, and production activation remains blocked.

## Tax-year filing information

Before this phase, creating a filing copied the customer's whole profile into `applications.taxpayer_json`, and assigned staff received that copy in full. Earlier notes stated that staff could not see profile details; that was wrong.

- Migration 0015 stops the copy and removes the runtime role's right to read the column.
- The customer checks and confirms nine approved fields for each filing. Staff see nothing until then.
- Each confirmation is an append-only revision. Changing the profile alters no filing.
- Existing filings are not backfilled. Their customers are asked to confirm.
- A filing cannot be submitted, or sent to quality review, without a confirmed revision.
- A change during review needs a reason, rejects the prepared return and sets **Needs Preparation Changes**. Closed and on-hold filings are locked.

| Who | Sees | May reveal phone or street address |
|---|---|---|
| The customer | Their own confirmed values | Not applicable |
| Assigned preparer or reviewer | Masked phone and address, other approved fields | Yes, one field per request |
| Administrator | The same masked view | No |
| Anyone else | Nothing | No |

Every request proves a live session inside the database function, so reassignment, suspension and session revocation apply to the next request.

## Sensitive values

- Masking is applied on the server, including questionnaire answers, household details and filing event details sent to staff.
- A reveal is a `POST` with the field name in the body, refused from another origin, limited to 30 per 10 minutes, and audited with the field name and revision only.
- Password hashes, MFA secrets, recovery codes and reset tokens are not readable by filing staff.

Limits: free text is redacted by pattern only, and uploaded document contents are not redacted. Name, email, city, state and postal code are visible to assigned staff. A reveal does not ask for a second authentication step. SQLite demo mode still copies the profile and only masks the response.

## Backup and restore

Set `PROTAXFILER_PG_CONTAINER` if PostgreSQL does not run in `postgres-postgres-1`. Keys must be outside the project and outside the backup directory.

```bash
npm run storage:configure     # adds the restore-only identity
docker restart protaxfiler-object-storage   # needed once if storage was already running
npm run storage:init          # creates the two restore buckets

npm run backup -- keys --out <dir outside project>/backup.key
npm run backup -- keys --out <another dir>/recovery.key
npm run backup -- key-bundle --out <file> --recovery-key-file <recovery.key>
npm run backup -- create --out <backup dir> --key-file <backup.key>
npm run backup -- verify --backup <backup dir>/<backup id> --key-file <backup.key>
npm run restore -- --backup <backup dir>/<backup id> --key-file <backup.key> \
  --key-bundle <file> --recovery-key-file <recovery.key> --data-dir <new directory> \
  --record-database protaxfiler
npm run db:reconcile-documents
npm run test:recovery         # empties the restore buckets
```

A backup holds a `pg_dump` taken from one exported snapshot, the documents named in that snapshot, and an encrypted manifest with migration checksums, per-document checksums and per-table counts and digests. Files are AES-256-GCM with their names authenticated. The key bundle holds the MFA key and the storage encryption key, under a second key.

A restore authenticates the whole backup first, accepts only a database named `protaxfiler_restore*` and the restore buckets, compares every table digest and financial total, gives the copy a new storage identity, revokes all sessions and removes reset, verification and captured-email tokens. A failure removes what it created.

### Exercised results (`tests/recovery.integration.mjs`, 11 tests)

| Case | Result |
|---|---|
| Source object missing | Backup fails and stays `*.partial` |
| Modified, missing, swapped, truncated or added file | Verification and restore refuse |
| Wrong backup key, wrong recovery key, bundle for another installation | Restore refuses |
| Changed migration checksum, newer PostgreSQL | Restore refuses |
| Working database or working bucket as target | Restore refuses |
| Non-empty target | Refused without `--reset-target`; a directory not made by a restore is never removed |
| Restored application | Customers and MFA staff sign in; downloads match their checksums |
| Money and history | Invoice balances, referral credit and filing revisions match exactly |

### Measured durations

| Data set | Backup | Verification | Restore |
|---|---|---|---|
| 4 documents, 107 rows | 1.1 s | under 0.1 s | 1.8 s |
| 200 documents of 512 KiB, 3,635 rows | 4.2 s | 0.4 s | 8.4 s |

These are command durations on one machine. They exclude noticing a failure, fetching keys, provisioning servers and checking the result.

### Proposed recovery objectives (owner approval required)

- **Recovery point:** 24 hours, with one verified backup a day. Anything tighter needs continuous PostgreSQL archiving, which is not built.
- **Recovery time:** 4 hours for an operator to decide, fetch keys, restore and check.

### Limitations

- No scheduling, off-site copy, immutable storage, point-in-time recovery or key rotation.
- The whole backup is held in memory, so it suits small installations only.
- Unscanned uploads in quarantine are not backed up.
- Database roles are not in the dump; `protaxfiler_app` must exist on the target server.
- A backup from an earlier schema restores at that schema; run the migrations afterwards.
- A lost key makes its backup unreadable.

## Operational health

`/api/health?readiness=1` reports database, migrations, document storage, malware scanner, signature age (`PROTAXFILER_SIGNATURE_MAX_AGE_HOURS`, default 72), a backup verified in the last day and the last document reconciliation. It always reports `productionReady: false`. Administrators see the same states at `/operations`, with no addresses, credentials or customer data. Reconciliation passes only when every record was read and matched.

Outages were exercised by routing the application through forwarders that the test takes down, leaving the shared services running:

| Outage | Behaviour | After recovery |
|---|---|---|
| Scanner | Upload refused, nothing recorded, readiness 503 | Normal |
| Object storage | Download and upload refused, readiness 503 | Normal |
| PostgreSQL | Health 503, workflow API 503 | Normal, without a restart |

Nothing sends an alert; someone has to look.

## Retention (dry run only)

```bash
node --env-file=.env.local scripts/legal-hold.mjs place --customer <email> [--filing <id>] --reason <text>
node --env-file=.env.local scripts/retention-report.mjs --policy infra/retention/policy.example.json \
  --backups <backup dir> --key-file <backup.key> --report <file>
```

The report lists closed filings and documents past the configured periods and backups past theirs, excluding active cases and anything under legal hold. It runs in a read-only transaction and no deletion code exists. The periods in the example file are placeholders, not approved values.

## Owner decisions outstanding

1. Retention periods, who may place legal holds, and whether deletion is ever automated.
2. Recovery point and time objectives, backup destination, and who keeps each key.
3. Whether to erase the profile copies already held in `applications.taxpayer_json` (and in earlier backups).
4. Whether the approved field list is right, and whether administrators should ever reveal values.
5. Whether a reveal should require a fresh MFA code.
6. Hosted infrastructure, monitoring and alerting, and independent security, legal and privacy review.
