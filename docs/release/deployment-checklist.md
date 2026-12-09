# ELEVN V1 Deployment Checklist

Concise pre-flight, execution, and post-deploy verification checklist for hosting ELEVN V1 on a single-node Node.js server (`Linux VPS / Container + Persistent Volume`). Detailed operational runbooks live in [deployment-and-operations.md](../deployment-and-operations.md).

---

## 1. Infrastructure & Persistence Verification

- [ ] Persistent writable disk volume attached for SQLite (`ELEVN_DB_PATH` outside ephemeral OS `/tmp` or container layer) + separate backup directory (`ELEVN_BACKUP_DIR`)
- [ ] Node.js `>= 20` LTS runtime confirmed (`v22.23.1` verified locally) with single persistent process manager (`systemd`, `pm2`, or Docker single-replica container; **never** multi-worker cluster mode against SQLite)
- [ ] TLS reverse proxy (`Caddy` or `Nginx`) configured for custom domain HTTPS (`443`) forwarding `X-Forwarded-Proto: https` & `Host` consistently

---

## 2. Environment & Secret Configuration (`.env`)

- [ ] Never commit real `.env`, `.elevn-auth-secret`, or `elevn.db` to source control; initialize from [.env.example](../../.env.example)
- [ ] `NODE_ENV=production` & `ELEVN_STRICT_ENV=true`
- [ ] `ELEVN_AUTH_SECRET` set to >= 32 cryptographically random bytes (`>= 64` hex chars) so Edge `src/middleware.ts` & Node share identical HMAC signing
- [ ] `ELEVN_FORCE_HTTPS_COOKIES=true` when serving publicly over HTTPS (`false` only for plain `localhost` testing)
- [ ] `ELEVN_DB_PATH=/var/lib/elevn/elevn.db`, `ELEVN_BACKUP_DIR=/var/backups/elevn`, `ELEVN_RATE_LIMIT_STORE=/var/lib/elevn/.elevn-rate-limit.json`
- [ ] Optional: `GROQ_API_KEY` set server-only (or omit cleanly to use deterministic fallback), `ELEVN_ALLOW_DEMO_MODE=false` recommended for real athlete servers
- [ ] Verify preflight cleanly: `npm run env:check:prod`

---

## 3. Pre-Deploy Backup & Migration Gate

- [ ] Run verified WAL online backup BEFORE pulling code/starting new build: `npm run backup:create`
- [ ] Verify integrity & checksum of snapshot: `npm run backup:verify`
- [ ] Validate codebase cleanly: `npm run ci` (when running in target env, run `npm audit --omit=dev` as well)
- [ ] Confirm existing live `elevn.db` integrity & foreign keys: `npm run db:verify`

---

## 4. Build, Startup & Post-Deploy Health Check

- [ ] Build reproducible bundle: `npm ci && npm run build`
- [ ] Start server cleanly (`npm run start`); startup triggers additive idempotent `initializeDatabase()` migrations and `60s` scheduler daemon via `src/instrumentation.ts`
- [ ] Verify `GET /api/health` returns `HTTP 200` with zero credential strings exposed
- [ ] Verify unauthenticated `GET /` redirects cleanly (`307 -> /login`) and `GET /api/goals` returns `401`
- [ ] Verify `/manifest.webmanifest`, `/sw.js` (`Cache-Control: no-store`), and `/offline` return `200`, and verify TLS cookies enforce `HttpOnly; Secure; SameSite=Lax`
