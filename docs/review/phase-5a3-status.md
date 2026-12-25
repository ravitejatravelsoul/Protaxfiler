# Phase 5A.3 — PostgreSQL staff authentication and access management

## Result: PASS (local, synthetic data only)

> The "Not yet migrated" list below is superseded in part by [Phase 5A.4](./phase-5a4-status.md).

Staff sign-in works in PostgreSQL mode with mandatory authenticator MFA. Production activation remains blocked.

## Working PostgreSQL identity routes

| Route | Behaviour |
|---|---|
| `POST/DELETE /api/auth` | All five roles. Staff without MFA receive a 15-minute setup-only session that reaches no protected data. Logout revokes the session. |
| `GET/POST /api/security` | Enrollment, confirmation, recovery-code regeneration, customer-only disable. |
| `POST /api/password-reset` | Request and completion. 20-minute single-use link, three requests per address per hour, identical response for unknown addresses. |
| `POST /api/staff-invitation` | Invitation acceptance (24-hour single-use link), followed by mandatory enrollment. |
| `GET /api/workflows?resource=queue\|application\|customers\|staff` | Role- and assignment-scoped reads. |
| `POST /api/workflows` | `filing.assign`, `staff.invite`, `staff.update`, `staff.revoke-sessions`, `staff.reset-mfa`. |

New pages: `/mfa-setup` and `/accept-invitation`.

## Local setup

```powershell
npm run db:pg:migrate
npm run db:pg:provision-staff -- --email super@example.protaxfiler.test --role super_administrator
npm run dev
```

The provisioning command runs only against a loopback database with `ENABLE_LOCAL_WORKFLOWS=true`, accepts only `.test` addresses, and prints a random password once. MFA is never pre-provisioned: sign in at `/login` and enroll. Nothing seeds production accounts.

No email is sent. Read captured invitation and recovery links with:

```powershell
npm run dev:mail -- --email person@example.protaxfiler.test
```

Unlike SQLite mode, the PostgreSQL recovery request never returns the link in its response.

### Account recovery

- Lost authenticator, codes available: sign in with a recovery code, then regenerate codes at `/mfa-setup`.
- Lost both (staff): an administrator uses **Reset MFA** on `/staff`. The old password is destroyed, sessions are revoked, and a new-password link goes to the captured mail; enrollment follows. Only super-administrators can reset administrators.
- Sole super-administrator locked out: `npm run db:pg:provision-staff -- --email <address> --reset-mfa`.
- A customer who loses both has no self-service or administrator MFA reset yet.

## Database controls (`postgres/migrations/0005_postgres_identity.sql`)

- New identity tables are RLS-forced with no runtime grant; access is only through `SECURITY DEFINER` functions with a fixed `search_path` and no `PUBLIC` execute.
- The runtime role can no longer insert sessions directly.
- TOTP time steps and recovery codes are consumed atomically with session creation, so they cannot be replayed.
- `app_actor_role()` returns `none` for suspended accounts, missing actors and unenrolled staff, so role checks fail closed.
- Assignment columns grant read access only while the account holds the matching role. A role change clears that account's assignments.
- Administrators manage preparers and reviewers only. Nobody can change their own access, and access changes are serialised so super-administrators cannot remove each other concurrently.
- Security events are written to `audit_logs`.

### Trust boundary

The database trusts the application server for the actor identity and for verifying the password and the TOTP code itself. Anyone holding the runtime database credential or controlling the server can bypass those checks. Anyone who knows the password of a staff account that has not yet enrolled can enroll their own authenticator, so enroll provisioned accounts immediately.

## Verification

| Check | Result |
|---|---|
| Migrations 0001–0005 applied to an empty database | PASS |
| PostgreSQL integration tests, restricted role (`npm run test:postgres`) | 10 passed |
| PostgreSQL Playwright (`npm run test:e2e:postgres`) | 3 passed |
| Node tests (`npm test`) | 4 passed |
| SQLite Playwright (`npm run test:e2e`) | 2 passed |
| TypeScript, ESLint, production build | PASS |
| `npm audit` | 0 vulnerabilities |

19 passed, 0 failed, 0 skipped. CI does not run the PostgreSQL suites.

The staff browser test uses two customers, two preparers, one reviewer, one administrator and one super-administrator.

Screenshots: [MFA enrollment](./screenshots/postgres-mfa-enrollment.png), [MFA challenge](./screenshots/postgres-mfa-challenge.png), [administrator assignment](./screenshots/postgres-administrator-assignment.png), [preparer](./screenshots/postgres-preparer-application.png), [reviewer](./screenshots/postgres-reviewer-application.png), [super-administrator staff directory](./screenshots/postgres-super-administrator-staff.png).

## Not yet migrated

Documents, filing submission and status changes, customer return review, preparation tasks, messaging, notifications, support, leads, referrals, invoices, reports, the audit viewer, and SQLite-to-PostgreSQL data transfer. These return `501` with no SQLite fallback. Because submission and status changes are not ported, filings stay in Draft or In Progress.
