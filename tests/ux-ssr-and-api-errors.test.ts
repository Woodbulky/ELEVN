import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import Loading from '@/app/loading';
import GlobalRouteError from '@/app/error';

(globalThis as unknown as { React: typeof React }).React = React;
import { GET as athleticGet } from '@/app/api/analytics/athletic/route';
import { GET as baselinesGet } from '@/app/api/analytics/baselines/route';
import { GET as comparableGet } from '@/app/api/analytics/comparable-sessions/route';
import { GET as cricketGet } from '@/app/api/analytics/cricket/route';
import { GET as evidenceGet } from '@/app/api/analytics/evidence/route';
import { GET as relationshipsGet } from '@/app/api/analytics/relationships/route';
import { GET as wellnessGet } from '@/app/api/analytics/wellness/route';
import { GET as goalsGet, PATCH as goalsPatch, POST as goalsPost } from '@/app/api/goals/route';
import { GET as recsGet, PATCH as recsPatch, POST as recsPost } from '@/app/api/intelligence/recommendations/route';
import { GET as triggersGet, POST as triggersPost } from '@/app/api/intelligence/triggers/route';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

describe('UX Boundaries, Responsive CSS Contracts & API Error Handling', () => {
  it('renders App Router Loading and Error boundary components cleanly with interactive recovery controls', () => {
    const loadingHtml = renderToStaticMarkup(React.createElement(Loading));
    assert.ok(loadingHtml.includes('role="status"'));
    assert.ok(loadingHtml.includes('Loading isolated athlete records and analytical baselines'));

    const err = new Error('Simulated runtime telemetry error');
    const errorHtml = renderToStaticMarkup(
      React.createElement(GlobalRouteError, { error: err, reset: () => {} })
    );
    assert.ok(errorHtml.includes('role="alert"'));
    assert.ok(errorHtml.includes('System Error'));
    assert.ok(errorHtml.includes('Simulated runtime telemetry error'));
    assert.ok(errorHtml.includes('Retry View'));
    assert.ok(errorHtml.includes('Return to Dashboard'));
  });

  it('defines responsive mobile breakpoints, drawer toggle, and wrapping header styles without horizontal lockouts', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');
    assert.ok(css.includes('@media (max-width: 1024px)'));
    assert.ok(css.includes('@media (max-width: 768px)'));
    assert.ok(css.includes('@media (max-width: 640px)'));
    assert.ok(css.includes('.mobile-nav-toggle'));
    assert.ok(css.includes('.sidebar.sidebar-open'));
    assert.ok(css.includes('.intelligence-workspace-grid'));
    assert.ok(css.includes('.empty-state'));
    assert.ok(css.includes('flex-wrap: wrap'));
  });

  it('returns proper HTTP 400 / 403 / 404 error responses across all Analytics, Goals & Intelligence APIs', async () => {
    const auth = setupIsolatedTestAuthDb('ux-api');
    try {
      const authHeaders = { cookie: auth.cookieHeader };
      const jsonAuthHeaders = { 'content-type': 'application/json', cookie: auth.cookieHeader };

      const analyticsHandlers = [
        { name: 'cricket', fn: cricketGet, path: '/api/analytics/cricket' },
        { name: 'athletic', fn: athleticGet, path: '/api/analytics/athletic' },
        { name: 'wellness', fn: wellnessGet, path: '/api/analytics/wellness' },
        { name: 'baselines', fn: baselinesGet, path: '/api/analytics/baselines' },
        { name: 'relationships', fn: relationshipsGet, path: '/api/analytics/relationships' },
        { name: 'evidence', fn: evidenceGet, path: '/api/analytics/evidence' },
        { name: 'comparable', fn: comparableGet, path: '/api/analytics/comparable-sessions' },
      ];

      for (const h of analyticsHandlers) {
        // Unauthenticated -> 401
        const unauth = await h.fn(new NextRequest(`http://localhost${h.path}?env=demo`));
        assert.equal(unauth.status, 401, `Expected 401 on unauthenticated ${h.name}`);

        // TEST classification isolation -> 403
        const resTest = await h.fn(
          new NextRequest(`http://localhost${h.path}?dataClass=TEST`, { headers: authHeaders })
        );
        assert.equal(resTest.status, 403, `Expected 403 on ${h.name} dataClass=TEST`);

        // Invalid env -> 400
        const resBadEnv = await h.fn(
          new NextRequest(`http://localhost${h.path}?env=staging`, { headers: authHeaders })
        );
        assert.equal(resBadEnv.status, 400, `Expected 400 on ${h.name} invalid env`);

        // Invalid calendar date (Feb 30) -> 400
        const resBadDate = await h.fn(
          new NextRequest(`http://localhost${h.path}?env=demo&referenceDate=2026-02-30`, {
            headers: authHeaders,
          })
        );
        assert.equal(resBadDate.status, 400, `Expected 400 on ${h.name} invalid date`);

        // Valid Demo call -> 200 (comparable requires matchId -> 400 without it, evidence requires domain -> 200 when provided)
        const okUrl =
          h.name === 'evidence'
            ? `http://localhost${h.path}?env=demo&domain=recovery&metric=sleep_duration_hours`
            : `http://localhost${h.path}?env=demo`;
        const resOk = await h.fn(new NextRequest(okUrl, { headers: authHeaders }));
        if (h.name === 'comparable') {
          assert.ok(resOk.status === 200 || resOk.status === 400);
        } else {
          assert.equal(resOk.status, 200, `Expected 200 on ${h.name} env=demo`);
        }
        if (h.name === 'evidence') {
          const resMissingDomain = await h.fn(
            new NextRequest(`http://localhost${h.path}?env=demo`, { headers: authHeaders })
          );
          assert.equal(resMissingDomain.status, 400);
        }
      }

      // Goals API guards
      assert.equal(
        (
          await goalsGet(
            new NextRequest('http://localhost/api/goals?dataClass=UNKNOWN', { headers: authHeaders })
          )
        ).status,
        403
      );
      assert.equal(
        (
          await goalsPost(
            new NextRequest('http://localhost/api/goals?env=demo', {
              method: 'POST',
              headers: jsonAuthHeaders,
              body: '{bad json',
            })
          )
        ).status,
        400
      );
      assert.equal(
        (
          await goalsPatch(
            new NextRequest('http://localhost/api/goals?env=demo', {
              method: 'PATCH',
              headers: jsonAuthHeaders,
              body: JSON.stringify({ goalId: 'nonexistent-goal-id', goalStatus: 'paused' }),
            })
          )
        ).status,
        404
      );

      // Recommendations API guards
      assert.equal(
        (
          await recsGet(
            new NextRequest('http://localhost/api/intelligence/recommendations?dataClass=TEST', {
              headers: authHeaders,
            })
          )
        ).status,
        403
      );
      assert.equal(
        (
          await recsPost(
            new NextRequest('http://localhost/api/intelligence/recommendations?env=demo', {
              method: 'POST',
              headers: jsonAuthHeaders,
              body: '{invalid',
            })
          )
        ).status,
        400
      );
      assert.equal(
        (
          await recsPatch(
            new NextRequest('http://localhost/api/intelligence/recommendations?env=demo', {
              method: 'PATCH',
              headers: jsonAuthHeaders,
              body: JSON.stringify({ recommendationId: 'missing-rec', status: 'accepted' }),
            })
          )
        ).status,
        404
      );

      // Triggers API guards
      assert.equal(
        (
          await triggersGet(
            new NextRequest('http://localhost/api/intelligence/triggers?dataClass=TEST', {
              headers: authHeaders,
            })
          )
        ).status,
        403
      );
      assert.equal(
        (
          await triggersPost(
            new NextRequest('http://localhost/api/intelligence/triggers?env=demo', {
              method: 'POST',
              headers: jsonAuthHeaders,
              body: JSON.stringify({ action: 'unknown_action' }),
            })
          )
        ).status,
        400
      );
    } finally {
      auth.cleanup();
    }
  });
});
