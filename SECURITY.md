# Security Policy & Architecture Summary

For full technical details, see [docs/security-architecture.md](docs/security-architecture.md).

---

## Implemented Controls

- **Password Authentication (`src/lib/auth/crypto.ts`):** Per-user 16-byte CSPRNG salt + `crypto.scryptSync` (`N=16384, r=8, p=1`, 64-byte digest), constant-time `timingSafeEqual`, and dummy scrypt verification on unknown emails to prevent timing enumeration.
- **Session Lifecycle (`src/lib/auth/session.ts` & `src/middleware.ts`):**
  - Cookie `elevn_session` (`7`-day TTL) carries `<token>.<expiresAtMs>.<hmacSha256>`, signed with `ELEVN_AUTH_SECRET` (`>= 32` chars).
  - Server-side `user_sessions` SQLite table stores SHA-256 `token_hash` enabling server-side invalidation on logout, password change (`revokeAllSessions`), and reset (`passwordResetTokens`, 15-min TTL).
  - HttpOnly cookies with `SameSite=Lax`, and automatic `Secure` attribute when `ELEVN_FORCE_HTTPS_COOKIES=true` or behind `X-Forwarded-Proto: https`.
- **Ownership & Dataset Isolation (`src/lib/environment.ts`, `src/lib/auth/api-scope.ts`):** Every API/Action derives scope exclusively from authenticated session state, rejects `TEST`/`UNKNOWN` analytics queries (`HTTP 403`), and isolates `DEMO` when `ELEVN_ALLOW_DEMO_MODE=false`.
- **CSRF & Request Guards (`src/lib/security/http-guards.ts`):** `verifySameOriginMutation` rejects `Sec-Fetch-Site: cross-site`, `Origin: null`, and mismatched `Origin`/`Referer` headers on mutating endpoints.
- **Persistent Rate Limiting (`src/lib/security/rate-limit.ts`):** Sliding-window file-backed rate limits across auth (`15 / 5m`), AI chat (`30 / 5m`), recommendations (`25 / 5m`), triggers (`30 / 5m`), exports (`20 / 5m`), backup admin (`20 / 5m`), and onboarding (`60 / 5m`).
- **HTTP Headers & CSP (`next.config.ts`):** Disables `X-Powered-By`, enforces `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, restrictive `Content-Security-Policy` (`unsafe-eval` stripped in production, `connect-src 'self'`), and conditional `Strict-Transport-Security`.
- **PWA Cache Safety (`public/sw.js`):** Pre-caches strictly unauthenticated public shell/icons; private authenticated routes and `/api/*` bypass service worker caching (`Cache-Control: private, no-store`).
- **Error & Log Redaction (`src/lib/errors/logger.ts`):** Strips Groq API keys (`gsk_*`), bearer tokens, emails, and passwords from logs and sanitizes error responses in production.

---

## Environment Readiness Assessment

| Environment Tier | Readiness Status | Explanation & Prerequisites |
|---|---|---|
| **Local Development (`http://127.0.0.1:3000`)** | **Ready** | Loopback bound, local SQLite storage, automated log redaction & secret-free `.env.example`. |
| **Controlled Testing / Private Staging** | **Ready** | Verified 170+ tests including priority security suites (`security-priority1..3`), strict env validation, and CI checks. |
| **Public Internet Production Launch** | **Conditional (Host Setup Required)** | Requires setting `ELEVN_AUTH_SECRET` (>= 32 chars env var), `ELEVN_FORCE_HTTPS_COOKIES=true`, `ELEVN_STRICT_ENV=true`, `ELEVN_ALLOW_DEMO_MODE=false`, reverse-proxy TLS termination (HTTPS), persistent off-tree disk volume (`ELEVN_DB_PATH` & `ELEVN_BACKUP_DIR`), and recognizing local password-reset tokens return/display locally since no transactional email provider is wired yet. |

---

## Reporting a Security Issue

Never commit credentials, `.env`, `.elevn-auth-secret`, or live database snapshots. Rotate compromised keys (`ELEVN_AUTH_SECRET`, `GROQ_API_KEY`, `ELEVN_CRON_SECRET`) immediately and invalidate active sessions in `user_sessions`.
