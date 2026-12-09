import { labelForCode } from '@/lib/display-labels';
import { getGoalsWithProgress } from '@/actions/goals';
import { getEnvironmentState } from '@/actions/environment';
import { GoalsWorkspace } from '@/components/goals/GoalsWorkspace';
import { AthleteDevelopmentPanel } from '@/components/longitudinal/AthleteDevelopmentPanel';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { getActiveScope } from '@/lib/environment';
import { pickFirstSearchParam, type QueryParamValue } from '@/lib/navigation/safe-return';
import { evaluateDecisionSupportBundle } from '@/services/decisions';
import { getLongitudinalAthleteModel, listLongitudinalSnapshots } from '@/services/longitudinal';
import { getOutcomeIntelligenceBundle } from '@/services/outcomes';
import Link from 'next/link';
import type { GoalGroup } from '@/types';

export const metadata = {
  title: 'Goals & Development — ELEVN',
  description:
    'Manage structured cricket, athletic, recovery, nutrition, and long-term development goals backed by verified performance evidence.',
};

export const dynamic = 'force-dynamic';

const VALID_GOAL_GROUPS = new Set([
  'all',
  'cricket',
  'athletic',
  'recovery_lifestyle',
  'general_development',
]);

export default async function GoalsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const rawGroup = pickFirstSearchParam(sp.group).toLowerCase();
  const initialGroup = (VALID_GOAL_GROUPS.has(rawGroup) ? rawGroup : 'all') as 'all' | GoalGroup;

  const [goalsResult, envState] = await Promise.all([
    getGoalsWithProgress(),
    getEnvironmentState(),
  ]);

  let longitudinalState: ReturnType<typeof getLongitudinalAthleteModel> | null = null;
  let longitudinalSnapshots: ReturnType<typeof listLongitudinalSnapshots> = [];
  let goalDecisionPriorities: Array<{
    title: string;
    goalTitle: string | null;
    eligibility: string;
    priorityTier: string;
    action: string;
  }> = [];
  let outcomeSummary: {
    totalTracked: number;
    implementedCount: number;
    favourableObservedCount: number;
  } | null = null;
  if (goalsResult.success) {
    try {
      const scope = await getActiveScope();
      if (scope.dataClass === 'REAL' || scope.dataClass === 'DEMO') {
        longitudinalState = getLongitudinalAthleteModel({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          timescale: '90d',
          includeMl: true,
        });
        longitudinalSnapshots = listLongitudinalSnapshots({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          limit: 8,
        });
        const bundle = evaluateDecisionSupportBundle({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          longitudinalState,
        });
        goalDecisionPriorities = bundle.prioritizedDecisions
          .filter(d => d.metadata.goalRelevance === 'directly_aligned' || d.metadata.goalRelevance === 'indirectly_aligned')
          .slice(0, 3)
          .map(d => ({
            title: d.opportunity.title,
            goalTitle: d.opportunity.relatedGoalTitle,
            eligibility: d.metadata.eligibilityStatus,
            priorityTier: d.metadata.priorityTier,
            action: d.opportunity.suggestedAction,
          }));
        const outBundle = getOutcomeIntelligenceBundle({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          skipJobHistoryLookup: true,
        });
        outcomeSummary = {
          totalTracked: outBundle.summaryCounts.totalTracked,
          implementedCount: outBundle.summaryCounts.implementedCount,
          favourableObservedCount: outBundle.summaryCounts.favourableObservedCount,
        };
      }
    } catch {
      longitudinalState = null;
    }
  }

  if (!goalsResult.success) {
    return (
      <PageErrorCard
        title="Goals & Development"
        message={goalsResult.error || 'Failed to load goals.'}
        category={goalsResult.category}
        backHref="/"
        backLabel="Return to Dashboard"
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Athlete Development Management</div>
          <h1 className="page-title">Goals &amp; Development Hub</h1>
          <p className="page-subtitle">
            Structured performance goals, progress history, training &amp; match links, and Intelligence diagnostics in {envState.mode.toUpperCase()} mode.
          </p>
        </div>
      </div>

      <GoalsWorkspace
        initialGoals={goalsResult.data}
        initialGroup={initialGroup}
        baseRoute="/goals"
      />

      {goalDecisionPriorities.length > 0 && (
        <section className="card" aria-label="Goal-aligned decision priorities" style={{ marginBottom: 'var(--space-6)' }}>
          <div className="card-header">
            <div>
              <div className="eyebrow">Decision Support Alignment</div>
              <h2 className="card-title">Active Goal-Linked Recommendations</h2>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              {outcomeSummary && outcomeSummary.totalTracked > 0 && (
                <Link href="/insights#outcomes-learning" className="badge badge-blue">
                  Outcome Reviews: {outcomeSummary.implementedCount}/{outcomeSummary.totalTracked} implemented · {outcomeSummary.favourableObservedCount} favourable
                </Link>
              )}
              <Link href="/insights" className="btn btn-secondary btn-sm">
                Open Decision Workspace →
              </Link>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {goalDecisionPriorities.map((item, idx) => (
              <div
                key={idx}
                style={{
                  padding: '10px 12px',
                  borderRadius: '6px',
                  background: 'var(--surface-base)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="badge badge-blue">{item.priorityTier.toUpperCase()}</span>
                  <span className="badge badge-white">{labelForCode(item.eligibility)}</span>
                  {item.goalTitle && <span className="badge badge-green">Goal: {item.goalTitle}</span>}
                </div>
                <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--text-primary)' }}>{item.title}</div>
                <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{item.action}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {longitudinalState && (
        <AthleteDevelopmentPanel
          initialState={longitudinalState}
          initialSnapshots={longitudinalSnapshots}
        />
      )}
    </div>
  );
}
