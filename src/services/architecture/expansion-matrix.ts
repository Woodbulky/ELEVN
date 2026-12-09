export type ExpansionReadinessClassification =
  | 'A_EXTENSION_POINT_VERIFIED'
  | 'B_FOUNDATION_AVAILABLE'
  | 'C_ARCHITECTURAL_PREPARATION_REQUIRED'
  | 'D_EXTERNAL_DEPENDENCY_BLOCKED'
  | 'E_RESEARCH_REQUIRED'
  | 'F_DEFERRED';

export interface FutureExpansionReadinessEntry {
  id: string;
  area: string;
  classification: ExpansionReadinessClassification;
  currentCapability: string;
  reusableArchitecture: string[];
  missingPrerequisites: string[];
  recommendedOrder: number;
}

/**
 * Authoritative Future Expansion Readiness Matrix classifying all 20 expansion candidates
 * conservatively. Never classifies unimplemented coach, team, video, or wearable scopes as live.
 */
export const FUTURE_EXPANSION_READINESS_MATRIX: readonly FutureExpansionReadinessEntry[] = [
  {
    id: 'EXP-01',
    area: 'Additional Cricket Metrics',
    classification: 'A_EXTENSION_POINT_VERIFIED',
    currentCapability: 'Pooled batting/bowling/fielding metrics across matched contexts.',
    reusableArchitecture: ['createScopedMetricRegistry', 'cricket-performance.ts', 'ReportSectionExtension'],
    missingPrerequisites: ['Delivery-level scorecard schema for dot-ball % / phase splits'],
    recommendedOrder: 1,
  },
  {
    id: 'EXP-02',
    area: 'Additional Analytical Methods',
    classification: 'A_EXTENSION_POINT_VERIFIED',
    currentCapability: 'Baselines, Kendall/Pearson/Spearman, KNN, LOO, FDR, constrained Ridge.',
    reusableArchitecture: ['AnalyticalMethodDescriptor', 'ScopedDatasetCache', 'UnifiedEvidenceEnvelope'],
    missingPrerequisites: ['Method-specific sample sufficiency & uncertainty thresholds per new test'],
    recommendedOrder: 2,
  },
  {
    id: 'EXP-03',
    area: 'Additional Recommendation Categories & Definitions',
    classification: 'A_EXTENSION_POINT_VERIFIED',
    currentCapability: 'Category A-H registry + eligibility, safety validator, outcomes & personalization.',
    reusableArchitecture: ['RECOMMENDATION_DEFINITION_REGISTRY', 'validateRecommendationSafetyAndScope', 'applyPersonalizationHierarchyToDecisions'],
    missingPrerequisites: ['Evidence threshold & contraindication specification per new template'],
    recommendedOrder: 3,
  },
  {
    id: 'EXP-04',
    area: 'Additional Machine Learning Models',
    classification: 'B_FOUNDATION_AVAILABLE',
    currentCapability: 'Leak-free dataset builder, Ridge/KNN walk-forward eval & 5-state eligibility gate.',
    reusableArchitecture: ['src/services/ml/*', 'ML_FEATURE_DICTIONARY', 'intelligence_jobs ml_eval'],
    missingPrerequisites: ['Multi-month real athlete sample volume (n >= 18 matched cohorts)'],
    recommendedOrder: 5,
  },
  {
    id: 'EXP-05',
    area: 'Additional AI Providers (OpenAI, Gemini, Anthropic, Local)',
    classification: 'A_EXTENSION_POINT_VERIFIED',
    currentCapability: 'Groq AI isolated cleanly behind AIExplanationProvider boundary.',
    reusableArchitecture: ['src/lib/ai-provider.ts', 'validateAndSanitizeGroqReply'],
    missingPrerequisites: ['Explicit owner provider selection, key configuration, CSP connect-src update'],
    recommendedOrder: 4,
  },
  {
    id: 'EXP-06',
    area: 'CricHeroes Integration',
    classification: 'D_EXTERNAL_DEPENDENCY_BLOCKED',
    currentCapability: 'Schema placeholder `integration_connections` + external_id dedupe indexes only.',
    reusableArchitecture: ['ExternalSourceAdapterContract', 'normalization.ts'],
    missingPrerequisites: ['Official partner API access, OAuth credentials, rate-limit contract'],
    recommendedOrder: 10,
  },
  {
    id: 'EXP-07',
    area: 'Strava Integration',
    classification: 'D_EXTERNAL_DEPENDENCY_BLOCKED',
    currentCapability: 'Schema placeholder only; activity sessions ready for external source mapping.',
    reusableArchitecture: ['ExternalSourceAdapterContract', 'normalizeOptionalNumericMeasurement'],
    missingPrerequisites: ['OAuth app verification, webhook ingestion worker, duplicate resolution UI'],
    recommendedOrder: 9,
  },
  {
    id: 'EXP-08',
    area: 'Apple Health Integration',
    classification: 'D_EXTERNAL_DEPENDENCY_BLOCKED',
    currentCapability: 'Manual sleep/recovery/running records cleanly modeled.',
    reusableArchitecture: ['ExternalSourceAdapterContract', 'CanonicalRecordProvenance'],
    missingPrerequisites: ['Native iOS HealthKit client entitlement and signed companion bridge'],
    recommendedOrder: 12,
  },
  {
    id: 'EXP-09',
    area: 'Android Health Connect Integration',
    classification: 'D_EXTERNAL_DEPENDENCY_BLOCKED',
    currentCapability: 'Manual sleep/recovery/running records cleanly modeled.',
    reusableArchitecture: ['ExternalSourceAdapterContract', 'CanonicalRecordProvenance'],
    missingPrerequisites: ['Native Android Health Connect client app and consent permissions'],
    recommendedOrder: 13,
  },
  {
    id: 'EXP-10',
    area: 'Garmin Integration',
    classification: 'D_EXTERNAL_DEPENDENCY_BLOCKED',
    currentCapability: 'Schema placeholder only (`integration_connections`).',
    reusableArchitecture: ['ExternalSourceAdapterContract', 'ScopedDatasetCache'],
    missingPrerequisites: ['Garmin Health API partner approval and webhook verification'],
    recommendedOrder: 11,
  },
  {
    id: 'EXP-11',
    area: 'WHOOP Integration',
    classification: 'D_EXTERNAL_DEPENDENCY_BLOCKED',
    currentCapability: 'Independent sleep & 1-10 recovery tables isolated from composite guesses.',
    reusableArchitecture: ['ExternalSourceAdapterContract', 'shared-wellness.ts'],
    missingPrerequisites: ['WHOOP developer OAuth partnership and scale harmonization rules'],
    recommendedOrder: 14,
  },
  {
    id: 'EXP-12',
    area: 'Video & Biomechanical Analysis',
    classification: 'E_RESEARCH_REQUIRED',
    currentCapability: 'Not implemented in V1/Phase 8.',
    reusableArchitecture: ['background job queue architecture', 'Evidence & Limitations contracts'],
    missingPrerequisites: ['Media object storage, camera calibration research, accuracy validation, consent UX'],
    recommendedOrder: 18,
  },
  {
    id: 'EXP-13',
    area: 'Coach Intelligence',
    classification: 'F_DEFERRED',
    currentCapability: 'Individual-athlete ownership only.',
    reusableArchitecture: ['UnifiedEvidenceEnvelope', 'ReportSectionExtension', 'Goal progress model'],
    missingPrerequisites: ['Coach identity model, AthleteAccessGrant, consent revocation & RBAC audit'],
    recommendedOrder: 15,
  },
  {
    id: 'EXP-14',
    area: 'Multi-Athlete Management',
    classification: 'C_ARCHITECTURAL_PREPARATION_REQUIRED',
    currentCapability: 'Strict single-athlete isolation via `user.athleteId` & `dataClass`.',
    reusableArchitecture: ['resolveAuthenticatedApiScope', 'ScopedDatasetCache'],
    missingPrerequisites: ['Organization/Membership/AccessGrant schema and multi-tenant authorization proofs'],
    recommendedOrder: 16,
  },
  {
    id: 'EXP-15',
    area: 'Team & Squad Intelligence',
    classification: 'F_DEFERRED',
    currentCapability: 'Not implemented; individual athlete analytics only.',
    reusableArchitecture: ['cricket-metrics.ts', 'normalization.ts', 'reporting workspace'],
    missingPrerequisites: ['Multi-athlete grants, team aggregation eligibility & selection privacy rules'],
    recommendedOrder: 17,
  },
  {
    id: 'EXP-16',
    area: 'Academy & Institutional Intelligence',
    classification: 'F_DEFERRED',
    currentCapability: 'Not implemented.',
    reusableArchitecture: ['structured logger', 'backup CLI', 'RBAC foundation'],
    missingPrerequisites: ['PostgreSQL migration, institutional billing, tenant isolation & compliance controls'],
    recommendedOrder: 19,
  },
  {
    id: 'EXP-17',
    area: 'Additional Sports',
    classification: 'C_ARCHITECTURAL_PREPARATION_REQUIRED',
    currentCapability: 'Cricket first-class via CRICKET_SPORT_DEFINITION; sport-agnostic wellness & load core.',
    reusableArchitecture: ['SportDefinition', 'metric-catalog.ts', 'outcomes', 'personalization'],
    missingPrerequisites: ['Approved sport-specific scorecard schemas and context normalization rules'],
    recommendedOrder: 8,
  },
  {
    id: 'EXP-18',
    area: 'Native Mobile Applications (iOS / Android)',
    classification: 'B_FOUNDATION_AVAILABLE',
    currentCapability: 'Responsive PWA + 27 protected JSON `/api/*` endpoints with session cookies.',
    reusableArchitecture: ['REST /api/*', 'Zod schemas', 'Action contracts'],
    missingPrerequisites: ['Bearer/token auth flow for non-browser clients and offline mutation queue'],
    recommendedOrder: 7,
  },
  {
    id: 'EXP-19',
    area: 'PostgreSQL / Multi-Instance DB Migration',
    classification: 'C_ARCHITECTURAL_PREPARATION_REQUIRED',
    currentCapability: 'Single-writer SQLite WAL + better-sqlite3 + SHA-256 backups operating reliably.',
    reusableArchitecture: ['Drizzle ORM schemas', 'runWriteTransaction abstraction'],
    missingPrerequisites: ['Concurrent write demand, distributed queue replacement, zero-downtime data migration'],
    recommendedOrder: 20,
  },
  {
    id: 'EXP-20',
    area: 'Research & Experimentation Workflows',
    classification: 'A_EXTENSION_POINT_VERIFIED',
    currentCapability: 'Isolated `:memory:` & temp DB harnesses, chronological backtests & synthetic cohorts.',
    reusableArchitecture: ['src/services/ml/synthetic.ts', 'src/services/relationships/synthetic.ts', 'src/services/personalization/synthetic.ts'],
    missingPrerequisites: ['Explicit anonymized export protocol if multi-athlete cohorts are studied later'],
    recommendedOrder: 6,
  },
] as const;
