import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initializeDatabase } from '@/lib/db/init';
import { auditDataQuality, checkIncomingDuplicate } from '@/lib/data-quality/service';

function setupInMemoryDb(): Database.Database {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  initializeDatabase(sqlite);

  const now = '2026-04-10T08:00:00.000Z';
  sqlite
    .prepare(
      `INSERT INTO athletes (id, data_class, source, record_status, recorded_at, updated_at, name, playing_role)
       VALUES (?, 'REAL', 'manual', 'active', ?, ?, ?, ?)`
    )
    .run('ath-real', now, now, 'Test Athlete', 'All-rounder');

  sqlite
    .prepare(
      `INSERT INTO athletes (id, data_class, source, record_status, recorded_at, updated_at, name)
       VALUES (?, 'DEMO', 'manual', 'active', ?, ?, ?)`
    )
    .run('ath-demo', now, now, 'Demo Athlete');

  return sqlite;
}

describe('Duplicate Detection & Classification Isolation', () => {
  let sqlite: Database.Database;

  beforeEach(() => {
    sqlite = setupInMemoryDb();
    const now = '2026-04-10T09:00:00.000Z';

    sqlite
      .prepare(
        `INSERT INTO sleep_records (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, duration_hours, quality)
         VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?)`
      )
      .run('slp-1', 'ath-real', now, now, '2026-04-10', 7.5, 4);

    sqlite
      .prepare(
        `INSERT INTO recovery_records (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, energy, fatigue, soreness, stress)
         VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('rec-1', 'ath-real', now, now, '2026-04-10', 8, 3, 2, 2);

    sqlite
      .prepare(
        `INSERT INTO nutrition_records (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, meal_type, calories)
         VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?)`
      )
      .run('nut-1', 'ath-real', now, now, '2026-04-10', 'daily_total', 2300);

    sqlite
      .prepare(
        `INSERT INTO activity_sessions (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, start_time, activity_type, duration_minutes, rpe)
         VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('trn-1', 'ath-real', now, now, '2026-04-10', '07:00', 'batting', 60, 7);

    sqlite
      .prepare(
        `INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, match_overs, ball_type, pitch_type, match_environment, venue, result)
         VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('mat-1', 'ath-real', now, now, '2026-04-10', 'Strikers CC', 'T20', 20, 'LEATHER', 'TURF', 'GROUND', 'Oval', 'WON');
  });

  it('detects duplicate incoming records while allowing valid self-edits and distinct entries', () => {
    const dupSleep = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', { type: 'sleep', date: '2026-04-10' });
    assert.equal(dupSleep.isDuplicate, true);

    const selfEditSleep = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', { type: 'sleep', date: '2026-04-10', excludeId: 'slp-1' });
    assert.equal(selfEditSleep.isDuplicate, false);

    // Same date under DEMO does not collide with REAL
    const demoSleep = checkIncomingDuplicate(sqlite, 'ath-demo', 'DEMO', { type: 'sleep', date: '2026-04-10' });
    assert.equal(demoSleep.isDuplicate, false);

    const dupRec = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', { type: 'recovery', date: '2026-04-10' });
    assert.equal(dupRec.isDuplicate, true);

    const dupNut = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', { type: 'nutrition', date: '2026-04-10', mealType: 'daily_total' });
    assert.equal(dupNut.isDuplicate, true);
    const distinctMeal = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', { type: 'nutrition', date: '2026-04-10', mealType: 'pre_match' });
    assert.equal(distinctMeal.isDuplicate, false);

    const dupTrain = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', {
      type: 'training',
      date: '2026-04-10',
      activityType: 'batting',
      durationMinutes: 60,
      startTime: '07:00',
      rpe: 7,
    });
    assert.equal(dupTrain.isDuplicate, true);

    const distinctTrain = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', {
      type: 'training',
      date: '2026-04-10',
      activityType: 'conditioning',
      durationMinutes: 45,
      startTime: '17:30',
      rpe: 8,
    });
    assert.equal(distinctTrain.isDuplicate, false);

    const dupMatch = checkIncomingDuplicate(sqlite, 'ath-real', 'REAL', {
      type: 'match',
      date: '2026-04-10',
      opponent: 'strikers cc', // Case-insensitive check
      format: 'T20',
      matchOvers: 20,
    });
    assert.equal(dupMatch.isDuplicate, true);
  });
});

describe('Data Quality & Domain Completeness Audit (Non-Destructive)', () => {
  it('audits completeness, duplicates, incomplete sessions, sources, and preserves all records', () => {
    const sqlite = setupInMemoryDb();
    const now = '2026-04-10T10:00:00.000Z';

    // Insert 2 matches (one with missing context, one complete; also intentionally insert a duplicate sleep row)
    sqlite
      .prepare(
        `INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, match_overs, ball_type, pitch_type, match_environment, venue, result, energy_rating, fatigue_rating)
         VALUES (?, ?, 'REAL', 'cricheroes', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('m1', 'ath-real', now, now, '2026-04-08', 'Lions CC', 'T20', 20, 'LEATHER', 'TURF', 'GROUND', 'Arena A', 'WON', 8, 4);

    sqlite
      .prepare(
        `INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, venue, result)
         VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('m2', 'ath-real', now, now, '2026-04-09', 'Tigers CC', 'T20', 'Arena B', 'LOST');

    // Phantom 0 (0) Not Out batting record (legacy/incomplete innings)
    sqlite
      .prepare(
        `INSERT INTO batting_performances (id, athlete_id, match_id, data_class, source, record_status, recorded_at, updated_at, date, runs, balls, dismissal)
         VALUES (?, ?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?)`
      )
      .run('bat-incomplete', 'ath-real', 'm2', now, now, '2026-04-09', 0, 0, 'Not Out');

    // Physical training session missing RPE -> incomplete for training load
    sqlite
      .prepare(
        `INSERT INTO physical_training (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, modality, duration_minutes, intensity, rpe)
         VALUES (?, ?, 'REAL', 'strava', 'active', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('phys-1', 'ath-real', now, now, '2026-04-09', 'running', 45, null, null);

    // Pre-existing duplicate sleep records on same date
    sqlite
      .prepare(
        `INSERT INTO sleep_records (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, duration_hours, quality, bedtime, wake_time)
         VALUES (?, ?, 'REAL', 'apple_health', 'active', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('s1', 'ath-real', now, now, '2026-04-09', 7.5, null, null, null);
    sqlite
      .prepare(
        `INSERT INTO sleep_records (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, duration_hours, quality, bedtime, wake_time)
         VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('s2', 'ath-real', now, now, '2026-04-09', 7.8, 4, '23:00', '06:48');

    // Demo match to verify classificationBreakdown counts all records without mixing them
    sqlite
      .prepare(
        `INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, ball_type, pitch_type, match_environment, venue, result)
         VALUES (?, ?, 'DEMO', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('m-demo', 'ath-demo', now, now, '2026-04-09', 'Demo XI', 'T20', 'LEATHER', 'TURF', 'GROUND', 'Demo Ground', 'WON');

    const beforeSleepCount = (sqlite.prepare(`SELECT COUNT(*) as c FROM sleep_records`).get() as { c: number }).c;
    const report = auditDataQuality(sqlite, 'ath-real', 'REAL');
    const afterSleepCount = (sqlite.prepare(`SELECT COUNT(*) as c FROM sleep_records`).get() as { c: number }).c;

    // Non-destructive audit check
    assert.equal(beforeSleepCount, 2);
    assert.equal(afterSleepCount, 2);

    // All 12 analytical domains represented
    assert.equal(report.domainCompleteness.length, 12);
    const matchDomain = report.domainCompleteness.find(d => d.domain === 'matches')!;
    assert.equal(matchDomain.recordCount, 2);
    assert.equal(matchDomain.completeRecords, 1);
    assert.equal(matchDomain.completenessPercent, 50);

    const physDomain = report.domainCompleteness.find(d => d.domain === 'physical_training')!;
    assert.equal(physDomain.recordCount, 1);
    assert.equal(physDomain.completeRecords, 0);
    assert.equal(physDomain.completenessPercent, 0);

    // Duplicates detected
    assert.ok(report.duplicates.some(d => d.table === 'sleep_records' && d.count === 2));

    // Incomplete sessions detected (missing match context, unrated training session, 0(0) Not Out batting)
    assert.ok(report.incompleteSessions.some(i => i.table === 'matches' && i.recordId === 'm2'));
    assert.ok(report.incompleteSessions.some(i => i.table === 'physical_training' && i.recordId === 'phys-1'));
    assert.ok(report.incompleteSessions.some(i => i.table === 'batting_performances' && i.recordId === 'bat-incomplete'));

    // Missing measurements detected (e.g. apple_health sleep missing quality/bedtime/wake_time)
    assert.ok(
      report.missingMeasurements.some(m => m.table === 'sleep_records' && m.missingFields.includes('quality'))
    );

    // Data sources & classification tracking
    assert.equal(report.sourceBreakdown.cricheroes, 1);
    assert.equal(report.sourceBreakdown.strava, 1);
    assert.equal(report.sourceBreakdown.apple_health, 1);
    assert.equal(report.classificationBreakdown.REAL, 2);
    assert.equal(report.classificationBreakdown.DEMO, 1);
  });
});
