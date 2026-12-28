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
4. Check out the new version and run `npm run staging:up`.
5. Check `curl "http://localhost:3200/api/health?readiness=1"`, sign in, and look at `/operations`.

The stack is unavailable between steps 3 and 4. There is no zero-downtime path.

## Rollback and recovery

Migrations only go forward.

- **The new version added no migration, or only additive ones:** `docker tag protaxfiler-staging:previous protaxfiler-staging:local`, then `dc up -d --wait --no-build`. Check the application against the newer schema before relying on it.
- **The schema or data is wrong:** restore the backup from step 1 into an isolated database (below) and verify it. Replacing the working database with that copy is a manual, owner-approved step; no script here overwrites a working database.

Never remove volumes to "fix" a failed upgrade.

## Worker and scheduler supervision

`scripts/supervise.mjs` restarts a process that exits (waiting up to 30 seconds between attempts) and kills one whose heartbeat stops for 60 seconds. Compose restarts the container if the supervisor itself dies. The monitor is a separate process that raises `worker-stopped` or `scheduler-stopped` when a heartbeat in the database is older than 45 seconds.

```bash
dc ps
dc logs --tail 100 worker scheduler monitor
dc restart worker
```

Nobody watches the monitor except the `/operations` page, which warns when its last check is old.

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

## Backup and restore

The schedule is `infra/staging/schedule.json`: every 240 minutes, at most 5 GiB of backups, at least 1 GiB left free, warning at 80 %. These are test values, not an approved service level. A backup that would cross a limit is refused and raises `backup-storage-low`. Set `PTF_SCHEDULE` to use another file.

```bash
S=/app/infra/staging/schedule.json
dc exec scheduler node scripts/backup-scheduler.mjs once --force --config $S
dc exec scheduler node scripts/backup-scheduler.mjs status --config $S
dc exec scheduler node scripts/reconcile-documents.mjs
```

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

## Domain and HTTPS

Do this only after the owner approves an exposed environment.

1. Put a TLS-terminating reverse proxy on the same host in front of `127.0.0.1:3200`. Keep the database, storage, scanner and mail ports unpublished.
2. Set `APP_BASE_URL=https://<name>` in every file in `infra/staging/secrets/` that has it. Email links and the same-origin check use it.
3. Have the proxy **replace** `X-Forwarded-For` with the client address. Public-form rate limiting trusts its first value.
4. Redirect HTTP to HTTPS, enable HSTS, and restrict who can reach the site (VPN or allow-list).
5. Run `npm run staging:up` and sign in once through the public name.

Capture-only email means outside testers cannot receive verification links themselves.

## Monitoring and incidents

`/api/health` reports liveness; `/api/health?readiness=1` returns 503 until database, migrations, storage and a current scanner are all good. Alerts appear at `/operations` and are emailed (captured) to administrators.

| Alert | First steps |
|---|---|
| database-unavailable | `dc ps postgres`, `dc logs postgres`; this alert can only be delivered after the database returns |
| storage-unavailable | `dc logs storage`; uploads and downloads stay refused |
| scanner-unavailable, scanner-signatures-outdated | `dc logs scanner`, `dc exec scanner clamdscan --reload`; uploads stay refused while unavailable |
| worker-stopped, scheduler-stopped | `dc ps`, `dc logs <service>`, `dc restart <service>` |
| email-delivery-failing | `dc logs worker mail`; requeue after the cause is fixed |
| backup-failed, backup-overdue | `backup-scheduler.mjs status`, `dc logs scheduler` |
| backup-storage-low | free space or raise the limit; run the cleanup report |
| restore-verification-failed | keep every backup, verify an older one, investigate before the next run |
| reconciliation-failed | run `reconcile-documents.mjs` and read its report; do not delete objects whose state is uncertain |
| configuration-missing | the alert names the setting |

For a suspected exposure: stop `app`, keep volumes and logs, rotate the affected secrets, and record what happened before restarting.
