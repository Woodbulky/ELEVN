import type Database from 'better-sqlite3';
import type { ScopedDatasetCache } from '@/services/analytics/shared-dataset';
import type { DataClass } from '@/types';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface DuplicateIssue {
  domain: string;
  table: string;
  key: string;
  count: number;
  recordIds: string[];
  description: string;
}

export interface MissingMeasurementIssue {
  domain: string;
  table: string;
  recordId: string;
  date: string;
  missingFields: string[];
}

export interface IncompleteSessionIssue {
  domain: string;
  table: string;
  recordId: string;
  date: string;
  reason: string;
}

export interface DomainCompleteness {
  domain: string;
  label: string;
  recordCount: number;
  completeRecords: number;
  incompleteRecords: number;
  completenessPercent: number;
  status: 'no_data' | 'partial' | 'good' | 'complete';
  missingFields: string[];
  sources: Record<string, number>;
}

export interface DataQualityReport {
  athleteId: string;
  dataClass: DataClass;
  generatedAt: string;
  overallCompletenessPercent: number;
  duplicates: DuplicateIssue[];
  missingMeasurements: MissingMeasurementIssue[];
  incompleteSessions: IncompleteSessionIssue[];
  sourceBreakdown: Record<string, number>;
  classificationBreakdown: Record<DataClass, number>;
  domainCompleteness: DomainCompleteness[];
}

export type DuplicateCheckCandidate =
  | {
      type: 'match';
      date: string;
      opponent: string;
      format: string;
      matchOvers: number | null;
      excludeId?: string;
    }
  | {
      type: 'training';
      date: string;
      activityType: string;
      durationMinutes: number;
      startTime?: string | null;
      rpe: number | null;
      excludeId?: string;
    }
  | {
      type: 'sleep';
      date: string;
      excludeId?: string;
    }
  | {
      type: 'recovery';
      date: string;
      excludeId?: string;
    }
  | {
      type: 'nutrition';
      date: string;
      mealType?: string | null;
      excludeId?: string;
    };

// ─── Pre-Write Duplicate Detection ──────────────────────────────────────────

export function checkIncomingDuplicate(
  sqlite: Database.Database,
  athleteId: string,
  dataClass: DataClass,
  candidate: DuplicateCheckCandidate
): { isDuplicate: boolean; reason?: string; existingId?: string } {
  if (candidate.type === 'sleep') {
    const row = sqlite
      .prepare(
        `SELECT id FROM sleep_records
         WHERE athlete_id = ? AND data_class = ? AND date = ? AND record_status = 'active'
           AND (? IS NULL OR id != ?)
         LIMIT 1`
      )
      .get(athleteId, dataClass, candidate.date, candidate.excludeId ?? null, candidate.excludeId ?? null) as
      | { id: string }
      | undefined;
    if (row) {
      return {
        isDuplicate: true,
        existingId: row.id,
        reason: `A sleep record already exists for ${candidate.date}. Edit the existing record instead.`,
      };
    }
    return { isDuplicate: false };
  }

  if (candidate.type === 'recovery') {
    const row = sqlite
      .prepare(
        `SELECT id FROM recovery_records
         WHERE athlete_id = ? AND data_class = ? AND date = ? AND record_status = 'active'
           AND (? IS NULL OR id != ?)
         LIMIT 1`
      )
      .get(athleteId, dataClass, candidate.date, candidate.excludeId ?? null, candidate.excludeId ?? null) as
      | { id: string }
      | undefined;
    if (row) {
      return {
        isDuplicate: true,
        existingId: row.id,
        reason: `A recovery check-in already exists for ${candidate.date}. Edit the existing record instead.`,
      };
    }
    return { isDuplicate: false };
  }

  if (candidate.type === 'nutrition') {
    const mealType = candidate.mealType || 'daily_total';
    const row = sqlite
      .prepare(
        `SELECT id FROM nutrition_records
         WHERE athlete_id = ? AND data_class = ? AND date = ? AND COALESCE(meal_type, 'daily_total') = ?
           AND record_status = 'active' AND (? IS NULL OR id != ?)
         LIMIT 1`
      )
      .get(
        athleteId,
        dataClass,
        candidate.date,
        mealType,
        candidate.excludeId ?? null,
        candidate.excludeId ?? null
      ) as { id: string } | undefined;
    if (row) {
      return {
        isDuplicate: true,
        existingId: row.id,
        reason: `A nutrition record (${mealType}) already exists for ${candidate.date}. Edit the existing record instead.`,
      };
    }
    return { isDuplicate: false };
  }

  if (candidate.type === 'training') {
    const row = sqlite
      .prepare(
        `SELECT id FROM activity_sessions
         WHERE athlete_id = ? AND data_class = ? AND date = ? AND activity_type = ?
           AND duration_minutes = ? AND COALESCE(start_time, '') = ? AND COALESCE(rpe, -1) = ?
           AND record_status = 'active' AND (? IS NULL OR id != ?)
         LIMIT 1`
      )
      .get(
        athleteId,
        dataClass,
        candidate.date,
        candidate.activityType,
        candidate.durationMinutes,
        candidate.startTime || '',
        candidate.rpe ?? -1,
        candidate.excludeId ?? null,
        candidate.excludeId ?? null
      ) as { id: string } | undefined;
    if (row) {
      return {
        isDuplicate: true,
        existingId: row.id,
        reason: `An identical ${candidate.activityType} training session already exists for ${candidate.date}.`,
      };
    }
    return { isDuplicate: false };
  }

  if (candidate.type === 'match') {
    const row = sqlite
      .prepare(
        `SELECT id FROM matches
         WHERE athlete_id = ? AND data_class = ? AND date = ?
           AND LOWER(TRIM(COALESCE(opponent, ''))) = LOWER(TRIM(?))
           AND format = ? AND COALESCE(match_overs, -1) = ?
           AND record_status = 'active' AND (? IS NULL OR id != ?)
         LIMIT 1`
      )
      .get(
        athleteId,
        dataClass,
        candidate.date,
        candidate.opponent,
        candidate.format,
        candidate.matchOvers ?? -1,
        candidate.excludeId ?? null,
        candidate.excludeId ?? null
      ) as { id: string } | undefined;
    if (row) {
      return {
        isDuplicate: true,
        existingId: row.id,
        reason: `A match vs ${candidate.opponent} (${candidate.format}) on ${candidate.date} already exists.`,
      };
    }
    return { isDuplicate: false };
  }

  return { isDuplicate: false };
}

// ─── Full Non-Destructive Data Quality & Completeness Audit ─────────────────

function classifyStatus(recordCount: number, completenessPercent: number): DomainCompleteness['status'] {
  if (recordCount === 0) return 'no_data';
  if (completenessPercent >= 95) return 'complete';
  if (completenessPercent >= 70) return 'good';
  return 'partial';
}

function accumulateSources(rows: { source?: string | null }[], globalMap: Record<string, number>): Record<string, number> {
  const map: Record<string, number> = {};
  for (const r of rows) {
    const s = r.source || 'unknown';
    map[s] = (map[s] ?? 0) + 1;
    globalMap[s] = (globalMap[s] ?? 0) + 1;
  }
  return map;
}

export function auditDataQuality(
  sqlite: Database.Database,
  athleteId: string,
  dataClass: DataClass,
  datasetCache?: ScopedDatasetCache
): DataQualityReport {
  const pick = <T = unknown>(row: Record<string, unknown>, camel: string, snake: string): T =>
    (datasetCache ? row[camel] : row[snake]) as T;
  const duplicates: DuplicateIssue[] = [];
  const missingMeasurements: MissingMeasurementIssue[] = [];
  const incompleteSessions: IncompleteSessionIssue[] = [];
  const sourceBreakdown: Record<string, number> = {};

  // Scoped classification breakdown for the active athlete (plus shared DEMO environment, never another athlete's REAL/TEST/UNKNOWN data)
  const classificationBreakdown: Record<DataClass, number> = { REAL: 0, DEMO: 0, TEST: 0, UNKNOWN: 0 };
  const classRows = sqlite
    .prepare(
      `SELECT data_class, COUNT(*) as c FROM matches WHERE record_status = 'active' AND (athlete_id = ? OR data_class = 'DEMO') GROUP BY data_class`
    )
    .all(athleteId) as { data_class: DataClass; c: number }[];
  for (const r of classRows) {
    if (r.data_class in classificationBreakdown) {
      classificationBreakdown[r.data_class] = r.c;
    }
  }

  // 1. Profile
  const athlete = sqlite
    .prepare(`SELECT * FROM athletes WHERE id = ? AND data_class = ? AND record_status = 'active'`)
    .get(athleteId, dataClass) as Record<string, unknown> | undefined;
  const profileFields = ['name', 'date_of_birth', 'playing_role', 'batting_style', 'bowling_style', 'height_cm', 'weight_kg', 'experience_level'];
  const missingProfileFields = athlete
    ? profileFields.filter(f => athlete[f] === null || athlete[f] === undefined || String(athlete[f]).trim() === '')
    : ['Athlete profile not created'];
  const profilePct = athlete ? Math.round(((profileFields.length - missingProfileFields.length) / profileFields.length) * 100) : 0;
  const profileSources = athlete ? accumulateSources([athlete as { source?: string }], sourceBreakdown) : {};

  // 2. Matches
  const matchRows = (
    datasetCache
      ? datasetCache.matches()
      : sqlite
          .prepare(`SELECT * FROM matches WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];

  const matchGroups = new Map<string, string[]>();
  let completeMatches = 0;
  for (const m of matchRows) {
    const mMatchOvers = pick<number | null>(m, 'matchOvers', 'match_overs');
    const mBallType = pick<string | null>(m, 'ballType', 'ball_type');
    const mPitchType = pick<string | null>(m, 'pitchType', 'pitch_type');
    const mMatchEnv = pick<string | null>(m, 'matchEnvironment', 'match_environment');
    const mEnergyRating = pick<number | null>(m, 'energyRating', 'energy_rating');
    const mFatigueRating = pick<number | null>(m, 'fatigueRating', 'fatigue_rating');
    const key = `${m.date}|${String(m.opponent || '').trim().toLowerCase()}|${m.format}|${mMatchOvers ?? ''}`;
    if (!matchGroups.has(key)) matchGroups.set(key, []);
    matchGroups.get(key)!.push(String(m.id));

    const missing: string[] = [];
    if (!mBallType) missing.push('ball_type');
    if (!mPitchType) missing.push('pitch_type');
    if (!mMatchEnv) missing.push('match_environment');
    if (!m.result) missing.push('result');
    if (!m.venue) missing.push('venue');
    if (mEnergyRating == null || mFatigueRating == null) missing.push('experience_ratings');

    if (missing.length === 0) {
      completeMatches++;
    } else {
      missingMeasurements.push({
        domain: 'matches',
        table: 'matches',
        recordId: String(m.id),
        date: String(m.date),
        missingFields: missing,
      });
      if (!mBallType || !mPitchType || !mMatchEnv) {
        incompleteSessions.push({
          domain: 'matches',
          table: 'matches',
          recordId: String(m.id),
          date: String(m.date),
          reason: `Missing match context (${missing.filter(x => ['ball_type', 'pitch_type', 'match_environment'].includes(x)).join(', ')})`,
        });
      }
    }
  }
  for (const [key, ids] of matchGroups) {
    if (ids.length > 1) {
      duplicates.push({
        domain: 'matches',
        table: 'matches',
        key,
        count: ids.length,
        recordIds: ids,
        description: `${ids.length} matches share identical date/opponent/format/overs (${key})`,
      });
    }
  }
  const matchSources = accumulateSources(matchRows as { source?: string }[], sourceBreakdown);
  const matchPct = matchRows.length > 0 ? Math.round((completeMatches / matchRows.length) * 100) : 0;

  // 3-5. Batting, Bowling, Fielding
  const batRows = (
    datasetCache
      ? datasetCache.battingPerformances()
      : sqlite
          .prepare(`SELECT * FROM batting_performances WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  let completeBat = 0;
  for (const b of batRows) {
    const bPos = pick<number | null>(b, 'battingPosition', 'batting_position');
    const missing: string[] = [];
    if (b.fours == null) missing.push('fours');
    if (b.sixes == null) missing.push('sixes');
    if (bPos == null && b.dismissal !== 'Did Not Bat') missing.push('batting_position');
    if (!b.dismissal) missing.push('dismissal');
    if (Number(b.runs) === 0 && Number(b.balls) === 0 && b.dismissal === 'Not Out') {
      incompleteSessions.push({
        domain: 'batting',
        table: 'batting_performances',
        recordId: String(b.id),
        date: String(b.date || ''),
        reason: 'Batting entry has 0 runs, 0 balls, and dismissal "Not Out" (may be unrecorded innings)',
      });
    } else if (missing.length === 0) {
      completeBat++;
    }
    if (missing.length > 0) {
      missingMeasurements.push({ domain: 'batting', table: 'batting_performances', recordId: String(b.id), date: String(b.date || ''), missingFields: missing });
    }
  }
  const batSources = accumulateSources(batRows as { source?: string }[], sourceBreakdown);
  const batPct = batRows.length > 0 ? Math.round((completeBat / batRows.length) * 100) : 0;

  const bowlRows = (
    datasetCache
      ? datasetCache.bowlingPerformances()
      : sqlite
          .prepare(`SELECT * FROM bowling_performances WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  let completeBowl = 0;
  for (const bw of bowlRows) {
    const missing: string[] = [];
    if (bw.wickets == null) missing.push('wickets');
    if (bw.maidens == null) missing.push('maidens');
    if (missing.length === 0) completeBowl++;
    else missingMeasurements.push({ domain: 'bowling', table: 'bowling_performances', recordId: String(bw.id), date: String(bw.date || ''), missingFields: missing });
  }
  const bowlSources = accumulateSources(bowlRows as { source?: string }[], sourceBreakdown);
  const bowlPct = bowlRows.length > 0 ? Math.round((completeBowl / bowlRows.length) * 100) : 0;

  const fieldRows = (
    datasetCache
      ? datasetCache.fieldingPerformances()
      : sqlite
          .prepare(`SELECT * FROM fielding_performances WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  const fieldSources = accumulateSources(fieldRows as { source?: string }[], sourceBreakdown);
  const fieldPct = fieldRows.length > 0 ? 100 : 0;

  // 6 & 7. Cricket Skill & Physical Training
  const skillRows = (
    datasetCache
      ? datasetCache.cricketSkillTraining()
      : sqlite
          .prepare(`SELECT * FROM cricket_skill_training WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  let completeSkill = 0;
  for (const s of skillRows) {
    const sBallType = pick<string | null>(s, 'ballType', 'ball_type');
    const sPitchType = pick<string | null>(s, 'pitchType', 'pitch_type');
    const missing: string[] = [];
    if (s.rpe == null) missing.push('rpe');
    if (!sBallType && !sPitchType && !s.format) missing.push('cricket_context');
    if (s.rpe == null) {
      incompleteSessions.push({ domain: 'cricket_skill_training', table: 'cricket_skill_training', recordId: String(s.id), date: String(s.date), reason: 'Missing RPE prevents training load calculation' });
    }
    if (missing.length === 0) completeSkill++;
    else missingMeasurements.push({ domain: 'cricket_skill_training', table: 'cricket_skill_training', recordId: String(s.id), date: String(s.date), missingFields: missing });
  }
  const skillSources = accumulateSources(skillRows as { source?: string }[], sourceBreakdown);
  const skillPct = skillRows.length > 0 ? Math.round((completeSkill / skillRows.length) * 100) : 0;

  const physRows = (
    datasetCache
      ? datasetCache.physicalTraining()
      : sqlite
          .prepare(`SELECT * FROM physical_training WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  let completePhys = 0;
  for (const p of physRows) {
    const missing: string[] = [];
    if (p.rpe == null) missing.push('rpe');
    if (!p.intensity) missing.push('intensity');
    if (p.rpe == null) {
      incompleteSessions.push({ domain: 'physical_training', table: 'physical_training', recordId: String(p.id), date: String(p.date), reason: 'Missing RPE prevents training load calculation' });
    }
    if (missing.length === 0) completePhys++;
    else missingMeasurements.push({ domain: 'physical_training', table: 'physical_training', recordId: String(p.id), date: String(p.date), missingFields: missing });
  }
  const physSources = accumulateSources(physRows as { source?: string }[], sourceBreakdown);
  const physPct = physRows.length > 0 ? Math.round((completePhys / physRows.length) * 100) : 0;

  // Duplicate training sessions
  const sessionRows = (
    datasetCache
      ? datasetCache.activitySessions()
      : sqlite
          .prepare(`SELECT id, date, activity_type, duration_minutes, start_time, rpe FROM activity_sessions WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  const sessionGroups = new Map<string, string[]>();
  for (const s of sessionRows) {
    const sType = pick<string>(s, 'activityType', 'activity_type');
    const sDur = pick<number>(s, 'durationMinutes', 'duration_minutes');
    const sStart = pick<string | null>(s, 'startTime', 'start_time');
    const key = `${s.date}|${sType}|${sDur}|${sStart ?? ''}|${s.rpe ?? ''}`;
    if (!sessionGroups.has(key)) sessionGroups.set(key, []);
    sessionGroups.get(key)!.push(String(s.id));
  }
  for (const [key, ids] of sessionGroups) {
    if (ids.length > 1) {
      duplicates.push({
        domain: 'training',
        table: 'activity_sessions',
        key,
        count: ids.length,
        recordIds: ids,
        description: `${ids.length} identical training sessions logged (${key})`,
      });
    }
  }

  // 8. Sleep
  const sleepRows = (
    datasetCache
      ? datasetCache.sleepRecords()
      : sqlite
          .prepare(`SELECT * FROM sleep_records WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  const sleepGroups = new Map<string, string[]>();
  let completeSleep = 0;
  for (const sl of sleepRows) {
    const k = String(sl.date);
    if (!sleepGroups.has(k)) sleepGroups.set(k, []);
    sleepGroups.get(k)!.push(String(sl.id));

    const slWake = pick<string | null>(sl, 'wakeTime', 'wake_time');
    const missing: string[] = [];
    if (sl.quality == null) missing.push('quality');
    if (!sl.bedtime) missing.push('bedtime');
    if (!slWake) missing.push('wake_time');
    if (missing.length === 0) completeSleep++;
    else missingMeasurements.push({ domain: 'sleep', table: 'sleep_records', recordId: String(sl.id), date: String(sl.date), missingFields: missing });
  }
  for (const [k, ids] of sleepGroups) {
    if (ids.length > 1) duplicates.push({ domain: 'sleep', table: 'sleep_records', key: k, count: ids.length, recordIds: ids, description: `${ids.length} sleep records on ${k}` });
  }
  const sleepSources = accumulateSources(sleepRows as { source?: string }[], sourceBreakdown);
  const sleepPct = sleepRows.length > 0 ? Math.round((completeSleep / sleepRows.length) * 100) : 0;

  // 9. Recovery
  const recRows = (
    datasetCache
      ? datasetCache.recoveryRecords()
      : sqlite
          .prepare(`SELECT * FROM recovery_records WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  const recGroups = new Map<string, string[]>();
  let completeRec = 0;
  for (const r of recRows) {
    const k = String(r.date);
    if (!recGroups.has(k)) recGroups.set(k, []);
    recGroups.get(k)!.push(String(r.id));

    const missing: string[] = [];
    if (r.energy == null) missing.push('energy');
    if (r.fatigue == null) missing.push('fatigue');
    if (r.soreness == null) missing.push('soreness');
    if (r.stress == null) missing.push('stress');
    if (missing.length === 0) completeRec++;
    else {
      missingMeasurements.push({ domain: 'recovery', table: 'recovery_records', recordId: String(r.id), date: String(r.date), missingFields: missing });
      incompleteSessions.push({ domain: 'recovery', table: 'recovery_records', recordId: String(r.id), date: String(r.date), reason: `Incomplete recovery check-in (${missing.join(', ')})` });
    }
  }
  for (const [k, ids] of recGroups) {
    if (ids.length > 1) duplicates.push({ domain: 'recovery', table: 'recovery_records', key: k, count: ids.length, recordIds: ids, description: `${ids.length} recovery check-ins on ${k}` });
  }
  const recSources = accumulateSources(recRows as { source?: string }[], sourceBreakdown);
  const recPct = recRows.length > 0 ? Math.round((completeRec / recRows.length) * 100) : 0;

  // 10. Nutrition
  const nutRows = (
    datasetCache
      ? datasetCache.nutritionRecords()
      : sqlite
          .prepare(`SELECT * FROM nutrition_records WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  const nutGroups = new Map<string, string[]>();
  let completeNut = 0;
  for (const n of nutRows) {
    const nMeal = pick<string | null>(n, 'mealType', 'meal_type');
    const nProtein = pick<number | null>(n, 'proteinG', 'protein_g');
    const nCarbs = pick<number | null>(n, 'carbohydratesG', 'carbohydrates_g');
    const nFat = pick<number | null>(n, 'fatG', 'fat_g');
    const nWater = pick<number | null>(n, 'waterMl', 'water_ml');
    const k = `${n.date}|${nMeal ?? 'daily_total'}`;
    if (!nutGroups.has(k)) nutGroups.set(k, []);
    nutGroups.get(k)!.push(String(n.id));

    const missing: string[] = [];
    if (n.calories == null) missing.push('calories');
    if (nProtein == null) missing.push('protein_g');
    if (nCarbs == null) missing.push('carbohydrates_g');
    if (nFat == null) missing.push('fat_g');
    if (nWater == null) missing.push('water_ml');
    if (missing.length === 0) completeNut++;
    else missingMeasurements.push({ domain: 'nutrition', table: 'nutrition_records', recordId: String(n.id), date: String(n.date), missingFields: missing });
  }
  for (const [k, ids] of nutGroups) {
    if (ids.length > 1) duplicates.push({ domain: 'nutrition', table: 'nutrition_records', key: k, count: ids.length, recordIds: ids, description: `${ids.length} nutrition entries for ${k}` });
  }
  const nutSources = accumulateSources(nutRows as { source?: string }[], sourceBreakdown);
  const nutPct = nutRows.length > 0 ? Math.round((completeNut / nutRows.length) * 100) : 0;

  // 11 & 12. Goals & Insights
  const goalRows = (
    datasetCache
      ? datasetCache.goals()
      : sqlite
          .prepare(`SELECT * FROM athlete_goals WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  const goalSources = accumulateSources(goalRows as { source?: string }[], sourceBreakdown);
  const goalPct = goalRows.length > 0 ? 100 : 0;

  const insightRows = (
    datasetCache
      ? datasetCache.insights()
      : sqlite
          .prepare(`SELECT * FROM insights WHERE athlete_id = ? AND data_class = ? AND record_status = 'active'`)
          .all(athleteId, dataClass)
  ) as Record<string, unknown>[];
  const insightSources = accumulateSources(insightRows as { source?: string }[], sourceBreakdown);
  const insightPct = insightRows.length > 0 ? 100 : 0;

  const domainCompleteness: DomainCompleteness[] = [
    {
      domain: 'profile',
      label: 'Athlete Profile',
      recordCount: athlete ? 1 : 0,
      completeRecords: athlete && missingProfileFields.length === 0 ? 1 : 0,
      incompleteRecords: athlete && missingProfileFields.length > 0 ? 1 : 0,
      completenessPercent: profilePct,
      status: classifyStatus(athlete ? 1 : 0, profilePct),
      missingFields: missingProfileFields,
      sources: profileSources,
    },
    {
      domain: 'matches',
      label: 'Cricket Matches & Context',
      recordCount: matchRows.length,
      completeRecords: completeMatches,
      incompleteRecords: matchRows.length - completeMatches,
      completenessPercent: matchPct,
      status: classifyStatus(matchRows.length, matchPct),
      missingFields: matchRows.length === 0 ? ['No matches logged'] : [],
      sources: matchSources,
    },
    {
      domain: 'batting',
      label: 'Batting Performance',
      recordCount: batRows.length,
      completeRecords: completeBat,
      incompleteRecords: batRows.length - completeBat,
      completenessPercent: batPct,
      status: classifyStatus(batRows.length, batPct),
      missingFields: batRows.length === 0 ? ['No batting performances logged'] : [],
      sources: batSources,
    },
    {
      domain: 'bowling',
      label: 'Bowling Performance',
      recordCount: bowlRows.length,
      completeRecords: completeBowl,
      incompleteRecords: bowlRows.length - completeBowl,
      completenessPercent: bowlPct,
      status: classifyStatus(bowlRows.length, bowlPct),
      missingFields: bowlRows.length === 0 ? ['No bowling performances logged'] : [],
      sources: bowlSources,
    },
    {
      domain: 'fielding',
      label: 'Fielding Performance',
      recordCount: fieldRows.length,
      completeRecords: fieldRows.length,
      incompleteRecords: 0,
      completenessPercent: fieldPct,
      status: classifyStatus(fieldRows.length, fieldPct),
      missingFields: fieldRows.length === 0 ? ['No fielding performances logged'] : [],
      sources: fieldSources,
    },
    {
      domain: 'cricket_skill_training',
      label: 'Cricket Skill Training',
      recordCount: skillRows.length,
      completeRecords: completeSkill,
      incompleteRecords: skillRows.length - completeSkill,
      completenessPercent: skillPct,
      status: classifyStatus(skillRows.length, skillPct),
      missingFields: skillRows.length === 0 ? ['No cricket skill sessions logged'] : [],
      sources: skillSources,
    },
    {
      domain: 'physical_training',
      label: 'Physical Training',
      recordCount: physRows.length,
      completeRecords: completePhys,
      incompleteRecords: physRows.length - completePhys,
      completenessPercent: physPct,
      status: classifyStatus(physRows.length, physPct),
      missingFields: physRows.length === 0 ? ['No physical training sessions logged'] : [],
      sources: physSources,
    },
    {
      domain: 'sleep',
      label: 'Sleep',
      recordCount: sleepRows.length,
      completeRecords: completeSleep,
      incompleteRecords: sleepRows.length - completeSleep,
      completenessPercent: sleepPct,
      status: classifyStatus(sleepRows.length, sleepPct),
      missingFields: sleepRows.length === 0 ? ['No sleep records logged'] : [],
      sources: sleepSources,
    },
    {
      domain: 'recovery',
      label: 'Recovery',
      recordCount: recRows.length,
      completeRecords: completeRec,
      incompleteRecords: recRows.length - completeRec,
      completenessPercent: recPct,
      status: classifyStatus(recRows.length, recPct),
      missingFields: recRows.length === 0 ? ['No recovery check-ins logged'] : [],
      sources: recSources,
    },
    {
      domain: 'nutrition',
      label: 'Nutrition',
      recordCount: nutRows.length,
      completeRecords: completeNut,
      incompleteRecords: nutRows.length - completeNut,
      completenessPercent: nutPct,
      status: classifyStatus(nutRows.length, nutPct),
      missingFields: nutRows.length === 0 ? ['No nutrition records logged'] : [],
      sources: nutSources,
    },
    {
      domain: 'goals',
      label: 'Development Goals',
      recordCount: goalRows.length,
      completeRecords: goalRows.length,
      incompleteRecords: 0,
      completenessPercent: goalPct,
      status: classifyStatus(goalRows.length, goalPct),
      missingFields: goalRows.length === 0 ? ['No athlete development goals set'] : [],
      sources: goalSources,
    },
    {
      domain: 'insights',
      label: 'Insights',
      recordCount: insightRows.length,
      completeRecords: insightRows.length,
      incompleteRecords: 0,
      completenessPercent: insightPct,
      status: classifyStatus(insightRows.length, insightPct),
      missingFields: insightRows.length === 0 ? ['No insights generated yet'] : [],
      sources: insightSources,
    },
  ];

  const overallCompletenessPercent = Math.round(
    domainCompleteness.reduce((sum, d) => sum + d.completenessPercent, 0) / domainCompleteness.length
  );

  return {
    athleteId,
    dataClass,
    generatedAt: new Date().toISOString(),
    overallCompletenessPercent,
    duplicates,
    missingMeasurements,
    incompleteSessions,
    sourceBreakdown,
    classificationBreakdown,
    domainCompleteness,
  };
}
