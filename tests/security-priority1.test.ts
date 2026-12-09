import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import { schema } from '@/lib/db';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import * as matchesActions from '@/actions/matches';
import * as trainingActions from '@/actions/training';
import * as wellnessActions from '@/actions/wellness';
import * as intelligenceActions from '@/actions/intelligence';
import {
  executeIntelligenceChatTurn,
  type IntelligenceContext,
} from '@/services/intelligence';
import { PATCH as goalsPatch, POST as goalsPost, GET as goalsGet } from '@/app/api/goals/route';
import {
  GET as recsGet,
  PATCH as recsPatch,
  POST as recsPost,
} from '@/app/api/intelligence/recommendations/route';
import {
  GET as triggersGet,
  POST as triggersPost,
} from '@/app/api/intelligence/triggers/route';
import nextConfig from '../next.config';

const NOW = '2026-06-05T10:00:00.000Z';

function makeStubContext(athleteId: string, dataClass: 'REAL' | 'DEMO'): IntelligenceContext {
  return {
    environment: { mode: dataClass === 'DEMO' ? 'demo' : 'real', dataClass },
    athlete: {
      name: athleteId,
      role: 'All-Rounder',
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
      acwrClass: 'No data',
      loadTrend: 'No data',
      latestSleep: null,
      sleepBaseline: null,
      sleepDeviation: null,
      latestRecoveryScore: null,
      recoveryBaseline: null,
      matchCount: 0,
      sessionCount: 0,
    },
    recentMatches: [],
    recentInsights: [],
    contextGroups: [],
  };
}

describe('Priority 1 Security Controls & Boundary Hardening', () => {
  it('removes test-only scopeOverride helpers from "use server" action modules', () => {
    const forbiddenExports = [
      'createMatchForScope',
      'updateMatchForScope',
      'deleteMatchForScope',
      'getMatchForScope',
      'getMatchesForScope',
      'createTrainingSessionForScope',
      'executeIntelligenceChatTurn',
      'buildSystemPrompt',
    ];

    for (const key of forbiddenExports) {
      assert.equal(key in matchesActions, false, `matchesActions must not export ${key}`);
      assert.equal(key in trainingActions, false, `trainingActions must not export ${key}`);
      assert.equal(key in wellnessActions, false, `wellnessActions must not export ${key}`);
      assert.equal(key in intelligenceActions, false, `intelligenceActions must not export ${key}`);
    }

    assert.equal(typeof matchesActions.createMatch, 'function');
    assert.equal(typeof trainingActions.createTrainingSession, 'function');
    assert.equal(typeof wellnessActions.createSleepRecord, 'function');
    assert.equal(typeof intelligenceActions.chatWithElevn, 'function');

    for (const relPath of [
      'src/actions/matches.ts',
      'src/actions/training.ts',
      'src/actions/wellness.ts',
      'src/actions/intelligence.ts',
    ]) {
      const src = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
      assert.equal(
        src.includes('scopeOverride'),
        false,
        `${relPath} must not contain client-callable scopeOverride parameters`
      );
    }
  });

  it('enforces strict entity ownership on recommendation creation and chat session continuation', async () => {
    const auth = setupIsolatedTestAuthDb('sec-p1-own');
    try {
      const targetEntityId = 'real-api-match-1';

      // Attempting to reference a REAL match while scoped to DEMO must return 404 whether target is set or omitted
      for (const bodyPayload of [
        { type: 'immediate', target: 'match', entityId: targetEntityId, env: 'demo' },
        { type: 'immediate', target: 'training', entityId: targetEntityId, env: 'demo' },
        { type: 'immediate', entityId: targetEntityId, env: 'demo' },
      ]) {
        const res = await recsPost(
          new NextRequest('http://127.0.0.1:3000/api/intelligence/recommendations', {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
            body: JSON.stringify(bodyPayload),
          })
        );
        assert.equal(res.status, 404);
      }

      // Unauthenticated Server Action generateStructuredRecommendation rejects missing session cleanly
      const badMatchRec = await intelligenceActions.generateStructuredRecommendation(
        { matchId: 'foreign-or-missing-match-id', confidence: { level: 'moderate' } },
        null
      );
      assert.equal(badMatchRec.success, false);
      assert.match(badMatchRec.error || '', /authentication required/i);
    } finally {
      auth.cleanup();
    }

    // Chat session continuation isolation in an ephemeral SQLite DB
    const sqlite = new Database(':memory:');
    initializeDatabase(sqlite);
    const memDb = drizzle(sqlite, { schema });

    for (const id of ['ath-a', 'ath-b']) {
      memDb
        .insert(schema.athletes)
        .values({
          id,
          name: id,
          dataClass: 'REAL',
          source: 'manual',
          recordStatus: 'active',
          recordedAt: NOW,
          updatedAt: NOW,
        })
        .run();
    }

    const turnA = await executeIntelligenceChatTurn({
      athleteId: 'ath-a',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'Summarize my baseline status' }],
      contextData: makeStubContext('ath-a', 'REAL'),
      simulateGroqFailure: true,
      sqlite,
      db: memDb as unknown as Parameters<typeof executeIntelligenceChatTurn>[0]['db'],
    });
    assert.ok(turnA.sessionId);

    const beforeMsgs = memDb
      .select()
      .from(schema.conversationMessages)
      .where(eq(schema.conversationMessages.sessionId, turnA.sessionId!))
      .all();

    // Athlete B attempts to supply Athlete A's sessionId -> must spawn fresh owned session and never modify A's session
    const turnB = await executeIntelligenceChatTurn({
      athleteId: 'ath-b',
      dataClass: 'REAL',
      sessionId: turnA.sessionId,
      messages: [{ role: 'user', content: 'Append into session A' }],
      contextData: makeStubContext('ath-b', 'REAL'),
      simulateGroqFailure: true,
      sqlite,
      db: memDb as unknown as Parameters<typeof executeIntelligenceChatTurn>[0]['db'],
    });
    assert.ok(turnB.sessionId);
    assert.notEqual(turnB.sessionId, turnA.sessionId);

    const afterMsgs = memDb
      .select()
      .from(schema.conversationMessages)
      .where(eq(schema.conversationMessages.sessionId, turnA.sessionId!))
      .all();
    assert.equal(afterMsgs.length, beforeMsgs.length);
  });

  it('enforces Content-Type, same-origin headers, JSON validity, payload limits, and TEST isolation', async () => {
    const auth = setupIsolatedTestAuthDb('sec-p1-guards');
    try {
      const mutationEndpoints = [
        { name: 'POST /api/goals', fn: goalsPost, url: 'http://127.0.0.1:3000/api/goals?env=demo', method: 'POST' },
        { name: 'PATCH /api/goals', fn: goalsPatch, url: 'http://127.0.0.1:3000/api/goals?env=demo', method: 'PATCH' },
        {
          name: 'POST /api/intelligence/recommendations',
          fn: recsPost,
          url: 'http://127.0.0.1:3000/api/intelligence/recommendations?env=demo',
          method: 'POST',
        },
        {
          name: 'PATCH /api/intelligence/recommendations',
          fn: recsPatch,
          url: 'http://127.0.0.1:3000/api/intelligence/recommendations?env=demo',
          method: 'PATCH',
        },
        {
          name: 'POST /api/intelligence/triggers',
          fn: triggersPost,
          url: 'http://127.0.0.1:3000/api/intelligence/triggers?env=demo',
          method: 'POST',
        },
      ];

      for (const ep of mutationEndpoints) {
        // Missing/non-JSON Content-Type -> 415
        const nonJson = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: { 'content-type': 'text/plain', cookie: auth.cookieHeader },
            body: '{"env":"demo"}',
          })
        );
        assert.equal(nonJson.status, 415, `${ep.name} must reject text/plain with 415`);

        // Cross-origin Origin header -> 403
        const badOrigin = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: {
              'content-type': 'application/json',
              cookie: auth.cookieHeader,
              origin: 'https://evil.example',
            },
            body: '{}',
          })
        );
        assert.equal(badOrigin.status, 403, `${ep.name} must reject cross-site Origin`);

        // Origin: null -> 403
        const nullOrigin = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: {
              'content-type': 'application/json',
              cookie: auth.cookieHeader,
              origin: 'null',
            },
            body: '{}',
          })
        );
        assert.equal(nullOrigin.status, 403, `${ep.name} must reject null Origin`);

        // Sec-Fetch-Site: cross-site -> 403
        const crossSite = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: {
              'content-type': 'application/json',
              cookie: auth.cookieHeader,
              'sec-fetch-site': 'cross-site',
            },
            body: '{}',
          })
        );
        assert.equal(crossSite.status, 403, `${ep.name} must reject Sec-Fetch-Site: cross-site`);

        // Mismatched Referer (when Origin omitted) -> 403
        const badReferer = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: {
              'content-type': 'application/json',
              cookie: auth.cookieHeader,
              referer: 'https://evil.example/form.html',
            },
            body: '{}',
          })
        );
        assert.equal(badReferer.status, 403, `${ep.name} must reject cross-site Referer`);

        // Malformed JSON -> 400 (with matching host + same-origin Origin)
        const badJson = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: {
              'content-type': 'application/json',
              cookie: auth.cookieHeader,
              host: '127.0.0.1:3000',
              origin: 'http://127.0.0.1:3000',
            },
            body: '{broken',
          })
        );
        assert.equal(badJson.status, 400, `${ep.name} must reject malformed JSON`);

        // Non-object JSON array -> 400
        const arrayJson = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
            body: '[1,2,3]',
          })
        );
        assert.equal(arrayJson.status, 400, `${ep.name} must reject JSON arrays`);

        // Oversized payload -> 413
        const huge = await ep.fn(
          new NextRequest(ep.url, {
            method: ep.method,
            headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
            body: JSON.stringify({ pad: 'x'.repeat(70000) }),
          })
        );
        assert.equal(huge.status, 413, `${ep.name} must reject oversized payloads`);
      }

      // dataClass=TEST blocked across GET endpoints
      for (const getHandler of [
        () =>
          goalsGet(
            new NextRequest('http://127.0.0.1:3000/api/goals?dataClass=TEST', {
              headers: { cookie: auth.cookieHeader },
            })
          ),
        () =>
          recsGet(
            new NextRequest('http://127.0.0.1:3000/api/intelligence/recommendations?dataClass=TEST', {
              headers: { cookie: auth.cookieHeader },
            })
          ),
        () =>
          triggersGet(
            new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers?dataClass=TEST', {
              headers: { cookie: auth.cookieHeader },
            })
          ),
      ]) {
        const res = await getHandler();
        assert.equal(res.status, 403);
      }
    } finally {
      auth.cleanup();
    }
  });

  it('configures Next.js security headers, CSP directives, loopback host binding, and .gitignore hygiene', async () => {
    assert.equal(nextConfig.poweredByHeader, false);
    assert.equal(typeof nextConfig.headers, 'function');

    const headerRules = await nextConfig.headers!();
    assert.ok(headerRules.length > 0);
    const map = new Map(headerRules[0].headers.map(h => [h.key.toLowerCase(), h.value]));

    assert.equal(map.get('x-frame-options'), 'DENY');
    assert.equal(map.get('x-content-type-options'), 'nosniff');
    assert.equal(map.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(map.get('permissions-policy')?.includes('camera=()'));

    const csp = map.get('content-security-policy') || '';
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("connect-src 'self'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("object-src 'none'"));

    const gitignore = fs.readFileSync(path.join(process.cwd(), '.gitignore'), 'utf8');
    assert.ok(gitignore.includes('*.db-wal'));
    assert.ok(gitignore.includes('*.db-shm'));
    assert.ok(gitignore.includes('backups/'));

    const pkg = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')
    ) as { scripts: Record<string, string> };
    assert.ok(pkg.scripts.dev.includes('127.0.0.1'));
    assert.ok(pkg.scripts.start.includes('127.0.0.1'));
  });
});
