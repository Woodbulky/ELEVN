import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { closeDbConnection, getDb, schema } from '@/lib/db';
import { initializeDatabase } from '@/lib/db/init';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { registerUserAccount } from '@/lib/auth/service';
import {
  acquireRestoreLock,
  applyBackupRetentionPolicy,
  buildAthleteExportBundle,
  buildAthleteExportCsv,
  createVerifiedBackup,
  readBackupManifest,
  readMigrationHistory,
  releaseRestoreLock,
  resolveBackupDir,
  restoreDatabaseFromBackup,
  runProtectedMigration,
  runProtectedMigrationSync,
  verifyManifestBackupById,
  verifySqliteBackupFile,
  writeBackupManifest,
} from '@/services/backup';
import { GET as exportGet } from '@/app/api/export/route';
import { GET as adminBackupsGet, POST as adminBackupsPost } from '@/app/api/admin/backups/route';
import { GET as adminDownloadGet } from '@/app/api/admin/backups/[id]/download/route';

function makeTempWorkspace(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  const dbPath = path.join(dir, 'test-elevn.db');
  const backupDir = path.join(dir, 'backups');
  return {
    dir,
    dbPath,
    backupDir,
    cleanup() {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup
      }
    },
  };
}

function seedSyntheticDb(dbPath: string, athleteName = 'Synthetic Admin Athlete') {
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  const nowIso = '2026-06-01T10:00:00.000Z';

  db.insert(schema.athletes)
    .values({
      id: 'athlete-primary',
      name: athleteName,
      playingRole: 'All-rounder',
      dataClass: 'REAL',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.matches)
    .values({
      id: 'match-syn-1',
      athleteId: 'athlete-primary',
      date: '2026-05-25',
      ownTeamName: 'Elevn Strikers',
      opponent: 'City Titans',
      format: 'T20',
      result: 'WON',
      ballType: 'LEATHER',
      matchEnvironment: 'GROUND',
      pitchType: 'TURF',
      matchOvers: 20,
      source: 'manual',
      dataClass: 'REAL',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.battingPerformances)
    .values({
      id: 'bat-syn-1',
      matchId: 'match-syn-1',
      athleteId: 'athlete-primary',
      date: '2026-05-25',
      runs: 54,
      balls: 36,
      fours: 6,
      sixes: 2,
      dismissal: 'Caught',
      source: 'manual',
      dataClass: 'REAL',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.activitySessions)
    .values({
      id: 'sess-syn-1',
      athleteId: 'athlete-primary',
      date: '2026-05-26',
      activityType: 'gym',
      trainingDomain: 'PHYSICAL',
      durationMinutes: 55,
      intensity: 'High',
      rpe: 8,
      source: 'manual',
      dataClass: 'REAL',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.sleepRecords)
    .values({
      id: 'sleep-syn-1',
      athleteId: 'athlete-primary',
      date: '2026-05-26',
      durationHours: 8.1,
      quality: 5,
      source: 'manual',
      dataClass: 'REAL',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.recoveryRecords)
    .values({
      id: 'rec-syn-1',
      athleteId: 'athlete-primary',
      date: '2026-05-26',
      energy: 8,
      fatigue: 3,
      soreness: 3,
      stress: 2,
      source: 'manual',
      dataClass: 'REAL',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.nutritionRecords)
    .values({
      id: 'nut-syn-1',
      athleteId: 'athlete-primary',
      date: '2026-05-26',
      mealType: 'dinner',
      calories: 720,
      proteinG: 45,
      carbohydratesG: 75,
      fatG: 20,
      waterMl: 950,
      source: 'manual',
      dataClass: 'REAL',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.athleteGoals)
    .values({
      id: 'goal-syn-1',
      athleteId: 'athlete-primary',
      date: '2026-05-20',
      startDate: '2026-05-20',
      domain: 'batting',
      category: 'batting',
      title: 'Maintain 140+ T20 Strike Rate',
      targetMetric: 'batting_strike_rate',
      targetValue: 140,
      unit: 'SR',
      targetDate: '2026-08-01',
      goalStatus: 'active',
      progressStatus: 'in_progress',
      source: 'manual',
      dataClass: 'REAL',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  sqlite.close();
}

describe('Prompt 22 Data Protection, WAL Backup, Retention, Restoration & Export', () => {
  it('1 & 2. creates verified WAL-safe backups, checks integrity, detects corruption, and keeps secrets out of metadata', async () => {
    const env = makeTempWorkspace('p22-create');
    try {
      seedSyntheticDb(env.dbPath);

      const outcome = await createVerifiedBackup({
        category: 'manual',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
      });

      assert.equal(outcome.ok, true);
      assert.ok(outcome.filePath && fs.existsSync(outcome.filePath));
      assert.equal(outcome.entry.status, 'verified');
      assert.equal(outcome.entry.integrityCheckResult, 'ok');
      assert.equal(outcome.entry.schemaCompatible, true);
      assert.ok(outcome.entry.byteSize > 0);
      assert.ok(outcome.entry.sha256Checksum);

      // Verify manifest contains zero secrets
      const manifestRaw = fs.readFileSync(path.join(env.backupDir, 'backup-manifest.json'), 'utf8');
      assert.equal(manifestRaw.toLowerCase().includes('passwordhash'), false);
      assert.equal(manifestRaw.includes('GROQ_API_KEY'), false);

      // Verify valid backup succeeds
      const reverifyOk = verifyManifestBackupById(outcome.entry.id, { backupDir: env.backupDir });
      assert.equal(reverifyOk.ok, true);

      // Tampering backup file causes verification failure & marks corrupted
      fs.writeFileSync(outcome.filePath!, 'CORRUPTED_BYTES', 'utf8');
      const reverifyBad = verifyManifestBackupById(outcome.entry.id, { backupDir: env.backupDir });
      assert.equal(reverifyBad.ok, false);
      assert.equal(reverifyBad.entry?.status, 'corrupted');
    } finally {
      env.cleanup();
    }
  });

  it('3, 4 & 10. safely restores verified backups in isolated DBs, rejects invalid backups, and auto-rolls back on post-swap failure', async () => {
    const env = makeTempWorkspace('p22-restore');
    try {
      seedSyntheticDb(env.dbPath, 'Original Athlete State A');

      const backupA = await createVerifiedBackup({
        category: 'manual',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
      });
      assert.equal(backupA.ok, true);

      // Mutate live DB to State B (simulating accidental data loss / unwanted update)
      const liveMutate = new Database(env.dbPath);
      liveMutate.prepare("UPDATE athletes SET name = 'Mutated Athlete State B' WHERE id = 'athlete-primary'").run();
      liveMutate.prepare("DELETE FROM batting_performances WHERE id = 'bat-syn-1'").run();
      liveMutate.prepare("DELETE FROM matches WHERE id = 'match-syn-1'").run();
      liveMutate.close();

      // Reject restoring missing/invalid backup without touching State B
      const missingRes = await restoreDatabaseFromBackup({
        backupId: 'nonexistent-backup',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
      });
      assert.equal(missingRes.ok, false);

      // Verify corrupted backup cannot restore & leaves State B untouched
      const badBackup = await createVerifiedBackup({
        category: 'manual',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
      });
      assert.equal(badBackup.ok, true);
      fs.writeFileSync(badBackup.filePath!, 'INVALID_SQLITE', 'utf8');
      const invalidRes = await restoreDatabaseFromBackup({
        backupId: badBackup.entry.id,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
      });
      assert.equal(invalidRes.ok, false);

      const checkStillB = new Database(env.dbPath, { readonly: true });
      assert.equal(
        (checkStillB.prepare("SELECT name FROM athletes WHERE id = 'athlete-primary'").get() as { name: string }).name,
        'Mutated Athlete State B'
      );
      checkStillB.close();

      // Simulate post-swap error -> automatic rollback must preserve State B cleanly!
      const failedSwapRes = await restoreDatabaseFromBackup({
        backupId: backupA.entry.id,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        simulatePostSwapFailure: true,
      });
      assert.equal(failedSwapRes.ok, false);
      assert.equal(failedSwapRes.rolledBack, true);
      assert.equal(failedSwapRes.rollbackSucceeded, true);

      const verifyRollbackB = new Database(env.dbPath, { readonly: true });
      assert.equal(
        (verifyRollbackB.prepare("SELECT name FROM athletes WHERE id = 'athlete-primary'").get() as { name: string }).name,
        'Mutated Athlete State B'
      );
      verifyRollbackB.close();

      // Perform clean restore back to State A
      const restored = await restoreDatabaseFromBackup({
        backupId: backupA.entry.id,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
      });
      assert.equal(restored.ok, true);
      assert.equal(restored.integrityCheck, 'ok');
      assert.equal(restored.foreignKeyViolations, 0);
      assert.ok(restored.preRestoreBackupId);
      assert.equal(restored.matchCount, 1);

      const checkRestoredA = new Database(env.dbPath, { readonly: true });
      assert.equal(
        (checkRestoredA.prepare("SELECT name FROM athletes WHERE id = 'athlete-primary'").get() as { name: string }).name,
        'Original Athlete State A'
      );
      assert.equal((checkRestoredA.prepare('SELECT count(*) as c FROM batting_performances').get() as { c: number }).c, 1);
      checkRestoredA.close();
    } finally {
      env.cleanup();
    }
  });

  it('5. applies configurable GFS retention policy, never deletes last valid backup or active restore', () => {
    const env = makeTempWorkspace('p22-retention');
    try {
      fs.mkdirSync(env.backupDir, { recursive: true });
      const now = new Date('2026-12-08T12:00:00.000Z');

      const entries = [
        { id: 'b-today', daysAgo: 0, cat: 'daily' as const },
        { id: 'b-day-5', daysAgo: 5, cat: 'daily' as const },
        { id: 'b-old-w1-a', daysAgo: 25, cat: 'daily' as const },
        { id: 'b-old-w1-b', daysAgo: 26, cat: 'daily' as const }, // older duplicate in same week -> pruned
        { id: 'b-ancient', daysAgo: 320, cat: 'daily' as const }, // older than 6m -> pruned unless active restore
      ].map((spec) => {
        const dt = new Date(now.getTime() - spec.daysAgo * 86_400_000).toISOString();
        const filename = `${spec.id}.db`;
        fs.writeFileSync(path.join(env.backupDir, filename), 'stub', 'utf8');
        return {
          id: spec.id,
          filename,
          category: spec.cat,
          databaseId: 'elevn-test',
          createdAt: dt,
          byteSize: 4,
          sha256Checksum: 'stub',
          integrityCheckResult: 'ok',
          tableCount: 20,
          schemaCompatible: true,
          status: 'verified' as const,
        };
      });

      writeBackupManifest(env.backupDir, {
        manifestVersion: 1,
        databaseId: 'elevn-test',
        updatedAt: now.toISOString(),
        backups: entries,
      });

      // Lock b-ancient via active restore lock -> must be skipped!
      acquireRestoreLock(env.backupDir, 'b-ancient');
      const report = applyBackupRetentionPolicy({ backupDir: env.backupDir, now });
      releaseRestoreLock(env.backupDir);

      assert.ok(report.actions.some((a) => a.backupId === 'b-ancient' && a.action === 'skipped_active_restore'));
      assert.ok(fs.existsSync(path.join(env.backupDir, 'b-ancient.db')));

      // Now prune without lock: b-ancient & b-old-w1-b should be pruned cleanly
      const reportUnlocked = applyBackupRetentionPolicy({ backupDir: env.backupDir, now });
      assert.equal(reportUnlocked.deletedCount >= 1, true);
      assert.equal(fs.existsSync(path.join(env.backupDir, 'b-today.db')), true);
      assert.equal(fs.existsSync(path.join(env.backupDir, 'b-ancient.db')), false);

      // Protect sole remaining valid backup even if far older than monthly limit
      const soloEnv = makeTempWorkspace('p22-solo');
      try {
        fs.mkdirSync(soloEnv.backupDir, { recursive: true });
        fs.writeFileSync(path.join(soloEnv.backupDir, 'only.db'), 'only', 'utf8');
        writeBackupManifest(soloEnv.backupDir, {
          manifestVersion: 1,
          databaseId: 'elevn-solo',
          updatedAt: now.toISOString(),
          backups: [
            {
              id: 'only-valid',
              filename: 'only.db',
              category: 'daily',
              databaseId: 'elevn-solo',
              createdAt: '2024-01-01T00:00:00.000Z',
              byteSize: 4,
              sha256Checksum: 'only',
              integrityCheckResult: 'ok',
              tableCount: 20,
              schemaCompatible: true,
              status: 'verified',
            },
          ],
        });
        const soloReport = applyBackupRetentionPolicy({ backupDir: soloEnv.backupDir, now });
        assert.equal(soloReport.deletedCount, 0);
        assert.equal(soloReport.keptCount, 1);
        assert.ok(fs.existsSync(path.join(soloEnv.backupDir, 'only.db')));
      } finally {
        soloEnv.cleanup();
      }
    } finally {
      env.cleanup();
    }
  });

  it('6 & 7. captures consistent backups during active WAL activity and reports failures clearly', async () => {
    const env = makeTempWorkspace('p22-wal-fail');
    try {
      seedSyntheticDb(env.dbPath);

      // Concurrent WAL writes while online .backup() runs
      const liveWriter = new Database(env.dbPath);
      liveWriter.pragma('journal_mode = WAL');
      const nowIso = '2026-06-02T10:00:00.000Z';
      liveWriter
        .prepare(
          `INSERT INTO sleep_records (id, athlete_id, date, duration_hours, source, data_class, record_status, recorded_at, updated_at)
           VALUES ('sleep-wal-active', 'athlete-primary', '2026-05-27', 7.9, 'manual', 'REAL', 'active', ?, ?)`
        )
        .run(nowIso, nowIso);

      const concurrentBackup = await createVerifiedBackup({
        category: 'manual',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        sourceSqlite: liveWriter,
      });
      liveWriter.close();

      assert.equal(concurrentBackup.ok, true);
      const checkSnap = verifySqliteBackupFile(concurrentBackup.filePath!, concurrentBackup.entry.sha256Checksum);
      assert.equal(checkSnap.ok, true);

      // Ensure committed WAL row landed inside backup
      const snapDb = new Database(concurrentBackup.filePath!, { readonly: true });
      assert.equal(
        (snapDb.prepare("SELECT count(*) as c FROM sleep_records WHERE id = 'sleep-wal-active'").get() as { c: number }).c,
        1
      );
      snapDb.close();

      // Failure modes cleanly clean up staging files and report error
      const lowSpaceFail = await createVerifiedBackup({
        category: 'manual',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        minFreeBytesOverride: Number.MAX_SAFE_INTEGER,
      });
      assert.equal(lowSpaceFail.ok, false);
      assert.match(lowSpaceFail.error || '', /disk space/i);

      const corruptFail = await createVerifiedBackup({
        category: 'manual',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        simulateCorruptionAfterWrite: true,
      });
      assert.equal(corruptFail.ok, false);

      const interruptedFail = await createVerifiedBackup({
        category: 'manual',
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        simulateInterruption: true,
      });
      assert.equal(interruptedFail.ok, false);

      // No leftover .staging-*.tmp artifacts
      const leftover = fs.readdirSync(env.backupDir).filter((f) => f.startsWith('.staging-'));
      assert.equal(leftover.length, 0);

      // Blocking unsafe public directory configuration
      assert.throws(() => resolveBackupDir(path.join(process.cwd(), 'src', 'bad-backups')));
      assert.throws(() => resolveBackupDir(path.join(process.cwd(), 'public', 'backups')));
    } finally {
      env.cleanup();
    }
  });

  it('8. protects admin backup APIs vs athlete exports, isolates multi-user exports, and preserves relational data in JSON & CSV', async () => {
    const env = makeTempWorkspace('p22-api-export');
    const prevDb = process.env.ELEVN_DB_PATH;
    const prevBk = process.env.ELEVN_BACKUP_DIR;
    const prevRl = process.env.ELEVN_RATE_LIMIT_STORE;
    process.env.ELEVN_DB_PATH = env.dbPath;
    process.env.ELEVN_BACKUP_DIR = env.backupDir;
    process.env.ELEVN_RATE_LIMIT_STORE = path.join(env.dir, 'rl.json');
    closeDbConnection();

    try {
      seedSyntheticDb(env.dbPath, 'Admin Athlete 1');
      const db = getDb();
      const sqlite = new Database(env.dbPath);
      sqlite.close();

      // User 1 claims athlete-primary -> becomes admin
      const u1 = registerUserAccount({
        name: 'Admin User',
        email: 'admin@elevn.local',
        password: 'Password123',
      });
      assert.equal(u1.ok, true);
      if (!u1.ok) return;
      assert.equal(u1.user.role, 'admin');

      // User 2 registers -> stays 'athlete' with isolated empty athleteId
      const u2 = registerUserAccount({
        name: 'Athlete User 2',
        email: 'user2@elevn.local',
        password: 'Password456',
      });
      assert.equal(u2.ok, true);
      if (!u2.ok) return;
      assert.equal(u2.user.role, 'athlete');

      const u1Cookie = `${SESSION_COOKIE_NAME}=${u1.cookieValue}`;
      const u2Cookie = `${SESSION_COOKIE_NAME}=${u2.cookieValue}`;

      // Unauthenticated export & backup admin blocked (401)
      assert.equal((await exportGet(new NextRequest('http://127.0.0.1:3000/api/export?format=json'))).status, 401);
      assert.equal((await adminBackupsGet(new NextRequest('http://127.0.0.1:3000/api/admin/backups'))).status, 401);

      // Non-admin Athlete 2 blocked from full-DB admin routes (403)
      assert.equal(
        (await adminBackupsGet(new NextRequest('http://127.0.0.1:3000/api/admin/backups', { headers: { cookie: u2Cookie } }))).status,
        403
      );
      assert.equal(
        (
          await adminBackupsPost(
            new NextRequest('http://127.0.0.1:3000/api/admin/backups', {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                cookie: u2Cookie,
                host: '127.0.0.1:3000',
                origin: 'http://127.0.0.1:3000',
              },
              body: JSON.stringify({ action: 'create' }),
            })
          )
        ).status,
        403
      );

      // Admin 1 creates, lists, verifies & downloads SQLite backup cleanly
      const createRes = await adminBackupsPost(
        new NextRequest('http://127.0.0.1:3000/api/admin/backups', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: u1Cookie,
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ action: 'create' }),
        })
      );
      assert.equal(createRes.status, 201);
      const createdJson = await createRes.json();
      const backupId = createdJson.entry.id as string;

      const listRes = await adminBackupsGet(
        new NextRequest('http://127.0.0.1:3000/api/admin/backups', { headers: { cookie: u1Cookie } })
      );
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as { backups: Array<{ id: string }> };
      assert.ok(listJson.backups.some((b) => b.id === backupId));

      const dlRes = await adminDownloadGet(
        new NextRequest(`http://127.0.0.1:3000/api/admin/backups/${backupId}/download`, {
          headers: { cookie: u1Cookie },
        }),
        { params: Promise.resolve({ id: backupId }) }
      );
      assert.equal(dlRes.status, 200);
      assert.equal(dlRes.headers.get('content-type'), 'application/x-sqlite3');

      // Per-athlete JSON & CSV export for User 1 contains full relational dataset & units, zero secrets
      const jsonExportRes = await exportGet(
        new NextRequest('http://127.0.0.1:3000/api/export?format=json&env=real', {
          headers: { cookie: u1Cookie },
        })
      );
      assert.equal(jsonExportRes.status, 200);
      assert.equal(jsonExportRes.headers.get('x-export-scope'), 'athlete-records-only');
      const exportBundle = await jsonExportRes.json();
      assert.equal(exportBundle.exportMetadata.isFullDatabaseBackup, false);
      assert.equal(exportBundle.matches.length, 1);
      assert.equal(exportBundle.matches[0].batting[0].matchId, 'match-syn-1');
      assert.equal(exportBundle.goals.length, 1);
      assert.equal(JSON.stringify(exportBundle).includes('Password123'), false);
      assert.equal(JSON.stringify(exportBundle).includes('scrypt$'), false);

      const csvExportRes = await exportGet(
        new NextRequest('http://127.0.0.1:3000/api/export?format=csv&env=real', {
          headers: { cookie: u1Cookie },
        })
      );
      assert.equal(csvExportRes.status, 200);
      const csvText = await csvExportRes.text();
      assert.ok(csvText.startsWith('record_type,id,date,parent_id,goal_id,'));
      assert.ok(csvText.includes('batting_performance,bat-syn-1,2026-05-25,match-syn-1'));
      assert.ok(csvText.includes('athlete_goal,goal-syn-1,'));

      // User 2 exporting sees 0 of User 1's REAL matches or goals
      const u2Export = buildAthleteExportBundle({
        athleteId: u2.user.athleteId,
        dataClass: 'REAL',
        db: db as unknown as Parameters<typeof buildAthleteExportBundle>[0]['db'],
      });
      assert.equal(u2Export.matches.length, 0);
      assert.equal(u2Export.goals.length, 0);
      const u2Csv = buildAthleteExportCsv({
        athleteId: u2.user.athleteId,
        dataClass: 'REAL',
        db: db as unknown as Parameters<typeof buildAthleteExportCsv>[0]['db'],
      });
      assert.equal(u2Csv.includes('match-syn-1'), false);
    } finally {
      closeDbConnection();
      if (prevDb === undefined) delete process.env.ELEVN_DB_PATH;
      else process.env.ELEVN_DB_PATH = prevDb;
      if (prevBk === undefined) delete process.env.ELEVN_BACKUP_DIR;
      else process.env.ELEVN_BACKUP_DIR = prevBk;
      if (prevRl === undefined) delete process.env.ELEVN_RATE_LIMIT_STORE;
      else process.env.ELEVN_RATE_LIMIT_STORE = prevRl;
      env.cleanup();
    }
  });

  it('9. captures verified pre-migration backups, tracks migration history, and avoids destructive auto-rollback on migration failure', async () => {
    const env = makeTempWorkspace('p22-migration');
    try {
      seedSyntheticDb(env.dbPath, 'Pre-Migration Athlete');

      const sqlite = new Database(env.dbPath);
      const migOk = runProtectedMigrationSync({
        sqlite,
        dbPath: env.dbPath,
        backupDir: env.backupDir,
        applyMigrations: initializeDatabase,
        forcePreMigrationBackup: true,
      });
      assert.equal(migOk.status, 'completed');
      assert.ok(migOk.preMigrationBackupId);

      // Failed migration preserves data and surfaces recovery guidance without auto-dropping tables
      await assert.rejects(() =>
        runProtectedMigration({
          sqlite,
          dbPath: env.dbPath,
          backupDir: env.backupDir,
          forcePreMigrationBackup: true,
          applyMigrations: () => {
            throw new Error('Simulated DDL failure');
          },
        })
      );

      // Verify data stayed intact & failure was logged cleanly
      assert.equal(
        (sqlite.prepare("SELECT name FROM athletes WHERE id = 'athlete-primary'").get() as { name: string }).name,
        'Pre-Migration Athlete'
      );
      sqlite.close();

      const history = readMigrationHistory(env.backupDir);
      assert.ok(history.some((h) => h.status === 'completed'));
      const failedEntry = history.find((h) => h.status === 'failed');
      assert.ok(failedEntry);
      assert.ok(failedEntry?.preMigrationBackupId);
      assert.match(failedEntry?.recoveryInstructions || '', /restore/i);

      const manifest = readBackupManifest(env.backupDir);
      assert.ok(manifest.backups.some((b) => b.category === 'pre-migration' && b.status === 'verified'));
    } finally {
      env.cleanup();
    }
  });
});
