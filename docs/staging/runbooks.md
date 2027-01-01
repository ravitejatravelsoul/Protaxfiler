# Staging runbooks

Commands run from the project root. In each, `dc` means `docker compose -f infra/staging/compose.yml`.

## Database migrations

`init` applies pending files from `postgres/migrations` at every start, each in its own transaction. Never edit an applied migration; add a new one. To apply them alone:

```bash
dc run --rm init
dc exec postgres psql -U postgres -d protaxfiler -Atc "select max(version) from schema_migrations"
```

## Safe upgrade

1. Take a verified backup and confirm it succeeded:
   `dc exec scheduler node scripts/backup-scheduler.mjs once --force --config /app/infra/staging/schedule.json`
2. Keep the running image: `docker tag protaxfiler-staging:local protaxfiler-staging:previous`
3. Stop writers: `dc stop app worker scheduler monitor`
4. Check out the new version, build its image and run `npm run staging:up`.
5. Check `curl "http://localhost:3200/api/health?readiness=1"`, sign in, and look at `/operations`.

The stack is unavailable between steps 3 and 4. There is no zero-downtime path.

## Rollback and recovery

Migrations only go forward.

- **The new version added no migration, or only additive ones:** stop the writers as in step 3, then run `PTF_IMAGE=protaxfiler-staging:previous PTF_OPERATIONS_IMAGE=protaxfiler-staging:local dc up -d --wait`. Keep both set for every command until you upgrade again. Only the application and worker go back. Backups, monitoring and recovery stay on the newer release: an older one refuses to back up a schema it does not know, so rolling everything back would stop backups. The older release reports `migrationsCurrent: false`, so readiness stays `not_ready`; that is expected. Liveness, sign-in and all records keep working.
- **The migration is not additive, or the data is wrong:** the image cannot go back. Build a replacement from the backup taken in step 1, as in [Replacing a lost installation](#replacing-a-lost-installation), using the older image. Anything written after that backup is lost, so the owner decides.

Migration 0019 is additive: 8e21951 was rehearsed running on it. State in each new migration whether the previous release can run on it.

Never remove volumes to "fix" a failed upgrade.

## Worker and scheduler supervision

`scripts/supervise.mjs` restarts a process that exits (waiting up to 30 seconds between attempts) and kills one whose heartbeat stops for 60 seconds. Compose restarts the container if the supervisor itself dies. The monitor is a separate process. It raises `worker-stopped` or `scheduler-stopped` when a heartbeat is older than 45 seconds, and `application-stopped` when the application has not answered for that long. The scheduler watches the monitor in return and raises `monitor-stopped`.

```bash
dc ps
dc logs --tail 100 worker scheduler monitor
dc restart worker
```

If the monitor and the scheduler both stop, nothing inside the stack can report it. A hosted environment needs an outside check.

Without containers, run the same supervisor under the operating system's service manager so that it starts at boot:

```bash
node --env-file=.env.local scripts/supervise.mjs --heartbeat <file> -- scripts/worker.mjs run
```

## Email

Messages are queued in the same transaction as the change that causes them. Delivery is retried up to 8 times with growing delays. See counts and history at `/operations`.

After fixing the cause of permanently failed messages:

```bash
dc --profile recovery run --rm --no-deps recovery node scripts/worker.mjs requeue
```

Delivery is at least once. If the worker stops between sending and recording, it asks the capture service whether that Message-ID arrived before sending again. A real provider would need the same check or an idempotency key.

Notification emails use category-specific, privacy-preserving copy for filing, documents, messages, support, billing, referrals and appointments. All links remain on the configured application origin. This does not enable external delivery: the only transport is the capture service, and production worker startup remains blocked until the owner approves and configures a provider with delivery-recovery support.

## Production bootstrap

Production initialization is separate from the staging `init` container and refuses an existing user table or an existing initialization marker. It accepts only the managed migration URL, read-only backup URL and the one authorized initial administrator supplied to a one-shot task. See [managed handoff](managed-handoff.md#11-production-bootstrap-and-release-checks) for exact controls and owner approvals.

Run preflight from each service's own secret environment:

```bash
npm run production:preflight -- app
npm run production:preflight -- operations
npm run production:zero-demo-audit
npm run production:init
```

Do not run the initializer in staging, pass bootstrap credentials to a running service, or skip the owner-approved independent release audit. The worker preflight must fail until the external email provider is approved and implemented.

## Backup and restore

The schedule is `infra/staging/schedule.json`: every 240 minutes, at most 5 GiB of backups, at least 1 GiB left free, warning at 80 %. These are test values, not an approved service level. A backup that would cross a limit is refused and raises `backup-storage-low`. Set `PTF_SCHEDULE` to use another file.

```bash
S=/app/infra/staging/schedule.json
dc exec scheduler node scripts/backup-scheduler.mjs once --force --config $S
dc exec scheduler node scripts/backup-scheduler.mjs status --config $S
dc exec scheduler node scripts/reconcile-documents.mjs
```

The scheduler also compares documents with their records every `reconcileIntervalMinutes` (60). It only reports. `reconciliation-overdue` means no comparison has finished for twice that long.

Restore into the isolated database `protaxfiler_restore` and the restore buckets:

```bash
dc --profile recovery run --rm --no-deps recovery node scripts/backup.mjs keys --out /var/ptf/keys/recovery.key
dc --profile recovery run --rm --no-deps recovery node scripts/backup.mjs key-bundle --out /var/ptf/keys/bundle.sealed --recovery-key-file /var/ptf/keys/recovery.key
dc exec scheduler ls /var/ptf/backups
dc --profile recovery run --rm --no-deps recovery node scripts/restore.mjs \
  --backup /var/ptf/backups/<backup> --keyring /var/ptf/keys/keyring.json \
  --key-bundle /var/ptf/keys/bundle.sealed --recovery-key-file /var/ptf/keys/recovery.key \
  --data-dir /var/ptf/data/restored --record-database protaxfiler
```

On Git Bash for Windows, prefix these with `MSYS_NO_PATHCONV=1`. For a second restore use a new `--data-dir` and add `--reset-target`. A restored copy has no sessions, reset links or queued email.

The staging key files share a volume with the keyring. A real installation must keep the recovery key and key bundle elsewhere.

Key rotation: `dc exec scheduler node scripts/backup.mjs keyring rotate --keyring /var/ptf/keys/keyring.json`. Retired keys still read their backups.

Cleanup is a report only. The example policy is not an approved one; to use another, copy it in with `dc cp`.

```bash
dc exec scheduler node scripts/cleanup-report.mjs --config $S --policy /app/infra/retention/policy.example.json
```

It lists failed attempts and expired backups and deletes nothing. Removal needs the owner's approval and is done by hand.

## Replacing a lost installation

Needs a backup and, from a different custodian, the keyring, recovery key and sealed key bundle. The replacement gets new passwords, session secret, storage identities and storage key. Only the MFA key comes from the old one.

```bash
export PTF_SECRETS=./secrets-alpha            # relative to infra/staging; keep it set from here on
node infra/staging/configure.mjs --replacement alpha --directory infra/staging/secrets-alpha
rc() { docker compose -p protaxfiler-replacement -f infra/staging/compose.yml "$@"; }

rc up -d --wait postgres storage-gateway
rc run --rm init node infra/staging/init.mjs --prepare        # roles and buckets only
rc --profile recovery run --rm -T --no-deps recovery tar -xf - -C /var/ptf < backup.tar    # backups/<backup>
rc --profile recovery run --rm -T --no-deps recovery tar -xf - -C /var/ptf < keys.tar      # keys/

rc --profile recovery run --rm --no-deps recovery node scripts/restore.mjs \
  --backup /var/ptf/backups/<backup> --keyring /var/ptf/keys/keyring.json \
  --key-bundle /var/ptf/keys/bundle.sealed --recovery-key-file /var/ptf/keys/recovery.key \
  --data-dir /var/ptf/data/restored --target-database protaxfiler_restore_alpha
```

Continue only if it reports `"differences": 0`. Then switch the services to it:

```bash
rc --profile recovery run --rm -T --no-deps recovery node -e \
  "process.stdout.write(require('fs').readFileSync('/var/ptf/data/restored/mfa.encryption-key').toString('base64url'))" \
  | node infra/staging/configure.mjs --activate --directory infra/staging/secrets-alpha
rc restart storage
rc up -d --wait
```

- Until the restore and `--activate`, the services refuse to start.
- Afterwards the restore command refuses this database, even with `--reset-target`.
- Everyone signs in again with the same password and authenticator. Email queued before the loss is not sent.
- Take a backup, run the reconciliation, and check `/operations` before letting people in.
- The two `tar` files are made the same way: `recovery tar -cf - -C /var/ptf backups/<backup>` and `... keys`. Store them with different custodians.

`npm run rehearsal:prepare && npm run test:rehearsal` performs all of this, plus an upgrade, a rollback and HTTPS, on installations of its own. The first command needs the previous release's commit in the local Git history.

## Domain and HTTPS

To try it on one machine with a test certificate:

```bash
docker compose -f infra/staging/compose.yml -f infra/staging/https.yml up -d --wait
```

The application is then reachable only at `https://staging.protaxfiler.test:3443`. That name is not in DNS: map it to 127.0.0.1 in the hosts file, and expect a certificate warning unless you trust the test authority in `edge:/data/caddy/pki/authorities/local/root.crt`. Do not install that authority on a shared machine. Go back with `dc up -d --wait --remove-orphans`.

For a real address:

Do this only after the owner approves an exposed environment.

1. Put a TLS-terminating proxy in front of the application, configured like `infra/staging/Caddyfile`. Publish nothing else.
2. Set `APP_BASE_URL=https://<name>` in every file in `infra/staging/secrets/` that has it. Email links and the same-origin check use it.
3. Have the proxy **replace** `X-Forwarded-For` with the client address. Public-form rate limiting trusts its first value.
4. Redirect HTTP to HTTPS, enable HSTS, and restrict who can reach the site as in the [access policy](access-policy.md).
5. Run `npm run staging:up` and sign in once through the public name.

Capture-only email means outside testers cannot receive verification links themselves.

## Monitoring and incidents

`/api/health` reports liveness; `/api/health?readiness=1` returns 503 until database, migrations, storage and a current scanner are all good. Alerts appear at `/operations` and are emailed (captured) to administrators.

| Alert | First steps |
|---|---|
| database-unavailable | `dc ps postgres`, `dc logs postgres`; this alert can only be delivered after the database returns |
| storage-unavailable | `dc logs storage`; uploads and downloads stay refused |
| scanner-unavailable, scanner-signatures-outdated | `dc logs scanner`, `dc exec scanner clamdscan --reload`; uploads stay refused while unavailable |
| application-stopped, worker-stopped, scheduler-stopped, monitor-stopped | `dc ps`, `dc logs <service>`, `dc restart <service>` |
| email-delivery-failing | `dc logs worker mail`; requeue after the cause is fixed |
| backup-failed, backup-overdue | `backup-scheduler.mjs status`, `dc logs scheduler` |
| backup-storage-low | free space or raise the limit; run the cleanup report |
| restore-verification-failed | keep every backup, verify an older one, investigate before the next run |
| reconciliation-failed | run `reconcile-documents.mjs` and read its report; do not delete objects whose state is uncertain |
| reconciliation-overdue | `dc logs scheduler`; is storage available? |
| configuration-missing | the alert names the setting |

### Alerts while the database is down

Alerts and queued email are stored in the database, so during a database outage nobody is told. The monitor writes the open conditions to `/var/ptf/state/active-alerts.json` and records the outage once the database returns.

A hosted environment needs a path that does not depend on this database:

1. An outside service calls `/api/health` every minute from another network and notifies someone after two failures. It returns 503 when the database is unreachable, and does not answer at all when the application or host is down.
2. That service notifies through its own channel, to a named person, with an escalation if nobody responds.
3. The provider's own database alerts (availability, storage, connections) go to the same person.
4. The message says only which environment and check failed: no customer data and no links that sign in.
5. The path is tested on a schedule by stopping the staging database.

None of this is configured. All external notification is off.

### Suspected exposure

For a suspected exposure: stop `app`, keep volumes and logs, rotate the affected secrets, and record what happened before restarting.
