/**
 * ═══════════════════════════════════════════════════════════════
 * ELEVN DEMO SEED — ISOLATED DEMO ENVIRONMENT ONLY
 * ═══════════════════════════════════════════════════════════════
 *
 * Populates ONLY the isolated DEMO environment (`demo-athlete-001` —
 * Arjun Mehta, `data_class = 'DEMO'`) across all 14 domains.
 *
 * SAFE GUARANTEES:
 * - Never deletes or modifies REAL, TEST, or UNKNOWN records.
 * - Uses the shared canonical SQLite initializer (foreign keys ON).
 * - Only clears and regenerates records tagged `data_class = 'DEMO'`.
 *
 * Run with:
 *   npm run seed
 *   or: npx tsx src/demo/seed.ts
 * ═══════════════════════════════════════════════════════════════
 */

import { getSqlite } from '../lib/db';
import { getTrainingDomainForActivity } from '../types';

const sqlite = getSqlite();

const uid = () => crypto.randomUUID();
const ATHLETE_ID = 'demo-athlete-001';
const DATA_CLASS = 'DEMO';

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().split('T')[0];
}

function rand(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randFloat(min: number, max: number, decimals: number = 1): number {
  return Number((Math.random() * (max - min) + min).toFixed(decimals));
}

const seedTx = sqlite.transaction(() => {
  // Clear ONLY existing DEMO records in child-to-parent order
  sqlite.exec(`
    DELETE FROM intelligence_jobs WHERE data_class = 'DEMO';
    DELETE FROM intelligence_schedules WHERE data_class = 'DEMO';
    DELETE FROM conversation_messages WHERE data_class = 'DEMO';
    DELETE FROM conversation_sessions WHERE data_class = 'DEMO';
    DELETE FROM recommendations WHERE data_class = 'DEMO';
    DELETE FROM insights WHERE data_class = 'DEMO';
    DELETE FROM baselines WHERE data_class = 'DEMO';
    DELETE FROM cricket_skill_training WHERE data_class = 'DEMO';
    DELETE FROM physical_training WHERE data_class = 'DEMO';
    DELETE FROM activity_sessions WHERE data_class = 'DEMO';
    DELETE FROM athlete_goals WHERE data_class = 'DEMO';
    DELETE FROM batting_performances WHERE data_class = 'DEMO';
    DELETE FROM bowling_performances WHERE data_class = 'DEMO';
    DELETE FROM fielding_performances WHERE data_class = 'DEMO';
    DELETE FROM sleep_records WHERE data_class = 'DEMO';
    DELETE FROM recovery_records WHERE data_class = 'DEMO';
    DELETE FROM nutrition_records WHERE data_class = 'DEMO';
    DELETE FROM integration_connections WHERE data_class = 'DEMO';
    DELETE FROM matches WHERE data_class = 'DEMO';
    DELETE FROM athletes WHERE data_class = 'DEMO';
  `);

  const conflict = sqlite.prepare('SELECT id, data_class FROM athletes WHERE id = ?').get(ATHLETE_ID) as
    | { id: string; data_class: string }
    | undefined;
  if (conflict) {
    throw new Error(`Cannot seed DEMO athlete: ${ATHLETE_ID} exists with data_class='${conflict.data_class}'.`);
  }

  const nowIso = new Date().toISOString();

  // ─── 1. Athlete Profile ────────────────────────────────────────────────────
  sqlite
    .prepare(
      `INSERT INTO athletes (
        id, name, date_of_birth, country, city, primary_sport, playing_role, batting_style, bowling_style,
        preferred_batting_position, primary_formats_json, height_cm, weight_kg, experience_level,
        team_or_academy, years_experience, training_environment, development_priorities_json,
        primary_goal_title, primary_goal_summary, cricket_sessions_per_week, physical_sessions_per_week,
        avg_sleep_hours, preferred_training_days_json, training_availability,
        onboarding_status, onboarding_step, onboarding_completed_at, guidance_dismissed,
        source, data_class, measurement_units, record_status, recorded_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      ATHLETE_ID, 'Arjun Mehta', '2001-03-15', 'India', 'Pune', 'Cricket', 'All-rounder', 'Right-hand', 'Right-arm medium',
      'Middle Order (4-5)', JSON.stringify(['T20', 'ODI']), 178, 74, 'Club',
      'Deccan Gymkhana XI', 6, 'Club', JSON.stringify(['improve_batting', 'improve_speed_conditioning', 'improve_recovery']),
      'Build middle-overs batting tempo and workload consistency',
      'Maintain high availability across club season matches and gym blocks.',
      4, 3, 7.5, JSON.stringify(['Tue', 'Thu', 'Sat', 'Sun']), 'Full availability',
      'completed', 6, nowIso, 1,
      'manual', DATA_CLASS, '{"height":"cm","weight":"kg"}', 'active', nowIso, nowIso
    );
  console.log('✓ Demo athlete created: Arjun Mehta (data_class = DEMO)');

  // ─── 11. Athlete Development Goals ─────────────────────────────────────────
  const battingGoalId = uid();
  const bowlingGoalId = uid();
  const sleepGoalId = uid();
  const insertGoal = sqlite.prepare(
    `INSERT INTO athlete_goals (
      id, athlete_id, date, start_date, title, description, domain, category, target_metric,
      unit, baseline_value, target_value, current_value, target_date, goal_status, progress_status,
      relevant_metrics_json, ball_type, pitch_type, match_environment, format, target_overs,
      source, data_class, measurement_units, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  insertGoal.run(
    battingGoalId, ATHLETE_ID, daysAgo(45), daysAgo(45),
    'Maintain 130+ T20 Strike Rate on Turf',
    'Improve powerplay boundary conversion in Leather Ground T20 matches while protecting pre-match sleep.',
    'batting', 'batting', 'batting_strike_rate', 'runs_per_100_balls', 118.5, 132.0, 124.2, daysAgo(-30), 'active', 'in_progress',
    JSON.stringify(['batting_strike_rate', 'batting_average', 'boundary_frequency_pct']),
    'LEATHER', 'TURF', 'GROUND', 'T20', 20,
    'manual', DATA_CLASS, '{"metric_unit":"strike_rate"}', 'active', nowIso, nowIso
  );
  insertGoal.run(
    bowlingGoalId, ATHLETE_ID, daysAgo(40), daysAgo(40),
    'Keep Conditioning Volume & ACWR Balanced',
    'Balance high-intensity bowling nets and gym load within optimal conditioning thresholds.',
    'conditioning', 'conditioning', 'conditioning_weekly_minutes', 'minutes_per_week', 150, 210, 185, daysAgo(-14), 'active', 'in_progress',
    JSON.stringify(['conditioning_weekly_minutes', 'session_load']),
    null, null, null, null, null,
    'manual', DATA_CLASS, '{"metric_unit":"minutes"}', 'active', nowIso, nowIso
  );
  insertGoal.run(
    sleepGoalId, ATHLETE_ID, daysAgo(30), daysAgo(30),
    'Achieve 7.8h Pre-Match Sleep Consistency',
    'Maintain restorative sleep consistency ahead of Leather Ground T20 fixtures and heavy gym days.',
    'sleep_consistency', 'sleep_consistency', 'sleep_duration_hours', 'hours', 6.9, 7.8, 7.4, daysAgo(-21), 'active', 'in_progress',
    JSON.stringify(['sleep_duration_hours', 'sleep_quality_1_5']),
    null, null, null, null, null,
    'manual', DATA_CLASS, '{"metric_unit":"hours"}', 'active', nowIso, nowIso
  );
  console.log('✓ 3 DEMO athlete goals created');

  // ─── 2-5. Cricket Matches & Performance ────────────────────────────────────
  const matchData = [
    {
      daysAgo: 105, opponent: 'Northern Knights', format: 'T20', venue: 'North Park',
      matchType: 'League', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 82, balls: 51, fours: 9, sixes: 4, pos: 3, dismissal: 'Not Out' },
      bowling: { overs: 4, rc: 28, wk: 2, m: 0, wd: 1, nb: 0 },
      fielding: { c: 1, ro: 0, st: 0, err: 0 },
      energy: 9, fatigue: 2, confidence: 9, intensity: 8,
    },
    {
      daysAgo: 98, opponent: 'Eastern Eagles', format: 'T20', venue: 'East Ground',
      matchType: 'League', result: 'LOST', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 21, balls: 19, fours: 2, sixes: 0, pos: 3, dismissal: 'Caught' },
      bowling: { overs: 3, rc: 25, wk: 1, m: 0, wd: 0, nb: 0 },
      fielding: { c: 0, ro: 0, st: 0, err: 0 },
      energy: 7, fatigue: 4, confidence: 7, intensity: 7,
    },
    {
      daysAgo: 85, opponent: 'Southern Storm', format: 'T20', venue: 'South Oval',
      matchType: 'Tournament', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 41, balls: 33, fours: 4, sixes: 1, pos: 3, dismissal: 'Run Out' },
      bowling: { overs: 4, rc: 34, wk: 1, m: 0, wd: 2, nb: 0 },
      fielding: { c: 1, ro: 0, st: 0, err: 1 },
      energy: 4, fatigue: 8, confidence: 6, intensity: 9,
    },
    {
      daysAgo: 70, opponent: 'Western Wolves', format: 'T20', venue: 'West Field',
      matchType: 'Friendly', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 0, balls: 0, fours: 0, sixes: 0, pos: 6, dismissal: 'Did Not Bat' },
      bowling: { overs: 4, rc: 19, wk: 3, m: 1, wd: 0, nb: 0 },
      fielding: { c: 2, ro: 0, st: 0, err: 0 },
      energy: 8, fatigue: 3, confidence: 8, intensity: 6,
    },
    {
      daysAgo: 60, opponent: 'City Royals', format: 'T20', venue: 'City Center',
      matchType: 'League', result: 'LOST', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 0, balls: 1, fours: 0, sixes: 0, pos: 3, dismissal: 'LBW' },
      bowling: { overs: 2, rc: 24, wk: 0, m: 0, wd: 1, nb: 0 },
      fielding: { c: 0, ro: 0, st: 0, err: 2 },
      energy: 3, fatigue: 9, confidence: 4, intensity: 8,
    },
    {
      daysAgo: 39, opponent: 'Strikers CC', format: 'T20', venue: 'Oval Ground',
      matchType: 'League', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 58, balls: 42, fours: 7, sixes: 2, pos: 3, dismissal: 'Caught' },
      bowling: { overs: 3, rc: 22, wk: 1, m: 0, wd: 1, nb: 0 },
      fielding: { c: 1, ro: 0, st: 0, err: 0 },
      energy: 8, fatigue: 3, confidence: 8, intensity: 7,
    },
    {
      daysAgo: 32, opponent: 'Royal XI', format: 'T20', venue: 'Central Park',
      matchType: 'League', result: 'LOST', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 24, balls: 22, fours: 3, sixes: 0, pos: 3, dismissal: 'LBW' },
      bowling: { overs: 4, rc: 35, wk: 2, m: 0, wd: 2, nb: 1 },
      fielding: { c: 0, ro: 0, st: 0, err: 1 },
      energy: 6, fatigue: 5, confidence: 6, intensity: 8,
    },
    {
      daysAgo: 28, opponent: 'Invincibles', format: 'T20', venue: 'National Stadium',
      matchType: 'Tournament', result: 'LOST', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 8, balls: 14, fours: 1, sixes: 0, pos: 3, dismissal: 'Caught' },
      bowling: { overs: 4, rc: 45, wk: 0, m: 0, wd: 3, nb: 2 },
      fielding: { c: 0, ro: 0, st: 0, err: 0 },
      energy: 5, fatigue: 6, confidence: 3, intensity: 10,
    },
    {
      daysAgo: 25, opponent: 'Phoenix CC', format: 'T20', venue: 'Stadium A',
      matchType: 'Tournament', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 45, balls: 31, fours: 5, sixes: 2, pos: 4, dismissal: 'Not Out' },
      bowling: { overs: 2, rc: 18, wk: 0, m: 0, wd: 0, nb: 0 },
      fielding: { c: 2, ro: 1, st: 0, err: 0 },
      energy: 5, fatigue: 6, confidence: 7, intensity: 9,
    },
    {
      daysAgo: 18, opponent: 'Warriors XI', format: 'T20', venue: 'Oval Ground',
      matchType: 'League', result: 'LOST', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 12, balls: 18, fours: 1, sixes: 0, pos: 3, dismissal: 'Bowled' },
      bowling: { overs: 4, rc: 42, wk: 0, m: 0, wd: 3, nb: 1 },
      fielding: { c: 0, ro: 0, st: 0, err: 1 },
      energy: 4, fatigue: 8, confidence: 4, intensity: 7,
    },
    {
      daysAgo: 14, opponent: 'Mystery XI', format: 'LIMITED_OVERS', venue: 'City Box Arena',
      matchType: 'Friendly', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'TENNIS', matchEnvironment: 'BOX_TURF', pitchType: 'ASTROTURF', matchOvers: 8,
      batting: { runs: 30, balls: 16, fours: 3, sixes: 2, pos: 3, dismissal: 'Run Out' },
      bowling: { overs: 2, rc: 20, wk: 1, m: 0, wd: 0, nb: 0 },
      fielding: { c: 0, ro: 0, st: 0, err: 0 },
      energy: 6, fatigue: 5, confidence: 6, intensity: 5,
    },
    {
      daysAgo: 11, opponent: 'Thunder CC', format: 'T20', venue: 'Green Park',
      matchType: 'League', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 37, balls: 28, fours: 4, sixes: 1, pos: 3, dismissal: 'Run Out' },
      bowling: { overs: 3, rc: 24, wk: 1, m: 0, wd: 1, nb: 0 },
      fielding: { c: 1, ro: 0, st: 0, err: 0 },
      energy: 7, fatigue: 4, confidence: 7, intensity: 7,
    },
    {
      daysAgo: 5, opponent: 'Eagles XI', format: 'T20', venue: 'Stadium B',
      matchType: 'Tournament', result: 'LOST', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 15, balls: 19, fours: 2, sixes: 0, pos: 3, dismissal: 'Caught' },
      bowling: { overs: 4, rc: 38, wk: 1, m: 0, wd: 2, nb: 0 },
      fielding: { c: 0, ro: 0, st: 0, err: 0 },
      energy: 5, fatigue: 7, confidence: 5, intensity: 8,
    },
    {
      daysAgo: 3, opponent: 'Spinners Utd', format: 'T20', venue: 'Dustbowl',
      matchType: 'League', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 4, balls: 9, fours: 0, sixes: 0, pos: 3, dismissal: 'Stumped' },
      bowling: { overs: 4, rc: 14, wk: 4, m: 1, wd: 0, nb: 0 },
      fielding: { c: 0, ro: 0, st: 0, err: 0 },
      energy: 7, fatigue: 5, confidence: 8, intensity: 7,
    },
    {
      daysAgo: 1, opponent: 'Lions CC', format: 'T20', venue: 'Central Park',
      matchType: 'League', result: 'WON', ownTeamName: 'Metro Strikers',
      ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF', matchOvers: 20,
      batting: { runs: 33, balls: 26, fours: 4, sixes: 1, pos: 3, dismissal: 'Not Out' },
      bowling: { overs: 3, rc: 21, wk: 2, m: 1, wd: 0, nb: 0 },
      fielding: { c: 1, ro: 1, st: 0, err: 0 },
      energy: 7, fatigue: 4, confidence: 8, intensity: 7,
    },
  ];

  const insertMatch = sqlite.prepare(
    `INSERT INTO matches (
      id, athlete_id, date, opponent, format, venue, match_type, result,
      energy_rating, fatigue_rating, confidence_rating, match_intensity,
      own_team_name, ball_type, pitch_type, match_overs, match_environment,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const insertBat = sqlite.prepare(
    `INSERT INTO batting_performances (
      id, match_id, athlete_id, date, runs, balls, fours, sixes, batting_position, dismissal,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const insertBowl = sqlite.prepare(
    `INSERT INTO bowling_performances (
      id, match_id, athlete_id, date, overs, runs_conceded, wickets, maidens, wides, no_balls,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const insertField = sqlite.prepare(
    `INSERT INTO fielding_performances (
      id, match_id, athlete_id, date, catches, run_outs, stumpings, errors,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );

  for (const m of matchData) {
    const matchId = uid();
    const matchDate = daysAgo(m.daysAgo);
    insertMatch.run(
      matchId, ATHLETE_ID, matchDate, m.opponent, m.format, m.venue, m.matchType, m.result,
      m.energy, m.fatigue, m.confidence, m.intensity,
      m.ownTeamName, m.ballType, m.pitchType, m.matchOvers, m.matchEnvironment,
      'manual', DATA_CLASS, 'active', nowIso, nowIso
    );
    insertBat.run(
      uid(), matchId, ATHLETE_ID, matchDate, m.batting.runs, m.batting.balls, m.batting.fours, m.batting.sixes,
      m.batting.pos, m.batting.dismissal, 'manual', DATA_CLASS, 'active', nowIso, nowIso
    );
    insertBowl.run(
      uid(), matchId, ATHLETE_ID, matchDate, m.bowling.overs, m.bowling.rc, m.bowling.wk, m.bowling.m,
      m.bowling.wd, m.bowling.nb, 'manual', DATA_CLASS, 'active', nowIso, nowIso
    );
    insertField.run(
      uid(), matchId, ATHLETE_ID, matchDate, m.fielding.c, m.fielding.ro, m.fielding.st, m.fielding.err,
      'manual', DATA_CLASS, 'active', nowIso, nowIso
    );
  }
  console.log(`✓ ${matchData.length} DEMO matches created`);

  // ─── 6 & 7. Cricket Skill & Physical Training ──────────────────────────────
  const trainingData = [
    { daysAgo: 41, type: 'batting', duration: 90, rpe: 7, intensity: 'High', time: '16:00', focus: 'Powerplay boundary options' },
    { daysAgo: 40, type: 'gym', duration: 60, rpe: 7, intensity: 'Moderate', time: '10:00' },
    { daysAgo: 38, type: 'bowling', duration: 60, rpe: 6, intensity: 'Moderate', time: '17:00', focus: 'Yorker accuracy' },
    { daysAgo: 35, type: 'gym', duration: 75, rpe: 8, intensity: 'High', time: '09:00' },
    { daysAgo: 34, type: 'running', duration: 40, rpe: 6, intensity: 'Moderate', time: '07:00', distance: 6500, hr: 152 },
    { daysAgo: 33, type: 'batting', duration: 90, rpe: 8, intensity: 'High', time: '16:00', focus: 'Spin strike rotation' },
    { daysAgo: 28, type: 'gym', duration: 90, rpe: 9, intensity: 'Very High', time: '09:00' },
    { daysAgo: 27, type: 'batting', duration: 120, rpe: 8, intensity: 'High', time: '15:00' },
    { daysAgo: 26, type: 'conditioning', duration: 45, rpe: 8, intensity: 'High', time: '10:00', hr: 165 },
    { daysAgo: 24, type: 'bowling', duration: 90, rpe: 8, intensity: 'High', time: '16:00' },
    { daysAgo: 21, type: 'gym', duration: 90, rpe: 9, intensity: 'Very High', time: '09:00' },
    { daysAgo: 20, type: 'batting', duration: 120, rpe: 9, intensity: 'Very High', time: '15:00' },
    { daysAgo: 19, type: 'conditioning', duration: 60, rpe: 8, intensity: 'High', time: '10:00', hr: 168 },
    { daysAgo: 19, type: 'bowling', duration: 60, rpe: 7, intensity: 'High', time: '16:00' },
    { daysAgo: 14, type: 'mobility', duration: 30, rpe: 3, intensity: 'Low', time: '08:00' },
    { daysAgo: 13, type: 'gym', duration: 60, rpe: 6, intensity: 'Moderate', time: '10:00' },
    { daysAgo: 12, type: 'batting', duration: 75, rpe: 7, intensity: 'High', time: '16:00' },
    { daysAgo: 8, type: 'gym', duration: 75, rpe: 8, intensity: 'High', time: '09:00' },
    { daysAgo: 7, type: 'batting', duration: 90, rpe: 8, intensity: 'High', time: '15:00' },
    { daysAgo: 6, type: 'conditioning', duration: 45, rpe: 7, intensity: 'High', time: '10:00' },
    { daysAgo: 6, type: 'bowling', duration: 60, rpe: 7, intensity: 'Moderate', time: '16:00' },
    { daysAgo: 3, type: 'gym', duration: 60, rpe: 6, intensity: 'Moderate', time: '10:00' },
    { daysAgo: 2, type: 'batting', duration: 60, rpe: 5, intensity: 'Moderate', time: '16:00', notes: 'Light net session' },
  ];

  const insertSession = sqlite.prepare(
    `INSERT INTO activity_sessions (
      id, athlete_id, date, start_time, duration_minutes, activity_type, training_domain,
      intensity, rpe, notes, source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const insertSkill = sqlite.prepare(
    `INSERT INTO cricket_skill_training (
      id, session_id, athlete_id, goal_id, date, skill_type, drill_focus, duration_minutes, rpe,
      ball_type, pitch_type, match_environment, format, target_overs, notes,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const insertPhysical = sqlite.prepare(
    `INSERT INTO physical_training (
      id, session_id, athlete_id, goal_id, date, modality, duration_minutes, intensity, rpe,
      distance_meters, avg_heart_rate_bpm, notes,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );

  for (const t of trainingData) {
    const sid = uid();
    const sDate = daysAgo(t.daysAgo);
    const domain = getTrainingDomainForActivity(t.type);
    insertSession.run(
      sid, ATHLETE_ID, sDate, t.time, t.duration, t.type, domain,
      t.intensity, t.rpe, t.notes || null, 'manual', DATA_CLASS, 'active', nowIso, nowIso
    );
    if (domain === 'CRICKET_SKILL') {
      insertSkill.run(
        sid, sid, ATHLETE_ID, battingGoalId, sDate, t.type, t.focus || null, t.duration, t.rpe,
        'LEATHER', 'TURF', 'GROUND', 'T20', 20, t.notes || null,
        'manual', DATA_CLASS, 'active', nowIso, nowIso
      );
    } else {
      insertPhysical.run(
        sid, sid, ATHLETE_ID, bowlingGoalId, sDate, t.type, t.duration, t.intensity, t.rpe,
        t.distance ?? null, t.hr ?? null, t.notes || null,
        'manual', DATA_CLASS, 'active', nowIso, nowIso
      );
    }
  }
  console.log(`✓ ${trainingData.length} DEMO training sessions synced across domains 6 & 7`);

  // ─── 8. Sleep ──────────────────────────────────────────────────────────────
  const insertSleep = sqlite.prepare(
    `INSERT INTO sleep_records (
      id, athlete_id, date, duration_hours, quality, bedtime, wake_time,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  for (let i = 0; i < 42; i++) {
    let duration = randFloat(6.5, 8.5);
    let quality = rand(3, 5);
    if (i === 25 || i === 26) { duration = randFloat(5.0, 5.8); quality = rand(1, 2); }
    if (i === 18 || i === 19) { duration = randFloat(5.5, 6.2); quality = rand(2, 3); }
    if (i === 5 || i === 6) { duration = randFloat(5.8, 6.3); quality = rand(2, 3); }
    if (i === 39 || i === 40) { duration = randFloat(7.5, 8.5); quality = rand(4, 5); }

    const bedH = rand(22, 23);
    const bedM = rand(0, 59);
    const bedtime = `${bedH}:${String(bedM).padStart(2, '0')}`;
    const wakeH = bedH + Math.floor(duration);
    const wakeM = Math.round((duration % 1) * 60);
    const wakeTime = `${(wakeH % 24).toString().padStart(2, '0')}:${String(wakeM).padStart(2, '0')}`;
    insertSleep.run(uid(), ATHLETE_ID, daysAgo(i), duration, quality, bedtime, wakeTime, 'manual', DATA_CLASS, 'active', nowIso, nowIso);
  }
  console.log('✓ 42 DEMO sleep records created');

  // ─── 9. Recovery ───────────────────────────────────────────────────────────
  const insertRecovery = sqlite.prepare(
    `INSERT INTO recovery_records (
      id, athlete_id, date, energy, fatigue, soreness, stress,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  for (let i = 0; i < 42; i++) {
    let energy = rand(5, 8);
    let fatigue = rand(3, 6);
    let soreness = rand(2, 5);
    const stress = rand(2, 5);
    if (i >= 19 && i <= 22) { fatigue = rand(6, 9); soreness = rand(5, 8); energy = rand(3, 5); }
    if (i >= 5 && i <= 8) { fatigue = rand(5, 8); soreness = rand(4, 7); energy = rand(4, 6); }
    if (i >= 38 && i <= 41) { energy = rand(7, 9); fatigue = rand(2, 4); soreness = rand(1, 3); }
    if (i >= 12 && i <= 15) { energy = rand(6, 8); fatigue = rand(3, 5); soreness = rand(2, 4); }
    insertRecovery.run(uid(), ATHLETE_ID, daysAgo(i), energy, fatigue, soreness, stress, 'manual', DATA_CLASS, 'active', nowIso, nowIso);
  }
  console.log('✓ 42 DEMO recovery records created');

  // ─── 10. Nutrition ─────────────────────────────────────────────────────────
  const insertNutrition = sqlite.prepare(
    `INSERT INTO nutrition_records (
      id, athlete_id, date, meal_type, calories, protein_g, carbohydrates_g, fat_g, water_ml, notes,
      source, data_class, record_status, recorded_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  let nutritionCount = 0;
  for (let i = 0; i < 35; i++) {
    if (Math.random() < 0.15 && i > 5) continue;
    insertNutrition.run(
      uid(), ATHLETE_ID, daysAgo(i), 'daily_total', rand(1800, 2800), randFloat(80, 160), randFloat(200, 350),
      randFloat(50, 90), rand(1500, 3500), null, 'manual', DATA_CLASS, 'active', nowIso, nowIso
    );
    nutritionCount++;
  }
  console.log(`✓ ${nutritionCount} DEMO nutrition records created`);

  // ─── 12-14. Insights, Recommendations & Conversation History ───────────────
  const recentMatches = sqlite
    .prepare(`SELECT id, date FROM matches WHERE athlete_id = ? AND data_class = 'DEMO' ORDER BY date DESC LIMIT 3`)
    .all(ATHLETE_ID) as { id: string; date: string }[];

  if (recentMatches.length >= 3) {
    const m5DaysAgo = recentMatches[2];
    const insightLowId = uid();
    const evidenceLow = {
      type: 'performance_analysis',
      metric: 'batting_strike_rate',
      currentValue: 78.9,
      baseline: { mean: 121.3, median: 118.5, stdDev: 28.4, window: '28d', sampleCount: 5 },
      deviation: { absolute: -42.4, percent: -34.9, zScore: -1.49, classification: 'below' },
      factors: [
        { name: 'sleep_duration', label: 'Sleep Duration', current: 6.1, baselineMean: 7.4, deviationPercent: -17.6, deviationClass: 'below', dataAvailable: true },
        { name: 'training_load_7d', label: 'Training Load (7-day)', current: 1785, baselineMean: 1120, deviationPercent: 59.4, deviationClass: 'significantly_above', dataAvailable: true },
        { name: 'fatigue', label: 'Fatigue Level', current: 7, baselineMean: 4.8, deviationPercent: 45.8, deviationClass: 'above', dataAvailable: true },
        { name: 'recovery_score', label: 'Recovery Score', current: 42, baselineMean: 65, deviationPercent: -35.4, deviationClass: 'below', dataAvailable: true },
      ],
      comparableSessions: { total: 5, belowBaseline: 4, atBaseline: 1, aboveBaseline: 0, avgPerformance: 89.2 },
      correlations: [],
      missingData: [],
      generatedAt: nowIso,
    };

    sqlite
      .prepare(
        `INSERT INTO insights (
          id, athlete_id, date, category, title, explanation, confidence, evidence,
          match_id, goal_id, source, data_class, record_status, recorded_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        insightLowId, ATHLETE_ID, m5DaysAgo.date, 'batting',
        'Batting performance below personal baseline',
        'Your batting strike rate was 34.9% below your recent personal baseline. This session occurred alongside reduced sleep duration (6.1h vs 7.4h baseline), elevated 7-day training load (59.4% above baseline), and higher fatigue levels. Based on 5 comparable sessions.',
        'moderate', JSON.stringify(evidenceLow), m5DaysAgo.id, battingGoalId,
        'system', DATA_CLASS, 'active', nowIso, nowIso
      );

    const mLatest = recentMatches[0];
    const insightNormalId = uid();
    const evidenceNormal = {
      type: 'performance_analysis',
      metric: 'batting_strike_rate',
      currentValue: 126.9,
      baseline: { mean: 121.3, median: 118.5, stdDev: 28.4, window: '28d', sampleCount: 6 },
      deviation: { absolute: 5.6, percent: 4.6, zScore: 0.20, classification: 'within' },
      factors: [
        { name: 'sleep_duration', label: 'Sleep Duration', current: 7.6, baselineMean: 7.3, deviationPercent: 4.1, deviationClass: 'within', dataAvailable: true },
        { name: 'training_load_7d', label: 'Training Load (7-day)', current: 980, baselineMean: 1120, deviationPercent: -12.5, deviationClass: 'within', dataAvailable: true },
        { name: 'fatigue', label: 'Fatigue Level', current: 4, baselineMean: 4.8, deviationPercent: -16.7, deviationClass: 'within', dataAvailable: true },
      ],
      comparableSessions: { total: 6, belowBaseline: 1, atBaseline: 3, aboveBaseline: 2, avgPerformance: 115.5 },
      correlations: [],
      missingData: [],
      generatedAt: nowIso,
    };

    sqlite
      .prepare(
        `INSERT INTO insights (
          id, athlete_id, date, category, title, explanation, confidence, evidence,
          match_id, goal_id, source, data_class, record_status, recorded_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        insightNormalId, ATHLETE_ID, mLatest.date, 'batting',
        'Batting performance within baseline range',
        'Your batting strike rate of 126.9 was within your personal baseline range (mean: 121.3). Sleep, training load, and fatigue levels were all within normal ranges.',
        'moderate', JSON.stringify(evidenceNormal), mLatest.id, battingGoalId,
        'system', DATA_CLASS, 'active', nowIso, nowIso
      );

    sqlite
      .prepare(
        `INSERT INTO insights (
          id, athlete_id, date, category, title, explanation, confidence, evidence,
          goal_id, source, data_class, record_status, recorded_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        uid(), ATHLETE_ID, daysAgo(6), 'training',
        'Elevated training load this week',
        'Your 7-day training load was 59.4% above your 28-day baseline. Consider allowing adequate recovery before your next match.',
        'low',
        JSON.stringify({ type: 'training_alert', metric: 'training_load_7d', currentValue: 1785, baseline: { mean: 1120 }, deviation: { percent: 59.4 } }),
        bowlingGoalId, 'system', DATA_CLASS, 'active', nowIso, nowIso
      );

    const recId = uid();
    const dailyRecId = uid();
    const weeklyRecId = uid();

    const insertRec = sqlite.prepare(
      `INSERT INTO recommendations (
        id, athlete_id, match_id, insight_id, goal_id, date, recommendation_type, category, topic_key,
        headline, observation, summary, evidence_points, action_text, monitor_metric, confidence, confidence_score,
        model_used, feedback_status, status_history_json, source, data_class, record_status, recorded_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );

    insertRec.run(
      recId, ATHLETE_ID, m5DaysAgo.id, insightLowId, battingGoalId, m5DaysAgo.date, 'immediate', 'batting',
      'rec|immediate|demo|batting_sr|latest',
      'Prioritize pre-match sleep recovery',
      'Batting SR dropped 34.9% below your Leather · Ground · T20 baseline during elevated load and shorter sleep.',
      'Lower pre-match sleep and elevated 7-day load coincided with suppressed strike rate in compatible T20 innings.',
      JSON.stringify([
        'Sleep duration was 6.1h vs 7.4h personal baseline (-17.6%).',
        '7-day training load reached 1785 units vs 1120 baseline (+59.4%).',
      ]),
      'Reduce high-RPE conditioning volume 48 hours before Leather Ground T20 matches and target 7.5+ hours of sleep.',
      'batting_strike_rate',
      'moderate',
      68,
      'deterministic-rec-engine-v1',
      'new',
      JSON.stringify([{ fromStatus: null, toStatus: 'new', note: 'Event-driven analysis after match', changedAt: nowIso }]),
      'system',
      DATA_CLASS,
      'active',
      nowIso,
      nowIso
    );

    insertRec.run(
      dailyRecId, ATHLETE_ID, null, null, sleepGoalId, daysAgo(0), 'daily', 'sleep_recovery',
      'rec|daily|demo|sleep_consistency',
      'Daily Focus: Protect Sleep Window & Check Wellness Completeness',
      'Recent sleep averaged 7.4h with 100% check-in adherence over the past 5 days alongside moderate gym load.',
      'Maintaining restorative 7.5h+ sleep aligns with higher pre-match energy ratings and steadier training RPE.',
      JSON.stringify([
        'Sleep duration averaged 7.4h across recent logs vs 7.8h goal target.',
        'Previous-day elevated RPE (>7) preceded higher next-day fatigue logs.',
      ]),
      'Lock a consistent bedtime routine to lift nightly average toward your 7.8h sleep target and log morning readiness.',
      'sleep_duration_hours',
      'moderate',
      72,
      'deterministic-rec-engine-v1',
      'new',
      JSON.stringify([{ fromStatus: null, toStatus: 'new', note: 'Generated by daily scheduler', changedAt: nowIso }]),
      'system',
      DATA_CLASS,
      'active',
      nowIso,
      nowIso
    );

    insertRec.run(
      weeklyRecId, ATHLETE_ID, mLatest.id, insightNormalId, battingGoalId, daysAgo(0), 'weekly', 'cricket_performance',
      'rec|weekly|demo|cricket_trend',
      'Weekly Trend: Consolidate Leather Ground T20 Strike Rate Rebound',
      'Your latest Leather Ground T20 batting strike rate rebounded to 126.9 as acute sleep and fatigue normalized.',
      'Weekly comparison shows improved batting tempo alongside steadier 7-day physical workload across 6 compatible T20 innings.',
      JSON.stringify([
        'Latest T20 innings SR 126.9 vs 28d baseline 121.3 (+4.6%, n=6 compatible Leather Ground T20).',
        'Weekly conditioning workload stabilized near 980 AU after tapering from 1785 AU.',
      ]),
      'Keep pre-match net volume crisp and track boundary frequency in your next Leather Ground T20 match.',
      'batting_strike_rate',
      'high',
      81,
      'deterministic-rec-engine-v1',
      'new',
      JSON.stringify([{ fromStatus: null, toStatus: 'new', note: 'Generated by weekly synthesis', changedAt: nowIso }]),
      'system',
      DATA_CLASS,
      'active',
      nowIso,
      nowIso
    );

    // Seed persistent intelligence jobs & schedules for Event, Daily, Weekly triggers
    const insertJob = sqlite.prepare(
      `INSERT INTO intelligence_jobs (
        id, athlete_id, data_class, trigger_type, event_name, target_domain, target_entity_id,
        period_key, dedupe_key, status, attempt_count, max_attempts, payload_json, result_summary_json,
        insight_id, recommendation_id, scheduled_for, started_at, completed_at, duration_ms, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    const evJobId = uid();
    const dailyJobId = uid();
    const weeklyJobId = uid();

    insertJob.run(
      evJobId, ATHLETE_ID, DATA_CLASS, 'EVENT', 'match.created', 'cricket', m5DaysAgo.id,
      m5DaysAgo.date, `EVENT|${ATHLETE_ID}|DEMO|cricket|${m5DaysAgo.id}`, 'completed', 1, 3,
      JSON.stringify({ eventName: 'match.created', entityId: m5DaysAgo.id }),
      JSON.stringify({ scopeMode: 'targeted_record_only', confidence: 'moderate', score: 68 }),
      insightLowId, recId, nowIso, nowIso, nowIso, 42, nowIso, nowIso
    );
    insertJob.run(
      dailyJobId, ATHLETE_ID, DATA_CLASS, 'DAILY', null, 'daily_summary', null,
      daysAgo(0), `DAILY|${ATHLETE_ID}|DEMO|${daysAgo(0)}`, 'completed', 1, 3,
      JSON.stringify({ referenceDate: daysAgo(0) }),
      JSON.stringify({ domainsReviewed: ['cricket', 'athletic', 'sleep', 'recovery', 'nutrition'], confidence: 'moderate' }),
      null, dailyRecId, nowIso, nowIso, nowIso, 65, nowIso, nowIso
    );
    insertJob.run(
      weeklyJobId, ATHLETE_ID, DATA_CLASS, 'WEEKLY', null, 'weekly_summary', null,
      daysAgo(0).slice(0, 7) + '-W', `WEEKLY|${ATHLETE_ID}|DEMO|CURRENT`, 'completed', 1, 3,
      JSON.stringify({ referenceDate: daysAgo(0) }),
      JSON.stringify({ weekOverWeek: true, cricketCohorts: 2, confidence: 'high' }),
      insightNormalId, weeklyRecId, nowIso, nowIso, nowIso, 88, nowIso, nowIso
    );

    const insertSched = sqlite.prepare(
      `INSERT INTO intelligence_schedules (
        id, athlete_id, trigger_type, cron_expression, enabled, last_run_at, last_run_period_key,
        next_due_at, last_job_id, data_class, record_status, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    );
    insertSched.run(
      uid(), ATHLETE_ID, 'DAILY', '0 6 * * *', 1, nowIso, daysAgo(0), daysAgo(-1), dailyJobId, DATA_CLASS, 'active', nowIso, nowIso
    );
    insertSched.run(
      uid(), ATHLETE_ID, 'WEEKLY', '0 7 * * 1', 1, nowIso, daysAgo(0).slice(0, 7) + '-W', daysAgo(-7), weeklyJobId, DATA_CLASS, 'active', nowIso, nowIso
    );

    const convSessionId = uid();
    sqlite
      .prepare(
        `INSERT INTO conversation_sessions (
          id, athlete_id, match_id, goal_id, date, title, model_used,
          source, data_class, record_status, recorded_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        convSessionId, ATHLETE_ID, m5DaysAgo.id, battingGoalId, m5DaysAgo.date,
        'Why did my T20 strike rate drop last week?', 'openai/gpt-oss-120b',
        'system', DATA_CLASS, 'active', nowIso, nowIso
      );

    sqlite
      .prepare(
        `INSERT INTO conversation_messages (
          id, session_id, athlete_id, match_id, insight_id, recommendation_id, date, role, content,
          sequence_number, model_used, source, data_class, record_status, recorded_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        uid(), convSessionId, ATHLETE_ID, m5DaysAgo.id, insightLowId, null, m5DaysAgo.date, 'user',
        'Why do you think my T20 batting strike rate dropped against Eagles XI?',
        1, null, 'manual', DATA_CLASS, 'active', nowIso, nowIso
      );

    sqlite
      .prepare(
        `INSERT INTO conversation_messages (
          id, session_id, athlete_id, match_id, insight_id, recommendation_id, date, role, content,
          sequence_number, model_used, source, data_class, record_status, recorded_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      )
      .run(
        uid(), convSessionId, ATHLETE_ID, m5DaysAgo.id, insightLowId, recId, m5DaysAgo.date, 'assistant',
        'In your Leather · Ground · T20 context (based on 5 comparable matches), your strike rate of 78.9 was 34.9% below your 121.3 baseline alongside 6.1h sleep (-17.6%) and 1,785 7-day load (+59.4%). This is based on your personal historical data within this cricket context, not a medical or causal conclusion.',
        2, 'openai/gpt-oss-120b', 'groq', DATA_CLASS, 'active', nowIso, nowIso
      );
  }
  console.log('✓ DEMO insights, recommendations, and conversation history created');
});

seedTx();
console.log('\n✅ Isolated 14-domain DEMO seed complete (REAL, TEST, and UNKNOWN records untouched).');
