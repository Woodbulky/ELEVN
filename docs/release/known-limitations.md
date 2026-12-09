# ELEVN V1 Known Limitations & Release Boundaries

Honest record of architectural boundaries, missing V1 capabilities, and unresolved items verified directly from Prompts 38–40.

---

## 1. Security & Hosting Prerequisites (Required for Public Multi-User Launch)

1. **No Automated Email Transport for Password Recovery (`DEF-003` / `TD-03`):** `/api/auth/recover` hashes and stores 15-minute single-use tokens safely in `password_reset_tokens` without sending emails or leaking tokens in logs/JSON. Public unattended recovery requires an `SMTP` / transactional email provider.
2. **Public HTTPS & Native Device PWA Installs (`DEF-005` / `TD-07`):** Service worker caching isolation and `/offline` fallback are verified on `http://127.0.0.1` headless Chrome. HTTPS TLS termination (`ELEVN_FORCE_HTTPS_COOKIES=true` over TLS proxy) and physical iOS/Android standalone installation prompts remain unverified until hosted behind a real domain.
3. **Repository VCS & Remote CI (`DEF-004` / `TD-01`):** `.github/workflows/ci.yml` and `npm run ci` exist cleanly, but `.git` is not initialized in the workspace directory, preventing live GitHub Actions execution on PR/push until initialized cleanly.
4. **Offline Sandbox `npm audit` Unverified:** Registry security audit could not reach `registry.npmjs.org` (`403 Forbidden`) inside the offline sandbox and should be run on an internet-connected release environment (`npm audit --omit=dev`).

---

## 2. Architecture & Scalability Constraints

1. **Single-Node SQLite Persistence (`TD-02`):** Requires a single persistent Node.js server process backed by persistent writable storage (`elevn.db`, WAL sidecars, `.elevn-rate-limit.json`, `setInterval` scheduler). Incompatible with stateless/ephemeral serverless functions or multi-instance horizontal containers without PostgreSQL/Redis migration.
2. **Offline Groq Fallback Behavior:** Conversational `/insights` and `/performance/summary` preserve core functionality deterministically without `GROQ_API_KEY` or network access; live Groq phrasing (`openai/gpt-oss-120b`) operates only when outbound HTTPS to Groq succeeds cleanly.

---

## 3. Analytics & Telemetry Boundaries

1. **Legacy `calculatePeriodLoad` Date Span (`DEF-001` / `TD-05`):** Legacy helper in `src/engines/training-load.ts` evaluates `d >= ref - days` (`8` inclusive dates for `days=7`, yielding `600 AU` instead of `300 AU` on boundary test `ACC-04`), and `src/engines/cricket-metrics.ts` checks title-case `'Not Out'` (`DEF-006`). Canonical `/performance` reports (`src/services/reporting/performance.ts`) already enforce exact `N`-day boundaries (`shift(date, 1 - days)`). Legacy alignment is intentionally deferred until owner approval.
2. **Unavailable Granular Metrics (`DEF-007` / `TD-06`):** Scorecards store innings/spell aggregates rather than delivery-by-delivery ball timelines (no dot-ball % or conceded boundary %), profile body weight is snapshot-only (`athletes.weight_kg`), and wearable physiological fields exist only as optional manual/import columns (`integration_connections` has zero active sync adapters).
3. **Sample Size Gates:** Exploratory bivariate relationships (`Pearson r` / `Spearman rho` / OLS) require at least `5` valid paired observations inside matching context cohorts and never establish causation or medical/injury predictions.
