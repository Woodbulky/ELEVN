# ELEVN — Complete Deployment Guide (GitHub, Render & Vercel)

> **Verified Stack:** Next.js `15.5.26` (`^15.1.0`), React `19`, TypeScript `5.7`, Node.js `22`, SQLite (`better-sqlite3` in WAL mode), Groq AI (`openai/gpt-oss-120b` optional), PWA (`public/sw.js`).  
> Every command, path, and environment variable below is verified directly against [package.json](package.json), [src/lib/env.ts](src/lib/env.ts), [.env.example](.env.example), [next.config.ts](next.config.ts), [src/instrumentation.ts](src/instrumentation.ts), and [.github/workflows/ci.yml](.github/workflows/ci.yml).

---

## Architecture Reality Check: Render vs. Vercel

Before deploying, understand how ELEVN stores data today so you do not accidentally lose athlete records or crash on a read-only filesystem:

| Platform | Persistent Real Athlete Data? | Why? (Verified From Source Code) | Recommended Use |
|---|---|---|---|
| **Render** (`Web Service` + **Persistent Disk**, `1` instance) | **Yes (Recommended)** | ELEVN uses file-backed SQLite ([src/lib/db/index.ts](src/lib/db/index.ts)), local JSON sliding-window rate limits (`.elevn-rate-limit.json`), local WAL `.backup()` files, and an in-process Node.js scheduler ([src/instrumentation.ts](src/instrumentation.ts)). A single persistent Node process on Render with a mounted SSD disk supports every V1 feature unchanged. | **Full V1 Production & Private/Demo Hosting** |
| **Render Free Tier** (no persistent disk) | **No (Ephemeral)** | Render Free tier has no persistent disk, spins down after inactivity, and wipes container files on deploy/restart. | Stateless **DEMO sandbox testing only** |
| **Vercel** (Serverless / Edge) | **No (Without DB & Rate-Limiter Rewrite)** | Vercel deployment bundles mount read-only (`/var/task`), throwing `SQLITE_CANTOPEN` / `EROFS` if `ELEVN_DB_PATH` is left at default `./elevn.db`. Even when pointed at `/tmp`, files wipe between serverless containers/deploys, background `setInterval` ticks do not survive reliably, and rate limits do not persist globally. | **Temporary UI / DEMO preview only** *(unless migrated to Postgres/Turso + Redis later)* |

---

## Part 1 — Complete Environment Variable Reference

Never commit real secrets (`.env`, `.env.local`, `.elevn-auth-secret`) to GitHub. Generate strong secrets locally in your terminal before configuring Render or Vercel:

```bash
# Generate ELEVN_AUTH_SECRET (>= 32 chars; command outputs 64 hex chars):
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Generate ELEVN_CRON_SECRET (>= 24 chars if using external cron):
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

### Every Environment Variable Supported by ELEVN (`src/lib/env.ts`)

| Variable | Required? | Allowed / Default Values | Exact Behavior Verified in Code |
|---|---|---|---|
| `NODE_ENV` | Managed by Next/host | `development` \| `test` \| `production` | Set automatically to `production` during `next build` and `next start`. |
| `ELEVN_AUTH_SECRET` | **YES in Prod** (`>= 32` chars) | 64-char random hex string (`AUTH_SECRET` also accepted as fallback alias) | Signs `elevn_session` `HttpOnly` HMAC cookies. **Must** be an env var in production so Edge [src/middleware.ts](src/middleware.ts) enforces cryptographic verification instead of falling back to disk `.elevn-auth-secret`. |
| `ELEVN_DB_PATH` | **YES in Prod** | Persistent host path, e.g. `/var/lib/elevn/elevn.db` *(Render)* or `/tmp/elevn.db` *(Vercel ephemeral only)* | Defaults to `./elevn.db` if omitted. Paths inside `src/`, `public/`, `.next/`, or `node_modules/` throw an error (`isForbiddenAppTreePath`). `:memory:` is rejected when `ELEVN_STRICT_ENV=true` in production. |
| `ELEVN_BACKUP_DIR` | **Recommended** | Persistent folder outside web root, e.g. `/var/lib/elevn/backups` | Defaults to `~/.elevn/backups` (Linux) or `%LOCALAPPDATA%\elevn\backups` (Windows). Must stay outside `src/`, `public/`, `.next/`, `node_modules/`. |
| `ELEVN_RATE_LIMIT_STORE` | **Recommended** | File path outside web root, e.g. `/var/lib/elevn/.elevn-rate-limit.json` | Defaults to `./.elevn-rate-limit.json`. Stores auth/API rate-limit windows ([src/lib/security/rate-limit.ts](src/lib/security/rate-limit.ts)). |
| `ELEVN_DEV_DB_PATH` | Optional safety guard | e.g. `./elevn.db` | Strict production env check fails if `ELEVN_DB_PATH` accidentally resolves to the same file as `ELEVN_DEV_DB_PATH`. |
| `ELEVN_FORCE_HTTPS_COOKIES` | **`true` on Render/Vercel** | `true` \| `false` (default behavior relies on `x-forwarded-proto=https`) | Sets `Secure` on cookies AND instructs [next.config.ts](next.config.ts) to emit `Strict-Transport-Security: max-age=31536000; includeSubDomains`. Leave `false` ONLY on `http://127.0.0.1` localhost. |
| `ELEVN_ALLOW_DEMO_MODE` | Optional | `true` \| `false` (default `true` unless `'false'`) | Set `false` in private real-athlete production to lock out the Demo sandbox toggle (`403`/rejection). Set `true` if hosting an interactive Demo showcase. |
| `ELEVN_STRICT_ENV` | **`true` on Render w/ Disk** | `true` \| `false` (default `false`) | Aborts server startup in [src/instrumentation.ts](src/instrumentation.ts) (`startup.env.invalid`) if secrets or writable disk directories fail validation. Leave `false` ONLY for ephemeral `/tmp` Vercel previews. |
| `ELEVN_CRON_SECRET` | Optional (`>= 24` chars) | 48-char random hex string | Shared secret checked in `x-cron-secret` header on `POST /api/intelligence/triggers` (`{"action": "cron_tick"}`). |
| `GROQ_API_KEY` | Optional | Your server-side Groq API key (`gsk_...`) | Powers `openai/gpt-oss-120b` narrative explanations in `/insights` and `/performance?view=reports`. Server-only (`connect-src 'self'` CSP). **If omitted or quota-limited, ELEVN works normally using deterministic grounded fallbacks.** |
| `ELEVN_LOG_LEVEL` | Optional | `DEBUG` \| `INFO` \| `WARN` \| `ERROR` \| `FATAL` (default `INFO` in prod) | Controls structured logger verbosity. |
| `ELEVN_LOG_FORMAT` | Optional | `json` \| `pretty` (default `json` in prod) | Structured JSON logs for cloud log drains (never logs secrets or session tokens). |
| `ELEVN_BACKUP_RETENTION_DAILY` | Optional | Positive int `1–3650` (default `14`) | Daily snapshot retention count. |
| `ELEVN_BACKUP_RETENTION_WEEKLY` | Optional | Positive int `1–3650` (default `8`) | Weekly snapshot retention count. |
| `ELEVN_BACKUP_RETENTION_MONTHLY` | Optional | Positive int `1–3650` (default `6`) | Monthly snapshot retention count. |
| `ELEVN_BACKUP_MIN_FREE_BYTES` | Optional | Non-negative number (default `10485760` = `10 MB`) | Aborts backup creation cleanly before disk exhaustion. |
| `ELEVN_AUTO_BACKUP_RETENTION` | Optional | `true` \| `false` | Enables automatic retention pruning (`>= 1` verified backup always preserved). |
| `NODE_VERSION` *(Host setting)* | **Recommended (`22`)** | `22` or `22.14.0` | Pins Node 22 LTS on Render (`package.json` uses Node `22` APIs and compiles `better-sqlite3` natively). |

---

## Part 2 — Step-by-Step: Verify & Push Everything to GitHub

Currently this workspace does **not** have Git initialized yet (`Test-Path '.git'` = `False`). Follow these exact steps from the workspace root (`c:\Academics\Engineering Design & Innovation\ELEVN\ELEVN - Mid-Sem`).

> **Windows PowerShell Note:** If PowerShell blocks `npm.ps1` with an execution policy error, run Node directly (`node ...`), use `cmd /c npm ...`, or switch terminal profile to **Command Prompt (`cmd`)** / **Git Bash**.

### Step 2.1 — Pre-Push Verification & Secret Hygiene Check

Run these checks locally **before** initializing or staging Git:

```powershell
# 1. Verify zero leaked secrets and verify .gitignore protects private files
node --import tsx src/scripts/deploy-preflight.ts secret-scan

# 2. Verify TypeScript & ESLint cleanly
node ./node_modules/typescript/bin/tsc --noEmit
node ./node_modules/eslint/bin/eslint.js src tests

# 3. Verify tests & production build cleanly (uses isolated temp DBs; preserves elevn.db)
node --import tsx src/scripts/deploy-preflight.ts db-verify
node ./node_modules/next/dist/bin/next build
```

All commands must exit `0` with `findings: []` from `secret-scan`.

### Step 2.2 — Confirm `.gitignore` Protects Private & Local Files

Verify [.gitignore](.gitignore) excludes all sensitive runtime files (`node_modules/`, `.next/`, `out/`, `*.db`, `*.db-wal`, `*.db-shm`, `backups/`, `.elevn-rate-limit.json*`, `.elevn-auth-secret*`, `.env`, `.env.local`, `logs/`, `*.log`, `*.tsbuildinfo`, `next-env.d.ts`).

If you have extra personal workspace folders you do **not** want pushed publicly (for example, check whether `chatgpt/` exists in your root directory and whether it belongs in source control), review or add them to `.gitignore` before staging!

### Step 2.3 — Initialize Git, Inspect Status, and Push to GitHub

1. Create a new **empty** repository on GitHub (e.g. `https://github.com/<your-username>/elevn.git`) — do **not** initialize with README/license on GitHub so there are no merge conflicts.
2. Run in PowerShell / Git Bash from the repository root:

```bash
# Initialize main branch (matches .github/workflows/ci.yml triggers on [main, master])
git init -b main

# CRITICAL CHECK: Inspect untracked files BEFORE staging!
# Confirm .env, .env.local, .elevn-auth-secret, .elevn-rate-limit.json, elevn.db*, backups/, node_modules/, .next/ DO NOT appear!
git status
```

3. If `git status` looks completely clean (no secrets, no `.env*`, no `*.db` files):

```bash
git add .
git status   # Double-check staged files one last time

git commit -m "chore: initial commit of ELEVN platform and documentation"

# Replace URL with your actual GitHub repository URL:
git remote add origin https://github.com/<your-username>/elevn.git
git push -u origin main
```

4. Open your repository on GitHub -> **Actions** tab: [.github/workflows/ci.yml](.github/workflows/ci.yml) triggers automatically on pushes to `main` and runs static checks, secret scan, disposable migration tests, full unit/integration/E2E suites, and a production Next.js build.

---

## Part 3 — Step-by-Step: Deploy on Render (Recommended Production Host)

Because ELEVN relies on **SQLite + local rate-limit state + WAL backups + an in-process scheduler**, Render's **Web Service with an attached Persistent Disk** runs ELEVN reliably with zero code changes.

### Important Render Prerequisites & Traps to Avoid

1. **Paid Starter (`$7/mo`+) + Persistent Disk Required for Real Data:** Render's Free tier **cannot** attach persistent disks and wipes your local container directory on every sleep/redeploy (erasing `elevn.db`). Only use Free tier for disposable `DEMO` evaluation.
2. **Do NOT Use `npm run start` Unmodified on Render!**
   Look at [package.json](package.json#L8): `"start": "node ./node_modules/next/dist/bin/next start -H 127.0.0.1"`. That `-H 127.0.0.1` binds loopback only! Render requires binding `0.0.0.0` on `$PORT` (default `10000`). Use the explicit `0.0.0.0` start command below instead.
3. **Keep Instance Count = `1` (Never Autoscale > 1 Instance):** SQLite WAL + `.elevn-rate-limit.json` support **one** active Node process at a time.
4. **Do NOT Put `env:check -- --strict` Inside Render's Build Command:** Render attaches Persistent Disks (`/var/lib/elevn`) at **runtime**, *not* during the Docker/build phase (`src/lib/env.ts` `checkFilesystem: true` would fail during build before the disk mounts). `next build` skips runtime startup hooks automatically (`NEXT_PHASE === 'phase-production-build'`).

### Step 3.1 — Create the Web Service in Render Dashboard

1. Sign in to [dashboard.render.com](https://dashboard.render.com) -> **New +** -> **Web Service**.
2. Connect your GitHub account and select your `elevn` repository (`Branch: main`).
3. Configure **Service Settings**:
   - **Runtime:** `Node`
   - **Region:** Pick closest to your users (e.g., `Singapore` or `Frankfurt` or `Oregon`)
   - **Build Command:**
     ```bash
     npm ci && npm run build
     ```
   - **Start Command (CRITICAL — binds `0.0.0.0` on Render's `$PORT`):**
     ```bash
     node ./node_modules/next/dist/bin/next start -H 0.0.0.0 -p ${PORT:-10000}
     ```
   - **Instance Type:** `Starter` *(or higher; Free lacks Persistent Disk)*
   - **Scaling / Instances:** Manual, strictly **`1`** instance.

### Step 3.2 — Attach the Persistent Disk

1. Scroll to **Disks** -> **Add Disk**:
   - **Name:** `elevn-data`
   - **Mount Path:** `/var/lib/elevn`
   - **Size (GB):** `2` GB *(or `5+` GB if hosting many backups across months)*

### Step 3.3 — Configure Environment Variables in Render

In Render **Environment** tab -> **Add Environment Variable** (or upload as bulk `.env`):

```env
NODE_VERSION=22
NODE_ENV=production
ELEVN_STRICT_ENV=true
ELEVN_FORCE_HTTPS_COOKIES=true
ELEVN_ALLOW_DEMO_MODE=false

# Generate a unique 64+ hex char secret — DO NOT use this placeholder:
ELEVN_AUTH_SECRET=<PASTE_YOUR_64_HEX_CHAR_SECRET_HERE>

# Optional (>= 24 chars) if calling /api/intelligence/triggers externally:
# ELEVN_CRON_SECRET=<PASTE_YOUR_48_HEX_CHAR_SECRET_HERE>

# Persistent Disk Paths (MUST match Render Disk Mount Path above):
ELEVN_DB_PATH=/var/lib/elevn/elevn.db
ELEVN_BACKUP_DIR=/var/lib/elevn/backups
ELEVN_RATE_LIMIT_STORE=/var/lib/elevn/.elevn-rate-limit.json

# Optional Retention & Logging:
ELEVN_BACKUP_RETENTION_DAILY=14
ELEVN_BACKUP_RETENTION_WEEKLY=8
ELEVN_BACKUP_RETENTION_MONTHLY=6
ELEVN_LOG_LEVEL=INFO
ELEVN_LOG_FORMAT=json

# Optional AI Narrative Key (leave unset if using deterministic offline summaries):
# GROQ_API_KEY=gsk_...
```

> **Note:** Set `ELEVN_ALLOW_DEMO_MODE=true` if deploying for an academic/EDI jury or portfolio demo so evaluators can switch cleanly to the pre-populated **DEMO Sandbox**. Set `ELEVN_ALLOW_DEMO_MODE=false` for private real-athlete use.

### Step 3.4 — Health Check & Deploy

1. Under **Settings** -> **Health Check Path**, set:
   ```text
   /api/health
   ```
2. Click **Deploy Web Service** (or **Manual Deploy -> Clear build cache & deploy** if changing Node version).
3. Watch Render deploy logs cleanly:
   - Native `better-sqlite3` compiles against Node `22`.
   - On server startup, [src/instrumentation.ts](src/instrumentation.ts) validates `/var/lib/elevn`, logs `startup.env.validated`, and starts the background intelligence scheduler cleanly.

### Step 3.5 — Optional: Seed Demo Data & Post-Deploy Smoke Check on Render

- **If `ELEVN_ALLOW_DEMO_MODE=true`:** First request initializes empty schema tables cleanly, and the `DEMO` Arjun Mehta sandbox stays empty until seeded! Open Render's **Shell** tab once after first deploy and run:
  ```bash
  npm run seed
  npm run db:verify
  ```
- **Verify Live URL Externally From Your Computer:**
  ```powershell
  node --import tsx src/scripts/deploy-preflight.ts post-deploy --url=https://<your-service>.onrender.com
  ```
  Confirm `/api/health` (`200`), `/login` (`200`), `/manifest.webmanifest` (`200`), `/sw.js` (`200`), and `/api/admin/backups` unauthenticated protection (`401`).
- **Important Password Recovery Caveat (`TD-03`):** ELEVN has no outbound SMTP email provider in V1 (`DEF-003`). Create/remember your password carefully on `/register`, or handle password reset tokens strictly via server admin workflow when needed.

---

## Part 3B — Render Free (demo) + Vercel Front Door

ELEVN is one Next.js app: its pages read SQLite on the server, so the UI cannot run on Vercel by itself.
In this setup **Render runs the whole app**, and a tiny Vercel project (`vercel-proxy/`, a single
`vercel.json` rewrite) forwards every request from `https://<project>.vercel.app` to Render.
Verified locally by simulating proxied requests: login redirects stay on the Vercel URL, register/login,
Server Actions and dashboard work through the front door, and forged origins are still rejected.

**Free-plan limits:** no persistent disk, so accounts and logged data reset on every redeploy, restart
or idle spin-down (~15 min). The demo dataset is re-created at every build. The first request after a
spin-down can take ~1 minute (and may time out once through Vercel; reload).

### Render (Web Service, Free)
- **Root Directory:** *(empty)* · **Runtime:** Node · **Branch:** `main`
- **Build Command:** `npm ci --include=dev && npm run build && npm run seed`
- **Start Command:** `node ./node_modules/next/dist/bin/next start -H 0.0.0.0 -p $PORT`
- **Health Check Path:** `/api/health`
- **Environment:**

```env
NODE_VERSION=22
ELEVN_AUTH_SECRET=<64 hex chars from: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))">
ELEVN_PUBLIC_URL=https://<your-vercel-project>.vercel.app
ELEVN_FORCE_HTTPS_COOKIES=true
ELEVN_ALLOW_DEMO_MODE=true
ELEVN_STRICT_ENV=false
ELEVN_LOG_LEVEL=INFO
# Optional: GROQ_API_KEY=gsk_...
# Optional admin account, re-created at every start (Free plan wipes data):
# ELEVN_ADMIN_EMAIL=you@example.com
# ELEVN_ADMIN_PASSWORD=<strong password: 8+ chars, letters and numbers>
```

Do not set `NODE_ENV` (Next sets it; `NODE_ENV=production` at install time would skip the dev
dependencies the build needs). Leave `ELEVN_DB_PATH` unset: the database is `./elevn.db`, created and
seeded during the build.

### Vercel (Project, Hobby)
1. Edit `vercel-proxy/vercel.json` so `destination` is your real Render URL, commit and push.
2. Vercel → **Add New → Project** → import the repo → **Root Directory:** `vercel-proxy`,
   **Framework Preset:** `Other`, no build or output settings, no environment variables → **Deploy**.
3. If the Vercel URL differs from `ELEVN_PUBLIC_URL` on Render, update it there and redeploy Render.

---

## Part 4 — Step-by-Step: Deploy on Vercel *(Ephemeral Demo / Preview Caveats Only)*

> **CRITICAL ARCHITECTURAL WARNING FOR VERCEL:**
> Deploying ELEVN **as-is** to Vercel is **NOT safe for real athlete accounts or saved training/match history**.
> 1. **Read-Only Root Filesystem:** Serverless functions cannot write `./elevn.db` inside `/var/task`; leaving `ELEVN_DB_PATH` unset causes an immediate crash (`EROFS: read-only file system` / `SQLITE_CANTOPEN`).
> 2. **Ephemeral `/tmp` Per Lambda:** Setting `ELEVN_DB_PATH=/tmp/elevn.db` avoids startup crashes, **but Vercel spins up multiple ephemeral `/tmp` instances and wipes `/tmp` on redeploys/cold starts** — causing registered accounts, logins, matches, and backups to disappear unpredictably across requests!
> 3. **Scheduler & Rate Limiters:** `setInterval` inside [src/instrumentation.ts](src/instrumentation.ts) stops whenever a lambda freezes, `.elevn-rate-limit.json` resets per container, AND note that native Vercel Crons send `GET` requests while ELEVN's `/api/intelligence/triggers` cron endpoint expects **`POST`** with header `x-cron-secret: $ELEVN_CRON_SECRET`.
>
> **Use Vercel ONLY if you explicitly want an ephemeral clickable UI preview**, or migrate storage first (see Section 4.4 below).

### Step 4.1 — Configure Vercel Project Settings

1. Go to [vercel.com/new](https://vercel.com/new) -> **Import Git Repository** -> choose your GitHub `elevn` repo.
2. Set **Project Settings**:
   - **Framework Preset:** `Next.js`
   - **Root Directory:** `./`
   - **Node.js Version** *(Settings -> General)*: **`22.x`**
   - **Install Command:** `npm ci`
   - **Build Command:** `npm run build`
   - **Output Directory:** *(Leave default `.next`)*

### Step 4.2 — Required Ephemeral Env Vars on Vercel

In Vercel **Settings -> Environment Variables** (select **Production** and **Preview**):

```env
ELEVN_AUTH_SECRET=<PASTE_YOUR_64_HEX_CHAR_SECRET_HERE>
ELEVN_FORCE_HTTPS_COOKIES=true
ELEVN_STRICT_ENV=false
ELEVN_ALLOW_DEMO_MODE=true

# REQUIRED workaround on Vercel so better-sqlite3 does not hit read-only /var/task:
ELEVN_DB_PATH=/tmp/elevn.db
ELEVN_BACKUP_DIR=/tmp/elevn-backups
ELEVN_RATE_LIMIT_STORE=/tmp/.elevn-rate-limit.json

# Optional AI phrasing key:
# GROQ_API_KEY=gsk_...
```

> **Why `ELEVN_STRICT_ENV=false` on Vercel?** Because `/tmp/elevn-backups` or `/tmp` containers recreate lazily across cold lambdas, strict startup checks on missing parent backup folders or `:memory:` checks are relaxed (`checkFilesystem` won't kill ephemeral cold boots if directories are created lazily). Never enable `ELEVN_STRICT_ENV=true` with ephemeral `/tmp` paths expecting permanent storage.

### Step 4.3 — Deploy & Verify What Happens on Vercel

1. Click **Deploy**. Watch **Build Logs** to confirm `better-sqlite3` native `.node` binary bundles cleanly for Linux (`next.config.ts` already sets `serverExternalPackages: ["better-sqlite3"]`).
2. Visit `https://<your-project>.vercel.app/api/health` (note: cold starts initialize empty 26 tables inside that instance's `/tmp/elevn.db`).
3. If using the Demo sandbox (`Arjun Mehta`), remember an empty fresh `/tmp/elevn.db` has **0 pre-seeded DEMO rows** because `npm run seed` didn't run on that ephemeral container's `/tmp`.

### Step 4.4 — What Would Make Vercel True Production-Ready Later (`V2 Roadmap`)

If you decide later to migrate ELEVN away from local disk to run permanently on Vercel serverless:
1. Replace local `better-sqlite3` (`src/lib/db/index.ts`) with a managed remote database (**Turso / libSQL** or **Neon / Supabase PostgreSQL** via `drizzle-orm`).
2. Replace `.elevn-rate-limit.json` (`src/lib/security/rate-limit.ts`) with **Upstash Redis**.
3. Replace local file backups (`src/services/backup/*`) with managed DB snapshots or **S3 / R2 / Vercel Blob**.
4. Add a `GET` wrapper or use **QStash / GitHub Actions scheduled workflow** calling `POST https://<url>/api/intelligence/triggers` with header `x-cron-secret` instead of in-process `setInterval`.

---

## Part 5 — Ongoing Operations, Releases & Quick Troubleshooting

### Updating a Deployed App Safely
1. **Before pushing code updates to Render:** Trigger or verify a backup inside `/profile` (`Data Protection & Backups`) or Run `npm run backup:create -- --category=pre-migration` in Render Shell.
2. If you changed any files inside `public/icons/`, `public/manifest.webmanifest`, `src/app/offline/`, or static styles/assets, increment `SW_VERSION` inside [public/sw.js](public/sw.js#L1) (`const SW_VERSION = '...'`) so existing PWA browsers purge old `elevn-static-*` caches immediately!
3. Commit and `git push origin main`:
   - GitHub Actions runs `.github/workflows/ci.yml`.
   - Render auto-deploys cleanly on green `main` commits while keeping `/var/lib/elevn/elevn.db` preserved on Persistent Disk!
4. Run post-deploy smoke test:
   ```bash
   node --import tsx src/scripts/deploy-preflight.ts post-deploy --url=https://<your-domain>
   ```

### Common Deployment Errors & Exact Fixes

| Error / Symptom | Exact Root Cause | Fix |
|---|---|---|
| Render build succeeds, then **deploy times out / Port scan failed** | Start Command used `npm run start`, which runs `next start -H 127.0.0.1` (`package.json:8`) | Change Render Start Command to `node ./node_modules/next/dist/bin/next start -H 0.0.0.0 -p ${PORT:-10000}`. |
| `EROFS: read-only file system` or `SQLITE_CANTOPEN` on Vercel | `ELEVN_DB_PATH` unset, defaulting to read-only `/var/task/elevn.db` | Set `ELEVN_DB_PATH=/tmp/elevn.db`, `ELEVN_BACKUP_DIR=/tmp/elevn-backups`, `ELEVN_RATE_LIMIT_STORE=/tmp/.elevn-rate-limit.json` (ephemeral preview) — or host on **Render w/ Disk**. |
| `startup.env.invalid: Database storage directory is unavailable` on Render | Either Persistent Disk isn't mounted at `/var/lib/elevn`, or `env:check --strict` ran during Render **Build** phase | Verify Render Disk **Mount Path** matches `ELEVN_DB_PATH` parent dir (`/var/lib/elevn`), and keep `Build Command` strictly `npm ci && npm run build`. |
| Users randomly logged out across Edge/Node restarts | `ELEVN_AUTH_SECRET` omitted (or `< 32` chars), causing random fallback or Edge delegate mismatch | Set an explicit 64-hex-char `ELEVN_AUTH_SECRET` env var in host settings. |
| Session cookies rejected / login loops on custom HTTPS URL | `ELEVN_FORCE_HTTPS_COOKIES` set `true` over plain HTTP `localhost`, or reverse proxy missing `X-Forwarded-Proto` | Set `ELEVN_FORCE_HTTPS_COOKIES=true` ONLY behind valid HTTPS (`Render` & `Vercel` default TLS domains), `false` on `http://127.0.0.1`. |
| Password reset token (`DEF-003`) never arrives in inbox | V1 stores hashed reset tokens in SQLite (`password_reset_tokens`) with **no SMTP email provider wired yet** | Expected V1 design (`TD-03`); integrate SMTP/Resend inside `requestPasswordReset()` before public self-service multi-user signup. |
