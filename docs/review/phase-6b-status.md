# Phase 6B — Deployment rehearsal and release engineering

## Scope of this evidence

One developer machine and CI, synthetic data only. Nothing was provisioned, purchased or made public. No external notification is sent. Production gates are closed, and passing here does not show production readiness.

Procedures: [runbooks](../staging/runbooks.md). For whoever provisions hosting: [deployment checklist](../staging/managed-handoff.md) and [draft access policy](../staging/access-policy.md).

`npm run rehearsal:prepare && npm run test:rehearsal` repeats everything in the next three sections on installations of its own.

## Release and rollback

The previous release (8e21951, schema 18) was installed from its own files and used by two customers, a preparer, a reviewer and an administrator. It was then upgraded to this release (schema 19), rolled back, and upgraded again.

At each change, 21 tables, invoice balances, referral credit and stored authenticators were identical before and after. Every document matched its checksum through the application. A message queued under one release was delivered once by the other. Existing sessions stayed valid and new sign-ins with an authenticator worked.

**Found by the rehearsal:** the older release refuses to back up a schema it does not know. Rolling every service back would have stopped backups. The supported rollback returns only the application and worker, and keeps backups, monitoring and recovery on the newer release.

Migration 0019 is additive. For a migration that is not, the image cannot be rolled back; the supported procedure is the replacement below.

## Lost installation

A backup, and separately its keys, were taken out. The installation, its volumes and its secrets were destroyed. A replacement with new passwords, session secret, storage identities and storage key was restored from them, and the services were switched to it.

- Restore reconciled every table with 0 differences. The comparison with the state at backup time was also identical.
- Customers, staff and the administrator signed in with their existing passwords and authenticators and carried on working.
- An invoice written after the backup was absent, as expected.
- Sessions from before the loss were refused. No old email was sent again.
- The services cannot start before the restore, and the restore command refuses the replacement once it is live.
- The development database container was not touched.

In one run the replacement was healthy about a minute after the loss, with 6 small documents. That is not a recovery-time estimate.

## HTTPS and networks

- A local TLS edge with a test certificate. Plain HTTP redirects. TLS 1.1, unknown names and an untrusted authority are refused.
- The session cookie is `Secure`, `HttpOnly`, `SameSite=Strict` and limited to the one host.
- Forged forwarding headers change nothing: not links, not redirects, not the public-form limit.
- The application, worker, scheduler and monitor have no route to the internet. Only the edge and the mail-capture page are published, on loopback.

Closed in this phase:

| Gap | Now |
|---|---|
| Sign-in, sign-out and registration did not check the request's origin | They do |
| Origin checks compared the host and ignored the scheme | The whole address is compared when `APP_BASE_URL` is set |
| Storage's internal ports, which check no credentials, were reachable by every service | A gateway passes on the S3 port only |

## Operations

- Documents are compared with their records every hour. It only reports. An alert opens if a comparison fails or stops happening.
- The monitor watches the application, worker and scheduler. The scheduler watches the monitor.
- What a hosted environment needs for alerts during a database outage is in the [runbooks](../staging/runbooks.md#alerts-while-the-database-is-down). None of it is configured.

## The imported-staff test failure

Cause found and reproduced: it was the test, not the application. After requesting a recovery link, the test waited for any element with the `status` role. The Next.js development server shows its own "Compiling…" indicator with that role. When the route was compiled for the first time, the test read the mailbox before the request had been handled. It now waits for the confirmation message itself. Production builds have no such indicator.

## Limitations

- One machine, small data and one tester at a time. There was no load, and no failure in the middle of a migration.
- Upgrades and rollbacks stop the application.
- The hosted equivalents of the database, storage, certificate and access gate are untested. The code still accepts only local or named stack hosts.
- If the monitor and scheduler both stop, nothing inside the stack reports it.
- The two custodians of backup and keys were simulated by two files.
- A newly installed scanner reports old signatures until it has updated.
- Off-site backup storage and external email are not built.

## Owner decisions

Listed in the [deployment checklist](../staging/managed-handoff.md): provider, region and budget; the access policy and first list of people; holders of each key; off-site backup destination, interval and retention; email provider and how ambiguous sends are settled; who is on call and through which outside channel; and independent security, privacy and legal review before any real data.
