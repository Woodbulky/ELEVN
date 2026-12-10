# ELEVN Technical Documentation & Architecture Knowledge Base

Welcome to the central engineering, product, analytics, and operations documentation hub for **ELEVN**. Every document here is verified directly against the actual codebase (`src/`, `tests/`, `public/`, `.github/`).

---

## Single Source of Truth Matrix

| Domain / Topic | Authoritative Source of Truth | Secondary / Superseded Docs |
|---|---|---|
| **Quickstart & Overview** | [../README.md](../README.md) | `PROJECT_STATUS.md` (status snapshot) |
| **AI Coding Agent Rules** | [../AGENTS.md](../AGENTS.md) | — |
| **Product Vision, Principles & 14 Workflows** | [product/product-vision-and-requirements.md](product/product-vision-and-requirements.md) | `demo-flow.md` (5-min demo script), `onboarding-and-ftue.md`, `goals-and-development.md` |
| **System Architecture & Core Diagrams** | [architecture.md](architecture.md) | [architecture/extensible-architecture-and-extension-guide.md](architecture/extensible-architecture-and-extension-guide.md) |
| **System Integration & Capability Matrix** | [integration/system-integration-architecture-and-matrix.md](integration/system-integration-architecture-and-matrix.md) | [architecture.md](architecture.md) |
| **Extensible Architecture & Developer Extension Guide** | [architecture/extensible-architecture-and-extension-guide.md](architecture/extensible-architecture-and-extension-guide.md) | — |
| **Future Expansion Strategy & Readiness Matrix** | [future/future-expansion-strategy-and-matrix.md](future/future-expansion-strategy-and-matrix.md) | [project/roadmap.md](project/roadmap.md) |
| **Database Schema (26 Tables) & ERD** | [database-schema.md](database-schema.md) | `database-integrity.md` |
| **Analytics Engines & Baselines** | [analytics-engine.md](analytics-engine.md) | — |
| **Metric Definitions & Formulas** | [metric-dictionary.md](metric-dictionary.md) | `reporting/metric-dictionary.md` (points here) |
| **Intelligence Pipeline & Groq Guardrails** | [intelligence-architecture.md](intelligence-architecture.md) | `intelligence-audit.md` (historical audit) |
| **Decision Support & Recommendations (Layer 4)** | [intelligence/decision-support-and-recommendations.md](intelligence/decision-support-and-recommendations.md) | [intelligence-architecture.md](intelligence-architecture.md) |
| **Recommendation Outcomes & Learning (Phase 8)** | [intelligence/recommendation-outcome-evaluation.md](intelligence/recommendation-outcome-evaluation.md) | [intelligence-architecture.md](intelligence-architecture.md) |
| **Athlete Personalization & Controlled Memory** | [intelligence/athlete-personalization-and-context.md](intelligence/athlete-personalization-and-context.md) | [intelligence-architecture.md](intelligence-architecture.md) |
| **Contextual Relationships (`intelligence/`)** | [intelligence/performance-relationship-architecture.md](intelligence/performance-relationship-architecture.md) | [intelligence/relationship-hypothesis-registry-and-variables.md](intelligence/relationship-hypothesis-registry-and-variables.md), [intelligence/temporal-and-contextual-methodology.md](intelligence/temporal-and-contextual-methodology.md), [intelligence/statistical-confounding-and-robustness.md](intelligence/statistical-confounding-and-robustness.md), [intelligence/relationship-eligibility-evidence-and-explorer.md](intelligence/relationship-eligibility-evidence-and-explorer.md) |
| **Longitudinal Athlete Modelling (`intelligence/`)** | [intelligence/longitudinal-athlete-model.md](intelligence/longitudinal-athlete-model.md) | [intelligence/athlete-state-architecture.md](intelligence/athlete-state-architecture.md), [intelligence/baseline-evolution-and-trends.md](intelligence/baseline-evolution-and-trends.md), [intelligence/role-trajectory-and-goal-alignment.md](intelligence/role-trajectory-and-goal-alignment.md), [intelligence/athlete-development-timeline-and-coverage.md](intelligence/athlete-development-timeline-and-coverage.md) |
| **Layer 3 Machine Learning Foundation (`ml/`)** | [ml/machine-learning-strategy.md](ml/machine-learning-strategy.md) | [ml/data-readiness.md](ml/data-readiness.md), [ml/dataset-architecture.md](ml/dataset-architecture.md), [ml/feature-dictionary.md](ml/feature-dictionary.md), [ml/model-targets.md](ml/model-targets.md), [ml/baseline-models.md](ml/baseline-models.md), [ml/model-evaluation.md](ml/model-evaluation.md), [ml/model-eligibility.md](ml/model-eligibility.md), [ml/model-registry.md](ml/model-registry.md), [ml/uncertainty-and-limitations.md](ml/uncertainty-and-limitations.md), [ml/experimentation-guide.md](ml/experimentation-guide.md), [ml/model-monitoring.md](ml/model-monitoring.md) |
| **REST API & Server Actions Reference** | [api-design.md](api-design.md) | — |
| **Frontend Design System** | [design-system.md](design-system.md) | `reporting/prompt-37.md` |
| **UI/UX Redesign (white design system, 5-section IA, AUD-01/02/04)** | [UI_UX_REDESIGN.md](UI_UX_REDESIGN.md) | — |
| **Security Architecture & Controls** | [../SECURITY.md](../SECURITY.md), [security-architecture.md](security-architecture.md) | — |
| **Testing Strategy & Latest Verified Results** | [testing-strategy.md](testing-strategy.md) | `test-report.md` (legacy baseline) |
| **Final Release Evaluation (`Prompt 50`)** | [release/FINAL_RELEASE_EVALUATION.md](release/FINAL_RELEASE_EVALUATION.md) | Authoritative Gates `A–G`, Dual Classification (`Level 4` / `VERDICT D`), 9-Phase Closure, 20 Owner Q&A |
| **Developer & Codex Handover (`Prompt 50`)** | [handover/START_HERE.md](handover/START_HERE.md), [handover/CODEX_INDEPENDENT_AUDIT.md](handover/CODEX_INDEPENDENT_AUDIT.md), [handover/PROJECT_STATE.md](handover/PROJECT_STATE.md), [handover/REPOSITORY_TRANSFER_CHECKLIST.md](handover/REPOSITORY_TRANSFER_CHECKLIST.md) | Zero-context Codex transfer package (`project/developer-handover.md` historical baseline) |
| **Deployment Guide (`GitHub / Render / Vercel`)** | [../deploy.md](../deploy.md), [deployment-and-operations.md](deployment-and-operations.md) | Step-by-step Git push, Render Persistent Disk, Vercel `/tmp` ephemeral caveats, env reference |
| **Product Acceptance QA & Release Gate** | [quality/acceptance-test-report.md](quality/acceptance-test-report.md), [quality/release-readiness.md](quality/release-readiness.md) | [quality/acceptance-test-plan.md](quality/acceptance-test-plan.md), [quality/acceptance-test-matrix.md](quality/acceptance-test-matrix.md), [quality/defect-register.md](quality/defect-register.md) |
| **Product Reality Audit (`Prompt 49`)** | [audit/product-reality/README.md](audit/product-reality/README.md) | Consolidated 5-perspective reality evaluation across UI, analytics, ML, AI Q&A & engineering (`01`..`07`) |
| **V1 Release Candidate (`v1.0.0-rc.1`) Guides** | [release/v1-scope.md](release/v1-scope.md), [release/release-notes.md](release/release-notes.md), [release/athlete-user-guide.md](release/athlete-user-guide.md) | [release/release-checklist.md](release/release-checklist.md), [release/release-readiness.md](release/release-readiness.md), [release/known-limitations.md](release/known-limitations.md), [release/deployment-checklist.md](release/deployment-checklist.md), [release/rollback-plan.md](release/rollback-plan.md), [release/demonstration-guide.md](release/demonstration-guide.md) |
| **Deployment, Env, CI/CD, PWA & Runbooks** | [deployment-and-operations.md](deployment-and-operations.md), [ci-cd-workflow.md](ci-cd-workflow.md), [backup-and-recovery.md](backup-and-recovery.md), [error-handling.md](error-handling.md) | — |
| **Architecture Decisions (ADRs)** | [decisions/README.md](decisions/README.md) | — |
| **Feature Inventory & Product State** | [project/feature-inventory.md](project/feature-inventory.md) | `existing-features.md` (legacy audit) |
| **Technical Debt & Known Issues** | [project/technical-debt-and-known-issues.md](project/technical-debt-and-known-issues.md) | `known-limitations.md` |
| **Implementation History & Changelog** | [project/implementation-history.md](project/implementation-history.md), [../CHANGELOG.md](../CHANGELOG.md) | `PROJECT_STATUS.md` |
| **Future Roadmap** | [project/roadmap.md](project/roadmap.md) | `development-roadmap.md`, `mvp-roadmap.md` |
| **Developer Handover Guide** | [project/developer-handover.md](project/developer-handover.md) | — |

---

## Visual Diagram Directory (12 Core Diagrams)

All architecture, data flow, and workflow Mermaid diagrams reflect verified code in `src/`:

1. **High-Level System Architecture** -> [architecture.md#1-high-level-system-architecture](architecture.md#1-high-level-system-architecture)
2. **Application Component Architecture** -> [architecture.md#2-application-component-architecture](architecture.md#2-application-component-architecture)
3. **Central Data Flow (`COLLECT → ACT → MEASURE AGAIN`)** -> [architecture.md#3-data-flow-architecture](architecture.md#3-data-flow-architecture)
4. **Background Job & Scheduler Lifecycle** -> [architecture.md#4-background-processing--scheduler-lifecycle](architecture.md#4-background-processing--scheduler-lifecycle)
5. **Deployment Architecture** -> [architecture.md#5-deployment-architecture](architecture.md#5-deployment-architecture)
6. **Database Entity Relationships (26 Tables)** -> [database-schema.md#3-entity-relationship-diagram](database-schema.md#3-entity-relationship-diagram)
7. **Authentication & Authorization Flow** -> [security-architecture.md#1-authentication--authorization-flow](security-architecture.md#1-authentication--authorization-flow)
8. **Match Recording Workflow** -> [product/product-vision-and-requirements.md#workflow-5-recording-match-performance](product/product-vision-and-requirements.md#workflow-5-recording-match-performance)
9. **Training Recording Workflow** -> [product/product-vision-and-requirements.md#workflow-3--4-recording-cricket--physical-training](product/product-vision-and-requirements.md#workflow-3--4-recording-cricket--physical-training)
10. **Analytics Computation Workflow** -> [analytics-engine.md#1-analytics-computation-workflow](analytics-engine.md#1-analytics-computation-workflow)
11. **Intelligence Generation Pipeline** -> [intelligence-architecture.md#1-end-to-end-intelligence-pipeline](intelligence-architecture.md#1-end-to-end-intelligence-pipeline)
12. **Recommendation Lifecycle** -> [intelligence-architecture.md#3-recommendation-lifecycle](intelligence-architecture.md#3-recommendation-lifecycle)
13. **Complete System Integration Loop** -> [integration/system-integration-architecture-and-matrix.md#1-end-to-end-integration-architecture-collect--act--measure-again](integration/system-integration-architecture-and-matrix.md#1-end-to-end-integration-architecture-collect--act--measure-again)

---

## Documentation Maintenance Standard

To prevent documentation drift as ELEVN evolves:

1. **Relative Links & Stable Symbols:** Reference files via relative paths from the doc root and cite exported symbols (`computeBattingAnalytics`, `evaluateAllGoalsProgress`, `runProtectedMigrationSync`) instead of fragile line numbers.
2. **Sync With Code:** Update the matching single-source-of-truth doc whenever changing DB tables (`src/lib/db/schema.ts`), formulas (`src/engines/*`, `src/services/analytics/*`), endpoints (`src/app/api/*`), actions (`src/actions/*`), or env vars (`src/lib/env.ts`).
3. **No Secret or PII Leaks:** Never copy `.env`, `.env.local`, `.elevn-auth-secret`, API keys, passwords, session cookies, or private athlete database rows into documentation. Always use synthetic examples.
4. **Verification Honesty:** Document only observed test/CI results and verified repository files.
