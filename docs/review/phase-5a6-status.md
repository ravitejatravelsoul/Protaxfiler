# Phase 5A.6 — PostgreSQL migration and database acceptance

## Result: PASS (local, synthetic data only)

A synthetic SQLite-mode dataset was transferred into an empty PostgreSQL database, reconciled, rolled back under a forced failure, retried, and used through the browser after account activation. Production activation remains blocked. No real customer data was used.

## Migration commands

```bash
npm run db:pg:up
npm run db:pg:migrate                      # schema 11
# The operator must be an active super-administrator in the target (see phase-5a3-status.md).
npm run db:import-sqlite -- --source <file.sqlite> --documents <private-documents dir> \
  --dataset <name> --operator <email> --synthetic --dry-run --report dry-run.json
npm run db:import-sqlite -- --source <file.sqlite> --documents <private-documents dir> \
  --dataset <name> --operator <email> --synthetic --report import.json
```

| Option | Meaning |
|---|---|
| `--synthetic` | Required. Every user and lead address must also end in `.test`, or the whole dataset is refused. |
| `--dry-run` | Does the full work, including scans and reconciliation, then rolls back. |
| `--accept-legacy-paid-status` | SQLite keeps no payment record. Without this, invoices marked paid are excluded. |
| `--test` | Targets the test database. |

The command connects with the local administrator credential and refuses non-local or production targets.

## How the transfer behaves

- The source is copied to a private snapshot and opened read-only. Its hash is checked before and after.
- Source schema versions 1–4 and an integrity check are required.
- New UUIDs are derived from dataset, table and legacy ID, so a rerun maps identically. The mapping is kept in `import_id_map`.
- One transaction, in foreign-key order, under an advisory lock. Any failure removes the files it wrote and records a `failed` batch.
- A completed dataset name or source file cannot be imported again. Accounts whose email already exists are excluded.
- Importing history creates no new notifications.

## Supported records

Customers and staff, profiles, household, tax applications and questionnaires, application events, quality-review decisions, preparation tasks, document requests, documents and versions, secure messages, notifications and preferences, leads, lead notes, appointments, support cases and replies, invoices and entries, referral campaigns, referrals, credit ledger, audit history.

## Excluded or changed

| Source data | Treatment |
|---|---|
| Sessions, password-reset and verification tokens, MFA secrets and recovery codes, rate limits, captured email | Never migrated. |
| Password hashes | Never migrated. Accounts must set a password from a recovery link and enrol MFA. |
| Staff accounts | Imported suspended until a super-administrator reactivates them. |
| Filings with status `Completed` | Excluded, with their dependents: no PostgreSQL workflow produces that status. |
| Customer review receipts | Not reconstructed. Only recorded reviewer decisions become review history. |
| Referral campaigns | Imported disabled. `application_completed` campaigns are history only and cannot be enabled. |
| A customer's referral ledger that cannot be explained | Not imported at all, with the source balance reported. |
| Appointments | 30-minute slot applied (the source has no duration). Overlaps excluded. |
| Support due date and rating, settings | No PostgreSQL field; reported. |

## Documents

Each file must exist, belong to the filing's customer and tax year, match its recorded size, SHA-256 and file type, and pass a new malware scan in quarantine. The source scan result is never carried forward. A detected threat excludes the file; an unavailable scanner stops the import. Version links are kept. Identical content in two records stays two records. Files are stored in the private PostgreSQL-mode directory and are served only through the authorized download route. A file left by a killed run is reused only if it is identical.

## Financial reconciliation

SQLite stores invoices in integer cents and referral amounts as decimal dollars. A dollar amount that is not a whole number of cents is refused, never rounded. After insert, each customer's invoice balance and each referral balance must equal the source-derived figure or the whole import rolls back.

| Synthetic result | Source cents | PostgreSQL cents |
|---|---|---|
| Invoice balance, customer with an open fee and a cancelled fee | 20000 | 20000 |
| Invoice balance, customer with a fee accepted as paid | 0 | 0 |
| Referral credit balance | 2500 | 2500 |

Adjustments, credit redemption, cancellation and reward reversal were then run against the imported records.

## Dry-run and reconciliation output

Reproduce with `node --env-file=.env.local tests/support/evidence.mjs`, which uses and drops its own database.

| Table | Source rows | Imported |
|---|---|---|
| users | 10 | 9 |
| profiles | 2 | 1 |
| applications / household | 4 / 1 | 3 / 1 |
| application_events | 5 | 4 |
| document_requests / documents | 2 / 10 | 2 / 5 |
| preparation_tasks | 1 | 1 |
| messages | 3 | 3 |
| notifications / preferences | 1 / 1 | 1 / 1 |
| leads | 3 | 3 (plus 1 note, 1 appointment) |
| support cases / replies | 1 / 2 | 1 / 2 |
| invoices | 5 | 3 (5 entries) |
| referral campaigns / referrals / ledger | 2 / 3 / 5 | 2 / 2 / 3 |
| audit_logs | 3 | 3 |

One quality-review decision is also derived from the reviewed prepared return.

Excluded records in that run:

```text
users:duplicate, profiles:duplicate     email already exists in PostgreSQL
applications:noah-2023                  unsupported status "Completed"
application_events:e5                   its application was not imported
documents:completed-year                its application was not imported
documents:missing                       stored file is missing
documents:tampered                      size does not match the record
documents:deleted                       deleted in the source
documents:wrong-owner                   owner is not the application's customer
appointments:clash                      overlaps another appointment
invoices:paid-without-date              marked paid without a payment date
invoices:cross-customer                 invoice and application belong to different customers
referrals:from-olive                    referrer's ledger cannot be reconciled
referral_ledger:credit-olive, olive-adjust   unexplained adjustment
settings:theme                          unrecognised setting
```

## Rollback and repeat evidence

| Step | Result |
|---|---|
| Dry run | Exit 0. Database still held only the operator account; no documents, invoices or ledger rows. |
| Forced failure on the credit ledger insert | Exit 1, `nothing was imported. forced import failure`. Counts unchanged. |
| Missing scanner | Import stopped. |
| Corrected retry | Exit 0, record counts and balances matched. |
| Second import of the same source | Exit 1, `this source file was already imported`. |
| Source database and files | Unchanged. |

## Imported account activation

1. A super-administrator reactivates imported staff on `/staff`.
2. The person requests a link on `/forgot-password` (held in the local email capture).
3. Setting a password marks the address verified and records `account.imported_identity_activated`.
4. First sign-in requires MFA enrollment before any data is reachable.

## Paging, filtering and sorting

Customers, staff, the application queue, report filings, leads, invoices, referrals (administrator and customer), credit ledger, support cases, notifications and audit history are paged on the server: 50 per page by default, 100 at most. Sort names come from a fixed list and the record ID breaks ties. Every query runs under the same authorization and row-level security as before. The invoice outstanding total covers every match, not only the page.

Verified with 520 bulk records: walking every page returned each record exactly once (526 customers, 64 staff, 523 applications, 523 leads, 523 invoices, 522 referrals, 521 support cases, 521 notifications, 520 filtered audit events), plus bounds, filtering, sorting and the Next control in the browser.

## Route and action parity

`tests/parity.test.mjs` fails if any SQLite action or read resource has no PostgreSQL handler, or a PostgreSQL module opens SQLite.

| Area | Actions (48 in total) | Read resources | PostgreSQL |
|---|---|---|---|
| Profile, filings | `profile.update`, `filing.create`, `filing.submit`, `filing.status`, `filing.assign`, `filing.customer-review`, `filing.request-correction`, `filing.reopen`, `questionnaire.save` | profile, filings, application, queue | Migrated |
| Documents, tasks | `document.upload` (via `/api/documents`), `document.review`, `document.request`, `document.request-cancel`, `task.create`, `task.update` | documents, tasks | Migrated |
| Messages, notifications | `message.create`, `message.read`, `notification.read`, `notification.read-all`, `notification.preferences` | messages, notifications | Migrated |
| Support | `support.create`, `support.update`, `support.reply` | support | Migrated |
| CRM | `lead.create`, `lead.update`, `lead.convert`, `appointment.schedule`, `appointment.cancel` | leads | Migrated |
| Referrals | `referral.campaign.create`, `referral.campaign.update`, `referral.update`, `referral.approve`, `referral.reverse` | referrals, referral-admin | Migrated |
| `referral.redeem` | | | Replaced by `invoice.redeem-credit`; returns 410 with that explanation. |
| Invoices | `invoice.create`, `invoice.adjust`, `invoice.payment`, `invoice.redeem-credit`, `invoice.cancel`, `payment.checkout` | invoices | Migrated. No payment provider is connected. |
| Staff, administration | `staff.invite`, `staff.update`, `staff.revoke-sessions`, `staff.reset-mfa` | staff, customers, reports, audit | Migrated. Email is captured locally only. |
| Content, customer MFA recovery | `content.save`, `content.settings`, `mfa-recovery.request`, `mfa-recovery.decide` | content, mfa-recovery | Recovery stays closed without an approved verification policy. |

No SQLite database file was created in PostgreSQL mode during the browser run.

## Final acceptance

| Check | Result |
|---|---|
| Fresh PostgreSQL migrations (0001–0011) | PASS |
| Upgrade from a populated schema 10 | PASS |
| Import and upgrade tests (`npm run test:import`) | 12 passed |
| PostgreSQL integration (`npm run test:postgres`) | 24 passed |
| PostgreSQL browser (`npm run test:e2e:postgres`) | 16 passed |
| Node tests (`npm test`) | 7 passed |
| SQLite browser (`npm run test:e2e`) | 2 passed |
| TypeScript, ESLint, build | PASS |
| `npm audit` | 0 vulnerabilities |

Local scans used Microsoft Defender. CI uses ClamAV.

## Hosted CI

[Run 51875475724](https://github.com/ravitejatravelsoul/Protaxfiler/actions/runs/51875475724) on `a48f97a` passed both jobs: `validate` (lint, Node tests, SQLite browser tests, build, audit) and `postgres` (migrations, integration, import and upgrade, and browser tests with ClamAV).

## Screenshots

[Imported documents](./screenshots/postgres-import-documents.png), [imported invoices](./screenshots/postgres-import-invoices.png), [reports after import](./screenshots/postgres-import-reports.png), [paging](./screenshots/postgres-import-pagination.png).

## Known limitations

- The import is a local, synthetic-data tool. Moving real data needs a separate approved procedure, identity verification and a delivery channel for activation links.
- Some per-person or summary lists remain capped without paging: invoices on a filing page or customer record (200), conversations and tasks (300), campaigns, recovery requests and report balances (100).
- SQLite mode keeps its earlier list limits.
- The profile edit form starts blank in both modes (saved values appear under saved records). Saving it replaces the optional fields with what is in the form.
- Paging is offset based.

## Remaining production blockers

An approved identity-verification policy, managed object storage and backups, operated malware scanning, approved email delivery, managed hosting and secrets, retention and deletion policy, independent security, privacy and legal review, a payment provider, and tax calculation, e-signature and IRS/state filing integrations.
