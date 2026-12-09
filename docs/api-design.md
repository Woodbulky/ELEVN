# ELEVN — REST API & Server Actions Reference

> **Verified Surface Area:** **`27` REST API routes (`/api/*`)**, **`1` CSV export handler (`/performance/export`)**, and **`14` Server Action modules (`90` exported async actions in `src/actions/*.ts`, `73` documented core table entries below)**.  
> **Observability & Safety:** Route handlers wrap responses in `withObservedApi(...)` (`X-Correlation-Id` header), set `Cache-Control: no-store` / `private, no-store`, enforce `resolveAuthenticatedApiScope` (`401` unauthenticated, `403` on `TEST`/`UNKNOWN`), and validate mutations with `parseJsonRequestBody` (`verifySameOriginMutation`) + Zod schemas (`src/lib/validation/schemas.ts`).

---

## 1. Standard Authentication, Rate-Limiting & Error Contracts

| Guard / HTTP Status | Meaning & Origin |
|---|---|
| `200` / `201` | Valid scoped JSON / created resource / CSV stream |
| `400 VALIDATION_ERROR` | Invalid query parameter, impossible calendar date, Zod failure, premature `'achieved'` goal status |
| `401 AUTHENTICATION_ERROR` | Missing/expired/revoked `elevn_session` cookie or invalid credentials (`unauthorizedApiResponse`) |
| `403 AUTHORIZATION_ERROR` | Non-admin hitting admin routes, cross-origin CSRF rejection (`verifySameOriginMutation`), or `TEST`/`UNKNOWN` analytics isolation attempt (`assertAnalyticsDataClass`) |
| `404 NOT_FOUND` | Record missing inside active `(athleteId, dataClass)` boundary |
| `413 PAYLOAD_TOO_LARGE` / `415 UNSUPPORTED_MEDIA_TYPE` | Oversized request body (`parseJsonRequestBody`) or non-JSON `Content-Type` |
| `429 RATE_LIMITED` | Exceeded persistent sliding-window quota in `src/lib/security/rate-limit.ts` (`auth: 15/5m`, `chat: 30/5m`, `recommendation: 25/5m`, `trigger: 30/5m`, `exportData: 20/5m`, `backupAdmin: 20/5m`, `onboarding: 60/5m`) |
| `503 DATABASE_ERROR` / `EXTERNAL_SERVICE_ERROR` | Database unavailability (503) or upstream Groq issue (always mitigated cleanly by deterministic fallback) |

Server Actions return `ActionResult<T>`:
```typescript
type ActionResult<T> =
  | { success: true; data: T }
  | { success: false; error: string; category?: ErrorCategory; fieldErrors?: Record<string, string[]> };
```

---

## 2. REST API Endpoints (`src/app/api/*` & `/performance/export`)

### Public Auth & Health Endpoints
| Endpoint | Methods | Auth | Validation / Purpose | Rate Limit / Side Effects | Source File |
|---|---|---|---|---|---|
| `/api/health` | `GET` | Public | Probes SQLite `PRAGMA quick_check` (`integrity`, `tables`), `GROQ_API_KEY` config status, backup readiness | No sensitive values returned (`Cache-Control: no-store`) | `src/app/api/health/route.ts` |
| `/api/auth/login` | `POST` | Public | `{ email, password }` -> verifies scrypt hash, creates `user_sessions`, sets `elevn_session` cookie | `auth` (`15/5m`), dummy scrypt timing equalization | `src/app/api/auth/login/route.ts` |
| `/api/auth/register` | `POST` | Public | `{ name, email, password >= 8 }` -> creates `users`, `athletes` (`onboarding_status='not_started'`), `user_sessions` | `auth` (`15/5m`), transactionally atomic | `src/app/api/auth/register/route.ts` |
| `/api/auth/logout` | `POST` | Public (Cookie) | Revokes active row in `user_sessions` and expires `elevn_session` | Clears `elevn_session` & `elevn_env` cookies | `src/app/api/auth/logout/route.ts` |
| `/api/auth/recover` | `POST` | Public | Issues or consumes single-use 15m `password_reset_tokens`; revokes sessions on reset | `auth` (`15/5m`), token returned locally in dev/local flow | `src/app/api/auth/recover/route.ts` |

### Authenticated Session & Onboarding
| Endpoint | Methods | Auth | Purpose & Contract | Source File |
|---|---|---|---|---|
| `/api/auth/session` | `GET` | Optional/Session | Returns `{ authenticated, user, onboardingStatus, demoModeAllowed }` | `src/app/api/auth/session/route.ts` |
| `/api/auth/password` | `POST` | **Authenticated** | Rotates scrypt password & revokes sibling sessions in `user_sessions` (`auth` rate limit) | `src/app/api/auth/password/route.ts` |
| `/api/onboarding` | `GET`, `PATCH`, `POST` | **Authenticated** | Fetches onboarding progress (`GET`), saves draft step (`PATCH`), completes step 6 idempotently (`POST`) (`onboarding` rate limit) | `src/app/api/onboarding/route.ts` |

### Analytics Endpoints (`/api/analytics/*`)
All 7 endpoints enforce `resolveAuthenticatedApiScope(req)` and validate optional query params (`env=real|demo`, `dataClass=REAL|DEMO`, `referenceDate=YYYY-MM-DD`, `windowDays=1..3650`):

| Endpoint | Method | Domain Specific Params | Output | Source File |
|---|---|---|---|---|
| `/api/analytics/cricket` | `GET` | `ballType`, `matchEnvironment`, `format`, `pitchType`, `matchOvers`, `contextSignature` | Scoped context-isolated batting, bowling, fielding, consistency & skill training | `src/app/api/analytics/cricket/route.ts` |
| `/api/analytics/athletic` | `GET` | `modality` | Gym tonnage/progression, running distance/pace, conditioning, mobility, AU load & ACWR | `src/app/api/analytics/athletic/route.ts` |
| `/api/analytics/wellness` | `GET` | Standard scope params | Independent Sleep stats, Recovery scales, daily aggregated Nutrition | `src/app/api/analytics/wellness/route.ts` |
| `/api/analytics/baselines` | `GET` | `domain`, `window` (`7d`\|`14d`\|`28d`), `persisted`, `minSamples` | Mean, median, P25/P75, SD, EWMA, trend direction | `src/app/api/analytics/baselines/route.ts` |
| `/api/analytics/comparable-sessions` | `GET` | `matchId`, `k`, `strictContext`, `historicalOnly`, `enableKNN` | Cohort filter cascade + Z-score KNN peers + missing-variance block reason | `src/app/api/analytics/comparable-sessions/route.ts` |
| `/api/analytics/relationships` | `GET`, `POST` | `minSamples`, `category`, `categoryCode`, `effectiveAt`, `includeExploratoryLags`, `includeMultivariable`, cricket context filters (`GET`); `{ action: 'evaluate', effectiveAt, force, async }` (`POST`) | Backwards-compatible `relationships` plus full `contextualIntelligence` (12-hypothesis registry, Kendall $\tau_b$, Holm/FDR, LOO, Simpson's confounding, OLS/Ridge, 5-tier eligibility, `Prompt44RecommendationInputBrief`, KB snapshots) | `src/app/api/analytics/relationships/route.ts` |
| `/api/analytics/evidence` | `GET` | `domain`, `matchId`, `metric`, `window`, `strictContext` | 10-section `StructuredFindingEvidence` + 5-pillar `ConfidenceEvaluation` + `InsightCommunication` | `src/app/api/analytics/evidence/route.ts` |

### Goals, Intelligence, Reporting & Admin
| Endpoint | Methods | Auth | Purpose & Side Effects | Source File |
|---|---|---|---|---|
| `/api/goals` | `GET`, `POST`, `PATCH` | **Authenticated** | Evaluate active/all goals (`GET`), create goal with pre-start baseline check (`POST`), status change (`PATCH`) enforcing verified target before `'achieved'` | `src/app/api/goals/route.ts` |
| `/api/goals/[id]` | `GET`, `POST`, `PATCH`, `DELETE` | **Authenticated** | Fetch detail (`GET`), log progress/toggle link/refresh telemetry (`POST`), edit goal metadata (`PATCH`), archive goal (`DELETE`) preserving progress history | `src/app/api/goals/[id]/route.ts` |
| `/api/intelligence/recommendations` | `GET`, `POST`, `PATCH` | **Authenticated** | List recommendations + optional `decisionSupport` bundle (`GET`), generate typed tier or `decision_audit` (`POST` — `recommendation` limit), update status incl. `deferred`, `feedbackCategory`, `selectedAlternativeId`, `deferredUntil` (`PATCH`) | `src/app/api/intelligence/recommendations/route.ts` |
| `/api/intelligence/outcomes` | `GET`, `POST` | **Authenticated** | Fetch closed-loop outcome bundle & optional snapshot history (`GET`); record implementation, submit voluntary usefulness feedback, confirm review decision, persist evaluation snapshot, or reset learned preferences (`POST` — `recommendation` limit + CSRF) | `src/app/api/intelligence/outcomes/route.ts` |
| `/api/intelligence/triggers` | `GET`, `POST` | **Authenticated / Admin / Cron** | Inspect queues/schedules (`GET`); `POST` runs `drain_queue`, `run_due_schedules`, `enqueue` (`daily`, `weekly`, `baseline_recalc`, `ai_report`, `ml_eval`, `longitudinal_refresh`, `relationship_eval`, `outcome_eval`, `personalization_refresh`), `retry_job`, `cancel_job`, or `cron_tick` (`x-cron-secret` header matching `ELEVN_CRON_SECRET`) | `src/app/api/intelligence/triggers/route.ts` |
| `/api/personalization` | `GET`, `POST` | **Authenticated** | Returns unified `AthleteIntelligenceProfile`, `priorityHierarchy`, and optional `?roleAtDate=YYYY-MM-DD` lookup (`GET`); runs `update_preferences`, `confirm_role`, `manage_memory`, `review_inferred`, or `reset_preferences` (`POST` — `onboarding` limit + CSRF + prompt-injection validation) | `src/app/api/personalization/route.ts` |
| `/api/ml` | `GET`, `POST` | **Authenticated** | Returns read-only ML readiness, evaluations, suppressed/validated estimates & MAD/IQR anomalies (`GET`); runs/persists watermark-deduped chronological evaluation (`POST` — `trigger` limit + CSRF; supports `{ async: true }` queued `ml_eval` returning `202`) | `src/app/api/ml/route.ts` |
| `/api/longitudinal` | `GET`, `POST` | **Authenticated** | Returns longitudinal athlete state across 8 independent dimensions (`effectiveAt`, `timescale`, `mode`: `auto` \| `as_known_snapshot` \| `retrospective`) + snapshots (`GET`); captures watermark-deduped snapshots (`sync` `200` / `{ async: true }` queued `longitudinal_refresh` `202`) or saves phase notes (`action: 'phase_note'`) (`POST` — `trigger` limit + CSRF) | `src/app/api/longitudinal/route.ts` |
| `/api/performance/summary` | `POST` | **Authenticated** | Generates Section `A–L` report narrative (`Groq` grounded + automatic `deterministic_fallback`) (`recommendation` rate limit) | `src/app/api/performance/summary/route.ts` |
| `/performance/export` | `GET` | **Authenticated** | Downloads UTF-8 formula-safe CSV of active filtered `/performance` workspace (`exportData` rate limit) | `src/app/performance/export/route.ts` |
| `/api/export` | `GET` | **Authenticated** | Downloads full scoped athlete JSON (`?format=json`) or CSV (`?format=csv`) data portability bundle (`exportData` limit) | `src/app/api/export/route.ts` |
| `/api/admin/backups` | `GET`, `POST` | **Admin Role** | Lists backups/manifest/retention (`GET`); creates verified SQLite snapshot, verifies integrity, applies retention, or restores safely (`POST`) | `src/app/api/admin/backups/route.ts` |
| `/api/admin/backups/[id]/download` | `GET` | **Admin Role** | Verifies SHA-256 + quick check then streams verified `.db` snapshot download (`X-Content-Type-Options: nosniff`) | `src/app/api/admin/backups/[id]/download/route.ts` |

### Synthetic API Example (`/api/performance/summary`)
Request (`POST /api/performance/summary`, same-origin `Content-Type: application/json`):
```json
{
  "query": { "view": "reports", "range": "30" },
  "allowAi": true
}
```
Response (`HTTP 200`, `Cache-Control: private, no-store`):
```json
{
  "success": true,
  "summary": {
    "mode": "deterministic_fallback",
    "headline": "Performance Report · 2026-11-10 to 2026-12-09",
    "overview": "Structured deterministic summary for Demo Athlete covering 2026-11-10 to 2026-12-09...",
    "highlights": ["Cricket activity: 5 match(es), 212 runs...", "Training: 8 session(s) totaling 408 min..."],
    "caution": "All figures above reflect recorded entries inside comparable scopes only; observed patterns do not establish causation.",
    "fallbackReason": "GROQ_API_KEY is not configured; displaying verified deterministic summary."
  }
}
```

---

## 3. Server Actions Inventory (`src/actions/*.ts` — 14 Modules, 90 Exported Actions)

Every Server Action calls `getActiveScope()` (failing safely when unauthenticated) and writes transactionally:

| Module | Exported Server Actions | Primary DB Tables Touched |
|---|---|---|
| `src/actions/matches.ts` | `createMatch`, `updateMatch`, `getMatches`, `getMatch`, `deleteMatch` | `matches`, `batting_performances`, `bowling_performances`, `fielding_performances`, enqueues `match.created`/`updated` |
| `src/actions/training.ts` | `createTrainingSession`, `updateTrainingSession`, `getTrainingSessions`, `getTrainingSession`, `deleteTrainingSession` | `activity_sessions`, `cricket_skill_training`, `physical_training`, enqueues `training.created`/`updated` |
| `src/actions/wellness.ts` | `createSleepRecord`, `updateSleepRecord`, `deleteSleepRecord`, `getSleepRecord`, `getSleepRecords`, `createRecoveryRecord`, `updateRecoveryRecord`, `deleteRecoveryRecord`, `getRecoveryRecord`, `getRecoveryRecords`, `createNutritionRecord`, `updateNutritionRecord`, `deleteNutritionRecord`, `getNutritionRecord`, `getNutritionRecords` | `sleep_records`, `recovery_records`, `nutrition_records`, enqueues wellness events |
| `src/actions/profile.ts` | `getAthlete`, `getOrInitAthlete`, `getAthleteProfile`, `updateAthleteProfile` | `athletes` |
| `src/actions/onboarding.ts` | `getOnboardingState`, `saveOnboardingStep`, `completeOnboarding`, `dismissFirstTimeGuidance` | `athletes` |
| `src/actions/goals.ts` | `createAthleteGoal`, `getAthleteGoals`, `getGoalsWithProgress`, `getGoalDetail`, `updateGoalStatus`, `updateGoalDetails`, `logGoalProgressEntry`, `refreshGoalProgress`, `toggleGoalLink`, `archiveAthleteGoal` | `athlete_goals`, `goal_progress_entries`, `goal_activity_links`, `goal_match_links` |
| `src/actions/analysis.ts` | `getMatchAnalysis`, `getTrainingLoadData`, `getDashboardData`, `getTimelineData`, `getAllInsights`, `getInsightForMatch`, `getWeeklyReportData` | Read aggregations across domain tables + `insights` |
| `src/actions/domain-analytics.ts` | `fetchCricketPerformanceAnalytics`, `fetchAthleticDevelopmentAnalytics`, `fetchSharedWellnessAnalytics`, `fetchPersonalBaselines`, `recalculateDomainBaselines`, `fetchComparableSessionsForMatch`, `fetchPerformanceRelationships`, `fetchFindingEvidenceAndConfidence` | Read + `baselines` persistence on recalculation |
| `src/actions/intelligence.ts` | `getIntelligenceContext`, `generateStructuredRecommendation`, `getRecommendationsFeedAction`, `updateRecommendationStatusAction`, `getDecisionSupportBundleAction`, `runDecisionAuditAction`, `generateRecommendationsByTypeAction`, `chatWithElevn`, `loadConversationSessionAction`, `getIntelligenceWorkspaceDataAction` | `insights`, `recommendations`, `conversation_sessions`, `conversation_messages`, calls Groq cleanly with deterministic fallback |
| `src/actions/outcomes.ts` | `getOutcomeIntelligenceAction`, `recordActionImplementationAction`, `recordPerceivedUsefulnessAction`, `confirmRecommendationReviewAction`, `evaluateOutcomeSnapshotsAction`, `resetAthleteLearningPreferencesAction` | Reads/updates `recommendations.source_metadata.outcomeTracking`, versioned `outcome_eval` & `learning_preferences` rows in `intelligence_jobs` |
| `src/actions/personalization.ts` | `getPersonalizationProfileAction`, `updatePersonalizationPreferencesAction`, `confirmRoleTransitionAction`, `manageAthleteMemoryAction`, `reviewInferredPreferenceAction`, `resetPersonalizationAction` | Reads/updates `athletes.source_metadata.personalization` cleanly within active `(athleteId, dataClass)` boundary |
| `src/actions/triggers.ts` | `triggerDailyIntelligenceNow`, `triggerWeeklyIntelligenceNow`, `retryFailedJobAction`, `fetchIntelligenceJobsAndSchedules`, `enqueueBackgroundJobAction`, `cancelBackgroundJobAction`, `processAthleteQueueAction` | `intelligence_jobs`, `intelligence_schedules` |
| `src/actions/quality.ts` | `getDataQualityReport` | Read-only completeness & duplicate check across active domain tables |
| `src/actions/environment.ts` | `switchEnvironment`, `getEnvironmentState` | Updates HttpOnly/cookie `elevn_env` scope (`real` vs `demo`, locked if `ELEVN_ALLOW_DEMO_MODE=false`) |
