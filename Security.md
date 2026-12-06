# Security

Review of the application (December 2026): what was tested, what was found, what was fixed, and what is still open. Read this
before changing anything in `server.ts`, `pages.ts`, `security.ts`, `zipcheck.ts`, the upload path, or a view that prints user-supplied
text. The design summary is in [Architecture.md](Architecture.md) section 9; operating settings are in [Runbook.md](Runbook.md) and
[Deployment.md](Deployment.md).

## 1. What the app protects

Each client's sales, purchase rates and supplier names: commercially sensitive, and **one client must never see another's**. The
threats that matter: a customer reaching another company's data, a stranger taking over an account, an admin action triggered by a
malicious web page, a hostile upload exhausting the server, and public demo passwords left in production.

## 2. Findings and fixes

Each finding was **reproduced against a running copy before the fix and re-tested after**.

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | An empty production database seeded sample companies and **public demo logins** (`admin@demo.test` and others). | Critical in production | Production (`NODE_ENV=production`) never seeds. It starts empty; the first admin is created from `ADMIN_EMAIL` and `ADMIN_PASSWORD` (checked against the password rules) and the process refuses to start without them. `npm run reseed` refuses in production. |
| 2 | **CSRF bypass.** The CSRF check skipped *every* multipart request, so another site could submit a multipart form to any route (for example `/admin/users/:id/delete`) and it ran without a token. Confirmed: a user was deleted with no token. (`SameSite=Lax` cookies blunted it in practice.) | High | The check is skipped only for the two upload routes, whose handler checks the token after parsing. Comparison is constant-time. |
| 3 | **Stack trace leak and crash path.** A cookie with a bad `%` sequence threw inside the request and returned a stack trace. There was no error handler. | Medium | Cookie parsing never throws; a final error handler logs the detail on the server and shows a generic page. |
| 4 | **No Content-Security-Policy**, no HSTS, company pages cacheable by browsers and shared proxies. | Medium | CSP limited to this server plus the font and Chart.js hosts, `frame-ancestors 'none'`, `form-action 'self'`, `object-src 'none'`; HSTS in production; `Cache-Control: no-store` on everything except `/static`; Permissions-Policy and cross-origin isolation headers. |
| 5 | **Inline `onsubmit` handlers** built from data (`confirm('Remove <email>?')`). An apostrophe in a value would break out of the script string (stored XSS in the admin page), and inline handlers prevent a strict CSP. | Medium | Replaced by `data-confirm` attributes handled in `public/ui.js`. No inline scripts remain. |
| 6 | **Login throttle** counted per address only, in an unbounded in-memory map, and behind a proxy everyone shared one address. | Medium | Failures are counted per address (20) **and** per account (8) in 15 minutes, in a bounded map swept every 10 minutes; `TRUST_PROXY` makes the limiter see real addresses. Trade-off: someone can lock a known account for 15 minutes by failing deliberately. |
| 7 | **Hostile uploads (zip bomb).** An `.xlsx` is a zip: a 1.5 MB file inflating to 1.5 GB passed the "starts with PK" check. | Medium | `zipcheck.ts` reads the zip directory without unpacking: must contain `xl/workbook.xml`, at most 500 parts, 800 MB per part and 1.2 GB in total (300 MB for the in-memory reader). Also: a request over 800 MB in total is refused, at most 60 queued imports per company, uploads go to a private `0700` folder. Tested with a real bomb. |
| 8 | **Weak account handling**: 8-character minimum, bcrypt cost 10, no way for a user to change their password, emails case-sensitive on create. | Medium | Minimum 10 characters (maximum 72 bytes, bcrypt's real limit), no common or email-derived passwords, bcrypt cost 12 (older hashes upgrade on next login), **Your account** page to change the password (needs the current one; signs out other devices), emails stored lowercase. The last admin cannot be deleted. |
| 9 | **Message text came from the URL** (`/admin?msg=...`), so a crafted link could show a convincing fake notice. | Low | One-time messages are kept on the server per session (`flash` in `security.ts`); nothing is read from the query string. |
| 10 | Chart.js loaded from a CDN with no integrity check. | Low | Pinned version with a Subresource Integrity hash. |
| 11 | No record of who did what. | Low | One `AUDIT {json}` line to standard output for logins (success, failure, blocked), logouts, password changes, admin changes, uploads, clearance applies and rejected CSRF. Not a database table yet (Plan.md P0 6). |
| 12 | `uuid` (a dependency of exceljs) had an advisory. | Low | Pinned with `overrides` to a fixed release; export and import re-tested. |

Also hardened: the session cookie is `__Host-sid` (HTTPS only, this host only) in production, sessions are capped at 10 per user, expired
sessions are purged, slow-connection timeouts are set, and the request body limit is explicit.

## 3. Checked and found sound

- **SQL injection**: every query is parameterised; the only interpolated values are integers from our own code.
- **Tenant isolation**: a customer's company comes from the session; `/admin/*` returns 403 to customers; clearance batch keys are looked up inside the caller's company. A customer asking for `/admin/orgs/2` gets 403.
- **XSS in pages**: EJS escapes output everywhere; the only raw output is JSON in `application/json` script blocks with `<` escaped, and the shared page partials.
- **CSV and Excel exports**: cells starting `= + - @` are neutralised in CSV; Excel cells are written as plain strings.
- **Login timing**: unknown emails cost the same bcrypt comparison as known ones.
- **Static files**: only `public/`; no directory listing; the database and uploads are outside it.

## 4. Still open (known, accepted for now)

| Item | Why it matters | Plan |
|---|---|---|
| `npm audit`: 6 moderate advisories, all inside exceljs's archive and `glob` tooling | They concern a command-line `glob` feature and archive helpers that this app never calls on user input | Revisit when exceljs releases a fix; do not force-downgrade exceljs |
| Sessions, throttle and one-time messages live in the process | Fine for one process; needs a shared store before running two copies | Deployment.md section 4 |
| No audit **table** | The standard-output log needs collecting and keeping | Plan.md P0 6 |
| No password **reset** by email, no two-factor sign-in | Admin resets a forgotten password by creating a new user or (later) a reset action | Plan.md P0 5; consider Cloudflare Access in front |
| No automatic session timeout for idle users (8 hours fixed) | Shared computers | Optional |
| The Account link is hidden on narrow phone screens | A usability gap, not a risk | Fix with the next layout pass |
| Heavy pages compute on every view (2 to 5 seconds) | A logged-in user can tie the server up by refreshing | Per-company cache, Plan.md P1 |
| Client data is not encrypted at rest | The database file holds it in the clear | Use an encrypted disk on the host; protect backups |

## 5. Settings that matter in production

| Setting | Purpose |
|---|---|
| `NODE_ENV=production` | `Secure` and `__Host-` cookies, HSTS, no demo data |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Creates the first admin on an empty database. Remove the password afterwards. |
| `TRUST_PROXY=1` | Number of proxies in front (a tunnel or reverse proxy), so the login limiter sees each visitor |
| `DB_PATH` | Database file, on an encrypted, backed-up volume |
| `UPLOAD_DIR` | Optional: where uploads are staged (default: a private temporary folder) |

## 6. How to re-test

With a throwaway database (`DB_PATH=/tmp/x.db PORT=4080 node src/server.ts`):

1. A POST to `/admin/users/<id>/delete` with a multipart body and no `_csrf` must return 403.
2. `curl -H 'Cookie: sid=%E0%A4%A' localhost:4080/` must redirect to `/login`, never show a stack trace.
3. Response headers on `/login` include `Content-Security-Policy` and `Cache-Control: no-store`.
4. Nine wrong passwords for one email, then the right one, must return 429 for that account.
5. Upload a zip containing `xl/workbook.xml` that inflates past 1.2 GB (Python `zipfile`, 1,500 one-megabyte zero chunks): refused as "far larger than any Quanto report". A text file renamed `.xlsx`: refused as not a real Excel file.
6. With `NODE_ENV=production` and no `ADMIN_EMAIL`, the server must exit without creating any user.
7. Sign in as a customer and request `/admin` and `/admin/orgs/2`: both 403.

If you add a route, give it the guard (`requireLogin` plus `requireAdmin` or `customerOnly`), put the company lookup behind the session, keep
SQL parameterised, and never print user text with `<%-`.
