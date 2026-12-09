import { labelForUnit } from '@/lib/display-labels';
import type { DeviationClass } from '@/engines/personal-baseline';
import {
  type BaselineSufficiency,
  type BaselineWindow,
  type MetricPolarity,
  type PercentileDistribution,
  type TrendDirection,
} from './personal-baseline-engine';
import type { CorrelationStats, LinearRegressionResult } from './statistical-relations';
import { roundTo } from './utils';

// ─── Structured Evidence Schema (10 Required Sections) ──────────────────────

export type ConfidenceCategory = 'high' | 'moderate' | 'low' | 'insufficient';
export type ContextRelevanceTier =
  | 'L1_exact_context'
  | 'exact_domain'
  | 'L2_ball_env_format'
  | 'L3_ball_env'
  | 'relaxed'
  | 'unknown';

export interface StructuredFindingEvidence {
  // 1. Observation
  observation: {
    findingId: string;
    domain: 'cricket' | 'athletic' | 'recovery';
    summary: string;
    date: string;
    contextLabel: string;
    contextSignature?: string;
    recordStatus: 'active';
  };
  // 2. Current Metric
  currentMetric: {
    name: string;
    label: string;
    value: number | null;
    unit: string;
    polarity: MetricPolarity;
  };
  // 3. Personal Baseline
  personalBaseline: {
    window: BaselineWindow;
    periodStart: string;
    periodEnd: string;
    mean: number | null;
    median: number | null;
    rollingAverage: number | null;
    stdDev: number | null;
    ewma: number | null;
    percentiles: PercentileDistribution;
    sufficient: boolean;
    sufficiency: BaselineSufficiency;
    trendDirection: TrendDirection;
  };
  // 4. Deviation
  deviation: {
    absoluteDeviation: number | null;
    percentDeviation: number | null;
    zScore: number | null;
    currentPercentile: number | null;
    classification: DeviationClass | null;
    directionLabel: string;
  };
  // 5. Historical Comparisons
  historicalComparisons: {
    relevanceTier: ContextRelevanceTier;
    compatibleContextLabel: string;
    incompatibleContextsExcluded: number;
    knnApplied: boolean;
    knnBlockedReason: string | null;
    comparableCount: number;
    belowBaselineCount: number;
    withinBaselineCount: number;
    aboveBaselineCount: number;
    avgComparableOutcome: number | null;
    avgFeatureSimilarityPct: number | null;
    daysSinceLatestComparison: number | null;
    neighborsPreview: Array<{
      id: string;
      date: string;
      label: string;
      outcomeValue: number | null;
      distance: number | null;
      similarityPct: number | null;
    }>;
  };
  // 6. Sample Size
  sampleSize: {
    baselineSampleSize: number;
    comparableSampleSize: number;
    statisticalSampleSize: number;
    totalContextRecords: number;
    effectiveSampleLabel: string;
  };
  // 7. Statistical Findings
  statisticalFindings: {
    relationshipsEvaluated: number;
    adequateRelationshipsCount: number;
    bestPValue: number | null;
    bestRSquared: number | null;
    findings: Array<{
      id: string;
      title: string;
      factorLabel: string;
      targetLabel: string;
      lagDays: number;
      sampleSize: number;
      adequateSample: boolean;
      pearson: CorrelationStats | null;
      spearman: CorrelationStats | null;
      regression: LinearRegressionResult | null;
      summary: string;
    }>;
  };
  // 8. Data Completeness
  dataCompleteness: {
    completenessPercent: number;
    presentFactorsCount: number;
    totalExpectedFactorsCount: number;
    missingFactors: string[];
    unratedSessionsExcluded: number;
    incompleteWarnings: string[];
  };
  // 9. Candidate Contributing Factors (Strictly non-causal observations)
  candidateContributingFactors: Array<{
    name: string;
    label: string;
    currentValue: number | null;
    baselineMean: number | null;
    percentDeviation: number | null;
    unit: string;
    relevance: 'high' | 'moderate' | 'low';
    observationalNote: string;
  }>;
  // 10. Limitations
  limitations: string[];
}

export interface ConfidencePillar {
  name: string;
  score: number; // 0..20
  maxScore: 20;
  status: 'strong' | 'moderate' | 'weak';
  rationale: string;
}

export interface ConfidenceEvaluation {
  level: ConfidenceCategory;
  score: number; // 0..100
  pillars: {
    sampleSize: ConfidencePillar;
    dataQuality: ConfidencePillar;
    consistency: ConfidencePillar;
    relevance: ConfidencePillar;
    statisticalUncertainty: ConfidencePillar;
  };
  gatesTriggered: string[];
  reasons: string[];
}

export interface InsightCommunication {
  whatHappened: string;
  whatChanged: string;
  supportingEvidence: string;
  whatRemainsUnknown: string;
  confidenceAssessment: string;
}

export interface DeterministicFindingPackage {
  evidence: StructuredFindingEvidence;
  confidence: ConfidenceEvaluation;
  communication: InsightCommunication;
}

// ─── Non-Causation Text Guardrail ────────────────────────────────────────────

const FORBIDDEN_CAUSAL_PATTERNS: Array<{ regex: RegExp; replacement: string }> = [
  { regex: /\bcaused by\b/gi, replacement: 'statistically associated with' },
  { regex: /\bbecause of\b/gi, replacement: 'co-occurring with' },
  { regex: /\bcauses\b/gi, replacement: 'is associated with' },
  { regex: /\bcaused\b/gi, replacement: 'co-occurred with' },
  { regex: /\bproves\b/gi, replacement: 'indicates' },
  { regex: /\bdue to\b/gi, replacement: 'observed alongside' },
];

export function sanitizeAssociativeLanguage(text: string): string {
  let out = text;
  for (const { regex, replacement } of FORBIDDEN_CAUSAL_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  return out;
}

// ─── Multi-Dimensional Confidence Evaluator (5 Pillars) ──────────────────────

function pillarStatus(score: number): ConfidencePillar['status'] {
  if (score >= 13) return 'strong';
  if (score >= 8) return 'moderate';
  return 'weak';
}

export function evaluateFindingConfidence(
  evidence: StructuredFindingEvidence
): ConfidenceEvaluation {
  const gatesTriggered: string[] = [];
  const reasons: string[] = [];

  // ── 1. Sample Size (0..20 pts, continuous saturation — not a brittle threshold) ──
  const nBase = evidence.sampleSize.baselineSampleSize;
  const nComp = evidence.sampleSize.comparableSampleSize;
  const nStat = evidence.sampleSize.statisticalSampleSize;
  const nEffective = nBase + 0.5 * nComp + 0.5 * nStat;
  const sampleScore =
    nEffective > 0 ? roundTo(Math.min(20, 20 * (1 - Math.exp(-0.14 * nEffective))), 1) : 0;

  const samplePillar: ConfidencePillar = {
    name: 'Sample Size',
    score: sampleScore,
    maxScore: 20,
    status: pillarStatus(sampleScore),
    rationale: `${nBase} baseline, ${nComp} comparable, and ${nStat} paired statistical observations (effective N = ${roundTo(nEffective, 1)}).`,
  };
  reasons.push(samplePillar.rationale);

  // ── 2. Data Quality (0..20 pts) ─────────────────────────────────────────────
  const {
    completenessPercent,
    presentFactorsCount,
    totalExpectedFactorsCount,
    missingFactors,
    unratedSessionsExcluded,
  } = evidence.dataCompleteness;

  const compFraction = Math.max(0, Math.min(1, completenessPercent / 100));
  const factorFraction =
    totalExpectedFactorsCount > 0 ? presentFactorsCount / totalExpectedFactorsCount : 1;
  const unratedPenalty = Math.min(0.4, unratedSessionsExcluded * 0.08);
  const rawQuality = Math.max(0, Math.min(1, 0.55 * compFraction + 0.45 * factorFraction - unratedPenalty));
  const qualityScore = roundTo(20 * rawQuality, 1);

  const qualityPillar: ConfidencePillar = {
    name: 'Data Quality',
    score: qualityScore,
    maxScore: 20,
    status: pillarStatus(qualityScore),
    rationale:
      missingFactors.length > 0 || unratedSessionsExcluded > 0
        ? `${roundTo(completenessPercent, 0)}% domain completeness with ${presentFactorsCount}/${totalExpectedFactorsCount} context factors recorded (${missingFactors.length} missing, ${unratedSessionsExcluded} unrated sessions excluded).`
        : `${roundTo(completenessPercent, 0)}% domain completeness with all ${presentFactorsCount} context factors recorded.`,
  };
  reasons.push(qualityPillar.rationale);

  // ── 3. Consistency (0..20 pts) ──────────────────────────────────────────────
  const { comparableCount, belowBaselineCount, withinBaselineCount, aboveBaselineCount } =
    evidence.historicalComparisons;
  const cls = evidence.deviation.classification;

  let consistencyPts = 0;
  let consistencyDetail = '';

  if (comparableCount > 0 && cls) {
    const matched = cls.includes('below')
      ? belowBaselineCount
      : cls.includes('above')
        ? aboveBaselineCount
        : withinBaselineCount;
    const matchRatio = matched / comparableCount;
    const countDampener = Math.min(1, comparableCount / 3);
    consistencyPts += 12 * matchRatio * countDampener;
    consistencyDetail = `${matched}/${comparableCount} comparable sessions matched the ${cls.replace('_', ' ')} pattern`;
  } else if (
    evidence.personalBaseline.stdDev != null &&
    evidence.personalBaseline.mean != null &&
    evidence.personalBaseline.mean !== 0
  ) {
    const cv = Math.abs(evidence.personalBaseline.stdDev / evidence.personalBaseline.mean);
    const stabilityPts = Math.max(0, 8 * (1 - Math.min(1, cv / 1.0)));
    consistencyPts += stabilityPts;
    consistencyDetail = `Baseline CV is ${roundTo(cv * 100, 0)}% without KNN comparable-session pool`;
  } else {
    consistencyDetail = 'Limited consistency evidence due to sparse historical comparisons';
  }

  // Trend alignment component (0..8 pts)
  const trend = evidence.personalBaseline.trendDirection;
  let trendConcordancePts = 1;
  if (trend === 'improving' || trend === 'declining') {
    const dev = evidence.deviation.percentDeviation ?? 0;
    const pol = evidence.currentMetric.polarity;
    const devIsImproving =
      pol === 'higher_is_better' ? dev > 0 : pol === 'lower_is_better' ? dev < 0 : false;
    const trendMatchesDeviation =
      (trend === 'improving' && devIsImproving) || (trend === 'declining' && !devIsImproving && dev !== 0);
    trendConcordancePts = trendMatchesDeviation ? 8 : 2;
  } else if (trend === 'stable') {
    trendConcordancePts = cls === 'within' ? 7 : 4;
  }
  consistencyPts += trendConcordancePts;
  const consistencyScore = roundTo(Math.min(20, consistencyPts), 1);

  const consistencyPillar: ConfidencePillar = {
    name: 'Consistency',
    score: consistencyScore,
    maxScore: 20,
    status: pillarStatus(consistencyScore),
    rationale: `${consistencyDetail}; multi-window trend is '${trend}'.`,
  };
  reasons.push(consistencyPillar.rationale);

  // ── 4. Relevance (0..20 pts) ────────────────────────────────────────────────
  const tierPtsMap: Record<ContextRelevanceTier, number> = {
    L1_exact_context: 12,
    exact_domain: 12,
    L2_ball_env_format: 9,
    L3_ball_env: 6,
    relaxed: 4,
    unknown: 2,
  };
  const tier = evidence.historicalComparisons.relevanceTier;
  let relevancePts = tierPtsMap[tier];

  if (
    evidence.historicalComparisons.knnApplied &&
    evidence.historicalComparisons.avgFeatureSimilarityPct != null
  ) {
    relevancePts += Math.min(5, (evidence.historicalComparisons.avgFeatureSimilarityPct / 100) * 5);
  } else if (comparableCount > 0) {
    relevancePts += 2;
  }

  const daysSince = evidence.historicalComparisons.daysSinceLatestComparison;
  if (daysSince != null) {
    if (daysSince <= 14) relevancePts += 3;
    else if (daysSince <= 45) relevancePts += 2;
    else if (daysSince <= 120) relevancePts += 1;
  } else if (nBase >= 3) {
    // Baseline recency fallback if no separate comparable pool
    relevancePts += 2;
  }
  const relevanceScore = roundTo(Math.min(20, relevancePts), 1);

  const relevancePillar: ConfidencePillar = {
    name: 'Relevance',
    score: relevanceScore,
    maxScore: 20,
    status: pillarStatus(relevanceScore),
    rationale: `Context tier '${tier}' (${evidence.historicalComparisons.compatibleContextLabel})${
      evidence.historicalComparisons.avgFeatureSimilarityPct != null
        ? `, avg KNN feature similarity ${evidence.historicalComparisons.avgFeatureSimilarityPct}%`
        : ''
    }.`,
  };
  reasons.push(relevancePillar.rationale);

  // ── 5. Statistical Uncertainty (0..20 pts, higher = lower uncertainty) ──────
  let uncertaintyPts = 0;
  const uncertaintyNotes: string[] = [];

  if (
    nBase >= 2 &&
    evidence.personalBaseline.stdDev != null &&
    evidence.personalBaseline.mean != null
  ) {
    const denom = Math.max(1, Math.abs(evidence.personalBaseline.mean));
    const rse = evidence.personalBaseline.stdDev / (Math.sqrt(nBase) * denom);
    const precisionPts = 8 * Math.max(0, 1 - Math.min(1, rse * 2.2));
    uncertaintyPts += precisionPts;
    uncertaintyNotes.push(`relative SE ${roundTo(rse * 100, 1)}%`);
  } else {
    uncertaintyNotes.push('baseline standard error unavailable');
  }

  const { bestPValue, bestRSquared, adequateRelationshipsCount } = evidence.statisticalFindings;
  if (adequateRelationshipsCount > 0 && bestPValue !== null) {
    const r2Bonus = bestRSquared != null ? 3 * bestRSquared : 0;
    if (bestPValue < 0.01) {
      uncertaintyPts += 9 + r2Bonus;
      uncertaintyNotes.push(`strong statistical precision (best p = ${bestPValue})`);
    } else if (bestPValue < 0.05) {
      uncertaintyPts += 6 + r2Bonus;
      uncertaintyNotes.push(`moderate statistical precision (best p = ${bestPValue})`);
    } else if (bestPValue < 0.15) {
      uncertaintyPts += 3 + r2Bonus * 0.5;
      uncertaintyNotes.push(`borderline statistical uncertainty (best p = ${bestPValue})`);
    } else {
      uncertaintyNotes.push(`high statistical uncertainty (best p = ${bestPValue})`);
    }
  } else if (evidence.deviation.zScore != null && Math.abs(evidence.deviation.zScore) >= 1.5 && nBase >= 4) {
    uncertaintyPts += 4;
    uncertaintyNotes.push(`clear z-score signal (z = ${evidence.deviation.zScore}) without bivariate model`);
  } else {
    uncertaintyNotes.push('no statistically adequate relationship evidence');
  }

  const statScore = roundTo(Math.min(20, uncertaintyPts), 1);
  const uncertaintyPillar: ConfidencePillar = {
    name: 'Statistical Uncertainty',
    score: statScore,
    maxScore: 20,
    status: pillarStatus(statScore),
    rationale: `Lower uncertainty scores higher: ${uncertaintyNotes.join('; ')}.`,
  };
  reasons.push(uncertaintyPillar.rationale);

  // ── Overall Composite Score & Multi-Dimensional Classification ────────────
  const totalScore = Math.round(
    sampleScore + qualityScore + consistencyScore + relevanceScore + statScore
  );

  let level: ConfidenceCategory;

  if (evidence.currentMetric.value === null) {
    level = 'insufficient';
    gatesTriggered.push('Current target metric is missing (null).');
  } else if (nBase < 2 && nComp < 2) {
    level = 'insufficient';
    gatesTriggered.push(`Only ${nBase} baseline and ${nComp} comparable observations recorded.`);
  } else if (totalScore < 25) {
    level = 'insufficient';
    gatesTriggered.push(`Combined multi-factor confidence score (${totalScore}/100) below 25 minimum threshold.`);
  } else if (
    totalScore >= 72 &&
    sampleScore >= 11 &&
    qualityScore >= 13 &&
    consistencyScore >= 12 &&
    relevanceScore >= 13 &&
    statScore >= 12 &&
    completenessPercent >= 70
  ) {
    level = 'high';
  } else if (totalScore >= 46) {
    // High overall points still require minimum quality and relevance before reaching Moderate
    if (qualityScore < 7 || relevanceScore < 6) {
      level = 'low';
      gatesTriggered.push(
        `Score ${totalScore}/100 downgraded to 'low' due to weak ${
          qualityScore < 7 ? 'data quality' : 'context relevance'
        }.`
      );
    } else {
      level = 'moderate';
      if (totalScore >= 72) {
        const weakPillars: string[] = [];
        if (sampleScore < 11) weakPillars.push('sample size');
        if (qualityScore < 13 || completenessPercent < 70) weakPillars.push('data quality');
        if (consistencyScore < 12) weakPillars.push('consistency');
        if (relevanceScore < 13) weakPillars.push('context relevance');
        if (statScore < 12) weakPillars.push('statistical uncertainty');
        if (weakPillars.length > 0) {
          gatesTriggered.push(
            `Composite score (${totalScore}/100) capped at 'moderate' due to weaker pillar(s): ${weakPillars.join(', ')}.`
          );
        }
      }
    }
  } else {
    level = 'low';
    if (nBase >= 15) {
      gatesTriggered.push(
        `Despite large sample count (${nBase}), confidence settled at 'low' (${totalScore}/100) across quality, consistency, relevance, and statistical uncertainty.`
      );
    }
  }

  return {
    level,
    score: totalScore,
    pillars: {
      sampleSize: samplePillar,
      dataQuality: qualityPillar,
      consistency: consistencyPillar,
      relevance: relevancePillar,
      statisticalUncertainty: uncertaintyPillar,
    },
    gatesTriggered,
    reasons: [...reasons, ...gatesTriggered],
  };
}

// ─── 5-Question Deterministic Insight Communication Builder ─────────────────

export function buildInsightCommunication(
  evidence: StructuredFindingEvidence,
  confidence: ConfidenceEvaluation
): InsightCommunication {
  const m = evidence.currentMetric;
  const b = evidence.personalBaseline;
  const d = evidence.deviation;

  // 1. What happened?
  const whatHappened = sanitizeAssociativeLanguage(
    m.value !== null
      ? `${evidence.observation.summary} (${m.label}: ${m.value}${m.unit && m.unit !== 'count' ? ` ${labelForUnit(m.unit)}` : ''}).`
      : `${evidence.observation.summary} However, ${m.label} could not be computed due to unrecorded primary measurement.`
  );

  // 2. What changed?
  let whatChanged: string;
  if (m.value === null || !b.sufficient || b.mean === null) {
    const nBase = evidence.sampleSize.baselineSampleSize;
    whatChanged = `Baseline change cannot be reliably established (${nBase} observation${
      nBase === 1 ? '' : 's'
    } in ${b.window} window ${b.periodStart} to ${b.periodEnd}).`;
  } else {
    const devText =
      d.percentDeviation != null
        ? `${d.percentDeviation >= 0 ? '+' : ''}${d.percentDeviation}%`
        : d.directionLabel;
    const pctText = d.currentPercentile != null ? ` (${d.currentPercentile}th percentile)` : '';
    const trendText = b.trendDirection !== 'insufficient_data' ? `; recent trend is ${b.trendDirection}` : '';
    whatChanged = `${m.label} was ${devText} vs. your ${b.window} personal baseline mean of ${b.mean} (median ${b.median}, EWMA ${b.ewma})${pctText}${trendText}.`;
  }

  // 3. What evidence supports the finding?
  const evParts: string[] = [
    `Sample coverage: ${evidence.sampleSize.baselineSampleSize} baseline record(s) (${b.periodStart} to ${b.periodEnd})`,
  ];
  if (evidence.historicalComparisons.comparableCount > 0) {
    const hc = evidence.historicalComparisons;
    evParts.push(
      `${hc.comparableCount} compatible historical comparison(s) in '${hc.compatibleContextLabel}'` +
        (hc.avgComparableOutcome != null ? ` (mean ${hc.avgComparableOutcome})` : '')
    );
  }
  const adeqStats = evidence.statisticalFindings.findings.filter(f => f.adequateSample && f.pearson);
  if (adeqStats.length > 0) {
    const top = adeqStats[0];
    evParts.push(
      `${adeqStats.length} statistically adequate association(s) — strongest: ${top.title} (Pearson r = ${top.pearson!.r}${
        top.spearman ? `, Spearman rho = ${top.spearman.r}` : ''
      }, n = ${top.sampleSize})`
    );
  }
  if (evidence.candidateContributingFactors.length > 0) {
    const topFactors = evidence.candidateContributingFactors
      .slice(0, 3)
      .map(
        f =>
          `${f.label} (${f.currentValue} vs baseline ${f.baselineMean ?? '—'}${
            f.percentDeviation != null ? `, ${f.percentDeviation >= 0 ? '+' : ''}${f.percentDeviation}%` : ''
          })`
      )
      .join('; ');
    evParts.push(`Candidate observational factors: ${topFactors}`);
  }
  const supportingEvidence = sanitizeAssociativeLanguage(`${evParts.join('. ')}.`);

  // 4. What remains unknown?
  const unknownParts: string[] = [];
  if (evidence.dataCompleteness.missingFactors.length > 0) {
    unknownParts.push(`Missing context measurements: ${evidence.dataCompleteness.missingFactors.join(', ')}`);
  }
  if (evidence.dataCompleteness.unratedSessionsExcluded > 0) {
    unknownParts.push(
      `${evidence.dataCompleteness.unratedSessionsExcluded} unrated training session(s) were excluded rather than estimated`
    );
  }
  unknownParts.push(...evidence.limitations);
  const whatRemainsUnknown = sanitizeAssociativeLanguage(unknownParts.join(' · '));

  // 5. How confident is ELEVN?
  const levelLabel = confidence.level.toUpperCase();
  const pillarList = [
    `Sample Size ${confidence.pillars.sampleSize.score}/20`,
    `Data Quality ${confidence.pillars.dataQuality.score}/20`,
    `Consistency ${confidence.pillars.consistency.score}/20`,
    `Relevance ${confidence.pillars.relevance.score}/20`,
    `Statistical Precision ${confidence.pillars.statisticalUncertainty.score}/20`,
  ].join(', ');
  const gateNote =
    confidence.gatesTriggered.length > 0 ? ` Gate note: ${confidence.gatesTriggered.join(' ')}` : '';
  const confidenceAssessment = sanitizeAssociativeLanguage(
    `${levelLabel} confidence (${confidence.score}/100) across 5 pillars [${pillarList}].${gateNote}`
  );

  return {
    whatHappened: sanitizeAssociativeLanguage(whatHappened),
    whatChanged: sanitizeAssociativeLanguage(whatChanged),
    supportingEvidence,
    whatRemainsUnknown,
    confidenceAssessment,
  };
}

export function assembleDeterministicFindingPackage(
  evidenceInput: Omit<StructuredFindingEvidence, 'limitations'> & { limitations?: string[] }
): DeterministicFindingPackage {
  const baseLimitations = evidenceInput.limitations ? [...evidenceInput.limitations] : [];
  const causalityNotice =
    'Observational evidence only — ELEVN identifies associations and patterns without claiming causation.';
  if (!baseLimitations.some(l => l.toLowerCase().includes('causation'))) {
    baseLimitations.unshift(causalityNotice);
  }

  const evidence: StructuredFindingEvidence = {
    ...evidenceInput,
    limitations: baseLimitations.map(sanitizeAssociativeLanguage),
  };

  const confidence = evaluateFindingConfidence(evidence);
  const communication = buildInsightCommunication(evidence, confidence);

  return { evidence, confidence, communication };
}
