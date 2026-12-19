# Operations runbook

Ledger HQ runs as three containers (`postgres`, `api`, `web`) behind Caddy,
on a machine in the office, reachable **only from the office LAN** over
HTTPS. This document is the practice owner's (or whoever administers the
box's) reference for running it day to day. Preparing the host itself —
router, operating system, disk encryption, firewall, battery — is covered by
[`docs/deployment-plan.md`](deployment-plan.md).

The LAN deployment is the base `docker-compose.yml` plus
`docker-compose.lan.yml`, which publishes Caddy on `${LAN_IP}:80` and
`${LAN_IP}:443` (never on every interface) and serves TLS from Caddy's own
internal CA (`docker/Caddyfile.lan`). Both Caddyfiles import the same
`docker/app.caddy`, so routing and the CSP are identical in either mode.

## First-time setup

Deploy from a tag, never from a branch:

```bash
git clone <repo-url> ledger-hq
cd ledger-hq
git checkout v1.0.0
cp .env.example .env
chmod 600 .env
```

Edit `.env` and fill in real values:

- `POSTGRES_PASSWORD` — a long random password (`openssl rand -hex 24`). Hex,
  not base64: the password is interpolated unescaped into the API's
  `DATABASE_URL`, and a `/` from base64 breaks the URL (Prisma then reports
  `P1001: Can't reach database server at <user>:5432`).
- `AUTH_SALT_SECRET` — 32 random bytes, base64-encoded (`openssl rand -base64 32`).
- `BACKUP_AGE_RECIPIENT` — the public key from an `age-keygen` keypair. **Write
  the private key down on paper and store it off-site** (see "What is stored
  where" below) — it is the only way to decrypt a backup, and it is never
  stored on this machine.
- `BACKUP_LOCAL_DIR` — where nightly dumps land before being copied offsite,
  e.g. `/var/backups/ledger-hq`.
- `BACKUP_REMOTE` — an `rclone` remote (`rclone config` first), e.g.
  `remote:ledger-hq`.
- `LAN_IP` — the address the router's DHCP reservation gives this machine,
  e.g. `192.168.1.50`. Uncomment it.
- `LAN_HOSTNAME` — optional, defaults to `ledger.internal`; only useful if
  the router serves local DNS for it.
- `COMPOSE_FILE=docker-compose.yml:docker-compose.lan.yml` — uncomment it.
  Every `docker compose` command on this host, `docker/backup.sh`'s
  included, then applies the LAN override without extra flags. Without it
  the stack comes up on `127.0.0.1:8080` only, unreachable from any other
  device.

Bring the stack up and export the root of Caddy's internal CA:

```bash
docker compose up -d --build
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./ledger-ca.crt
curl --cacert ledger-ca.crt https://ledger.internal/api/v1/health   # {"status":"ok"}
# or, without local DNS:
curl --cacert ledger-ca.crt https://192.168.1.50/api/v1/health
```

Install `ledger-ca.crt` as a trusted root on every device that will open the
app (per-platform steps in `docs/deployment-plan.md`, phase 4). The browser
must show a valid certificate, which is what makes WebCrypto and the service
worker (needed for offline use and the vault) available. A plain `http://`
origin will not register a service worker at all, and Caddy redirects port
80 to HTTPS for that reason.

The CA's keys live in the `caddy-data` volume. Never delete it: a new volume
means a new CA, and the new root has to be installed on every device again.
The root is valid for 10 years; Caddy renews the intermediate and leaf
certificates on its own.

Then, in the browser at `https://ledger.internal` (or `https://<LAN_IP>`):

1. Create the account (this is the one-time bootstrap — there is exactly one
   user in this system).
2. **Write the recovery code down on paper and store it off-site**, separately
   from the `age` private key. Losing both the master password and the
   recovery code makes the vault permanently unrecoverable — there is no
   password-reset flow, by design.

Schedule the nightly backup at 03:30, after the API's own billing and
obligation jobs at 03:00 have finished:

```bash
chmod +x docker/backup.sh
# cron runs as your user, which cannot create files in /var/log: without this
# the redirection fails and the backup never runs at all.
sudo install -o "$USER" -g "$USER" -m 640 /dev/null /var/log/ledger-hq-backup.log
crontab -e
# add:
30 3 * * * /path/to/ledger-hq/docker/backup.sh >> /var/log/ledger-hq-backup.log 2>&1
```

## Daily operation

- **Logs**: `docker compose logs -f api`, `docker compose logs -f web`, or
  `docker compose logs -f` for all three services. The API logs structured
  JSON (one line per request); the web container logs Caddy's access log.
  `docker compose logs --since 1h <service>` narrows to recent output.
- **Connection banner**: the web app shows an offline banner driven purely by
  the browser's own `navigator.onLine` state and the `online`/`offline`
  window events (`apps/web/src/shell/useOnlineStatus.ts`) — there is no
  periodic health check behind it. That means it reflects whether the
  device's network interface is up at all, not whether the server is
  actually reachable: a phone on mobile data, or on a Wi-Fi network other
  than the office's, will *not* show this banner, because the OS still
  considers itself online. If the app looks stuck (spinners, stale data)
  without the banner appearing, check first that the device is on the
  office network, then `docker compose ps` on the host for a crashed
  container. The banner appearing at
  all means the device itself has no network connection — a phone/Wi-Fi
  problem, not something to debug on the server.
- **Health report**: `GET /api/v1/system/health-report` (behind login) returns
  `{ lastBackup: { status, occurredAt } | null, consecutiveFailures: number }`.
  A `consecutiveFailures` count above 0, or a `lastBackup.occurredAt` older
  than a day, means the nightly cron job needs attention — check
  `/var/log/ledger-hq-backup.log` first.

## Update

Updates are deployed from tags, after the change is merged to `master`
with CI green and tagged there (`git tag v1.x.y && git push --tags`):

```bash
cd /path/to/ledger-hq
./docker/backup.sh                    # a backup before any change
git fetch --tags && git checkout v1.x.y
docker compose up -d --build
curl --cacert ledger-ca.crt https://ledger.internal/api/v1/health
```

Database migrations run automatically at API container startup
(`prisma migrate deploy`, wired into `docker/Dockerfile.api`'s `CMD`) — no
separate migration step is needed.

Three Phase 4a/4b migrations take an ACCESS EXCLUSIVE lock through a
backfill or a non-concurrent index build, not the quick, additive migrations
this update step is usually run with mid-day; schedule an update that
includes any of them for the maintenance window:

- `20260929171716_search_vectors` rewrites five tables — `Client`,
  `Platform`, `ObligationDefinition`, `ObligationInstance` and `Charge` — to
  add a generated, stored `searchVector` column and its own GIN index to
  each.
- `20260929200000_payment_allocation_created_at` adds `PaymentAllocation`'s
  `createdAt` column and backfills every existing row from its payment's
  `receivedOn`.
- `20260929210000_payment_allocation_append_only` replaces
  `PaymentAllocation`'s composite primary key with a surrogate `id`
  (backfilled for every existing row) and builds two new, non-concurrent
  indexes.

## Rollback

If an update causes a regression:

```bash
docker compose down
```

If the update also changed data in a way that needs undoing, restore the most
recent dump into the **real** `ledger_hq` database before bringing the stack
back up. This is destructive — it overwrites everything currently in
production with the dump's contents — so only run it when you mean to
discard everything written since that dump:

```bash
cd /path/to/ledger-hq
set -a && . ./.env && set +a

# 1. Decrypt the dump to restore.
age --decrypt -i /path/to/age-private-key.txt \
  -o /tmp/rollback-restore.dump \
  "${BACKUP_LOCAL_DIR}/ledger-hq-<timestamp>.dump.age"

# 2. Start only postgres so the api/web containers aren't serving against a
#    database mid-restore.
docker compose up -d postgres

# 3. THIS OVERWRITES PRODUCTION. Drop and recreate the database, then
#    restore into it.
docker compose exec -T postgres dropdb -U "${POSTGRES_USER}" "${POSTGRES_DB}"
docker compose exec -T postgres createdb -U "${POSTGRES_USER}" "${POSTGRES_DB}"
docker cp /tmp/rollback-restore.dump "$(docker compose ps -q postgres)":/tmp/rollback-restore.dump
docker compose exec -T postgres pg_restore -U "${POSTGRES_USER}" \
  -d "${POSTGRES_DB}" --no-owner /tmp/rollback-restore.dump

# 3b. Restore the matching attachment archive. The timestamp MUST be the
#     same one as the dump above: a dump and a file archive from different
#     nights leave rows whose files are missing, and files no row knows
#     about.
#
# This must not contradict step 2's own rule — only `postgres` runs during a
# restore. `docker compose up -d api` would start the real application
# against a database mid-restore, and if the regression this rollback exists
# to undo is what stops `api` staying up, that command leaves a crashed
# container behind, the following `docker compose exec` fails with
# "service … is not running", and the operator is stranded mid-restore with
# nothing documented past that point. `docker compose run --rm --no-deps`
# instead starts a throwaway container from the same image and the same
# `attachments-data` volume mount, overriding the image's own (possibly
# broken) CMD with a plain shell — nothing it runs depends on the
# application staying up, or on postgres being reachable. Streaming the
# decrypted bytes straight into its stdin also means the plaintext archive
# never touches this host's disk or any container's filesystem at all.
#
# `/var/lib/ledger-hq/attachments` is the volume's own mount point, not an
# ordinary directory: removing it (`rm -rf` on the path itself) fails with
# "Resource busy" after it has already deleted everything *inside* it —
# `tar -xf` then never runs because of the `&&`, leaving the volume empty
# and nothing restored. Clear its contents instead, with the mount point
# left standing.
age --decrypt -i /path/to/age-private-key.txt \
  "${BACKUP_LOCAL_DIR}/ledger-hq-<timestamp>.files.tar.age" \
  | docker compose run --rm --no-deps -T api \
      sh -c 'find /var/lib/ledger-hq/attachments -mindepth 1 -delete && tar -xf - -C /var/lib/ledger-hq'

# 4. Clean up the decrypted dump on both the host and inside the container —
#    it is plaintext and must not linger in either place.
rm -f /tmp/rollback-restore.dump
docker compose exec -T postgres rm -f /tmp/rollback-restore.dump
```

Then roll back the code and bring the whole stack up:

```bash
git checkout <previous tag>
docker compose up -d --build
```

## Restore drill (quarterly)

Run this against a throwaway database, never production, to prove the
backups are actually restorable:

```bash
cd /path/to/ledger-hq
set -a && . ./.env && set +a

# 1. Decrypt the most recent dump.
age --decrypt -i /path/to/age-private-key.txt \
  -o /tmp/restore-test.dump \
  "${BACKUP_LOCAL_DIR}/ledger-hq-<timestamp>.dump.age"

# 2. Restore into a throwaway database (not the running "ledger_hq" one).
docker compose exec -T postgres createdb -U "${POSTGRES_USER}" restore_drill
docker cp /tmp/restore-test.dump "$(docker compose ps -q postgres)":/tmp/restore-test.dump
docker compose exec -T postgres pg_restore -U "${POSTGRES_USER}" \
  -d restore_drill --no-owner /tmp/restore-test.dump

# 3. Compare row counts against production for a couple of tables that
#    change often, e.g.:
docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d restore_drill \
  -c 'SELECT count(*) FROM "Client";'
docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
  -c 'SELECT count(*) FROM "Client";'

# 3b. Reconcile the attachment rows against the files in the matching
#     archive, in both directions. Neither list should surprise you.
#
#     The file list MUST come from `ledger-hq-<timestamp>.files.tar.age` —
#     the SAME `<timestamp>` as step 1's dump — decrypted here on the host,
#     never from the live volume via the running `api` container. The live
#     volume reflects whatever has been uploaded or deleted on production
#     since the dump was taken, which proves nothing about the archive: an
#     archive that is empty, truncated or unreadable would still pass this
#     drill if the file list came from the live volume instead, which is
#     exactly the failure this drill exists to catch (design §4.3). It also
#     raises false alarms in both directions for anything uploaded or
#     deleted since the dump.
docker compose exec -T postgres psql -U "${POSTGRES_USER}" -d restore_drill -At \
  -c 'SELECT "obligationId" || $$/$$ || id FROM "ObligationAttachment"
      UNION ALL
      SELECT "clientId" || $$/$$ || id FROM "ActivityDocument"' | sort > /tmp/rows.txt

age --decrypt -i /path/to/age-private-key.txt \
  "${BACKUP_LOCAL_DIR}/ledger-hq-<timestamp>.files.tar.age" \
  | tar -tf - | grep -v '/$' | sed 's|^attachments/||' | sort > /tmp/files.txt

# On disk, not in the database: a failed upload, a stale restore, or a
# replaced or deleted activity document whose file could not be removed.
# Harmless — every read starts from a row — and safe to delete.
comm -13 /tmp/rows.txt /tmp/files.txt

# In the database, not on disk: the download answers
# `attachments.file_missing` (410) and the UI says so. These rows are NOT
# deleted: the row is the only remaining record of what the document was
# called, which is what you need to fetch it again from the portal.
comm -23 /tmp/rows.txt /tmp/files.txt

rm -f /tmp/rows.txt /tmp/files.txt

# 4. Drop the throwaway database.
docker compose exec -T postgres dropdb -U "${POSTGRES_USER}" restore_drill

# 5. Clean up the decrypted dump on both the host and inside the container —
#    it is plaintext and must not linger in either place.
rm -f /tmp/restore-test.dump
docker compose exec -T postgres rm -f /tmp/restore-test.dump
```

If the counts don't match (accounting for the time between the dump and the
comparison), the backup pipeline is broken — investigate before the next
scheduled backup runs, not after a real incident forces the issue.

The database also carries the `unaccent` extension and the
`portuguese_unaccent` text-search configuration that the search indexes
depend on (Phase 4b). `pg_dump` carries the configuration, so a restore into
a database where `unaccent` is installed needs no extra step — but restoring
where it is absent fails at the configuration, not at the first query. Check
for it the same way you check for `btree_gist`.

## Alternative: Tailscale instead of the LAN

The base `docker-compose.yml` on its own (no `COMPOSE_FILE` in `.env`)
publishes Caddy on `127.0.0.1:8080` only, plain HTTP, for a TLS-terminating
proxy on the same host. That is the original Tailscale setup from the
design specification (§11):

```bash
docker compose up -d --build
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status   # https://<machine>.<tailnet>.ts.net → 127.0.0.1:8080
```

It needs no CA on the devices (Tailscale's certificate is publicly
trusted), but every device needs the Tailscale client connected.

## What is stored where

| What | Where | Notes |
|---|---|---|
| Live database | `postgres-data` Docker volume, on this host | Mounted at `/var/lib/postgresql` (not `/var/lib/postgresql/data` — see `docker-compose.yml`'s comment on why). |
| Obligation attachments and activity documents | `attachments-data` Docker volume, on this host | Plaintext — see [`docs/security-model.md`](security-model.md). Backed up nightly as a second `age`-encrypted artifact sharing the dump's timestamp; restore the two together. |
| Nightly encrypted dumps | `${BACKUP_LOCAL_DIR}` on this host | Pruned after 30 days by `docker/backup.sh`. Encrypted with `age`; useless without the private key. |
| Offsite copy of dumps | `${BACKUP_REMOTE}` (an `rclone` remote) | Same encrypted files, copied off this host in case it is lost entirely. |
| `age` private key | **Paper only, stored off-site** | Never written to disk on this host or any backup target. Without it, no dump — local or offsite — can be decrypted. |
| Caddy's internal CA | `caddy-data` Docker volume, on this host (LAN deployment only) | Its root is installed on every device. Not in the nightly backup: if it is lost, a new CA is generated and the new root must be installed on every device again. |
| Vault recovery code | **Paper only, stored off-site**, separate from the `age` key | Generated at account bootstrap. Without it and without the master password, the vault's contents are permanently unrecoverable. |

The API creates `attachments-data`'s directories itself, owner-only
(`mkdir`/`mkdirSync` with mode `0700`) — but `mkdir` with a mode is a no-op
on a directory that already exists. Docker itself creates the volume's
mount point before the container's first write ever runs, so the very
first deploy (and any later one where the directory was touched by
something else in between) can leave it at whatever permissions Docker or
that other process gave it, never tightened to `0700` afterwards. After
bringing `api` up for the first time — and again after any operation that
recreates or touches the volume from outside the container — check it and
fix it by hand if it's wrong:

```bash
docker compose exec -T api sh -c 'stat -c "%a %U" /var/lib/ledger-hq/attachments'
# expect: 700 <the api process's user>
docker compose exec -T api chmod 700 /var/lib/ledger-hq/attachments
```
