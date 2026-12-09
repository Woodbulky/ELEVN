import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { NextRequest } from 'next/server';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import { getDb, getSqlite, schema } from '@/lib/db';
import {
  DEFAULT_GROQ_MODEL_ID,
  getDefaultAIProvider,
  type AIExplanationProvider,
} from '@/lib/ai-provider';
import {
  buildCanonicalRecordProvenance,
  CORE_METRIC_DEFINITIONS,
  CRICKET_SPORT_DEFINITION,
  createScopedMetricRegistry,
  fromStructuredFindingToEnvelope,
  FUTURE_EXPANSION_READINESS_MATRIX,
  isNotOutDismissal,
  normalizeCricketOversNotation,
  normalizeDismissalLabel,
  normalizeOptionalNumericMeasurement,
  type ExternalSourceAdapterContract,
  type MetricDefinition,
} from '@/services/architecture';
import { computeBattingAnalytics, generateMatchFindingEvidence } from '@/services/analytics';
import { calculateAggregatedBatting } from '@/engines/cricket-metrics';
import { validateRecommendationSafetyAndScope } from '@/services/decisions/registry';
import type { RecommendationDefinition } from '@/services/decisions/types';
import { executeIntelligenceChatTurn } from '@/services/intelligence/chat-service';
import { generateGroundedReportNarrative } from '@/services/reporting/narrative';
import { loadWorkspace } from '@/services/reporting/workspace';
import type { ReportSectionExtension } from '@/services/reporting/model';
import {
  dispatchStoredIntelligenceJob,
  enqueueBackgroundJob,
  registerTestOnlyBackgroundJobExtension,
} from '@/services/intelligence/triggers';
import { GET as getHealthApi } from '@/app/api/health/route';
import type { BattingPerformance } from '@/lib/db/schema';

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Prompt 47 — Extensible Product Architecture & Expansion Readiness', () => {
  it('enforces module dependency boundaries and AI provider isolation across src/', () => {
    const root = path.join(process.cwd(), 'src');
    const engineFiles = walkSourceFiles(path.join(root, 'engines'));
    const serviceFiles = walkSourceFiles(path.join(root, 'services'));
    const componentFiles = walkSourceFiles(path.join(root, 'components'));
    const allSrcFiles = walkSourceFiles(root);

    // 1. Engines & domain services must NEVER import React UI/App components; engines must stay strictly downward (never import @/services/)
    for (const file of engineFiles) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(
        /from ['"]@\/services\/|from ['"]next\/headers['"]/.test(content),
        false,
        `Engine upward/server leakage violation: ${file} imports @/services or next/headers`
      );
    }
    for (const file of [...engineFiles, ...serviceFiles]) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(
        /from ['"]@\/(?:components|app)\//.test(content),
        false,
        `Boundary violation: ${file} imports from @/components or @/app`
      );
    }
    const normSrc = fs.readFileSync(
      path.join(root, 'services', 'architecture', 'normalization.ts'),
      'utf8'
    );
    assert.equal(
      /next\/headers|@\/lib\/environment|@\/lib\/db/.test(normSrc),
      false,
      'normalization.ts must stay server-header & DB free for safe client sharing'
    );

    // 2. UI components must NEVER execute direct SQLite/DB imports
    for (const file of componentFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const hasRuntimeDbImport =
        /import\s+(?!type\b)[^;\n]*from\s+['"]@\/lib\/db/.test(content) ||
        /from\s+['"]better-sqlite3['"]/.test(content);
      assert.equal(
        hasRuntimeDbImport,
        false,
        `Boundary violation: UI component ${file} contains runtime DB import`
      );
    }

    // 3. Direct groq-sdk & getGroqClient calls must remain isolated inside src/lib/groq.ts & src/lib/ai-provider.ts
    for (const file of allSrcFiles) {
      const rel = path.relative(root, file).replace(/\\/g, '/');
      if (rel === 'lib/groq.ts' || rel === 'lib/ai-provider.ts') continue;
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(
        /from\s+['"]groq-sdk['"]|\bgetGroqClient\b/.test(content),
        false,
        `Provider coupling violation: ${rel} references groq-sdk/getGroqClient directly outside lib/ai-provider.ts`
      );
    }
  });

  it('POC A & Normalization: extends metrics via createScopedMetricRegistry cleanly and preserves dismissal & overs semantics', () => {
    const sampleBat: BattingPerformance[] = [
      {
        id: 'b1',
        matchId: 'm1',
        athleteId: 'ath-1',
        date: '2026-07-01',
        runs: 48,
        balls: 30,
        fours: 5,
        sixes: 2,
        battingPosition: 3,
        dismissal: 'not_out',
        source: 'manual',
        dataClass: 'REAL',
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: null,
        createdAt: null,
        updatedAt: null,
      },
      {
        id: 'b2',
        matchId: 'm2',
        athleteId: 'ath-1',
        date: '2026-07-08',
        runs: 32,
        balls: 20,
        fours: 4,
        sixes: 0,
        battingPosition: 3,
        dismissal: 'Caught',
        source: 'manual',
        dataClass: 'REAL',
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: null,
        createdAt: null,
        updatedAt: null,
      },
    ];

    // Normalized Not Out parity between engines/cricket-metrics and services/analytics/cricket-performance
    assert.equal(isNotOutDismissal('not_out'), true);
    assert.equal(normalizeDismissalLabel('not_out'), 'Not Out');
    const engineAgg = calculateAggregatedBatting(sampleBat);
    const serviceAgg = computeBattingAnalytics(sampleBat);
    assert.equal(engineAgg.battingAverage, 80);
    assert.equal(serviceAgg.battingAverage, 80);
    assert.equal(CORE_METRIC_DEFINITIONS.batting_average.calculate(sampleBat), 80);
    assert.equal(CORE_METRIC_DEFINITIONS.batting_strike_rate.calculate(sampleBat), 160);

    // Zero-denominator safety & cricket base-6 overs normalization
    assert.equal(CORE_METRIC_DEFINITIONS.batting_average.calculate([]), null);
    assert.equal(CORE_METRIC_DEFINITIONS.training_session_load.calculate([]), null);
    assert.equal(normalizeOptionalNumericMeasurement(null), null);
    assert.equal(normalizeCricketOversNotation(6.5).legalDeliveries, 41);
    assert.throws(() => normalizeCricketOversNotation(6.7));

    // Register isolated test-only cricket extension metric without touching global catalog
    const registry = createScopedMetricRegistry();
    const boundaryShareExt: MetricDefinition<BattingPerformance[], number | null> = {
      id: 'test.cricket.dot_free_boundary_pct',
      domain: 'cricket_batting',
      displayName: 'Test Boundary Run %',
      description: 'Test-only metric extension verifying pluggable calculation behavior.',
      unit: '%',
      requiredInputs: ['runs', 'fours', 'sixes'],
      calculationMethod: '(4*fours + 6*sixes)/runs * 100',
      aggregationMethod: 'pooled_cohort_ratio',
      contextRequirements: ['format'],
      missingDataBehaviour: 'Null when runs === 0',
      zeroValueBehaviour: 'Null when total runs equal zero',
      improvementDirection: 'higher_is_better',
      comparisonEligibility: 'Matched context only',
      minimumObservationRequirements: 1,
      calculationVersion: 'test.v1',
      limitations: ['Test extension metric only.'],
      calculate(rows) {
        const r = rows.reduce((s, x) => s + x.runs, 0);
        if (r === 0) return null;
        const b = rows.reduce((s, x) => s + (x.fours ?? 0) * 4 + (x.sixes ?? 0) * 6, 0);
        return Number(((b / r) * 100).toFixed(1));
      },
    };
    registry.registerExtension(boundaryShareExt);
    assert.equal(registry.get('test.cricket.dot_free_boundary_pct')?.calculate(sampleBat), 60);
    assert.throws(() => registry.registerExtension(CORE_METRIC_DEFINITIONS.batting_average));
  });

  it('POC B & D: validates RecommendationDefinition extensibility and synthetic ExternalSourceAdapterContract', () => {
    const extRecDef: RecommendationDefinition = {
      id: 'TEST_B_BOUNDARY_TEMPO',
      name: 'Test Powerplay Boundary Tempo Check',
      categoryCode: 'B',
      categoryLabel: 'Cricket Skill Development',
      legacyCategory: 'training',
      athleteProblem: 'Test extension definition validating schema & safety gates.',
      applicableRoles: [...CRICKET_SPORT_DEFINITION.supportedRoles],
      requiredEvidence: ['>= 4 matched innings'],
      optionalEvidence: [],
      contraindications: ['Insufficient sample'],
      defaultCandidateAction: 'Compare powerplay boundary options during target-paced net sessions.',
      alternativeActions: [
        {
          id: 'alt_monitor',
          label: 'Option A: Monitor only',
          actionText: 'Log boundaries without drill adjustments across next 2 matches.',
          tradeOffs: 'Zero workload shift.',
          constraintFit: 'observation_only',
        },
      ],
      monitoringTemplate: {
        primaryMetric: 'Batting boundary %',
        processMetrics: ['Target-pace nets logged'],
        outcomeMetrics: ['Boundary share of runs'],
        reviewHorizonDays: 14,
        reviewCriteria: 'Re-evaluate after 2 comparable innings.',
      },
      reviewCriteria: 'Re-evaluate after 2 comparable innings.',
      limitations: ['Test-only definition'],
      version: '1.0.0-test',
      status: 'experimental',
    };
    const safeRes = validateRecommendationSafetyAndScope(extRecDef.defaultCandidateAction);
    assert.equal(safeRes.safe, true);
    const blockedRes = validateRecommendationSafetyAndScope(
      'Diagnose stress fracture and prescribe physical therapy immediately.'
    );
    assert.equal(blockedRes.safe, false);

    // POC D — Isolated Synthetic Source Adapter Contract (Zero live network/OAuth calls)
    const syntheticAdapter: ExternalSourceAdapterContract<
      { extId: string; date: string; runs: number; balls: number; dismissal: string },
      { date: string; runs: number; balls: number; dismissal: string | null }
    > = {
      providerId: 'synthetic_fixture',
      sourceType: 'manual',
      validateOwnershipAndConsent(athleteId) {
        return athleteId.startsWith('ath-')
          ? { allowed: true }
          : { allowed: false, reason: 'Invalid athlete scope.' };
      },
      normalizeRecord(raw, ctx) {
        if (!raw.date) return { ok: false, reason: 'Missing observation date.' };
        return {
          ok: true,
          canonical: {
            date: raw.date,
            runs: raw.runs,
            balls: raw.balls,
            dismissal: normalizeDismissalLabel(raw.dismissal),
          },
          provenance: buildCanonicalRecordProvenance({
            athleteId: ctx.athleteId,
            dataClass: ctx.dataClass,
            source: 'manual',
            sourceReference: `synthetic/${raw.extId}`,
            observedAt: raw.date,
            units: { runs: 'count', balls: 'count' },
          }),
          dedupeExternalId: raw.extId,
        };
      },
    };

    assert.equal(syntheticAdapter.validateOwnershipAndConsent('invalid').allowed, false);
    const normalized = syntheticAdapter.normalizeRecord(
      { extId: 'ext-1', date: '2026-07-15', runs: 41, balls: 25, dismissal: 'not_out' },
      { athleteId: 'ath-1', dataClass: 'REAL' }
    );
    assert.equal(normalized.ok, true);
    if (normalized.ok) {
      assert.equal(normalized.canonical.dismissal, 'Not Out');
      assert.equal(normalized.provenance.athleteId, 'ath-1');
    }
  });

  it('POC C, E, F & Matrix: swaps mock AIProvider cleanly, extends report & background jobs, and enforces honest matrix', async () => {
    const auth = await setupIsolatedTestAuthDb('demo');
    let cleanupJobExt: (() => void) | null = null;
    try {
      const db = getDb();
      const sqlite = getSqlite();
      const athleteId = auth.user.athleteId;

      db.insert(schema.matches)
        .values({
          id: 'p47-m1',
          athleteId,
          date: '2026-07-10',
          format: 'T20',
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          dataClass: 'REAL',
          recordStatus: 'active',
        })
        .run();
      db.insert(schema.battingPerformances)
        .values({
          id: 'p47-b1',
          matchId: 'p47-m1',
          athleteId,
          date: '2026-07-10',
          runs: 44,
          balls: 30,
          dismissal: 'Caught',
          dataClass: 'REAL',
          recordStatus: 'active',
        })
        .run();

      // UnifiedEvidenceEnvelope check from live finding
      const matchFinding = await generateMatchFindingEvidence({
        athleteId,
        dataClass: 'REAL',
        matchId: 'p47-m1',
        db,
        sqlite,
      });
      const envelope = fromStructuredFindingToEnvelope({
        evidence: matchFinding.finding.evidence,
        athleteId,
        dataClass: 'REAL',
        confidence: matchFinding.finding.confidence.level,
      });
      assert.equal(envelope.athleteId, athleteId);
      assert.equal(envelope.evidenceType, 'descriptive_performance');

      // POC C — Mock AI Provider swap preserving deterministic analytics & fallback
      const mockProvider: AIExplanationProvider = {
        providerId: 'mock-provider-v1',
        defaultModel: 'mock-deterministic-model',
        supportedCapabilities: ['explanation', 'structured_json', 'report_narrative'],
        isConfigured: () => true,
        healthStatus: () => ({
          providerId: 'mock-provider-v1',
          configured: true,
          defaultModel: 'mock-deterministic-model',
          supportedCapabilities: ['explanation', 'structured_json', 'report_narrative'],
        }),
        classifyError: err => getDefaultAIProvider().classifyError(err),
        async generateCompletion(req) {
          if (req.responseFormat === 'json_object') {
            return {
              providerId: 'mock-provider-v1',
              modelUsed: 'mock-deterministic-model',
              content: JSON.stringify({
                headline: 'Grounded T20 match summary',
                overview: 'Observed 1 match and 44 runs in Leather Ground T20 without causal claims.',
                highlights: ['Logged 1 match (44 runs) in the selected 30 day window.'],
                caution: 'Observational summary only; sample remains small.',
              }),
            };
          }
          return {
            providerId: 'mock-provider-v1',
            modelUsed: 'mock-deterministic-model',
            content: 'In your Leather Ground T20 match, 44 runs were logged across 1 innings.',
          };
        },
      };

      const chatWithMock = await executeIntelligenceChatTurn({
        athleteId,
        dataClass: 'REAL',
        messages: [{ role: 'user', content: 'Summarize my latest match runs cleanly.' }],
        contextData: {
          athlete: {
            name: 'P47 Athlete',
            role: 'Batter',
            battingStyle: 'Right-hand',
            bowlingStyle: null,
            level: 'Club',
            trainingEnvironment: 'Ground',
            developmentPriorities: ['Batting'],
          },
          environment: { mode: 'real', dataClass: 'REAL' },
          currentState: {
            matchCount: 1,
            sessionCount: 0,
            battingSR: 146.67,
            battingBaseline: null,
            battingDeviation: null,
            bowlingEcon: null,
            bowlingBaseline: null,
            bowlingDeviation: null,
            load7d: 0,
            load28d: 0,
            acwr: null,
            acwrClass: 'Unrated',
            loadTrend: 'Flat',
            latestSleep: null,
            sleepBaseline: null,
            sleepDeviation: null,
            latestRecoveryScore: null,
            recoveryBaseline: null,
          },
          contextGroups: [],
          recentMatches: [],
          recentInsights: [],
        },
        persistAthleteExists: false,
        aiProviderOverride: mockProvider,
        sqlite,
        db,
      });
      assert.ok(chatWithMock.reply.includes('44'));

      const healthRes = await getHealthApi(new NextRequest('http://127.0.0.1:3001/api/health'));
      assert.equal(healthRes.status, 200);
      const healthJson = (await healthRes.json()) as {
        checks: { aiNarrative: { providerId: string; model: string } };
      };
      assert.equal(healthJson.checks.aiNarrative.providerId, 'groq');
      assert.equal(healthJson.checks.aiNarrative.model, DEFAULT_GROQ_MODEL_ID);

      // POC E — ReportSectionExtension cleanly plugs into loadWorkspace without altering core math
      const testSectionExt: ReportSectionExtension = {
        sectionId: 'test_extension_poc',
        title: 'Extension proof-of-concept diagnostics',
        supportedViews: ['reports'],
        reportSectionCode: 'EXT-TEST',
        buildSection({ makeMetric }) {
          return {
            key: 'test_extension_poc',
            title: 'Extension proof-of-concept diagnostics',
            reportSectionCode: 'EXT-TEST',
            question: 'Does ReportSectionExtension integrate cleanly without modifying core reports?',
            note: 'Pluggable test report extension verified.',
            metrics: [makeMetric('Extension check value', 'count', 1, 1)],
            plots: [],
          };
        },
      };

      const ws = await loadWorkspace(
        { view: 'reports', range: '30' },
        { athleteId, dataClass: 'REAL' },
        { extensionSections: [testSectionExt] }
      );
      assert.ok(!('error' in ws));
      assert.ok(ws.sections.some(s => s.reportSectionCode === 'EXT-TEST'));

      const narrative = await generateGroundedReportNarrative(
        {
          identity: ws.identity,
          classification: ws.classification,
          profile: ws.profile,
          timezone: ws.timezone,
          window: ws.window,
          sections: ws.sections,
          previous: ws.previous,
        },
        { allowAi: true, provider: mockProvider }
      );
      assert.equal(narrative.mode, 'groq');
      assert.ok(narrative.headline.includes('Grounded'));

      // POC F — Test-only Background Job Extension (validation, idempotency, execution, failure)
      cleanupJobExt = registerTestOnlyBackgroundJobExtension({
        domainKey: 'test_ext_audit_sweep',
        eventName: 'test_ext.audit',
        validatePayload(payload) {
          if (typeof payload.checkTag !== 'string' || payload.checkTag.length < 2) {
            throw new Error('Missing valid checkTag string');
          }
        },
        async execute(ctx) {
          return { executedFor: ctx.athleteId, tag: ctx.payload.checkTag };
        },
      });

      assert.throws(() =>
        enqueueBackgroundJob({
          jobKind: 'event',
          testExtensionDomain: 'test_ext_audit_sweep',
          athleteId,
          dataClass: 'REAL',
          payloadFingerprint: {},
          sqlite,
          db,
        })
      );

      const j1 = enqueueBackgroundJob({
        jobKind: 'event',
        testExtensionDomain: 'test_ext_audit_sweep',
        athleteId,
        dataClass: 'REAL',
        payloadFingerprint: { checkTag: 'poc_run' },
        sqlite,
        db,
      });
      const j2 = enqueueBackgroundJob({
        jobKind: 'event',
        testExtensionDomain: 'test_ext_audit_sweep',
        athleteId,
        dataClass: 'REAL',
        payloadFingerprint: { checkTag: 'poc_run' },
        sqlite,
        db,
      });
      assert.equal(j2.deduplicated, true);
      assert.equal(j2.jobId, j1.jobId);

      const execRes = await dispatchStoredIntelligenceJob(j1.jobId, { sqlite, db });
      assert.equal(execRes.status, 'completed');
      assert.equal(execRes.summary.tag, 'poc_run');

      // Matrix honesty check: Coach, Team, Video, External wearables remain blocked/deferred
      assert.equal(FUTURE_EXPANSION_READINESS_MATRIX.length, 20);
      const deferredAreas = FUTURE_EXPANSION_READINESS_MATRIX.filter(e =>
        ['EXP-06', 'EXP-12', 'EXP-13', 'EXP-15', 'EXP-16'].includes(e.id)
      );
      for (const item of deferredAreas) {
        assert.notEqual(item.classification, 'A_EXTENSION_POINT_VERIFIED');
      }
    } finally {
      cleanupJobExt?.();
      auth.cleanup();
    }
  });
});
