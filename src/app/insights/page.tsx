import {
  getIntelligenceContext,
  getIntelligenceWorkspaceDataAction,
} from '@/actions/intelligence';
import { fetchIntelligenceJobsAndSchedules } from '@/actions/triggers';
import { getDataQualityReport } from '@/actions/quality';
import { DataCompletenessPanel } from '@/components/quality/DataCompletenessPanel';
import { MLFoundationPanel } from '@/components/intelligence/MLFoundationPanel';
import { IntelligenceWorkspace } from '@/components/intelligence/IntelligenceWorkspace';
import { OutcomeIntelligencePanel } from '@/components/intelligence/OutcomeIntelligencePanel';
import { getActiveScope } from '@/lib/environment';
import { getAthleteMLFoundationBundle, listAthleteMLRegistryHistory } from '@/services/ml';
import { getOutcomeIntelligenceBundle, listHistoricalOutcomeSnapshots } from '@/services/outcomes';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { PageHeader } from '@/components/ui/PageHeader';
import Link from 'next/link';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { getDefaultAIProvider } from '@/lib/ai-provider';
import { pickFirstSearchParam, type QueryParamValue } from '@/lib/navigation/safe-return';

export const metadata = {
  title: 'Intelligence — ELEVN',
  description:
    'Interactive ELEVN athlete intelligence workspace — insights, immediate/daily/weekly recommendations, supporting evidence, and grounded analysis conversation.',
};

export const dynamic = 'force-dynamic';

export default async function IntelligencePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const requestedType = pickFirstSearchParam(sp.type).toLowerCase();
  const requestedStatus = pickFirstSearchParam(sp.status).toLowerCase();
  const requestedRec = pickFirstSearchParam(sp.rec);
  const requestedInsight = pickFirstSearchParam(sp.insight);
  const requestedGoal = pickFirstSearchParam(sp.focusGoalId) || pickFirstSearchParam(sp.goal);
  const requestedSession = pickFirstSearchParam(sp.session) || null;

  const [contextResult, qualityResult, workspaceResult, jobsResult, scope] = await Promise.all([
    getIntelligenceContext(),
    getDataQualityReport(),
    getIntelligenceWorkspaceDataAction({ sessionId: requestedSession }),
    fetchIntelligenceJobsAndSchedules({ limit: 8 }),
    getActiveScope(),
  ]);
  const groqReady = getDefaultAIProvider().isConfigured();
  const mlBundle =
    scope.dataClass === 'REAL' || scope.dataClass === 'DEMO'
      ? getAthleteMLFoundationBundle({ athleteId: scope.athleteId, dataClass: scope.dataClass })
      : null;
  const mlHistory =
    scope.dataClass === 'REAL' || scope.dataClass === 'DEMO'
      ? listAthleteMLRegistryHistory({ athleteId: scope.athleteId, dataClass: scope.dataClass, limit: 5 })
      : [];
  const outcomeBundle =
    scope.dataClass === 'REAL' || scope.dataClass === 'DEMO'
      ? getOutcomeIntelligenceBundle({ athleteId: scope.athleteId, dataClass: scope.dataClass })
      : null;
  const outcomeHistory =
    scope.dataClass === 'REAL' || scope.dataClass === 'DEMO'
      ? listHistoricalOutcomeSnapshots({ athleteId: scope.athleteId, dataClass: scope.dataClass, limit: 25 })
      : [];

  if (!contextResult.success) {
    return (
      <PageErrorCard
        title="Intelligence"
        message={contextResult.error || 'Could not load intelligence context.'}
        category={contextResult.category}
        backHref="/"
        backLabel="Back to overview"
      />
    );
  }

  const context = contextResult.data;
  const workspace = workspaceResult.success
    ? workspaceResult.data
    : {
        insights: [],
        recommendations: [],
        goals: [],
        sessions: [],
        activeSessionId: null,
        activeMessages: [],
        decisionSupportBundle: null,
      };

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Intelligence"
        description={
          context.currentState.matchCount > 0 || context.currentState.sessionCount > 0
            ? `What ELEVN noticed in your ${context.currentState.matchCount} match${context.currentState.matchCount === 1 ? '' : 'es'} and ${context.currentState.sessionCount} training session${context.currentState.sessionCount === 1 ? '' : 's'}${context.environment.mode === 'demo' ? ' (demo data)' : ''}, what to do next, and why. Patterns are observations, not proof of cause.`
            : 'Log matches, training and wellness to build personal baselines. ELEVN will then show what it notices, what to do next, and why.'
        }
        actions={
          <Link href="/profile?tab=intelligence" className="btn btn-secondary">
            Intelligence settings
          </Link>
        }
      />

      {!groqReady && (
        <p className="context-note" style={{ marginBottom: 'var(--space-5)', borderLeftColor: 'var(--information)', background: 'var(--surface-subtle)' }}>
          Conversational phrasing is off because no AI key is configured. Everything else — observations, suggestions, evidence and answers to your questions — still works using ELEVN&apos;s own calculations.
        </p>
      )}

      {!workspaceResult.success && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="danger"
            message={`Unable to load full saved workspace history: ${workspaceResult.error}`}
          />
        </div>
      )}

      {!qualityResult.success && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="warning"
            message={`Data completeness panel temporarily unavailable: ${qualityResult.error}`}
          />
        </div>
      )}

      <IntelligenceWorkspace
        context={context}
        initialInsights={workspace.insights}
        initialRecommendations={workspace.recommendations}
        initialGoals={workspace.goals}
        initialSessions={workspace.sessions}
        initialActiveSessionId={workspace.activeSessionId}
        initialMessages={workspace.activeMessages}
        initialJobs={jobsResult.success ? jobsResult.data.jobs : []}
        initialDecisionSupportBundle={workspace.decisionSupportBundle}
        initialFilters={{
          type: requestedType,
          status: requestedStatus,
          rec: requestedRec,
          insight: requestedInsight,
          focusGoalId: requestedGoal,
        }}
      />

      <details className="card-glass insights-diagnostics" style={{ marginTop: 'var(--space-6)' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600, padding: 'var(--space-2) 0' }}>
          Data completeness, prediction models and suggestion outcomes
        </summary>
        <p className="text-xs text-secondary" style={{ margin: 'var(--space-2) 0 var(--space-4)' }}>
          Technical detail behind the page above. You don’t need this day to day.
        </p>
        {qualityResult.success && <DataCompletenessPanel report={qualityResult.data} compact />}
        {mlBundle && <MLFoundationPanel initialBundle={mlBundle} initialHistory={mlHistory} />}
        {outcomeBundle && (
          <OutcomeIntelligencePanel
            initialBundle={outcomeBundle}
            initialHistory={outcomeHistory}
          />
        )}
      </details>
    </div>
  );
}
