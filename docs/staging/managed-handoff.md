# Managed staging: deployment checklist

For whoever provisions the first hosted staging environment. Nothing here has been provisioned, no vendor is chosen and no price is assumed. "Tested" means tested in containers on one machine with synthetic data.

For the OCI ARM64 staging proposal, the exact profile, commands, configuration names and cost assumptions are in the [low-cost cloud handoff](low-cost-cloud-handoff.md). This checklist remains the provider-neutral managed-service handoff.

## 1. Approvals before anything is created

- [ ] Owner approves provider, region, budget ceiling and who pays.
- [ ] Owner approves the [access policy](access-policy.md) and the first list of people.
- [ ] Owner names the holders of each key in section 5.
- [ ] Synthetic data only is confirmed in writing. Real customer data stays prohibited.

## 2. Containers

One image, `infra/staging/Dockerfile`, runs every Protaxfiler process. Build it once, record its digest, and deploy by digest.

| Process | Instances | Always on | Needs a disk | Health |
|---|---|---|---|---|
| Application | 1 (more is untested) | Yes | Small working directory | Authenticated `GET /api/health/external` |
| Worker | 1 | Yes | No | Heartbeat file |
| Scheduler | exactly 1 | Yes | Backups, state, keyring (read) | Heartbeat file |
| Monitor | 1 | Yes | State; must see the backup disk to measure it | Heartbeat file |
| Setup (`init`) | One run per release, before the others | No | Keyring on first run | Exit code 0 |
| ClamAV | 1 | Yes | Signatures | `clamdcheck.sh` |

- [ ] The platform runs long-lived processes that receive no web traffic.
- [ ] Setup finishes before the other processes start, and a failed setup stops the release.
- [ ] One process per container, with a stop signal and at least 10 seconds to finish.
- [ ] Secrets are injected at run time, separately for each process, as in the [secrets table](README.md#required-secrets).
- [ ] Only the TLS edge is public. The others follow the network table in the [guide](README.md#network-boundaries).

Managed database and backup-storage endpoints are enabled only with explicit host and TLS configuration. Document-storage and capture-service boundaries remain separate. Do not add external endpoints to `PROTAXFILER_STACK_HOSTS`; that list is only for the isolated local stack.

## 3. PostgreSQL

- [ ] Version 17. The dump and restore tools must be the same major version or newer.
- [ ] Forced row-level security, `SECURITY DEFINER` functions, advisory locks and `FOR UPDATE SKIP LOCKED`. No extensions are needed.
- [ ] Provision separate migration, application, worker, operations and backup logins. The migration login owns the schema and applies migrations; it is not used by a running service.
- [ ] Set `PROTAXFILER_DATABASE_MODE=managed`, `PROTAXFILER_DATABASE_HOSTS` to exact database hostnames, and `DATABASE_MIGRATION_ROLE`, `DATABASE_APP_ROLE`, `DATABASE_WORKER_ROLE`, `DATABASE_OPERATIONS_ROLE` and `DATABASE_BACKUP_ROLE` to the provisioned role names.
- [ ] Supply separate `DATABASE_MIGRATION_URL`, `DATABASE_URL`, `WORKER_DATABASE_URL`, `DATABASE_OPERATIONS_URL` and `DATABASE_BACKUP_URL`. Each URL's login must match its configured role. Keep each URL only in the secret environment that needs it.
- [ ] Set `sslmode=verify-full` on every connection URL and mount the provider CA certificate; set `PGSSLROOTCERT` to its file path. The application verifies the CA and hostname. Do not use `sslmode=require`, disabled verification or `rejectUnauthorized=false`.
- [ ] Application, worker, operations and backup roles must be `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`. The backup role receives SELECT grants and explicit RLS read policies, never `BYPASSRLS` or `pg_read_all_data`. Operations receives only operational-table policies and a count-only email metric function. The migration login is a schema owner and has no `BYPASSRLS` requirement.
- [ ] Migrations bind function ownership and role grants to the configured names. The migration owner has a dedicated RLS policy for security-definer functions and bootstrap operations; its credential is never given to a running service.
- [ ] A direct or session-mode connection. Transaction-mode pooling is untested; the scheduler holds an advisory lock for a whole backup.
- [ ] Connections: up to 10 for each application instance, plus about 5 for the other processes.
- [ ] Provider backups and point-in-time recovery are in addition to application backups, not instead of them.
- [ ] For a restore rehearsal, provision a separate empty database named `protaxfiler_restore...`, separate restore document buckets, and a recovery-only migration URL to that database. The restore tool refuses a populated target and does not create or drop managed databases.

## 4. Document storage

- [ ] S3-compatible API with path-style addressing, or test virtual-host addressing first.
- [ ] Separate buckets for quarantine and documents. Two more for restore tests.
- [ ] All public access blocked. No bucket policy grants anonymous access; setup refuses to continue if it finds one.
- [ ] Encryption at rest on every object. Choose provider-managed or customer-managed keys.
- [ ] Versioning and retention set by the owner. Versioning keeps deleted files, so it affects privacy requests.

| Identity | Quarantine and documents | Restore buckets |
|---|---|---|
| Application | Read, write, delete, list | None |
| Backup (scheduler, monitor) | Read, list | None |
| Restore (operator only) | None | Read, write, delete, list |
| Setup | Create and inspect buckets only | Create and inspect buckets only |

## 5. Backups and keys

- [ ] A private S3-compatible destination in another account and region. Configure `secondaryS3` in the scheduler file and set `BACKUP_S3_ENDPOINT` (HTTPS only), `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, and optionally `BACKUP_S3_CA_FILE`, `BACKUP_S3_RETRIES` and `BACKUP_S3_RETRY_DELAY_MS` for a private CA. Set `BACKUP_S3_BUCKET` and `BACKUP_S3_PREFIX` for operator restores.
- [ ] Use an identity separate from document-storage credentials, scoped to the backup prefix only. Block public access and deny public reads. The application, worker and restore-document identity receive no remote-backup credentials.
- [ ] Uploads contain the AES-256-GCM encrypted backup artifacts, use verified HTTPS, are read back and SHA-256 checked, and publish a completion marker only after verification. Incomplete object sets are cleared and retried. Configure provider-side retention and cross-account deletion protection.
- [ ] Local tests against the isolated object-store container verify protocol behavior and checksums only. They do **not** establish TLS provider behavior, account/region separation, deletion protection or off-site durability.
- [ ] Interval, retention, size limit and free-space reserve approved. Current values are test settings.
- [ ] A restore rehearsed in the hosted environment before anyone relies on it.

| Key | Without it | Holder |
|---|---|---|
| Backup keyring | No backup can be read | |
| Recovery key and sealed key bundle | Staff and customers cannot use their authenticators after a restore | |
| `MFA_ENCRYPTION_KEY` | The same, in the running system | |
| Storage encryption key, if customer-managed | Stored documents cannot be read | |
| `SESSION_SECRET` | Can be replaced; everyone signs in again | |

Backups and keys need different custodians. Two people should be able to reach each key.

## 6. Email provider

External delivery remains disabled until the owner approves a provider, sender and staging recipient list. The existing worker supports Resend only in explicitly approved staging; capture remains the default and production delivery remains blocked.

- [ ] Owner approves Resend (or leaves external delivery disabled), the sender address and data-processing terms.
- [ ] SPF, DKIM and DMARC are set for the sending domain. Bounces and complaints are received and acted on.
- [ ] `PROTAXFILER_EXTERNAL_EMAIL_APPROVED=true`, `EMAIL_TRANSPORT=resend`, `RESEND_API_KEY`, `EMAIL_FROM` and exact `STAGING_ALLOWED_EMAILS` are injected into the worker only after approval. `RESEND_DAILY_LIMIT` defaults to 90 and cannot exceed 100; the provider's current free plan also has a monthly cap.
- [ ] Resend requests use the outbox-derived idempotency key; provider message IDs and attempt outcomes are persisted so recovery confirms accepted delivery instead of sending a duplicate. The provider's idempotency window and account status must be checked before enabling.
- [ ] Link tracking and rewriting are off: they would expose single-use sign-in links. Never send taxpayer documents or payment details by email.
- [ ] Link tracking and rewriting are off: they would expose single-use sign-in links.

## 7. Name, TLS and access

- [ ] A staging name separate from any production name. Cookies are set for that host only.
- [ ] A managed certificate with renewal and an expiry alert. TLS 1.2 or later.
- [ ] HTTP redirects to HTTPS. Start with a short HSTS lifetime and do not preload.
- [ ] `APP_BASE_URL` is the exact public address, including any port. Requests from any other origin are refused.
- [ ] The edge **replaces** `X-Forwarded-For` with the client's address. If there are two proxies, confirm what the application receives; public-form limits use the first value.
- [ ] The gate from the [access policy](access-policy.md) works before the first account is created.
- [ ] Set `STAGING_ALLOWED_EMAILS` to the exact authorized tester/operator addresses in the application and setup (`init`) secret environments. No wildcards or domains are accepted. Include the bootstrap administrator; remove users from the gate and allowlist when access ends.

## 8. Monitoring

- [ ] Set the explicit staging deployment mode, `PROTAXFILER_EXTERNAL_HEALTH_ENABLED=true` and a random `PROTAXFILER_EXTERNAL_HEALTH_TOKEN` of at least 32 characters. Inject the token only into the external monitor secret store.
- [ ] Configure a GET probe to `/api/health/external` with `Authorization: Bearer <token>`. The endpoint reports only `ok` or `unhealthy` and checks application availability plus worker, scheduler and monitor heartbeats; keep the token out of URLs.
- [ ] Configure alert routing, on-call recipients and recovery notifications in the uptime vendor's console. Do not send alert webhooks through the application database or expose the token in a URL.
- [ ] A route for alerts that does not use the Protaxfiler database. See [database-down alerts](runbooks.md#alerts-while-the-database-is-down).
- [ ] Log collection with limited access and a retention period. Logs hold identifiers and error names, not form contents.
- [ ] A named person on call, with hours.

## 9. Sizing and cost inputs

Measured on the test machine under one tester. Not a load test, and not a price.

| Process | Memory in use | Suggested starting limit |
|---|---|---|
| Application | about 185 MiB | 1 GiB, 1 CPU |
| Worker, scheduler, monitor | about 40 to 50 MiB each | 256 MiB each; the scheduler 512 MiB, because backups run inside it |
| PostgreSQL | about 90 MiB | 1 to 2 GiB |
| Storage (if self-run) | about 85 MiB | 512 MiB |
| ClamAV | about 955 MiB, more while signatures reload | 3 GiB |

The image is about 1.5 GB on disk. CPU was mostly idle; ClamAV and builds are the peaks. An earlier measurement backed up 1.1 GB of documents in 29 seconds with 193 MiB of memory. The limits are starting points to test, not results.

To estimate cost, the owner supplies: number of testers and hours; documents per filing and average size; backup interval and retention (each backup is a full copy, twice); region; log retention; support plan. Then price, for each candidate: always-on compute, database compute and storage, database backups, object storage and requests, traffic out (restores and off-site copies count), certificates and gate seats, email volume, log volume.

ClamAV's memory is the largest fixed cost and does not shrink with use.

## 10. Before real customer data, at any time

Every item is required. Staging results do not satisfy them.

- [ ] Independent security review and penetration test of the hosted environment.
- [ ] Privacy and legal review, including taxpayer-data obligations and provider agreements.
- [ ] A written information security plan and incident response plan.
- [ ] Load and availability testing, with approved recovery objectives.
- [ ] MFA recovery policy approved.
- [ ] Production gates opened deliberately in code, with review. No setting opens them today.

## 11. Production bootstrap and release checks

Production remains blocked until the owner approves the remaining provider, legal, security, privacy, recovery and release controls. Never use this sequence against staging or a database containing existing accounts.

1. Owner supplies the exact legal business name, address, support contacts, approved payment instructions, domain and privacy/legal text. Do not copy preview content or invent these values.
2. Provision the managed services, roles, TLS CA, isolated restore target, private object buckets, external uptime check and independent alert route described above. Choose an email provider and complete its data-processing, domain-authentication and delivery-recovery review before enabling the worker.
3. Confirm synthetic data restrictions and all production activation blocks remain enabled. Use `PROTAXFILER_ENV=production`, `PROTAXFILER_DATABASE_MODE=managed`, `ENABLE_DEMO_SEED=false` and `ENABLE_LOCAL_WORKFLOWS=false`. The running app, worker and operations processes must not receive migration, bootstrap or cross-service credentials.
4. Run `npm run production:preflight -- app` and `npm run production:preflight -- operations` in their respective isolated task environments. Keep the worker blocked in production unless the owner has approved its transport and the separate production release gate has been deliberately reviewed.
5. With the migration-only task, set `DATABASE_MIGRATION_URL` to the configured migration role. Give the one-shot audit task `DATABASE_BACKUP_URL` and separate read-only `S3_AUDIT_ACCESS_KEY_ID` / `S3_AUDIT_SECRET_ACCESS_KEY` credentials, plus the private object-storage endpoint and bucket configuration. Set `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME` and a generated `BOOTSTRAP_ADMIN_PASSWORD` of at least 20 characters only in the one-shot initializer environment.
6. Run `npm run production:init` once against a fresh, disposable production-like installation for rehearsal. It refuses populated or previously initialized databases before applying migrations, removes only the exact migration-seeded public preview content, requires all business tables and document buckets to be empty, prints sanitized table/object counts without object keys, and creates one explicitly named super-administrator. The account must enroll MFA at first sign-in. The task writes a singleton initialization marker; a second run is refused. The S3 inventory does not prove a bucket's public-access policy; verify private access in the provider console.
7. Remove the bootstrap values and stop the initializer. Never expose the migration or backup URL to the web application. Review the audit result, enroll MFA, configure owner-approved company details and payment instructions in the administrator panel, and complete the independent release audit before accepting real information.

The invoice workflow currently supports manually reported Zelle/ACH payments only when approved instructions are configured. Reports do not alter balances until an administrator verifies them with a session-bound authenticator step-up; reversals append compensating ledger entries. No payment gateway is connected. Invoice PDFs and receipts are private, authenticated downloads.

External tax filing remains a staff-recorded milestone timeline only. It does not authorize, prepare, transmit or retrieve returns from external software or tax authorities. Do not treat a recorded milestone as a transmission integration.

## 12. AWS preparation

No AWS Terraform configuration or deployment workflow exists; this section lists preparation owner actions only. No account, region, hosted zone, certificate, domain, budget or service has been selected or provisioned. A private backup bucket in a separate account/region, restore rehearsal, IAM trust policy, GitHub environment reviewers and budget alarms require named owner approval. Do not provision resources or publish DNS as part of this preparation.
