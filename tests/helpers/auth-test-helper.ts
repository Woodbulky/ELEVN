import fs from 'fs';
import os from 'os';
import path from 'path';
import { closeDbConnection, getDb, getSqlite, schema } from '@/lib/db';
import { DEMO_ATHLETE_ID, REAL_ATHLETE_ID } from '@/lib/environment-constants';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { registerUserAccount, type AuthServiceDeps } from '@/lib/auth/service';

/**
 * Initializes an isolated temporary SQLite DB for route-handler tests so `elevn.db`
 * is never contaminated with test users or synthetic records, then restores previous DB path cleanly.
 */
export function setupIsolatedTestAuthDb(prefix = 'elevn-api-test') {
  const prevDbPath = process.env.ELEVN_DB_PATH;
  const prevBackupDir = process.env.ELEVN_BACKUP_DIR;
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const tmpFile = path.join(os.tmpdir(), `${prefix}-${suffix}.db`);
  const tmpBackupDir = path.join(os.tmpdir(), `${prefix}-backups-${suffix}`);
  process.env.ELEVN_DB_PATH = tmpFile;
  process.env.ELEVN_BACKUP_DIR = tmpBackupDir;
  closeDbConnection();

  const db = getDb();
  const sqlite = getSqlite();
  const nowIso = new Date().toISOString();

  // Seed isolated primary REAL & DEMO athlete profiles + sample match/goal context for analytics API checks
  db.insert(schema.athletes)
    .values([
      {
        id: REAL_ATHLETE_ID,
        name: 'Primary Test Athlete',
        dataClass: 'REAL',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: DEMO_ATHLETE_ID,
        name: 'Demo Test Athlete',
        dataClass: 'DEMO',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: nowIso,
        updatedAt: nowIso,
      },
    ])
    .run();

  db.insert(schema.matches)
    .values({
      id: 'demo-api-match-1',
      athleteId: DEMO_ATHLETE_ID,
      date: '2026-05-01',
      opponent: 'Demo Warriors',
      format: 'T20',
      ballType: 'LEATHER',
      matchEnvironment: 'GROUND',
      pitchType: 'TURF',
      matchOvers: 20,
      source: 'manual',
      dataClass: 'DEMO',
      recordStatus: 'active',
      recordedAt: nowIso,
      updatedAt: nowIso,
    })
    .run();

  db.insert(schema.matches)
    .values({
      id: 'real-api-match-1',
      athleteId: REAL_ATHLETE_ID,
      date: '2026-05-02',
      opponent: 'Real Rival XI',
      format: 'T20',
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

  const reg = registerUserAccount(
    {
      name: 'Primary Athlete',
      email: 'primary-test@elevn.local',
      password: 'Password123',
    },
    { db: db as unknown as AuthServiceDeps['db'], sqlite }
  );
  if (!reg.ok) {
    throw new Error(`Failed to bootstrap test auth account: ${reg.error}`);
  }

  return {
    db,
    sqlite,
    user: reg.user,
    cookieValue: reg.cookieValue,
    cookieHeader: `${SESSION_COOKIE_NAME}=${reg.cookieValue}`,
    cleanup() {
      closeDbConnection();
      if (prevDbPath === undefined) {
        delete process.env.ELEVN_DB_PATH;
      } else {
        process.env.ELEVN_DB_PATH = prevDbPath;
      }
      if (prevBackupDir === undefined) {
        delete process.env.ELEVN_BACKUP_DIR;
      } else {
        process.env.ELEVN_BACKUP_DIR = prevBackupDir;
      }
      for (const ext of ['', '-wal', '-shm']) {
        const target = `${tmpFile}${ext}`;
        if (fs.existsSync(target)) {
          try {
            fs.unlinkSync(target);
          } catch {
            // Ignore cleanup contention
          }
        }
      }
      if (fs.existsSync(tmpBackupDir)) {
        try {
          fs.rmSync(tmpBackupDir, { recursive: true, force: true });
        } catch {
          // Ignore temp backup cleanup errors
        }
      }
    },
  };
}
