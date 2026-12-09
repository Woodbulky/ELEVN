# REPOSITORY TRANSFER & GIT PRESERVATION CHECKLIST (`Phase 52`)

> **Strict Preservation Rule:** Zero `git init`, `git commit`, `git push`, tags, resets, or file deletions were executed automatically during Prompt 50. Follow this checklist sequentially once the project owner approves Git creation and transfer to an independent review environment (e.g., ChatGPT Codex).

---

## 1. Classification of Files Currently in Workspace

| Category | Exact Workspace Files / Directories | GitHub Action? | Transfer to Codex Safely? |
|---|---|---|---|
| **Core Source Code & Config** | `src/`, `public/`, `tests/`, `scripts/`, `package.json`, `package-lock.json`, `next.config.ts`, `tsconfig.json`, `eslint.config.mjs`, `.github/workflows/ci.yml`, `.env.example`, `.gitignore` | **COMMIT** | **Yes** |
| **Canonical Documentation & Handover** | `README.md`, `AGENTS.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `PROJECT_STATUS.md`, `deploy.md`, `docs/` | **COMMIT** | **Yes** |
| **Secrets & Runtime Auth State** | `.env`, `.env.local`, `.elevn-auth-secret`, `.elevn-rate-limit.json` | **NEVER COMMIT** *(ignored by `.gitignore`)* | **No** — owner provides fresh env vars cleanly |
| **Live Databases & Backups** | `elevn.db`, `elevn.db-wal`, `elevn.db-shm`, `backups/` | **NEVER COMMIT** *(ignored by `.gitignore`)* | **No** — export private backup offline cleanly; let Codex generate disposable `npm run seed` / `os.tmpdir()` DBs |
| **Generated / Build / Cache Files** | `.next/`, `node_modules/`, `tsconfig.tsbuildinfo`, `next-env.d.ts` | **NEVER COMMIT** *(ignored by `.gitignore`)* | **No** (`npm ci && npm run build` regenerates cleanly) |
| **Owner Personal Folder to Review** | `chatgpt/` *(present in workspace root; NOT in `.gitignore`)* | **OWNER REVIEW BEFORE `git add .`** | Add `chatgpt/` to `.gitignore` or move outside workspace if private/notes |

---

## 2. Step-by-Step Safe Preservation & Handover Sequence

1. **Take an Offline Verified SQLite Snapshot Before Any Transfer/Git Command:**
   ```powershell
   node --import tsx src/scripts/backup-cli.ts create --category=pre-migration
   node --import tsx src/scripts/deploy-preflight.ts db-verify
   ```
   Store a copy of the verified backup ZIP/DB from `backups/` securely outside the repository directory.
2. **Verify Zero Secrets Prior to Git Initialization:**
   ```powershell
   node --import tsx src/scripts/deploy-preflight.ts secret-scan
   ```
   Confirm `{"ok": true, "findings": []}`.
3. **Initialize Git & Inspect Untracked List Before Staging (`Owner Approval Required`):**
   ```powershell
   git init -b main
   git status
   # Inspect EVERY line! Ensure .env, .env.local, .elevn-auth-secret, elevn.db*, backups/, chatgpt/ (if excluded) DO NOT appear!
   ```
4. **Recommended Initial Commit Grouping (Once Clean):**
   - Option A (Single verified V1+Phases 7–9 baseline): `git add .` -> inspect `git status` -> `git commit -m "chore: baseline ELEVN platform through Prompt 50 evaluation and handover"`.
   - Keep `package.json` `"version": "0.1.0"` and **avoid** tagging `v1.0.0` until `AUD-01..AUD-04` fixes pass; optional tag `v1.0.0-rc.1` may mark this milestone once pushed cleanly.
5. **What Owner Must Supply / Keep Separate When Opening Repo in Codex:**
   - Do **not** upload `elevn.db`, `.env`, `.env.local`, or `.elevn-auth-secret`.
   - Direct Codex straight to [START_HERE.md](START_HERE.md) and [CODEX_INDEPENDENT_AUDIT.md](CODEX_INDEPENDENT_AUDIT.md).
   - Optionally supply a temporary `GROQ_API_KEY` solely if testing live LLM phrasing (never commit it).
