import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidCalendarDate,
  validateGoalInput,
  validateMatchInput,
  validateMeasurementUnits,
  validateNutritionInput,
  validateOversWithBalls,
  validateProfileInput,
  validateRecoveryInput,
  validateSleepInput,
  validateTrainingInput,
} from '@/lib/validation/schemas';
import {
  ballsToOvers,
  calculateAggregatedBowling,
  calculateBowlingMetrics,
  oversToBalls,
} from '@/engines/cricket-metrics';
import { calculateTrainingLoad } from '@/engines/training-load';
import { assembleEvidence, createFactor } from '@/engines/evidence';
import { computeConfidence } from '@/engines/confidence';
import { findSimilarSessions } from '@/engines/similar-sessions';
import type { ActivitySession, BowlingPerformance } from '@/lib/db/schema';

describe('Calendar Date & Cricket Overs Validation', () => {
  it('validates real calendar dates and rejects impossible dates', () => {
    assert.equal(isValidCalendarDate('2026-02-28'), true);
    assert.equal(isValidCalendarDate('2024-02-29'), true);
    assert.equal(isValidCalendarDate('2025-02-29'), false);
    assert.equal(isValidCalendarDate('2026-04-31'), false);
    assert.equal(isValidCalendarDate('12-07-2026'), false);
  });

  it('validates cricket overs strictly using integer ball counts (.0 to .5)', () => {
    assert.deepEqual(validateOversWithBalls(0), { valid: true, balls: 0, normalizedOvers: 0 });
    assert.deepEqual(validateOversWithBalls(0.5), { valid: true, balls: 5, normalizedOvers: 0.5 });
    assert.deepEqual(validateOversWithBalls(4), { valid: true, balls: 24, normalizedOvers: 4 });
    assert.deepEqual(validateOversWithBalls(4.3), { valid: true, balls: 27, normalizedOvers: 4.3 });

    assert.equal(validateOversWithBalls(-0.1).valid, false);
    assert.equal(validateOversWithBalls(0.6).valid, false);
    assert.equal(validateOversWithBalls(3.8).valid, false);
    assert.equal(validateOversWithBalls(2.25).valid, false);
    assert.equal(validateOversWithBalls(Number.NaN).valid, false);
    assert.equal(validateOversWithBalls(Number.POSITIVE_INFINITY).valid, false);
  });

  it('computes bowling economy using true base-6 overs rather than base-10 decimal', () => {
    assert.equal(oversToBalls(4.3), 27);
    assert.equal(ballsToOvers(27), 4.3);

    const makeBowling = (overs: number, runsConceded: number, wickets: number, maidens: number): BowlingPerformance =>
      ({
        id: 'b1',
        matchId: 'm1',
        athleteId: 'a1',
        overs,
        runsConceded,
        wickets,
        maidens,
      }) as unknown as BowlingPerformance;

    const single = calculateBowlingMetrics(makeBowling(4.3, 27, 2, 0));
    assert.equal(single.economy, 6); // 27 runs in 4.5 true overs = 6.00 RPO (not 6.28)
    assert.equal(single.bowlingSR, 13.5); // 27 balls / 2 wickets

    const agg = calculateAggregatedBowling([
      makeBowling(3.4, 20, 1, 0),
      makeBowling(2.5, 19, 2, 0),
    ]);
    assert.equal(agg.totalOvers, 6.3); // 22 + 17 = 39 balls = 6.3 overs
    assert.equal(agg.overallEconomy, 6); // 39 runs / 6.5 true overs = 6.00
  });
});

describe('Cricket Match, Batting, Bowling & Fielding Validation', () => {
  const baseMatch = {
    date: '2026-04-10',
    ownTeamName: 'ELEVN XI',
    opponent: 'Metro Challengers',
    format: 'T20' as const,
    matchEnvironment: 'GROUND',
    venue: 'Wankhede Practice Ground',
    result: 'won',
    ballType: 'LEATHER',
    pitchType: 'TURF',
  };

  it('preserves and normalizes valid match context and stats', () => {
    const out = validateMatchInput({
      ...baseMatch,
      batting: { runs: 48, balls: 32, fours: 5, sixes: 2, battingPosition: 3, dismissal: 'Caught' },
      bowling: { overs: 4.0, runsConceded: 28, wickets: 2, maidens: 1, wides: 2, noBalls: 0 },
      fielding: { catches: 2, runOuts: 0, stumpings: 0, errors: 0 },
    });
    assert.equal(out.success, true);
    if (out.success) {
      assert.equal(out.data.result, 'WON');
      assert.equal(out.data.matchOvers, 20);
      assert.equal(out.data.bowling?.overs, 4);
    }
  });

  it('rejects impossible batting values', () => {
    const boundaryOverflow = validateMatchInput({
      ...baseMatch,
      batting: { runs: 10, balls: 6, fours: 3, sixes: 0, dismissal: 'Bowled' },
    });
    assert.equal(boundaryOverflow.success, false);

    const ballsOverflow = validateMatchInput({
      ...baseMatch,
      batting: { runs: 24, balls: 3, fours: 2, sixes: 2, dismissal: 'Not Out' },
    });
    assert.equal(ballsOverflow.success, false);

    const runsZeroBalls = validateMatchInput({
      ...baseMatch,
      batting: { runs: 4, balls: 0, fours: 1, dismissal: 'Not Out' },
    });
    assert.equal(runsZeroBalls.success, false);

    const didNotBatWithRuns = validateMatchInput({
      ...baseMatch,
      batting: { runs: 12, balls: 10, dismissal: 'Did Not Bat' },
    });
    assert.equal(didNotBatWithRuns.success, false);
  });

  it('rejects impossible bowling and match context inconsistencies', () => {
    const invalidBallCount = validateMatchInput({
      ...baseMatch,
      bowling: { overs: 3.7, runsConceded: 25 },
    });
    assert.equal(invalidBallCount.success, false);

    const exceedMatchOvers = validateMatchInput({
      ...baseMatch,
      bowling: { overs: 21, runsConceded: 120 },
    });
    assert.equal(exceedMatchOvers.success, false);

    const maidensTooHigh = validateMatchInput({
      ...baseMatch,
      bowling: { overs: 2.5, runsConceded: 10, maidens: 3 },
    });
    assert.equal(maidensTooHigh.success, false);

    const extrasExceedRuns = validateMatchInput({
      ...baseMatch,
      bowling: { overs: 1, runsConceded: 3, wides: 3, noBalls: 2 },
    });
    assert.equal(extrasExceedRuns.success, false);

    const badFormatResult = validateMatchInput({
      ...baseMatch,
      result: 'DRAW',
    });
    assert.equal(badFormatResult.success, false);

    const otherWithoutCustomBall = validateMatchInput({
      ...baseMatch,
      ballType: 'OTHER',
    });
    assert.equal(otherWithoutCustomBall.success, false);

    const limitedWithoutOvers = validateMatchInput({
      ...baseMatch,
      format: 'LIMITED_OVERS',
    });
    assert.equal(limitedWithoutOvers.success, false);
  });
});

describe('Training Validation & No Silent Zero/Default Load', () => {
  it('validates activity type, duration, RPE bounds, and HR consistency', () => {
    const valid = validateTrainingInput({
      date: '2026-04-10',
      durationMinutes: 75,
      activityType: 'batting',
      intensity: 'High',
      rpe: 8,
      oversBowled: 4.2,
    });
    assert.equal(valid.success, true);

    assert.equal(
      validateTrainingInput({
        date: '2026-04-10',
        durationMinutes: 0,
        activityType: 'batting',
        rpe: 7,
      }).success,
      false
    );

    assert.equal(
      validateTrainingInput({
        date: '2026-04-10',
        durationMinutes: 60,
        activityType: 'invalid_sport',
        rpe: 7,
      }).success,
      false
    );

    assert.equal(
      validateTrainingInput({
        date: '2026-04-10',
        durationMinutes: 60,
        activityType: 'gym',
        rpe: 11,
      }).success,
      false
    );

    assert.equal(
      validateTrainingInput({
        date: '2026-04-10',
        durationMinutes: 60,
        activityType: 'conditioning',
        rpe: 7,
        avgHeartRateBpm: 165,
        maxHeartRateBpm: 150,
      }).success,
      false
    );
  });

  it('does not substitute default RPE=5 when calculating training load for unrated sessions', () => {
    const refDate = '2026-04-10';
    const baseSession = {
      athleteId: 'a1',
      dataClass: 'REAL' as const,
      source: 'manual' as const,
      recordStatus: 'active' as const,
      recordedAt: '2026-04-10T10:00:00Z',
      createdAt: '2026-04-10T10:00:00Z',
      updatedAt: '2026-04-10T10:00:00Z',
      measurementUnits: '{}',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      date: refDate,
      startTime: '08:00',
      intensity: 'Moderate',
      notes: null,
      trainingDomain: 'CRICKET_SKILL' as const,
    };

    const sessions: ActivitySession[] = [
      { ...baseSession, id: 's1', activityType: 'batting', durationMinutes: 60, rpe: 8 }, // load = 480
      { ...baseSession, id: 's2', activityType: 'conditioning', durationMinutes: 60, rpe: null }, // unrated -> must NOT add 300!
    ];

    const load = calculateTrainingLoad(sessions, refDate);
    assert.equal(load.load7d, 480);
    assert.equal(load.dailyLoad, 480);
    assert.equal(load.totalSessions7d, 2);
    assert.equal(load.ratedSessions7d, 1);
    assert.equal(load.unratedSessions7d, 1);
    assert.equal(load.avgRPE7d, 8);
  });
});

describe('Sleep, Recovery, Nutrition, Profile, Goals & Units Validation', () => {
  it('validates sleep duration bounds and stage consistency', () => {
    assert.equal(validateSleepInput({ date: '2026-04-10', durationHours: 7.5, quality: 4 }).success, true);
    assert.equal(validateSleepInput({ date: '2026-04-10', durationHours: 0.1 }).success, false);
    assert.equal(validateSleepInput({ date: '2026-04-10', durationHours: 25 }).success, false);
    assert.equal(validateSleepInput({ date: '2026-04-10', durationHours: 8, quality: 6 }).success, false);
    assert.equal(
      validateSleepInput({
        date: '2026-04-10',
        durationHours: 6,
        deepSleepMinutes: 200,
        remSleepMinutes: 120,
        lightSleepMinutes: 120, // 440 min > 360 + 15
      }).success,
      false
    );
  });

  it('validates recovery rating ranges (1-10 integers)', () => {
    assert.equal(validateRecoveryInput({ date: '2026-04-10', energy: 8, fatigue: 3, soreness: 2, stress: 2 }).success, true);
    assert.equal(validateRecoveryInput({ date: '2026-04-10', energy: 0, fatigue: 3, soreness: 2, stress: 2 }).success, false);
    assert.equal(validateRecoveryInput({ date: '2026-04-10', energy: 7.5, fatigue: 3, soreness: 2, stress: 2 }).success, false);
    assert.equal(validateRecoveryInput({ date: '2026-04-10', energy: 8, fatigue: 12, soreness: 2, stress: 2 }).success, false);
  });

  it('validates nutrition values, macro consistency, and measurement units', () => {
    assert.equal(
      validateNutritionInput({ date: '2026-04-10', calories: 2200, proteinG: 130, measurementUnits: { calories: 'kcal', protein: 'g' } }).success,
      true
    );
    assert.equal(validateNutritionInput({ date: '2026-04-10' }).success, false);
    assert.equal(
      validateNutritionInput({ date: '2026-04-10', calories: 0, proteinG: 40, carbohydratesG: 50 }).success,
      false
    );
    assert.equal(validateNutritionInput({ date: '2026-04-10', calories: -100 }).success, false);
    assert.equal(validateMeasurementUnits({ weight: 'stone' }).valid, false);
    assert.equal(validateMeasurementUnits({ height: 'cm', weight: 'kg' }).valid, true);
  });

  it('validates profile dimensions and goals', () => {
    assert.equal(validateProfileInput({ name: 'Virat Tester', heightCm: 175, weightKg: 72 }).success, true);
    assert.equal(validateProfileInput({ name: 'Virat Tester', heightCm: 20 }).success, false);
    assert.equal(
      validateGoalInput({ date: '2026-04-10', title: 'Boost Powerplay SR', domain: 'batting', targetOvers: 6 }).success,
      true
    );
    assert.equal(
      validateGoalInput({ date: '2026-04-10', title: '', domain: 'batting' }).success,
      false
    );
  });
});

describe('Missing Information Integrity (No Zero Replacement, Not Treated as Poor Performance)', () => {
  it('keeps missing evidence factor fields null instead of replacing them with zero', () => {
    const factor = createFactor('sleep_duration', 'Sleep Duration', null, {
      metric: 'sleep_duration',
      window: '28d',
      mean: 7.4,
      median: 7.5,
      stdDev: 0.6,
      p25: 7.0,
      p75: 8.0,
      ewma: 7.4,
      sampleCount: 10,
    });

    assert.equal(factor.dataAvailable, false);
    assert.equal(factor.current, null);
    assert.equal(factor.deviationPercent, null);
    assert.equal(factor.deviationClass, 'unknown');

    const sim = findSimilarSessions([factor], []);
    assert.equal(sim.total, 0);
    assert.equal(sim.avgPerformance, null);
  });

  it('treats missing context data in confidence evaluation as uncertainty rather than negative performance', () => {
    const missingSleep = createFactor('sleep_duration', 'Sleep Duration', null, null);
    const missingRecovery = createFactor('recovery_score', 'Recovery Score', undefined, null);

    const evidence = assembleEvidence({
      type: 'performance_analysis',
      metric: 'batting_strike_rate',
      currentValue: 145,
      baseline: {
        metric: 'batting_strike_rate',
        window: '28d',
        mean: 120,
        median: 118,
        stdDev: 15,
        p25: 110,
        p75: 132,
        ewma: 121,
        sampleCount: 12,
      },
      deviation: {
        current: 145,
        baselineMean: 120,
        absoluteDeviation: 25,
        percentDeviation: 20.8,
        zScore: 1.67,
        classification: 'above',
      },
      factors: [missingSleep, missingRecovery],
      comparableSessions: {
        total: 10,
        belowBaseline: 1,
        atBaseline: 1,
        aboveBaseline: 8,
        avgPerformance: 18,
      },
    });

    const conf = computeConfidence(evidence);
    assert.equal(conf.level, 'moderate'); // Capped at moderate due to 2 missing context domains, not marked low/poor
    assert.ok(
      conf.reasons.some(r => r.includes('not evidence of poor performance')),
      'Confidence explanation should clarify missing data is not evidence of poor performance'
    );
  });
});
