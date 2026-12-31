# Protaxfiler staging

A container stack on one machine for synthetic data. It is not production, and nothing in it is reachable from outside this computer.

## Fresh installation

Requirements: Docker with Compose v2, Node 24, about 6 GB of free memory and 10 GB of disk. The first start builds the image and loads scanner signatures, so it takes several minutes.

```bash
npm ci
npm run staging:configure      # writes infra/staging/secrets/ (ignored by Git); keeps existing files
npm run staging:up             # build, start, wait for health
curl "http://localhost:3200/api/health?readiness=1"
```

| Address | What it is |
|---|---|
| http://localhost:3200 | The application |
| http://localhost:8225 | Captured email (Mailpit). Anyone who can open it can use the sign-in links in it, so keep it on loopback. |

The first administrator is `BOOTSTRAP_ADMIN_EMAIL` with `BOOTSTRAP_ADMIN_PASSWORD`, both in `infra/staging/secrets/init.env`. MFA is enrolled at first sign-in. Staging accepts registration, sign-in and invitations only for exact addresses in `STAGING_ALLOWED_EMAILS`; the generated local list contains the bootstrap owner and named synthetic browser-test users. To choose a different exact list, pass `--allowed-emails owner@staging.protaxfiler.test,tester@synthetic.protaxfiler.test` to `configure.mjs`. The bootstrap address must remain in the list. Existing secret files are not overwritten; add the same list to `app.env` and `init.env` before restarting an older installation.

A newly installed scanner can report its signatures as old until it has loaded the current set. Readiness stays `not_ready` until then.

## Services

| Service | Job | Persistent volume |
|---|---|---|
| postgres | Database | postgres-data |
| storage | Private S3-compatible document storage (SeaweedFS) | object-data |
| storage-gateway | Passes on storage's S3 port only | |
| scanner | ClamAV | scanner-db |
| mail | Email capture; it cannot relay | mail-data |
| init | Migrations, roles, buckets, keyring, first administrator; runs at each start | keys |
| app | The application | app-data |
| worker | Delivers queued email, supervised | faults (test use) |
| scheduler | Scheduled encrypted backups, supervised | backups, secondary, operations-state, keys |
| monitor | Alerts and heartbeat checks, supervised | the same as scheduler |
| recovery | Not started. Used by an operator for restore and requeue | restore-data |

With `https.yml` there is also `edge`, a TLS proxy. See [Domain and HTTPS](runbooks.md#domain-and-https).

## Network boundaries

| Network | Members | Route out |
|---|---|---|
| database | postgres, init, app, worker, scheduler, monitor, recovery | No |
| storage-core | storage, storage-gateway | No |
| objects | storage-gateway, init, app, scheduler, monitor, recovery | No |
| scanning | scanner, app, scheduler, monitor | No |
| mail | mail, worker | No |
| web | app, monitor (and edge) | No |
| updates | scanner, for signature downloads | Yes |
| console | mail, to publish its page on loopback | Yes |
| front | app, or edge when HTTPS is on, to publish a port on loopback | Yes |

Processes that share the database network can also reach the application's own port. It asks for a session like any other request.

Other containers reach storage only through `storage-gateway`, which passes on the S3 port. That port checks credentials; the storage server's internal ports do not.

Order: postgres and storage become healthy, `init` completes, then app, worker, scheduler and monitor start. The app also waits for the scanner; the worker for mail.

`npm run staging:down` stops the stack and keeps every volume. To erase the installation, including any restored copy, run `docker compose -f infra/staging/compose.yml --profile recovery down -v`. Without `--profile recovery` the restored copy's files stay behind. Do this only for data you intend to lose.

## Settings for each environment

| | Development | Test | Staging | Production |
|---|---|---|---|---|
| `PROTAXFILER_ENV` | unset or `development` | unset or `test` | `staging` | closed |
| Settings from | `.env.local` | `.env.local` test URLs, or CI | `infra/staging/secrets/` | none approved |
| Database | `protaxfiler` | `protaxfiler_test` and throwaway databases | own container and volume | |
| Documents | local or development buckets | test buckets | staging buckets | |
| Application port | 3000 | 3100, 3101 | 3200 | |
| Email | stored locally, not sent | stored locally, not sent | captured by Mailpit | not implemented |
| Real customer data | no | no | refused | blocked |

An unrecognised `PROTAXFILER_ENV` is treated as production. Production keeps registration, uploads, recovery and invitations closed, and the worker refuses to run.

## Synthetic data only

The database refuses, and the upload route rejects, data that does not look synthetic:

- Email addresses must use a reserved domain (`.test`, `.example`, `.invalid`, `example.com`).
- Phone numbers must be in 555-0100 to 555-0199.
- Addresses must contain `synthetic`, `example`, `fictional`, `sample` or `test`.
- Text in the SSN or EIN pattern is refused.
- Uploaded files must contain `PROTAXFILER-SYNTHETIC`.

This catches mistakes. It cannot prove that data is fictional, so do not give staging to people who might enter their own.

## Required secrets

`staging:configure` generates all of these. Each service receives only its own file, and staging refuses to start the app, worker, scheduler or monitor when a value is missing, weak or given to the wrong service. Messages name the setting, never the value.

| Secret | Held by | Purpose |
|---|---|---|
| PostgreSQL administrator password | postgres, init, recovery | Migrations and restore |
| `protaxfiler_app` password | app | Application queries, under row-level security |
| `protaxfiler_worker` password | worker | Claim and finish queued email, nothing else |
| `protaxfiler_ops` password | scheduler, monitor | Read for backup; write job, alert and heartbeat records |
| Storage identity `admin` | init | Create buckets |
| Storage identity `application` | app | Read and write staging documents |
| Storage identity `backup` | scheduler, monitor, recovery | Read documents only |
| Storage identity `restore` | recovery | Write restore buckets only |
| `SESSION_SECRET` | app | Sign sessions |
| `MFA_ENCRYPTION_KEY` | app, scheduler, monitor, recovery | Encrypt authenticator secrets; recorded in backups |
| `WEED_S3_SSE_KEK` | storage, recovery | Encrypt stored documents |
| Backup keyring (volume `keys`) | scheduler, monitor, recovery | Encrypt backups |
| Bootstrap administrator password | init | First sign-in only; change it afterwards |

Losing the keyring makes backups unreadable. Losing `WEED_S3_SSE_KEK` makes stored documents unreadable. Keep copies of both somewhere other than this machine's backups.

A replacement for a lost installation gets new values for all of these except the MFA key and keyring. See [Replacing a lost installation](runbooks.md#replacing-a-lost-installation).

Nothing rotates these automatically. To rotate a database password, edit it in the service file and in `init.env`, then run `npm run staging:up`. The PostgreSQL administrator password must also be changed inside PostgreSQL. Backup key rotation is described in [runbooks](runbooks.md#backup-and-restore).
