# Contributing to ELEVN

Thank you for contributing to ELEVN. Because ELEVN handles longitudinal personal athlete telemetry, every code change must preserve mathematical rigor, data isolation, and solo-developer maintainability.

---

## 1. Local Workflow

1. **Inspect Before Coding:** Read [AGENTS.md](AGENTS.md) and the relevant domain doc in [docs/README.md](docs/README.md). Check existing services under `src/services/` and `src/engines/` so calculations are reused rather than duplicated.
2. **Environment & Data Safety:**
   - Never run destructive queries or seed commands that mutate your local `REAL` athlete records (`elevn.db`) unintentionally. Tests must always run against disposable `:memory:` or `os.tmpdir()` SQLite paths (`ELEVN_DB_PATH`).
   - Never hardcode or commit `.env`, `.env.local`, `GROQ_API_KEY`, or `ELEVN_AUTH_SECRET`.
3. **Code Standards:**
   - Strict TypeScript (`npm run typecheck`) — zero `any` types (`npm run lint` enforces repository-wide ESLint across `src/` and `tests/`).
   - Validate all user/request payloads cleanly with Zod schemas in `src/lib/validation/schemas.ts`.
   - Wrap REST route handlers in `withObservedApi`, enforce `resolveAuthenticatedApiScope(req)` + `parseJsonRequestBody(req)` (same-origin guard) on mutations, and use `runWriteTransaction` for multi-table SQLite writes.
   - Preserve all existing code comments unless updating behavior that renders them inaccurate.

---

## 2. Database Migration Rules

Schema definitions live in `src/lib/db/schema.ts`, and idempotent DDL/additive migrations live in `src/lib/db/init.ts`.

- Always add additive columns/tables safely inside `initializeDatabase(sqlite)` using existence guards (`hasColumn` / `CREATE TABLE IF NOT EXISTS`).
- Never drop tables or overwrite live rows inside automatic startup migrations (`runProtectedMigrationSync` creates a verified pre-migration SQLite snapshot whenever schema versions differ).
- Test migrations on a disposable database:
  ```powershell
  npm run db:migrate:test
  ```
- Verify live DB integrity read-only without mutating rows:
  ```powershell
  npm run db:verify
  ```

---

## 3. Testing Categories & Expectations

Every test file in `tests/*.test.ts` must appear cleanly in `package.json` under `test:unit`, `test:integration`, or `test:e2e`, AND in `test` (verified automatically by `tests/ci-cd-pipeline.test.ts`).

| Script | Scope |
|---|---|
| `npm run test:unit` | Pure engines, validation, analytics formulas, reporting math, baselines, evidence, UI/a11y/PWA static checks |
| `npm run test:integration` | Isolated SQLite migrations, auth/session cookies, ownership isolation, goals, triggers, queue, rate limiting, security, observability |
| `npm run test:e2e` | Multi-step isolated athlete workflow execution (`REAL` vs `DEMO` separation verification) |
| `npm run ci` | Runs all 10 verification gates (tsc, eslint, secret scan, strict env check, temp migration test, unit, integration, e2e, `db:verify`, `next build`) |

---

## 4. Documentation Maintenance Rule

Whenever you modify product flows, routes, database tables, environment variables, metric formulas, or security boundaries, update the corresponding single source of truth listed in [docs/README.md](docs/README.md) within the same change:

- Schema change -> [docs/database-schema.md](docs/database-schema.md)
- New/edited metric -> [docs/metric-dictionary.md](docs/metric-dictionary.md)
- Endpoint or Server Action -> [docs/api-design.md](docs/api-design.md)
- Feature / milestone completion -> [docs/project/feature-inventory.md](docs/project/feature-inventory.md) & [CHANGELOG.md](CHANGELOG.md)
- Architecture change -> [docs/architecture.md](docs/architecture.md) + ADR in [docs/decisions/README.md](docs/decisions/README.md)
