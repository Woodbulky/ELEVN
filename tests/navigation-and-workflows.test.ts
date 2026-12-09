import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

(globalThis as unknown as { React: typeof React }).React = React;

import {
  buildUrlWithParams,
  getReturnLabel,
  getRouteSectionLabel,
  isSidebarRouteActive,
  pickFirstSearchParam,
  sanitizeReturnPath,
  withReturnTo,
} from '@/lib/navigation/safe-return';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { MatchListClient } from '@/components/matches/MatchListClient';
import { TrainingListClient } from '@/components/training/TrainingListClient';
import { TimelineClient } from '@/components/timeline/TimelineClient';

describe('Prompt 27 Navigation Architecture, Safe Return Paths & Workflows', () => {
  it('sanitizes internal return paths and blocks open redirects or auth/api loops', () => {
    assert.equal(sanitizeReturnPath('/matches?ball=LEATHER&env=GROUND', '/'), '/matches?ball=LEATHER&env=GROUND');
    assert.equal(sanitizeReturnPath('/profile?group=cricket#goals-section', '/'), '/profile?group=cricket#goals-section');
    assert.equal(sanitizeReturnPath('https://evil.com/phish', '/matches'), '/matches');
    assert.equal(sanitizeReturnPath('//evil.com/phish', '/matches'), '/matches');
    assert.equal(sanitizeReturnPath('/\\evil.com', '/matches'), '/matches');
    assert.equal(sanitizeReturnPath('/matches\r\nLocation: http://evil.com', '/matches'), '/matches');
    assert.equal(sanitizeReturnPath('/api/auth/logout', '/matches'), '/matches');
    assert.equal(sanitizeReturnPath('/login?next=/', '/'), '/');
    assert.equal(sanitizeReturnPath('/register', '/'), '/');
    assert.equal(sanitizeReturnPath(undefined, '/training'), '/training');
  });

  it('builds canonical query URLs, propagates returnTo safely, and resolves contextual labels', () => {
    assert.equal(
      buildUrlWithParams('/matches', { ball: 'LEATHER', env: '', format: 'T20', result: undefined }),
      '/matches?ball=LEATHER&format=T20'
    );
    assert.equal(buildUrlWithParams('/training', { domain: '' }), '/training');
    assert.equal(
      withReturnTo('/matches/m-1/edit', '/matches?ball=LEATHER'),
      '/matches/m-1/edit?returnTo=%2Fmatches%3Fball%3DLEATHER'
    );
    assert.equal(
      withReturnTo('/insights?insight=i-1', '/matches/m-1'),
      '/insights?insight=i-1&returnTo=%2Fmatches%2Fm-1'
    );
    assert.equal(withReturnTo('/matches/m-1', 'https://bad.site'), '/matches/m-1');

    assert.equal(getReturnLabel('/matches?ball=LEATHER'), 'Matches');
    assert.equal(getReturnLabel('/matches/abc-123'), 'Match Detail');
    assert.equal(getReturnLabel('/timeline?type=training'), 'Timeline');
    assert.equal(getReturnLabel('/report'), 'Weekly Report');
    assert.equal(getReturnLabel('/insights?rec=123'), 'Intelligence Workspace');
    assert.equal(getReturnLabel('/profile#goals-section'), 'Profile & Goals');
    assert.equal(pickFirstSearchParam(['cricket', 'physical']), 'cricket');
    assert.equal(pickFirstSearchParam(undefined), '');
  });

  it('matches active sidebar segments strictly without prefix false positives and maps nested section titles', () => {
    assert.equal(isSidebarRouteActive('/', '/'), true);
    assert.equal(isSidebarRouteActive('/matches', '/'), false);
    assert.equal(isSidebarRouteActive('/matches', '/matches'), true);
    assert.equal(isSidebarRouteActive('/matches/new', '/matches'), true);
    assert.equal(isSidebarRouteActive('/matches/123/edit', '/matches'), true);
    assert.equal(isSidebarRouteActive('/matches-archive', '/matches'), false);

    assert.equal(getRouteSectionLabel('/'), 'Dashboard');
    assert.equal(getRouteSectionLabel('/matches/new'), 'Log Match');
    assert.equal(getRouteSectionLabel('/matches/m-1/edit'), 'Edit Match');
    assert.equal(getRouteSectionLabel('/matches/m-1'), 'Match Detail');
    assert.equal(getRouteSectionLabel('/training/t-1/edit'), 'Edit Session');
    assert.equal(getRouteSectionLabel('/wellness/sleep/s-1/edit'), 'Edit Wellness');
    assert.equal(getRouteSectionLabel('/profile'), 'Profile & Goals');
  });

  it('renders accessible Breadcrumbs and ConfirmDialog primitives cleanly', () => {
    const crumbHtml = renderToStaticMarkup(
      React.createElement(Breadcrumbs, {
        items: [
          { label: 'Matches', href: '/matches?ball=LEATHER' },
          { label: 'vs Knights' },
        ],
      })
    );
    assert.ok(crumbHtml.includes('aria-label="Breadcrumb"'));
    assert.ok(crumbHtml.includes('href="/matches?ball=LEATHER"'));
    assert.ok(crumbHtml.includes('aria-current="page"'));
    assert.ok(crumbHtml.includes('vs Knights'));

    const closedHtml = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        open: false,
        title: 'Discard?',
        description: 'Unsaved edits',
        onConfirm: () => {},
        onCancel: () => {},
      })
    );
    assert.equal(closedHtml, '');

    const openHtml = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        open: true,
        title: 'Discard unsaved changes?',
        description: 'Edits will be discarded.',
        confirmLabel: 'Discard & Leave',
        cancelLabel: 'Keep Editing',
        confirmTone: 'danger',
        onConfirm: () => {},
        onCancel: () => {},
      })
    );
    assert.ok(openHtml.includes('role="dialog"'));
    assert.ok(openHtml.includes('aria-modal="true"'));
    assert.ok(openHtml.includes('Discard &amp; Leave'));
    assert.ok(openHtml.includes('Keep Editing'));
  });

  it('renders filtered MatchListClient, TrainingListClient, and TimelineClient with URL-preserved return context', () => {
    const matchHtml = renderToStaticMarkup(
      React.createElement(MatchListClient, {
        initialFilters: { ball: 'LEATHER', format: 'T20' },
        matches: [
          {
            match: {
              id: 'm-leather',
              date: '2026-04-01',
              opponent: 'Leather Strikers',
              format: 'T20',
              result: 'WON',
              venue: 'Eden',
              ownTeamName: 'ELEVN XI',
              ballType: 'LEATHER',
              matchEnvironment: 'GROUND',
              pitchType: 'TURF_GRASS',
              matchOvers: 20,
            },
            batting: { runs: 42, balls: 28, dismissal: 'Not Out' },
            bowling: null,
            contextLabel: 'T20 · Leather',
          },
          {
            match: {
              id: 'm-tennis',
              date: '2026-04-02',
              opponent: 'Tennis Blazers',
              format: 'T20',
              result: 'LOST',
              venue: 'Box Turf',
              ownTeamName: 'ELEVN XI',
              ballType: 'TENNIS',
              matchEnvironment: 'BOX_TURF',
              pitchType: 'ASTROTURF',
              matchOvers: 10,
            },
            batting: { runs: 15, balls: 12, dismissal: 'Bowled' },
            bowling: null,
            contextLabel: 'T20 · Tennis',
          },
        ],
      })
    );
    assert.ok(matchHtml.includes('Leather Strikers'));
    assert.ok(!matchHtml.includes('Tennis Blazers'));
    assert.ok(matchHtml.includes('/matches/m-leather?returnTo=%2Fmatches%3Fball%3DLEATHER%26format%3DT20'));
    assert.ok(matchHtml.includes('/matches/m-leather/edit?returnTo=%2Fmatches%3Fball%3DLEATHER%26format%3DT20'));

    const trainingHtml = renderToStaticMarkup(
      React.createElement(TrainingListClient, {
        initialDomain: 'cricket',
        sessions: [
          {
            id: 't-bat',
            date: '2026-04-03',
            startTime: '08:00',
            durationMinutes: 60,
            activityType: 'batting',
            intensity: 'High',
            rpe: 7,
            notes: 'Net drill',
          },
          {
            id: 't-gym',
            date: '2026-04-03',
            startTime: '17:00',
            durationMinutes: 45,
            activityType: 'gym_strength',
            intensity: 'Moderate',
            rpe: 6,
            notes: 'Lower body',
          },
        ],
      })
    );
    assert.ok(trainingHtml.includes('Net drill'));
    assert.ok(!trainingHtml.includes('Lower body'));
    assert.ok(trainingHtml.includes('mi-chip-active'));
    assert.ok(trainingHtml.includes('/training/t-bat/edit?returnTo=%2Ftraining%3Fdomain%3Dcricket'));

    const timelineHtml = renderToStaticMarkup(
      React.createElement(TimelineClient, {
        initialType: 'sleep',
        items: [
          {
            key: 's-1',
            date: '2026-04-04',
            time: null,
            type: 'sleep',
            categoryLabel: 'Sleep',
            title: 'Sleep Session',
            summary: '8.0h · Quality 4/5',
            primaryStat: '8.0h',
            link: '/wellness/sleep/s-1/edit',
            entryClassName: 'timeline-entry-sleep',
          },
          {
            key: 'm-1',
            date: '2026-04-04',
            time: null,
            type: 'match',
            categoryLabel: 'Match',
            title: 'vs Rivals',
            summary: 'T20 match',
            primaryStat: '30 (20)',
            link: '/matches/m-1',
            entryClassName: 'timeline-entry-match',
          },
        ],
      })
    );
    assert.ok(timelineHtml.includes('Sleep Session'));
    assert.ok(!timelineHtml.includes('vs Rivals'));
    assert.ok(timelineHtml.includes('/wellness/sleep/s-1/edit?returnTo=%2Ftimeline%3Ftype%3Dsleep'));
  });

  it('ensures forms eliminate unsafe router.back() calls and integrate unsaved-change protection', () => {
    const srcRoot = path.join(process.cwd(), 'src');
    const scanFiles = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const out: string[] = [];
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...scanFiles(full));
        else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
      }
      return out;
    };

    const allSrc = scanFiles(srcRoot);
    for (const filePath of allSrc) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(
        !content.includes('router.back('),
        `Found unsafe router.back() call in ${path.relative(process.cwd(), filePath)}`
      );
    }

    const guardedForms = [
      'src/components/matches/MatchForm.tsx',
      'src/components/training/TrainingForm.tsx',
      'src/components/wellness/NewWellnessClient.tsx',
      'src/components/wellness/EditSleepForm.tsx',
      'src/components/wellness/EditRecoveryForm.tsx',
      'src/components/wellness/EditNutritionForm.tsx',
      'src/app/profile/ProfileForm.tsx',
      'src/components/goals/GoalsWorkspace.tsx',
    ];
    for (const rel of guardedForms) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.ok(
        content.includes('useUnsavedChangesGuard'),
        `Expected ${rel} to integrate useUnsavedChangesGuard`
      );
    }
  });
});
