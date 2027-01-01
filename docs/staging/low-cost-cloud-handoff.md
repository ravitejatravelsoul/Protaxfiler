# Low-cost cloud staging handoff

This is a preparation guide, not a deployment record. No OCI, Cloudflare, R2, Resend, domain, monitoring, or public service has been provisioned. Use synthetic data only. Production remains closed behind its existing approval gates.

## Proposed footprint and current limits

| Component | Staging profile |
|---|---|
| Host | OCI Ampere A1 Flex, ARM64 Linux, 2 OCPU and 12 GiB RAM; keep boot plus block volumes within the account's 200 GB Always Free pool |
| Database | PostgreSQL 17 container on the same private Docker network; the existing managed-PostgreSQL configuration remains supported separately |
| Document storage | Cloudflare R2, two owner-created private buckets for quarantine and cleared documents |
| Edge | Cloudflare Tunnel to the application container; no public application, PostgreSQL, storage, scanner, or Mailpit port |
| Email | Mailpit capture by default; Resend can be enabled only for explicitly approved staging recipients |
| Backup | Encrypted local backup plus a separately credentialed private S3-compatible destination; no automatic retention deletion |
| CI | Existing GitHub Actions workflow builds both architectures and runs the ARM64 application/scanner under QEMU; it does not publish or deploy images |

The Compose profile is [infra/oci/compose.yml](../../infra/oci/compose.yml). Its configured container memory ceilings total 8,128 MiB, including the one-shot initializer; after setup exits, service ceilings total 7,360 MiB. CPU limits total 2.12 cores during the initializer phase and 1.82 cores after it exits. These are limits, not measured consumption or performance results. The profile leaves host memory for Linux and Docker, but native ARM idle/load measurements still require an owner-provisioned host.

| Process | Memory ceiling | CPU ceiling |
|---|---:|---:|
| PostgreSQL 17 | 1,280 MiB | 0.40 |
| ClamAV | 3,072 MiB | 0.50 |
| Application | 1,536 MiB | 0.45 |
| Email worker | 512 MiB | 0.15 |
| Scheduler and monitor | 384 MiB each | 0.12 each |
| Initializer (one-shot) | 768 MiB | 0.30 |
| Mailpit | 96 MiB | 0.03 |
| Cloudflare Tunnel | 96 MiB | 0.05 |

The schedule starts with a 5 GiB local-backup cap, 4 GiB remote-backup-prefix cap, 1 GiB free-disk reserve, and a 75% warning threshold. Document records are capped by `PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES`; a 4 GiB starting value leaves headroom under R2's 10 GB-month free allowance for bucket overhead. The monitor samples private document-storage inventory at most every 15 minutes and warns at the configured `PROTAXFILER_DOCUMENT_STORAGE_WARN_PERCENT` (default 75). The database serializes registrations so concurrent uploads cannot exceed the configured document-record cap. No old backup or document is deleted automatically.

## ARM64 image build and runtime

Use the locked Node dependencies and pinned base/service image digests. The scanner image installs Debian's architecture-specific ClamAV packages; no AMD64-only ClamAV image is used.

```sh
docker buildx build --platform linux/amd64,linux/arm64 \
  --file infra/staging/Dockerfile \
  --output type=oci,dest=protaxfiler.oci.tar .
docker buildx build --platform linux/amd64,linux/arm64 \
  --file infra/scanner/Dockerfile \
  --output type=oci,dest=clamav.oci.tar .
```

CI additionally builds and executes the ARM64 Node/`better-sqlite3` runtime and ClamAV version command under QEMU. QEMU is emulation, not evidence from a native ARM server. Record the commit and image digests used by the owner; do not publish images or run a deployment from this preparation.

## Owner setup sequence

1. Create/approve the OCI tenancy and region; confirm A1 capacity, account eligibility, block-volume usage, budget alerts and account recovery contacts. Use an ARM64 Linux image, SSH keys, a dedicated operator, encrypted boot volume and OS security updates. Do not provision a paid shape.
2. Create a Cloudflare account/zone and staging-only hostname. Create the Tunnel, keep its token in `/etc/protaxfiler/secrets/cloudflare-tunnel-token`, add an Access policy for the exact test users, and route the hostname to `http://app:3000`. Publish only the Tunnel hostname in DNS; do not create an origin A/AAAA record.
3. At the OCI network firewall, allow SSH only from the named operator IPs. Do not allow inbound application or service ports. The stack publishes none: PostgreSQL, R2 credentials, scanner, Mailpit and application are private Docker services. Outbound access is needed for Tunnel, R2, OS/scanner updates and (only when approved) Resend.
4. Create the secret directory with mode `0700`; give each service only its own `0600` environment file. Copy [infra/oci/compose.env.example](../../infra/oci/compose.env.example) to a host-only Compose env file and set `PTF_PLATFORM=linux/arm64`, `PTF_APP_IMAGE` to an immutable release tag/digest, and `PTF_SECRETS_DIR=/etc/protaxfiler/secrets`.
5. Pre-create distinct private R2 buckets for `S3_QUARANTINE_BUCKET`, `S3_DOCUMENT_BUCKET`, `S3_RESTORE_QUARANTINE_BUCKET`, `S3_RESTORE_DOCUMENT_BUCKET`, and the remote backup bucket named by `infra/oci/schedule.json`. Create separate application, read-only storage-monitor/audit, restore, and remote-backup credentials. The app must not receive setup, restore, or backup credentials. R2 bucket privacy is configured and verified in Cloudflare; S3 API checks cannot prove that setting.
6. Build/start with the generated environment files, then check `docker compose ... config -q`, service health, scanner signatures, the authenticated external health probe, an encrypted backup, a remote checksum read-back, and an isolated restore before accepting testers.

Example commands, from the repository root on the ARM64 host:

```sh
install -d -m 0700 /etc/protaxfiler/secrets
cp infra/oci/compose.env.example /etc/protaxfiler/compose.env
# Owner edits compose.env and writes the service-specific secret files securely.
docker compose --env-file /etc/protaxfiler/compose.env -f infra/oci/compose.yml config -q
docker compose --env-file /etc/protaxfiler/compose.env -f infra/oci/compose.yml build
docker compose --env-file /etc/protaxfiler/compose.env -f infra/oci/compose.yml up -d --wait
```

### Secret/configuration names

Never put secret values in Compose files, Git, shell history, image layers, or chat. The `postgres.env`, `init.env`, `app.env`, `worker.env`, `operations.env`, and `recovery.env` files are separate.

| File/identity | Required names and purpose |
|---|---|
| Compose env | `PTF_PLATFORM`, `PTF_APP_IMAGE`, `PTF_SECRETS_DIR` |
| PostgreSQL | `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`; choose a unique bootstrap role name, and set `DATABASE_MIGRATION_ROLE` to that same name instead of assuming a superuser named `postgres` |
| Initializer only | `PROTAXFILER_ENV=staging`, `PROTAXFILER_DATABASE_MODE=local`, `DATABASE_MIGRATION_URL`, `DATABASE_MIGRATION_ROLE`, `APP_DB_PASSWORD`, `WORKER_DB_PASSWORD`, `OPS_DB_PASSWORD`, `BACKUP_DB_PASSWORD`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `STAGING_ALLOWED_EMAILS` |
| App only | `DATABASE_URL`, `APP_BASE_URL`, `SESSION_SECRET`, `MFA_ENCRYPTION_KEY`, `STAGING_ALLOWED_EMAILS`, `PROTAXFILER_EXTERNAL_HEALTH_ENABLED`, `PROTAXFILER_EXTERNAL_HEALTH_TOKEN`, `PROTAXFILER_TRUST_CLOUDFLARE_CLIENT_IP=true`, `PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES`, `PROTAXFILER_DOCUMENT_STORAGE_WARN_PERCENT` |
| R2 application storage | `DOCUMENT_STORAGE=s3`, `S3_PROVIDER=cloudflare-r2`, `S3_ENDPOINT`, `S3_REGION=auto`, `S3_SERVER_SIDE_ENCRYPTION=managed`, `S3_FORCE_PATH_STYLE=true`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_QUARANTINE_BUCKET`, `S3_DOCUMENT_BUCKET` |
| R2 initializer check only | Repeat `S3_PROVIDER`, `S3_ENDPOINT`, `S3_REGION`, `S3_SERVER_SIDE_ENCRYPTION`, `S3_FORCE_PATH_STYLE`, `S3_QUARANTINE_BUCKET`, and `S3_DOCUMENT_BUCKET` in `init.env`; use the separate read-only `S3_SETUP_ACCESS_KEY_ID` and `S3_SETUP_SECRET_ACCESS_KEY` instead of the app identity |
| Worker | `WORKER_DATABASE_URL`, `APP_BASE_URL`, `EMAIL_TRANSPORT=capture`, `SMTP_HOST=mail` |
| Approved Resend worker (optional) | `EMAIL_TRANSPORT=resend`, `PROTAXFILER_EXTERNAL_EMAIL_APPROVED=true`, `RESEND_API_KEY`, `EMAIL_FROM`, exact `STAGING_ALLOWED_EMAILS`, `RESEND_DAILY_LIMIT` (1–100; default 90) |
| Operations | `DATABASE_OPERATIONS_URL`, `DATABASE_BACKUP_URL`, `MFA_ENCRYPTION_KEY`, `S3_*` endpoint/region/buckets with a read-only document-storage identity, `PROTAXFILER_DOCUMENT_STORAGE_LIMIT_BYTES`, `PROTAXFILER_DOCUMENT_STORAGE_WARN_PERCENT`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION=auto`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_CA_FILE` (only for an owner-approved private CA), `BACKUP_S3_RETRIES`, `BACKUP_S3_RETRY_DELAY_MS` |
| One-shot zero-demo audit | `DATABASE_BACKUP_URL`, `S3_AUDIT_ACCESS_KEY_ID`, `S3_AUDIT_SECRET_ACCESS_KEY`, plus the private document-bucket names and endpoint; the S3 audit identity needs bucket-head/list permissions only |
| Restore operator only | `S3_RESTORE_ACCESS_KEY_ID`, `S3_RESTORE_SECRET_ACCESS_KEY`, `S3_RESTORE_QUARANTINE_BUCKET`, `S3_RESTORE_DOCUMENT_BUCKET`, and a separately approved restore database URL |

For production bootstrap only, also configure `PROTAXFILER_ENV=production`, `PROTAXFILER_DATABASE_MODE=managed`, `ENABLE_DEMO_SEED=false`, `ENABLE_LOCAL_WORKFLOWS=false`, TLS-verified role URLs, `DATABASE_MIGRATION_URL`, and the owner-authorized `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_NAME`, and `BOOTSTRAP_ADMIN_PASSWORD`. The app, worker and operations processes must not receive the migration or bootstrap credentials. Production release approval remains closed; until approval, the root page shows an unavailable message and public preview routes return not found, while authenticated portal routes remain governed by their normal authorization.

## Networking, R2 and email controls

- Cloudflare terminates public HTTPS and the Tunnel connects outbound to the private app. Set `APP_BASE_URL` to the exact HTTPS staging hostname, configure the Access allowlist, and keep `STAGING_ALLOWED_EMAILS` exact and synchronized with authorized synthetic testers.
- With `PROTAXFILER_TRUST_CLOUDFLARE_CLIENT_IP=true`, public-form rate limiting uses only the validated `CF-Connecting-IP` value and never falls back to caller-supplied `X-Forwarded-For`. This setting is safe only while direct origin access stays closed and Cloudflare is the only ingress. The Compose profile publishes no origin port.
- R2 uses the account-scoped HTTPS endpoint, `auto` region and provider-managed at-rest encryption. The implementation retains atomic `If-None-Match: *` object creation and omits the unsupported S3 server-side-encryption request header. R2 does not support the bucket-policy APIs used by local SeaweedFS initialization; R2 buckets must be pre-created and their private/public setting verified in the dashboard. No public document URLs or storage credentials are exposed.
- Resend is not enabled by default. If approved for staging, the worker sends only to exact allowlisted addresses, uses outbox-derived idempotency keys, records provider IDs/attempts and enforces a database-backed daily cap. Do not email taxpayer documents, MFA/recovery tokens, or sensitive financial information. Keep capture mode until the owner approves sender/domain, processing terms and recipient list.

## Backup, recovery and rollback

The scheduler writes encrypted backups locally and to the separate `BACKUP_S3_*` destination, verifies downloaded bytes/checksums and publishes completion last. The profile's `maxRemoteBackupBytes` is a hard cap for its configured prefix; reaching it blocks the next copy and alerts without deleting old backups. The operator must approve retention and make space manually. Local tests verify protocol behavior, not R2 durability, separate-account custody or off-site recovery.

Before relying on the service, rehearse the documented [backup and restore runbook](runbooks.md#backup-and-restore) with a disposable database and separate restore buckets. Keep the keyring, MFA recovery material and storage keys under separate custodians outside this VM. For rollback, redeploy the previously recorded image digest and use the tested database/document restore path; do not overwrite or delete an existing volume during rollback.

## Public-site-only option

No static Pages profile is produced. This Next.js application uses request-time database/authentication behavior and non-GET API routes; a static export cannot provide the existing public-to-portal workflow safely. A marketing-only static site would require a separately reviewed build that removes registration, portal, document upload and unavailable filing functionality. Do not point a static host at a partial export.

## Annual cost model and owner decisions

Current public price references checked 2026-12-31:

- OCI lists an Always Free A1 allowance equivalent to 2 OCPU/12 GB and 200 GB block storage; regional capacity and account eligibility are not guaranteed. Allowance: **$0/year only while within that account's Always Free limits** ([OCI Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)).
- R2 currently includes 10 GB-month storage, 1 million Class A and 10 million Class B operations monthly; overage is listed at $0.0185/GB-month, $4.50/million Class A and $0.36/million Class B, with no egress fee ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). These allowances are shared by document and backup usage in the account.
- Resend currently lists a $0 Free plan with 3,000 emails/month and a 100/day cap ([Resend pricing](https://resend.com/pricing)). DNS authentication, provider terms and approval are still required.
- Cloudflare DNS/Tunnel/Access, GitHub Actions, external monitoring, domain registration, tax, and any plan-specific limits must be checked against the owner's actual accounts. They are not included as verified $0 line items.

Within the listed free allowances, compute and R2 usage can be $0; the unavoidable/variable amount is domain registration, provider overage, monitoring or paid support, if any. At the current R2 rate, 25 GB-month average total storage would be about $3.33/year above the 10 GB-month allowance, and 50 GB-month about $8.88/year, before request charges/tax. The $100/year ceiling is therefore plausible for a low-volume staging setup but is not guaranteed until the owner enters document growth, backup frequency/retention, domain and monitoring quotes. Independent security/privacy/legal review costs are excluded and are not optional production approvals.

Owner actions still required: choose/approve the region and spend alerts; confirm the domain and Access policy; create private R2 buckets/identities and verify public-access blocks; approve or decline Resend and configure sender authentication; choose a third-party uptime/alert route; set retention and recovery objectives; run a native ARM resource/load and restore rehearsal; and complete independent security, privacy, legal and release reviews before any production activation.
