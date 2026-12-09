# ELEVN — Security Architecture & Controls

---

## 1. Authentication & Authorization Flow

```mermaid
sequenceDiagram
    participant U as Athlete Browser
    participant MW as Edge Middleware (middleware.ts)
    participant AUTH as Auth Service (auth/service.ts & crypto.ts)
    participant DB as SQLite (users, user_sessions)

    U->>AUTH: POST /api/auth/register or /api/auth/login
    AUTH->>AUTH: scryptSync(password, salt, 64) + timingSafeEqual
    AUTH->>DB: INSERT user_sessions (SHA-256 token_hash, expiresAt 7d)
    AUTH-->>U: Set-Cookie elevn_session=token.exp.hmac (HttpOnly, SameSite=Lax, conditional Secure)

    U->>MW: GET /performance or /api/goals (with cookie)
    MW->>MW: Verify token regex + exp > now + WebCrypto HMAC (if ELEVN_AUTH_SECRET >= 32 in env)
    MW->>AUTH: Forward request with X-Correlation-Id header
    AUTH->>DB: resolveAuthenticatedSession -> verify active user_sessions (revokedAt IS NULL)
    AUTH-->>U: Scoped response bound to (athleteId, REAL/DEMO) or 401/307 /login
```

---

## 2. Implemented Security Controls Reference

| Control Domain | Implementation (`src/`) | Verified Behavior |
|---|---|---|
| **Password Hashing** | `src/lib/auth/crypto.ts` (`hashPassword`, `verifyPassword`, `runDummyPasswordCheck`) | 16-byte CSPRNG salt + `scryptSync` (`N=16384, r=8, p=1`, `64` bytes). Constant-time comparison + dummy scrypt on unknown emails. |
| **Session Management & Invalidation** | `src/lib/auth/constants.ts`, `src/lib/auth/session.ts`, `user_sessions` table | `7`-day `elevn_session` (`HttpOnly`, `SameSite=Lax`, `Secure` when `ELEVN_FORCE_HTTPS_COOKIES=true` or `X-Forwarded-Proto: https`). Stateful SHA-256 hash lookup supports immediate revocation on logout, password change, or token reset (`15`-min `passwordResetTokens`). |
| **Secret Management** | `src/lib/env.ts`, `src/lib/auth/crypto.ts` | Prefers `ELEVN_AUTH_SECRET` (`>= 32` chars; `AUTH_SECRET` accepted alias). Falls back locally to `.elevn-auth-secret` (`0600`) in dev; strict env validation (`ELEVN_STRICT_ENV=true` / CI `--strict`) rejects missing env secrets in production. `.gitignore` excludes `.env`, `.env.local`, `.elevn-auth-secret*`. |
| **Authorization & Ownership** | `src/lib/environment.ts`, `src/lib/auth/api-scope.ts`, `requireAdminFromRequest` | Derives `athleteId` strictly from verified session user; `TEST`/`UNKNOWN` analytics queries blocked (`403`); backups (`/api/admin/backups/*`) require `role === 'admin'`; cross-athlete reads/writes blocked cleanly. |
| **Input Validation & Bounds** | `src/lib/validation/schemas.ts`, `src/lib/navigation/safe-return.ts` | Strict Zod validation on every form/API input, `.0–.5` base-6 overs enforcement, and safe relative `returnTo` checking preventing open redirects. |
| **CSRF / Origin Protection** | `src/lib/security/http-guards.ts` (`verifySameOriginMutation`, `parseJsonRequestBody`) | Rejects `Sec-Fetch-Site: cross-site`, `Origin: null`, origin/referer mismatches (`403`), non-JSON MIME (`415`), and oversized payloads (`413`). |
| **Persistent Rate Limiting** | `src/lib/security/rate-limit.ts` | File-backed sliding-window buckets (`auth: 15/5m`, `chat: 30/5m`, `recommendation: 25/5m`, `trigger: 30/5m`, `exportData: 20/5m`, `backupAdmin: 20/5m`, `onboarding: 60/5m`). |
| **HTTP Headers & CSP** | `next.config.ts` | Strips `X-Powered-By`; enforces `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, restricted `Permissions-Policy`, CSP (`connect-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, strips `'unsafe-eval'` in prod), HSTS when HTTPS enforced. |
| **Log & Error Redaction** | `src/lib/errors/logger.ts`, `src/lib/errors/normalize.ts` | Redacts `gsk_*` keys, JWT/bearer tokens, secret params, and passwords; maps internal DB/server failures in production without returning SQL/stack traces to clients. |
| **PWA Cache Security** | `public/sw.js` | Caches strictly public unauthenticated shell/assets (`PRECACHE_PUBLIC_URLS`, `/icons/*`). Never caches HTML routes containing authenticated athlete state or `/api/*` (`Cache-Control: private, no-store`). |

---

## 3. Environment Safety Classification & Deployment Boundaries

| Tier | Classification | Current Verification & Operational Caveats |
|---|---|---|
| **Local Development (`127.0.0.1`)** | **Safe & Verified** | Runs cleanly with file fallback `.elevn-auth-secret`, `ELEVN_ALLOW_DEMO_MODE=true`, HTTP cookies over loopback. |
| **Controlled Team/Staging Testing** | **Ready** | Verified via `security-priority1..3.test.ts`, `deployment-readiness.test.ts`, and `comprehensive-crud-isolation.test.ts`. Set unique `ELEVN_AUTH_SECRET`, `ELEVN_DB_PATH`, and `ELEVN_BACKUP_DIR`. |
| **Public Production Deployment** | **Requires Host Configuration & Acknowledged Trade-offs** | Must configure TLS termination + `ELEVN_FORCE_HTTPS_COOKIES=true` + `ELEVN_STRICT_ENV=true` + `ELEVN_ALLOW_DEMO_MODE=false` + persistent volume outside code directory. Known limitations: (1) Password recovery displays/returns reset tokens cleanly for local reset rather than sending transactional email (SMTP not integrated yet); (2) Single-process file rate-limiter & Edge middleware need `ELEVN_AUTH_SECRET` set in env (not `.elevn-auth-secret`) for full Edge HMAC signature verification. |
