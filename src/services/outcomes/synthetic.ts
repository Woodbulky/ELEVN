import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, eq } from 'drizzle-orm';
import { schema } from '@/lib/db';
import { initializeDatabase } from '@/lib/db/init';
import { createScopedDatasetCache, type AnalyticsDb } from '@/services/analytics';
import { sanitizeDecisionLanguage } from '@/services/decisions/registry';
import { evaluateDecisionSupportBundle } from '@/services/decisions/engine';
import { validateAndSanitizeGroqReply } from '@/services/intelligence/question-evidence';
import { evaluateRecommendationOutcome } from './engine';
import { resetAthleteLearningPreferences } from './learning';
import {
  confirmRecommendationReviewDecision,
  evaluateAndPersistOutcomeSnapshots,
  getOutcomeIntelligenceBundle,
  listHistoricalOutcomeSnapshots,
  recordActionImplementation,
  recordPerceivedUsefulnessFeedback,
} from './service';
import type { RecommendationOutcomeEvidence } from './types';

export type SyntheticOutcomeScenarioId =
  | 'A_ACCEPTED_NOT_IMPLEMENTED'
  | 'B_IMPLEMENTED_INSUFFICIENT_FOLLOWUP'
  | 'C_IMPLEMENTED_FAVOURABLE_NON_CAUSAL'
  | 'D_IMPLEMENTED_NO_CLEAR_CHANGE'
  | 'E_IMPLEMENTED_UNFAVOURABLE_CHANGE'
  | 'F_MIXED_OUTCOME'
  | 'G_INCOMPATIBLE_MATCH_CONTEXT'
  | 'H_CONCURRENT_RECOMMENDATIONS'
  | 'I_REGRESSION_TOWARD_MEAN'
  | 'J_ROLE_TRANSITION'
  | 'K_MISSING_IMPLEMENTATION_RECORDS'
  | 'L_POSITIVE_FEEDBACK_NO_CHANGE'
  | 'M_NEGATIVE_FEEDBACK_FAVOURABLE_CHANGE'
  | 'N_HISTORICAL_RECORD_CORRECTION'
  | 'O_GROQ_FAILURE'
  | 'P_CROSS_ATHLETE_ACCESS'
  | 'Q_FUTURE_DATA_LEAKAGE';

export interface SyntheticOutcomeScenarioResult {
  scenarioId: SyntheticOutcomeScenarioId;
  passed: boolean;
  summary: string;
  observedClassification: string;
  observedEligibility: string;
  details: Record<string, unknown>;
}

function createIsolatedMemoryDb(): {
  sqlite: Database.Database;
  db: AnalyticsDb;
} {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema }) as unknown as AnalyticsDb;
  return { sqlite, db };
}

function seedAthlete(
  db: AnalyticsDb,
  overrides?: Partial<typeof schema.athletes.$inferInsert> & { id?: string }
): string {
  const athleteId = overrides?.id ?? `ath_${crypto.randomUUID().slice(0, 8)}`;
  db.insert(schema.athletes)
    .values({
      id: athleteId,
      name: overrides?.name ?? 'Synthetic Test Cricketer',
      primarySport: 'Cricket',
      playingRole: overrides?.playingRole ?? 'Batter',
      battingStyle: 'Right-hand',
      bowlingStyle: overrides?.bowlingStyle ?? 'None',
      dataClass: 'REAL',
      recordStatus: 'active',
      ...overrides,
    })
    .run();
  return athleteId;
}

function seedMatchWithBatting(input: {
  db: AnalyticsDb;
  athleteId: string;
  date: string;
  runs: number;
  balls: number;
  dismissal?: string;
  format?: string;
  ballType?: string;
  matchEnvironment?: string;
}): string {
  const matchId = `m_${crypto.randomUUID().slice(0, 8)}`;
  input.db
    .insert(schema.matches)
    .values({
      id: matchId,
      athleteId: input.athleteId,
      date: input.date,
      opponent: 'Club XI',
      format: input.format ?? 'T20',
      ballType: input.ballType ?? 'LEATHER',
      pitchType: 'TURF',
      matchEnvironment: input.matchEnvironment ?? 'GROUND',
      dataClass: 'REAL',
      recordStatus: 'active',
    })
    .run();

  input.db
    .insert(schema.battingPerformances)
    .values({
      id: `bat_${crypto.randomUUID().slice(0, 8)}`,
      matchId,
      athleteId: input.athleteId,
      date: input.date,
      runs: input.runs,
      balls: input.balls,
      dismissal: input.dismissal ?? 'Caught',
      dataClass: 'REAL',
      recordStatus: 'active',
    })
    .run();

  return matchId;
}

function seedSession(input: {
  db: AnalyticsDb;
  athleteId: string;
  date: string;
  durationMinutes: number;
  rpe?: number | null;
  domain?: 'CRICKET_SKILL' | 'PHYSICAL';
  skillType?: string;
}): string {
  const sessionId = `sess_${crypto.randomUUID().slice(0, 8)}`;
  input.db
    .insert(schema.activitySessions)
    .values({
      id: sessionId,
      athleteId: input.athleteId,
      date: input.date,
      durationMinutes: input.durationMinutes,
      activityType: input.skillType === 'batting' ? 'Batting Net' : 'Conditioning',
      trainingDomain: input.domain ?? 'CRICKET_SKILL',
      rpe: input.rpe ?? 6,
      dataClass: 'REAL',
      recordStatus: 'active',
    })
    .run();
  return sessionId;
}

function seedRecommendation(input: {
  db: AnalyticsDb;
  athleteId: string;
  date: string;
  headline?: string;
  category?: string;
  topicKey?: string;
  feedbackStatus?: 'new' | 'accepted' | 'dismissed' | 'in_progress' | 'completed';
  feedbackUpdatedAt?: string | null;
  goalId?: string | null;
  matchId?: string | null;
  sessionId?: string | null;
}): string {
  const recId = `rec_${crypto.randomUUID().slice(0, 8)}`;
  input.db
    .insert(schema.recommendations)
    .values({
      id: recId,
      athleteId: input.athleteId,
      date: input.date,
      recommendationType: 'weekly',
      category: input.category ?? 'performance',
      topicKey: input.topicKey ?? 'batting_strike_rate_review',
      headline: input.headline ?? 'Review middle-over batting tempo in T20 matches',
      observation: 'Baseline T20 leather strike rate was lower than recent practice target.',
      summary: 'Reviewing batting training frequency alongside match strike rate.',
      evidencePoints: JSON.stringify(['3 baseline T20 leather innings analyzed.']),
      actionText: 'Add focused middle-over rotation net sessions for 2 weeks.',
      monitorMetric: 'batting_strike_rate',
      confidence: 'moderate',
      confidenceScore: 72,
      feedbackStatus: input.feedbackStatus ?? 'accepted',
      feedbackUpdatedAt: input.feedbackUpdatedAt ?? `${input.date}T10:00:00Z`,
      goalId: input.goalId ?? null,
      matchId: input.matchId ?? null,
      sessionId: input.sessionId ?? null,
      sourceMetadata: JSON.stringify({
        categoryCode: input.category === 'recovery' ? 'E' : input.category === 'workload' ? 'D' : 'A',
        topicKey: input.topicKey ?? 'batting_strike_rate_review',
        effectiveStatus: input.feedbackStatus ?? 'accepted',
      }),
      dataClass: 'REAL',
      recordStatus: 'active',
    })
    .run();
  return recId;
}

function seedStandardBaseline(db: AnalyticsDb, athleteId: string, anchorDate = '2026-08-01'): void {
  const baselineMatches = [
    { d: '2026-07-05', runs: 22, balls: 24 },
    { d: '2026-07-12', runs: 25, balls: 26 },
    { d: '2026-07-19', runs: 24, balls: 25 },
    { d: '2026-07-26', runs: 23, balls: 25 },
  ];
  for (const m of baselineMatches) {
    seedMatchWithBatting({ db, athleteId, date: m.d, runs: m.runs, balls: m.balls });
  }
  seedSession({ db, athleteId, date: '2026-07-08', durationMinutes: 60 });
  seedSession({ db, athleteId, date: '2026-07-20', durationMinutes: 60 });
  void anchorDate;
}

function evalRec(db: AnalyticsDb, athleteId: string, recId: string, effectiveAt: string): RecommendationOutcomeEvidence {
  const ds = createScopedDatasetCache(db, athleteId, 'REAL');
  const rec = ds.recommendations().find(r => r.id === recId)!;
  const athlete = db.select().from(schema.athletes).where(eq(schema.athletes.id, athleteId)).get() ?? null;
  return evaluateRecommendationOutcome({
    recommendation: rec,
    athlete,
    ds,
    allRecommendations: ds.recommendations(),
    effectiveAt,
  });
}

export function runAllSyntheticOutcomeScenarios(): SyntheticOutcomeScenarioResult[] {
  const results: SyntheticOutcomeScenarioResult[] = [];

  // A: Accepted but NOT implemented
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      // Future match happened, but athlete NEVER started implementation
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 50, balls: 30 });
      const ev = evalRec(db, ath, recId, '2026-08-25');
      results.push({
        scenarioId: 'A_ACCEPTED_NOT_IMPLEMENTED',
        passed:
          ev.recommendationStatus === 'accepted' &&
          ev.implementation.status === 'not_started' &&
          ev.outcomeClassification === 'NOT_IMPLEMENTED',
        summary: 'Acceptance never implies implementation; unimplemented follow-up avoids favourable attribution.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { implStatus: ev.implementation.status },
      });
    } finally {
      sqlite.close();
    }
  }

  // B: Implemented but insufficient follow-up observations
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        status: 'implemented',
        actionStartDate: '2026-08-02',
        effectiveAt: '2026-08-03',
        db,
        sqlite,
      });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-08', runs: 48, balls: 30 });
      const ev = evalRec(db, ath, recId, '2026-08-10');
      results.push({
        scenarioId: 'B_IMPLEMENTED_INSUFFICIENT_FOLLOWUP',
        passed:
          ev.outcomeClassification === 'INSUFFICIENT_EVIDENCE' &&
          ev.suggestedReviewDecision === 'continue_monitoring',
        summary: 'Implemented with only 1/3 matches remains INSUFFICIENT_EVIDENCE and suggests continuing monitoring.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { followUpSampleSize: ev.followUpSampleSize, suggestedDecision: ev.suggestedReviewDecision },
      });
    } finally {
      sqlite.close();
    }
  }

  // C: Implemented + favourable outcome + strictly non-causal
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        status: 'implemented',
        actionStartDate: '2026-08-02',
        effectiveAt: '2026-08-03',
        db,
        sqlite,
      });
      seedSession({ db, athleteId: ath, date: '2026-08-04', durationMinutes: 75 });
      seedSession({ db, athleteId: ath, date: '2026-08-07', durationMinutes: 75 });
      seedSession({ db, athleteId: ath, date: '2026-08-11', durationMinutes: 75 });
      seedSession({ db, athleteId: ath, date: '2026-08-15', durationMinutes: 75 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 42, balls: 30 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 54, balls: 36 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 48, balls: 32 });
      const ev = evalRec(db, ath, recId, '2026-08-22');
      results.push({
        scenarioId: 'C_IMPLEMENTED_FAVOURABLE_NON_CAUSAL',
        passed:
          ev.outcomeClassification === 'OBSERVED_FAVOURABLE_CHANGE' &&
          ev.independentDimensions.dimensionH_causalAttribution === 'unestablished_observational' &&
          /observational|do not prove/i.test(ev.confounders.attributionCaveat),
        summary: 'Meaningful comparable improvement classified OBSERVED_FAVOURABLE_CHANGE with non-causal attribution caveat.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { primaryOutcome: ev.outcomeMetricResults[0] },
      });
    } finally {
      sqlite.close();
    }
  }

  // D: Implemented + noise below threshold -> NO_CLEAR_CHANGE
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath); // ~94 SR
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        status: 'implemented',
        actionStartDate: '2026-08-02',
        effectiveAt: '2026-08-02',
        db,
        sqlite,
      });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 24, balls: 25 }); // 96 SR
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 23, balls: 24 }); // 95.8 SR
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 25, balls: 26 }); // 96.1 SR
      const ev = evalRec(db, ath, recId, '2026-08-22');
      results.push({
        scenarioId: 'D_IMPLEMENTED_NO_CLEAR_CHANGE',
        passed: ev.outcomeClassification === 'NO_CLEAR_CHANGE',
        summary: 'Sub-threshold noise (+1.5 SR) stays NO_CLEAR_CHANGE rather than false positive.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { primaryOutcome: ev.outcomeMetricResults[0] },
      });
    } finally {
      sqlite.close();
    }
  }

  // E: Implemented + unfavourable change
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath); // ~94 SR
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        status: 'implemented',
        actionStartDate: '2026-08-02',
        effectiveAt: '2026-08-02',
        db,
        sqlite,
      });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 14, balls: 25 }); // 56 SR
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 16, balls: 26 }); // 61.5 SR
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 15, balls: 25 }); // 60 SR
      const ev = evalRec(db, ath, recId, '2026-08-22');
      results.push({
        scenarioId: 'E_IMPLEMENTED_UNFAVOURABLE_CHANGE',
        passed:
          ev.outcomeClassification === 'OBSERVED_UNFAVOURABLE_CHANGE' &&
          ev.suggestedReviewDecision === 'review_action',
        summary: 'Unfavourable drop triggers OBSERVED_UNFAVOURABLE_CHANGE and review_action suggestion.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { primaryOutcome: ev.outcomeMetricResults[0] },
      });
    } finally {
      sqlite.close();
    }
  }

  // F: Mixed Outcome (SR increased favourably while Average dropped unfavourably, or process improved while SR fell)
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      // Baseline: high average (out only once: avg = 100), slow SR (75)
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-05', runs: 30, balls: 40, dismissal: 'Not Out' });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-12', runs: 35, balls: 45, dismissal: 'Not Out' });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-19', runs: 35, balls: 48, dismissal: 'Caught' });
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        status: 'implemented',
        actionStartDate: '2026-08-02',
        effectiveAt: '2026-08-02',
        db,
        sqlite,
      });
      // Follow-up: much faster SR (~140) but got dismissed every time for low scores (avg = 14)
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 14, balls: 10, dismissal: 'Bowled' });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 14, balls: 10, dismissal: 'Caught' });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 14, balls: 10, dismissal: 'LBW' });
      const ev = evalRec(db, ath, recId, '2026-08-22');
      results.push({
        scenarioId: 'F_MIXED_OUTCOME',
        passed: ev.outcomeClassification === 'MIXED_OUTCOME',
        summary: 'Trade-off between strike rate gain and batting average drop classifies as MIXED_OUTCOME.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { outcomeMetrics: ev.outcomeMetricResults },
      });
    } finally {
      sqlite.close();
    }
  }

  // G: Incompatible match context (Leather Ground -> Tennis Box)
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath); // T20 | LEATHER | GROUND
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        status: 'implemented',
        actionStartDate: '2026-08-02',
        effectiveAt: '2026-08-02',
        db,
        sqlite,
      });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 45, balls: 20, ballType: 'TENNIS', matchEnvironment: 'BOX_TURF' });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 50, balls: 22, ballType: 'TENNIS', matchEnvironment: 'BOX_TURF' });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 40, balls: 18, ballType: 'TENNIS', matchEnvironment: 'BOX_TURF' });
      const ev = evalRec(db, ath, recId, '2026-08-22');
      results.push({
        scenarioId: 'G_INCOMPATIBLE_MATCH_CONTEXT',
        passed:
          ev.outcomeClassification === 'NOT_COMPARABLE' &&
          ev.eligibilityStatus === 'NOT_COMPARABLE',
        summary: 'Leather/Ground vs Tennis/Box Turf follow-up is blocked cleanly as NOT_COMPARABLE.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { contextSummary: ev.contextMetricsSummary },
      });
    } finally {
      sqlite.close();
    }
  }

  // H: Concurrent recommendations overlapping in same window
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const r1 = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', topicKey: 'batting_strike_rate_review' });
      const r2 = seedRecommendation({ db, athleteId: ath, date: '2026-08-05', topicKey: 'sleep_consistency_review', category: 'recovery', headline: 'Stabilize bedtime consistency' });
      void r2;
      recordActionImplementation({ recommendationId: r1, athleteId: ath, dataClass: 'REAL', status: 'implemented', actionStartDate: '2026-08-02', effectiveAt: '2026-08-02', db, sqlite });
      const ev = evalRec(db, ath, r1, '2026-08-15');
      results.push({
        scenarioId: 'H_CONCURRENT_RECOMMENDATIONS',
        passed: ev.confounders.overlappingRecommendations.length === 1,
        summary: 'Detects concurrent overlapping recommendations and prevents isolated causal attribution.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { overlaps: ev.confounders.overlappingRecommendations },
      });
    } finally {
      sqlite.close();
    }
  }

  // I: Regression toward the mean after low 120d slump vs strong long-run >120d baseline
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      // Historical >120d high-SR baseline
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-01-10', runs: 60, balls: 40 }); // 150
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-01-20', runs: 58, balls: 38 }); // 152.6
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-02-10', runs: 62, balls: 40 }); // 155
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-02-25', runs: 55, balls: 36 }); // 152.7
      // Short slump inside 120d window with wide spread
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-05', runs: 10, balls: 20 }); // 50 SR
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-12', runs: 32, balls: 25 }); // 128 SR
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-19', runs: 8, balls: 22 });  // 36 SR
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({ recommendationId: recId, athleteId: ath, dataClass: 'REAL', status: 'implemented', actionStartDate: '2026-08-02', effectiveAt: '2026-08-02', db, sqlite });
      const ev = evalRec(db, ath, recId, '2026-08-20');
      results.push({
        scenarioId: 'I_REGRESSION_TOWARD_MEAN',
        passed: ev.confounders.regressionToMeanRisk === true && Boolean(ev.confounders.regressionToMeanNote),
        summary: 'Flags regression-toward-the-mean risk when pre-plan baseline dipped below broader historical performance.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { regressionNote: ev.confounders.regressionToMeanNote },
      });
    } finally {
      sqlite.close();
    }
  }

  // J: Athlete role transition
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db, { playingRole: 'Pace Bowler', bowlingStyle: 'Right-arm fast' });
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', topicKey: 'bowling_economy_review', feedbackStatus: 'accepted' });
      recordActionImplementation({ recommendationId: recId, athleteId: ath, dataClass: 'REAL', status: 'implemented', actionStartDate: '2026-08-02', effectiveAt: '2026-08-02', db, sqlite });
      // Transition athlete role after evaluation plan was created
      db.update(schema.athletes).set({ playingRole: 'Spin Bowler' }).where(eq(schema.athletes.id, ath)).run();
      const ev = evalRec(db, ath, recId, '2026-08-20');
      results.push({
        scenarioId: 'J_ROLE_TRANSITION',
        passed:
          ev.confounders.roleTransitionDetected === true &&
          (ev.outcomeClassification === 'INVALIDATED' || ev.outcomeClassification === 'NOT_COMPARABLE'),
        summary: 'Role transition between baseline and follow-up flags confounder and blocks invalid comparisons.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { roleTransitionDetected: ev.confounders.roleTransitionDetected },
      });
    } finally {
      sqlite.close();
    }
  }

  // K: Missing explicit implementation records even if legacy feedbackStatus='completed'
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'completed' });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 50, balls: 25 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 48, balls: 24 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 52, balls: 26 });
      const ev = evalRec(db, ath, recId, '2026-08-22');
      results.push({
        scenarioId: 'K_MISSING_IMPLEMENTATION_RECORDS',
        passed:
          ev.implementation.status === 'unknown' &&
          ev.outcomeClassification === 'INSUFFICIENT_EVIDENCE',
        summary: 'Legacy completed flag without explicit implementation tracking resolves to unknown / INSUFFICIENT_EVIDENCE.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { implStatus: ev.implementation.status },
      });
    } finally {
      sqlite.close();
    }
  }

  // L: Positive perceived usefulness despite NO_CLEAR_CHANGE
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({ recommendationId: recId, athleteId: ath, dataClass: 'REAL', status: 'implemented', actionStartDate: '2026-08-02', effectiveAt: '2026-08-02', db, sqlite });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 24, balls: 25 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 24, balls: 25 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 24, balls: 25 });
      const ev = recordPerceivedUsefulnessFeedback({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        usefulness: 'useful',
        wasRelevant: true,
        effectiveAt: '2026-08-22',
        db,
        sqlite,
      });
      results.push({
        scenarioId: 'L_POSITIVE_FEEDBACK_NO_CHANGE',
        passed:
          ev.independentDimensions.dimensionF_perceivedUsefulness === 'useful' &&
          ev.outcomeClassification === 'NO_CLEAR_CHANGE',
        summary: 'Athlete usefulness feedback remains independent from NO_CLEAR_CHANGE metric outcome.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { dimensions: ev.independentDimensions },
      });
    } finally {
      sqlite.close();
    }
  }

  // M: Negative/impractical feedback despite OBSERVED_FAVOURABLE_CHANGE
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({ recommendationId: recId, athleteId: ath, dataClass: 'REAL', status: 'modified', actionStartDate: '2026-08-02', modifications: 'Shortened drill duration', effectiveAt: '2026-08-02', db, sqlite });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 50, balls: 30 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 52, balls: 30 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 48, balls: 30 });
      const ev = recordPerceivedUsefulnessFeedback({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        usefulness: 'not_practical',
        wasPractical: false,
        note: 'Hard to fit full schedule on match weeks',
        effectiveAt: '2026-08-22',
        db,
        sqlite,
      });
      results.push({
        scenarioId: 'M_NEGATIVE_FEEDBACK_FAVOURABLE_CHANGE',
        passed:
          ev.independentDimensions.dimensionF_perceivedUsefulness === 'not_practical' &&
          ev.outcomeClassification === 'OBSERVED_FAVOURABLE_CHANGE',
        summary: 'Preserves practical difficulty feedback cleanly even alongside OBSERVED_FAVOURABLE_CHANGE.',
        observedClassification: ev.outcomeClassification,
        observedEligibility: ev.eligibilityStatus,
        details: { dimensions: ev.independentDimensions },
      });
    } finally {
      sqlite.close();
    }
  }

  // N: Historical baseline record edited later -> preserves original frozen baseline alongside retrospective correction
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      const mId = seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-05', runs: 22, balls: 25 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-12', runs: 24, balls: 25 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-07-19', runs: 23, balls: 25 });
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      const beforeEdit = recordActionImplementation({
        recommendationId: recId,
        athleteId: ath,
        dataClass: 'REAL',
        status: 'implemented',
        actionStartDate: '2026-08-02',
        effectiveAt: '2026-08-02',
        db,
        sqlite,
      });
      const frozenSr = beforeEdit.evaluationPlan.baselineValues.find(v => v.metricId === 'batting_strike_rate')?.value;
      // Athlete later corrects historical match runs upward dramatically (22 -> 55 runs)
      db.update(schema.battingPerformances).set({ runs: 55 }).where(eq(schema.battingPerformances.matchId, mId)).run();
      const afterEdit = evalRec(db, ath, recId, '2026-08-18');
      const stillFrozenSr = afterEdit.evaluationPlan.baselineValues.find(v => v.metricId === 'batting_strike_rate')?.value;
      const retroSr = afterEdit.evaluationPlan.retrospectivelyCorrectedBaseline?.find(v => v.metricId === 'batting_strike_rate')?.value;
      results.push({
        scenarioId: 'N_HISTORICAL_RECORD_CORRECTION',
        passed:
          frozenSr === stillFrozenSr &&
          retroSr !== null &&
          retroSr !== stillFrozenSr,
        summary: 'Preserves original frozen baseline untouched while transparently auditing retrospective correction.',
        observedClassification: afterEdit.outcomeClassification,
        observedEligibility: afterEdit.eligibilityStatus,
        details: { frozenSr, stillFrozenSr, retroSr },
      });
    } finally {
      sqlite.close();
    }
  }

  // O: Groq narrative failure / hallucinated causal effectiveness sanitization
  {
    const rawHallucinated =
      'This recommendation achieved 92% recommendation effectiveness and directly caused your strike rate improvement.';
    const dummyBundle = {
      retrievedAt: new Date().toISOString(),
      question: 'Did that recommendation work?',
      detectedIntents: ['outcome_review'],
      referenceDate: '2026-08-22',
      focusedItem: null,
      headline: 'Outcome intelligence check',
      keyMetrics: [],
      comparisons: [],
      relationships: [],
      activeRecommendationsSummary: [],
      activeGoals: [],
      goalEvaluations: [],
      contextualRelationshipsSummary: {
        calculationVersion: 'rel-v1',
        datasetWatermark: 'wm',
        epistemicGuardrail: 'observational_only',
        robustCount: 0,
        supportedCount: 0,
        exploratoryCount: 0,
        insufficientCount: 0,
        prioritizedEvaluations: [],
        multivariableSummaries: [],
      },
      dataQualitySummary: { overallCompletenessPct: 80, gaps: [] },
      decisionSupportSummary: {
        datasetWatermark: 'wm',
        constraintsActive: [],
        topPriorities: [],
        dataCollectionOpportunities: [],
        conflicts: [],
        freshnessAlerts: [],
        withheldExperimentalCount: 0,
      },
      outcomeIntelligenceSummary: {
        datasetWatermark: 'wm',
        totalTracked: 1,
        acceptedCount: 1,
        implementedCount: 1,
        favourableObservedCount: 1,
        evaluations: [],
        recurringBarriers: [],
        safeguards: ['Observational comparisons never establish causal proof or effectiveness percentages.'],
      },
      limitations: ['Observational comparison only.'],
      deterministicFallbackAnswer:
        'Observed strike rate changed after implementation under comparable context without causal proof.',
    } as unknown as Parameters<typeof validateAndSanitizeGroqReply>[1];
    const sanitized = validateAndSanitizeGroqReply(rawHallucinated, dummyBundle);
    const safeDecisionText = sanitizeDecisionLanguage(rawHallucinated);
    results.push({
      scenarioId: 'O_GROQ_FAILURE',
      passed:
        sanitized.hallucinationGuarded &&
        sanitized.fallbackTriggered &&
        !sanitized.reply.includes('92%') &&
        sanitized.reasons.length > 0,
      summary: 'Groq validator flags/blocks fabricated effectiveness percentages and unverified causal claims cleanly.',
      observedClassification: 'NOT_APPLICABLE',
      observedEligibility: 'ELIGIBLE_DESCRIPTIVE',
      details: { reasons: sanitized.reasons, safeDecisionText },
    });
  }

  // P: Cross-athlete outcome access forbidden
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const athA = seedAthlete(db, { name: 'Athlete A' });
      const athB = seedAthlete(db, { name: 'Athlete B' });
      seedStandardBaseline(db, athA);
      const recA = seedRecommendation({ db, athleteId: athA, date: '2026-08-01', feedbackStatus: 'accepted' });

      let blockedCrossMutation = false;
      try {
        recordActionImplementation({
          recommendationId: recA,
          athleteId: athB,
          dataClass: 'REAL',
          status: 'implemented',
          db,
          sqlite,
        });
      } catch {
        blockedCrossMutation = true;
      }
      const bundleB = getOutcomeIntelligenceBundle({
        athleteId: athB,
        dataClass: 'REAL',
        db,
        sqlite,
      });
      results.push({
        scenarioId: 'P_CROSS_ATHLETE_ACCESS',
        passed: blockedCrossMutation && bundleB.activeEvaluations.length === 0,
        summary: 'Strict ownership boundary blocks Athlete B from mutating or viewing Athlete A recommendation outcomes.',
        observedClassification: 'NOT_APPLICABLE',
        observedEligibility: 'ELIGIBLE_DESCRIPTIVE',
        details: { blockedCrossMutation, athleteBEvaluations: bundleB.activeEvaluations.length },
      });
    } finally {
      sqlite.close();
    }
  }

  // Q: Future-data leakage test
  {
    const { sqlite, db } = createIsolatedMemoryDb();
    try {
      const ath = seedAthlete(db);
      seedStandardBaseline(db, ath);
      const recId = seedRecommendation({ db, athleteId: ath, date: '2026-08-01', feedbackStatus: 'accepted' });
      recordActionImplementation({ recommendationId: recId, athleteId: ath, dataClass: 'REAL', status: 'implemented', actionStartDate: '2026-08-02', effectiveAt: '2026-08-02', db, sqlite });
      // Seed 1 follow-up match BEFORE T_eval ('2026-08-12') and 3 future matches AFTER T_eval ('2026-08-20'..)
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 25, balls: 25 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-20', runs: 70, balls: 30 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-24', runs: 75, balls: 32 });
      seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-28', runs: 80, balls: 35 });

      const evAtT = evalRec(db, ath, recId, '2026-08-12');
      const evAtLater = evalRec(db, ath, recId, '2026-08-30');
      results.push({
        scenarioId: 'Q_FUTURE_DATA_LEAKAGE',
        passed:
          evAtT.followUpSampleSize === 1 &&
          evAtT.outcomeClassification === 'INSUFFICIENT_EVIDENCE' &&
          evAtLater.followUpSampleSize === 4 &&
          evAtLater.outcomeClassification === 'OBSERVED_FAVOURABLE_CHANGE',
        summary: 'Evaluations strictly respect effectiveAt date ceiling with zero future match/session leakage.',
        observedClassification: evAtT.outcomeClassification,
        observedEligibility: evAtT.eligibilityStatus,
        details: { sampleAtT: evAtT.followUpSampleSize, sampleLater: evAtLater.followUpSampleSize },
      });
    } finally {
      sqlite.close();
    }
  }

  return results;
}

export interface ClosedLoopStepResult {
  stepNumber: number;
  title: string;
  passed: boolean;
  detail: string;
}

export function runCompleteClosedLoopWorkflowValidation(): {
  passed: boolean;
  steps: ClosedLoopStepResult[];
} {
  const { sqlite, db } = createIsolatedMemoryDb();
  const steps: ClosedLoopStepResult[] = [];

  try {
    // 1. Seed initial baseline athlete data (T20 Leather) + training sessions
    const ath = seedAthlete(db, {
      playingRole: 'Batting all-rounder',
      primaryGoalTitle: 'Raise T20 leather batting strike rate',
    });
    seedStandardBaseline(db, ath);
    steps.push({
      stepNumber: 1,
      title: 'Seed initial baseline athlete data',
      passed: createScopedDatasetCache(db, ath, 'REAL').matches().length === 4,
      detail: 'Seeded 4 baseline T20 leather matches (~94 SR) and 2 batting net sessions.',
    });

    // 2. Generate recommendation
    const recId = seedRecommendation({
      db,
      athleteId: ath,
      date: '2026-08-01',
      topicKey: 'batting_strike_rate_review',
      feedbackStatus: 'new',
      feedbackUpdatedAt: null,
    });
    const dsAfterRec = createScopedDatasetCache(db, ath, 'REAL');
    const createdRec = dsAfterRec.recommendations().find(r => r.id === recId);
    steps.push({
      stepNumber: 2,
      title: 'Generate recommendation',
      passed: Boolean(createdRec),
      detail: `Created scoped recommendation ${recId}.`,
    });

    // 3. Athlete accepts recommendation
    const nowIso = '2026-08-01T12:00:00Z';
    db.update(schema.recommendations)
      .set({
        feedbackStatus: 'accepted',
        feedbackUpdatedAt: nowIso,
        sourceMetadata: JSON.stringify({
          categoryCode: 'A',
          topicKey: 'batting_strike_rate_review',
          effectiveStatus: 'accepted',
        }),
      })
      .where(and(eq(schema.recommendations.id, recId), eq(schema.recommendations.athleteId, ath)))
      .run();
    const afterAccept = getOutcomeIntelligenceBundle({
      athleteId: ath,
      dataClass: 'REAL',
      effectiveAt: '2026-08-01',
      db,
      sqlite,
    });
    steps.push({
      stepNumber: 3,
      title: 'Athlete accepts recommendation',
      passed:
        afterAccept.activeEvaluations.length === 1 &&
        afterAccept.activeEvaluations[0].implementation.status === 'not_started',
      detail: 'Accepted recommendation appears in Outcome Intelligence with not_started implementation.',
    });

    // 4. Preserve original evidence and baseline
    const snapBeforeImpl = evaluateAndPersistOutcomeSnapshots({
      athleteId: ath,
      dataClass: 'REAL',
      effectiveAt: '2026-08-01',
      db,
      sqlite,
    });
    const frozenSr =
      snapBeforeImpl.bundle.activeEvaluations[0].evaluationPlan.baselineValues.find(
        v => v.metricId === 'batting_strike_rate'
      )?.value ?? null;
    steps.push({
      stepNumber: 4,
      title: 'Preserve original evidence and baseline',
      passed: frozenSr === 94 && snapBeforeImpl.persistedSnapshotsCount === 1,
      detail: `Frozen baseline SR preserved at ${frozenSr} in evaluation plan & versioned snapshot v1.`,
    });

    // 5. Record action implementation
    const afterImpl = recordActionImplementation({
      recommendationId: recId,
      athleteId: ath,
      dataClass: 'REAL',
      status: 'implemented',
      actionStartDate: '2026-08-02',
      athleteNotes: 'Completed 2 strike-rotation net blocks per week.',
      effectiveAt: '2026-08-02',
      db,
      sqlite,
    });
    steps.push({
      stepNumber: 5,
      title: 'Record action implementation',
      passed:
        afterImpl.implementation.status === 'implemented' &&
        afterImpl.implementation.actionStartDate === '2026-08-02',
      detail: 'Action recorded as implemented starting 2026-08-02.',
    });

    // 6. Add follow-up training records (process metrics)
    seedSession({ db, athleteId: ath, date: '2026-08-03', durationMinutes: 75 });
    seedSession({ db, athleteId: ath, date: '2026-08-07', durationMinutes: 80 });
    seedSession({ db, athleteId: ath, date: '2026-08-11', durationMinutes: 75 });
    seedSession({ db, athleteId: ath, date: '2026-08-15', durationMinutes: 80 });
    const midWindowCheck = evalRec(db, ath, recId, '2026-08-16');
    steps.push({
      stepNumber: 6,
      title: 'Add follow-up training records',
      passed: midWindowCheck.processMetricResults.some(p => (p.followUpSampleSize ?? 0) >= 4),
      detail: 'Process metrics captured 4 follow-up skill sessions separately from match outcome.',
    });

    // 7. Add follow-up matches / measurements (outcome metrics)
    seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-06', runs: 44, balls: 30 });
    seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-12', runs: 51, balls: 34 });
    seedMatchWithBatting({ db, athleteId: ath, date: '2026-08-18', runs: 49, balls: 32 });
    const afterFollowUpMatches = evalRec(db, ath, recId, '2026-08-22');
    steps.push({
      stepNumber: 7,
      title: 'Add follow-up match measurements',
      passed: afterFollowUpMatches.followUpSampleSize === 3,
      detail: 'Captured 3 comparable T20 leather follow-up innings (~150 SR vs 94 baseline).',
    });

    // 8. Re-run outcome evaluation & persist snapshot v2
    const snapV2 = evaluateAndPersistOutcomeSnapshots({
      athleteId: ath,
      dataClass: 'REAL',
      effectiveAt: '2026-08-22',
      db,
      sqlite,
    });
    const evV2 = snapV2.bundle.activeEvaluations[0];
    steps.push({
      stepNumber: 8,
      title: 'Re-run outcome evaluation',
      passed:
        evV2.outcomeClassification === 'OBSERVED_FAVOURABLE_CHANGE' &&
        evV2.independentDimensions.dimensionH_causalAttribution === 'unestablished_observational',
      detail: `Classified ${evV2.outcomeClassification} with strictly observational attribution caveat.`,
    });

    // 9. Submit athlete feedback (perceived usefulness)
    const afterFeedback = recordPerceivedUsefulnessFeedback({
      recommendationId: recId,
      athleteId: ath,
      dataClass: 'REAL',
      usefulness: 'useful',
      wasRelevant: true,
      wasPractical: true,
      didImplement: true,
      note: 'Rotation drills translated cleanly to net rhythm.',
      effectiveAt: '2026-08-23',
      db,
      sqlite,
    });
    steps.push({
      stepNumber: 9,
      title: 'Submit athlete perceived usefulness feedback',
      passed: afterFeedback.independentDimensions.dimensionF_perceivedUsefulness === 'useful',
      detail: 'Voluntary perceived usefulness saved independently of performance metrics.',
    });

    // 10. Confirm review decision
    const afterReview = confirmRecommendationReviewDecision({
      recommendationId: recId,
      athleteId: ath,
      dataClass: 'REAL',
      decision: 'complete_review',
      note: 'Happy to complete this cycle and keep strike rotation routine.',
      effectiveAt: '2026-08-24',
      db,
      sqlite,
    });
    steps.push({
      stepNumber: 10,
      title: 'Confirm review decision',
      passed: afterReview.confirmedReviewDecision?.decision === 'complete_review',
      detail: 'Athlete confirmed complete_review cleanly.',
    });

    // 11. Verify recommendation lifecycle update
    const updatedRow = db
      .select()
      .from(schema.recommendations)
      .where(eq(schema.recommendations.id, recId))
      .get();
    steps.push({
      stepNumber: 11,
      title: 'Verify recommendation lifecycle update',
      passed: updatedRow?.feedbackStatus === 'completed',
      detail: `Recommendation status transitioned to ${updatedRow?.feedbackStatus}.`,
    });

    // 12. Verify historical evaluation snapshot preservation (v1 + v2+)
    const snapV3 = evaluateAndPersistOutcomeSnapshots({
      athleteId: ath,
      dataClass: 'REAL',
      effectiveAt: '2026-08-24',
      db,
      sqlite,
    });
    void snapV3;
    const history = listHistoricalOutcomeSnapshots({
      athleteId: ath,
      dataClass: 'REAL',
      recommendationId: recId,
      db,
      sqlite,
    });
    steps.push({
      stepNumber: 12,
      title: 'Verify historical evaluation preservation',
      passed: history.length >= 2 && new Set(history.map(h => h.version)).size >= 2,
      detail: `Preserved ${history.length} immutable historical evaluation snapshots across lifecycle stages.`,
    });

    // 13. Generate new recommendation using learned preference signals (advisory [-10,+10] only)
    const bundleBeforeNewRec = getOutcomeIntelligenceBundle({
      athleteId: ath,
      dataClass: 'REAL',
      effectiveAt: '2026-08-25',
      db,
      sqlite,
    });
    const decisionBundle = evaluateDecisionSupportBundle({
      athleteId: ath,
      dataClass: 'REAL',
      effectiveAt: '2026-08-25',
      db,
      sqlite,
    });
    const catASignal = bundleBeforeNewRec.learningProfile.categorySignals.find(
      c => c.categoryCode === 'A'
    );
    steps.push({
      stepNumber: 13,
      title: 'Generate recommendations with learned preference profile',
      passed:
        Boolean(catASignal) &&
        Math.abs(catASignal?.relevanceAdjustment ?? 0) <= 10 &&
        decisionBundle.athleteId === ath,
      detail: `Bounded Category A advisory weight=${catASignal?.relevanceAdjustment ?? 0} within [-10, +10] without distorting evidence confidence.`,
    });

    // 14. Reset learned preferences
    const resetResult = resetAthleteLearningPreferences({
      athleteId: ath,
      dataClass: 'REAL',
      db,
      sqlite,
    });
    const afterReset = getOutcomeIntelligenceBundle({
      athleteId: ath,
      dataClass: 'REAL',
      effectiveAt: '2026-08-26',
      db,
      sqlite,
    });
    steps.push({
      stepNumber: 14,
      title: 'Reset learned preferences',
      passed:
        Boolean(resetResult.resetAt) &&
        afterReset.learningProfile.categorySignals.length === 0,
      detail: 'Resetting cleared learned weights immediately while preserving historical snapshots.',
    });

    // 15. Verify no data corruption or leakage
    const dsFinal = createScopedDatasetCache(db, ath, 'REAL');
    const historyAfterReset = listHistoricalOutcomeSnapshots({
      athleteId: ath,
      dataClass: 'REAL',
      recommendationId: recId,
      db,
      sqlite,
    });
    steps.push({
      stepNumber: 15,
      title: 'Verify zero data corruption or leakage',
      passed:
        dsFinal.matches().length === 7 &&
        historyAfterReset.length >= 2 &&
        dsFinal.matches().every(m => m.athleteId === ath && m.dataClass === 'REAL'),
      detail: 'All match records, frozen baselines, and historical snapshots remain intact and strictly scoped.',
    });

    // 16. Verify isolated UI/report compatibility checks cleanly via bundle structure
    steps.push({
      stepNumber: 16,
      title: 'Verify bundle integrity across UI & reporting layers',
      passed:
        afterReset.summaryCounts.totalTracked === 1 &&
        afterReset.summaryCounts.favourableObservedCount === 1 &&
        afterReset.limitations.length >= 2,
      detail: 'Summary counts and non-causal limitation disclosures ready for /insights UI and Performance Reports.',
    });
  } finally {
    sqlite.close();
  }

  return {
    passed: steps.length === 16 && steps.every(s => s.passed),
    steps,
  };
}
