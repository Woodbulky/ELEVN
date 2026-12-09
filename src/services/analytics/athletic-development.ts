import { calculateTrainingLoad } from '@/engines/training-load';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import type { ActivitySession, PhysicalTraining } from '@/lib/db/schema';
import { CRICKET_ACTIVITY_TYPES, PHYSICAL_ACTIVITY_TYPES, type DataClass } from '@/types';
import {
  computeSharedWellnessAnalytics,
  type SharedWellnessDataset,
  type SharedWellnessReport,
} from './shared-wellness';
import {
  type AnalyticsScopeParams,
  type MetricSummary,
  computeHalfSplitTrend,
  computePearsonCorrelation,
  filterByDateWindow,
  meanOrNull,
  resolveAnalyticsContext,
  roundTo,
  sortChronologicalAsc,
  subtractDaysIso,
  summarizeSeries,
  todayIsoDate,
} from './utils';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface AthleticDevelopmentFilter {
  modality?: string | null;
}

export interface ExerciseSetEntry {
  date: string;
  sessionId: string;
  exerciseName: string;
  sets: number | null;
  reps: number | null;
  weightKg: number | null;
  volumeKg: number | null;
  estimated1RMKg: number | null;
}

export interface ExerciseProgressionSeries {
  exerciseName: string;
  sessionCount: number;
  startWeightKg: number | null;
  latestWeightKg: number | null;
  peakWeightKg: number | null;
  weightDeltaKg: number | null;
  weightDeltaPct: number | null;
  startEstimated1RMKg: number | null;
  latestEstimated1RMKg: number | null;
  entries: ExerciseSetEntry[];
}

export interface ExerciseProgressionAnalytics {
  available: boolean;
  reason: string;
  sessionVolumeSeries: {
    date: string;
    sessionId: string;
    totalVolumeKg: number | null;
    setsCompleted: number | null;
    durationMinutes: number;
    rpe: number | null;
  }[];
  exercises: ExerciseProgressionSeries[];
}

export interface GymAnalytics {
  sessionCount: number;
  totalDurationMinutes: number;
  avgDurationMinutes: number | null;
  setsRecordedCount: number;
  totalSetsCompleted: number | null;
  volumeRecordedCount: number;
  totalVolumeKg: number | null;
  avgVolumePerSessionKg: number | null;
  volumeTrend: 'improving' | 'stable' | 'declining' | 'insufficient_data';
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
  avgHeartRateBpm: number | null;
  totalActiveCaloriesKcal: number | null;
  exerciseProgression: ExerciseProgressionAnalytics;
}

export interface RunningSessionPoint {
  date: string;
  sessionId: string;
  durationMinutes: number;
  distanceKm: number | null;
  paceMinPerKm: number | null;
  paceFormatted: string | null;
  rpe: number | null;
  trainingLoad: number | null;
  avgHeartRateBpm: number | null;
}

export interface RunningAnalytics {
  sessionCount: number;
  totalDurationMinutes: number;
  avgDurationMinutes: number | null;
  distanceRecordedCount: number;
  sessionsMissingDistance: number;
  totalDistanceMeters: number | null;
  totalDistanceKm: number | null;
  avgDistanceKm: number | null;
  longestRunKm: number | null;
  paceRecordedCount: number;
  avgPaceMinPerKm: number | null;
  avgPaceFormatted: string | null;
  fastestPaceMinPerKm: number | null;
  fastestPaceFormatted: string | null;
  paceTrend: 'improving' | 'stable' | 'declining' | 'insufficient_data';
  totalElevationGainMeters: number | null;
  avgHeartRateBpm: number | null;
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
  runs: RunningSessionPoint[];
}

export interface ConditioningAnalytics {
  sessionCount: number;
  totalDurationMinutes: number;
  avgDurationMinutes: number | null;
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
  intensityDistribution: Record<string, number>;
  avgHeartRateBpm: number | null;
  peakHeartRateBpmObserved: number | null;
  avgStrainScore: number | null;
  totalActiveCaloriesKcal: number | null;
  durationTrend: 'improving' | 'stable' | 'declining' | 'insufficient_data';
}

export interface MobilityAnalytics {
  sessionCount: number;
  totalDurationMinutes: number;
  avgDurationMinutes: number | null;
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
  sessionsLast28d: number;
  activeWeeksLast4Weeks: number;
}

export interface ModalitySummaryRow {
  modality: string;
  sessionCount: number;
  totalDurationMinutes: number;
  avgDurationMinutes: number | null;
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
}

export interface WeeklyAthleticLoadPoint {
  weekStart: string;
  weekEnd: string;
  sessionCount: number;
  totalDurationMinutes: number;
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
}

export interface AthleticLoadOverview {
  totalSessions: number;
  trainingDuration: MetricSummary & { totalMinutes: number };
  sessionRpe: MetricSummary & {
    ratedCount: number;
    unratedCount: number;
    distribution: Record<string, number>;
  };
  trainingLoad: {
    ratedCount: number;
    unratedCount: number;
    totalLoad: number | null;
    meanSessionLoad: number | null;
    load7d: number;
    load14d: number;
    load28d: number;
    chronicWeeklyLoadAvg: number;
    acwr: number | null;
    acwrClassification: string;
    loadTrend: 'increasing' | 'stable' | 'decreasing';
  };
  weeklySeries: WeeklyAthleticLoadPoint[];
  modalityBreakdown: ModalitySummaryRow[];
}

export interface AthleticWellnessLinks {
  sessionLoadVsEnergy: { r: number; sampleSize: number } | null;
  sessionLoadVsNextDayFatigue: { r: number; sampleSize: number } | null;
  sessionLoadVsNextDaySoreness: { r: number; sampleSize: number } | null;
  sessionLoadVsSleepDuration: { r: number; sampleSize: number } | null;
}

export interface AthleticDevelopmentDataset {
  physicalTraining: PhysicalTraining[];
  activitySessions: ActivitySession[];
  sharedWellness: SharedWellnessDataset;
}

export interface AthleticDevelopmentReport {
  domain: 'athletic_development';
  referenceDate: string;
  windowDays: number | null;
  activeFilter: AthleticDevelopmentFilter;
  note: string;
  gym: GymAnalytics;
  running: RunningAnalytics;
  conditioning: ConditioningAnalytics;
  mobility: MobilityAnalytics;
  loadAndDuration: AthleticLoadOverview;
  otherModalities: ModalitySummaryRow[];
  wellnessLinks: AthleticWellnessLinks;
  connectedSharedWellness: SharedWellnessReport;
}

// ─── Helpers & Exercise Parsing ─────────────────────────────────────────────

export function formatPaceMinPerKm(minPerKm: number | null): string | null {
  if (minPerKm == null || !Number.isFinite(minPerKm) || minPerKm <= 0) return null;
  let mins = Math.floor(minPerKm);
  let secs = Math.round((minPerKm - mins) * 60);
  if (secs === 60) {
    mins += 1;
    secs = 0;
  }
  return `${mins}:${String(secs).padStart(2, '0')} /km`;
}

/**
 * Extracts explicit exercise entries when structured metadata (`exercises`) or
 * unambiguous notation (`"Squat 4x6 @ 85kg"`, `"Bench Press: 3x8 60 kg"`) is present.
 * Returns empty array if nothing explicit was recorded.
 */
export function extractExerciseEntries(
  session: Pick<PhysicalTraining, 'id' | 'date' | 'notes' | 'sourceMetadata'>
): ExerciseSetEntry[] {
  const entries: ExerciseSetEntry[] = [];

  if (session.sourceMetadata) {
    try {
      const parsed = JSON.parse(session.sourceMetadata) as {
        exercises?: Array<{
          name?: unknown;
          sets?: unknown;
          reps?: unknown;
          weightKg?: unknown;
          volumeKg?: unknown;
        }>;
      };
      if (Array.isArray(parsed?.exercises)) {
        for (const item of parsed.exercises) {
          if (typeof item?.name !== 'string' || !item.name.trim()) continue;
          const sets = typeof item.sets === 'number' && Number.isFinite(item.sets) ? item.sets : null;
          const reps = typeof item.reps === 'number' && Number.isFinite(item.reps) ? item.reps : null;
          const weightKg = typeof item.weightKg === 'number' && Number.isFinite(item.weightKg) ? item.weightKg : null;
          const computedVol =
            typeof item.volumeKg === 'number' && Number.isFinite(item.volumeKg)
              ? item.volumeKg
              : sets != null && reps != null && weightKg != null
                ? roundTo(sets * reps * weightKg, 1)
                : null;
          const est1RM =
            weightKg != null && weightKg > 0 && reps != null && reps >= 1 && reps <= 20
              ? roundTo(reps === 1 ? weightKg : weightKg * (1 + reps / 30), 1)
              : null;

          entries.push({
            date: session.date,
            sessionId: session.id,
            exerciseName: item.name.trim(),
            sets,
            reps,
            weightKg,
            volumeKg: computedVol,
            estimated1RMKg: est1RM,
          });
        }
      }
    } catch {
      // Ignore unparseable metadata JSON cleanly
    }
  }

  if (entries.length === 0 && session.notes) {
    // Parse explicit lines/clauses like "Bench Press 3x8 @ 60kg" or "Back Squat: 4x5 90 kg"
    const segments = session.notes.split(/[;\n|]+/);
    const pattern = /^([A-Za-z][A-Za-z0-9\s\-/()]{1,40}?)\s*[:-]?\s*(\d+)\s*[x×]\s*(\d+)\s*(?:@|at|x|×|\s)\s*(\d+(?:\.\d+)?)\s*kg$/i;
    for (const rawSeg of segments) {
      const seg = rawSeg.trim();
      const match = pattern.exec(seg);
      if (!match) continue;
      const exerciseName = match[1].trim();
      const sets = Number(match[2]);
      const reps = Number(match[3]);
      const weightKg = Number(match[4]);
      if (sets <= 0 || reps <= 0 || weightKg <= 0) continue;

      entries.push({
        date: session.date,
        sessionId: session.id,
        exerciseName,
        sets,
        reps,
        weightKg,
        volumeKg: roundTo(sets * reps * weightKg, 1),
        estimated1RMKg: reps <= 20 ? roundTo(reps === 1 ? weightKg : weightKg * (1 + reps / 30), 1) : null,
      });
    }
  }

  return entries;
}

function normalizePhysicalRecords(
  physicalRows: PhysicalTraining[],
  activityRows: ActivitySession[]
): PhysicalTraining[] {
  const seenSessionIds = new Set<string>();
  const normalized: PhysicalTraining[] = [];
  const physicalSet = new Set<string>([...PHYSICAL_ACTIVITY_TYPES, 'mobility', 'recovery']);
  const cricketSet = new Set<string>(CRICKET_ACTIVITY_TYPES);

  for (const p of physicalRows) {
    if (p.sessionId) seenSessionIds.add(p.sessionId);
    normalized.push(p);
  }

  // Fallback for legacy activity_sessions lacking a linked physical_training row
  for (const a of activityRows) {
    if (seenSessionIds.has(a.id)) continue;
    const mod = a.activityType.toLowerCase();
    if (cricketSet.has(mod) || a.trainingDomain === 'CRICKET_SKILL') continue;
    if (a.trainingDomain === 'PHYSICAL' || a.trainingDomain === 'RECOVERY' || physicalSet.has(mod)) {
      normalized.push({
        id: a.id,
        sessionId: a.id,
        athleteId: a.athleteId,
        goalId: null,
        date: a.date,
        modality: mod,
        durationMinutes: a.durationMinutes,
        intensity: a.intensity,
        rpe: a.rpe,
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: a.notes,
        source: a.source,
        dataClass: a.dataClass,
        measurementUnits: a.measurementUnits,
        recordStatus: a.recordStatus,
        externalId: a.externalId,
        sourceSyncedAt: a.sourceSyncedAt,
        sourceMetadata: a.sourceMetadata,
        recordedAt: a.recordedAt,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      });
    }
  }

  return normalized;
}

function summarizeModalityBasic(modality: string, rows: PhysicalTraining[]): ModalitySummaryRow {
  const rated = rows.filter(r => r.rpe != null);
  const totalDur = rows.reduce((s, r) => s + r.durationMinutes, 0);
  const totalLoad = rated.length > 0 ? rated.reduce((s, r) => s + r.durationMinutes * r.rpe!, 0) : null;

  return {
    modality,
    sessionCount: rows.length,
    totalDurationMinutes: totalDur,
    avgDurationMinutes: rows.length > 0 ? roundTo(totalDur / rows.length, 1) : null,
    ratedSessionCount: rated.length,
    unratedSessionCount: rows.length - rated.length,
    avgRpe: meanOrNull(rated.map(r => r.rpe), 1),
    totalTrainingLoad: totalLoad,
  };
}

// ─── Modality Builders ──────────────────────────────────────────────────────

export function computeGymAnalytics(gymRows: PhysicalTraining[]): GymAnalytics {
  const sorted = sortChronologicalAsc(gymRows);
  const basic = summarizeModalityBasic('gym', sorted);

  const setsVals = sorted.filter(g => g.setsCompleted != null).map(g => g.setsCompleted!);
  const volVals = sorted.filter(g => g.totalVolumeKg != null).map(g => g.totalVolumeKg!);
  const calVals = sorted.filter(g => g.activeCaloriesKcal != null).map(g => g.activeCaloriesKcal!);

  const totalVolumeKg = volVals.length > 0 ? roundTo(volVals.reduce((a, b) => a + b, 0), 1) : null;

  const sessionVolumeSeries = sorted
    .filter(g => g.totalVolumeKg != null || g.setsCompleted != null)
    .map(g => ({
      date: g.date,
      sessionId: g.id,
      totalVolumeKg: g.totalVolumeKg ?? null,
      setsCompleted: g.setsCompleted ?? null,
      durationMinutes: g.durationMinutes,
      rpe: g.rpe ?? null,
    }));

  const byExerciseMap = new Map<string, ExerciseSetEntry[]>();
  for (const g of sorted) {
    for (const ex of extractExerciseEntries(g)) {
      const key = ex.exerciseName.toLowerCase();
      if (!byExerciseMap.has(key)) byExerciseMap.set(key, []);
      byExerciseMap.get(key)!.push(ex);
    }
  }

  const exercises: ExerciseProgressionSeries[] = Array.from(byExerciseMap.values()).map(list => {
    const ordered = sortChronologicalAsc(list);
    const weights = ordered.map(e => e.weightKg).filter((w): w is number => w != null);
    const oneRMs = ordered.map(e => e.estimated1RMKg).filter((w): w is number => w != null);
    const startW = weights.length > 0 ? weights[0] : null;
    const latestW = weights.length > 0 ? weights[weights.length - 1] : null;
    const weightDelta = startW != null && latestW != null && weights.length >= 2 ? roundTo(latestW - startW, 1) : null;
    const weightDeltaPct =
      weightDelta != null && startW != null && startW > 0 ? roundTo((weightDelta / startW) * 100, 1) : null;

    return {
      exerciseName: ordered[0].exerciseName,
      sessionCount: ordered.length,
      startWeightKg: startW,
      latestWeightKg: latestW,
      peakWeightKg: weights.length > 0 ? Math.max(...weights) : null,
      weightDeltaKg: weightDelta,
      weightDeltaPct,
      startEstimated1RMKg: oneRMs.length > 0 ? oneRMs[0] : null,
      latestEstimated1RMKg: oneRMs.length > 0 ? oneRMs[oneRMs.length - 1] : null,
      entries: ordered,
    };
  });

  const hasProgressionData = sessionVolumeSeries.length > 0 || exercises.length > 0;
  const exerciseProgression: ExerciseProgressionAnalytics = {
    available: hasProgressionData,
    reason: hasProgressionData
      ? `Tracked from ${exercises.length} parsed exercise series and ${sessionVolumeSeries.length} recorded volume sessions.`
      : 'No total_volume_kg, sets_completed, or structured exercise set weights recorded in gym sessions.',
    sessionVolumeSeries,
    exercises,
  };

  return {
    sessionCount: basic.sessionCount,
    totalDurationMinutes: basic.totalDurationMinutes,
    avgDurationMinutes: basic.avgDurationMinutes,
    setsRecordedCount: setsVals.length,
    totalSetsCompleted: setsVals.length > 0 ? setsVals.reduce((a, b) => a + b, 0) : null,
    volumeRecordedCount: volVals.length,
    totalVolumeKg,
    avgVolumePerSessionKg: volVals.length > 0 && totalVolumeKg != null ? roundTo(totalVolumeKg / volVals.length, 1) : null,
    volumeTrend: computeHalfSplitTrend(volVals, 50, false),
    ratedSessionCount: basic.ratedSessionCount,
    unratedSessionCount: basic.unratedSessionCount,
    avgRpe: basic.avgRpe,
    totalTrainingLoad: basic.totalTrainingLoad,
    avgHeartRateBpm: meanOrNull(sorted.map(g => g.avgHeartRateBpm), 1),
    totalActiveCaloriesKcal: calVals.length > 0 ? calVals.reduce((a, b) => a + b, 0) : null,
    exerciseProgression,
  };
}

export function computeRunningAnalytics(runRows: PhysicalTraining[]): RunningAnalytics {
  const sorted = sortChronologicalAsc(runRows);
  const basic = summarizeModalityBasic('running', sorted);

  const runsWithDist = sorted.filter(r => r.distanceMeters != null && r.distanceMeters > 0);
  const runsWithPace = runsWithDist.filter(r => r.durationMinutes > 0);

  const totalDistanceMeters =
    runsWithDist.length > 0 ? roundTo(runsWithDist.reduce((s, r) => s + r.distanceMeters!, 0), 1) : null;
  const totalDistanceKm = totalDistanceMeters != null ? roundTo(totalDistanceMeters / 1000, 2) : null;
  const avgDistanceKm =
    totalDistanceKm != null && runsWithDist.length > 0 ? roundTo(totalDistanceKm / runsWithDist.length, 2) : null;
  const longestRunKm =
    runsWithDist.length > 0
      ? roundTo(Math.max(...runsWithDist.map(r => r.distanceMeters! / 1000)), 2)
      : null;

  const paceDurationSum = runsWithPace.reduce((s, r) => s + r.durationMinutes, 0);
  const paceKmSum = runsWithPace.reduce((s, r) => s + r.distanceMeters! / 1000, 0);
  const avgPaceMinPerKm = paceKmSum > 0 ? roundTo(paceDurationSum / paceKmSum, 2) : null;

  const perRunPaces = runsWithPace.map(r => roundTo(r.durationMinutes / (r.distanceMeters! / 1000), 2));
  const fastestPaceMinPerKm = perRunPaces.length > 0 ? Math.min(...perRunPaces) : null;

  const elevVals = sorted.filter(r => r.elevationGainMeters != null).map(r => r.elevationGainMeters!);

  const runs: RunningSessionPoint[] = sorted.map(r => {
    const distKm = r.distanceMeters != null && r.distanceMeters > 0 ? roundTo(r.distanceMeters / 1000, 2) : null;
    const pace = distKm != null && r.durationMinutes > 0 ? roundTo(r.durationMinutes / distKm, 2) : null;
    return {
      date: r.date,
      sessionId: r.id,
      durationMinutes: r.durationMinutes,
      distanceKm: distKm,
      paceMinPerKm: pace,
      paceFormatted: formatPaceMinPerKm(pace),
      rpe: r.rpe ?? null,
      trainingLoad: r.rpe != null ? r.durationMinutes * r.rpe : null,
      avgHeartRateBpm: r.avgHeartRateBpm ?? null,
    };
  });

  return {
    sessionCount: basic.sessionCount,
    totalDurationMinutes: basic.totalDurationMinutes,
    avgDurationMinutes: basic.avgDurationMinutes,
    distanceRecordedCount: runsWithDist.length,
    sessionsMissingDistance: sorted.length - runsWithDist.length,
    totalDistanceMeters,
    totalDistanceKm,
    avgDistanceKm,
    longestRunKm,
    paceRecordedCount: runsWithPace.length,
    avgPaceMinPerKm,
    avgPaceFormatted: formatPaceMinPerKm(avgPaceMinPerKm),
    fastestPaceMinPerKm,
    fastestPaceFormatted: formatPaceMinPerKm(fastestPaceMinPerKm),
    paceTrend: computeHalfSplitTrend(perRunPaces, 0.15, true), // Lower min/km = faster = improving
    totalElevationGainMeters: elevVals.length > 0 ? roundTo(elevVals.reduce((a, b) => a + b, 0), 1) : null,
    avgHeartRateBpm: meanOrNull(sorted.map(r => r.avgHeartRateBpm), 1),
    ratedSessionCount: basic.ratedSessionCount,
    unratedSessionCount: basic.unratedSessionCount,
    avgRpe: basic.avgRpe,
    totalTrainingLoad: basic.totalTrainingLoad,
    runs,
  };
}

export function computeConditioningAnalytics(rows: PhysicalTraining[]): ConditioningAnalytics {
  const sorted = sortChronologicalAsc(rows);
  const basic = summarizeModalityBasic('conditioning', sorted);
  const intensityDistribution: Record<string, number> = {};
  for (const r of sorted) {
    const key = r.intensity || 'Unspecified';
    intensityDistribution[key] = (intensityDistribution[key] ?? 0) + 1;
  }
  const maxHrs = sorted.filter(r => r.maxHeartRateBpm != null).map(r => r.maxHeartRateBpm!);
  const calVals = sorted.filter(r => r.activeCaloriesKcal != null).map(r => r.activeCaloriesKcal!);

  return {
    sessionCount: basic.sessionCount,
    totalDurationMinutes: basic.totalDurationMinutes,
    avgDurationMinutes: basic.avgDurationMinutes,
    ratedSessionCount: basic.ratedSessionCount,
    unratedSessionCount: basic.unratedSessionCount,
    avgRpe: basic.avgRpe,
    totalTrainingLoad: basic.totalTrainingLoad,
    intensityDistribution,
    avgHeartRateBpm: meanOrNull(sorted.map(r => r.avgHeartRateBpm), 1),
    peakHeartRateBpmObserved: maxHrs.length > 0 ? Math.max(...maxHrs) : null,
    avgStrainScore: meanOrNull(sorted.map(r => r.strainScore), 1),
    totalActiveCaloriesKcal: calVals.length > 0 ? calVals.reduce((a, b) => a + b, 0) : null,
    durationTrend: computeHalfSplitTrend(sorted.map(r => r.durationMinutes), 5, false),
  };
}

export function computeMobilityAnalytics(
  rows: PhysicalTraining[],
  referenceDate: string
): MobilityAnalytics {
  const sorted = sortChronologicalAsc(rows);
  const basic = summarizeModalityBasic('mobility', sorted);
  const last28 = filterByDateWindow(sorted, referenceDate, 28);

  const activeWeeks = new Set<string>();
  for (let w = 0; w < 4; w++) {
    const end = subtractDaysIso(referenceDate, w * 7);
    const start = subtractDaysIso(end, 6);
    if (last28.some(r => r.date >= start && r.date <= end)) {
      activeWeeks.add(`${start}_${end}`);
    }
  }

  return {
    sessionCount: basic.sessionCount,
    totalDurationMinutes: basic.totalDurationMinutes,
    avgDurationMinutes: basic.avgDurationMinutes,
    ratedSessionCount: basic.ratedSessionCount,
    unratedSessionCount: basic.unratedSessionCount,
    avgRpe: basic.avgRpe,
    totalTrainingLoad: basic.totalTrainingLoad,
    sessionsLast28d: last28.length,
    activeWeeksLast4Weeks: activeWeeks.size,
  };
}

function buildLoadAndDurationOverview(
  physicalRows: PhysicalTraining[],
  referenceDate: string
): { loadAndDuration: AthleticLoadOverview; otherModalities: ModalitySummaryRow[] } {
  const sorted = sortChronologicalAsc(physicalRows);
  const durations = sorted.map(p => p.durationMinutes);
  const durationSummary = summarizeSeries(durations, durations.length > 0 ? durations[durations.length - 1] : null, 1);

  const ratedRows = sorted.filter(p => p.rpe != null);
  const rpeValues = ratedRows.map(p => p.rpe!);
  const rpeSummary = summarizeSeries(rpeValues, rpeValues.length > 0 ? rpeValues[rpeValues.length - 1] : null, 1);
  const rpeDistribution: Record<string, number> = {};
  for (const r of rpeValues) {
    const k = String(r);
    rpeDistribution[k] = (rpeDistribution[k] ?? 0) + 1;
  }

  const loadValues = ratedRows.map(p => p.durationMinutes * p.rpe!);
  const totalLoad = loadValues.length > 0 ? loadValues.reduce((a, b) => a + b, 0) : null;

  // Map normalized physical records cleanly to ActivitySession shape for calculateTrainingLoad (ACWR / rolling 7d-28d)
  const asActivitySessions: ActivitySession[] = sorted.map(p => ({
    id: p.sessionId || p.id,
    athleteId: p.athleteId,
    date: p.date,
    startTime: null,
    durationMinutes: p.durationMinutes,
    activityType: p.modality,
    trainingDomain: p.modality === 'mobility' || p.modality === 'recovery' ? 'RECOVERY' : 'PHYSICAL',
    intensity: p.intensity,
    rpe: p.rpe,
    notes: p.notes,
    source: p.source,
    dataClass: p.dataClass,
    measurementUnits: p.measurementUnits,
    recordStatus: p.recordStatus,
    externalId: p.externalId,
    sourceSyncedAt: p.sourceSyncedAt,
    sourceMetadata: p.sourceMetadata,
    recordedAt: p.recordedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }));

  const rollingLoad = calculateTrainingLoad(asActivitySessions, referenceDate);

  // Build 6-week chronological series
  const weeklySeries: WeeklyAthleticLoadPoint[] = [];
  for (let w = 5; w >= 0; w--) {
    const weekEnd = subtractDaysIso(referenceDate, w * 7);
    const weekStart = subtractDaysIso(weekEnd, 6);
    const inWeek = sorted.filter(p => p.date >= weekStart && p.date <= weekEnd);
    const ratedInWeek = inWeek.filter(p => p.rpe != null);
    weeklySeries.push({
      weekStart,
      weekEnd,
      sessionCount: inWeek.length,
      totalDurationMinutes: inWeek.reduce((s, p) => s + p.durationMinutes, 0),
      ratedSessionCount: ratedInWeek.length,
      unratedSessionCount: inWeek.length - ratedInWeek.length,
      avgRpe: meanOrNull(ratedInWeek.map(p => p.rpe), 1),
      totalTrainingLoad:
        ratedInWeek.length > 0
          ? ratedInWeek.reduce((s, p) => s + p.durationMinutes * p.rpe!, 0)
          : null,
    });
  }

  // Group all physical modalities cleanly
  const byModality = new Map<string, PhysicalTraining[]>();
  for (const p of sorted) {
    const key = p.modality.toLowerCase();
    if (!byModality.has(key)) byModality.set(key, []);
    byModality.get(key)!.push(p);
  }

  const modalityBreakdown = Array.from(byModality.entries())
    .map(([mod, rows]) => summarizeModalityBasic(mod, rows))
    .sort((a, b) => b.totalDurationMinutes - a.totalDurationMinutes);

  const coreModalities = new Set(['gym', 'running', 'conditioning', 'mobility']);
  const otherModalities = modalityBreakdown.filter(m => !coreModalities.has(m.modality));

  return {
    loadAndDuration: {
      totalSessions: sorted.length,
      trainingDuration: {
        ...durationSummary,
        totalMinutes: durations.reduce((a, b) => a + b, 0),
      },
      sessionRpe: {
        ...rpeSummary,
        ratedCount: ratedRows.length,
        unratedCount: sorted.length - ratedRows.length,
        distribution: rpeDistribution,
      },
      trainingLoad: {
        ratedCount: ratedRows.length,
        unratedCount: sorted.length - ratedRows.length,
        totalLoad,
        meanSessionLoad: meanOrNull(loadValues, 1),
        load7d: rollingLoad.load7d,
        load14d: rollingLoad.load14d,
        load28d: rollingLoad.load28d,
        chronicWeeklyLoadAvg: roundTo(rollingLoad.load28d / 4, 1),
        acwr: rollingLoad.acwr,
        acwrClassification: rollingLoad.acwrClassification,
        loadTrend: rollingLoad.loadTrend,
      },
      weeklySeries,
      modalityBreakdown,
    },
    otherModalities,
  };
}

function computeAthleticWellnessLinks(
  physicalRows: PhysicalTraining[],
  wellness: SharedWellnessDataset
): AthleticWellnessLinks {
  // Aggregate physical training load per day (only on days with rated sessions)
  const loadByDate = new Map<string, number>();
  const rpePairs: { x: number; y: number }[] = [];
  const recByDate = new Map(wellness.recoveryRecords.map(r => [r.date, r]));
  const sleepByDate = new Map(wellness.sleepRecords.map(s => [s.date, s]));

  for (const p of physicalRows) {
    if (p.rpe == null) continue;
    const load = p.durationMinutes * p.rpe;
    loadByDate.set(p.date, (loadByDate.get(p.date) ?? 0) + load);
    const sameDayRec = recByDate.get(p.date);
    if (sameDayRec?.energy != null) {
      rpePairs.push({ x: load, y: sameDayRec.energy });
    }
  }

  const nextDayFatiguePairs: { x: number; y: number }[] = [];
  const nextDaySorenessPairs: { x: number; y: number }[] = [];
  const sleepPairs: { x: number; y: number }[] = [];

  for (const [date, dailyLoad] of loadByDate) {
    const nextDate = subtractDaysIso(date, -1); // +1 calendar day
    const nextRec = recByDate.get(nextDate);
    if (nextRec?.fatigue != null) nextDayFatiguePairs.push({ x: dailyLoad, y: nextRec.fatigue });
    if (nextRec?.soreness != null) nextDaySorenessPairs.push({ x: dailyLoad, y: nextRec.soreness });

    const sameNightSleep = sleepByDate.get(date);
    if (sameNightSleep) sleepPairs.push({ x: dailyLoad, y: sameNightSleep.durationHours });
  }

  return {
    sessionLoadVsEnergy: computePearsonCorrelation(rpePairs),
    sessionLoadVsNextDayFatigue: computePearsonCorrelation(nextDayFatiguePairs),
    sessionLoadVsNextDaySoreness: computePearsonCorrelation(nextDaySorenessPairs),
    sessionLoadVsSleepDuration: computePearsonCorrelation(sleepPairs),
  };
}

// ─── Main Pure Orchestrator ─────────────────────────────────────────────────

export function computeAthleticDevelopmentAnalytics(
  dataset: AthleticDevelopmentDataset,
  options?: {
    referenceDate?: string;
    windowDays?: number;
    filter?: AthleticDevelopmentFilter;
  }
): AthleticDevelopmentReport {
  const referenceDate = todayIsoDate(options?.referenceDate);
  const windowDays = options?.windowDays && options.windowDays > 0 ? options.windowDays : null;
  const activeFilter = options?.filter ?? {};

  const normalized = normalizePhysicalRecords(dataset.physicalTraining, dataset.activitySessions);
  const byWindow = filterByDateWindow(normalized, referenceDate, windowDays ?? undefined);
  const filtered = activeFilter.modality
    ? byWindow.filter(p => p.modality.toLowerCase() === activeFilter.modality!.toLowerCase())
    : byWindow;

  const gymRows = filtered.filter(p => p.modality.toLowerCase() === 'gym');
  const runRows = filtered.filter(p => p.modality.toLowerCase() === 'running');
  const condRows = filtered.filter(p => p.modality.toLowerCase() === 'conditioning');
  const mobRows = filtered.filter(p => p.modality.toLowerCase() === 'mobility');

  const { loadAndDuration, otherModalities } = buildLoadAndDurationOverview(filtered, referenceDate);
  const connectedSharedWellness = computeSharedWellnessAnalytics(dataset.sharedWellness, {
    referenceDate,
    windowDays: windowDays ?? undefined,
  });

  return {
    domain: 'athletic_development',
    referenceDate,
    windowDays,
    activeFilter,
    note: 'Athletic development metrics exclude cricket skill/match records and preserve every modality without arbitrary composite scoring.',
    gym: computeGymAnalytics(gymRows),
    running: computeRunningAnalytics(runRows),
    conditioning: computeConditioningAnalytics(condRows),
    mobility: computeMobilityAnalytics(mobRows, referenceDate),
    loadAndDuration,
    otherModalities,
    wellnessLinks: computeAthleticWellnessLinks(filtered, dataset.sharedWellness),
    connectedSharedWellness,
  };
}

import { createScopedDatasetCache, type ScopedDatasetCache } from './shared-dataset';

// ─── DB-Backed Service Function ─────────────────────────────────────────────

export async function getAthleticDevelopmentAnalytics(
  params?: AnalyticsScopeParams & {
    referenceDate?: string;
    windowDays?: number;
    filter?: AthleticDevelopmentFilter;
    datasetCache?: ScopedDatasetCache;
  }
): Promise<{ athleteId: string; dataClass: DataClass; report: AthleticDevelopmentReport }> {
  const timer = startDurationTimer();
  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const ds = params?.datasetCache ?? createScopedDatasetCache(db, athleteId, dataClass);

  const report = computeAthleticDevelopmentAnalytics(
    {
      physicalTraining: ds.physicalTraining(),
      activitySessions: ds.activitySessions(),
      sharedWellness: {
        sleepRecords: ds.sleepRecords(),
        recoveryRecords: ds.recoveryRecords(),
        nutritionRecords: ds.nutritionRecords(),
      },
    },
    {
      referenceDate: params?.referenceDate,
      windowDays: params?.windowDays,
      filter: params?.filter,
    }
  );

  logger.perf('analytics.athletic', timer(), { athleteId, dataClass, sessionCount: report.loadAndDuration.totalSessions });
  return { athleteId, dataClass, report };
}
