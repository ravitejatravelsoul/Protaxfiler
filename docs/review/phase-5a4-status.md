# Phase 5A.4 — PostgreSQL tax preparation workflow

## Result: PASS (local, synthetic data only)

A customer, preparer, independent reviewer and administrator complete a tax-year application against PostgreSQL, with real files, local antivirus scanning and a restart at the end. Production activation remains blocked, and nothing is filed with any tax authority.

## Operational routes (PostgreSQL mode)

| Route | Behaviour |
|---|---|
| `POST /api/documents` | Customer supporting documents; assigned preparer's prepared return. PDF, JPEG, PNG up to 10 MB. Authorised, validated, quarantined, scanned, then recorded. |
| `GET /api/documents/[id]` | Authorised download or image preview with SHA-256 verification and an access audit event. Anything else returns `404`. |
| `GET /api/workflows?resource=documents` | Versions, document requests and return review history. |
| `GET /api/workflows?resource=messages\|tasks` | Application conversations with unread state; preparation tasks (staff only). |
| `GET /api/workflows?resource=queue\|application` | Assigned queue with unread counts; profile, questionnaire, history and permitted status changes. |
| `POST /api/workflows` | `filing.submit`, `filing.status`, `filing.customer-review`, `filing.request-correction`, `document.request`, `document.review`, `task.create`, `task.update`, `message.create`, `message.read`. |

Pages: `/dashboard`, `/documents`, `/questionnaire`, `/messages`, `/filing-review` (customer); `/workspace`, `/admin` and the other staff pages (assigned-application panel).

## Filing statuses

The existing status names are reused. "Under review" is `Submitted`, "additional information required" is `Awaiting Customer Documents`, "quality review" is `Ready for Quality Review` then `In Quality Review`, and "customer review" is `Ready for Customer Review`.

| From | To | Who |
|---|---|---|
| Draft | In Progress | Customer, by saving the questionnaire |
| In Progress, Awaiting Customer Documents | Submitted | Customer, once questionnaire and document requirements are met |
| Submitted | In Preparation | Preparer, administrator |
| In Preparation | Awaiting Customer Documents (reason) and back | Preparer, administrator |
| In Preparation | Ready for Quality Review | Assigned preparer only |
| Ready for Quality Review | In Quality Review | Assigned reviewer only |
| In Quality Review | Ready for Customer Review or Needs Preparation Changes | Reviewer's decision on the return |
| Ready for Customer Review | Customer Acknowledged Review or Needs Preparation Changes | Customer's response to that version |
| Needs Preparation Changes, Ready for Customer Review (reason) | In Preparation | Preparer, administrator |
| Submitted through Needs Preparation Changes | On Hold (reason), then back | Preparer, administrator |
| Any non-final status | Cancelled (reason) | Administrator |

- Submission needs a filing status, income sources, at least one supporting document, a W-2 for wage income, a 1099 for interest, dividend or retirement income, and an upload for every open request.
- Quality review needs an assigned reviewer, a new prepared return, no unreviewed customer documents, no open requests and no unfinished tasks.
- No path leads to `Completed` or to any filed or accepted state, because there is no verified external evidence to support one.

## Return versions and approval

- Each approval, rejection, correction request and receipt records the document id, version number and SHA-256.
- Uploading a new prepared return supersedes every earlier version and its approval.
- The customer can read a return only while it is approved and the filing is in customer review or acknowledged.
- The reviewer must be a different person who never uploaded a version of that return. Database constraints also block self-review and a preparer who is also the filing's reviewer.

## Database controls (`postgres/migrations/0006_tax_preparation_workflow.sql`)

- Six new tables with forced row-level security. The runtime role has read access only, and cannot read storage keys.
- All writes go through `SECURITY DEFINER` functions that lock the filing and re-check role, assignment and status.
- Reassignment removes the previous assignee's access immediately.

### Trust boundary

The application server and the runtime database credential are trusted. The database cannot see file bytes: it records the type, size, hash and scan engine the server reports, and it takes the actor identity from the server. Row-level security limits mistakes and narrow injection, not a compromised server.

## Files and consistency

- Files live under `~/.protaxfiler/private-documents-postgres/` (or `PROTAXFILER_DATA_DIR`), outside the project, separate from SQLite-mode files. There are no public URLs.
- A file is removed when its database record cannot be created. If the outcome of a commit is unknown, the file is kept.
- `node --env-file=.env.local scripts/reconcile-documents.mjs` lists unreferenced and missing files. It only deletes with `--delete`.

## Scanning: real results and fixtures

| Evidence | What it shows |
|---|---|
| Microsoft Defender (real) | Every accepted upload in the browser tests was scanned by the local engine and reported clean. |
| Missing scanner (fixture) | Upload returns `503`; nothing is stored or recorded. |
| Stand-in process exiting 1 (fixture) | Upload returns `422` as a detection; nothing is stored or recorded. |
| Verdict unit tests (fixture text) | Clean, infected and ambiguous output are told apart. |
| Integration tests | Insert records labelled `fixture`; no files or scanning involved. |

No real detection was exercised: no malware test file was written to this machine. ClamAV was not run locally. A defect was fixed on that path: the `--no-summary` argument hid the line required for a clean verdict, so every ClamAV upload would have been refused.

## Verification

| Check | Result |
|---|---|
| Migrations 0001–0006 on an empty database, then the integration suite there | PASS |
| Upgrade from schema 5 with existing rows, and the local development database | PASS |
| PostgreSQL integration (`npm run test:postgres`) | 15 passed (5 new) |
| PostgreSQL Playwright (`npm run test:e2e:postgres`) | 4 passed (1 new) |
| Node tests (`npm test`) | 4 passed |
| SQLite Playwright (`npm run test:e2e`) | 2 passed |
| TypeScript, ESLint, production build | PASS |
| `npm audit` | 0 vulnerabilities |

25 passed, 0 failed, 0 skipped in the final runs. Earlier runs failed on test defects that were fixed: ambiguous selectors, pages reloading across a test server restart, and a reused password-reset address hitting the rate limit.

The full workflow is `tests/e2e/postgres-workflow.spec.ts`.

CI: a `postgres` job with a database service and a ClamAV daemon was added to `.github/workflows/ci.yml`. It has not run successfully on GitHub, so it is not evidence yet.

## Screenshots

[Document vault](./screenshots/postgres-document-vault.png), [staff document review](./screenshots/postgres-staff-document-review.png), [preparation tasks](./screenshots/postgres-preparation-tasks.png), [reviewer correction](./screenshots/postgres-reviewer-correction.png), [secure messaging, customer](./screenshots/postgres-secure-messaging-customer.png), [secure messaging, staff](./screenshots/postgres-secure-messaging-staff.png), [customer return review](./screenshots/postgres-customer-return-review.png), [review receipt](./screenshots/postgres-customer-review-receipt.png).

The sample cards near the bottom of staff pages are existing placeholder content, not database records.

## Limitations

- A document request cannot be cancelled; it closes only when an uploaded document for it is approved.
- An acknowledged return cannot be reopened.
- Status changes send no notification; only messages have unread indicators.

## Not yet migrated

Notifications, support cases, leads and the public contact form, referrals, invoices and payments, reports, the audit viewer, content management, and SQLite-to-PostgreSQL data transfer. These fail with no SQLite fallback.

## Outstanding blockers for production

Managed object storage (Phase 5B) and backups, operated malware scanning, approved email delivery, managed hosting and secrets, retention and deletion policy, a successful hosted CI run, independent security, privacy and legal review, and tax calculation, e-signature and IRS/state filing integrations.
