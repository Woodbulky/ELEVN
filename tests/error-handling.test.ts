import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'os';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';

(globalThis as unknown as { React: typeof React }).React = React;

import { initializeDatabase } from '@/lib/db/init';
import { closeDbConnection, getDb, schema } from '@/lib/db';
import type { MatchInput } from '@/actions/matches';
import { classifySqliteError, normalizeUnknownError } from '@/lib/errors/normalize';
import { redactSensitiveText, sanitizeLogContext } from '@/lib/errors/logger';
import { getSafeUiErrorMessage, safeFetchJson } from '@/lib/errors/client-fetch';
import { classifyGroqError } from '@/lib/groq';
import { type AuthDb, requestPasswordReset, registerUserAccount } from '@/lib/auth/service';
import {
  createMatchForScope,
  createSleepRecordForScope,
  createTrainingSessionForScope,
  deleteSleepRecordForScope,
  getMatchForScope,
  getSleepRecordForScope,
  updateMatchForScope,
} from '@/services/data/crud-service';
import {
  executeIntelligenceChatTurn,
  type IntelligenceContext,
} from '@/services/intelligence/chat-service';
import {
  executeJobById,
  recoverStaleRunningJobs,
  retryFailedIntelligenceJob,
  runDailyAnalysis,
} from '@/services/intelligence/triggers';
import {
  ensureDefaultSchedules,
  processDueFailedJobRetries,
  runDueIntelligenceSchedules,
} from '@/services/intelligence/scheduler';
import { GET as goalsGet, PATCH as goalsPatch, POST as goalsPost } from '@/app/api/goals/route';
import { GET as comparableGet } from '@/app/api/analytics/comparable-sessions/route';
import { POST as triggersPost } from '@/app/api/intelligence/triggers/route';
import { GET as sessionGet } from '@/app/api/auth/session/route';
import { GET as adminDownloadGet } from '@/app/api/admin/backups/[id]/download/route';
import GlobalRouteError from '@/app/error';
import RootGlobalError from '@/app/global-error';
import NotFound from '@/app/not-found';
import { Sparkline } from '@/components/charts/Sparkline';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

const NOW = '2026-06-15T10:00:00.000Z';

function makeContext(athleteId = 'ath-err'): IntelligenceContext {
  return {
    environment: { mode: 'real', dataClass: 'REAL' },
    athlete: {
      name: athleteId,
      role: 'All-rounder',
      battingStyle: 'Right-hand',
      bowlingStyle: 'Right-arm fast',
      level: 'Club',
    },
    currentState: {
      battingSR: 128.4,
      battingBaseline: 120.0,
      battingDeviation: 7.0,
      bowlingEcon: 6.5,
      bowlingBaseline: 7.1,
      bowlingDeviation: -8.5,
      load7d: 450,
      load28d: 1600,
      acwr: 1.12,
      acwrClass: 'Optimal',
      loadTrend: 'Steady',
      latestSleep: 7.8,
      sleepBaseline: 7.5,
      sleepDeviation: 4.0,
      latestRecoveryScore: 76,
      recoveryBaseline: 72,
      matchCount: 1,
      sessionCount: 1,
    },
    recentMatches: [],
    recentInsights: [],
    contextGroups: [],
  };
}

function makeTempTestDb(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `elevn-p23-${prefix}-`));
  const dbPath = path.join(dir, 'test.db');
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  return {
    dir,
    dbPath,
    backupDir,
    cleanup() {
      closeDbConnection();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Prompt 23 — Error Handling, Failure Management & Resilience', () => {
  it('Database: maps SQLite busy/constraints cleanly, handles missing/duplicate/FK errors, and isolates DB init failures', async () => {
    const busy = classifySqliteError(Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' }));
    assert.ok(busy);
    assert.equal(busy.httpStatus, 503);
    assert.equal(busy.category, 'DATABASE_ERROR');

    const uniq = classifySqliteError(Object.assign(new Error('UNIQUE constraint failed: users.email'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }));
    assert.ok(uniq);
    assert.equal(uniq.httpStatus, 409);
    assert.equal(uniq.category, 'CONFLICT');

    const netErr = normalizeUnknownError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }));
    assert.equal(netErr.httpStatus, 503);
    assert.equal(netErr.category, 'NETWORK_ERROR');

    // Unavailable / corrupt DB path raises DatabaseAppError without leaking host filesystem paths
    const prevDb = process.env.ELEVN_DB_PATH;
    const prevBk = process.env.ELEVN_BACKUP_DIR;
    const tmp = makeTempTestDb('corrupt-db');
    fs.writeFileSync(tmp.dbPath, 'NOT_A_VALID_SQLITE_BINARY_FILE');
    process.env.ELEVN_DB_PATH = tmp.dbPath;
    process.env.ELEVN_BACKUP_DIR = tmp.backupDir;
    closeDbConnection();
    try {
      let caught: unknown = null;
      try {
        getDb();
      } catch (e) {
        caught = e;
      }
      assert.ok(caught, 'Expected invalid SQLite file to throw DatabaseAppError');
      const normalized = normalizeUnknownError(caught);
      assert.equal(normalized.category, 'DATABASE_ERROR');
      assert.equal(normalized.httpStatus, 503);
      assert.equal(normalized.safeMessage.includes(tmp.dir), false);
    } finally {
      closeDbConnection();
      if (prevDb === undefined) delete process.env.ELEVN_DB_PATH;
      else process.env.ELEVN_DB_PATH = prevDb;
      if (prevBk === undefined) delete process.env.ELEVN_BACKUP_DIR;
      else process.env.ELEVN_BACKUP_DIR = prevBk;
      tmp.cleanup();
    }

    // CRUD layer tests on isolated in-memory SQLite database
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    db.insert(schema.athletes)
      .values({
        id: 'ath-db-test',
        name: 'Synthetic Tester',
        dataClass: 'REAL',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();

    // Missing record -> NOT_FOUND
    const missingGet = await getMatchForScope('missing-match-id', {
      athleteId: 'ath-db-test',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(missingGet.success, false);
    if (!missingGet.success) assert.equal(missingGet.category, 'NOT_FOUND');

    const invalidUpd = await updateMatchForScope(
      'missing-match-id',
      { date: '2026-06-10', format: 'T20' } as unknown as MatchInput,
      { athleteId: 'ath-db-test', dataClass: 'REAL', sqlite, db }
    );
    assert.equal(invalidUpd.success, false);
    if (!invalidUpd.success) assert.equal(invalidUpd.category, 'VALIDATION_ERROR');

    const missingUpd = await updateMatchForScope(
      'missing-match-id',
      {
        date: '2026-06-10',
        ownTeamName: 'Test XI',
        opponent: 'Rivals XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Test Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
      },
      { athleteId: 'ath-db-test', dataClass: 'REAL', sqlite, db }
    );
    assert.equal(missingUpd.success, false);
    if (!missingUpd.success) assert.equal(missingUpd.category, 'NOT_FOUND');

    const missingDel = await deleteSleepRecordForScope('missing-sleep-id', {
      athleteId: 'ath-db-test',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(missingDel.success, false);
    if (!missingDel.success) assert.equal(missingDel.category, 'NOT_FOUND');

    const missingSleepGet = await getSleepRecordForScope('missing-sleep-id', {
      athleteId: 'ath-db-test',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(missingSleepGet.success, false);
    if (!missingSleepGet.success) assert.equal(missingSleepGet.category, 'NOT_FOUND');

    // Duplicate record guard inside transaction -> CONFLICT
    const s1 = await createSleepRecordForScope(
      { date: '2026-06-11', durationHours: 7.5, quality: 4 },
      { athleteId: 'ath-db-test', dataClass: 'REAL', sqlite, db }
    );
    assert.equal(s1.success, true);

    const sDup = await createSleepRecordForScope(
      { date: '2026-06-11', durationHours: 8.0, quality: 5 },
      { athleteId: 'ath-db-test', dataClass: 'REAL', sqlite, db }
    );
    assert.equal(sDup.success, false);
    if (!sDup.success) assert.equal(sDup.category, 'CONFLICT');

    // Invalid FK goalId -> CONFLICT (not uncaught SQLITE_CONSTRAINT_FOREIGNKEY 500) + rolls back parent session cleanly
    const badGoalTrain = await createTrainingSessionForScope(
      {
        date: '2026-06-12',
        durationMinutes: 45,
        activityType: 'gym',
        rpe: 7,
        goalId: 'nonexistent-foreign-goal',
      },
      { athleteId: 'ath-db-test', dataClass: 'REAL', sqlite, db }
    );
    assert.equal(badGoalTrain.success, false);
    if (!badGoalTrain.success) assert.equal(badGoalTrain.category, 'CONFLICT');
    const orphanSessCount = db.select().from(schema.activitySessions).all().length;
    assert.equal(orphanSessCount, 0, 'Rolled-back transaction must leave zero partial activity_sessions rows');

    // Duplicate match + transaction consistency on createMatchForScope
    const m1 = await createMatchForScope(
      {
        date: '2026-06-13',
        ownTeamName: 'Test XI',
        opponent: 'Strikers XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Test Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
      },
      { athleteId: 'ath-db-test', dataClass: 'REAL', sqlite, db }
    );
    assert.equal(m1.success, true);
    const mDup = await createMatchForScope(
      {
        date: '2026-06-13',
        ownTeamName: 'Test XI',
        opponent: 'Strikers XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Test Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
      },
      { athleteId: 'ath-db-test', dataClass: 'REAL', sqlite, db }
    );
    assert.equal(mDup.success, false);
    if (!mDup.success) assert.equal(mDup.category, 'CONFLICT');
  });

  it('APIs & Auth: returns consistent status codes (400/401/403/404/409/413/422/503), no raw stack leaks, and safe DB failure responses', async () => {
    const auth = setupIsolatedTestAuthDb('p23-api');
    try {
      const jsonHeaders = {
        'content-type': 'application/json',
        cookie: auth.cookieHeader,
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
      };

      // Invalid boolean query param on comparable-sessions -> 400
      const badBool = await comparableGet(
        new NextRequest('http://127.0.0.1:3000/api/analytics/comparable-sessions?env=demo&matchId=x&strictContext=invalid', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(badBool.status, 400);
      const badBoolJson = await badBool.json();
      assert.equal(badBoolJson.success, false);
      assert.equal(badBoolJson.category, 'VALIDATION_ERROR');

      // Conflicting env vs dataClass -> 400; forbidden TEST -> 403
      const conflictScope = await goalsGet(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=demo&dataClass=REAL', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(conflictScope.status, 400);
      const testScope = await goalsGet(
        new NextRequest('http://127.0.0.1:3000/api/goals?dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(testScope.status, 403);

      // Malformed JSON -> 400; Oversized Content-Length -> 413
      const badJson = await goalsPost(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=demo', {
          method: 'POST',
          headers: jsonHeaders,
          body: '{invalid-json',
        })
      );
      assert.equal(badJson.status, 400);

      const tooLarge = await goalsPost(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=demo', {
          method: 'POST',
          headers: { ...jsonHeaders, 'content-length': '200000' },
          body: JSON.stringify({ title: 'Big' }),
        })
      );
      assert.equal(tooLarge.status, 413);

      // Premature achieved goal transition -> 422
      const createdGoalRes = await goalsPost(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=demo', {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({
            title: 'Reach 140 Batting SR',
            category: 'batting',
            startDate: '2026-06-01',
            targetValue: 140,
          }),
        })
      );
      assert.equal(createdGoalRes.status, 201);
      const createdGoalJson = await createdGoalRes.json();

      const prematureAchieved = await goalsPatch(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=demo', {
          method: 'PATCH',
          headers: jsonHeaders,
          body: JSON.stringify({ goalId: createdGoalJson.goal.id, goalStatus: 'achieved' }),
        })
      );
      assert.equal(prematureAchieved.status, 422);
      assert.equal((await prematureAchieved.json()).category, 'VALIDATION_ERROR');

      // Missing job retry & missing admin backup download -> 404
      const missingRetry = await triggersPost(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers?env=demo', {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({ action: 'retry_job', jobId: 'missing-job-999' }),
        })
      );
      assert.equal(missingRetry.status, 404);

      const missingDownload = await adminDownloadGet(
        new NextRequest('http://127.0.0.1:3000/api/admin/backups/missing-id/download', {
          headers: { cookie: auth.cookieHeader },
        }),
        { params: Promise.resolve({ id: 'missing-id' }) }
      );
      assert.equal(missingDownload.status, 404);

      // Password recovery never logs raw token & duplicate registration conflict returns 409
      const dupReg = registerUserAccount(
        { name: 'Dup User', email: auth.user.email, password: 'Password123' },
        { db: auth.db as unknown as AuthDb, sqlite: auth.sqlite }
      );
      assert.equal(dupReg.ok, false);
      if (!dupReg.ok) assert.equal(dupReg.status, 409);

      const infoMessages: string[] = [];
      const origInfo = console.info;
      console.info = (...args: unknown[]) => infoMessages.push(args.map(String).join(' '));
      try {
        const recReq = requestPasswordReset(
          { email: auth.user.email },
          { db: auth.db as unknown as AuthDb, sqlite: auth.sqlite }
        );
        assert.equal(recReq.ok, true);
        if (recReq.ok && recReq._serverToken) {
          for (const msg of infoMessages) {
            assert.equal(msg.includes(recReq._serverToken), false, 'Recovery log must never print raw token');
          }
        }
      } finally {
        console.info = origInfo;
      }

      // Database outage on session check returns 503 DATABASE_ERROR (not 401 or raw path leak)
      const prevDbPath = process.env.ELEVN_DB_PATH;
      const badTmp = makeTempTestDb('outage-api');
      fs.writeFileSync(badTmp.dbPath, 'CORRUPTED_BINARY');
      process.env.ELEVN_DB_PATH = badTmp.dbPath;
      closeDbConnection();
      try {
        const sessionOutage = await sessionGet(
          new NextRequest('http://127.0.0.1:3000/api/auth/session', {
            headers: { cookie: auth.cookieHeader },
          })
        );
        assert.equal(sessionOutage.status, 503);
        const outageJson = await sessionOutage.json();
        assert.equal(outageJson.success, false);
        assert.equal(outageJson.category, 'DATABASE_ERROR');
        assert.equal(JSON.stringify(outageJson).includes(badTmp.dir), false);
      } finally {
        closeDbConnection();
        process.env.ELEVN_DB_PATH = prevDbPath;
        badTmp.cleanup();
      }
    } finally {
      auth.cleanup();
    }
  });

  it('Intelligence & Groq: falls back cleanly with preserved deterministic evidence across rate limits, timeouts, invalid keys, empty/malformed responses', async () => {
    // Error classification unit checks
    assert.equal(classifyGroqError(Object.assign(new Error('Rate limit hit'), { status: 429 })).kind, 'RATE_LIMITED');
    assert.equal(classifyGroqError(Object.assign(new Error('Invalid API key gsk_secret123456'), { status: 401 })).kind, 'AUTH_INVALID');
    assert.equal(classifyGroqError(Object.assign(new Error('Model deprecated'), { status: 404 })).kind, 'MODEL_UNAVAILABLE');
    assert.equal(classifyGroqError(Object.assign(new Error('context_length_exceeded'), { status: 413 })).kind, 'CONTEXT_TOO_LARGE');

    const sqlite = new Database(':memory:');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });
    db.insert(schema.athletes)
      .values({
        id: 'ath-groq',
        name: 'Groq Resilient Athlete',
        dataClass: 'REAL',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();

    const scenarios: Array<{
      name: string;
      createImpl: () => Promise<{ choices: Array<{ message: { content: string } }> }>;
      timeoutMs?: number;
      expectedNoteSub: string;
    }> = [
      {
        name: 'timeout',
        createImpl: () => new Promise(() => {}),
        timeoutMs: 30,
        expectedNoteSub: 'timed out',
      },
      {
        name: 'rate limit 429',
        createImpl: async () => {
          throw Object.assign(new Error('Too many requests with key gsk_secretABCDEFG99'), { status: 429 });
        },
        expectedNoteSub: 'capacity',
      },
      {
        name: 'unavailable network error',
        createImpl: async () => {
          throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' });
        },
        expectedNoteSub: 'network',
      },
      {
        name: 'empty response',
        createImpl: async () => ({ choices: [{ message: { content: '   ' } }] }),
        expectedNoteSub: 'empty response',
      },
    ];

    for (const sc of scenarios) {
      const res = await executeIntelligenceChatTurn({
        athleteId: 'ath-groq',
        dataClass: 'REAL',
        messages: [{ role: 'user', content: 'How is my batting strike rate vs baseline?' }],
        contextData: makeContext('ath-groq'),
        groqTimeoutMs: sc.timeoutMs,
        groqClientOverride: {
          chat: {
            completions: {
              create: sc.createImpl,
            },
          },
        },
        sqlite,
        db,
      });

      assert.equal(res.fallbackUsed, true, `${sc.name}: must fall back cleanly`);
      assert.ok(res.reply.length > 20, `${sc.name}: must provide deterministic reply`);
      assert.ok(res.evidenceBundle, `${sc.name}: must retain validated evidenceBundle`);
      assert.equal((res.groqErrorNote || '').includes('gsk_'), false, `${sc.name}: must never expose API key`);
      assert.ok((res.groqErrorNote || '').toLowerCase().includes(sc.expectedNoteSub), `${sc.name}: note '${res.groqErrorNote}' expected '${sc.expectedNoteSub}'`);
    }
  });

  it('Frontend, Logger & Client Fetch: redacts secrets, safely handles timeouts/HTTP errors, and guards UI error boundaries and Sparkline', async () => {
    // Secret & path redaction checks
    const redacted = redactSensitiveText(
      'Error with gsk_abc1234567890 Bearer tok_xyz_999 for athlete@elevn.local at C:\\Users\\Admin\\elevn.db'
    );
    assert.equal(redacted.includes('gsk_'), false);
    assert.equal(redacted.includes('tok_xyz_999'), false);
    assert.equal(redacted.includes('athlete@elevn.local'), false);
    assert.equal(redacted.includes('C:\\Users\\'), false);

    const ctxClean = sanitizeLogContext({
      athleteId: 'ath-1',
      password: 'Password123',
      sessionCookie: 'elevn_session=secret',
      email: 'user@example.com',
    });
    assert.equal(ctxClean?.athleteId, 'ath-1');
    assert.equal(ctxClean?.password, '[redacted]');
    assert.equal(ctxClean?.sessionCookie, '[redacted]');
    assert.equal(ctxClean?.email, '[redacted]');

    // UI error helper never exposes SQLite codes or FS paths
    assert.equal(
      getSafeUiErrorMessage('SQLITE_CANTOPEN: /var/db/elevn.db', 'Safe UI fallback'),
      'Safe UI fallback'
    );

    // SSR renders for error.tsx, global-error.tsx, not-found.tsx, and Sparkline NaN handling
    const rootErrHtml = renderToStaticMarkup(
      React.createElement(RootGlobalError, { error: Object.assign(new Error('Secret DB path'), { digest: 'REF-1' }), reset: () => {} })
    );
    assert.ok(rootErrHtml.includes('Application Service Interrupted'));
    assert.ok(rootErrHtml.includes('REF-1'));
    assert.equal(rootErrHtml.includes('Secret DB path'), false);

    const notFoundHtml = renderToStaticMarkup(React.createElement(NotFound));
    assert.ok(notFoundHtml.includes('Record or Page Not Found'));

    const routeErrHtml = renderToStaticMarkup(
      React.createElement(GlobalRouteError, { error: new Error('SQLITE_BUSY: C:\\private\\elevn.db'), reset: () => {} })
    );
    assert.equal(routeErrHtml.includes('SQLITE_BUSY'), false);

    // Sparkline gracefully ignores non-finite values
    const sparkHtml = renderToStaticMarkup(
      React.createElement(Sparkline, {
        data: [
          { value: 120 },
          { value: Number.NaN },
          { value: 135.5 },
        ],
        baseline: Number.POSITIVE_INFINITY,
      })
    );
    assert.ok(sparkHtml.length > 0);

    // safeFetchJson handles non-JSON 502, 429 Retry-After, and client timeouts cleanly
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () =>
        new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
      const badGw = await safeFetchJson('/api/test');
      assert.equal(badGw.ok, false);
      assert.equal(badGw.status, 502);
      assert.equal(badGw.category, 'EXTERNAL_SERVICE_ERROR');

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ success: false, error: 'Too fast' }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '12' },
        });
      const rateLim = await safeFetchJson('/api/test');
      assert.equal(rateLim.ok, false);
      assert.equal(rateLim.status, 429);
      assert.equal(rateLim.retryAfterSeconds, 12);

      globalThis.fetch = (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      const timeoutRes = await safeFetchJson('/api/test', undefined, { timeoutMs: 25 });
      assert.equal(timeoutRes.ok, false);
      assert.equal(timeoutRes.isTimeout, true);
      assert.equal(timeoutRes.category, 'TIMEOUT_ERROR');
    } finally {
      globalThis.fetch = origFetch;
    }

    // Key forms enforce duplicate submission guards and finally resets
    for (const relPath of [
      'src/components/matches/MatchForm.tsx',
      'src/components/training/TrainingForm.tsx',
      'src/app/profile/ProfileForm.tsx',
      'src/components/wellness/NewWellnessClient.tsx',
      'src/components/goals/GoalsWorkspace.tsx',
      'src/components/intelligence/IntelligenceWorkspace.tsx',
      'src/components/backup/DataProtectionPanel.tsx',
    ]) {
      const code = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
      assert.ok(code.includes('finally'), `${relPath} must use finally to avoid permanent loading spin`);
      assert.ok(code.includes('InFlightRef') || code.includes('inFlightRef'), `${relPath} must guard against duplicate submissions`);
    }
  });

  it('Background Jobs & Scheduler: recovers stale interrupted jobs, guards concurrent execution, and isolates job failures cleanly', async () => {
    const sqlite = new Database(':memory:');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    db.insert(schema.athletes)
      .values({
        id: 'ath-job-1',
        name: 'Job Athlete 1',
        dataClass: 'REAL',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();

    db.insert(schema.athletes)
      .values({
        id: 'ath-job-2',
        name: 'Job Athlete 2',
        dataClass: 'DEMO',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();

    // 1. Stale interrupted 'running' job gets recovered into retryable 'failed' state cleanly
    const staleId = 'job-stale-running-1';
    const longAgo = new Date(Date.now() - 20 * 60_000).toISOString();
    db.insert(schema.intelligenceJobs)
      .values({
        id: staleId,
        athleteId: 'ath-job-1',
        dataClass: 'REAL',
        triggerType: 'DAILY',
        eventName: 'schedule.daily',
        targetDomain: 'all',
        periodKey: '2026-06-14',
        dedupeKey: 'DAILY|ath-job-1|REAL|2026-06-14',
        status: 'running',
        attemptCount: 1,
        maxAttempts: 3,
        scheduledFor: longAgo,
        startedAt: longAgo,
        createdAt: longAgo,
        updatedAt: longAgo,
      })
      .run();

    const recovered = recoverStaleRunningJobs({ staleThresholdMs: 5 * 60_000, sqlite, db });
    assert.equal(recovered.recoveredCount, 1);
    assert.deepEqual(recovered.jobIds, [staleId]);

    const staleAfter = db.select().from(schema.intelligenceJobs).where(eq(schema.intelligenceJobs.id, staleId)).get();
    assert.equal(staleAfter?.status, 'failed');
    assert.ok(staleAfter?.nextRetryAt);

    // 2. Concurrent claim guard refuses duplicate execution when already 'completed'
    const dupRun = await runDailyAnalysis({
      athleteId: 'ath-job-2',
      dataClass: 'DEMO',
      referenceDate: '2026-06-15',
      sqlite,
      db,
    });
    assert.equal(dupRun.status, 'completed');

    const secondAttemptOnCompleted = await executeJobById(
      dupRun.jobId,
      'daily_sweep',
      db,
      sqlite,
      async () => ({
        insightId: null,
        recommendationId: null,
        confidenceLevel: 'low',
        confidenceScore: 20,
        summary: {},
      })
    );
    assert.equal(secondAttemptOnCompleted.deduplicated, true);
    assert.equal(secondAttemptOnCompleted.status, 'completed');

    // 3. Failing retry attempt redacts secrets and does not halt unrelated queued jobs
    const fail1 = 'job-fail-iso-1';
    const fail2 = 'job-fail-iso-2';
    db.insert(schema.intelligenceJobs)
      .values({
        id: fail1,
        athleteId: 'ath-job-1',
        dataClass: 'TEST' as const, // Invalid dataClass throws assertAnalyticsDataClass inside retry loop
        triggerType: 'DAILY',
        eventName: 'schedule.daily',
        targetDomain: 'all',
        periodKey: '2026-06-15',
        dedupeKey: 'DAILY|bad-isolation|TEST|2026-06-15',
        status: 'failed',
        attemptCount: 1,
        maxAttempts: 3,
        scheduledFor: longAgo,
        nextRetryAt: new Date(Date.now() - 10_000).toISOString(),
        createdAt: longAgo,
        updatedAt: longAgo,
      })
      .run();

    db.insert(schema.intelligenceJobs)
      .values({
        id: fail2,
        athleteId: 'ath-job-1',
        dataClass: 'REAL',
        triggerType: 'DAILY',
        eventName: 'schedule.daily',
        targetDomain: 'all',
        periodKey: '2026-06-13',
        dedupeKey: 'DAILY|ath-job-1|REAL|2026-06-13',
        status: 'failed',
        attemptCount: 1,
        maxAttempts: 3,
        scheduledFor: longAgo,
        nextRetryAt: new Date(Date.now() - 10_000).toISOString(),
        createdAt: longAgo,
        updatedAt: longAgo,
      })
      .run();

    // Even if another job fails synchronously on retry, second valid REAL job still recovers cleanly
    await assert.rejects(() => retryFailedIntelligenceJob(fail1, { sqlite, db }));
    const retryReport = await processDueFailedJobRetries({
      athleteId: 'ath-job-1',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(retryReport.eligibleCount, 1);
    assert.equal(retryReport.retried[0].status, 'completed');

    // Due schedule loop isolates failure without halting remaining schedules
    ensureDefaultSchedules({
      athleteId: 'ath-job-2',
      dataClass: 'DEMO',
      initialDueNow: true,
      sqlite,
      db,
    });
    const schedRes = await runDueIntelligenceSchedules({
      athleteId: 'ath-job-2',
      dataClass: 'DEMO',
      referenceDate: '2026-06-16',
      simulateFailure: true,
      sqlite,
      db,
    });
    assert.ok(schedRes.executed.length >= 2);
    assert.ok(schedRes.executed.every(e => e.scheduleAdvanced === false));
    assert.ok(schedRes.executed.some(e => e.result.status === 'failed' && Boolean(e.result.errorMessage)));
  });
});
