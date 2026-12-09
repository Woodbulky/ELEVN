import type { ConfidenceLevel, DataClass, DataSource } from '@/types';
import type { StructuredFindingEvidence } from '@/services/analytics/confidence-rubric';

export type EvidenceDomainType =
  | 'descriptive_performance'
  | 'personal_baseline'
  | 'longitudinal_trajectory'
  | 'contextual_relationship'
  | 'validated_ml_estimate'
  | 'recommendation_decision'
  | 'recommendation_outcome'
  | 'athlete_knowledge';

export interface AnalyticalMethodDescriptor {
  methodId: string;
  methodVersion: string;
  domain: string;
  supportedMetricTypes: readonly ('rate' | 'count' | 'duration' | 'load' | 'score' | 'ratio')[];
  minimumObservations: number;
  requiresContextComparability: boolean;
  preservesTemporalOrder: boolean;
  limitations: readonly string[];
}

export interface UnifiedEvidenceEnvelope {
  evidenceId: string;
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  evidenceType: EvidenceDomainType;
  metricReferences: string[];
  observationPeriod: { startDate: string | null; endDate: string | null };
  contextSummary: string | null;
  sourceRecordReferences: string[];
  analyticalMethod: string;
  calculationVersion: string;
  sampleSize: number;
  dataCoverageSummary: string;
  confidence: ConfidenceLevel;
  generatedAt: string;
  limitations: string[];
}

export function fromStructuredFindingToEnvelope(input: {
  evidence: StructuredFindingEvidence;
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  metricReferences?: string[];
  confidence: ConfidenceLevel;
  calculationVersion?: string;
}): UnifiedEvidenceEnvelope {
  const { evidence } = input;
  const refs = input.metricReferences ?? [evidence.currentMetric.name];
  return {
    evidenceId: evidence.observation.findingId,
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    evidenceType: 'descriptive_performance',
    metricReferences: refs,
    observationPeriod: {
      startDate: evidence.personalBaseline.periodStart || evidence.observation.date,
      endDate: evidence.personalBaseline.periodEnd || evidence.observation.date,
    },
    contextSummary: evidence.observation.contextLabel,
    sourceRecordReferences: [`${evidence.observation.domain}/${evidence.observation.findingId}`],
    analyticalMethod: 'deterministic_evidence_pipeline',
    calculationVersion: input.calculationVersion ?? 'v1',
    sampleSize: evidence.sampleSize.comparableSampleSize,
    dataCoverageSummary: `${evidence.dataCompleteness.completenessPercent}% completeness (${evidence.sampleSize.effectiveSampleLabel})`,
    confidence: input.confidence,
    generatedAt: new Date().toISOString(),
    limitations: [...evidence.limitations],
  };
}

/**
 * First-class sport definition contract keeping cricket cleanly structured while documenting
 * explicit boundaries required if a future sport module is explicitly approved later.
 */
export interface SportDefinition {
  sportId: 'cricket' | string;
  displayName: string;
  supportedRoles: readonly string[];
  supportedCompetitionFormats: readonly string[];
  supportedContextDimensions: readonly string[];
  supportedSkillCategories: readonly string[];
  metricCatalogDomain: string;
  status: 'active_primary' | 'future_blueprint_only';
}

export const CRICKET_SPORT_DEFINITION: SportDefinition = {
  sportId: 'cricket',
  displayName: 'Cricket',
  supportedRoles: [
    'Batter',
    'Bowler',
    'Batting all-rounder',
    'Bowling all-rounder',
    'Wicketkeeper-batter',
    'All-rounder',
  ],
  supportedCompetitionFormats: ['T20', 'ODI', 'TEST', 'LIMITED_OVERS'],
  supportedContextDimensions: ['ballType', 'matchEnvironment', 'format', 'pitchType', 'matchOvers'],
  supportedSkillCategories: ['Batting', 'Bowling', 'Fielding'],
  metricCatalogDomain: 'cricket',
  status: 'active_primary',
};

export interface CanonicalRecordProvenance {
  athleteId: string;
  dataClass: DataClass;
  source: DataSource;
  sourceReference: string | null;
  observedAt: string;
  importedAt: string | null;
  measurementUnitsJson: string;
  limitations: string[];
}

/**
 * Contract interface that any future external integration adapter must satisfy before entering
 * ELEVN's domain tables. Not implemented for external OAuth providers in Phase 8.
 */
export interface ExternalSourceAdapterContract<TRawRecord, TCanonicalRecord> {
  readonly providerId: string;
  readonly sourceType: DataSource;
  validateOwnershipAndConsent(athleteId: string): { allowed: boolean; reason?: string };
  normalizeRecord(
    raw: TRawRecord,
    context: { athleteId: string; dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'> }
  ): {
    ok: true;
    canonical: TCanonicalRecord;
    provenance: CanonicalRecordProvenance;
    dedupeExternalId: string;
  } | {
    ok: false;
    reason: string;
  };
}
