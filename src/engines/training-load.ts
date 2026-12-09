/**
 * ELEVN Training Load Engine
 * 
 * Session Load = Duration (minutes) × RPE (1-10)
 * All calculations are deterministic.
 */

import type { ActivitySession } from '@/lib/db/schema';
import { CRICKET_ACTIVITY_TYPES, PHYSICAL_ACTIVITY_TYPES } from '@/types';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface TrainingLoadResult {
  dailyLoad: number;
  load7d: number;
  load14d: number;
  load28d: number;
  cricketLoad7d: number;
  physicalLoad7d: number;
  recoveryLoad7d: number;
  acwr: number | null;
  loadTrend: 'increasing' | 'stable' | 'decreasing';
  totalSessions7d: number;
  ratedSessions7d: number;
  unratedSessions7d: number;
  totalDuration7d: number;
  avgRPE7d: number | null;
  acwrClassification: string;
}

// ─── Core Calculations ──────────────────────────────────────────────────────

/**
 * Session Load = Duration × RPE
 */
export function calculateSessionLoad(durationMinutes: number, rpe: number): number {
  return durationMinutes * rpe;
}

/**
 * Calculate load for sessions within a date range
 */
export function calculatePeriodLoad(sessions: ActivitySession[], referenceDate: string, days: number): number {
  const ref = new Date(referenceDate);
  const start = new Date(ref);
  start.setDate(start.getDate() - days);

  return sessions
    .filter(s => {
      const d = new Date(s.date);
      return d >= start && d <= ref && s.rpe != null;
    })
    .reduce((total, s) => total + calculateSessionLoad(s.durationMinutes, s.rpe!), 0);
}

/**
 * Calculate load filtered by activity type category
 */
export function calculateCategoryLoad(
  sessions: ActivitySession[],
  referenceDate: string,
  days: number,
  types: string[]
): number {
  const ref = new Date(referenceDate);
  const start = new Date(ref);
  start.setDate(start.getDate() - days);

  return sessions
    .filter(s => {
      const d = new Date(s.date);
      return d >= start && d <= ref && types.includes(s.activityType) && s.rpe != null;
    })
    .reduce((total, s) => total + calculateSessionLoad(s.durationMinutes, s.rpe!), 0);
}

/**
 * Acute:Chronic Workload Ratio
 * ACWR = 7-day load / (28-day load / 4)
 */
export function calculateACWR(load7d: number, load28d: number): number | null {
  const chronicWeeklyAvg = load28d / 4;
  if (chronicWeeklyAvg === 0) return null;
  return Number((load7d / chronicWeeklyAvg).toFixed(2));
}

/**
 * Classify ACWR range (product heuristic, NOT medical)
 */
export function classifyACWR(acwr: number | null): string {
  if (acwr === null) return 'Insufficient data';
  if (acwr < 0.8) return 'Under-training';
  if (acwr <= 1.3) return 'Optimal';
  if (acwr <= 1.5) return 'Elevated';
  return 'High spike';
}

/**
 * Determine load trend from recent daily loads
 */
export function classifyLoadTrend(sessions: ActivitySession[], referenceDate: string): 'increasing' | 'stable' | 'decreasing' {
  const currentWeek = calculatePeriodLoad(sessions, referenceDate, 7);
  
  const prevRef = new Date(referenceDate);
  prevRef.setDate(prevRef.getDate() - 7);
  const previousWeek = calculatePeriodLoad(sessions, prevRef.toISOString().split('T')[0], 7);

  if (previousWeek === 0) return 'stable';
  const change = ((currentWeek - previousWeek) / previousWeek) * 100;

  if (change > 15) return 'increasing';
  if (change < -15) return 'decreasing';
  return 'stable';
}

/**
 * Calculate comprehensive training load metrics
 */
export function calculateTrainingLoad(sessions: ActivitySession[], referenceDate?: string): TrainingLoadResult {
  const ref = referenceDate || new Date().toISOString().split('T')[0];

  const load7d = calculatePeriodLoad(sessions, ref, 7);
  const load14d = calculatePeriodLoad(sessions, ref, 14);
  const load28d = calculatePeriodLoad(sessions, ref, 28);
  const acwr = calculateACWR(load7d, load28d);

  // Sessions in last 7 days
  const refDate = new Date(ref);
  const weekStart = new Date(refDate);
  weekStart.setDate(weekStart.getDate() - 7);
  const weekSessions = sessions.filter(s => {
    const d = new Date(s.date);
    return d >= weekStart && d <= refDate;
  });

  const rpes = weekSessions.filter(s => s.rpe != null).map(s => s.rpe!);

  return {
    dailyLoad: calculatePeriodLoad(sessions, ref, 1),
    load7d,
    load14d,
    load28d,
    cricketLoad7d: calculateCategoryLoad(sessions, ref, 7, CRICKET_ACTIVITY_TYPES as unknown as string[]),
    physicalLoad7d: calculateCategoryLoad(sessions, ref, 7, PHYSICAL_ACTIVITY_TYPES as unknown as string[]),
    recoveryLoad7d: calculateCategoryLoad(sessions, ref, 7, ['mobility', 'recovery']),
    acwr,
    loadTrend: classifyLoadTrend(sessions, ref),
    totalSessions7d: weekSessions.length,
    ratedSessions7d: rpes.length,
    unratedSessions7d: weekSessions.length - rpes.length,
    totalDuration7d: weekSessions.reduce((s, sess) => s + sess.durationMinutes, 0),
    avgRPE7d: rpes.length > 0 ? Number((rpes.reduce((s, r) => s + r, 0) / rpes.length).toFixed(1)) : null,
    acwrClassification: classifyACWR(acwr),
  };
}
