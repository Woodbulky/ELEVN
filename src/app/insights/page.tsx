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
        title="ELEVN Intelligence"
        message={contextResult.error || 'Could not load intelligence context.'}
        category={contextResult.category}
        backHref="/"
        backLabel="Return to Dashboard"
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
      {/* Header */}
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">ELEVN Intelligence Workspace</div>
          <h1 className="page-title">Insights, Recommendations, Evidence &amp; Conversation</h1>
          <p className="page-subtitle" style={{ lineHeight: 1.6 }}>
            {context.currentState.matchCount > 0 || context.currentState.sessionCount > 0
              ? `Grounded in ${context.currentState.matchCount} match(es) and ${context.currentState.sessionCount} training session(s) strictly within your ${context.environment.mode === 'demo' ? 'demo' : 'own'} data.`
              : 'Start logging matches, training, and recovery to build validated evidence and personal recommendations.'}{' '}
            <a href="/profile?tab=intelligence" style={{ color: 'var(--color-primary)', fontWeight: 600, textDecoration: 'underline' }}>
              Manage Athlete Intelligence Profile &amp; Memory →
            </a>
          </p>
        </div>
      </div>

      {!groqReady && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="warning"
            message={
              <>
                <strong>Groq API key not configured.</strong> All analytics, insights, recommendations,
                comparisons, and evidence Q&amp;A remain fully active using ELEVN&apos;s deterministic
                analytical engine. Add your key to{' '}
                <code
                  style={{
                    fontFamily: 'var(--font-mono)',
                    background: 'rgba(0,0,0,0.2)',
                    padding: '1px 4px',
                    borderRadius: '3px',
                  }}
                >
                  .env.local
                </code>{' '}
                at{' '}
                <a
                  href="https://console.groq.com/keys"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'var(--color-warning)', textDecoration: 'underline' }}
                >
                  console.groq.com
                </a>{' '}
                for conversational phrasing via Groq.
              </>
            }
          />
        </div>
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
          Diagnostics — data completeness, prediction models &amp; recommendation outcomes
        </summary>
        <p className="text-xs text-secondary" style={{ margin: 'var(--space-2) 0 var(--space-4)' }}>
          Technical detail behind the insights above. You do not need this for day-to-day use.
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
