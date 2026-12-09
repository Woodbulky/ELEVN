import { oversToBalls } from '@/engines/cricket-metrics';
import { buildCricketContextIdentity } from '@/services/analytics/cricket-performance';
import { roundTo } from '@/services/analytics/utils';
import type { MLSourceBundleInput } from './dataset-builder';
import type { MLAnomalyObservation } from './types';

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

function evaluateRobustAnomalyPoint(params: {
  id: string;
  domain: MLAnomalyObservation['domain'];
  metricLabel: string;
  unit: string;
  date: string;
  sourceRecordId: string;
  observed: number;
  priorSeries: Array<{ date: string; value: number }>;
  contextLabel: string;
}): MLAnomalyObservation | null {
  // Strictly require >= 5 prior chronological observations before calling something unusual
  const validPrior = params.priorSeries.filter((p) => p.date < params.date && Number.isFinite(p.value));
  if (validPrior.length < 5) return null;

  const sorted = validPrior.map((p) => p.value).sort((a, b) => a - b);
  const median = percentileSorted(sorted, 50);
  const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = percentileSorted(absDevs, 50);
  const p25 = percentileSorted(sorted, 25);
  const p75 = percentileSorted(sorted, 75);
  const iqr = p75 - p25;

  // Conservative normal bounds using max(1.5*IQR, 2.5*1.4826*MAD)
  const scaledMad = mad * 1.4826;
  const lowBound =
    iqr > 1e-6 || scaledMad > 1e-6
      ? Math.min(p25 - 1.5 * iqr, median - 2.5 * scaledMad)
      : median * 0.7;
  const highBound =
    iqr > 1e-6 || scaledMad > 1e-6
      ? Math.max(p75 + 1.5 * iqr, median + 2.5 * scaledMad)
      : median * 1.3;

  // Check if observation lies materially outside BOTH median+MAD and IQR bounds
  const robustZ = scaledMad > 1e-6 ? roundTo((params.observed - median) / scaledMad, 2) : null;
  const isHigh = params.observed > highBound && (robustZ === null || Math.abs(robustZ) >= 2.2);
  const isLow = params.observed < lowBound && (robustZ === null || Math.abs(robustZ) >= 2.2);
  if (!isHigh && !isLow) return null;

  const direction: MLAnomalyObservation['direction'] = isHigh
    ? 'higher_than_usual'
    : 'lower_than_usual';

  const earliest = validPrior.map((p) => p.date).sort()[0];
  const latest = validPrior.map((p) => p.date).sort()[validPrior.length - 1];

  return {
    id: params.id,
    domain: params.domain,
    metricLabel: params.metricLabel,
    unit: params.unit,
    date: params.date,
    sourceRecordId: params.sourceRecordId,
    observedValue: roundTo(params.observed, 2),
    historicalMedian: roundTo(median, 2),
    historicalMad: roundTo(mad, 2),
    normalRangeLow: roundTo(Math.max(0, lowBound), 2),
    normalRangeHigh: roundTo(highBound, 2),
    robustZScore: robustZ,
    comparisonSampleSize: validPrior.length,
    comparisonPeriod: { start: earliest, end: latest },
    direction,
    detectionMethod: 'MAD_plus_IQR_robust_bounds',
    contextLabel: params.contextLabel,
    interpretationNote: `Recorded ${params.metricLabel.toLowerCase()} (${roundTo(params.observed, 2)} ${params.unit}) sits ${direction.replace(/_/g, ' ')} compared with your prior ${validPrior.length} observations (median ${roundTo(median, 2)} ${params.unit}). Unusual values simply invite review of match/day context — never a positive/negative verdict or health diagnosis.`,
    limitations: [
      'Statistical outlier compared against own prior median/MAD/IQR bounds; external factors (venue conditions, travel, pitch, schedule) are unmodeled.',
      'Not a medical or injury-risk assessment.',
    ],
  };
}

/**
 * Runs conservative personal anomaly scan strictly chronologically (each point tested only against prior rows).
 */
export function detectPersonalAnomalies(
  source: MLSourceBundleInput,
  maxRecentResults = 6
): MLAnomalyObservation[] {
  const anomalies: MLAnomalyObservation[] = [];

  const matches = source.matches
    .filter((m) => m.athleteId === source.athleteId && m.dataClass === source.dataClass && m.recordStatus === 'active')
    .sort((a, b) => a.date.localeCompare(b.date));
  const matchById = new Map(matches.map((m) => [m.id, m]));

  // 1. Batting runs & Bowling economy per context cohort
  const batByContext = new Map<string, Array<{ date: string; value: number; id: string; ctx: string }>>();
  for (const b of source.battingPerformances) {
    if (b.athleteId !== source.athleteId || b.dataClass !== source.dataClass || b.recordStatus !== 'active') continue;
    const m = matchById.get(b.matchId);
    if (!m || (b.dismissal || '').toLowerCase().includes('did not bat') || b.balls <= 0) continue;
    const ctx = buildCricketContextIdentity(m);
    const arr = batByContext.get(ctx.contextSignature) ?? [];
    arr.push({ date: m.date, value: b.runs, id: m.id, ctx: ctx.contextLabel });
    batByContext.set(ctx.contextSignature, arr);
  }
  for (const series of batByContext.values()) {
    series.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = Math.max(0, series.length - 4); i < series.length; i++) {
      const hit = evaluateRobustAnomalyPoint({
        id: `anom-bat-${series[i].id}`,
        domain: 'cricket_batting',
        metricLabel: 'Runs scored',
        unit: 'runs',
        date: series[i].date,
        sourceRecordId: series[i].id,
        observed: series[i].value,
        priorSeries: series.slice(0, i),
        contextLabel: series[i].ctx,
      });
      if (hit) anomalies.push(hit);
    }
  }

  const bowlByContext = new Map<string, Array<{ date: string; value: number; id: string; ctx: string }>>();
  for (const bw of source.bowlingPerformances) {
    if (bw.athleteId !== source.athleteId || bw.dataClass !== source.dataClass || bw.recordStatus !== 'active') continue;
    const m = matchById.get(bw.matchId);
    const balls = oversToBalls(bw.overs);
    if (!m || balls < 6) continue;
    const ctx = buildCricketContextIdentity(m);
    const arr = bowlByContext.get(ctx.contextSignature) ?? [];
    arr.push({ date: m.date, value: roundTo(bw.runsConceded / (balls / 6), 2), id: m.id, ctx: ctx.contextLabel });
    bowlByContext.set(ctx.contextSignature, arr);
  }
  for (const series of bowlByContext.values()) {
    series.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = Math.max(0, series.length - 4); i < series.length; i++) {
      const hit = evaluateRobustAnomalyPoint({
        id: `anom-bowl-${series[i].id}`,
        domain: 'cricket_bowling',
        metricLabel: 'Bowling economy',
        unit: 'runs_per_over',
        date: series[i].date,
        sourceRecordId: series[i].id,
        observed: series[i].value,
        priorSeries: series.slice(0, i),
        contextLabel: series[i].ctx,
      });
      if (hit) anomalies.push(hit);
    }
  }

  // 2. Session Training Load (AU)
  const ratedSessions = source.activitySessions
    .filter(
      (s) =>
        s.athleteId === source.athleteId &&
        s.dataClass === source.dataClass &&
        s.recordStatus === 'active' &&
        typeof s.rpe === 'number'
    )
    .map((s) => ({ date: s.date, value: s.durationMinutes * (s.rpe as number), id: s.id }))
    .sort((a, b) => a.date.localeCompare(b.date));

  for (let i = Math.max(0, ratedSessions.length - 5); i < ratedSessions.length; i++) {
    const hit = evaluateRobustAnomalyPoint({
      id: `anom-load-${ratedSessions[i].id}`,
      domain: 'training_load',
      metricLabel: 'Session training load',
      unit: 'AU',
      date: ratedSessions[i].date,
      sourceRecordId: ratedSessions[i].id,
      observed: ratedSessions[i].value,
      priorSeries: ratedSessions.slice(0, i),
      contextLabel: 'All rated training sessions',
    });
    if (hit) anomalies.push(hit);
  }

  // 3. Sleep Duration (hours)
  const sleeps = source.sleepRecords
    .filter((s) => s.athleteId === source.athleteId && s.dataClass === source.dataClass && s.recordStatus === 'active')
    .map((s) => ({ date: s.date, value: s.durationHours, id: s.id }))
    .sort((a, b) => a.date.localeCompare(b.date));

  for (let i = Math.max(0, sleeps.length - 5); i < sleeps.length; i++) {
    const hit = evaluateRobustAnomalyPoint({
      id: `anom-sleep-${sleeps[i].id}`,
      domain: 'sleep_duration',
      metricLabel: 'Sleep duration',
      unit: 'hours',
      date: sleeps[i].date,
      sourceRecordId: sleeps[i].id,
      observed: sleeps[i].value,
      priorSeries: sleeps.slice(0, i),
      contextLabel: 'Recorded sleep nights',
    });
    if (hit) anomalies.push(hit);
  }

  anomalies.sort((a, b) => b.date.localeCompare(a.date));
  return anomalies.slice(0, maxRecentResults);
}
