# Deployment

The cheapest sensible way to put this online for internal testing and early clients, and how it grows. **Nothing here is built yet**
(Plan.md P0 7b). Day-to-day operation is in [Runbook.md](Runbook.md); the architecture and why it is a single process is in
[Architecture.md](Architecture.md). Prices below are approximate and from memory: check them before buying.

## 1. Recommendation

**One small VM, the app in Docker, a Cloudflare Tunnel with Cloudflare Access in front, and nightly compressed backups to cheap
object storage.** About $5 to $12 a month.

Why one machine fits: the app is one process with one SQLite file and one synchronous connection, so it cannot run as two copies.
That is a fit for a single VM and a bad fit for managed containers or multiple instances.

### Sizing (measured on the first client: 18 months, about 718,000 sales lines and 113,000 lots)

| What | Measured |
|---|---|
| Database file | about 132 MB per large client (about 7 MB more per month) |
| Memory while importing a month | peak about 530 MB |
| Memory on the heaviest pages | peak about 560 MB |
| Page time on that client | 2 to 5 seconds (reports are computed on each view; no cache yet) |

So **2 GB of RAM is the floor, 4 GB is comfortable** for a few clients. A hundred such clients would be about 13 GB of database, which fits
on an ordinary disk.

### Where to host

| Option | About | Notes |
|---|---|---|
| Hetzner CX22 or CAX11 (4 GB) | €4 to 5 a month | Cheapest paid option. Nearest region to India is Singapore, so pages feel slightly slower. |
| DigitalOcean Bangalore or AWS Lightsail Mumbai (2 GB) | $10 to 12 a month | In-country latency. First choice if the testers are in India. |
| Oracle Cloud always-free ARM | $0 | Works, but free capacity is hard to get and idle instances can be reclaimed. Fine to try, not to rely on. |

Avoid a managed database (RDS, Cloud SQL) for now: it is where cost jumps, and the app does not need it.

### Getting it online

- **Cloudflare Tunnel plus Cloudflare Access**: no open inbound ports on the VM, free HTTPS, and only the email addresses you allow
  can even reach the login page. Right for internal testing.
- Run the app with `NODE_ENV=production` (cookies become `Secure`), behind the tunnel, under Docker with a restart policy, with the
  database and the backup folder on a mounted volume.

## 2. Must be done before anyone outside your own machine uses it

1. **No demo users in production.** An empty database currently seeds sample companies and logins with known passwords
   (`admin@demo.test` and the others; `seedIfEmpty` in `seed.ts`). Production must skip the seed and offer a first-admin setup instead.
2. **`NODE_ENV=production`** so session cookies are `Secure`.
3. **`app.set("trust proxy", 1)`** in `server.ts`, otherwise every visitor behind the tunnel shares one address and ten failed logins
   from anyone lock everyone out for 15 minutes (Runbook.md section 6).
4. **A Dockerfile**: Node 22.18 or newer (or 24), `npm ci --omit=dev`, run `node src/server.ts` (types are stripped natively, no build
   step), with `DB_PATH` on the mounted volume.
5. **A health-check route** (a cheap `SELECT 1`) for the process manager and the tunnel.
6. **Backups** (section 3).
7. **Real database migrations.** Today any schema change drops and rebuilds every table (`SCHEMA_VERSION`; Plan.md P0 1). A deploy that
   changes the schema would delete client data. Do not store a real client's data until this is done.
8. **Set a real session/config secret via the environment** and remove demo credentials from the start-up log (Plan.md P0 3 and 5).

## 3. Backups, and compression

A running SQLite file must not be copied with `cp`. Use a consistent copy, then compress it:

```bash
sqlite3 "$DB_PATH" "VACUUM INTO '/backups/cashflow-$(date +%F).db'"
zstd -19 -T0 --rm "/backups/cashflow-$(date +%F).db"
# then upload /backups/*.zst to R2 or B2 and delete old ones
```

Keep 7 daily and 4 weekly copies. Restoring is: stop the app, `zstd -d` the copy over the database file, start the app. **Test a restore
once** before relying on it.

### What compression gives (measured on the 132 MB database above)

| Method | Size | Ratio |
|---|---|---|
| gzip -6 | 27 MB | about 5× |
| zstd -3 | 25 MB | about 5× |
| zstd -19 | 18 MB | about 7× |

Where the 132 MB goes: sales lines 79 MB, their two indexes 34 MB, lots 14.5 MB and its indexes about 4 MB.

### Ways to keep storage down, in the order to try them

1. **Compress the backups** (above). Free, 5 to 7×.
2. **Compress the live disk.** `node:sqlite` has no compression extension, so the file itself cannot be compressed inside SQLite. If
   the VM's disk is ZFS or btrfs, turn on zstd compression for the volume: no code change, about 3 to 4× smaller, still fast.
3. **Check the indexes** (`sales_org_day`, `sales_org_barcode`: about 34 MB, a quarter of the file). Find which queries depend on each
   before dropping one. Do not drop on a guess.
4. **Do not archive the uploaded Excel files on the server.** The importer already deletes them after reading, so they cost nothing.
5. **Roll up old months** (older than 2 to 3 years): keep daily totals per lot and brand instead of every bill line, about 10× smaller.
   It changes what history the engines can read, so test it against Evidence.md's backtests first.

Not worth doing: compressing individual rows or columns inside SQLite. Whole-file zstd gets most of the gain with no complexity.

## 4. How it scales, in order of cost

1. **A bigger VM** (2 GB to 8 GB is a click). Covers roughly the first 10 to 20 small clients.
2. **Cache report results per company** (Plan.md P1). Pages take 2 to 5 seconds because they recompute on every view, and because the
   database connection is synchronous, one heavy page briefly blocks everyone else. This is the first thing that will hurt.
3. **Move imports and heavy reports to a worker process**, so uploads do not stall the web process.
4. **Postgres, or one SQLite file per company**, only when there are dozens of active clients or more than one server is needed for
   availability. Every query is already scoped by `org_id`, which keeps either move straightforward.

The interface is server-rendered and light: no separate front-end hosting. Cloudflare in front caches the static files for free.

## 5. Costs at a glance (internal testing)

| Item | About per month |
|---|---|
| VM, 2 to 4 GB | $5 to 12 |
| Cloudflare Tunnel and Access (small team) | $0 |
| Backups in R2 or B2 (a few GB, compressed) | under $1 |
| Domain (optional) | about $1 |
