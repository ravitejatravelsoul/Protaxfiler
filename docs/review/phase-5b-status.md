# Phase 5B — Private object storage and document infrastructure

## Scope of this evidence

Local machine and CI only, synthetic data only. Object storage here is a self-run SeaweedFS container. It shows that the application works against a private S3-compatible service; it does not provide managed-service durability, backups, availability or compliance. Production activation remains blocked.

## Startup commands

```bash
npm run db:pg:up && npm run db:pg:migrate && npm run db:pg:migrate:test   # schema 12
npm run storage:configure     # random credentials: infra/storage/s3.json, infra/storage/.env, .env.local
npm run storage:up            # SeaweedFS 127.0.0.1:54390, ClamAV 127.0.0.1:54391
npm run storage:init          # four private buckets; safe to repeat
# to run the application on object storage, add to .env.local:
#   DOCUMENT_STORAGE=s3
#   PROTAXFILER_CLAMD_ADDRESS=127.0.0.1:54391
npm run dev
npm run storage:down          # stops the services; the data volume is kept
```

Keep `infra/storage/.env`. It holds the server-side encryption key, and stored objects cannot be read without it. None of the generated files is committed.

## Environment configuration

| Setting | Meaning |
|---|---|
| `DOCUMENT_STORAGE` | `filesystem` (default) or `s3`. `s3` requires `DATABASE_URL`. |
| `S3_ENDPOINT`, `S3_REGION` | Service address. Plain HTTP is accepted only for loopback. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Application identity. |
| `S3_QUARANTINE_BUCKET`, `S3_DOCUMENT_BUCKET` | Must differ. |
| `S3_SERVER_SIDE_ENCRYPTION` | `AES256` or `aws:kms`; `none` only on loopback. |
| `S3_ADMIN_*` | Used by `storage:init` and test inspection only, never by the application. |
| `S3_TEST_*` | Separate identity and buckets for automated tests. |
| `PROTAXFILER_CLAMD_ADDRESS` | ClamAV daemon. Takes precedence over `PROTAXFILER_CLAMSCAN_PATH`. |

The application validates this at startup (`instrumentation.ts`). `/api/health` reports the storage kind and availability; `/api/health?readiness=1` returns 503 when storage is unreachable and in every production build.

## Architecture and trust boundaries

```text
browser ── session, per-request authorization ──> application ── application identity ──> quarantine / documents buckets
                                                      │
                                                      ├── ClamAV daemon (scans the bytes read back from quarantine)
                                                      └── PostgreSQL (ownership, tax year, version, SHA-256, backend)
```

Upload: authenticate and authorize, check type, content and size, write to quarantine, read back and compare SHA-256, scan, copy to approved storage, verify, delete the quarantine object, then register the document in PostgreSQL. Only an explicit clean verdict promotes a file. An infected, ambiguous, timed-out or unavailable scan stores nothing.

Download: the application rechecks permission on every request, reads the object, compares size and SHA-256 with the database record and streams it. **No signed or public URLs are issued**, so reassignment and withdrawal of access apply to the next request and there is no URL expiry to test.

Object-storage mode never falls back to local files. A document records which backend holds it; if that differs from the configured one the download is refused.

Trusted: the application server, its database credential and its storage credential. Anyone holding the storage credential can read every object in its two buckets. The storage service ports are published on loopback only, but other containers on the same Docker network could reach the service and are inside the boundary.

## Storage service and access restrictions

SeaweedFS `4.59` is used because MinIO images could not be pulled (Docker Hub denied the request and quay.io required authentication).

Verified against the running service (`npm run test:storage`):

| Attempt | Result |
|---|---|
| Anonymous read, list or delete | 403 |
| A second service identity reading, listing, writing or deleting in these buckets | 403 |
| Application identity creating or deleting a bucket, or setting a bucket policy | 403 |
| Wrong secret | 403 |
| Overwriting an existing object with different content | Refused |
| Searching the service's volume files for an object's plaintext | Not found (encrypted at rest) |

Known limit: the application identity can list bucket **names**. It cannot read or list objects in buckets it was not granted.

One bucket pair serves one database. Each object carries its database's installation ID, and reconciliation never removes objects belonging to another.

## Scanner results

**Real antivirus evidence** — ClamAV 1.5.5 daemon, signatures 28221 built 24 December 2026:

| Input | Verdict |
|---|---|
| Synthetic clean PDF, PNG, JPEG | Clean, promoted |
| EICAR test string | Detected, nothing stored |
| EICAR inside a PDF stream, plain and compressed | Detected, nothing stored |
| The same PDF uploaded through the application | HTTP 422, no object in either bucket, `document.upload_rejected_infected` audited |

**Simulated verdicts** — stand-ins that test failure handling, not detection: ambiguous daemon reply, size-limit error reply, no reply before the timeout, unreachable daemon, missing scanner executable (503) and a fake "virus found" exit code (422). All stored nothing.

The EICAR string is assembled at run time and exists in no source file.

## Database and storage consistency

| Failure | Behaviour |
|---|---|
| Storage write fails | No record. |
| Database insert fails after the upload | A definite rollback removes the object. |
| Commit outcome unknown (lost connection, shutdown) | The object is kept and reconciliation reports it. Tested by ending the application's database session during the insert. |
| Duplicate or concurrent replacement | One succeeds, the other gets 409 and leaves no object. |
| Object missing or modified | Download refused with 409; reconciliation lists it. |
| Process interrupted | Leaves at most an unreferenced quarantine or approved object. |

```bash
npm run db:reconcile-documents                  # dry run: report only
npm run db:reconcile-documents -- --delete      # removes unreferenced objects older than 15 minutes
```

Audit events record uploads, scan rejections, previews, downloads, integrity failures, transfers and reconciliation removals.

## Moving existing local documents

```bash
npm run db:transfer-documents -- --dry-run --report dry-run.json
npm run db:transfer-documents -- --report transfer.json     # needs DOCUMENT_STORAGE=s3
```

Synthetic (`.test`) records only. Each source file is checked against its recorded owner, tax year, size and SHA-256, scanned again, uploaded and verified before the record is switched. Source files are never changed. Versions and IDs stay the same.

Test results with five imported documents:

| Step | Result |
|---|---|
| Dry run | 5 verified, nothing written |
| Scanner unreachable | 5 refused, no record switched |
| Forced database update failure | Stopped, no record switched |
| One damaged source file | 4 transferred, 1 refused; rows otherwise identical |
| Rerun | 1 transferred, 4 already done; third run changed nothing |
| Source files | Unchanged |

The PostgreSQL browser test transfers imported documents, moves the source files away, then downloads them through the application.

`npm run db:import-sqlite` writes to whichever storage is configured; a failed import removes the objects it created.

## Profile data-loss defect

The edit form started blank and saving replaced optional fields with blanks. The form now loads the stored values, sends only changed fields, and stays disabled until loaded so a late response cannot overwrite typing. The server merges: an absent field is kept, an empty string removes an optional field, required fields cannot be removed.

Regression coverage: `tests/profile.test.mjs` (merge rules), `tests/e2e/profile.spec.ts` (SQLite, new customer), and the PostgreSQL browser tests for a newly registered and an imported customer.

Fields already blanked by the earlier behaviour are not restored by this change.

## Verification results

Local run after the final code change:

| Check | Result |
|---|---|
| Fresh migrations 0001–0012 and upgrade from a populated schema 10 | PASS |
| Object storage, scanner, transfer, reconciliation (`npm run test:storage`) | 21 passed |
| Import and upgrade (`npm run test:import`) | 12 passed |
| PostgreSQL integration (`npm run test:postgres`) | 24 passed |
| PostgreSQL browser on object storage (`npm run test:e2e:postgres`) | 16 passed |
| Node tests (`npm test`) | 11 passed |
| SQLite browser (`npm run test:e2e`) | 3 passed |
| TypeScript, ESLint, production build | PASS |
| `npm audit` | 0 vulnerabilities |

The first SQLite browser run had one failure: the test data directory was named by process ID, Windows reused an ID, and a database left by an earlier run held the test's account. The directory name is now unique per run.

The PostgreSQL browser workflow covers upload, preview, download, submission, replacement, preparation, independent review, customer acknowledgement, reopening and correction, outage, and persistence across application and storage-service restarts, and inspects the storage service directly.

[Hosted run 51904653912](https://github.com/ravitejatravelsoul/Protaxfiler/actions/runs/51904653912) on `c2bc7b6` passed both jobs with the same counts, using ClamAV 1.5.5 with signatures 28221. Runs for later commits are listed in GitHub Actions.

## Screenshots

[Corrected return after reopening, served from object storage](./screenshots/postgres-object-corrected-return.png).

## Remaining production blockers

- Approved managed object storage with its own key management, backups, versioning, lifecycle and access logging. Object operations are audited by the application only; no storage-service access log was configured or reviewed.
- Operated malware scanning with monitored signature updates.
- An approved identity-verification policy, approved email delivery, managed hosting and secrets.
- Retention and deletion policy.
- Independent security, privacy and legal review.
- A payment provider, tax calculation, e-signature and IRS/state filing integrations.

The readiness check reports `managedStorageApproval: false` and stays not-ready in production.
