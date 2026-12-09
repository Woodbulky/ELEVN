import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AppRouterContext,
  type AppRouterInstance,
} from 'next/dist/shared/lib/app-router-context.shared-runtime';

(globalThis as unknown as { React: typeof React }).React = React;

const mockRouter: AppRouterInstance = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
};

import { Sparkline } from '@/components/charts/Sparkline';
import { DataCompletenessPanel } from '@/components/quality/DataCompletenessPanel';
import { RecommendationsFeed } from '@/components/intelligence/RecommendationsFeed';
import { MatchListClient } from '@/components/matches/MatchListClient';
import { TrainingListClient } from '@/components/training/TrainingListClient';
import { AuthCardForm } from '@/components/auth/AuthCardForm';
import TrainingForm from '@/components/training/TrainingForm';
import type { DataQualityReport } from '@/lib/data-quality/service';
import type { StructuredRecommendationDTO } from '@/services/intelligence/recommendation-engine';

function relativeLuminance(hex: string): number {
  const channels = [0, 2, 4]
    .map(i => parseInt(hex.slice(1 + i, 3 + i), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = Math.max(relativeLuminance(fgHex), relativeLuminance(bgHex));
  const l2 = Math.min(relativeLuminance(fgHex), relativeLuminance(bgHex));
  return (l1 + 0.05) / (l2 + 0.05);
}

function extractCssVar(css: string, name: string): string {
  const match = css.match(new RegExp(`${name}\\s*:\\s*(#[0-9A-Fa-f]{6})`));
  assert.ok(match, `Expected CSS variable ${name} with hex color in globals.css`);
  return match[1];
}

describe('Prompt 28 Accessibility Audit: Contrast, Semantics, Charts, Live Regions & Keyboard Guards', () => {
  it('enforces WCAG 2.2 AA contrast (>= 4.5:1) for all semantic text and status tokens across dark surfaces', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');
    const surfaces = {
      base: extractCssVar(css, '--surface-base'),
      card: extractCssVar(css, '--surface-card'),
      overlay: extractCssVar(css, '--surface-overlay'),
      elevated: extractCssVar(css, '--surface-elevated'),
    };
    const foregrounds = {
      textPrimary: extractCssVar(css, '--text-primary'),
      textSecondary: extractCssVar(css, '--text-secondary'),
      textTertiary: extractCssVar(css, '--text-tertiary'),
      colorSuccess: extractCssVar(css, '--color-success'),
      colorWarning: extractCssVar(css, '--color-warning'),
      colorDanger: extractCssVar(css, '--color-danger'),
      colorInfo: extractCssVar(css, '--color-info'),
      brandAccent: extractCssVar(css, '--brand-accent'),
    };

    for (const [fgName, fgHex] of Object.entries(foregrounds)) {
      for (const [bgName, bgHex] of Object.entries(surfaces)) {
        const ratio = contrastRatio(fgHex, bgHex);
        assert.ok(
          ratio >= 4.5,
          `Expected ${fgName} (${fgHex}) on ${bgName} (${bgHex}) to meet 4.5:1 AA, got ${ratio.toFixed(2)}:1`
        );
      }
    }

    assert.ok(css.includes('.sr-only'), 'Expected .sr-only utility class in globals.css');
    assert.ok(css.includes('visibility: hidden'), 'Closed off-screen drawer must set visibility: hidden');
    assert.ok(css.includes('[aria-invalid="true"]'), 'Expected non-color aria-invalid styling for invalid fields');
    assert.ok(css.includes('prefers-reduced-motion: reduce'), 'Expected prefers-reduced-motion guard');
  });

  it('provides accessible chart descriptions, min/max/trend summaries, and non-color trend context', () => {
    const html = renderToStaticMarkup(
      React.createElement(Sparkline, {
        data: [
          { value: 112.5, label: '2026-04-01' },
          { value: 128.0, label: '2026-04-05' },
          { value: 141.2, label: '2026-04-09' },
        ],
        valuePrefix: 'SR: ',
        decimals: 1,
        baseline: 120.0,
        ariaLabel: 'Batting strike rate trend across 3 innings',
      })
    );

    assert.ok(html.includes('role="img"'));
    assert.ok(html.includes('aria-describedby='));
    assert.ok(html.includes('rising overall'));
    assert.ok(html.includes('SR: 112.5 to SR: 141.2'));
    assert.ok(html.includes('baseline 120.0'));
    assert.ok(html.includes('aria-hidden="true"'));
  });

  it('exposes accessible progressbar valuetext, form labels, ARIA required, and clear stat descriptions', () => {
    const dqReport: DataQualityReport = {
      athleteId: 'ath-1',
      dataClass: 'DEMO',
      generatedAt: '2026-04-10T00:00:00Z',
      overallCompletenessPercent: 80,
      domainCompleteness: [
        {
          domain: 'sleep',
          label: 'Sleep Records',
          recordCount: 5,
          completeRecords: 4,
          incompleteRecords: 1,
          completenessPercent: 80,
          missingFields: ['sleep_quality'],
          status: 'good',
          sources: { manual: 5 },
        },
      ],
      duplicates: [],
      missingMeasurements: [],
      incompleteSessions: [],
      sourceBreakdown: { manual: 5 },
      classificationBreakdown: { DEMO: 5, REAL: 0, TEST: 0, UNKNOWN: 0 },
    };

    const dqHtml = renderToStaticMarkup(
      React.createElement(DataCompletenessPanel, { report: dqReport })
    );
    assert.ok(dqHtml.includes('<h2'));
    assert.ok(dqHtml.includes('role="progressbar"'));
    assert.ok(dqHtml.includes('aria-valuetext="80% complete (4 of 5 records)"'));

    const matchHtml = renderToStaticMarkup(
      React.createElement(MatchListClient, {
        matches: [
          {
            match: {
              id: 'm-a11y',
              date: '2026-04-10',
              opponent: 'Access XI',
              format: 'T20',
              result: 'WON',
              venue: 'Central Oval',
              ownTeamName: 'ELEVN XI',
              ballType: 'LEATHER',
              matchEnvironment: 'GROUND',
              pitchType: 'TURF_GRASS',
              matchOvers: 20,
            },
            batting: { runs: 64, balls: 40, dismissal: 'Not Out' },
            bowling: { wickets: 3, runsConceded: 21, overs: 4 },
            contextLabel: 'T20 · Leather',
          },
        ],
      })
    );
    assert.ok(matchHtml.includes('Batting: 64 runs off 40 balls, Strike Rate 160.0'));
    assert.ok(matchHtml.includes('Bowling: 3 wickets for 21 runs, Economy 5.25'));
    assert.ok(matchHtml.includes('View match vs Access XI on 2026-04-10'));
    assert.ok(matchHtml.includes('Edit match vs Access XI on 2026-04-10'));

    const trainingHtml = renderToStaticMarkup(
      React.createElement(TrainingListClient, {
        sessions: [
          {
            id: 't-a11y',
            date: '2026-04-11',
            startTime: '08:00',
            durationMinutes: 50,
            activityType: 'batting',
            intensity: 'High',
            rpe: 8,
            notes: null,
          },
        ],
      })
    );
    assert.ok(trainingHtml.includes('Edit batting session on 2026-04-11'));

    const recs: StructuredRecommendationDTO[] = [
      {
        id: 'rec-a11y',
        recommendationType: 'immediate',
        status: 'new',
        confidence: 'moderate',
        confidenceScore: 68,
        title: 'Maintain pre-match recovery consistency',
        observation: 'Sleep averaged 7.6h ahead of recent wins.',
        reasoning: 'Consistent rest aligns with steadier batting control.',
        supportingEvidence: ['7.6h avg prior 3 matches'],
        suggestedAction: 'Keep 7.5h sleep window ahead of T20 fixtures.',
        monitoringMetric: 'sleep_duration_hours',
        creationDate: '2026-04-10',
        createdAt: '2026-04-10T00:00:00Z',
        category: 'sleep',
        topicKey: 'sleep-a11y',
        insightId: null,
        matchId: null,
        sessionId: null,
        relevantGoal: null,
        userFeedbackNote: null,
        feedbackUpdatedAt: null,
        statusHistory: [],
        outcomeNote: null,
        modelUsed: null,
        source: 'deterministic',
        updatedAt: '2026-04-10T00:00:00Z',
      },
    ];
    const recHtml = renderToStaticMarkup(
      React.createElement(RecommendationsFeed, { initialRecommendations: recs })
    );
    assert.ok(recHtml.includes('Optional feedback note for recommendation Maintain pre-match recovery consistency'));
    assert.ok(recHtml.includes('Confidence: moderate'));
    assert.ok(recHtml.includes('role="group" aria-label="Filter recommendations by type"'));

    const authHtml = renderToStaticMarkup(
      React.createElement(
        AppRouterContext.Provider,
        { value: mockRouter },
        React.createElement(AuthCardForm, { mode: 'register' })
      )
    );
    assert.ok(authHtml.includes('aria-required="true"'));
    assert.ok(authHtml.includes('id="auth-password-hint"'));
    assert.ok(authHtml.includes('Minimum 8 characters including a letter and a number.'));

    const trainingFormHtml = renderToStaticMarkup(
      React.createElement(
        AppRouterContext.Provider,
        { value: mockRouter },
        React.createElement(TrainingForm, {})
      )
    );
    assert.ok(trainingFormHtml.includes('id="training-duration-hint"'));
    assert.ok(trainingFormHtml.includes('aria-valuetext="5 out of 10"'));
    assert.ok(trainingFormHtml.includes('aria-required="true"'));
  });

  it('enforces live chat log roles, keyboard tab handlers, and removes disabled color contrast misuse across src/', () => {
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
        !/tabIndex=\{?[1-9]/.test(content),
        `Found positive tabIndex anti-pattern in ${path.relative(process.cwd(), filePath)}`
      );
      assert.ok(
        !content.includes('var(--text-disabled)'),
        `Avoid low-contrast --text-disabled on active JSX content in ${path.relative(process.cwd(), filePath)}`
      );
    }

    const iwSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/intelligence/IntelligenceWorkspace.tsx'),
      'utf8'
    );
    assert.ok(iwSource.includes('role="log"'));
    assert.ok(iwSource.includes('aria-live="polite"'));
    assert.ok(iwSource.includes('prefers-reduced-motion: reduce'));

    const matchFormSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/matches/MatchForm.tsx'),
      'utf8'
    );
    assert.ok(matchFormSource.includes('handleTabKeyDown'));
    assert.ok(matchFormSource.includes('aria-invalid='));
    assert.ok(matchFormSource.includes('<fieldset'));

    const wellnessFormSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/wellness/NewWellnessClient.tsx'),
      'utf8'
    );
    assert.ok(wellnessFormSource.includes('handleTabKeyDown'));

    const reportChartSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/reports/ReportChart.tsx'),
      'utf8'
    );
    assert.ok(reportChartSource.includes('<h3>{plot.title}</h3>'));
    assert.ok(!reportChartSource.includes('<h4>'), 'ReportChart headings must follow h2 without skipping to h4');
  });
});
