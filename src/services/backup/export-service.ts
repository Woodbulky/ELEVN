import { and, eq, ne } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import type Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { getDb, getSqlite, schema } from '@/lib/db';
import { assertAnalyticsDataClass } from '@/lib/environment-constants';
import type { DataClass } from '@/types';

export interface ExportOptions {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  db?: BetterSQLite3Database<typeof schema>;
  sqlite?: Database.Database;
}

export interface AthleteExportBundle {
  exportMetadata: {
    exportedAt: string;
    schemaVersion: string;
    athleteId: string;
    dataClass: DataClass;
    dateFormat: 'YYYY-MM-DD';
    isFullDatabaseBackup: false;
    disclaimer: string;
  };
  athleteProfile: Omit<typeof schema.athletes.$inferSelect, 'userId'> | null;
  matches: Array<{
    match: typeof schema.matches.$inferSelect;
    batting: typeof schema.battingPerformances.$inferSelect[];
    bowling: typeof schema.bowlingPerformances.$inferSelect[];
    fielding: typeof schema.fieldingPerformances.$inferSelect[];
  }>;
  trainingSessions: Array<{
    session: typeof schema.activitySessions.$inferSelect;
    cricketSkillDetails: typeof schema.cricketSkillTraining.$inferSelect[];
    physicalDetails: typeof schema.physicalTraining.$inferSelect[];
  }>;
  wellness: {
    sleepRecords: typeof schema.sleepRecords.$inferSelect[];
    recoveryRecords: typeof schema.recoveryRecords.$inferSelect[];
    nutritionRecords: typeof schema.nutritionRecords.$inferSelect[];
  };
  goals: typeof schema.athleteGoals.$inferSelect[];
  intelligence: {
    recommendations: typeof schema.recommendations.$inferSelect[];
    insights: typeof schema.insights.$inferSelect[];
    baselines: typeof schema.baselines.$inferSelect[];
    conversations: Array<{
      session: typeof schema.conversationSessions.$inferSelect;
      messages: typeof schema.conversationMessages.$inferSelect[];
    }>;
  };
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Queries ONLY the specified `{ athleteId, dataClass }` scope across every domain table,
 * excluding deleted rows and excluding all authentication credentials/session secrets.
 */
export function buildAthleteExportBundle(options: ExportOptions): AthleteExportBundle {
  assertAnalyticsDataClass(options.dataClass);
  const attachedClient = (options.db as { $client?: Database.Database } | undefined)?.$client;
  const sqlite =
    options.sqlite ??
    (attachedClient && typeof attachedClient.transaction === 'function'
      ? attachedClient
      : options.db
        ? null
        : getSqlite());
  const db =
    options.db ??
    ((options.sqlite ? drizzle(options.sqlite, { schema }) : getDb()) as BetterSQLite3Database<typeof schema>);

  const collect = (): AthleteExportBundle => {
    const athleteRow = db
      .select()
      .from(schema.athletes)
      .where(
        and(
          eq(schema.athletes.id, options.athleteId),
          eq(schema.athletes.dataClass, options.dataClass),
          ne(schema.athletes.recordStatus, 'deleted'),
          ne(schema.athletes.recordStatus, 'superseded')
        )
      )
      .get();

    const athleteProfile = athleteRow
      ? (() => {
          const { userId: _omitUserId, ...safeProfile } = athleteRow;
          void _omitUserId;
          return safeProfile;
        })()
      : null;

    const scopedNotDeleted = <T extends { athleteId: AnySQLiteColumn; dataClass: AnySQLiteColumn; recordStatus: AnySQLiteColumn }>(table: T) =>
      and(
        eq(table.athleteId, options.athleteId),
        eq(table.dataClass, options.dataClass),
        ne(table.recordStatus, 'deleted'),
        ne(table.recordStatus, 'superseded')
      );

    const matches = db.select().from(schema.matches).where(scopedNotDeleted(schema.matches)).all();
    const battings = db.select().from(schema.battingPerformances).where(scopedNotDeleted(schema.battingPerformances)).all();
    const bowlings = db.select().from(schema.bowlingPerformances).where(scopedNotDeleted(schema.bowlingPerformances)).all();
    const fieldings = db.select().from(schema.fieldingPerformances).where(scopedNotDeleted(schema.fieldingPerformances)).all();

    const sessions = db.select().from(schema.activitySessions).where(scopedNotDeleted(schema.activitySessions)).all();
    const skillDetails = db.select().from(schema.cricketSkillTraining).where(scopedNotDeleted(schema.cricketSkillTraining)).all();
    const physicalDetails = db.select().from(schema.physicalTraining).where(scopedNotDeleted(schema.physicalTraining)).all();

    const sleepRecords = db.select().from(schema.sleepRecords).where(scopedNotDeleted(schema.sleepRecords)).all();
    const recoveryRecords = db.select().from(schema.recoveryRecords).where(scopedNotDeleted(schema.recoveryRecords)).all();
    const nutritionRecords = db.select().from(schema.nutritionRecords).where(scopedNotDeleted(schema.nutritionRecords)).all();

    const goals = db.select().from(schema.athleteGoals).where(scopedNotDeleted(schema.athleteGoals)).all();
    const recommendations = db.select().from(schema.recommendations).where(scopedNotDeleted(schema.recommendations)).all();
    const insights = db.select().from(schema.insights).where(scopedNotDeleted(schema.insights)).all();
    const baselines = db.select().from(schema.baselines).where(scopedNotDeleted(schema.baselines)).all();

    const convSessions = db.select().from(schema.conversationSessions).where(scopedNotDeleted(schema.conversationSessions)).all();
    const convMessages = db.select().from(schema.conversationMessages).where(scopedNotDeleted(schema.conversationMessages)).all();

    return {
      exportMetadata: {
        exportedAt: new Date().toISOString(),
        schemaVersion: '2026-12-08.priority3-auth-v1',
        athleteId: options.athleteId,
        dataClass: options.dataClass,
        dateFormat: 'YYYY-MM-DD',
        isFullDatabaseBackup: false,
        disclaimer:
          'Scoped per-athlete JSON export preserving relationships, timestamps, and units. Not a replacement for a full SQLite database backup.',
      },
      athleteProfile,
      matches: matches.map((m) => ({
        match: m,
        batting: battings.filter((b) => b.matchId === m.id),
        bowling: bowlings.filter((bw) => bw.matchId === m.id),
        fielding: fieldings.filter((f) => f.matchId === m.id),
      })),
      trainingSessions: sessions.map((s) => ({
        session: s,
        cricketSkillDetails: skillDetails.filter((c) => c.sessionId === s.id),
        physicalDetails: physicalDetails.filter((p) => p.sessionId === s.id),
      })),
      wellness: {
        sleepRecords,
        recoveryRecords,
        nutritionRecords,
      },
      goals,
      intelligence: {
        recommendations,
        insights,
        baselines,
        conversations: convSessions.map((cs) => ({
          session: cs,
          messages: convMessages
            .filter((msg) => msg.sessionId === cs.id)
            .sort((a, b) => a.sequenceNumber - b.sequenceNumber),
        })),
      },
    };
  };

  // Run export under a consistent read transaction when SQLite handle is available
  return sqlite ? sqlite.transaction(collect)() : collect();
}

/**
 * Generates an RFC-4180 compliant portable CSV archive of the athlete's records,
 * explicitly preserving units, ISO dates/timestamps, and relational foreign keys.
 * NOTE: CSV export is strictly a portable athlete extract and NOT a complete DB backup.
 */
export function buildAthleteExportCsv(options: ExportOptions): string {
  const bundle = buildAthleteExportBundle(options);
  const rows: string[][] = [
    [
      'record_type',
      'id',
      'date',
      'parent_id',
      'goal_id',
      'category_or_subtype',
      'status',
      'measurement_units',
      'recorded_at',
      'updated_at',
      'summary',
      'details_json',
    ],
  ];

  const pushRow = (
    recordType: string,
    id: string,
    date: string | null | undefined,
    parentId: string | null | undefined,
    goalId: string | null | undefined,
    subtype: string | null | undefined,
    status: string | null | undefined,
    units: string | null | undefined,
    recordedAt: string | null | undefined,
    updatedAt: string | null | undefined,
    summary: string,
    details: unknown
  ) => {
    rows.push([
      recordType,
      id,
      date ?? '',
      parentId ?? '',
      goalId ?? '',
      subtype ?? '',
      status ?? '',
      units ?? '',
      recordedAt ?? '',
      updatedAt ?? '',
      summary,
      JSON.stringify(details),
    ]);
  };

  if (bundle.athleteProfile) {
    const p = bundle.athleteProfile;
    pushRow(
      'athlete_profile',
      p.id,
      '',
      '',
      '',
      p.playingRole,
      p.recordStatus,
      p.measurementUnits,
      p.recordedAt,
      p.updatedAt,
      p.name,
      p
    );
  }

  for (const mWrap of bundle.matches) {
    const m = mWrap.match;
    pushRow(
      'match',
      m.id,
      m.date,
      '',
      '',
      `${m.format}${m.ballType ? `/${m.ballType}` : ''}`,
      m.recordStatus,
      m.measurementUnits,
      m.recordedAt,
      m.updatedAt,
      `${m.ownTeamName || 'Team'} vs ${m.opponent || 'Opponent'} (${m.result || 'N/A'})`,
      m
    );
    for (const b of mWrap.batting) {
      pushRow(
        'batting_performance',
        b.id,
        b.date,
        m.id,
        '',
        b.dismissal,
        b.recordStatus,
        b.measurementUnits,
        b.recordedAt,
        b.updatedAt,
        `${b.runs} runs (${b.balls} balls)`,
        b
      );
    }
    for (const bw of mWrap.bowling) {
      pushRow(
        'bowling_performance',
        bw.id,
        bw.date,
        m.id,
        '',
        '',
        bw.recordStatus,
        bw.measurementUnits,
        bw.recordedAt,
        bw.updatedAt,
        `${bw.overs} overs, ${bw.runsConceded} runs, ${bw.wickets} wkts`,
        bw
      );
    }
    for (const f of mWrap.fielding) {
      pushRow(
        'fielding_performance',
        f.id,
        f.date,
        m.id,
        '',
        '',
        f.recordStatus,
        f.measurementUnits,
        f.recordedAt,
        f.updatedAt,
        `${f.catches} catches, ${f.runOuts} run outs`,
        f
      );
    }
  }

  for (const sWrap of bundle.trainingSessions) {
    const s = sWrap.session;
    pushRow(
      'training_session',
      s.id,
      s.date,
      '',
      '',
      `${s.trainingDomain}:${s.activityType}`,
      s.recordStatus,
      s.measurementUnits,
      s.recordedAt,
      s.updatedAt,
      `${s.activityType} ${s.durationMinutes}min RPE=${s.rpe ?? 'unrated'}`,
      s
    );
    for (const c of sWrap.cricketSkillDetails) {
      pushRow(
        'cricket_skill_training',
        c.id,
        c.date,
        s.id,
        c.goalId,
        c.skillType,
        c.recordStatus,
        c.measurementUnits,
        c.recordedAt,
        c.updatedAt,
        `${c.skillType} ${c.durationMinutes}min`,
        c
      );
    }
    for (const p of sWrap.physicalDetails) {
      pushRow(
        'physical_training',
        p.id,
        p.date,
        s.id,
        p.goalId,
        p.modality,
        p.recordStatus,
        p.measurementUnits,
        p.recordedAt,
        p.updatedAt,
        `${p.modality} ${p.durationMinutes}min`,
        p
      );
    }
  }

  for (const sl of bundle.wellness.sleepRecords) {
    pushRow(
      'sleep_record',
      sl.id,
      sl.date,
      '',
      '',
      '',
      sl.recordStatus,
      sl.measurementUnits,
      sl.recordedAt,
      sl.updatedAt,
      `${sl.durationHours}h quality=${sl.quality ?? 'N/A'}`,
      sl
    );
  }
  for (const r of bundle.wellness.recoveryRecords) {
    pushRow(
      'recovery_record',
      r.id,
      r.date,
      '',
      '',
      '',
      r.recordStatus,
      r.measurementUnits,
      r.recordedAt,
      r.updatedAt,
      `Energy=${r.energy}/10 Fatigue=${r.fatigue}/10`,
      r
    );
  }
  for (const n of bundle.wellness.nutritionRecords) {
    pushRow(
      'nutrition_record',
      n.id,
      n.date,
      '',
      '',
      n.mealType,
      n.recordStatus,
      n.measurementUnits,
      n.recordedAt,
      n.updatedAt,
      `${n.mealType || 'meal'} ${n.calories ?? 0}kcal`,
      n
    );
  }
  for (const g of bundle.goals) {
    pushRow(
      'athlete_goal',
      g.id,
      g.startDate || g.date,
      '',
      g.id,
      g.category,
      g.goalStatus,
      g.unit || g.measurementUnits,
      g.recordedAt,
      g.updatedAt,
      g.title,
      g
    );
  }
  for (const rec of bundle.intelligence.recommendations) {
    pushRow(
      'recommendation',
      rec.id,
      rec.date,
      rec.matchId || rec.sessionId || rec.insightId,
      rec.goalId,
      rec.recommendationType,
      rec.feedbackStatus,
      rec.measurementUnits,
      rec.recordedAt,
      rec.updatedAt,
      rec.headline,
      rec
    );
  }
  for (const ins of bundle.intelligence.insights) {
    pushRow(
      'insight',
      ins.id,
      ins.date,
      ins.matchId || ins.sessionId,
      ins.goalId,
      ins.category,
      ins.status,
      ins.measurementUnits,
      ins.recordedAt,
      ins.updatedAt,
      ins.title,
      ins
    );
  }
  for (const conv of bundle.intelligence.conversations) {
    pushRow(
      'conversation_session',
      conv.session.id,
      conv.session.date,
      conv.session.matchId,
      conv.session.goalId,
      conv.session.modelUsed,
      conv.session.recordStatus,
      conv.session.measurementUnits,
      conv.session.recordedAt,
      conv.session.updatedAt,
      conv.session.title || 'Consultation',
      conv.session
    );
    for (const msg of conv.messages) {
      pushRow(
        'conversation_message',
        msg.id,
        msg.date,
        conv.session.id,
        '',
        msg.role,
        msg.recordStatus,
        msg.measurementUnits,
        msg.recordedAt,
        msg.updatedAt,
        msg.content.slice(0, 140),
        msg
      );
    }
  }

  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}
