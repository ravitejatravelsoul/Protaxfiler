# Phase 5A.5 — PostgreSQL business modules

## Result: PASS (local, synthetic data only)

The business modules that existed in SQLite mode now run against PostgreSQL with no SQLite fallback, and both filing workflow gaps from Phase 5A.4 are closed. Production activation remains blocked. No email, SMS, payment or tax-authority integration is enabled.

## Modules

| Module | Pages | What it does |
|---|---|---|
| Filing corrections | `/workspace`, `/admin`, `/documents`, `/filing-review` | Staff cancel a document request with a reason. An administrator reopens an acknowledged return with a reason. |
| Notifications | `/notifications` | Stored notifications, read state, mark all as read, category preferences. Written in the same transaction as the event. |
| Support | `/help`, `/support`, `/support-queue` | Cases, assignment, priority, status, replies, internal notes, resolution and reopening. |
| CRM and contact forms | `/contact`, `/leads` | Inquiries, assignment, status, notes, scheduling, rescheduling, cancellation, linking to a registered customer. |
| Referrals | `/referrals`, `/referral-admin` | Codes and links, attribution at registration, campaigns, qualification, approval, credit ledger, reversal. |
| Invoices | `/billing`, `/payments` | Invoices, charges, discounts, adjustments, credit, manual test payments, cancellation. |
| Administration | `/customers`, `/staff`, `/reports`, `/audit` | Directories, filtered reports with drill-down, audit event metadata. |
| Content | `/content`, public pages | Services, FAQs and company settings, with draft and published states. |
| Customer MFA recovery | `/mfa-recovery` | Two-administrator recovery. Unavailable until the owner approves a verification policy. |

## Filing corrections

- Cancelling a request records who, when and why. The customer sees the cancelled request and its reason.
- Reopening moves `Customer Acknowledged Review` to `In Preparation`. Only an administrator can do it.
- Earlier return versions, approvals and customer receipts are not changed, and the customer can still download the versions they acknowledged.
- The corrected return needs a new preparation upload, independent review and customer receipt.
- Reopening does not amend a filed return. Nothing is filed by this application.

## Money and referrals

- Amounts are integer cents. Invoice and referral ledger entries are append-only.
- Each submission carries an idempotency key. Concurrent redemption of the same credit succeeds once.
- Cancelling an invoice reverses applied credit and recorded test payments.
- Self-referral (including `+` address aliases) and a second attribution for one account are refused.
- A referral qualifies on a milestone the campaign names: verified account, acknowledged return, or a fully paid test invoice. An administrator then approves it. No milestone claims a completed filing.
- Test payments, credit redemption and reward approval work only when local workflows are enabled. They are refused in production. No payment provider is connected.

## Customer MFA recovery: owner decision required

The application has no approved way to verify a customer's identity, so recovery is closed by default. Before it can be used, the business owner must decide:

1. Which identity-verification methods are acceptable.
2. What evidence is recorded, where it is kept and for how long.
3. Which people may request and which may approve.

The approved policy is then inserted into `identity_verification_policies` by a database administrator; the application cannot write that table. With a policy in place, an administrator records a request, a different super-administrator approves it, and approval removes the old authenticator and recovery codes, disables the password, revokes sessions and issues a single password-setup link (captured locally, not emailed). The customer must enrol MFA again before doing anything else. The tests used a policy labelled `TEST-ONLY` and retired it afterwards.

## Database

| Migration | Contents |
|---|---|
| `0007_notifications_and_filing_corrections.sql` | Notifications, preferences, request cancellation, return reopening. |
| `0008_support_crm_content.sql` | Support, leads, appointments (overlaps blocked by a constraint), content, public-form rate limits. |
| `0009_billing_and_referrals.sql` | Invoices, entries, campaigns, referrals, credit ledger. |
| `0010_audit_history_and_mfa_recovery.sql` | Audit history, notification statistics, MFA recovery. |

New tables use forced row-level security. Privileged and financial changes go through `SECURITY DEFINER` functions that re-check the actor. The trust boundary is unchanged from [Phase 5A.4](./phase-5a4-status.md): the application server and the runtime database credential are trusted.

## Public form protection

Hidden honeypot field, rejection of text that looks like a Social Security, employer or card number, and limits of 3 inquiries per hour per email, 10 per client and 120 overall. The client limit depends on the forwarding header of the hosting proxy and needs review with the chosen host.

## Verification

| Check | Result |
|---|---|
| Migrations 0001–0010 on an empty database, then both PostgreSQL suites there | PASS |
| Upgrade from schema 6 with existing rows (rows unchanged), and the local development database | PASS |
| PostgreSQL integration (`npm run test:postgres`) | 24 passed (8 new) |
| PostgreSQL Playwright (`npm run test:e2e:postgres`) | 9 passed (5 new) |
| Node tests (`npm test`) | 4 passed |
| SQLite Playwright (`npm run test:e2e`) | 2 passed |
| TypeScript, ESLint, production build | PASS |
| `npm audit` | 0 vulnerabilities |

39 passed, 0 failed, 0 skipped in the final runs.

Testing found and fixed two defects in this phase's own code: unassigned staff could update and reply to an unassigned support case, and the administrator invoice page failed because the runtime role could not read a column it sorted on.

The browser scenarios are in `tests/e2e/postgres-business.spec.ts`.

## Scanning evidence

| Evidence | What it shows |
|---|---|
| Microsoft Defender (real) | Accepted uploads in the browser tests were scanned by the local engine and reported clean. |
| ClamAV 1.5.5 in an isolated container (real) | A clean PDF passed and the EICAR test file was detected; the application's verdict functions classified both correctly. The signature database was more than 7 days old. |
| Missing or stand-in scanner (fixture) | Uploads fail closed. |

The full upload path through ClamAV was not run locally. The hosted CI jobs run the browser uploads through a ClamAV daemon.

## CI

Hosted on GitHub Actions, [run 51866268185](https://github.com/ravitejatravelsoul/Protaxfiler/actions/runs/51866268185) passed both jobs: `validate` (lint, 4 Node tests, 2 SQLite browser tests, build, audit) and `postgres` (24 integration and 9 browser tests with ClamAV).

No earlier run on this branch had started a job, because GitHub rejected the workflow file (`runner` context in job-level `env`). Once it ran, three problems were fixed: the `validate` job had no malware scanner, and two older browser tests depended on page timing.

## Screenshots

[Request cancelled](./screenshots/postgres-request-cancelled.png), [return reopened](./screenshots/postgres-return-reopened.png), [corrected return history](./screenshots/postgres-corrected-return-history.png), [referral campaigns](./screenshots/postgres-referral-admin.png), [referral ledger](./screenshots/postgres-referral-ledger.png), [administrator invoices](./screenshots/postgres-billing-admin.png), [customer invoices](./screenshots/postgres-customer-invoices.png), [lead history](./screenshots/postgres-crm-lead.png), [support, staff](./screenshots/postgres-support-staff.png), [support, customer](./screenshots/postgres-support-customer.png), [notifications](./screenshots/postgres-notifications.png), [reports](./screenshots/postgres-admin-reports.png), [audit log](./screenshots/postgres-audit-viewer.png), [customer directory](./screenshots/postgres-customer-directory.png), [content](./screenshots/postgres-content-admin.png), [MFA recovery unavailable](./screenshots/postgres-mfa-recovery-unavailable.png), [MFA recovery approved](./screenshots/postgres-mfa-recovery-approved.png).

## Limitations

The list caps, the missing data transfer and the replaced action below are addressed in [phase-5a6-status.md](./phase-5a6-status.md).

- Lists are capped (for example 200 invoices or leads, 500 audit events) and have no paging.
- Appointments are managed by staff; customers cannot book or change them.
- The SQLite customer action `referral.redeem` is replaced by `invoice.redeem-credit`.
- No SQLite-to-PostgreSQL data transfer exists.

## Outstanding blockers for production

The identity-verification policy above, managed object storage and backups, operated malware scanning, approved email delivery, managed hosting and secrets, retention and deletion policy, independent security, privacy and legal review, a payment provider, and tax calculation, e-signature and IRS/state filing integrations.
