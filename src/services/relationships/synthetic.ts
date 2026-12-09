import type {
  ActivitySession,
  Athlete,
  AthleteGoal,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  FieldingPerformance,
  Match,
  NutritionRecord,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import type { DataClass } from '@/types';
import type { RelationshipEngineInput } from './engine';

export type SyntheticRelationshipScenario =
  | 'positive_linear'
  | 'negative_linear'
  | 'no_relationship'
  | 'nonlinear_u_curve'
  | 'confounded_context_simpson'
  | 'outlier_driven'
  | 'lagged_7d_response'
  | 'regime_changing_relationship'
  | 'missing_selection_bias'
  | 'insufficient_data'
  | 'constant_variables'
  | 'multiple_comparisons_noise'
  | 'temporal_leakage_probe'
  | 'role_transition_incompatible';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addDays(baseIso: string, delta: number): string {
  const d = new Date(`${baseIso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().split('T')[0];
}

export function generateSyntheticRelationshipScenario(
  scenario: SyntheticRelationshipScenario,
  options?: { seed?: number; count?: number; dataClass?: DataClass }
): {
  scenario: SyntheticRelationshipScenario;
  expectedBehavior: string;
  dataset: RelationshipEngineInput;
} {
  const rand = mulberry32(options?.seed ?? 2026);
  const count = options?.count ?? 14;
  const athleteId = `syn-rel-${scenario}`;
  const dataClass: DataClass = options?.dataClass ?? 'DEMO';
  const startIso = '2026-01-05';

  const athlete: Athlete = {
    id: athleteId,
    userId: 'syn-user',
    name: `Synthetic ${scenario}`,
    dateOfBirth: null,
    country: null,
    city: null,
    primarySport: 'Cricket',
    playingRole: 'Batting all-rounder',
    battingStyle: 'Right-hand',
    bowlingStyle: scenario === 'role_transition_incompatible' ? 'Leg-spin' : 'Right-arm medium',
    preferredBattingPosition: 'Top order (1-3)',
    primaryFormatsJson: '["T20"]',
    heightCm: 178,
    weightKg: 72,
    experienceLevel: 'Club',
    teamOrAcademy: 'Synthetic Lab XI',
    yearsExperience: 5,
    trainingEnvironment: 'Turf',
    developmentPrioritiesJson: '["Batting development","Sleep recovery"]',
    primaryGoalTitle: null,
    primaryGoalTargetDate: null,
    primaryGoalSummary: null,
    cricketSessionsPerWeek: 4,
    physicalSessionsPerWeek: 3,
    avgSleepHours: 7.5,
    preferredTrainingDaysJson: '[]',
    trainingAvailability: null,
    trainingLimitationNote: null,
    onboardingStatus: 'completed',
    onboardingStep: 5,
    onboardingCompletedAt: `${startIso}T00:00:00.000Z`,
    guidanceDismissed: 0,
    source: 'manual',
    dataClass,
    measurementUnits: '{}',
    recordStatus: 'active',
    externalId: null,
    sourceSyncedAt: null,
    sourceMetadata: null,
    recordedAt: `${startIso}T00:00:00.000Z`,
    createdAt: `${startIso}T00:00:00.000Z`,
    updatedAt: `${startIso}T00:00:00.000Z`,
  };

  const matches: Match[] = [];
  const batting: BattingPerformance[] = [];
  const bowling: BowlingPerformance[] = [];
  const fielding: FieldingPerformance[] = [];
  const sessions: ActivitySession[] = [];
  const cricketSkill: CricketSkillTraining[] = [];
  const physical: PhysicalTraining[] = [];
  const sleep: SleepRecord[] = [];
  const recovery: RecoveryRecord[] = [];
  const nutrition: NutritionRecord[] = [];
  const goals: AthleteGoal[] = [];

  const n = scenario === 'insufficient_data' ? 3 : count;

  for (let i = 0; i < n; i++) {
    const d = addDays(startIso, i * 8); // 8-day spacing prevents window overlap contamination
    const mId = `${athleteId}-m-${i}`;
    let ballType = 'LEATHER';
    let env = 'GROUND';
    let format = 'T20';
    let pitch = 'TURF';

    if (scenario === 'confounded_context_simpson' && i >= Math.floor(n / 2)) {
      ballType = 'TENNIS';
      env = 'BOX_TURF';
      format = 'LIMITED_OVERS';
      pitch = 'ASTROTURF';
    } else if (scenario === 'role_transition_incompatible' && i >= Math.floor(n / 2)) {
      ballType = 'TENNIS';
      env = 'BOX_TURF';
    }

    matches.push({
      id: mId,
      athleteId,
      date: d,
      startTime: null,
      opponent: `Synthetic XI ${i + 1}`,
      format,
      venue: env,
      matchType: 'League',
      result: 'WON',
      notes: null,
      energyRating: 7,
      fatigueRating: 4,
      confidenceRating: 7,
      matchIntensity: 8,
      ownTeamName: 'Synthetic Lab',
      ballType,
      customBallType: null,
      pitchType: pitch,
      matchOvers: 20,
      matchEnvironment: env,
      source: 'manual',
      dataClass,
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${d}T18:00:00.000Z`,
      createdAt: `${d}T18:00:00.000Z`,
      updatedAt: `${d}T18:00:00.000Z`,
    });

    const u = (i / Math.max(1, n - 1));
    let slHours = Number((6.0 + u * 2.5 + (rand() - 0.5) * 0.2).toFixed(2));
    if (scenario === 'constant_variables') slHours = 7.5;
    if (scenario === 'outlier_driven') slHours = i === n - 1 ? 9.5 : Number((6.4 + (i % 3) * 0.25).toFixed(2));
    if (scenario === 'confounded_context_simpson') {
      // Leather cohort: slHours 5.2..6.5 -> slightly lower SR if sleep rises; Tennis cohort: slHours 8.0..9.2 -> higher baseline SR -> pooled positive, stratified non-positive!
      slHours = i < Math.floor(n / 2) ? Number((5.2 + (i % 4) * 0.3).toFixed(2)) : Number((8.0 + ((i - Math.floor(n / 2)) % 4) * 0.3).toFixed(2));
    }

    const skipSleep = scenario === 'missing_selection_bias' && i % 2 === 1;
    if (!skipSleep) {
      sleep.push({
        id: `${athleteId}-sl-${i}`,
        athleteId,
        date: d,
        bedtime: '22:30',
        wakeTime: '06:30',
        durationHours: slHours,
        quality: 4,
        source: 'manual',
        dataClass,
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: `${d}T07:00:00.000Z`,
        createdAt: `${d}T07:00:00.000Z`,
        updatedAt: `${d}T07:00:00.000Z`,
      } as SleepRecord);
    }

    // Prior-week batting training & load
    const batTrainMin = scenario === 'lagged_7d_response' ? 30 + (i % 5) * 35 : 40 + i * 5;
    const trainDate = addDays(d, -3);
    sessions.push({
      id: `${athleteId}-ses-${i}`,
      athleteId,
      date: trainDate,
      startTime: null,
      durationMinutes: batTrainMin,
      activityType: 'batting_nets',
      trainingDomain: 'CRICKET_SKILL',
      intensity: 'moderate',
      rpe: 7,
      notes: null,
      source: 'manual',
      dataClass,
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${trainDate}T17:00:00.000Z`,
      createdAt: `${trainDate}T17:00:00.000Z`,
      updatedAt: `${trainDate}T17:00:00.000Z`,
    });

    // Compute outcome runs & balls according to scenario relationship
    let targetSr = 120;
    if (scenario === 'positive_linear') {
      targetSr = 85 + (slHours - 5.5) * 24 + (rand() - 0.5) * 4;
    } else if (scenario === 'negative_linear') {
      targetSr = 165 - (slHours - 5.5) * 22 + (rand() - 0.5) * 4;
    } else if (scenario === 'no_relationship' || scenario === 'multiple_comparisons_noise') {
      targetSr = 115 + (rand() - 0.5) * 35;
    } else if (scenario === 'nonlinear_u_curve') {
      const dist = slHours - 7.25;
      targetSr = 155 - dist * dist * 18;
    } else if (scenario === 'confounded_context_simpson') {
      // Negative within each group, positive across groups!
      targetSr = i < Math.floor(n / 2) ? 105 - (slHours - 5.2) * 14 : 185 - (slHours - 8.0) * 14;
    } else if (scenario === 'outlier_driven') {
      targetSr = i === n - 1 ? 225 : 114 - (i % 3) * 4;
    } else if (scenario === 'lagged_7d_response') {
      targetSr = 90 + (batTrainMin - 30) * 0.45;
    } else if (scenario === 'regime_changing_relationship') {
      targetSr = i < Math.floor(n / 2) ? 90 + (slHours - 6.0) * 28 : 165 - (slHours - 7.2) * 26;
    } else if (scenario === 'constant_variables') {
      targetSr = 120;
    }

    const balls = 30;
    const runs = Math.max(2, Math.round((targetSr / 100) * balls));

    batting.push({
      id: `${athleteId}-bat-${i}`,
      matchId: mId,
      athleteId,
      date: d,
      runs,
      balls,
      fours: Math.floor(runs / 8),
      sixes: Math.floor(runs / 25),
      battingPosition: 3,
      dismissal: 'Caught',
      source: 'manual',
      dataClass,
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${d}T19:00:00.000Z`,
      createdAt: `${d}T19:00:00.000Z`,
      updatedAt: `${d}T19:00:00.000Z`,
    });

    const bowlEcon = scenario === 'positive_linear' ? 8.5 - (slHours - 6.0) * 0.9 : 6.8 + (rand() - 0.5) * 1.2;
    bowling.push({
      id: `${athleteId}-bwl-${i}`,
      matchId: mId,
      athleteId,
      date: d,
      overs: 4.0,
      runsConceded: Math.max(8, Math.round(bowlEcon * 4)),
      wickets: i % 2 === 0 ? 2 : 1,
      maidens: 0,
      wides: 1,
      noBalls: 0,
      source: 'manual',
      dataClass,
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: `${d}T20:00:00.000Z`,
      createdAt: `${d}T20:00:00.000Z`,
      updatedAt: `${d}T20:00:00.000Z`,
    });
  }

  let effectiveAt = addDays(startIso, n * 8 + 1);
  if (scenario === 'temporal_leakage_probe' && matches.length >= 6) {
    // Cut off before the final 4 extreme tail records to prove zero future leakage
    effectiveAt = matches[matches.length - 5].date;
  }

  const expectedByScenario: Record<SyntheticRelationshipScenario, string> = {
    positive_linear: 'Strong positive Pearson & Spearman r (~0.9+) on sleep -> batting_sr; passes ROBUST_HISTORICAL_ASSOCIATION.',
    negative_linear: 'Strong negative r (<= -0.9) on sleep -> batting_sr.',
    no_relationship: 'Weak/negligible correlation failing FDR significance -> EXPLORATORY_PATTERN.',
    nonlinear_u_curve: 'Non-monotonic inverted-U: linear correlation weak while middle quantile tertile peaks above tails.',
    confounded_context_simpson: 'Pooled cross-context r > 0 reverses inside dominant Leather context -> confounding alert triggers.',
    outlier_driven: 'Full r inflated by final outlier point; LOO sensitivity flips/collapses -> outlier_driven.',
    lagged_7d_response: '7d batting training minutes correlates positively with batting_sr across 7d window.',
    regime_changing_relationship: 'Early half positive vs recent half negative -> stabilityStatus === shifted.',
    missing_selection_bias: '50% excluded missing sleep logs triggers moderate/high selection bias flag.',
    insufficient_data: 'n = 3 < min 5 -> INSUFFICIENT_EVIDENCE with null coefficients.',
    constant_variables: 'Constant sleep (7.5h) & SR (120) -> NOT_EVALUABLE due to zero variance.',
    multiple_comparisons_noise: 'Random unrelated variables controlled via Holm & Benjamini-Hochberg FDR.',
    temporal_leakage_probe: 'Matches dated strictly after effectiveAt are excluded with zero bleed.',
    role_transition_incompatible: 'Mixed contexts & pace/spin change flagged via roleTransitionAffected & incompatibleContextWarnings.',
  };

  return {
    scenario,
    expectedBehavior: expectedByScenario[scenario],
    dataset: {
      athleteId,
      dataClass,
      effectiveAt,
      athlete,
      matches,
      battingPerformances: batting,
      bowlingPerformances: bowling,
      fieldingPerformances: fielding,
      activitySessions: sessions,
      cricketSkillTraining: cricketSkill,
      physicalTraining: physical,
      sleepRecords: sleep,
      recoveryRecords: recovery,
      nutritionRecords: nutrition,
      goals,
    },
  };
}
