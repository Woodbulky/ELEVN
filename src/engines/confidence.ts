/**
 * ELEVN Confidence Engine
 * 
 * Every insight must have a confidence level based on:
 * - Sample size
 * - Pattern consistency
 * - Correlation strength
 */

import type { EvidenceObject } from './evidence';
import type { ConfidenceLevel } from '@/types';

// ─── Confidence Scoring ─────────────────────────────────────────────────────

export interface ConfidenceResult {
  level: ConfidenceLevel;
  score: number; // 0-100
  reasons: string[];
  sampleSizeLabel: string;
}

/**
 * Compute confidence level from an evidence object
 * 
 * Scoring:
 * - Sample size: 0-30 points
 * - Pattern consistency: 0-40 points
 * - Correlation strength: 0-30 points
 */
export function computeConfidence(evidence: EvidenceObject): ConfidenceResult {
  const reasons: string[] = [];
  let score = 0;

  // ─── Sample Size (0-30 points) ──────────────────────────────────────

  const sampleCount = evidence.comparableSessions.total;

  if (sampleCount < 5) {
    reasons.push(`Only ${sampleCount} comparable sessions found (minimum 5 needed)`);
    return {
      level: 'insufficient',
      score: 0,
      reasons,
      sampleSizeLabel: getSampleSizeLabel(sampleCount),
    };
  }

  if (sampleCount >= 20) {
    score += 30;
    reasons.push(`${sampleCount} comparable sessions (strong sample)`);
  } else if (sampleCount >= 10) {
    score += 20;
    reasons.push(`${sampleCount} comparable sessions (moderate sample)`);
  } else {
    score += 10;
    reasons.push(`${sampleCount} comparable sessions (limited sample)`);
  }

  // ─── Pattern Consistency (0-40 points) ──────────────────────────────

  if (sampleCount > 0) {
    const { belowBaseline, atBaseline, aboveBaseline, total } = evidence.comparableSessions;
    const cls = evidence.deviation.classification;
    const matchedCount = cls.includes('below')
      ? belowBaseline
      : cls.includes('above')
        ? aboveBaseline
        : atBaseline;
    const consistencyRatio = total > 0 ? matchedCount / total : 0;

    const consistencyPoints = Math.round(consistencyRatio * 40);
    score += consistencyPoints;

    const pct = Math.round(consistencyRatio * 100);
    if (pct >= 75) {
      reasons.push(`${pct}% of comparable sessions showed similar pattern (strong consistency)`);
    } else if (pct >= 60) {
      reasons.push(`${pct}% of comparable sessions showed similar pattern (moderate consistency)`);
    } else {
      reasons.push(`${pct}% of comparable sessions showed similar pattern (weak consistency)`);
    }
  }

  // ─── Correlation Strength (0-30 points) ─────────────────────────────

  if (evidence.correlations.length > 0) {
    const maxCorr = Math.max(...evidence.correlations.map(c => Math.abs(c.pearsonR)));
    const corrPoints = Math.round(maxCorr * 30);
    score += corrPoints;

    if (maxCorr >= 0.6) {
      reasons.push(`Strong correlation detected (r = ${maxCorr.toFixed(2)})`);
    } else if (maxCorr >= 0.4) {
      reasons.push(`Moderate correlation detected (r = ${maxCorr.toFixed(2)})`);
    } else if (maxCorr >= 0.2) {
      reasons.push(`Weak correlation detected (r = ${maxCorr.toFixed(2)})`);
    }
  } else {
    reasons.push('No correlation data available');
  }

  // ─── Missing Context Completeness Notice ───────────────────────────
  // Missing measurements reduce analytical certainty (never treated as poor performance)

  if (evidence.missingData.length > 0) {
    reasons.push(`Missing context data (not evidence of poor performance): ${evidence.missingData.join(', ')}`);
  }

  // ─── Classification ────────────────────────────────────────────────

  let level: ConfidenceLevel;
  if (score >= 70 && evidence.missingData.length < 2) level = 'high';
  else if (score >= 45 || (score >= 70 && evidence.missingData.length >= 2)) level = 'moderate';
  else level = 'low';

  return {
    level,
    score,
    reasons,
    sampleSizeLabel: getSampleSizeLabel(sampleCount),
  };
}

/**
 * Human-readable sample size label
 */
function getSampleSizeLabel(count: number): string {
  if (count < 5) return 'Insufficient data';
  if (count < 10) return 'Early pattern';
  if (count < 20) return 'Preliminary pattern';
  return 'Established pattern';
}

/**
 * Get display properties for a confidence level
 */
export function getConfidenceDisplay(level: ConfidenceLevel) {
  switch (level) {
    case 'high':
      return { label: 'High', badgeClass: 'badge-confidence-high', dots: 4, color: 'var(--conf-high)' };
    case 'moderate':
      return { label: 'Moderate', badgeClass: 'badge-confidence-moderate', dots: 3, color: 'var(--conf-moderate)' };
    case 'low':
      return { label: 'Low', badgeClass: 'badge-confidence-low', dots: 2, color: 'var(--conf-low)' };
    case 'insufficient':
      return { label: 'Insufficient', badgeClass: 'badge-confidence-insufficient', dots: 1, color: 'var(--conf-insufficient)' };
  }
}
