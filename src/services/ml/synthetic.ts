import type { MLSourceBundleInput } from './dataset-builder';
import type { ActivitySession, BattingPerformance, BowlingPerformance, Match, SleepRecord } from '@/lib/db/schema';

export type SyntheticScenarioType =
  | 'stable_noise'
  | 'improving_trend'
  | 'declining_trend'
  | 'known_linear_relationship'
  | 'known_nonlinear_relationship'
  | 'missing_observations'
  | 'outliers_present'
  | 'regime_shift'
  | 'mixed_contexts'
  | 'insufficient_data'
  | 'constant_target'
  | 'deliberate_future_leakage_probe';

function createSeededRng(seed = 41) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function isoDaysBefore(baseDate: string, days: number): string {
  const d = new Date(`${baseDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Generates deterministic, seeded synthetic datasets for Phase 17 ML pipeline experimentation & testing.
 * Strictly tagged DEMO inside experimental scope and NEVER inserted into elevn.db REAL records.
 */
export function generateSyntheticMLScenario(
  scenario: SyntheticScenarioType,
  options?: { seed?: number; count?: number; referenceDate?: string }
): MLSourceBundleInput {
  const rng = createSeededRng(options?.seed ?? 2026);
  const ref = options?.referenceDate ?? '2026-12-09';
  const count = options?.count ?? (scenario === 'insufficient_data' ? 4 : 26);
  const athleteId = `synthetic-${scenario}`;

  const matches: Match[] = [];
  const battingPerformances: BattingPerformance[] = [];
  const bowlingPerformances: BowlingPerformance[] = [];
  const activitySessions: ActivitySession[] = [];
  const sleepRecords: SleepRecord[] = [];

  for (let i = 0; i < count; i++) {
    const daysAgo = (count - i) * 3;
    const mDate = isoDaysBefore(ref, daysAgo);
    const mId = `${scenario}-m-${i}`;
    const isAltContext = scenario === 'mixed_contexts' && i % 3 === 0;
    const sleepPrevDate = isoDaysBefore(mDate, 1);

    let sleepHours = 7.2 + (rng() - 0.5) * 1.4;
    if (scenario === 'known_linear_relationship') {
      sleepHours = 5.5 + (i % 6) * 0.6;
    } else if (scenario === 'known_nonlinear_relationship') {
      sleepHours = 5.0 + (i % 7) * 0.7;
    } else if (scenario === 'missing_observations' && i % 2 === 1) {
      sleepHours = NaN;
    }

    if (Number.isFinite(sleepHours)) {
      sleepRecords.push({
        id: `${scenario}-slp-${i}`,
        athleteId,
        date: sleepPrevDate,
        durationHours: Number(sleepHours.toFixed(2)),
        quality: 4,
        bedtime: '23:00',
        wakeTime: '06:30',
        deepSleepMinutes: null,
        remSleepMinutes: null,
        lightSleepMinutes: null,
        sleepEfficiencyPct: null,
        sleepScore: null,
        notes: null,
        source: 'manual',
        dataClass: 'DEMO',
        measurementUnits: '{"duration":"hours"}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: `${sleepPrevDate}T08:00:00Z`,
        createdAt: `${sleepPrevDate}T08:00:00Z`,
        updatedAt: `${sleepPrevDate}T08:00:00Z`,
      });
    }

    const loadDate = isoDaysBefore(mDate, 2);
    const duration = 60;
    const rpe = scenario === 'missing_observations' && i % 3 === 0 ? null : 6 + (i % 3);
    activitySessions.push({
      id: `${scenario}-act-${i}`,
      athleteId,
      date: loadDate,
      startTime: null,
      durationMinutes: scenario === 'outliers_present' && i === count - 1 ? 260 : duration,
      activityType: 'bowling',
      trainingDomain: 'CRICKET_SKILL',
      intensity: 'Moderate',
      rpe: scenario === 'outliers_present' && i === count - 1 ? 10 : rpe,
      notes: null,
      source: 'manual',
      dataClass: 'DEMO',
      measurementUnits: '{"duration":"minutes","rpe":"scale_1_10"}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${loadDate}T18:00:00Z`,
      createdAt: `${loadDate}T18:00:00Z`,
      updatedAt: `${loadDate}T18:00:00Z`,
    });

    let runs = 30;
    let balls = 25;
    let econ = 7.2;

    if (scenario === 'stable_noise') {
      runs = Math.round(32 + (rng() - 0.5) * 10);
      econ = Number((7.2 + (rng() - 0.5) * 0.8).toFixed(2));
    } else if (scenario === 'improving_trend') {
      runs = Math.round(18 + i * 1.6 + (rng() - 0.5) * 3);
      econ = Number(Math.max(4.5, 8.8 - i * 0.12 + (rng() - 0.5) * 0.25).toFixed(2));
    } else if (scenario === 'declining_trend') {
      runs = Math.max(5, Math.round(52 - i * 1.5 + (rng() - 0.5) * 3));
      econ = Number((5.8 + i * 0.12 + (rng() - 0.5) * 0.25).toFixed(2));
    } else if (scenario === 'known_linear_relationship') {
      // Exact strong linear dependency on prior sleep + prior load
      const loadVal = duration * (rpe ?? 7);
      econ = Number((11.5 - 0.62 * sleepHours - 0.0015 * loadVal + (rng() - 0.5) * 0.12).toFixed(2));
      runs = Math.round(10 + 5.5 * sleepHours + (rng() - 0.5) * 2);
    } else if (scenario === 'known_nonlinear_relationship') {
      // Inverted U around 7.5h sleep for runs / U-curve for economy
      const dev = sleepHours - 7.5;
      runs = Math.max(8, Math.round(52 - 5 * dev * dev + (rng() - 0.5) * 2));
      econ = Number((5.6 + 0.55 * dev * dev + (rng() - 0.5) * 0.15).toFixed(2));
    } else if (scenario === 'outliers_present') {
      runs = i === count - 1 ? 118 : 30 + (i % 5);
      econ = i === count - 1 ? 13.5 : Number((6.8 + (i % 3) * 0.2).toFixed(2));
    } else if (scenario === 'regime_shift') {
      const shifted = i >= Math.floor(count * 0.65);
      runs = shifted ? 48 + (i % 6) : 22 + (i % 5);
      econ = shifted ? 9.6 : 6.1;
    } else if (scenario === 'constant_target') {
      runs = 30;
      balls = 24;
      econ = 7.0;
    } else if (
      scenario === 'missing_observations' ||
      scenario === 'mixed_contexts' ||
      scenario === 'insufficient_data' ||
      scenario === 'deliberate_future_leakage_probe'
    ) {
      const effSleep = Number.isFinite(sleepHours) ? sleepHours : 6.8;
      runs = Math.round(12 + 4.8 * effSleep + (rng() - 0.5) * 4);
      econ = Number((10.6 - 0.48 * effSleep + (rng() - 0.5) * 0.25).toFixed(2));
    }

    matches.push({
      id: mId,
      athleteId,
      date: mDate,
      startTime: null,
      opponent: `Synthetic Opp ${i + 1}`,
      format: isAltContext ? 'ODI' : 'T20',
      venue: 'Synthetic Ground',
      matchType: 'club',
      result: 'WON',
      notes: null,
      energyRating: 7,
      fatigueRating: 4,
      confidenceRating: 7,
      matchIntensity: 7,
      ownTeamName: 'Synthetic XI',
      ballType: isAltContext ? 'TENNIS' : 'LEATHER',
      customBallType: null,
      pitchType: isAltContext ? 'ASTROTURF' : 'TURF',
      matchOvers: isAltContext ? 50 : 20,
      matchEnvironment: isAltContext ? 'BOX_TURF' : 'GROUND',
      source: 'manual',
      dataClass: 'DEMO',
      measurementUnits: '{"overs":"overs_base6","ratings":"scale_1_10"}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${mDate}T20:00:00Z`,
      createdAt: `${mDate}T20:00:00Z`,
      updatedAt: `${mDate}T20:00:00Z`,
    });

    battingPerformances.push({
      id: `${scenario}-bat-${i}`,
      matchId: mId,
      athleteId,
      date: mDate,
      runs,
      balls,
      fours: Math.floor(runs / 8),
      sixes: Math.floor(runs / 20),
      battingPosition: 4,
      dismissal: i % 4 === 0 ? 'Not Out' : 'Caught',
      source: 'manual',
      dataClass: 'DEMO',
      measurementUnits: '{"runs":"count","balls":"count","strike_rate":"runs_per_100_balls"}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${mDate}T20:00:00Z`,
      createdAt: `${mDate}T20:00:00Z`,
      updatedAt: `${mDate}T20:00:00Z`,
    });

    const overs = 4;
    const runsConceded = Math.max(4, Math.round(econ * overs));
    bowlingPerformances.push({
      id: `${scenario}-bowl-${i}`,
      matchId: mId,
      athleteId,
      date: mDate,
      overs,
      runsConceded,
      wickets: econ < 7 ? 2 : 1,
      maidens: 0,
      wides: 1,
      noBalls: 0,
      source: 'manual',
      dataClass: 'DEMO',
      measurementUnits: '{"overs":"overs_base6","runs_conceded":"runs","economy":"runs_per_over"}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${mDate}T20:00:00Z`,
      createdAt: `${mDate}T20:00:00Z`,
      updatedAt: `${mDate}T20:00:00Z`,
    });
  }

  return {
    athleteId,
    dataClass: 'DEMO',
    matches,
    battingPerformances,
    bowlingPerformances,
    activitySessions,
    sleepRecords,
    recoveryRecords: [],
    nutritionRecords: [],
    referenceDate: ref,
  };
}
