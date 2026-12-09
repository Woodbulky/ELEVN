/**
 * ELEVN Evidence Engine
 * 
 * Assembles structured evidence objects for every insight.
 * This is the source of truth — the LLM receives ONLY this object.
 * All values are deterministic — computed by the analytics engines.
 */

import type { BaselineResult, DeviationResult } from './personal-baseline';

// ─── Evidence Types ─────────────────────────────────────────────────────────

export interface EvidenceObject {
  type: 'performance_analysis' | 'training_alert' | 'recovery_insight' | 'weekly_summary';
  metric: string;
  currentValue: number;
  baseline: {
    mean: number;
    median: number;
    stdDev: number;
    window: string;
    sampleCount: number;
  };
  deviation: {
    absolute: number;
    percent: number;
    zScore: number;
    classification: string;
  };
  factors: FactorEvidence[];
  comparableSessions: {
    total: number;
    belowBaseline: number;
    atBaseline: number;
    aboveBaseline: number;
    avgPerformance: number | null;
  };
  correlations: CorrelationEvidence[];
  missingData: string[];
  generatedAt: string;
}

export interface FactorEvidence {
  name: string;
  label: string;
  current: number | null;
  baselineMean: number | null;
  deviationPercent: number | null;
  deviationClass: string;
  dataAvailable: boolean;
}

export interface CorrelationEvidence {
  factor: string;
  target: string;
  pearsonR: number;
  pValue: number | null;
  sampleCount: number;
  lagDays: number;
  strength: string;
}

// ─── Evidence Assembly ──────────────────────────────────────────────────────

export function assembleEvidence(params: {
  type: EvidenceObject['type'];
  metric: string;
  currentValue: number;
  baseline: BaselineResult;
  deviation: DeviationResult;
  factors: FactorEvidence[];
  comparableSessions?: EvidenceObject['comparableSessions'];
  correlations?: CorrelationEvidence[];
}): EvidenceObject {
  const missingData: string[] = [];

  // Check for missing factor data
  params.factors.forEach(f => {
    if (!f.dataAvailable) {
      missingData.push(f.label);
    }
  });

  if (params.baseline.sampleCount < 5) {
    missingData.push('Limited historical data (fewer than 5 data points)');
  }

  return {
    type: params.type,
    metric: params.metric,
    currentValue: params.currentValue,
    baseline: {
      mean: params.baseline.mean,
      median: params.baseline.median,
      stdDev: params.baseline.stdDev,
      window: params.baseline.window,
      sampleCount: params.baseline.sampleCount,
    },
    deviation: {
      absolute: params.deviation.absoluteDeviation,
      percent: params.deviation.percentDeviation,
      zScore: params.deviation.zScore,
      classification: params.deviation.classification,
    },
    factors: params.factors,
    comparableSessions: params.comparableSessions || {
      total: 0,
      belowBaseline: 0,
      atBaseline: 0,
      aboveBaseline: 0,
      avgPerformance: null,
    },
    correlations: params.correlations || [],
    missingData,
    generatedAt: new Date().toISOString(),
  };
}

// ─── Factor Helpers ─────────────────────────────────────────────────────────

export function createFactor(
  name: string,
  label: string,
  current: number | null | undefined,
  baseline: BaselineResult | null
): FactorEvidence {
  if (current == null || baseline == null || baseline.sampleCount === 0) {
    return {
      name,
      label,
      current: current ?? null,
      baselineMean: baseline && baseline.sampleCount > 0 ? baseline.mean : null,
      deviationPercent: null,
      deviationClass: 'unknown',
      dataAvailable: false,
    };
  }

  const deviationPercent = baseline.mean !== 0
    ? ((current - baseline.mean) / Math.abs(baseline.mean)) * 100
    : 0;

  const zScore = baseline.stdDev > 0
    ? (current - baseline.mean) / baseline.stdDev
    : 0;

  let deviationClass = 'within';
  if (zScore > 2) deviationClass = 'significantly_above';
  else if (zScore > 1) deviationClass = 'above';
  else if (zScore < -2) deviationClass = 'significantly_below';
  else if (zScore < -1) deviationClass = 'below';

  return {
    name,
    label,
    current: Number(current.toFixed(2)),
    baselineMean: Number(baseline.mean.toFixed(2)),
    deviationPercent: Number(deviationPercent.toFixed(1)),
    deviationClass,
    dataAvailable: true,
  };
}

/**
 * Classify correlation strength
 */
export function classifyCorrelationStrength(r: number): string {
  const abs = Math.abs(r);
  if (abs >= 0.8) return 'very_strong';
  if (abs >= 0.6) return 'strong';
  if (abs >= 0.4) return 'moderate';
  if (abs >= 0.2) return 'weak';
  return 'negligible';
}
