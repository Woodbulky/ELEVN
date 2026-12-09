import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

import { closeDbConnection, getDb } from '@/lib/db';
import type { AnalyticsDb } from '@/services/analytics';
import {
  formatStructuredLogEntry,
  logger,
  redactSensitiveText,
  resolveConfiguredMinLevel,
  resolveLogFormat,
  sanitizeLogContext,
  serializeSafeError,
  setLogObserver,
  startDurationTimer,
  type StructuredLogEntry,
} from '@/lib/errors/logger';
import {
  extractSafeCorrelationId,
  getActiveCorrelationId,
  runWithRequestContext,
} from '@/lib/errors/request-context';
import {
  createMatchForScope,
  createNutritionRecordForScope,
  createRecoveryRecordForScope,
  createTrainingSessionForScope,
  updateMatchForScope,
  updateTrainingSessionForScope,
} from '@/services/data/crud-service';
import { createScopedDatasetCache } from '@/services/analytics/shared-dataset';
import { executeIntelligenceChatTurn, type IntelligenceContext } from '@/services/intelligence/chat-service';
import {
  generateDailyRecommendation,
  updateRecommendationStatusAndFeedback,
} from '@/services/intelligence/recommendation-engine';
import { GET as healthGet } from '@/app/api/health/route';
import { GET as goalsGet } from '@/app/api/goals/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as logoutPost } from '@/app/api/auth/logout/route';
import { GET as cricketGet } from '@/app/api/analytics/cricket/route';
import { GET as athleticGet } from '@/app/api/analytics/athletic/route';
import { GET as wellnessGet } from '@/app/api/analytics/wellness/route';
import { GET as baselinesGet } from '@/app/api/analytics/baselines/route';
import { GET as relationshipsGet } from '@/app/api/analytics/relationships/route';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

function withLogCapture(fn: (captured: { entry: StructuredLogEntry; line: string }[]) => Promise<void> | void) {
  const captured: { entry: StructuredLogEntry; line: string }[] = [];
  setLogObserver((entry, line) => {
    captured.push({ entry, line });
  });
  return Promise.resolve(fn(captured)).finally(() => {
    setLogObserver(null);
  });
}

function makeChatContext(): IntelligenceContext {
  return {
    environment: { mode: 'real', dataClass: 'REAL' },
    athlete: {
      name: 'Obs Test Athlete',
      role: 'All-rounder',
      battingStyle: 'Right-hand',
      bowlingStyle: 'Right-arm fast',
      level: 'Club',
    },
    currentState: {
      battingSR: null,
      battingBaseline: null,
      battingDeviation: null,
      bowlingEcon: null,
      bowlingBaseline: null,
      bowlingDeviation: null,
      load7d: 0,
      load28d: 0,
      acwr: null,
      acwrClass: 'insufficient_data',
      loadTrend: 'stable',
      latestSleep: null,
      sleepBaseline: null,
      sleepDeviation: null,
      latestRecoveryScore: null,
      recoveryBaseline: null,
      matchCount: 0,
      sessionCount: 0,
    },
    contextGroups: [],
    recentMatches: [],
    recentInsights: [],
  };
}

describe('ELEVN Logging, Monitoring & Observability (Prompt 31)', () => {
  const prevLevel = process.env.ELEVN_LOG_LEVEL;
  const prevFormat = process.env.ELEVN_LOG_FORMAT;

  afterEach(() => {
    setLogObserver(null);
    if (prevLevel === undefined) delete process.env.ELEVN_LOG_LEVEL;
    else process.env.ELEVN_LOG_LEVEL = prevLevel;
    if (prevFormat === undefined) delete process.env.ELEVN_LOG_FORMAT;
    else process.env.ELEVN_LOG_FORMAT = prevFormat;
  });

  it('supports DEBUG, INFO, WARN, ERROR, and FATAL levels with canonical schema and level gating', async () => {
    process.env.ELEVN_LOG_LEVEL = 'DEBUG';
    assert.equal(resolveConfiguredMinLevel(), 'DEBUG');

    await withLogCapture((captured) => {
      logger.debug('analytics.cache', 'Cache miss detected', { context: { athleteId: 'ath-1', queryCount: 2 } });
      logger.info('auth.login.success', 'Signed in', { event: 'auth.login.success', durationMs: 4.5 });
      logger.warn('ai.groq.slow', 'Slow AI call', { category: 'TIMEOUT_ERROR', durationMs: 4200 });
      logger.error('api.goals', 'Failed query', { category: 'DATABASE_ERROR', error: new Error('Query failed') });
      logger.fatal('db.init', 'Corrupt database header', {
        category: 'DATABASE_ERROR',
        error: Object.assign(new Error('SQLITE_CORRUPT: corrupted'), { code: 'SQLITE_CORRUPT' }),
      });

      assert.deepEqual(
        captured.map((c) => c.entry.level),
        ['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']
      );

      for (const { entry } of captured) {
        assert.ok(!Number.isNaN(Date.parse(entry.timestamp)), 'Valid ISO timestamp');
        assert.ok(entry.environment.length > 0);
        assert.ok(entry.service.length > 0);
        assert.ok(entry.event.length > 0);
        assert.ok(entry.operation.length > 0);
        assert.ok(entry.correlationId.length >= 6);
        assert.ok(entry.message.length > 0);
      }

      assert.equal(captured[1].entry.service, 'auth');
      assert.equal(captured[1].entry.event, 'auth.login.success');
      assert.equal(captured[4].entry.error?.code, 'SQLITE_CORRUPT');
    });

    process.env.ELEVN_LOG_LEVEL = 'ERROR';
    await withLogCapture((captured) => {
      logger.debug('test.op', 'ignored');
      logger.info('test.op', 'ignored');
      logger.warn('test.op', 'ignored');
      logger.error('test.op', 'recorded');
      logger.fatal('test.op', 'recorded fatal');
      assert.deepEqual(
        captured.map((c) => c.entry.level),
        ['ERROR', 'FATAL']
      );
    });
  });

  it('formats structured JSON for production and readable single-line logs for development', () => {
    const sample: StructuredLogEntry = {
      timestamp: '2026-12-08T10:00:00.000Z',
      level: 'WARN',
      environment: 'production',
      service: 'api',
      event: 'request.unauthorized',
      operation: 'api.request',
      correlationId: 'cid-sample-01',
      category: 'AUTHENTICATION_ERROR',
      durationMs: 11.4,
      message: 'GET /api/goals -> 401',
      context: { method: 'GET', route: '/api/goals', status: 401 },
    };

    process.env.ELEVN_LOG_FORMAT = 'json';
    assert.equal(resolveLogFormat(), 'json');
    const jsonLine = formatStructuredLogEntry(sample, 'json');
    const parsed = JSON.parse(jsonLine) as StructuredLogEntry;
    assert.equal(parsed.correlationId, 'cid-sample-01');
    assert.equal(parsed.service, 'api');
    assert.equal(parsed.durationMs, 11.4);

    process.env.ELEVN_LOG_FORMAT = 'pretty';
    assert.equal(resolveLogFormat(), 'pretty');
    const prettyLine = formatStructuredLogEntry(sample, 'pretty');
    assert.ok(prettyLine.includes('[api:request.unauthorized]'));
    assert.ok(prettyLine.includes('cid=cid-sample-01'));
    assert.ok(prettyLine.includes('dur=11.4ms'));
    assert.ok(prettyLine.includes('cat=AUTHENTICATION_ERROR'));
  });

  it('redacts credentials, headers, PII, SQL literals, file paths, and private athlete content', () => {
    const rawText =
      'Bearer tok_xyz987 gsk_secretGroqKey123456 elevn_session=abc.sig email=athlete@elevn.io INSERT INTO athletes VALUES (\'John\', \'Secret123\') WHERE email=\'john@elevn.io\' C:\\Users\\Aditya\\elevn.db /Users/aditya/elevn.db Authorization: Bearer foo';
    const clean = redactSensitiveText(rawText);

    assert.ok(!clean.includes('tok_xyz987'));
    assert.ok(!clean.includes('gsk_secretGroqKey123456'));
    assert.ok(!clean.includes('abc.sig'));
    assert.ok(!clean.includes('athlete@elevn.io'));
    assert.ok(!clean.includes('Secret123'));
    assert.ok(!clean.includes('john@elevn.io'));
    assert.ok(!clean.includes('C:\\Users\\Aditya'));
    assert.ok(!clean.includes('/Users/aditya'));
    assert.ok(clean.includes('[redacted_groq_key]'));
    assert.ok(clean.includes('[redacted_values]'));
    assert.ok(clean.includes('[redacted_path]'));

    const sanitized = sanitizeLogContext({
      athleteId: 'athlete-primary',
      sessionId: 'sess-123',
      messageCount: 4,
      queryCount: 3,
      password: 'Password123!',
      sessionCookie: 'elevn_session=secret',
      headers: { cookie: 'elevn_session=abc', 'x-correlation-id': 'safe' },
      rawBody: '{"email":"secret@elevn.io"}',
      privateNotes: 'Shoulder feels tight before finals',
      nutrition: { calories: 2800, proteinG: 165 },
      recovery: { fatigue: 7, soreness: 6, stress: 5 },
      sleep: { durationHours: 7.5 },
      messages: [{ role: 'user', content: 'Why was my SR low?' }],
      sql: 'SELECT * FROM users',
      nested: {
        token: 'secret-token',
        note: 'private athlete diary text',
        safeMetricCount: 12,
      },
    }) as Record<string, unknown>;

    assert.equal(sanitized.athleteId, 'athlete-primary');
    assert.equal(sanitized.sessionId, 'sess-123');
    assert.equal(sanitized.messageCount, 4);
    assert.equal(sanitized.queryCount, 3);
    assert.equal(sanitized.password, '[redacted]');
    assert.equal(sanitized.sessionCookie, '[redacted]');
    assert.equal(sanitized.headers, '[redacted]');
    assert.equal(sanitized.rawBody, '[redacted]');
    assert.equal(sanitized.privateNotes, '[redacted]');
    assert.equal(sanitized.nutrition, '[redacted]');
    assert.equal(sanitized.recovery, '[redacted]');
    assert.equal(sanitized.sleep, '[redacted]');
    assert.equal(sanitized.messages, '[redacted]');
    assert.equal(sanitized.sql, '[redacted]');
    const nested = sanitized.nested as Record<string, unknown>;
    assert.equal(nested.token, '[redacted]');
    assert.equal(nested.note, '[redacted]');
    assert.equal(nested.safeMetricCount, 12);

    const err = Object.assign(new Error('Failed opening C:\\secret\\elevn.db for gsk_1234567890ab'), {
      code: 'SQLITE_CANTOPEN',
    });
    const safeErr = serializeSafeError(err)!;
    assert.equal(safeErr.name, 'Error');
    assert.equal(safeErr.code, 'SQLITE_CANTOPEN');
    assert.ok(!safeErr.message.includes('gsk_1234567890ab'));
    assert.ok(!safeErr.message.includes('C:\\secret\\'));
    assert.equal((safeErr as unknown as Record<string, unknown>).stack, undefined);
  });

  it('propagates X-Correlation-Id across AsyncLocalStorage, API responses, auth, CRUD, and AI logs', async () => {
    assert.equal(
      extractSafeCorrelationId(new Headers({ 'x-correlation-id': 'req_trace-998877' })),
      'req_trace-998877'
    );
    const fallbackId = extractSafeCorrelationId(new Headers({ 'x-correlation-id': 'bad space <script>' }));
    assert.notEqual(fallbackId, 'bad space <script>');
    assert.ok(/^[A-Za-z0-9_-]{6,36}$/.test(fallbackId));

    const iso = setupIsolatedTestAuthDb('elevn-obs-api');
    process.env.ELEVN_LOG_LEVEL = 'DEBUG';
    try {
      await withLogCapture(async (captured) => {
        // 1. Failed login through observed API with explicit correlation header
        const badLoginReq = new NextRequest('http://127.0.0.1:3000/api/auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-correlation-id': 'obs-login-fail-01',
          },
          body: JSON.stringify({ email: 'primary-test@elevn.local', password: 'WrongPassword!' }),
        });
        const badLoginRes = await loginPost(badLoginReq);
        assert.equal(badLoginRes.status, 401);
        assert.equal(badLoginRes.headers.get('X-Correlation-Id'), 'obs-login-fail-01');

        const loginLogs = captured.filter((c) => c.entry.correlationId === 'obs-login-fail-01');
        assert.ok(loginLogs.some((c) => c.entry.operation === 'auth.login.failed'));
        assert.ok(loginLogs.some((c) => c.entry.operation === 'api.request' && c.entry.context?.status === 401));
        for (const { line } of loginLogs) {
          assert.ok(!line.includes('WrongPassword!'));
          assert.ok(!line.includes('primary-test@elevn.local'));
        }

        // 2. Authenticated GET /api/goals request correlation propagation
        const goalsReq = new NextRequest('http://127.0.0.1:3000/api/goals?env=real', {
          method: 'GET',
          headers: {
            cookie: iso.cookieHeader,
            'x-correlation-id': 'obs-goals-ok-02',
          },
        });
        const goalsRes = await goalsGet(goalsReq);
        assert.equal(goalsRes.status, 200);
        assert.equal(goalsRes.headers.get('X-Correlation-Id'), 'obs-goals-ok-02');
        assert.ok(
          captured.some(
            (c) =>
              c.entry.correlationId === 'obs-goals-ok-02' &&
              c.entry.event === 'request.completed' &&
              typeof c.entry.durationMs === 'number'
          )
        );

        // 3. Direct request context -> CRUD -> DB transaction correlation & privacy check
        await runWithRequestContext({ correlationId: 'obs-crud-03', method: 'ACTION', route: 'createMatch' }, async () => {
          assert.equal(getActiveCorrelationId(), 'obs-crud-03');
          const res = await createMatchForScope(
            {
              date: '2026-07-04',
              ownTeamName: 'ELEVN Club',
              opponent: 'Observability XI',
              format: 'T20',
              venue: 'Central Oval',
              result: 'Won',
              ballType: 'LEATHER',
              matchEnvironment: 'GROUND',
              pitchType: 'TURF',
              notes: 'CONFIDENTIAL_PRIVATE_NOTE_DO_NOT_LOG',
              batting: { runs: 42, balls: 28, fours: 5, sixes: 1, dismissal: 'Caught' },
            },
            { athleteId: iso.user.athleteId, dataClass: 'REAL', db: iso.db as unknown as AnalyticsDb, sqlite: iso.sqlite }
          );
          assert.equal(res.success, true);
        });

        const crudLogs = captured.filter((c) => c.entry.correlationId === 'obs-crud-03');
        assert.ok(crudLogs.some((c) => c.entry.event === 'crud.match.created' && typeof c.entry.durationMs === 'number'));
        assert.ok(crudLogs.some((c) => c.entry.operation === 'db.transaction'));
        for (const { line } of crudLogs) {
          assert.ok(!line.includes('CONFIDENTIAL_PRIVATE_NOTE_DO_NOT_LOG'));
        }

        // 4. AI deterministic fallback log omits prompt & full conversation text
        await runWithRequestContext({ correlationId: 'obs-ai-04' }, async () => {
          const turn = await executeIntelligenceChatTurn({
            athleteId: iso.user.athleteId,
            dataClass: 'REAL',
            messages: [{ role: 'user', content: 'PRIVATE_USER_CHAT_PROMPT_SHOULD_NOT_APPEAR' }],
            contextData: makeChatContext(),
            persistAthleteExists: true,
            simulateGroqFailure: true,
            db: iso.db as unknown as AnalyticsDb,
            sqlite: iso.sqlite,
          });
          assert.equal(turn.fallbackUsed, true);
        });

        const aiLogs = captured.filter((c) => c.entry.correlationId === 'obs-ai-04');
        assert.ok(aiLogs.some((c) => c.entry.event === 'intelligence.chat.turn' && typeof c.entry.durationMs === 'number'));
        for (const { line } of aiLogs) {
          assert.ok(!line.includes('PRIVATE_USER_CHAT_PROMPT_SHOULD_NOT_APPEAR'));
        }
      });
    } finally {
      iso.cleanup();
    }
  });

  it('tracks duration timers cleanly and escalates slow operations to WARN', async () => {
    const timer = startDurationTimer();
    const elapsed = timer();
    assert.ok(typeof elapsed === 'number' && elapsed >= 0);

    process.env.ELEVN_LOG_LEVEL = 'DEBUG';
    await withLogCapture((captured) => {
      logger.perf('db.transaction', 14.25, { queryCount: 2 }, { slowWarnThresholdMs: 500 });
      logger.perf('db.transaction', 612.8, { queryCount: 2 }, { slowWarnThresholdMs: 500 });

      assert.equal(captured.length, 2);
      assert.equal(captured[0].entry.level, 'DEBUG');
      assert.equal(captured[0].entry.durationMs, 14.25);
      assert.equal(captured[1].entry.level, 'WARN');
      assert.equal(captured[1].entry.durationMs, 612.8);
    });
  });

  it('serves healthy 200 and degraded 503 responses on GET /api/health without leaking paths or secrets', async () => {
    const iso = setupIsolatedTestAuthDb('elevn-obs-health');
    process.env.ELEVN_LOG_LEVEL = 'INFO';
    try {
      const okReq = new NextRequest('http://127.0.0.1:3000/api/health', {
        method: 'GET',
        headers: { 'x-correlation-id': 'obs-health-ok-01' },
      });
      const okRes = await healthGet(okReq);
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('X-Correlation-Id'), 'obs-health-ok-01');
      assert.equal(okRes.headers.get('Cache-Control'), 'no-store');
      const okBody = (await okRes.json()) as Record<string, unknown>;
      assert.equal(okBody.ok, true);
      assert.equal(okBody.status, 'healthy');
      assert.equal(okBody.correlationId, 'obs-health-ok-01');
      const serializedOk = JSON.stringify(okBody);
      assert.ok(!serializedOk.includes('sqlite'));
      assert.ok(!serializedOk.includes('.db'));
      assert.ok(!serializedOk.includes('os.tmpdir'));
    } finally {
      iso.cleanup();
    }

    // Verify corrupted DB triggers FATAL/ERROR log and clean 503 degraded health response
    const prevDbPath = process.env.ELEVN_DB_PATH;
    const corruptPath = path.join(os.tmpdir(), `elevn-corrupt-${Date.now()}.db`);
    fs.writeFileSync(corruptPath, 'NOT_A_VALID_SQLITE_DATABASE_HEADER');
    process.env.ELEVN_DB_PATH = corruptPath;
    closeDbConnection();

    try {
      await withLogCapture(async (captured) => {
        assert.throws(() => getDb());
        assert.ok(captured.some((c) => c.entry.level === 'FATAL' && c.entry.operation === 'db.init.failed'));

        const badReq = new NextRequest('http://127.0.0.1:3000/api/health', {
          method: 'GET',
          headers: { 'x-correlation-id': 'obs-health-fail-02' },
        });
        const badRes = await healthGet(badReq);
        assert.equal(badRes.status, 503);
        const badBody = (await badRes.json()) as { ok: boolean; status: string; checks: { database: { status: string } } };
        assert.equal(badBody.ok, false);
        assert.equal(badBody.status, 'unhealthy');
        assert.equal(badBody.checks.database.status, 'down');
        assert.ok(!JSON.stringify(badBody).includes(corruptPath));
      });
    } finally {
      closeDbConnection();
      if (prevDbPath === undefined) delete process.env.ELEVN_DB_PATH;
      else process.env.ELEVN_DB_PATH = prevDbPath;
      if (fs.existsSync(corruptPath)) {
        try {
          fs.unlinkSync(corruptPath);
        } catch {
          // ignore
        }
      }
    }
  });

  it('logs Phase 11 end-to-end workflows (auth, tracker CRUD, analytics, recommendations, Groq AI, DB query error, invalid API) without leaking sensitive data', async () => {
    const iso = setupIsolatedTestAuthDb('elevn-obs-p11');
    process.env.ELEVN_LOG_LEVEL = 'DEBUG';
    try {
      await withLogCapture(async (captured) => {
        // 1. Login success + Logout flow with cookie & password redaction
        const okLoginRes = await loginPost(
          new NextRequest('http://127.0.0.1:3000/api/auth/login', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-correlation-id': 'obs-p11-login-ok',
            },
            body: JSON.stringify({ email: 'primary-test@elevn.local', password: 'Password123' }),
          })
        );
        assert.equal(okLoginRes.status, 200);
        assert.equal(okLoginRes.headers.get('X-Correlation-Id'), 'obs-p11-login-ok');
        const setCookie = okLoginRes.headers.get('set-cookie') || '';
        const sessionCookieMatch = new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`).exec(setCookie);
        const signedToken = sessionCookieMatch ? sessionCookieMatch[1] : iso.cookieValue;

        const logoutRes = await logoutPost(
          new NextRequest('http://127.0.0.1:3000/api/auth/logout', {
            method: 'POST',
            headers: {
              host: '127.0.0.1:3000',
              origin: 'http://127.0.0.1:3000',
              cookie: `${SESSION_COOKIE_NAME}=${signedToken}`,
              'x-correlation-id': 'obs-p11-logout-ok',
            },
          })
        );
        assert.equal(logoutRes.status, 200);
        assert.equal(logoutRes.headers.get('X-Correlation-Id'), 'obs-p11-logout-ok');

        assert.ok(captured.some((c) => c.entry.correlationId === 'obs-p11-login-ok' && c.entry.operation === 'auth.login.success'));
        assert.ok(captured.some((c) => c.entry.correlationId === 'obs-p11-logout-ok' && c.entry.operation === 'auth.logout'));
        for (const { line } of captured) {
          assert.ok(!line.includes('Password123'));
          assert.ok(!line.includes(signedToken));
        }

        // 2. Match update, Training create/update, Recovery & Nutrition CRUD + strict PII privacy
        const scope = {
          athleteId: iso.user.athleteId,
          dataClass: 'REAL' as const,
          db: iso.db as unknown as AnalyticsDb,
          sqlite: iso.sqlite,
        };

        await runWithRequestContext({ correlationId: 'obs-p11-crud-01' }, async () => {
          const mCreated = await createMatchForScope(
            {
              date: '2026-07-01',
              ownTeamName: 'ELEVN XI',
              opponent: 'Titans',
              format: 'T20',
              venue: 'Home Ground',
              result: 'Won',
              ballType: 'LEATHER',
              matchEnvironment: 'GROUND',
              pitchType: 'TURF',
              notes: 'CONFIDENTIAL_MATCH_NOTE_881',
              batting: { runs: 31, balls: 20, fours: 3, sixes: 1, dismissal: 'Not Out' },
            },
            scope
          );
          assert.equal(mCreated.success, true);
          if (mCreated.success) {
            const mUpdated = await updateMatchForScope(
              mCreated.data.match.id,
              {
                date: '2026-07-01',
                ownTeamName: 'ELEVN XI',
                opponent: 'Titans',
                format: 'T20',
                venue: 'Home Ground',
                result: 'Won',
                ballType: 'LEATHER',
                matchEnvironment: 'GROUND',
                pitchType: 'TURF',
                notes: 'CONFIDENTIAL_MATCH_NOTE_881',
                batting: { runs: 45, balls: 29, fours: 5, sixes: 1, dismissal: 'Caught' },
              },
              scope
            );
            assert.equal(mUpdated.success, true);
          }

          const tCreated = await createTrainingSessionForScope(
            {
              date: '2026-07-02',
              durationMinutes: 60,
              activityType: 'gym',
              rpe: 7,
              notes: 'SECRET_TRAINING_DIARY_882',
            },
            scope
          );
          assert.equal(tCreated.success, true);
          if (tCreated.success) {
            const tUpdated = await updateTrainingSessionForScope(
              tCreated.data.id,
              {
                date: '2026-07-02',
                durationMinutes: 75,
                activityType: 'gym',
                rpe: 8,
                notes: 'SECRET_TRAINING_DIARY_882',
              },
              scope
            );
            assert.equal(tUpdated.success, true);
          }

          const recCreated = await createRecoveryRecordForScope(
            {
              date: '2026-07-03',
              energy: 7,
              fatigue: 8,
              soreness: 6,
              stress: 5,
              notes: 'PRIVATE_RECOVERY_NOTE_883',
            },
            scope
          );
          assert.equal(recCreated.success, true);

          const nutCreated = await createNutritionRecordForScope(
            {
              date: '2026-07-03',
              mealType: 'daily_total',
              calories: 3456,
              proteinG: 211,
              carbohydratesG: 399,
              waterMl: 4200,
              notes: 'PRIVATE_MEAL_NOTE_884',
            },
            scope
          );
          assert.equal(nutCreated.success, true);
        });

        const crudEvents = captured.filter((c) => c.entry.correlationId === 'obs-p11-crud-01');
        assert.ok(crudEvents.some((c) => c.entry.event === 'crud.match.created'));
        assert.ok(crudEvents.some((c) => c.entry.event === 'crud.match.updated'));
        assert.ok(crudEvents.some((c) => c.entry.event === 'crud.training.created'));
        assert.ok(crudEvents.some((c) => c.entry.event === 'crud.training.updated'));
        assert.ok(crudEvents.some((c) => c.entry.event === 'crud.recovery.created'));
        assert.ok(crudEvents.some((c) => c.entry.event === 'crud.nutrition.created'));
        for (const { entry, line } of crudEvents) {
          assert.ok(!line.includes('CONFIDENTIAL_MATCH_NOTE_881'));
          assert.ok(!line.includes('SECRET_TRAINING_DIARY_882'));
          assert.ok(!line.includes('PRIVATE_RECOVERY_NOTE_883'));
          assert.ok(!line.includes('PRIVATE_MEAL_NOTE_884'));
          const payloadText = `${entry.message} ${JSON.stringify(entry.context ?? {})} ${JSON.stringify(entry.error ?? {})}`;
          assert.ok(!payloadText.includes('3456'));
          assert.ok(!payloadText.includes('211'));
        }

        // 3. Analytics APIs emit query durations, analytics perf timings, and matching correlation IDs
        const analyticsChecks: Array<[string, (req: NextRequest) => Promise<Response>, string]> = [
          ['/api/analytics/cricket?env=real', cricketGet, 'obs-p11-ana-c'],
          ['/api/analytics/athletic?env=real', athleticGet, 'obs-p11-ana-a'],
          ['/api/analytics/wellness?env=real', wellnessGet, 'obs-p11-ana-w'],
          ['/api/analytics/baselines?env=real', baselinesGet, 'obs-p11-ana-b'],
          ['/api/analytics/relationships?env=real', relationshipsGet, 'obs-p11-ana-r'],
        ];
        for (const [urlPath, handler, cid] of analyticsChecks) {
          const res = await handler(
            new NextRequest(`http://127.0.0.1:3000${urlPath}`, {
              method: 'GET',
              headers: { cookie: iso.cookieHeader, 'x-correlation-id': cid },
            })
          );
          assert.equal(res.status, 200);
          assert.equal(res.headers.get('X-Correlation-Id'), cid);
          assert.ok(
            captured.some((c) => c.entry.correlationId === cid && c.entry.operation.startsWith('analytics.')),
            `Expected analytics perf log for ${urlPath}`
          );
          assert.ok(
            captured.some((c) => c.entry.correlationId === cid && c.entry.operation === 'db.query'),
            `Expected db.query perf log for ${urlPath}`
          );
        }

        // 4. Invalid API requests return typed 400/403 with matching correlation ID and zero stack traces
        const badDomainRes = await baselinesGet(
          new NextRequest('http://127.0.0.1:3000/api/analytics/baselines?domain=bogus', {
            method: 'GET',
            headers: { cookie: iso.cookieHeader, 'x-correlation-id': 'obs-p11-bad-400' },
          })
        );
        assert.equal(badDomainRes.status, 400);
        assert.equal(badDomainRes.headers.get('X-Correlation-Id'), 'obs-p11-bad-400');

        const badScopeRes = await goalsGet(
          new NextRequest('http://127.0.0.1:3000/api/goals?dataClass=TEST', {
            method: 'GET',
            headers: { cookie: iso.cookieHeader, 'x-correlation-id': 'obs-p11-bad-403' },
          })
        );
        assert.equal(badScopeRes.status, 403);
        assert.equal(badScopeRes.headers.get('X-Correlation-Id'), 'obs-p11-bad-403');
        assert.ok(
          captured.some(
            (c) =>
              c.entry.correlationId === 'obs-p11-bad-403' &&
              c.entry.level === 'WARN' &&
              c.entry.category === 'AUTHORIZATION_ERROR'
          )
        );

        // 5. Recommendation generation + status transition logging without exposing feedback notes
        for (let i = 1; i <= 4; i += 1) {
          await createRecoveryRecordForScope(
            {
              date: `2026-06-2${i}`,
              energy: i === 4 ? 3 : 8,
              fatigue: i === 4 ? 9 : 3,
              soreness: 4,
              stress: 3,
            },
            scope
          );
        }
        await runWithRequestContext({ correlationId: 'obs-p11-rec-01' }, async () => {
          const recOutcome = await generateDailyRecommendation({
            athleteId: iso.user.athleteId,
            dataClass: 'REAL',
            referenceDate: '2026-06-24',
            db: scope.db,
            sqlite: iso.sqlite,
          });
          assert.equal(recOutcome.generated, true);
          if (recOutcome.recommendationId) {
            updateRecommendationStatusAndFeedback({
              recommendationId: recOutcome.recommendationId,
              athleteId: iso.user.athleteId,
              dataClass: 'REAL',
              status: 'accepted',
              userFeedbackNote: 'PRIVATE_REC_FEEDBACK_885',
              db: scope.db,
              sqlite: iso.sqlite,
            });
          }
        });
        const recLogs = captured.filter((c) => c.entry.correlationId === 'obs-p11-rec-01');
        assert.ok(captured.some((c) => c.entry.event === 'intelligence.recommendation.created'));
        assert.ok(
          recLogs.some(
            (c) =>
              c.entry.event === 'intelligence.recommendation.created' ||
              c.entry.event === 'intelligence.recommendation.updated'
          )
        );
        assert.ok(recLogs.some((c) => c.entry.event === 'intelligence.recommendation.status_updated'));
        for (const { line } of recLogs) {
          assert.ok(!line.includes('PRIVATE_REC_FEEDBACK_885'));
        }

        // 6. Groq mocked success & timeout error logging
        await runWithRequestContext({ correlationId: 'obs-p11-groq-ok' }, async () => {
          const okTurn = await executeIntelligenceChatTurn({
            athleteId: iso.user.athleteId,
            dataClass: 'REAL',
            messages: [{ role: 'user', content: 'PRIVATE_GROQ_QUESTION_886' }],
            contextData: makeChatContext(),
            persistAthleteExists: true,
            db: scope.db,
            sqlite: iso.sqlite,
            groqClientOverride: {
              chat: {
                completions: {
                  create: async () => ({
                    choices: [{ message: { content: 'Based on your logged matches, continue monitoring recovery trends.' } }],
                  }),
                },
              },
            },
          });
          assert.ok(okTurn.reply.length > 0);
        });
        assert.ok(captured.some((c) => c.entry.correlationId === 'obs-p11-groq-ok' && c.entry.operation === 'ai.groq.request'));

        await runWithRequestContext({ correlationId: 'obs-p11-groq-timeout' }, async () => {
          const timeoutTurn = await executeIntelligenceChatTurn({
            athleteId: iso.user.athleteId,
            dataClass: 'REAL',
            messages: [{ role: 'user', content: 'PRIVATE_GROQ_TIMEOUT_Q_887' }],
            contextData: makeChatContext(),
            persistAthleteExists: true,
            groqTimeoutMs: 15,
            db: scope.db,
            sqlite: iso.sqlite,
            groqClientOverride: {
              chat: {
                completions: {
                  create: () => new Promise(() => {}),
                },
              },
            },
          });
          assert.equal(timeoutTurn.fallbackUsed, true);
        });
        assert.ok(
          captured.some(
            (c) =>
              c.entry.correlationId === 'obs-p11-groq-timeout' &&
              c.entry.category === 'TIMEOUT_ERROR' &&
              c.entry.level === 'WARN'
          )
        );
        for (const { line } of captured) {
          assert.ok(!line.includes('PRIVATE_GROQ_QUESTION_886'));
          assert.ok(!line.includes('PRIVATE_GROQ_TIMEOUT_Q_887'));
        }

        // 7. Standalone SQLite read query failure logs cleanly without SQL or host path leaks
        await runWithRequestContext({ correlationId: 'obs-p11-query-fail' }, () => {
          const brokenCache = createScopedDatasetCache(
            {
              select: () => {
                throw Object.assign(new Error('SQLITE_ERROR: no such table C:\\secret\\elevn.db'), {
                  code: 'SQLITE_ERROR',
                });
              },
            } as unknown as AnalyticsDb,
            iso.user.athleteId,
            'REAL'
          );
          assert.throws(() => brokenCache.matches());
        });
        const queryFailLogs = captured.filter((c) => c.entry.correlationId === 'obs-p11-query-fail');
        assert.ok(queryFailLogs.some((c) => c.entry.operation === 'db.query.failed' && c.entry.level === 'ERROR'));
        for (const { line } of queryFailLogs) {
          assert.ok(!line.includes('C:\\secret\\'));
        }
      });
    } finally {
      iso.cleanup();
    }
  });
});
