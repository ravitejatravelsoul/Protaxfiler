# Managed staging: deployment checklist

For whoever provisions the first hosted staging environment. Nothing here has been provisioned, no vendor is chosen and no price is assumed. "Tested" means tested in containers on one machine with synthetic data.

## 1. Approvals before anything is created

- [ ] Owner approves provider, region, budget ceiling and who pays.
- [ ] Owner approves the [access policy](access-policy.md) and the first list of people.
- [ ] Owner names the holders of each key in section 5.
- [ ] Synthetic data only is confirmed in writing. Real customer data stays prohibited.

## 2. Containers

One image, `infra/staging/Dockerfile`, runs every Protaxfiler process. Build it once, record its digest, and deploy by digest.

| Process | Instances | Always on | Needs a disk | Health |
|---|---|---|---|---|
| Application | 1 (more is untested) | Yes | Small working directory | `GET /api/health` |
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

The code currently accepts databases, storage and capture services only on the machine itself or by a name in `PROTAXFILER_STACK_HOSTS`. Managed host names, database TLS settings and a provider's storage endpoint must be added there and tested. This is deliberate: it stops staging settings from reaching anything unintended.

## 3. PostgreSQL

- [ ] Version 17. The dump and restore tools must be the same major version or newer.
- [ ] Forced row-level security, `SECURITY DEFINER` functions, advisory locks and `FOR UPDATE SKIP LOCKED`. No extensions are needed.
- [ ] Four logins: a migration owner, `protaxfiler_app`, `protaxfiler_worker` and `protaxfiler_ops`.
- [ ] **Check first:** migrations assign function ownership to a role named `postgres`, and backups need a role with `BYPASSRLS` and `pg_read_all_data`. Some managed services restrict either. If so, a new migration and a different backup login are needed.
- [ ] TLS required, with certificate verification.
- [ ] A direct or session-mode connection. Transaction-mode pooling is untested; the scheduler holds an advisory lock for a whole backup.
- [ ] Connections: up to 10 for each application instance, plus about 5 for the other processes.
- [ ] Provider backups and point-in-time recovery are in addition to application backups, not instead of them.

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

- [ ] A destination in another account and region that the running services cannot delete from. The current second copy is a directory adapter; writing to remote storage is not built.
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

External delivery is not built. `lib/email/transport.mjs` accepts only the capture service. Before that changes:

- [ ] Owner approves the provider, sender address and data-processing terms.
- [ ] SPF, DKIM and DMARC are set for the sending domain. Bounces and complaints are received and acted on.
- [ ] Staging can send only to an approved list of recipients.
- [ ] **Ambiguous outcomes can be settled.** A connection can drop after the provider accepted a message and before it said so. The provider must offer one of:
  1. an idempotency key that covers at least the whole retry period, using the outbox message ID; or
  2. a lookup by our Message-ID or a custom reference, consistent within the retry delay.

  Plain SMTP offers neither. If the lookup itself fails, the message must wait and be retried, not be sent again. Without either feature the choice is between occasional duplicates and occasional lost messages, and the owner must make it.
- [ ] Delivery events are matched to outbox rows, and rows with no final event are reported.
- [ ] Link tracking and rewriting are off: they would expose single-use sign-in links.

## 7. Name, TLS and access

- [ ] A staging name separate from any production name. Cookies are set for that host only.
- [ ] A managed certificate with renewal and an expiry alert. TLS 1.2 or later.
- [ ] HTTP redirects to HTTPS. Start with a short HSTS lifetime and do not preload.
- [ ] `APP_BASE_URL` is the exact public address, including any port. Requests from any other origin are refused.
- [ ] The edge **replaces** `X-Forwarded-For` with the client's address. If there are two proxies, confirm what the application receives; public-form limits use the first value.
- [ ] The gate from the [access policy](access-policy.md) works before the first account is created.

## 8. Monitoring

- [ ] An outside uptime check on `/api/health`, and a separate one on `/api/health?readiness=1`.
- [ ] An outside "dead man's switch" that expects a regular signal from the monitor.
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
