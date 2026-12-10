import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

(globalThis as unknown as { React: typeof React }).React = React;

import { StatusAlertBanner } from '@/components/ui/StateBanners';
import {
  DashboardIcon,
  MatchIcon,
  ShieldIcon,
  TimelineIcon,
  TrainingIcon,
  WellnessIcon,
} from '@/components/ui/Icons';
import { DataCompletenessPanel } from '@/components/quality/DataCompletenessPanel';
import { MatchListClient } from '@/components/matches/MatchListClient';
import { TrainingListClient } from '@/components/training/TrainingListClient';
import { TimelineClient } from '@/components/timeline/TimelineClient';
import { GoalsWorkspace } from '@/components/goals/GoalsWorkspace';
import { RecommendationsFeed } from '@/components/intelligence/RecommendationsFeed';
import { AuthCardForm } from '@/components/auth/AuthCardForm';
import { Sparkline } from '@/components/charts/Sparkline';
import type { DataQualityReport } from '@/lib/data-quality/service';
import type { GoalEvaluationDTO } from '@/services/goals';
import type { StructuredRecommendationDTO } from '@/services/intelligence/recommendation-engine';

describe('ELEVN Design System Tokens, Accessibility & Restraint Audit', () => {
  it('defines complete semantic tokens, tabular numerals, focus rings, skip link, and reduced-motion guards in globals.css', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');

    const requiredTokens = [
      '--border:',
      '--surface-elevated:',
      '--brand:',
      '--accent:',
      '--chart-series-1:',
      '--chart-series-2:',
      '--chart-series-3:',
      '--color-info:',
      '.text-success',
      '.text-danger',
      '.text-warning',
      '.badge-warning',
      '.alert-danger',
      '.telemetry-strip',
      '.data-table',
      '.skip-link',
      ':focus-visible',
      '@media (prefers-reduced-motion: reduce)',
      'tabular-nums',
    ];

    for (const token of requiredTokens) {
      assert.ok(css.includes(token), `Expected globals.css to define ${token}`);
    }

    // Ensure responsive layout tokens, safe-area support, fluid clamp, and coarse touch rules exist
    const responsiveTokens = [
      'min-height: 100dvh',
      'env(safe-area-inset-top)',
      'env(safe-area-inset-bottom)',
      'clamp(',
      '.mobile-topbar',
      '.sidebar-close-btn',
      '.data-table-responsive',
      '.sparkline-frame',
      '@media (pointer: coarse)',
    ];
    for (const rToken of responsiveTokens) {
      assert.ok(css.includes(rToken), `Expected globals.css to include responsive rule ${rToken}`);
    }

    // Verify Next.js viewport config allows pinch-zoom (no userScalable/maximumScale lockout) and covers notch safe area
    const layoutSource = fs.readFileSync(path.join(process.cwd(), 'src/app/layout.tsx'), 'utf8');
    assert.ok(layoutSource.includes('export const viewport: Viewport'));
    assert.ok(layoutSource.includes('viewportFit: "cover"') || layoutSource.includes("viewportFit: 'cover'"));
    assert.ok(layoutSource.includes('width: "device-width"') || layoutSource.includes("width: 'device-width'"));
    assert.ok(!layoutSource.includes('userScalable'));
    assert.ok(!layoutSource.includes('maximumScale'));

    // Ensure duplicate --color-info overwrite does not reappear
    const infoMatches = css.match(/--color-info\s*:/g) ?? [];
    assert.equal(infoMatches.length, 1, 'Expected single canonical --color-info token definition');
  });

  it('keeps AppShell chrome, sidebar, and primary UI components free of raw emojis and draft MVP labels', () => {
    const emojiPattern = /[🏏🎯💪😴💚🍎🧠📌📋🧤💭🔍✏⚠💤📦🛡️🔐⚡🧘🚴🏃💆]/u;
    const filesToCheck = [
      'src/app/layout.tsx',
      'src/components/layout/Sidebar.tsx',
      'src/app/page.tsx',
      'src/app/timeline/page.tsx',
      'src/app/report/page.tsx',
      'src/app/matches/page.tsx',
      'src/app/matches/[id]/page.tsx',
      'src/components/matches/MatchListClient.tsx',
      'src/components/matches/MatchForm.tsx',
      'src/app/training/page.tsx',
      'src/components/training/TrainingListClient.tsx',
      'src/components/training/TrainingForm.tsx',
      'src/app/wellness/page.tsx',
      'src/app/wellness/new/page.tsx',
      'src/components/wellness/EditSleepForm.tsx',
      'src/components/wellness/EditRecoveryForm.tsx',
      'src/components/wellness/EditNutritionForm.tsx',
      'src/app/profile/ProfileForm.tsx',
      'src/components/auth/AccountSecurityPanel.tsx',
      'src/components/backup/DataProtectionPanel.tsx',
    ];

    for (const relPath of filesToCheck) {
      const content = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
      assert.ok(!emojiPattern.test(content), `Unexpected raw emoji found in ${relPath}`);
    }

    const sidebarContent = fs.readFileSync(
      path.join(process.cwd(), 'src/components/layout/Sidebar.tsx'),
      'utf8',
    );
    assert.ok(!sidebarContent.includes('MVP Draft'), 'Sidebar must not expose draft placeholder footer text');
    assert.ok(sidebarContent.includes('aria-current'), 'Sidebar nav must announce active page via aria-current');
  });

  it('renders StatusAlertBanner, Icons, Sparkline, and DataCompletenessPanel with valid ARIA roles', () => {
    const dangerHtml = renderToStaticMarkup(
      React.createElement(StatusAlertBanner, { tone: 'danger', message: 'Network error preserved inputs' }),
    );
    assert.ok(dangerHtml.includes('role="alert"'));
    assert.ok(dangerHtml.includes('aria-live="assertive"'));

    const successHtml = renderToStaticMarkup(
      React.createElement(StatusAlertBanner, { tone: 'success', message: 'Record updated' }),
    );
    assert.ok(successHtml.includes('role="status"'));
    assert.ok(successHtml.includes('aria-live="polite"'));

    const iconsHtml = renderToStaticMarkup(
      React.createElement(
        'div',
        null,
        React.createElement(DashboardIcon),
        React.createElement(TimelineIcon),
        React.createElement(MatchIcon),
        React.createElement(TrainingIcon),
        React.createElement(WellnessIcon),
        React.createElement(ShieldIcon),
      ),
    );
    assert.ok(iconsHtml.includes('<svg'));
    assert.ok(iconsHtml.includes('aria-hidden="true"'));

    const sparkHtml = renderToStaticMarkup(
      React.createElement(Sparkline, {
        data: [
          { value: 120, label: '2026-01-01' },
          { value: 135, label: '2026-01-08' },
        ],
        ariaLabel: 'Strike rate trend across 2 matches',
      }),
    );
    assert.ok(sparkHtml.includes('role="img"'));
    assert.ok(sparkHtml.includes('aria-label="Strike rate trend across 2 matches"'));

    const report: DataQualityReport = {
      athleteId: 'athlete-1',
      dataClass: 'DEMO',
      generatedAt: '2026-01-10T00:00:00Z',
      overallCompletenessPercent: 85,
      duplicates: [],
      missingMeasurements: [],
      incompleteSessions: [],
      sourceBreakdown: { manual: 4 },
      classificationBreakdown: { REAL: 0, DEMO: 4, TEST: 0, UNKNOWN: 0 },
      domainCompleteness: [
        {
          domain: 'matches',
          label: 'Matches',
          recordCount: 2,
          completeRecords: 2,
          incompleteRecords: 0,
          completenessPercent: 100,
          status: 'complete',
          missingFields: [],
          sources: { manual: 2 },
        },
      ],
    };

    const qualityHtml = renderToStaticMarkup(
      React.createElement(DataCompletenessPanel, { report }),
    );
    assert.ok(qualityHtml.includes('role="progressbar"'));
    assert.ok(qualityHtml.includes('aria-valuenow="100"'));
    assert.ok(qualityHtml.includes('85% complete'));
  });

  it('renders filterable list views and interactive panels with semantic controls and empty states', () => {
    const matchHtml = renderToStaticMarkup(
      React.createElement(MatchListClient, {
        matches: [
          {
            match: {
              id: 'm-1',
              date: '2026-02-01',
              opponent: 'Deccan CC',
              format: 'T20',
              result: 'WON',
              venue: 'Pune Ground',
              ownTeamName: 'VIT',
              ballType: 'LEATHER',
              matchEnvironment: 'GROUND',
              pitchType: 'TURF',
              matchOvers: 20,
            },
            batting: { runs: 42, balls: 30, dismissal: 'Caught' },
            bowling: { wickets: 2, runsConceded: 24, overs: 4 },
            contextLabel: 'Leather · Ground · Turf · 20ov',
          },
        ],
      }),
    );
    assert.ok(matchHtml.includes('aria-pressed="true"'));
    assert.ok(matchHtml.includes('href="/matches/m-1/edit"'));

    const trainingHtml = renderToStaticMarkup(
      React.createElement(TrainingListClient, {
        sessions: [
          {
            id: 't-1',
            date: '2026-02-02',
            startTime: '07:00',
            durationMinutes: 60,
            activityType: 'batting',
            intensity: 'Moderate',
            rpe: 6,
            notes: 'Powerplay scenarios',
          },
        ],
      }),
    );
    assert.ok(trainingHtml.includes('360 AU'));
    assert.ok(trainingHtml.includes('href="/training/t-1/edit"'));

    const timelineHtml = renderToStaticMarkup(
      React.createElement(TimelineClient, {
        items: [
          {
            key: 'k-1',
            date: '2026-02-02',
            time: '07:00',
            type: 'sleep',
            categoryLabel: 'Sleep',
            title: 'Sleep Session',
            summary: '7.5h · Quality 4/5',
            primaryStat: '7.5h',
            link: '/wellness/sleep/s-1/edit',
            entryClassName: 'timeline-entry-sleep',
          },
        ],
      }),
    );
    assert.ok(timelineHtml.includes('href="/wellness/sleep/s-1/edit"'));
    assert.ok(timelineHtml.includes('aria-pressed="true"'));

    const goals: GoalEvaluationDTO[] = [
      {
        id: 'g-1',
        title: 'Maintain 7.5h Sleep',
        category: 'sleep_consistency',
        categoryLabel: 'Sleep Consistency',
        groupLabel: 'Recovery & Lifestyle',
        description: null,
        targetMetric: 'sleep_duration_hours',
        unit: 'hours',
        relevantMetrics: ['sleep_duration_hours'],
        startDate: '2026-01-01',
        targetDate: null,
        goalStatus: 'active',
        progressStatus: 'on_track',
        baselineValue: 6.8,
        targetValue: 7.5,
        currentValue: 7.6,
        verifiedSampleCount: 5,
        progressPercent: 100,
        measurableBasis: true,
        progressBasisReason: 'Verified post-start mean >= target',
        cricketContext: {
          ballType: null,
          pitchType: null,
          matchEnvironment: null,
          format: null,
          targetOvers: null,
        },
        trainingCompleted: {
          sessionsCount: 3,
          explicitlyLinkedCount: 1,
          totalMinutes: 150,
          totalLoadAU: 900,
          unratedSessionsCount: 0,
          recentSessions: [],
        },
        performanceChanges: {
          deltaFromBaseline: 0.8,
          deltaFromTarget: 0.1,
          percentChangeFromBaseline: 11.8,
          directionLabel: 'improving',
        },
        progressOverTime: [
          { date: '2026-02-01', value: 7.6, label: 'Sleep', recordId: 's-1' },
        ],
        consistency: {
          weeksElapsed: 2,
          activeWeeksCount: 2,
          weeklyConsistencyPct: 100,
          targetAdherenceHits: 4,
          targetAdherenceTotal: 5,
        },
        relevantEvidence: {
          linkedInsightsCount: 1,
          linkedRecommendationsCount: 1,
          highlights: ['Sleep duration increased above baseline'],
          limitations: [],
        },
        achievementCheck: {
          eligible: true,
          reason: 'Target sustained across verified logs',
          verifiedAtValue: 7.6,
          verifiedSampleCount: 5,
        },
        suggestedAdjustment: 'Maintain consistent pre-sleep schedule',
        updatedAt: '2026-02-02T00:00:00Z',
      },
    ];
    const goalsHtml = renderToStaticMarkup(React.createElement(GoalsWorkspace, { initialGoals: goals }));
    assert.ok(goalsHtml.includes('role="progressbar"'));
    assert.ok(goalsHtml.includes('Maintain 7.5h Sleep'));

    const recs: StructuredRecommendationDTO[] = [
      {
        id: 'rec-1',
        athleteId: 'ath-1',
        dataClass: 'DEMO',
        recommendationType: 'daily',
        category: 'recovery',
        title: 'Protect sleep window before match day',
        observation: 'Recent 3-night sleep duration dipped 0.7h below personal baseline.',
        reasoning: 'Contextual baseline comparison against prior 14-day sleep series.',
        supportingEvidence: ['3-night mean: 6.5h vs 7.2h baseline'],
        suggestedAction: 'Target 22:30 bedtime tonight.',
        monitoringMetric: 'sleep_duration_hours',
        confidence: 'moderate',
        confidenceScore: 72,
        status: 'new',
        creationDate: '2026-02-02',
        matchId: null,
        insightId: null,
        sessionId: null,
        relevantGoalId: null,
        relevantGoal: null,
        userFeedbackNote: null,
        outcomeNote: null,
        dedupeKey: 'rec-1',
        updatedAt: '2026-02-02T00:00:00Z',
      } as unknown as StructuredRecommendationDTO,
    ];
    const recsHtml = renderToStaticMarkup(
      React.createElement(RecommendationsFeed, { initialRecommendations: recs }),
    );
    assert.ok(recsHtml.includes('aria-pressed="true"'));
    assert.ok(recsHtml.includes('class="grid-2"'));

    const matchCardHtml = renderToStaticMarkup(
      React.createElement(MatchListClient, {
        matches: [
          {
            match: {
              id: 'm-resp',
              date: '2026-02-04',
              opponent: 'Pune CC',
              format: 'T20',
              result: 'WON',
              venue: 'University Ground',
              ownTeamName: 'ELEVN XI',
              ballType: 'LEATHER',
              matchEnvironment: 'GROUND',
              pitchType: 'TURF',
              matchOvers: 20,
            },
            batting: { runs: 31, balls: 20, dismissal: 'Not Out' },
            bowling: null,
            contextLabel: 'Leather · Ground · Turf · 20 ov',
          },
        ],
      }),
    );
    assert.ok(matchCardHtml.includes('data-table-responsive'), 'Match list collapses to stacked rows on narrow screens');
    assert.ok(!AuthCardForm.toString().includes('userScalable'));
  });
});
