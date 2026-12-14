# Instructions for AI agents working on this repository

This is a cash-flow advisor for small and medium textile retailers in South India. A shop owner uploads one Quanto sales
report a month; the app tells them what to buy, in what price range and how much, and what to clear, allowing for festivals
and seasons. **Read the documents below before changing anything.** They record decisions that cost real effort to learn.

## 1. Read these first

| Document | Read it to learn | Read when |
|---|---|---|
| [Plan.md](Plan.md) | non-negotiable rules, how to verify a change, pitfalls, roadmap, decision log | **always, first** |
| [Architecture.md](Architecture.md) | stack and why, modules, engines, security, modes; generated route/constant tables | always |
| [DB-Schema.md](DB-Schema.md) | every table and column, write paths, invariants | before touching `src/db.ts`, `importer.ts`, or any SQL |
| [Data-Contract.md](Data-Contract.md) | exactly what the Quanto files contain and how each column is used | before touching `quanto.ts`/`importer.ts` or adding a file format |
| [Domain.md](Domain.md) | textile and South Indian retail terms, festival calendar meaning, how to word advice | before changing any recommendation or page text |
| [Evidence.md](Evidence.md) | what was tested, what held up, what failed, how to re-run | before changing an engine or adding a signal |
| [Runbook.md](Runbook.md) | run, import, back up, onboard a client, refresh the calendar, troubleshoot | when operating or deploying |
| [Security.md](Security.md) | threats, what was fixed and why, open items, production settings | before touching auth, uploads, headers, routes or exports |
| [Deployment.md](Deployment.md) | hosting plan and cost, production must-fixes, compressed backups, scaling steps | before deploying or changing production behaviour |
| [CHANGELOG.md](CHANGELOG.md) | generated history of commits | for context only; never edit |

## 2. The rules that matter most (full list in Plan.md section 2)

1. **TypeScript on Node, run directly. No Python in the product.** No `enum`/`namespace`; import with `.ts` suffixes.
2. **The monthly model**: each month a **sales report (one per calendar month) plus a stock report as at month end**. Together they show both ends of the flow (sold and bought). Sales alone still loads and works as a fallback, but cannot show what was bought, and the app says so.
3. **Honesty over polish**: never show what the data can't support; label estimates; say what is missing.
4. **Evidence before claims**: test a new signal walk-forward on real history before it drives a recommendation. Record it in `Evidence.md`.
5. **Tenant isolation**: every query is scoped by `org_id`; a customer's company comes from the session, never the URL.
6. **Client data never goes in git** (exports, databases, real names in examples). Sample data is generated and goes through the importer.
7. **Seasons follow events, not calendar weeks**; let each shop's own history measure an event's effect.

## 3. Everyday commands

```bash
npm install                 # also installs the git hook (see section 4)
npm start                   # http://localhost:3000, seeds two sample companies on first run
npm run reseed              # rebuild sample data
npm run typecheck           # must be clean
npm run docs:gen            # regenerate the generated parts of the docs
npm run docs:check          # what the commit hook runs
npm run backtest:season     # DB_PATH=... node scripts/backtest-season.ts <orgId> [region]
npm run backtest:tips       # DB_PATH=... node scripts/backtest-tips.ts <orgId>
npm run backtest:suppliers  # DB_PATH=... node scripts/backtest-suppliers.ts <orgId>
```

Sample logins (generated data only): `admin@demo.test` / `Admin#12345`; `owner@sharma.test` / `Owner#12345` (Tamil Nadu, sales and
stock); `owner@rangoli.test` / `Owner#12345` (Kerala, **sales only**: the monthly model).

## 4. Documentation is part of the change (and is partly automatic)

Docs rot when updating them is optional. Here is what is automatic, and what you must do.

**Automatic (a git `pre-commit` hook, installed by `npm install` through the `prepare` script; also
`git config core.hooksPath .githooks`):**
- Regenerates the **GENERATED blocks** (database columns and indexes in `DB-Schema.md`; source-file list, routes and tunable constants
  in `Architecture.md`) and `CHANGELOG.md`, and stages them. You never hand-edit those blocks.
- **Fails the commit** if: a generated block is stale; a relative link in a `.md` file is broken; a client-data file type
  (`.db`, `.xlsx`, `.xls`, `.csv`, `.rar`, `.zip`, ...) is staged; or a source file changed without a document that describes it (map below).
- Runs `npm run typecheck`.
- `CHANGELOG.md` is generated from `git log`, so the newest commit appears after the next commit.

**Manual (you), for every change that alters behaviour, data, a decision or a number someone might quote:**

| If you changed | Update |
|---|---|
| a table, column, index, or `SCHEMA_VERSION` | `DB-Schema.md` prose (the column tables regenerate) |
| how a Quanto file is read, rejected or loaded | `Data-Contract.md`, and `Architecture.md` section 6 if the pipeline changed |
| an engine (tips, clearance, buy plan, seasonality) or the calendar | `Architecture.md` section 7, and `Evidence.md` if its accuracy claim changed |
| any wording a shop owner sees, or a domain assumption | `Domain.md` |
| a route, permission or security behaviour | `Architecture.md` section 9; `Runbook.md` if operations change |
| a decision, a roadmap item, or something you learned the hard way | `Plan.md` (decision log, roadmap, pitfalls) |
| a test result or a quoted number | `Evidence.md`, **and every place that quotes it** (`grep` for the old figure) |

**If the hook blocks you**, it is telling you which document is missing from the commit. Update it and commit again. If the change
truly has no documentation impact (a typo, a rename), commit with `DOCS_SKIP=1 git commit ...` and say why in the commit message. Do
not use `--no-verify`, and do not weaken the hook to get a commit through.

**Adding a new generated block**: add `<!-- BEGIN GENERATED:name -->` and `<!-- END GENERATED:name -->` markers in the document, a
generator function in `scripts/docs.ts`, and a line in `build()`.

**Before you finish a session**: make sure `Plan.md` section 4 (what exists) and section 5 (roadmap) match reality: move finished
items out, add what you discovered. The next agent starts from those lists.

## 5. Working style

- **Build from first principles and from the shop owner's standpoint** (README, "How we build"): keep their flow lean, one upload a month; add no input or step unless it clearly pays for itself.
- Smallest change that does the job; follow the layering in `Architecture.md` section 4 (parse, load, compute, format).
- Tunable numbers live in named exports, not inline.
- Write shop-owner text in plain English: what to do, why, in one or two sentences, with the limit stated where there is one.
- Verify as described in `Plan.md` section 3 (fresh database, both customer modes and admin, cross-tenant request, real-scale data for
  anything touching reports or imports, desktop and phone width).
- When you find an earlier assumption was wrong, say so, fix it, and record why in `Plan.md` and `Evidence.md`.
- Commit or push only when asked. Never commit databases, exports, or `.claude/` contents other than `launch.json`.
