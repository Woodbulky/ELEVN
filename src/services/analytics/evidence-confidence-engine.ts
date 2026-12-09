import { and, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { schema } from '@/lib/db';
import { NotFoundAppError } from '@/lib/errors/categories';
import { auditDataQuality } from '@/lib/data-quality/service';
import { oversToBalls } from '@/engines/cricket-metrics';
import { classifyDeviation } from '@/engines/personal-baseline';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  FieldingPerformance,
  Match,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import type { DataClass } from '@/types';
import {
  buildCricketContextIdentity,
  type CricketContextIdentity,
} from './cricket-performance';
import {
  computeAllPersonalBaselines,
  computeMultiWindowBaseline,
  type BaselineWindow,
  type DatedObservation,
  type MetricPolarity,
  type MultiWindowMetricBaseline,
} from './personal-baseline-engine';
import {
  findComparableMatches,
  findComparableTrainingSessions,
} from './comparable-sessions';
import {
  computePerformanceRelationships,
  type RelationshipEvidenceItem,
} from './performance-relationships';
import {
  assembleDeterministicFindingPackage,
  type ContextRelevanceTier,
  type DeterministicFindingPackage,
  type StructuredFindingEvidence,
} from './confidence-rubric';
import {
  type AnalyticsScopeParams,
  resolveAnalyticsContext,
  roundTo,
  todayIsoDate,
} from './utils';

// ─── Full Dataset Bundle Type ───────────────────────────────────────────────

export interface CompleteAnalyticsDataset {
  matches: Match[];
  battingPerformances: BattingPerformance[];
  bowlingPerformances: BowlingPerformance[];
  fieldingPerformances: FieldingPerformance[];
  activitySessions: ActivitySession[];
  cricketSkillTraining: CricketSkillTraining[];
  physicalTraining: PhysicalTraining[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
}

export type MatchEvidenceMetric = 'batting_strike_rate' | 'batting_runs' | 'bowling_economy';
export type AthleticEvidenceMetric =
  | 'physical_daily_load'
  | 'strength_volume_kg'
  | 'running_pace_min_per_km'
  | 'conditioning_duration_minutes'
  | 'mobility_duration_minutes';
export type RecoveryEvidenceMetric =
  | 'sleep_duration_hours'
  | 'energy'
  | 'fatigue'
  | 'soreness'
  | 'stress';

// ─── Shared Mapping Helpers ─────────────────────────────────────────────────

function mapRelationshipsToFindings(
  items: RelationshipEvidenceItem[]
): StructuredFindingEvidence['statisticalFindings'] {
  const mapped = items.map(r => {
    const p = r.statistics?.pearson ?? null;
    const sp = r.statistics?.spearman ?? null;
    const reg = r.statistics?.regression ?? null;
    return {
      id: r.id,
      title: r.title,
      factorLabel: r.factorLabel,
      targetLabel: r.targetLabel,
      lagDays: r.lagDays,
      sampleSize: r.numberOfRecords,
      adequateSample: r.adequateSample,
      pearson: p,
      spearman: sp,
      regression: reg,
      summary: r.conclusion,
    };
  });

  const adequate = mapped.filter(m => m.adequateSample);
  const pVals = adequate.map(m => m.pearson?.pValue).filter((v): v is number => v != null);
  const r2Vals = adequate.map(m => m.regression?.rSquared).filter((v): v is number => v != null);
  const maxStatN = mapped.length > 0 ? Math.max(...mapped.map(m => m.sampleSize)) : 0;

  // Sort adequate & stronger p-values first for clean narrative surfacing
  mapped.sort((a, b) => {
    if (a.adequateSample !== b.adequateSample) return a.adequateSample ? -1 : 1;
    const pa = a.pearson?.pValue ?? 1;
    const pb = b.pearson?.pValue ?? 1;
    return pa - pb;
  });

  return {
    relationshipsEvaluated: mapped.length,
    adequateRelationshipsCount: adequate.length,
    bestPValue: pVals.length > 0 ? Math.min(...pVals) : null,
    bestRSquared: r2Vals.length > 0 ? Math.max(...r2Vals) : null,
    findings: mapped,
    ...(maxStatN >= 0 ? {} : {}),
  };
}

function buildFactorDeviations(
  factorDefs: Array<{
    name: string;
    label: string;
    unit: string;
    currentValue: number | null;
    historicalObservations: DatedObservation[];
    referenceDate: string;
    polarity: MetricPolarity;
  }>
): {
  factors: StructuredFindingEvidence['candidateContributingFactors'];
  missingFactors: string[];
  presentCount: number;
} {
  const factors: StructuredFindingEvidence['candidateContributingFactors'] = [];
  const missingFactors: string[] = [];

  for (const def of factorDefs) {
    if (def.currentValue == null || !Number.isFinite(def.currentValue)) {
      missingFactors.push(def.label);
      continue;
    }

    const base = computeMultiWindowBaseline({
      metric: def.name,
      label: def.label,
      domain: 'recovery',
      unit: def.unit,
      polarity: def.polarity,
      observations: def.historicalObservations,
      referenceDate: def.referenceDate,
    }).windows['28d'];

    const baselineMean = base.mean;
    const pctDev =
      baselineMean != null && baselineMean !== 0
        ? roundTo(((def.currentValue - baselineMean) / Math.abs(baselineMean)) * 100, 1)
        : null;

    const absPct = pctDev != null ? Math.abs(pctDev) : 0;
    const relevance: 'high' | 'moderate' | 'low' =
      absPct >= 15 ? 'high' : absPct >= 5 ? 'moderate' : 'low';

    factors.push({
      name: def.name,
      label: def.label,
      currentValue: roundTo(def.currentValue, 2),
      baselineMean,
      percentDeviation: pctDev,
      unit: def.unit,
      relevance,
      observationalNote:
        baselineMean != null && pctDev != null
          ? `${def.label} was ${pctDev >= 0 ? '+' : ''}${pctDev}% vs 28d baseline (${def.currentValue} vs ${baselineMean}). Observational co-occurrence only.`
          : `${def.label} recorded at ${def.currentValue} (baseline mean unavailable for comparison).`,
    });
  }

  return {
    factors,
    missingFactors,
    presentCount: factorDefs.length - missingFactors.length,
  };
}

function daysBetweenIso(earlierDate: string, laterDate: string): number | null {
  if (!earlierDate || !laterDate) return null;
  const t1 = Date.parse(`${earlierDate}T00:00:00Z`);
  const t2 = Date.parse(`${laterDate}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
  return Math.max(0, Math.round((t2 - t1) / 86400000));
}

function selectPreferredWindow(
  multi: MultiWindowMetricBaseline,
  preferred: BaselineWindow = '28d'
) {
  if (multi.windows[preferred].sufficient) return multi.windows[preferred];
  if (multi.windows['all'].sufficient) return multi.windows['all'];
  if (multi.windows['14d'].sufficient) return multi.windows['14d'];
  return multi.windows[preferred];
}

// ─── 1. Cricket Match Finding Evidence Builder ──────────────────────────────

export function generateMatchFindingFromDataset(
  matchId: string,
  dataset: CompleteAnalyticsDataset,
  options?: {
    metric?: MatchEvidenceMetric;
    strictContext?: boolean;
    completenessPercentOverride?: number;
  }
): DeterministicFindingPackage {
  const match = dataset.matches.find(m => m.id === matchId);
  if (!match) {
    throw new NotFoundAppError(`Match '${matchId}' not found.`);
  }

  const context: CricketContextIdentity = buildCricketContextIdentity(match);
  const bat = dataset.battingPerformances.find(b => b.matchId === matchId);
  const bowl = dataset.bowlingPerformances.find(bw => bw.matchId === matchId);

  const validBat =
    bat &&
    bat.dismissal !== 'Did Not Bat' &&
    !(bat.runs === 0 && bat.balls === 0 && bat.dismissal === 'Not Out');
  const bowlBalls = bowl ? oversToBalls(bowl.overs) : 0;

  let chosenMetric: MatchEvidenceMetric = options?.metric ?? 'batting_strike_rate';
  if (!options?.metric) {
    if (validBat && bat!.balls > 0) chosenMetric = 'batting_strike_rate';
    else if (validBat) chosenMetric = 'batting_runs';
    else if (bowl && bowlBalls > 0) chosenMetric = 'bowling_economy';
  }

  // Extract historical baseline observations strictly within compatible context up to match.date
  const baselinesReport = computeAllPersonalBaselines(
    {
      matches: dataset.matches,
      battingPerformances: dataset.battingPerformances,
      bowlingPerformances: dataset.bowlingPerformances,
      fieldingPerformances: dataset.fieldingPerformances,
      physicalTraining: dataset.physicalTraining,
      activitySessions: dataset.activitySessions,
      sleepRecords: dataset.sleepRecords,
      recoveryRecords: dataset.recoveryRecords,
    },
    {
      referenceDate: match.date,
      domain: 'cricket',
      cricketFilter: { contextSignature: context.contextSignature },
    }
  );

  const ctxGroup = baselinesReport.cricket.byContext[0];
  let multiMetric: MultiWindowMetricBaseline | undefined;
  let currentValue: number | null = null;
  let observationSummary = `Match vs ${match.opponent || 'Opponent'} (${context.contextLabel}) on ${match.date}`;

  if (chosenMetric === 'batting_strike_rate') {
    multiMetric = ctxGroup?.batting.find(m => m.metric.startsWith('cricket:batting_strike_rate@'));
    currentValue = validBat && bat!.balls > 0 ? roundTo((bat!.runs / bat!.balls) * 100, 1) : null;
    if (validBat) {
      observationSummary = `Scored ${bat!.runs} (${bat!.balls} balls) vs ${match.opponent || 'Opponent'} in ${context.contextLabel} on ${match.date}`;
    }
  } else if (chosenMetric === 'batting_runs') {
    multiMetric = ctxGroup?.batting.find(m => m.metric.startsWith('cricket:batting_runs@'));
    currentValue = validBat ? bat!.runs : null;
    if (validBat) {
      observationSummary = `Scored ${bat!.runs} runs vs ${match.opponent || 'Opponent'} in ${context.contextLabel} on ${match.date}`;
    }
  } else {
    multiMetric = ctxGroup?.bowling.find(m => m.metric.startsWith('cricket:bowling_economy@'));
    currentValue = bowl && bowlBalls > 0 ? roundTo(bowl.runsConceded / (bowlBalls / 6), 2) : null;
    if (bowl && bowlBalls > 0) {
      observationSummary = `Bowled ${bowl.overs} overs for ${bowl.runsConceded} runs (${bowl.wickets || 0}w) vs ${match.opponent || 'Opponent'} in ${context.contextLabel} on ${match.date}`;
    }
  }

  // Fallback blank baseline container if metric had 0 history
  const selectedWin = multiMetric
    ? selectPreferredWindow(multiMetric, '28d')
    : computeMultiWindowBaseline({
        metric: `cricket:${chosenMetric}@${context.contextSignature}`,
        label: chosenMetric,
        domain: 'cricket',
        unit: chosenMetric === 'bowling_economy' ? 'runs_per_over' : chosenMetric === 'batting_runs' ? 'count' : 'runs_per_100_balls',
        polarity: chosenMetric === 'bowling_economy' ? 'lower_is_better' : 'higher_is_better',
        observations: [],
        referenceDate: match.date,
      }).windows['28d'];

  // Historical comparisons via transparent filtering + scaled KNN
  const comparableRes = findComparableMatches(
    matchId,
    {
      matches: dataset.matches,
      battingPerformances: dataset.battingPerformances,
      bowlingPerformances: dataset.bowlingPerformances,
      fieldingPerformances: dataset.fieldingPerformances,
      activitySessions: dataset.activitySessions,
      sleepRecords: dataset.sleepRecords,
      recoveryRecords: dataset.recoveryRecords,
    },
    { k: 5, strictContext: options?.strictContext ?? true, historicalOnly: true }
  );

  // Count how many comparable outcomes match below / within / above baseline
  let belowCount = 0;
  let withinCount = 0;
  let aboveCount = 0;
  const comparableOutcomeValues: number[] = [];

  for (const cm of comparableRes.comparableMatches) {
    const val =
      chosenMetric === 'batting_strike_rate'
        ? cm.outcome.strikeRate
        : chosenMetric === 'batting_runs'
          ? cm.outcome.runs
          : cm.outcome.economy;
    if (val == null) continue;
    comparableOutcomeValues.push(val);

    if (selectedWin.mean != null) {
      if (selectedWin.stdDev != null && selectedWin.stdDev > 0) {
        const z = (val - selectedWin.mean) / selectedWin.stdDev;
        const c = classifyDeviation(z);
        if (c.includes('below')) belowCount++;
        else if (c.includes('above')) aboveCount++;
        else withinCount++;
      } else {
        const pct = selectedWin.mean !== 0 ? ((val - selectedWin.mean) / Math.abs(selectedWin.mean)) * 100 : 0;
        if (pct < -10) belowCount++;
        else if (pct > 10) aboveCount++;
        else withinCount++;
      }
    }
  }

  const similarities = comparableRes.comparableMatches
    .map(c => c.featureSimilarityPct)
    .filter((v): v is number => v != null);
  const avgSimilarityPct =
    similarities.length > 0 ? roundTo(similarities.reduce((a, b) => a + b, 0) / similarities.length, 1) : null;

  const latestCompDate = comparableRes.comparableMatches[0]?.date ?? null;
  const daysSinceComp = latestCompDate ? daysBetweenIso(latestCompDate, match.date) : null;

  // Context-isolated statistical relationships matching chosen metric
  const relReport = computePerformanceRelationships(
    {
      matches: dataset.matches,
      battingPerformances: dataset.battingPerformances,
      bowlingPerformances: dataset.bowlingPerformances,
      activitySessions: dataset.activitySessions,
      cricketSkillTraining: dataset.cricketSkillTraining,
      physicalTraining: dataset.physicalTraining,
      sleepRecords: dataset.sleepRecords,
      recoveryRecords: dataset.recoveryRecords,
    },
    {
      referenceDate: match.date,
      cricketFilter: { contextSignature: context.contextSignature },
    }
  );

  const relevantRelItems = relReport.relationships.filter(r => {
    if (chosenMetric === 'bowling_economy') return r.id.includes('vs_bowling_economy');
    if (chosenMetric === 'batting_runs') return r.id.includes('vs_batting_runs') || r.id.includes('vs_batting_sr');
    return r.id.includes('vs_batting_sr');
  });
  const statFindings = mapRelationshipsToFindings(relevantRelItems);

  // Candidate contributing factors evaluated cleanly against 28d historical baseline
  const tf = comparableRes.target.features;
  const priorDateLimit = match.date;
  const sleepObs = dataset.sleepRecords
    .filter(s => s.date <= priorDateLimit)
    .map(s => ({ date: s.date, value: s.durationHours }));
  const energyObs = dataset.recoveryRecords
    .filter(r => r.date <= priorDateLimit && r.energy != null)
    .map(r => ({ date: r.date, value: r.energy! }));
  const fatigueObs = dataset.recoveryRecords
    .filter(r => r.date <= priorDateLimit && r.fatigue != null)
    .map(r => ({ date: r.date, value: r.fatigue! }));
  const intensityObs = dataset.matches
    .filter(m => m.date <= priorDateLimit && m.matchIntensity != null)
    .map(m => ({ date: m.date, value: m.matchIntensity! }));

  const { factors, missingFactors, presentCount } = buildFactorDeviations([
    { name: 'sleep_duration', label: 'Previous Night Sleep', unit: 'hours', currentValue: tf.sleepHours, historicalObservations: sleepObs, referenceDate: match.date, polarity: 'higher_is_better' },
    { name: 'recovery_energy', label: 'Recovery Energy', unit: 'scale_1_10', currentValue: tf.recoveryEnergy, historicalObservations: energyObs, referenceDate: match.date, polarity: 'higher_is_better' },
    { name: 'fatigue', label: 'Fatigue Level', unit: 'scale_1_10', currentValue: tf.fatigue, historicalObservations: fatigueObs, referenceDate: match.date, polarity: 'lower_is_better' },
    { name: 'session_intensity', label: 'Match Intensity', unit: 'scale_1_10', currentValue: tf.sessionIntensity, historicalObservations: intensityObs, referenceDate: match.date, polarity: 'neutral' },
    { name: 'prior_7d_load', label: 'Prior 7d Training Load', unit: 'rpe_x_minutes', currentValue: tf.previousTrainingLoad, historicalObservations: [], referenceDate: match.date, polarity: 'neutral' },
  ]);

  const expectedFactorsCount = 5;
  const factorCompleteness = roundTo((presentCount / expectedFactorsCount) * 100, 1);
  const completenessPercent = options?.completenessPercentOverride ?? factorCompleteness;

  const unratedIn7d = dataset.activitySessions.filter(
    s => s.date < match.date && s.rpe == null
  ).length;

  const limitations = [
    ...comparableRes.limitations,
    `Baseline and statistical checks are restricted strictly to compatible context '${context.contextLabel}' (${comparableRes.filterTrace.mixedContextsExcludedCount} incompatible context matches excluded).`,
  ];
  if (missingFactors.length > 0) {
    limitations.push(`Unrecorded pre-match factors (${missingFactors.join(', ')}) weaken certainty without implying poor performance.`);
  }

  return assembleDeterministicFindingPackage({
    observation: {
      findingId: `finding-match-${match.id}-${chosenMetric}`,
      domain: 'cricket',
      summary: observationSummary,
      date: match.date,
      contextLabel: context.contextLabel,
      contextSignature: context.contextSignature,
      recordStatus: 'active',
    },
    currentMetric: {
      name: selectedWin.metric,
      label: selectedWin.label,
      value: currentValue,
      unit: selectedWin.unit,
      polarity: selectedWin.polarity,
    },
    personalBaseline: {
      window: selectedWin.window,
      periodStart: selectedWin.periodStart,
      periodEnd: selectedWin.periodEnd,
      mean: selectedWin.mean,
      median: selectedWin.median,
      rollingAverage: selectedWin.rollingAverage,
      stdDev: selectedWin.stdDev,
      ewma: selectedWin.ewma,
      percentiles: selectedWin.percentiles,
      sufficient: selectedWin.sufficient,
      sufficiency: selectedWin.sufficiency,
      trendDirection: selectedWin.trendDirection,
    },
    deviation: {
      absoluteDeviation: selectedWin.absoluteDeviation,
      percentDeviation: selectedWin.percentDeviation,
      zScore: selectedWin.zScore,
      currentPercentile: selectedWin.currentPercentile,
      classification: selectedWin.deviationClassification,
      directionLabel:
        selectedWin.percentDeviation != null
          ? `${selectedWin.percentDeviation >= 0 ? 'Above' : 'Below'} baseline`
          : 'Unavailable',
    },
    historicalComparisons: {
      relevanceTier: comparableRes.filterTrace.filterTierUsed as ContextRelevanceTier,
      compatibleContextLabel: context.contextLabel,
      incompatibleContextsExcluded: comparableRes.filterTrace.mixedContextsExcludedCount,
      knnApplied: comparableRes.knnValidation.knnApplied,
      knnBlockedReason: comparableRes.knnValidation.knnBlockedReason,
      comparableCount: comparableRes.comparableMatches.length,
      belowBaselineCount: belowCount,
      withinBaselineCount: withinCount,
      aboveBaselineCount: aboveCount,
      avgComparableOutcome:
        comparableOutcomeValues.length > 0
          ? roundTo(comparableOutcomeValues.reduce((a, b) => a + b, 0) / comparableOutcomeValues.length, 2)
          : null,
      avgFeatureSimilarityPct: avgSimilarityPct,
      daysSinceLatestComparison: daysSinceComp,
      neighborsPreview: comparableRes.comparableMatches.map(cm => ({
        id: cm.matchId,
        date: cm.date,
        label: `vs ${cm.opponent || 'Opponent'}`,
        outcomeValue:
          chosenMetric === 'batting_strike_rate'
            ? cm.outcome.strikeRate
            : chosenMetric === 'batting_runs'
              ? cm.outcome.runs
              : cm.outcome.economy,
        distance: cm.distance,
        similarityPct: cm.featureSimilarityPct,
      })),
    },
    sampleSize: {
      baselineSampleSize: selectedWin.sampleSize,
      comparableSampleSize: comparableRes.comparableMatches.length,
      statisticalSampleSize:
        statFindings.findings.length > 0
          ? Math.max(...statFindings.findings.map(f => f.sampleSize))
          : 0,
      totalContextRecords: comparableRes.filterTrace.compatibleCandidatesCount + 1,
      effectiveSampleLabel: selectedWin.sufficiencyMessage,
    },
    statisticalFindings: statFindings,
    dataCompleteness: {
      completenessPercent,
      presentFactorsCount: presentCount,
      totalExpectedFactorsCount: expectedFactorsCount,
      missingFactors,
      unratedSessionsExcluded: unratedIn7d,
      incompleteWarnings: missingFactors.map(f => `Missing ${f}`),
    },
    candidateContributingFactors: factors,
    limitations,
  });
}

// ─── 2. Athletic Development & Recovery Finding Evidence Builders ───────────

export function generateDomainMetricFindingFromDataset(
  domain: 'athletic' | 'recovery',
  metricKey: AthleticEvidenceMetric | RecoveryEvidenceMetric,
  dataset: CompleteAnalyticsDataset,
  options?: {
    referenceDate?: string;
    window?: BaselineWindow;
    completenessPercentOverride?: number;
  }
): DeterministicFindingPackage {
  const referenceDate = todayIsoDate(options?.referenceDate);
  const fullBaselines = computeAllPersonalBaselines(
    {
      matches: dataset.matches,
      battingPerformances: dataset.battingPerformances,
      bowlingPerformances: dataset.bowlingPerformances,
      fieldingPerformances: dataset.fieldingPerformances,
      physicalTraining: dataset.physicalTraining,
      activitySessions: dataset.activitySessions,
      sleepRecords: dataset.sleepRecords,
      recoveryRecords: dataset.recoveryRecords,
    },
    { referenceDate, domain }
  );

  const allMulti: MultiWindowMetricBaseline[] =
    domain === 'athletic'
      ? [
          ...fullBaselines.athleticDevelopment.strengthTraining,
          ...fullBaselines.athleticDevelopment.running,
          ...fullBaselines.athleticDevelopment.conditioning,
          ...fullBaselines.athleticDevelopment.mobility,
          ...fullBaselines.athleticDevelopment.physicalWorkload,
        ]
      : [
          ...fullBaselines.recovery.sleep,
          ...fullBaselines.recovery.energy,
          ...fullBaselines.recovery.fatigue,
          ...fullBaselines.recovery.soreness,
          ...fullBaselines.recovery.stress,
        ];

  const targetMetricId = `${domain}:${metricKey}`;
  const foundMulti = allMulti.find(m => m.metric === targetMetricId) ?? allMulti[0];
  const preferredWindow = options?.window ?? (domain === 'recovery' ? '7d' : '28d');
  const selectedWin = foundMulti ? selectPreferredWindow(foundMulti, preferredWindow) : undefined;

  if (!selectedWin) {
    throw new NotFoundAppError(`Metric '${metricKey}' not found in domain '${domain}'.`);
  }

  const relReport = computePerformanceRelationships(
    {
      matches: dataset.matches,
      battingPerformances: dataset.battingPerformances,
      bowlingPerformances: dataset.bowlingPerformances,
      activitySessions: dataset.activitySessions,
      cricketSkillTraining: dataset.cricketSkillTraining,
      physicalTraining: dataset.physicalTraining,
      sleepRecords: dataset.sleepRecords,
      recoveryRecords: dataset.recoveryRecords,
    },
    { referenceDate }
  );

  const relevantRels = relReport.relationships.filter(r =>
    domain === 'athletic'
      ? r.category === 'recovery_and_training_rpe' || r.id.includes('physical')
      : r.category === 'recovery_and_training_rpe'
  );
  const statFindings = mapRelationshipsToFindings(relevantRels);

  // Comparable physical sessions if athletic and physical session exists
  const targetPhysSession =
    domain === 'athletic'
      ? [...dataset.activitySessions]
          .filter(s => s.trainingDomain !== 'CRICKET_SKILL' && s.date <= referenceDate)
          .sort((a, b) => b.date.localeCompare(a.date))[0]
      : undefined;

  const compTrainRes = targetPhysSession
    ? findComparableTrainingSessions(targetPhysSession.id, {
        activitySessions: dataset.activitySessions,
        sleepRecords: dataset.sleepRecords,
        recoveryRecords: dataset.recoveryRecords,
      })
    : null;

  let belowCount = 0;
  let withinCount = 0;
  let aboveCount = 0;
  if (compTrainRes && selectedWin.mean != null) {
    for (const s of compTrainRes.comparableSessions) {
      const val = s.sessionLoad;
      if (val == null) continue;
      if (val < selectedWin.mean * 0.9) belowCount++;
      else if (val > selectedWin.mean * 1.1) aboveCount++;
      else withinCount++;
    }
  }

  const unratedCount = dataset.activitySessions.filter(
    s => s.trainingDomain !== 'CRICKET_SKILL' && s.rpe == null
  ).length;
  const missingDistanceRuns = dataset.physicalTraining.filter(
    p => p.modality === 'running' && (p.distanceMeters == null || p.distanceMeters <= 0)
  ).length;

  const missingFactors: string[] = [];
  if (dataset.sleepRecords.length === 0) missingFactors.push('Sleep Logs');
  if (dataset.recoveryRecords.length === 0) missingFactors.push('Recovery Ratings');
  if (domain === 'athletic' && metricKey === 'running_pace_min_per_km' && missingDistanceRuns > 0) {
    missingFactors.push(`${missingDistanceRuns} run(s) missing distance`);
  }

  const expectedDomains = 2;
  const presentDomains = (dataset.sleepRecords.length > 0 ? 1 : 0) + (dataset.recoveryRecords.length > 0 ? 1 : 0);
  const completenessPercent =
    options?.completenessPercentOverride ?? roundTo((presentDomains / expectedDomains) * 100, 1);

  return assembleDeterministicFindingPackage({
    observation: {
      findingId: `finding-${domain}-${metricKey}-${referenceDate}`,
      domain,
      summary: `${selectedWin.label} evaluated across ${selectedWin.window} window ending ${referenceDate}`,
      date: selectedWin.currentDate || referenceDate,
      contextLabel: domain === 'athletic' ? 'Physical Training Domain' : 'Recovery & Readiness Domain',
      recordStatus: 'active',
    },
    currentMetric: {
      name: selectedWin.metric,
      label: selectedWin.label,
      value: selectedWin.currentValue,
      unit: selectedWin.unit,
      polarity: selectedWin.polarity,
    },
    personalBaseline: {
      window: selectedWin.window,
      periodStart: selectedWin.periodStart,
      periodEnd: selectedWin.periodEnd,
      mean: selectedWin.mean,
      median: selectedWin.median,
      rollingAverage: selectedWin.rollingAverage,
      stdDev: selectedWin.stdDev,
      ewma: selectedWin.ewma,
      percentiles: selectedWin.percentiles,
      sufficient: selectedWin.sufficient,
      sufficiency: selectedWin.sufficiency,
      trendDirection: selectedWin.trendDirection,
    },
    deviation: {
      absoluteDeviation: selectedWin.absoluteDeviation,
      percentDeviation: selectedWin.percentDeviation,
      zScore: selectedWin.zScore,
      currentPercentile: selectedWin.currentPercentile,
      classification: selectedWin.deviationClassification,
      directionLabel:
        selectedWin.percentDeviation != null
          ? `${selectedWin.percentDeviation >= 0 ? 'Above' : 'Below'} baseline`
          : 'Unavailable',
    },
    historicalComparisons: {
      relevanceTier: 'exact_domain',
      compatibleContextLabel: domain === 'athletic' ? 'Athletic Development Sessions' : 'Daily Recovery Logs',
      incompatibleContextsExcluded: 0,
      knnApplied: compTrainRes?.knnValidation.knnApplied ?? false,
      knnBlockedReason: compTrainRes?.knnValidation.knnBlockedReason ?? 'Baseline distribution comparison',
      comparableCount: compTrainRes?.comparableSessions.length ?? 0,
      belowBaselineCount: belowCount,
      withinBaselineCount: withinCount,
      aboveBaselineCount: aboveCount,
      avgComparableOutcome: compTrainRes?.outcomeSummary.avgSessionLoad ?? selectedWin.mean,
      avgFeatureSimilarityPct: null,
      daysSinceLatestComparison: selectedWin.observationLatestDate
        ? daysBetweenIso(selectedWin.observationLatestDate, referenceDate)
        : null,
      neighborsPreview: (compTrainRes?.comparableSessions ?? []).map(c => ({
        id: c.sessionId,
        date: c.date,
        label: c.activityType,
        outcomeValue: c.sessionLoad,
        distance: c.distance,
        similarityPct: c.featureSimilarityPct,
      })),
    },
    sampleSize: {
      baselineSampleSize: selectedWin.sampleSize,
      comparableSampleSize: compTrainRes?.comparableSessions.length ?? 0,
      statisticalSampleSize:
        statFindings.findings.length > 0
          ? Math.max(...statFindings.findings.map(f => f.sampleSize))
          : 0,
      totalContextRecords: selectedWin.sampleSize,
      effectiveSampleLabel: selectedWin.sufficiencyMessage,
    },
    statisticalFindings: statFindings,
    dataCompleteness: {
      completenessPercent,
      presentFactorsCount: presentDomains,
      totalExpectedFactorsCount: expectedDomains,
      missingFactors,
      unratedSessionsExcluded: unratedCount,
      incompleteWarnings: missingFactors,
    },
    candidateContributingFactors: [],
    limitations: [
      `Analysis restricted to ${domain} domain without cross-contaminating cricket performance scores.`,
      ...(unratedCount > 0 ? [`${unratedCount} unrated training session(s) excluded from load baselines.`] : []),
    ],
  });
}

// ─── DB-Backed Loaders ──────────────────────────────────────────────────────

function loadFullDataset(
  params: AnalyticsScopeParams
): Promise<{
  athleteId: string;
  dataClass: DataClass;
  sqlite?: Database.Database;
  dataset: CompleteAnalyticsDataset;
}> {
  return resolveAnalyticsContext(params).then(({ athleteId, dataClass, db }) => {
    const dataset: CompleteAnalyticsDataset = {
      matches: db.select().from(schema.matches).where(and(eq(schema.matches.athleteId, athleteId), eq(schema.matches.dataClass, dataClass), eq(schema.matches.recordStatus, 'active'))).all(),
      battingPerformances: db.select().from(schema.battingPerformances).where(and(eq(schema.battingPerformances.athleteId, athleteId), eq(schema.battingPerformances.dataClass, dataClass), eq(schema.battingPerformances.recordStatus, 'active'))).all(),
      bowlingPerformances: db.select().from(schema.bowlingPerformances).where(and(eq(schema.bowlingPerformances.athleteId, athleteId), eq(schema.bowlingPerformances.dataClass, dataClass), eq(schema.bowlingPerformances.recordStatus, 'active'))).all(),
      fieldingPerformances: db.select().from(schema.fieldingPerformances).where(and(eq(schema.fieldingPerformances.athleteId, athleteId), eq(schema.fieldingPerformances.dataClass, dataClass), eq(schema.fieldingPerformances.recordStatus, 'active'))).all(),
      activitySessions: db.select().from(schema.activitySessions).where(and(eq(schema.activitySessions.athleteId, athleteId), eq(schema.activitySessions.dataClass, dataClass), eq(schema.activitySessions.recordStatus, 'active'))).all(),
      cricketSkillTraining: db.select().from(schema.cricketSkillTraining).where(and(eq(schema.cricketSkillTraining.athleteId, athleteId), eq(schema.cricketSkillTraining.dataClass, dataClass), eq(schema.cricketSkillTraining.recordStatus, 'active'))).all(),
      physicalTraining: db.select().from(schema.physicalTraining).where(and(eq(schema.physicalTraining.athleteId, athleteId), eq(schema.physicalTraining.dataClass, dataClass), eq(schema.physicalTraining.recordStatus, 'active'))).all(),
      sleepRecords: db.select().from(schema.sleepRecords).where(and(eq(schema.sleepRecords.athleteId, athleteId), eq(schema.sleepRecords.dataClass, dataClass), eq(schema.sleepRecords.recordStatus, 'active'))).all(),
      recoveryRecords: db.select().from(schema.recoveryRecords).where(and(eq(schema.recoveryRecords.athleteId, athleteId), eq(schema.recoveryRecords.dataClass, dataClass), eq(schema.recoveryRecords.recordStatus, 'active'))).all(),
    };
    const underlyingSqlite =
      params.sqlite ?? ((db as unknown as { $client?: Database.Database }).$client ?? undefined);

    return { athleteId, dataClass, sqlite: underlyingSqlite, dataset };
  });
}

export async function generateMatchFindingEvidence(
  params: AnalyticsScopeParams & {
    matchId: string;
    metric?: MatchEvidenceMetric;
    strictContext?: boolean;
  }
): Promise<{ athleteId: string; dataClass: DataClass; finding: DeterministicFindingPackage }> {
  const { athleteId, dataClass, sqlite, dataset } = await loadFullDataset(params);

  let overallCompleteness: number | undefined;
  if (sqlite) {
    overallCompleteness = auditDataQuality(sqlite, athleteId, dataClass).overallCompletenessPercent;
  }

  const finding = generateMatchFindingFromDataset(params.matchId, dataset, {
    metric: params.metric,
    strictContext: params.strictContext,
    completenessPercentOverride: overallCompleteness,
  });
  return { athleteId, dataClass, finding };
}

export async function generateAthleticFindingEvidence(
  params: AnalyticsScopeParams & {
    metric?: AthleticEvidenceMetric;
    window?: BaselineWindow;
    referenceDate?: string;
  }
): Promise<{ athleteId: string; dataClass: DataClass; finding: DeterministicFindingPackage }> {
  const { athleteId, dataClass, sqlite, dataset } = await loadFullDataset(params);
  let physCompleteness: number | undefined;
  if (sqlite) {
    const q = auditDataQuality(sqlite, athleteId, dataClass);
    const physDom = q.domainCompleteness.find(d => d.domain === 'physical_training');
    if (physDom && physDom.recordCount > 0) physCompleteness = physDom.completenessPercent;
  }

  const finding = generateDomainMetricFindingFromDataset(
    'athletic',
    params.metric ?? 'physical_daily_load',
    dataset,
    {
      referenceDate: params.referenceDate,
      window: params.window,
      completenessPercentOverride: physCompleteness,
    }
  );
  return { athleteId, dataClass, finding };
}

export async function generateRecoveryFindingEvidence(
  params: AnalyticsScopeParams & {
    metric?: RecoveryEvidenceMetric;
    window?: BaselineWindow;
    referenceDate?: string;
  }
): Promise<{ athleteId: string; dataClass: DataClass; finding: DeterministicFindingPackage }> {
  const { athleteId, dataClass, sqlite, dataset } = await loadFullDataset(params);
  let recCompleteness: number | undefined;
  if (sqlite) {
    const q = auditDataQuality(sqlite, athleteId, dataClass);
    const sleepDom = q.domainCompleteness.find(d => d.domain === 'sleep');
    const recDom = q.domainCompleteness.find(d => d.domain === 'recovery');
    const active = [sleepDom, recDom].filter(d => d && d.recordCount > 0);
    if (active.length > 0) {
      recCompleteness = roundTo(
        active.reduce((s, d) => s + d!.completenessPercent, 0) / active.length,
        1
      );
    }
  }

  const finding = generateDomainMetricFindingFromDataset(
    'recovery',
    params.metric ?? 'sleep_duration_hours',
    dataset,
    {
      referenceDate: params.referenceDate,
      window: params.window,
      completenessPercentOverride: recCompleteness,
    }
  );
  return { athleteId, dataClass, finding };
}
