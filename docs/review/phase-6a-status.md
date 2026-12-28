# Phase 6A — Staging and deployment preparation

## Scope of this evidence

One developer machine and CI, synthetic data only. No account was created, nothing was purchased, no public address exists and no external email is sent. Passing here does not show production readiness; production stays blocked.

How to install and operate it: [staging guide](../staging/README.md), [runbooks](../staging/runbooks.md), [hosting options](../staging/providers.md).

## Earlier defects closed

This replaces the matching limitations in `phase-5c1-status.md`.

| Defect | Now |
|---|---|
| SQLite import created new whole-profile copies | Copies are left out. The report counts affected filings and field names, never values. Filings and history still import. |
| Nothing kept the scheduler running | A supervisor restarts it, and the worker, after a crash or a lost heartbeat. A separate monitor raises an alert when either stops. |
| Backup disk use had no limit | Configurable maximum size, free-space reserve and warning level. A backup that would cross a limit is refused. |
| No view of failed attempts and expired backups | `npm run cleanup:report` lists them. It has no code that deletes. |

## Also found and fixed

- With PostgreSQL in use, the sign-in page offered the demo accounts and a prefilled demo password. The accounts did not exist there, but the page should not have shown them.
- Building on a machine with no existing SQLite file could fail when several build workers created it at once. The staging image builds with an in-memory database.
- The command that requeues failed email used the restricted worker login and could not have worked.

## Email

Migration 0018 adds the outbox, attempt history, heartbeats and the staging-only data guard. It is additive, and both the outbox and the guard are off unless a deployment turns them on.

- A message is queued in the same transaction as the change that causes it.
- Messages carry a title and a link: no notice text, amounts, documents or identifiers.
- Verification, recovery and invitation links stay single-use, expire, and are erased from the queue once delivered.
- Failures are retried up to 8 times. History at `/operations` shows shortened addresses and no links.

## What the staging test does

`npm run test:staging` drives the browser against the container stack from empty volumes: two customers, staff, MFA, uploads, assignment, document request, preparation, review, invoices, referral credit, support and recovery. It then:

| Situation | Checked result |
|---|---|
| Whole stack stopped and started | Records, document checksums and a queued message survive; the message arrives once |
| Payment repeated | Recorded once |
| Mail service down | Message retried and delivered after return; alert raised and closed |
| Worker crashes after sending, before recording | Confirmed by Message-ID, not sent again |
| Worker hangs; scheduler killed | Restarted by the supervisor |
| Worker and scheduler stopped | Monitor raises alerts |
| Scanner down | Uploads refused; alert raised; recovers |
| Backup space too low | Backup refused; alert raised |
| Restore into a separate database and buckets | 0 differences |
| Logs, health response and client files | No generated secret found |

## Limitations

- Email delivery is at least once. Avoiding a duplicate after a crash relies on asking the capture service; a real provider needs an equivalent.
- The synthetic-data guard checks patterns. It cannot prove data is fictional.
- An alert about the database can be emailed only after the database returns.
- Document reconciliation is run by hand.
- Replacing a working database with a restored copy is manual and has not been rehearsed.
- Upgrades stop the application. Rollback to an older image has not been rehearsed.
- Staging uses HTTP on loopback. The HTTPS runbook has not been exercised.
- The second backup copy is on the same machine.

## Owner decisions

1. Hosting, database, storage and email providers, with budget and data location.
2. A staging domain, and who may reach it.
3. Sender address and email provider, before any external delivery is built.
4. Who holds the backup keyring, recovery key and storage encryption key.
5. Backup interval, retention, size limits and an off-site destination.
6. Who receives operational alerts outside the application.
7. Independent security, privacy and legal review before any real customer data.
