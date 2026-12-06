# Instructions for AI coding agents

The instructions for this repository are in **[CLAUDE.md](CLAUDE.md)**. Read it first, then the documents it lists
(Plan.md, Architecture.md, DB-Schema.md, Data-Contract.md, Domain.md, Evidence.md, Runbook.md).

Two things to know before you start:

1. The product is TypeScript on Node, run directly, with **no Python** and no build step. `npm install` also installs a git
   hook that regenerates parts of the documentation and blocks commits that leave the docs behind (details in CLAUDE.md, section 4).
2. Client data (Excel exports, databases) must never be committed.
