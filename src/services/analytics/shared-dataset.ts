import { and, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { schema } from '@/lib/db';
import { logger, redactSensitiveText, startDurationTimer } from '@/lib/errors/logger';
import { classifySqliteError } from '@/lib/errors/normalize';
import type {
  ActivitySession,
  AthleteGoal,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  FieldingPerformance,
  Insight,
  Match,
  NutritionRecord,
  PhysicalTraining,
  Recommendation,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import type { DataClass } from '@/types';
import type { AnalyticsDb } from './utils';

/**
 * Per-invocation in-memory table memoizer scoped strictly to `(athleteId, dataClass, recordStatus='active')`.
 * Prevents redundant SQLite reads when multiple analytics engines or goal evaluators inspect overlapping
 * domain tables within a single HTTP request or AI evidence bundle turn, while never caching across requests.
 */
export interface GoalSupplementProgressRow {
  id: string;
  goalId: string;
  recordedDate: string;
  entryType: string;
  value: number | null;
  unit: string | null;
  progressPercent: number | null;
  dataSourceLabel: string | null;
  note: string | null;
  createdAt: string | null;
}

export interface GoalSupplementsByGoal {
  progressEntries: GoalSupplementProgressRow[];
  sessionIds: Set<string>;
  matchIds: Set<string>;
}

export interface ScopedDatasetCache {
  matches(): Match[];
  battingPerformances(): BattingPerformance[];
  bowlingPerformances(): BowlingPerformance[];
  fieldingPerformances(): FieldingPerformance[];
  cricketSkillTraining(): CricketSkillTraining[];
  physicalTraining(): PhysicalTraining[];
  activitySessions(): ActivitySession[];
  sleepRecords(): SleepRecord[];
  recoveryRecords(): RecoveryRecord[];
  nutritionRecords(): NutritionRecord[];
  insights(): Insight[];
  recommendations(): Recommendation[];
  goals(): AthleteGoal[];
  goalSupplements(goalId: string): GoalSupplementsByGoal;
}

export function createScopedDatasetCache(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: DataClass
): ScopedDatasetCache {
  let _matches: Match[] | null = null;
  let _batting: BattingPerformance[] | null = null;
  let _bowling: BowlingPerformance[] | null = null;
  let _fielding: FieldingPerformance[] | null = null;
  let _skill: CricketSkillTraining[] | null = null;
  let _physical: PhysicalTraining[] | null = null;
  let _sessions: ActivitySession[] | null = null;
  let _sleep: SleepRecord[] | null = null;
  let _recovery: RecoveryRecord[] | null = null;
  let _nutrition: NutritionRecord[] | null = null;
  let _insights: Insight[] | null = null;
  let _recommendations: Recommendation[] | null = null;
  let _goals: AthleteGoal[] | null = null;
  let _goalSupplements: Map<string, GoalSupplementsByGoal> | null = null;

  function loadActiveTable<T>(tableName: string, queryFn: () => T[]): T[] {
    const timer = startDurationTimer();
    try {
      const rows = queryFn();
      logger.perf('db.query', timer(), { table: tableName, rowCount: rows.length });
      return rows;
    } catch (err) {
      const mapped = classifySqliteError(err);
      logger.error(
        'db.query.failed',
        err instanceof Error ? redactSensitiveText(err.message) : `SQLite query failed on ${tableName}`,
        {
          category: mapped?.category ?? 'DATABASE_ERROR',
          durationMs: timer(),
          error: err,
          context: { table: tableName, code: mapped?.code },
        }
      );
      throw err;
    }
  }

  return {
    matches() {
      if (_matches === null) {
        _matches = loadActiveTable('matches', () =>
          db
            .select()
            .from(schema.matches)
            .where(
              and(
                eq(schema.matches.athleteId, athleteId),
                eq(schema.matches.dataClass, dataClass),
                eq(schema.matches.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _matches;
    },
    battingPerformances() {
      if (_batting === null) {
        _batting = loadActiveTable('batting_performances', () =>
          db
            .select()
            .from(schema.battingPerformances)
            .where(
              and(
                eq(schema.battingPerformances.athleteId, athleteId),
                eq(schema.battingPerformances.dataClass, dataClass),
                eq(schema.battingPerformances.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _batting;
    },
    bowlingPerformances() {
      if (_bowling === null) {
        _bowling = loadActiveTable('bowling_performances', () =>
          db
            .select()
            .from(schema.bowlingPerformances)
            .where(
              and(
                eq(schema.bowlingPerformances.athleteId, athleteId),
                eq(schema.bowlingPerformances.dataClass, dataClass),
                eq(schema.bowlingPerformances.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _bowling;
    },
    fieldingPerformances() {
      if (_fielding === null) {
        _fielding = loadActiveTable('fielding_performances', () =>
          db
            .select()
            .from(schema.fieldingPerformances)
            .where(
              and(
                eq(schema.fieldingPerformances.athleteId, athleteId),
                eq(schema.fieldingPerformances.dataClass, dataClass),
                eq(schema.fieldingPerformances.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _fielding;
    },
    cricketSkillTraining() {
      if (_skill === null) {
        _skill = loadActiveTable('cricket_skill_training', () =>
          db
            .select()
            .from(schema.cricketSkillTraining)
            .where(
              and(
                eq(schema.cricketSkillTraining.athleteId, athleteId),
                eq(schema.cricketSkillTraining.dataClass, dataClass),
                eq(schema.cricketSkillTraining.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _skill;
    },
    physicalTraining() {
      if (_physical === null) {
        _physical = loadActiveTable('physical_training', () =>
          db
            .select()
            .from(schema.physicalTraining)
            .where(
              and(
                eq(schema.physicalTraining.athleteId, athleteId),
                eq(schema.physicalTraining.dataClass, dataClass),
                eq(schema.physicalTraining.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _physical;
    },
    activitySessions() {
      if (_sessions === null) {
        _sessions = loadActiveTable('activity_sessions', () =>
          db
            .select()
            .from(schema.activitySessions)
            .where(
              and(
                eq(schema.activitySessions.athleteId, athleteId),
                eq(schema.activitySessions.dataClass, dataClass),
                eq(schema.activitySessions.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _sessions;
    },
    sleepRecords() {
      if (_sleep === null) {
        _sleep = loadActiveTable('sleep_records', () =>
          db
            .select()
            .from(schema.sleepRecords)
            .where(
              and(
                eq(schema.sleepRecords.athleteId, athleteId),
                eq(schema.sleepRecords.dataClass, dataClass),
                eq(schema.sleepRecords.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _sleep;
    },
    recoveryRecords() {
      if (_recovery === null) {
        _recovery = loadActiveTable('recovery_records', () =>
          db
            .select()
            .from(schema.recoveryRecords)
            .where(
              and(
                eq(schema.recoveryRecords.athleteId, athleteId),
                eq(schema.recoveryRecords.dataClass, dataClass),
                eq(schema.recoveryRecords.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _recovery;
    },
    nutritionRecords() {
      if (_nutrition === null) {
        _nutrition = loadActiveTable('nutrition_records', () =>
          db
            .select()
            .from(schema.nutritionRecords)
            .where(
              and(
                eq(schema.nutritionRecords.athleteId, athleteId),
                eq(schema.nutritionRecords.dataClass, dataClass),
                eq(schema.nutritionRecords.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _nutrition;
    },
    insights() {
      if (_insights === null) {
        _insights = loadActiveTable('insights', () =>
          db
            .select()
            .from(schema.insights)
            .where(
              and(
                eq(schema.insights.athleteId, athleteId),
                eq(schema.insights.dataClass, dataClass),
                eq(schema.insights.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _insights;
    },
    recommendations() {
      if (_recommendations === null) {
        _recommendations = loadActiveTable('recommendations', () =>
          db
            .select()
            .from(schema.recommendations)
            .where(
              and(
                eq(schema.recommendations.athleteId, athleteId),
                eq(schema.recommendations.dataClass, dataClass),
                eq(schema.recommendations.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _recommendations;
    },
    goals() {
      if (_goals === null) {
        _goals = loadActiveTable('athlete_goals', () =>
          db
            .select()
            .from(schema.athleteGoals)
            .where(
              and(
                eq(schema.athleteGoals.athleteId, athleteId),
                eq(schema.athleteGoals.dataClass, dataClass),
                eq(schema.athleteGoals.recordStatus, 'active')
              )
            )
            .all()
        );
      }
      return _goals;
    },
    goalSupplements(goalId: string) {
      if (_goalSupplements === null) {
        const byGoal = new Map<string, GoalSupplementsByGoal>();
        const ensureBucket = (id: string): GoalSupplementsByGoal => {
          let b = byGoal.get(id);
          if (!b) {
            b = { progressEntries: [], sessionIds: new Set<string>(), matchIds: new Set<string>() };
            byGoal.set(id, b);
          }
          return b;
        };

        const client = (db as { $client?: Database.Database }).$client;
        if (client) {
          const rows = loadActiveTable('goal_supplements', () => {
            try {
              return client
                .prepare(
                  `
                  SELECT 'progress' AS kind, id, goal_id AS goalId, recorded_date AS recordedDate,
                         entry_type AS entryType, value, unit, progress_percent AS progressPercent,
                         data_source_label AS dataSourceLabel, note, created_at AS createdAt, NULL AS targetId
                  FROM goal_progress_entries
                  WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'
                  UNION ALL
                  SELECT 'session_link' AS kind, id, goal_id AS goalId, NULL, NULL, NULL, NULL, NULL, NULL,
                         NULL, created_at AS createdAt, session_id AS targetId
                  FROM goal_activity_links
                  WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'
                  UNION ALL
                  SELECT 'match_link' AS kind, id, goal_id AS goalId, NULL, NULL, NULL, NULL, NULL, NULL,
                         NULL, created_at AS createdAt, match_id AS targetId
                  FROM goal_match_links
                  WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'
                  `
                )
                .all(athleteId, dataClass, athleteId, dataClass, athleteId, dataClass) as Array<{
                kind: 'progress' | 'session_link' | 'match_link';
                id: string;
                goalId: string;
                recordedDate: string | null;
                entryType: string | null;
                value: number | null;
                unit: string | null;
                progressPercent: number | null;
                dataSourceLabel: string | null;
                note: string | null;
                createdAt: string | null;
                targetId: string | null;
              }>;
            } catch {
              return [];
            }
          });

          for (const r of rows) {
            const bucket = ensureBucket(r.goalId);
            if (r.kind === 'progress' && r.recordedDate) {
              bucket.progressEntries.push({
                id: r.id,
                goalId: r.goalId,
                recordedDate: r.recordedDate,
                entryType: r.entryType || 'manual',
                value: r.value,
                unit: r.unit,
                progressPercent: r.progressPercent,
                dataSourceLabel: r.dataSourceLabel,
                note: r.note,
                createdAt: r.createdAt,
              });
            } else if (r.kind === 'session_link' && r.targetId) {
              bucket.sessionIds.add(r.targetId);
            } else if (r.kind === 'match_link' && r.targetId) {
              bucket.matchIds.add(r.targetId);
            }
          }
        }
        _goalSupplements = byGoal;
      }

      return (
        _goalSupplements.get(goalId) ?? {
          progressEntries: [],
          sessionIds: new Set<string>(),
          matchIds: new Set<string>(),
        }
      );
    },
  };
}
