import type { NutritionRecord, RecoveryRecord, SleepRecord } from '@/lib/db/schema';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import type { DataClass } from '@/types';
import {
  type AnalyticsScopeParams,
  type MetricSummary,
  computeHalfSplitTrend,
  filterByDateWindow,
  meanOrNull,
  resolveAnalyticsContext,
  roundTo,
  sortChronologicalAsc,
  summarizeSeries,
  todayIsoDate,
} from './utils';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface SharedWellnessDataset {
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  nutritionRecords: NutritionRecord[];
}

export interface WellnessMetricWithTrend extends MetricSummary {
  recent7dMean: number | null;
  trend: 'improving' | 'stable' | 'declining' | 'insufficient_data';
}

export interface SharedSleepAnalytics {
  recordCount: number;
  durationHours: WellnessMetricWithTrend;
  qualityScale1To5: WellnessMetricWithTrend;
  stages: {
    recordsWithStages: number;
    avgDeepSleepMinutes: number | null;
    avgRemSleepMinutes: number | null;
    avgLightSleepMinutes: number | null;
    avgEfficiencyPct: number | null;
  };
  latestDate: string | null;
}

export interface SharedRecoveryReadinessAnalytics {
  recordCount: number;
  // Separate metrics only — never combined into an arbitrary score
  energy: WellnessMetricWithTrend;
  fatigue: WellnessMetricWithTrend;
  soreness: WellnessMetricWithTrend;
  stress: WellnessMetricWithTrend;
  wearablePhysiology: {
    sampleCount: number;
    avgRestingHrBpm: number | null;
    avgHrvMs: number | null;
    avgSpo2Pct: number | null;
  };
  latestDate: string | null;
}

export interface SharedNutritionAnalytics {
  recordCount: number;
  daysLogged: number;
  dailyCaloriesKcal: MetricSummary;
  dailyProteinG: MetricSummary;
  dailyCarbohydratesG: MetricSummary;
  dailyFatG: MetricSummary;
  dailyFiberG: MetricSummary;
  dailyWaterMl: MetricSummary;
  recent7dAvgCaloriesKcal: number | null;
  recent7dAvgProteinG: number | null;
  recent7dAvgWaterMl: number | null;
  mealTypeCounts: Record<string, number>;
  latestDate: string | null;
}

export interface SharedWellnessReport {
  domain: 'shared_wellness';
  referenceDate: string;
  windowDays: number | null;
  // Explicitly notes separation (no arbitrary combined wellness score)
  note: string;
  sleep: SharedSleepAnalytics;
  recovery: SharedRecoveryReadinessAnalytics;
  nutrition: SharedNutritionAnalytics;
}

// ─── Pure Calculation Engine ────────────────────────────────────────────────

function buildWellnessMetric(
  chronologicalRows: { date: string; value: number | null | undefined }[],
  referenceDate: string,
  tolerance: number,
  lowerIsBetter: boolean,
  decimals = 2
): WellnessMetricWithTrend {
  const validRows = chronologicalRows.filter(
    (r): r is { date: string; value: number } => typeof r.value === 'number' && Number.isFinite(r.value)
  );
  const values = validRows.map(r => r.value);
  const latest = validRows.length > 0 ? validRows[validRows.length - 1].value : null;
  const summary = summarizeSeries(values, latest, decimals);
  const recent7Rows = filterByDateWindow(validRows, referenceDate, 7);

  return {
    ...summary,
    recent7dMean: meanOrNull(recent7Rows.map(r => r.value), decimals),
    trend: computeHalfSplitTrend(values, tolerance, lowerIsBetter),
  };
}

interface DailyNutritionBucket {
    date: string;
    calories: number | null;
    proteinG: number | null;
    carbohydratesG: number | null;
    fatG: number | null;
    fiberG: number | null;
    waterMl: number | null;
  }

export function aggregateRecordedNutrition(nutRows: NutritionRecord[]) {
  const dailyMap = new Map<string, DailyNutritionBucket>();
  const mealTypeCounts: Record<string, number> = {};

  for (const n of nutRows) {
    const mt = n.mealType || 'daily_total';
    mealTypeCounts[mt] = (mealTypeCounts[mt] ?? 0) + 1;

    if (!dailyMap.has(n.date)) {
      dailyMap.set(n.date, {
        date: n.date,
        calories: null,
        proteinG: null,
        carbohydratesG: null,
        fatG: null,
        fiberG: null,
        waterMl: null,
      });
    }
    const day = dailyMap.get(n.date)!;
    if (n.calories != null) day.calories = (day.calories ?? 0) + n.calories;
    if (n.proteinG != null) day.proteinG = roundTo((day.proteinG ?? 0) + n.proteinG, 1);
    if (n.carbohydratesG != null) day.carbohydratesG = roundTo((day.carbohydratesG ?? 0) + n.carbohydratesG, 1);
    if (n.fatG != null) day.fatG = roundTo((day.fatG ?? 0) + n.fatG, 1);
    if (n.fiberG != null) day.fiberG = roundTo((day.fiberG ?? 0) + n.fiberG, 1);
    if (n.waterMl != null) day.waterMl = (day.waterMl ?? 0) + n.waterMl;
  }

  const dailySeries = sortChronologicalAsc(Array.from(dailyMap.values()));
  return { dailySeries, mealTypeCounts };
}

export function computeSharedWellnessAnalytics(
  dataset: SharedWellnessDataset,
  options?: { referenceDate?: string; windowDays?: number }
): SharedWellnessReport {
  const referenceDate = todayIsoDate(options?.referenceDate);
  const windowDays = options?.windowDays && options.windowDays > 0 ? options.windowDays : null;

  const sleepRows = sortChronologicalAsc(
    filterByDateWindow(dataset.sleepRecords, referenceDate, windowDays ?? undefined)
  );
  const recRows = sortChronologicalAsc(
    filterByDateWindow(dataset.recoveryRecords, referenceDate, windowDays ?? undefined)
  );
  const nutRows = sortChronologicalAsc(
    filterByDateWindow(dataset.nutritionRecords, referenceDate, windowDays ?? undefined)
  );

  // ── 1. Sleep ─────────────────────────────────────────────────────────────
  const sleepDuration = buildWellnessMetric(
    sleepRows.map(s => ({ date: s.date, value: s.durationHours })),
    referenceDate,
    0.35,
    false
  );
  const sleepQuality = buildWellnessMetric(
    sleepRows.map(s => ({ date: s.date, value: s.quality })),
    referenceDate,
    0.4,
    false
  );
  const stageRows = sleepRows.filter(
    s => s.deepSleepMinutes != null || s.remSleepMinutes != null || s.lightSleepMinutes != null
  );

  const sleep: SharedSleepAnalytics = {
    recordCount: sleepRows.length,
    durationHours: sleepDuration,
    qualityScale1To5: sleepQuality,
    stages: {
      recordsWithStages: stageRows.length,
      avgDeepSleepMinutes: meanOrNull(sleepRows.map(s => s.deepSleepMinutes), 1),
      avgRemSleepMinutes: meanOrNull(sleepRows.map(s => s.remSleepMinutes), 1),
      avgLightSleepMinutes: meanOrNull(sleepRows.map(s => s.lightSleepMinutes), 1),
      avgEfficiencyPct: meanOrNull(sleepRows.map(s => s.sleepEfficiencyPct), 1),
    },
    latestDate: sleepRows.length > 0 ? sleepRows[sleepRows.length - 1].date : null,
  };

  // ── 2. Recovery, Fatigue, Soreness, Energy & Stress (kept separate!) ─────
  const wearableRows = recRows.filter(
    r => r.restingHrBpm != null || r.hrvMs != null || r.spo2Pct != null
  );
  const recovery: SharedRecoveryReadinessAnalytics = {
    recordCount: recRows.length,
    energy: buildWellnessMetric(recRows.map(r => ({ date: r.date, value: r.energy })), referenceDate, 0.5, false),
    fatigue: buildWellnessMetric(recRows.map(r => ({ date: r.date, value: r.fatigue })), referenceDate, 0.5, true),
    soreness: buildWellnessMetric(recRows.map(r => ({ date: r.date, value: r.soreness })), referenceDate, 0.5, true),
    stress: buildWellnessMetric(recRows.map(r => ({ date: r.date, value: r.stress })), referenceDate, 0.5, true),
    wearablePhysiology: {
      sampleCount: wearableRows.length,
      avgRestingHrBpm: meanOrNull(recRows.map(r => r.restingHrBpm), 1),
      avgHrvMs: meanOrNull(recRows.map(r => r.hrvMs), 1),
      avgSpo2Pct: meanOrNull(recRows.map(r => r.spo2Pct), 1),
    },
    latestDate: recRows.length > 0 ? recRows[recRows.length - 1].date : null,
  };

  // ── 3. Nutrition (daily sums preserving null for unlogged macros) ─────────
  const { dailySeries, mealTypeCounts } = aggregateRecordedNutrition(nutRows);
  const recent7NutDays = filterByDateWindow(dailySeries, referenceDate, 7);

  const summarizeNutField = (picker: (d: DailyNutritionBucket) => number | null) => {
    const vals = dailySeries.map(picker).filter((v): v is number => v != null);
    const latest = vals.length > 0 ? vals[vals.length - 1] : null;
    return summarizeSeries(vals, latest, 1);
  };

  const nutrition: SharedNutritionAnalytics = {
    recordCount: nutRows.length,
    daysLogged: dailySeries.length,
    dailyCaloriesKcal: summarizeNutField(d => d.calories),
    dailyProteinG: summarizeNutField(d => d.proteinG),
    dailyCarbohydratesG: summarizeNutField(d => d.carbohydratesG),
    dailyFatG: summarizeNutField(d => d.fatG),
    dailyFiberG: summarizeNutField(d => d.fiberG),
    dailyWaterMl: summarizeNutField(d => d.waterMl),
    recent7dAvgCaloriesKcal: meanOrNull(recent7NutDays.map(d => d.calories), 1),
    recent7dAvgProteinG: meanOrNull(recent7NutDays.map(d => d.proteinG), 1),
    recent7dAvgWaterMl: meanOrNull(recent7NutDays.map(d => d.waterMl), 0),
    mealTypeCounts,
    latestDate: dailySeries.length > 0 ? dailySeries[dailySeries.length - 1].date : null,
  };

  return {
    domain: 'shared_wellness',
    referenceDate,
    windowDays,
    note: 'Sleep, recovery ratings (energy, fatigue, soreness, stress), and nutrition are reported independently with no synthetic combined score.',
    sleep,
    recovery,
    nutrition,
  };
}

import { createScopedDatasetCache, type ScopedDatasetCache } from './shared-dataset';

// ─── DB-Backed Service Function ─────────────────────────────────────────────

export async function getSharedWellnessAnalytics(
  params?: AnalyticsScopeParams & { referenceDate?: string; windowDays?: number; datasetCache?: ScopedDatasetCache }
): Promise<{ athleteId: string; dataClass: DataClass; report: SharedWellnessReport }> {
  const timer = startDurationTimer();
  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const ds = params?.datasetCache ?? createScopedDatasetCache(db, athleteId, dataClass);

  const report = computeSharedWellnessAnalytics(
    {
      sleepRecords: ds.sleepRecords(),
      recoveryRecords: ds.recoveryRecords(),
      nutritionRecords: ds.nutritionRecords(),
    },
    { referenceDate: params?.referenceDate, windowDays: params?.windowDays }
  );

  logger.perf('analytics.wellness', timer(), { athleteId, dataClass });
  return { athleteId, dataClass, report };
}
