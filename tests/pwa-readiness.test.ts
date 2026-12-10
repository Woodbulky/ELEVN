import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';

(globalThis as unknown as { React: typeof React }).React = React;

import manifest from '@/app/manifest';
import { middleware } from '@/middleware';
import { PUBLIC_PAGE_PATHS } from '@/lib/auth/constants';
import { PwaProvider } from '@/components/pwa/PwaProvider';
import { AppInstallCard } from '@/components/pwa/AppInstallCard';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';
import { OfflineActions } from '@/app/offline/OfflineActions';

describe('Prompt 29 Progressive Web App (PWA) Readiness Audit', () => {
  it('provides a valid ELEVN Web App Manifest and genuine binary PNG/ICO icon assets', () => {
    const m = manifest();
    assert.equal(m.name, 'ELEVN');
    assert.equal(m.short_name, 'ELEVN');
    assert.equal(m.start_url, '/');
    assert.equal(m.display, 'standalone');
    assert.equal(m.background_color, '#ffffff');
    assert.equal(m.theme_color, '#ffffff');
    assert.ok(Array.isArray(m.icons) && m.icons.length >= 3);

    const has192 = m.icons.some(i => i.sizes === '192x192' && i.purpose === 'any');
    const has512 = m.icons.some(i => i.sizes === '512x512' && i.purpose === 'any');
    const hasMaskable = m.icons.some(i => i.sizes === '512x512' && i.purpose === 'maskable');
    assert.ok(has192, 'Manifest must include 192x192 any icon');
    assert.ok(has512, 'Manifest must include 512x512 any icon');
    assert.ok(hasMaskable, 'Manifest must include 512x512 maskable icon');

    const pngPaths = [
      'public/icons/icon-192x192.png',
      'public/icons/icon-512x512.png',
      'public/icons/icon-maskable-512x512.png',
      'public/apple-touch-icon.png',
    ];
    for (const rel of pngPaths) {
      const buf = fs.readFileSync(path.join(process.cwd(), rel));
      assert.equal(buf[0], 0x89);
      assert.equal(buf[1], 0x50);
      assert.equal(buf[2], 0x4e);
      assert.equal(buf[3], 0x47);
    }

    const icoBuf = fs.readFileSync(path.join(process.cwd(), 'public/favicon.ico'));
    assert.equal(icoBuf.readUInt16LE(0), 0);
    assert.equal(icoBuf.readUInt16LE(2), 1);
  });

  it('allows public PWA assets & /offline through middleware while blocking unauthenticated private endpoints', async () => {
    assert.ok(PUBLIC_PAGE_PATHS.includes('/offline'));

    const allowedPaths = [
      '/manifest.webmanifest',
      '/sw.js',
      '/icons/icon-192x192.png',
      '/apple-touch-icon.png',
      '/favicon.ico',
      '/offline',
    ];
    for (const p of allowedPaths) {
      const req = new NextRequest(`http://127.0.0.1:3000${p}`);
      const res = await middleware(req);
      assert.equal(res.status, 200, `Expected middleware to pass public PWA asset ${p}`);
      assert.equal(res.headers.get('location'), null);
    }

    const protectedPageRes = await middleware(new NextRequest('http://127.0.0.1:3000/matches'));
    assert.equal(protectedPageRes.status, 307);
    assert.ok((protectedPageRes.headers.get('location') || '').includes('/login?next=%2Fmatches'));

    const protectedApiRes = await middleware(new NextRequest('http://127.0.0.1:3000/api/analytics/cricket'));
    assert.equal(protectedApiRes.status, 401);
    assert.equal(protectedApiRes.headers.get('cache-control'), 'no-store');

    const nextConfigSource = fs.readFileSync(path.join(process.cwd(), 'next.config.ts'), 'utf8');
    assert.ok(nextConfigSource.includes("worker-src 'self'"));
    assert.ok(nextConfigSource.includes("manifest-src 'self'"));
    assert.ok(nextConfigSource.includes('Service-Worker-Allowed'));
    assert.ok(nextConfigSource.includes('no-cache, no-store, must-revalidate'));
  });

  it('enforces strict cache security, unauthenticated offline precache, and update lifecycle in public/sw.js', () => {
    const swSource = fs.readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');

    assert.ok(swSource.includes("credentials: 'omit'"), 'SW precache must omit auth cookies');
    assert.ok(swSource.includes("url.pathname.startsWith('/api/')"), 'SW must bypass /api/ routes');
    assert.ok(swSource.includes("request.headers.has('next-action')"), 'SW must bypass Next.js Server Actions');
    assert.ok(swSource.includes("request.headers.has('rsc')"), 'SW must bypass RSC flight payloads');
    assert.ok(swSource.includes('ELEVN_SKIP_WAITING'), 'SW must coordinate skipWaiting safely');
    assert.ok(swSource.includes('ELEVN_CLEAR_CACHES'), 'SW must support logout cache cleanup');
    assert.ok(swSource.includes("request.mode === 'navigate'"), 'SW must handle offline navigation fallback');
    assert.ok(swSource.includes("caches.match('/offline'"), 'SW must fall back to static /offline page');
    assert.ok(!/event\.waitUntil\([^)]*skipWaiting/i.test(swSource), 'SW must not call skipWaiting blindly in install');
  });

  it('renders PWA readiness UI cleanly and wires offline safety checks across all mutation views', () => {
    const installHtml = renderToStaticMarkup(
      React.createElement(PwaProvider, null, React.createElement(AppInstallCard))
    );
    assert.ok(installHtml.includes('App Installation &amp; Offline Readiness'));
    assert.ok(installHtml.includes('Strict Cache &amp; Save Integrity'));

    const offlineNoticeHtml = renderToStaticMarkup(
      React.createElement(OfflineFormNotice, { isOnline: false, itemLabel: 'match record' })
    );
    assert.ok(offlineNoticeHtml.includes('Unsaved Offline Draft'));
    assert.ok(offlineNoticeHtml.includes('not saved yet'));

    const offlineActionsHtml = renderToStaticMarkup(React.createElement(OfflineActions));
    assert.ok(offlineActionsHtml.includes('Try Reconnecting'));
    assert.ok(offlineActionsHtml.includes('Return to Dashboard'));

    const guardedFiles = [
      'src/components/matches/MatchForm.tsx',
      'src/components/training/TrainingForm.tsx',
      'src/components/wellness/NewWellnessClient.tsx',
      'src/components/wellness/EditSleepForm.tsx',
      'src/components/wellness/EditRecoveryForm.tsx',
      'src/components/wellness/EditNutritionForm.tsx',
      'src/app/profile/ProfileForm.tsx',
      'src/components/goals/GoalsWorkspace.tsx',
      'src/components/auth/AuthCardForm.tsx',
      'src/components/auth/AccountSecurityPanel.tsx',
      'src/components/backup/DataProtectionPanel.tsx',
      'src/components/intelligence/IntelligenceWorkspace.tsx',
      'src/components/intelligence/RecommendationsFeed.tsx',
      'src/components/intelligence/IntelligenceChat.tsx',
      'src/components/layout/Sidebar.tsx',
    ];

    for (const rel of guardedFiles) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.ok(
        content.includes('checkBrowserOfflineNow'),
        `Expected offline pre-submit guard checkBrowserOfflineNow in ${rel}`
      );
    }
  });
});
