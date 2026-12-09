import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';
import { REAL_ATHLETE_ID } from '@/lib/environment-constants';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { hashPassword, signSessionToken, verifyPassword } from '@/lib/auth/crypto';
import {
  registerUserAccount,
  requestPasswordReset,
  resetPasswordWithToken,
  resolveAuthenticatedSession,
  type AuthServiceDeps,
} from '@/lib/auth/service';
import { middleware } from '@/middleware';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as logoutPost } from '@/app/api/auth/logout/route';
import { POST as recoverPost } from '@/app/api/auth/recover/route';
import { POST as passwordPost } from '@/app/api/auth/password/route';
import { GET as sessionGet } from '@/app/api/auth/session/route';
import { GET as goalsGet, PATCH as goalsPatch, POST as goalsPost } from '@/app/api/goals/route';
import { GET as cricketGet } from '@/app/api/analytics/cricket/route';
import { GET as comparableGet } from '@/app/api/analytics/comparable-sessions/route';
import { GET as recsGet, POST as recsPost } from '@/app/api/intelligence/recommendations/route';
import { POST as triggersPost } from '@/app/api/intelligence/triggers/route';
import { createMatch } from '@/actions/matches';
import { switchEnvironment } from '@/actions/environment';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|,\\s*)${escaped}=([^;]+)`).exec(setCookieHeader);
  return match ? decodeURIComponent(match[1]) : null;
}

describe('Priority 3 Authentication, Session Lifecycle & Multi-Tenant Isolation', () => {
  it('hashes passwords with per-user CSPRNG salts and rejects weak or duplicate registrations', () => {
    const h1 = hashPassword('Cricket2026!');
    const h2 = hashPassword('Cricket2026!');
    assert.ok(h1.startsWith('scrypt$'));
    assert.notEqual(h1, h2, 'Identical passwords must produce distinct salted hashes');
    assert.equal(verifyPassword('Cricket2026!', h1), true);
    assert.equal(verifyPassword('WrongPass1', h1), false);
    assert.equal(verifyPassword('Cricket2026!', 'invalid-hash'), false);

    const auth = setupIsolatedTestAuthDb('p3-reg');
    try {
      // Weak password rejected
      const weak = registerUserAccount(
        { name: 'Weak User', email: 'weak@elevn.local', password: 'abc' },
        { db: auth.db as unknown as AuthServiceDeps['db'], sqlite: auth.sqlite }
      );
      assert.equal(weak.ok, false);

      // Duplicate email rejected cleanly
      const dup = registerUserAccount(
        { name: 'Dup User', email: 'PRIMARY-TEST@ELEVN.LOCAL', password: 'Password123' },
        { db: auth.db as unknown as AuthServiceDeps['db'], sqlite: auth.sqlite }
      );
      assert.equal(dup.ok, false);
      if (!dup.ok) assert.equal(dup.status, 409);
    } finally {
      auth.cleanup();
    }
  });

  it('binds first registered user to legacy athlete-primary REAL data while strictly isolating subsequent users', async () => {
    const tempRl = path.join(os.tmpdir(), `elevn-p3-rl-iso-${Date.now()}.json`);
    const prevRl = process.env.ELEVN_RATE_LIMIT_STORE;
    process.env.ELEVN_RATE_LIMIT_STORE = tempRl;

    const auth = setupIsolatedTestAuthDb('p3-multi-tenant');
    try {
      // User 1 (first registered user) must own athlete-primary and its pre-existing REAL match
      assert.equal(auth.user.athleteId, REAL_ATHLETE_ID);

      // User 1 logs a goal in REAL scope
      const u1GoalRes = await goalsPost(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=real', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: auth.cookieHeader,
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({
            title: 'User1 Batting SR Goal',
            category: 'batting',
            startDate: '2026-05-01',
            targetDate: '2026-07-01',
            targetValue: 135,
          }),
        })
      );
      assert.equal(u1GoalRes.status, 201);
      const u1GoalBody = await u1GoalRes.json();
      const u1GoalId = u1GoalBody.goal.id as string;

      // Register User 2 over HTTP /api/auth/register -> must receive distinct athleteId & 0 REAL matches
      const reg2Res = await registerPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/register', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({
            name: 'Second Athlete',
            email: 'second@elevn.local',
            password: 'Password456',
          }),
        })
      );
      assert.equal(reg2Res.status, 201);
      const reg2Body = await reg2Res.json();
      assert.equal(reg2Body.claimedLegacyAthlete, false);
      assert.notEqual(reg2Body.user.athleteId, REAL_ATHLETE_ID);
      const u2Cookie = extractCookieValue(reg2Res.headers.get('set-cookie'), SESSION_COOKIE_NAME)!;
      assert.ok(u2Cookie);
      const u2Headers = { cookie: `${SESSION_COOKIE_NAME}=${u2Cookie}` };

      // User 2 reading REAL cricket analytics & goals sees 0 REAL records (never User 1's data)
      const u2CricketRes = await cricketGet(
        new NextRequest('http://127.0.0.1:3000/api/analytics/cricket?env=real', { headers: u2Headers })
      );
      assert.equal(u2CricketRes.status, 200);
      const u2CricketJson = await u2CricketRes.json();
      assert.equal(u2CricketJson.athleteId, reg2Body.user.athleteId);
      assert.equal(u2CricketJson.data.cohorts.length, 0);

      const u2GoalsRes = await goalsGet(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=real', { headers: u2Headers })
      );
      assert.equal(u2GoalsRes.status, 200);
      const u2GoalsJson = await u2GoalsRes.json();
      assert.equal(u2GoalsJson.goals.length, 0);

      // Cross-tenant IDOR checks: User 2 cannot access User 1's matchId or goalId
      const idorComparable = await comparableGet(
        new NextRequest('http://127.0.0.1:3000/api/analytics/comparable-sessions?env=real&matchId=real-api-match-1', {
          headers: u2Headers,
        })
      );
      assert.equal(idorComparable.status, 404);

      const idorGoalPatch = await goalsPatch(
        new NextRequest('http://127.0.0.1:3000/api/goals?env=real', {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            ...u2Headers,
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ goalId: u1GoalId, goalStatus: 'paused' }),
        })
      );
      assert.equal(idorGoalPatch.status, 404);

      const idorRecPost = await recsPost(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/recommendations?env=real', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...u2Headers,
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ type: 'immediate', target: 'match', entityId: 'real-api-match-1' }),
        })
      );
      assert.equal(idorRecPost.status, 404);

      // Both signed-in users can view the isolated DEMO sandbox without touching REAL records
      const u2DemoCricket = await cricketGet(
        new NextRequest('http://127.0.0.1:3000/api/analytics/cricket?env=demo', { headers: u2Headers })
      );
      assert.equal(u2DemoCricket.status, 200);
      const u2DemoJson = await u2DemoCricket.json();
      assert.equal(u2DemoJson.dataClass, 'DEMO');
    } finally {
      auth.cleanup();
      if (prevRl === undefined) delete process.env.ELEVN_RATE_LIMIT_STORE;
      else process.env.ELEVN_RATE_LIMIT_STORE = prevRl;
      if (fs.existsSync(tempRl)) fs.unlinkSync(tempRl);
    }
  });

  it('blocks unauthenticated API, Server Action, and middleware requests and invalidates revoked sessions', async () => {
    const tempRl = path.join(os.tmpdir(), `elevn-p3-rl-sess-${Date.now()}.json`);
    const prevRl = process.env.ELEVN_RATE_LIMIT_STORE;
    const prevAuthSecret = process.env.ELEVN_AUTH_SECRET;
    process.env.ELEVN_RATE_LIMIT_STORE = tempRl;
    process.env.ELEVN_AUTH_SECRET = 'elevn-test-auth-secret-minimum-32-chars-ok';

    const auth = setupIsolatedTestAuthDb('p3-sess');
    try {
      // Unauthenticated REST requests return 401
      assert.equal((await goalsGet(new NextRequest('http://127.0.0.1:3000/api/goals'))).status, 401);
      assert.equal((await recsGet(new NextRequest('http://127.0.0.1:3000/api/intelligence/recommendations'))).status, 401);
      assert.equal(
        (
          await triggersPost(
            new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ action: 'daily' }),
            })
          )
        ).status,
        401
      );

      // Unauthenticated Server Actions reject missing session cleanly
      const unauthMatchAction = await createMatch({
        date: '2026-05-01',
        format: 'T20',
      });
      assert.equal(unauthMatchAction.success, false);
      const unauthSwitch = await switchEnvironment('demo');
      assert.equal(unauthSwitch.success, false);

      // Edge middleware blocks unauthenticated page & API requests and rejects forged/expired tokens
      const mwUnauthApi = await middleware(new NextRequest('http://127.0.0.1:3000/api/goals'));
      assert.equal(mwUnauthApi.status, 401);

      const mwUnauthPage = await middleware(new NextRequest('http://127.0.0.1:3000/matches'));
      assert.equal(mwUnauthPage.status, 307);
      assert.ok(mwUnauthPage.headers.get('location')?.includes('/login'));

      const mwPublicLogin = await middleware(new NextRequest('http://127.0.0.1:3000/login'));
      assert.equal(mwPublicLogin.status, 200);

      const expiredCookie = signSessionToken('random-token-value-1234567890abcdef', Date.now() - 10_000);
      const mwExpired = await middleware(
        new NextRequest('http://127.0.0.1:3000/api/goals', {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${expiredCookie}` },
        })
      );
      assert.equal(mwExpired.status, 401);

      const mwTampered = await middleware(
        new NextRequest('http://127.0.0.1:3000/api/goals', {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${auth.cookieValue.slice(0, -4)}ffff` },
        })
      );
      assert.equal(mwTampered.status, 401);

      // Valid session resolves on /api/auth/session, then becomes invalid immediately after logout
      const beforeLogout = await sessionGet(
        new NextRequest('http://127.0.0.1:3000/api/auth/session', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal((await beforeLogout.json()).authenticated, true);

      const logoutRes = await logoutPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/logout', {
          method: 'POST',
          headers: {
            cookie: auth.cookieHeader,
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
        })
      );
      assert.equal(logoutRes.status, 200);

      // Reusing old cookie after logout fails Layer-2 SQLite revocation check with 401
      const afterLogoutGoals = await goalsGet(
        new NextRequest('http://127.0.0.1:3000/api/goals', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(afterLogoutGoals.status, 401);
      assert.equal(resolveAuthenticatedSession(auth.cookieValue, { db: auth.db as unknown as AuthServiceDeps['db'] }), null);

      // The signed cookie still passes the edge signature check even though its session is gone
      // (same as after a database reset). Plain /login bounces to "/", but /login?expired=1 must
      // render the login form and clear the dead cookie so the user can sign in again.
      const mwLoginWithDeadCookie = await middleware(
        new NextRequest('http://127.0.0.1:3000/login', { headers: { cookie: auth.cookieHeader } })
      );
      assert.equal(mwLoginWithDeadCookie.status, 307);
      const mwExpiredLogin = await middleware(
        new NextRequest('http://127.0.0.1:3000/login?expired=1', { headers: { cookie: auth.cookieHeader } })
      );
      assert.equal(mwExpiredLogin.status, 200);
      const cleared = mwExpiredLogin.headers.get('set-cookie') ?? '';
      assert.ok(cleared.includes(`${SESSION_COOKIE_NAME}=;`) || /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(cleared), cleared);
    } finally {
      auth.cleanup();
      if (prevRl === undefined) delete process.env.ELEVN_RATE_LIMIT_STORE;
      else process.env.ELEVN_RATE_LIMIT_STORE = prevRl;
      if (prevAuthSecret === undefined) delete process.env.ELEVN_AUTH_SECRET;
      else process.env.ELEVN_AUTH_SECRET = prevAuthSecret;
      if (fs.existsSync(tempRl)) fs.unlinkSync(tempRl);
    }
  });

  it('supports single-use expiring recovery, authenticated password change session invalidation, and auth rate limiting', async () => {
    const tempRl = path.join(os.tmpdir(), `elevn-p3-rl-rec-${Date.now()}.json`);
    const prevRl = process.env.ELEVN_RATE_LIMIT_STORE;
    const prevLogSuppress = process.env.ELEVN_SUPPRESS_AUTH_TOKEN_LOG;
    process.env.ELEVN_RATE_LIMIT_STORE = tempRl;
    process.env.ELEVN_SUPPRESS_AUTH_TOKEN_LOG = 'true';

    const auth = setupIsolatedTestAuthDb('p3-recover');
    try {
      // Login creates second active session
      const loginRes = await loginPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ email: 'primary-test@elevn.local', password: 'Password123' }),
        })
      );
      assert.equal(loginRes.status, 200);
      const sess2Cookie = extractCookieValue(loginRes.headers.get('set-cookie'), SESSION_COOKIE_NAME)!;
      assert.ok(sess2Cookie);

      // Authenticated password change updates password & revokes auth.cookieValue while preserving sess2Cookie
      const badChange = await passwordPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/password', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `${SESSION_COOKIE_NAME}=${sess2Cookie}`,
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ currentPassword: 'WrongPassword1', newPassword: 'NewPassword789' }),
        })
      );
      assert.equal(badChange.status, 401);

      const goodChange = await passwordPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/password', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `${SESSION_COOKIE_NAME}=${sess2Cookie}`,
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ currentPassword: 'Password123', newPassword: 'NewPassword789' }),
        })
      );
      assert.equal(goodChange.status, 200);
      assert.equal(resolveAuthenticatedSession(auth.cookieValue, { db: auth.db as unknown as AuthServiceDeps['db'] }), null);
      assert.ok(resolveAuthenticatedSession(sess2Cookie, { db: auth.db as unknown as AuthServiceDeps['db'] }));

      // HTTP /api/auth/recover never leaks reset token or email existence
      const recReqRes = await recoverPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/recover', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ action: 'request', email: 'primary-test@elevn.local' }),
        })
      );
      assert.equal(recReqRes.status, 200);
      const recReqJson = await recReqRes.json();
      assert.equal(recReqJson._serverToken, undefined);

      // Server-side reset flow issues token, resets password, invalidates sess2Cookie, and blocks replay
      const issued = requestPasswordReset(
        { email: 'primary-test@elevn.local' },
        { db: auth.db as unknown as AuthServiceDeps['db'], sqlite: auth.sqlite }
      );
      assert.equal(issued.ok && issued.issued, true);
      const rawToken = issued.ok ? issued._serverToken! : '';
      assert.ok(rawToken.length >= 24);

      const resetRes = await recoverPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/recover', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ action: 'reset', token: rawToken, newPassword: 'RecoveredPass999' }),
        })
      );
      assert.equal(resetRes.status, 200);
      assert.equal(resolveAuthenticatedSession(sess2Cookie, { db: auth.db as unknown as AuthServiceDeps['db'] }), null);

      // Token replay must fail cleanly
      const replayRes = resetPasswordWithToken(
        { token: rawToken, newPassword: 'RecoveredPass999' },
        { db: auth.db as unknown as AuthServiceDeps['db'], sqlite: auth.sqlite }
      );
      assert.equal(replayRes.ok, false);

      // Verify auth login rate limiting (15 attempts / 5m -> 16th returns 429)
      for (let i = 0; i < 15; i++) {
        const res = await loginPost(
          new NextRequest('http://127.0.0.1:3000/api/auth/login', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-forwarded-for': '203.0.113.99',
              host: '127.0.0.1:3000',
              origin: 'http://127.0.0.1:3000',
            },
            body: JSON.stringify({ email: 'brute@elevn.local', password: 'WrongPassword1' }),
          })
        );
        assert.equal(res.status, 401);
      }
      const blockedBrute = await loginPost(
        new NextRequest('http://127.0.0.1:3000/api/auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.99',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ email: 'brute@elevn.local', password: 'WrongPassword1' }),
        })
      );
      assert.equal(blockedBrute.status, 429);
      assert.ok(Number(blockedBrute.headers.get('retry-after')) >= 1);

      const authFormSource = fs.readFileSync(
        path.join(process.cwd(), 'src/components/auth/AuthCardForm.tsx'),
        'utf8'
      );
      assert.equal(/server console/i.test(authFormSource), false);
    } finally {
      auth.cleanup();
      if (prevRl === undefined) delete process.env.ELEVN_RATE_LIMIT_STORE;
      else process.env.ELEVN_RATE_LIMIT_STORE = prevRl;
      if (prevLogSuppress === undefined) delete process.env.ELEVN_SUPPRESS_AUTH_TOKEN_LOG;
      else process.env.ELEVN_SUPPRESS_AUTH_TOKEN_LOG = prevLogSuppress;
      if (fs.existsSync(tempRl)) fs.unlinkSync(tempRl);
    }
  });
});
