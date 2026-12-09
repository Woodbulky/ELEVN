import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime';
import Database from 'better-sqlite3';
import { NextRequest, NextResponse } from 'next/server';

import { closeDbConnection, getDb, schema } from '@/lib/db';
import {
  isDemoModeAllowed,
  isForbiddenAppTreePath,
  resolveConfiguredDatabasePath,
  validateRuntimeEnvironment,
} from '@/lib/env';
import { attachSessionCookie } from '@/lib/auth/session';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { REAL_ATHLETE_ID } from '@/lib/environment-constants';
import { createMatchForScope, createTrainingSessionForScope } from '@/services/data/crud-service';
import { getCricketPerformanceAnalytics } from '@/services/analytics';
import { createVerifiedBackup } from '@/services/backup';
import {
  enqueueBackgroundJob,
  executeIntelligenceChatTurn,
  processQueuedIntelligenceJobs,
} from '@/services/intelligence';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { GET as sessionGet } from '@/app/api/auth/session/route';
import { GET as cricketAnalyticsGet } from '@/app/api/analytics/cricket/route';
import { GET as getHealthApi } from '@/app/api/health/route';
import manifest from '@/app/manifest';
import { Sidebar } from '@/components/layout/Sidebar';
import nextConfig from '../next.config';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

(globalThis as unknown as { React: typeof React }).React = React;

const mockRouter: AppRouterInstance = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
};

function withEnvSnapshot<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T> | T
): Promise<T> {
  const keys = Object.keys(overrides);
  const previous: Record<string, string | undefined> = {};
  for (const key of keys) {
    previous[key] = process.env[key];
    const nextVal = overrides[key];
    if (nextVal === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = nextVal;
    }
  }

  return Promise.resolve(fn()).finally(() => {
    for (const key of keys) {
      const prevVal = previous[key];
      if (prevVal === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = prevVal;
      }
    }
  });
}

describe('Prompt 33 — Deployment Architecture & Production Environment Readiness', () => {
  it('validates environment variables strictly without leaking secrets and blocks unsafe paths', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elevn-p33-env-'));
    try {
      const safeDb = path.join(tmpDir, 'prod.db');
      const safeBackupDir = path.join(tmpDir, 'backups');
      const safeRateLimit = path.join(tmpDir, 'rate-limit.json');
      const secretVal = 'prod_secret_9876543210_minimum_32_characters_required';
      const cronVal = 'cron_runner_secret_24_chars_min';

      // Valid strict production setup passes with zero errors and never leaks secret strings
      await withEnvSnapshot(
        {
          NODE_ENV: 'production',
          ELEVN_AUTH_SECRET: secretVal,
          AUTH_SECRET: undefined,
          ELEVN_CRON_SECRET: cronVal,
          ELEVN_DB_PATH: safeDb,
          ELEVN_DEV_DB_PATH: path.join(tmpDir, 'dev.db'),
          ELEVN_BACKUP_DIR: safeBackupDir,
          ELEVN_RATE_LIMIT_STORE: safeRateLimit,
          ELEVN_FORCE_HTTPS_COOKIES: 'true',
          ELEVN_ALLOW_DEMO_MODE: 'true',
          ELEVN_LOG_LEVEL: 'INFO',
          ELEVN_LOG_FORMAT: 'json',
        },
        () => {
          const report = validateRuntimeEnvironment({ strict: true, checkFilesystem: true });
          assert.equal(report.ok, true, `Expected valid config, got: ${JSON.stringify(report.errors)}`);
          assert.equal(report.env, 'production');
          assert.equal(report.summary.databaseConfiguredExplicitly, true);
          assert.equal(report.summary.authSecretSource, 'env');
          assert.equal(report.summary.cronSecretConfigured, true);
          assert.equal(report.summary.httpsCookiesForced, true);
          const serialized = JSON.stringify(report);
          assert.equal(serialized.includes(secretVal), false);
          assert.equal(serialized.includes(cronVal), false);
        }
      );

      // Missing ELEVN_AUTH_SECRET or weak secret fails strict production validation
      await withEnvSnapshot(
        {
          NODE_ENV: 'production',
          ELEVN_AUTH_SECRET: 'too_short',
          AUTH_SECRET: undefined,
          ELEVN_CRON_SECRET: 'short_cron',
          ELEVN_DB_PATH: ':memory:',
          ELEVN_LOG_LEVEL: 'VERBOSE',
          ELEVN_LOG_FORMAT: 'xml',
          ELEVN_FORCE_HTTPS_COOKIES: 'yes',
          ELEVN_BACKUP_RETENTION_DAILY: '0',
        },
        () => {
          const report = validateRuntimeEnvironment({ strict: true });
          assert.equal(report.ok, false);
          assert.ok(report.errors.some((e) => e.includes('ELEVN_AUTH_SECRET')));
          assert.ok(report.errors.some((e) => e.includes('ELEVN_CRON_SECRET')));
          assert.ok(report.errors.some((e) => e.includes('":memory:"')));
          assert.ok(report.errors.some((e) => e.includes('ELEVN_LOG_LEVEL')));
          assert.ok(report.errors.some((e) => e.includes('ELEVN_LOG_FORMAT')));
          assert.ok(report.errors.some((e) => e.includes('ELEVN_FORCE_HTTPS_COOKIES')));
          assert.ok(report.errors.some((e) => e.includes('ELEVN_BACKUP_RETENTION_DAILY')));
        }
      );

      // Overlaps between dev/prod DB paths or public directory paths are rejected
      assert.equal(isForbiddenAppTreePath(path.join(process.cwd(), 'public', 'elevn.db')), true);
      assert.equal(isForbiddenAppTreePath(path.join(process.cwd(), 'src', 'elevn.db')), true);
      assert.equal(isForbiddenAppTreePath(path.join(process.cwd(), '.next', 'elevn.db')), true);
      assert.equal(isForbiddenAppTreePath(safeDb), false);

      await withEnvSnapshot(
        {
          NODE_ENV: 'production',
          ELEVN_AUTH_SECRET: secretVal,
          ELEVN_DB_PATH: path.join(tmpDir, 'shared.db'),
          ELEVN_DEV_DB_PATH: path.join(tmpDir, 'shared.db'),
          ELEVN_BACKUP_DIR: path.join(process.cwd(), 'public', 'backups'),
          ELEVN_RATE_LIMIT_STORE: path.join(process.cwd(), 'src', 'rate.json'),
        },
        () => {
          const report = validateRuntimeEnvironment({ strict: true });
          assert.equal(report.ok, false);
          assert.ok(report.errors.some((e) => e.includes('ELEVN_DEV_DB_PATH')));
          assert.ok(report.errors.some((e) => e.includes('ELEVN_BACKUP_DIR')));
          assert.ok(report.errors.some((e) => e.includes('ELEVN_RATE_LIMIT_STORE')));
        }
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('honors ELEVN_DB_PATH under NODE_ENV=production while blocking public web directory placement', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elevn-p33-db-'));
    try {
      const prodDbPath = path.join(tmpDir, 'persistent-prod.db');
      await withEnvSnapshot(
        {
          NODE_ENV: 'production',
          ELEVN_DB_PATH: prodDbPath,
        },
        () => {
          assert.equal(resolveConfiguredDatabasePath(), path.resolve(prodDbPath));
        }
      );

      assert.throws(() =>
        resolveConfiguredDatabasePath(path.join(process.cwd(), 'public', 'leak.db'))
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces conditional HSTS, HTTPS cookie flags, and optional Demo sandbox lockout', async () => {
    const ctx = setupIsolatedTestAuthDb('elevn-p33-sec');
    try {
      await withEnvSnapshot(
        {
          NODE_ENV: 'production',
          ELEVN_FORCE_HTTPS_COOKIES: 'true',
          ELEVN_ALLOW_DEMO_MODE: 'false',
        },
        async () => {
          assert.equal(isDemoModeAllowed(), false);

          const headersList = await nextConfig.headers!();
          const rootHeaders = new Map(headersList[0].headers.map((h) => [h.key.toLowerCase(), h.value]));
          assert.equal(
            rootHeaders.get('strict-transport-security'),
            'max-age=31536000; includeSubDomains'
          );

          const resp = attachSessionCookie(
            NextResponse.json({ ok: true }),
            new NextRequest('http://127.0.0.1:3000/api/auth/login'),
            ctx.cookieValue
          );
          const cookieMeta = resp.cookies.get(SESSION_COOKIE_NAME);
          assert.equal(cookieMeta?.httpOnly, true);
          assert.equal(cookieMeta?.secure, true);
          assert.equal(cookieMeta?.sameSite, 'lax');

          const blockedDemoScope = resolveAuthenticatedApiScope(
            new NextRequest('http://127.0.0.1:3000/api/analytics/cricket?env=demo', {
              headers: { cookie: ctx.cookieHeader },
            })
          );
          assert.equal(blockedDemoScope.ok, false);
          if (!blockedDemoScope.ok) {
            assert.equal(blockedDemoScope.response.status, 403);
          }

          // Sidebar hides Demo switcher button cleanly when demoModeEnabled=false
          const sidebarMarkup = renderToStaticMarkup(
            React.createElement(
              AppRouterContext.Provider,
              { value: mockRouter },
              React.createElement(Sidebar, {
                envState: {
                  authenticated: true,
                  mode: 'real',
                  dataClass: 'REAL',
                  athleteId: REAL_ATHLETE_ID,
                  athleteName: 'Primary Athlete',
                  userEmail: 'primary@elevn.local',
                  userName: 'Primary Athlete',
                  userRole: 'athlete',
                  demoModeEnabled: false,
                  matchCountsByClass: { REAL: 1, DEMO: 0, TEST: 0, UNKNOWN: 0 },
                },
              })
            )
          );
          assert.equal(sidebarMarkup.includes('>Real<'), true);
          assert.equal(sidebarMarkup.includes('>Demo<'), false);
        }
      );

      // Without forced HTTPS (local HTTP development), HSTS is omitted cleanly
      await withEnvSnapshot({ ELEVN_FORCE_HTTPS_COOKIES: 'false' }, async () => {
        const headersList = await nextConfig.headers!();
        const rootHeaders = new Map(headersList[0].headers.map((h) => [h.key.toLowerCase(), h.value]));
        assert.equal(rootHeaders.has('strict-transport-security'), false);
      });
    } finally {
      ctx.cleanup();
    }
  });

  it('runs end-to-end persistence, analytics, background queue, backup, and health checks under production config', async () => {
    const ctx = setupIsolatedTestAuthDb('elevn-p33-e2e');
    const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'elevn-p33-bk-'));
    try {
      const currentDbPath = process.env.ELEVN_DB_PATH!;
      await withEnvSnapshot(
        {
          NODE_ENV: 'production',
          ELEVN_AUTH_SECRET: 'prod_smoke_secret_key_0123456789_abcdef_minimum',
          ELEVN_DB_PATH: currentDbPath,
          ELEVN_BACKUP_DIR: tmpBackupDir,
          ELEVN_ALLOW_DEMO_MODE: 'true',
          ELEVN_LOG_LEVEL: 'ERROR',
        },
        async () => {
          // 1. Health endpoint reflects ready SQLite + valid configuration cleanly
          const healthRes = await getHealthApi(
            new NextRequest('http://127.0.0.1:3000/api/health')
          );
          assert.equal(healthRes.status, 200);
          const healthBody = (await healthRes.json()) as {
            ok: boolean;
            checks: {
              database: { status: string };
              readiness: { status: string };
              configuration: { status: string };
            };
          };
          assert.equal(healthBody.ok, true);
          assert.equal(healthBody.checks.database.status, 'up');
          assert.equal(healthBody.checks.readiness.status, 'ready');
          assert.equal(healthBody.checks.configuration.status, 'valid');
          assert.equal(JSON.stringify(healthBody).includes(currentDbPath), false);

          // 1b. Real login/session/analytics HTTP flow under NODE_ENV=production
          const loginRes = await loginPost(
            new NextRequest('http://127.0.0.1:3000/api/auth/login', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                email: 'primary-test@elevn.local',
                password: 'Password123',
              }),
            })
          );
          assert.equal(loginRes.status, 200);
          const loginCookie = loginRes.cookies.get(SESSION_COOKIE_NAME)?.value;
          assert.ok(loginCookie);

          const sessRes = await sessionGet(
            new NextRequest('http://127.0.0.1:3000/api/auth/session', {
              headers: { cookie: `${SESSION_COOKIE_NAME}=${loginCookie}` },
            })
          );
          assert.equal(sessRes.status, 200);
          const sessJson = (await sessRes.json()) as { authenticated: boolean; user?: { email: string } };
          assert.equal(sessJson.authenticated, true);
          assert.equal(sessJson.user?.email, 'primary-test@elevn.local');

          // 2. Match & training writes persist + enqueue background analysis under production env
          const matchRes = await createMatchForScope(
            {
              date: '2026-07-02',
              ownTeamName: 'ELEVN Production XI',
              opponent: 'City Strikers',
              format: 'T20',
              matchEnvironment: 'GROUND',
              venue: 'Central Ground',
              result: 'WON',
              ballType: 'LEATHER',
              pitchType: 'TURF',
              matchOvers: 20,
              batting: { runs: 61, balls: 38, fours: 7, sixes: 2, dismissal: 'Caught' },
            },
            { athleteId: REAL_ATHLETE_ID, dataClass: 'REAL', asyncBackground: true }
          );
          assert.equal(matchRes.success, true);

          const trainRes = await createTrainingSessionForScope(
            {
              date: '2026-07-03',
              activityType: 'batting',
              durationMinutes: 75,
              rpe: 7,
              notes: 'Powerplay boundary pacing',
            },
            { athleteId: REAL_ATHLETE_ID, dataClass: 'REAL', asyncBackground: true }
          );
          assert.equal(trainRes.success, true);

          // 3. Analytics REST endpoint, AI provider fallback resilience & background queue under production env
          const analyticsApiRes = await cricketAnalyticsGet(
            new NextRequest('http://127.0.0.1:3000/api/analytics/cricket', {
              headers: { cookie: `${SESSION_COOKIE_NAME}=${loginCookie}` },
            })
          );
          assert.equal(analyticsApiRes.status, 200);

          const cricketAnalytics = await getCricketPerformanceAnalytics({
            athleteId: REAL_ATHLETE_ID,
            dataClass: 'REAL',
          });
          assert.ok(cricketAnalytics.report.cohorts.length >= 1);

          const chatFallback = await executeIntelligenceChatTurn({
            athleteId: REAL_ATHLETE_ID,
            dataClass: 'REAL',
            messages: [{ role: 'user', content: 'How did my recent batting perform?' }],
            contextData: {
              environment: { mode: 'real', dataClass: 'REAL' },
              athlete: {
                name: 'Primary Test Athlete',
                role: 'Batter',
                battingStyle: 'Right-hand',
                bowlingStyle: 'None',
                level: 'Club',
              },
              currentState: {
                battingSR: 160.5,
                battingBaseline: null,
                battingDeviation: null,
                bowlingEcon: null,
                bowlingBaseline: null,
                bowlingDeviation: null,
                load7d: 525,
                load28d: 525,
                acwr: null,
                acwrClass: 'Insufficient history',
                loadTrend: 'Stable',
                latestSleep: null,
                sleepBaseline: null,
                sleepDeviation: null,
                latestRecoveryScore: null,
                recoveryBaseline: null,
                matchCount: 2,
                sessionCount: 1,
              },
              recentMatches: [],
              recentInsights: [],
              contextGroups: [],
            },
            groqClientOverride: {
              chat: {
                completions: {
                  create: async () => {
                    throw new Error('Upstream Groq 503 Service Unavailable');
                  },
                },
              },
            },
          });
          assert.equal(chatFallback.fallbackUsed, true);
          assert.ok(chatFallback.reply.length > 0);

          enqueueBackgroundJob({
            jobKind: 'ai_report',
            athleteId: REAL_ATHLETE_ID,
            dataClass: 'REAL',
            referenceDate: '2026-07-03',
            forceNew: true,
          });
          const drain = await processQueuedIntelligenceJobs({
            athleteId: REAL_ATHLETE_ID,
            dataClass: 'REAL',
          });
          assert.ok(drain.processed.length >= 2);
          assert.ok(drain.processed.every((j) => j.lifecycleStatus === 'COMPLETED'));

          // 4. Online WAL-safe backup captures newly written WAL rows cleanly while DB handle stays open
          const db = getDb();
          assert.ok(db.select().from(schema.matches).all().length >= 2);
          const backupOutcome = await createVerifiedBackup({
            category: 'pre-migration',
            backupDir: tmpBackupDir,
            dbPath: currentDbPath,
          });
          assert.equal(backupOutcome.ok, true);
          assert.equal(backupOutcome.entry.integrityCheckResult, 'ok');
          assert.ok(backupOutcome.entry.sha256Checksum);
          assert.ok(backupOutcome.filePath);

          const backupDb = new Database(backupOutcome.filePath!, { readonly: true, fileMustExist: true });
          try {
            const backedMatch = backupDb
              .prepare("SELECT own_team_name as ownTeamName FROM matches WHERE own_team_name = 'ELEVN Production XI'")
              .get() as { ownTeamName: string } | undefined;
            const backedSession = backupDb
              .prepare("SELECT notes FROM activity_sessions WHERE notes = 'Powerplay boundary pacing'")
              .get() as { notes: string } | undefined;
            assert.equal(backedMatch?.ownTeamName, 'ELEVN Production XI');
            assert.equal(backedSession?.notes, 'Powerplay boundary pacing');
          } finally {
            backupDb.close();
          }

          // 5. PWA manifest & sw.js production cache directives
          const appManifest = manifest();
          assert.equal(appManifest.display, 'standalone');
          assert.equal(appManifest.start_url, '/');
          const headerRules = await nextConfig.headers!();
          const swRule = headerRules.find((r) => r.source === '/sw.js');
          assert.ok(swRule);
          assert.equal(
            swRule.headers.find((h) => h.key === 'Cache-Control')?.value,
            'no-cache, no-store, must-revalidate'
          );
          assert.equal(swRule.headers.find((h) => h.key === 'Service-Worker-Allowed')?.value, '/');
        }
      );
    } finally {
      closeDbConnection();
      fs.rmSync(tmpBackupDir, { recursive: true, force: true });
      ctx.cleanup();
    }
  });

  it('maintains repository security hygiene across .env.example, .gitignore, CI workflow, and ops docs', () => {
    const root = process.cwd();
    const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
    const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    const ciWorkflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    const opsDocs = fs.readFileSync(path.join(root, 'docs', 'deployment-and-operations.md'), 'utf8');

    assert.ok(envExample.includes('ELEVN_AUTH_SECRET='));
    assert.ok(envExample.includes('ELEVN_DB_PATH='));
    assert.ok(envExample.includes('ELEVN_BACKUP_DIR='));
    assert.equal(/gsk_[A-Za-z0-9]{10,}/.test(envExample), false);

    assert.ok(gitignore.includes('.env.local'));
    assert.ok(gitignore.includes('.elevn-auth-secret*'));
    assert.ok(gitignore.includes('.elevn-rate-limit.json*'));

    assert.ok(ciWorkflow.includes('npm run typecheck'));
    assert.ok(ciWorkflow.includes('npm run lint'));
    assert.ok(ciWorkflow.includes('npm run test:unit'));
    assert.ok(ciWorkflow.includes('npm run test:integration'));
    assert.ok(ciWorkflow.includes('npm run test:e2e'));
    assert.ok(ciWorkflow.includes('npm run build'));

    assert.ok(opsDocs.includes('SQLite Online Backup API') || opsDocs.includes("SQLite's Online Backup API"));
    assert.ok(opsDocs.includes('Rollback Procedure'));
  });
});
