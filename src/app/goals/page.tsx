import { humanizeCodes } from '@/lib/display-labels';
import { PageHeader, SectionHeader } from '@/components/ui/PageHeader';
import { toSentenceCase } from '@/lib/format';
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
  title: 'Goals — ELEVN',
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
  const view = pickFirstSearchParam(sp.view).toLowerCase() === 'development' ? 'development' : 'goals';

  const [goalsResult, envState] = await Promise.all([
    getGoalsWithProgress(),
    getEnvironmentState(),
  ]);

  let longitudinalState: ReturnType<typeof getLongitudinalAthleteModel> | null = null;
  let longitudinalSnapshots: ReturnType<typeof listLongitudinalSnapshots> = [];
  let goalDecisionPriorities: Array<{
    title: string;
    goalTitle: string | null;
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
        title="Goals"
        message={goalsResult.error || 'Failed to load goals.'}
        category={goalsResult.category}
        backHref="/"
        backLabel="Back to overview"
      />
    );
  }

  if (view === 'development') {
    return (
      <div className="animate-fade-in">
        <PageHeader
          title="Athlete development"
          description="How each part of your game and fitness has changed over time, measured against your own history."
          actions={
            <Link href="/goals" className="btn btn-secondary">
              Your goals
            </Link>
          }
        />
        {longitudinalState ? (
          <AthleteDevelopmentPanel initialState={longitudinalState} initialSnapshots={longitudinalSnapshots} />
        ) : (
          <div className="empty-state">
            <div className="empty-state-title">Development view isn’t available right now</div>
            <div className="empty-state-description">
              ELEVN couldn’t build your development picture from the current records. Log more matches, training or wellness entries and try again.
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Goals"
        description={`Targets you set, measured against your own records${envState.mode === 'demo' ? ' (demo data)' : ''}. Progress is only shown when it can be measured.`}
      />

      <div className="stack-6">
        <GoalsWorkspace initialGoals={goalsResult.data} initialGroup={initialGroup} baseRoute="/goals" />

        {goalDecisionPriorities.length > 0 && (
          <section aria-labelledby="goal-priorities-heading">
            <SectionHeader
              id="goal-priorities-heading"
              title="Suggestions linked to your goals"
              description="Next steps from Intelligence that relate to one of your goals."
              action={
                <Link href="/insights" className="section-link">
                  All priorities →
                </Link>
              }
            />
            <div className="row-list">
              {goalDecisionPriorities.map((item, idx) => (
                <div key={idx} className="row-item">
                  <div className="row-main">
                    <div className="row-title">{item.title}</div>
                    <div className="row-meta">{humanizeCodes(item.action)}</div>
                    <div className="row-meta">
                      {toSentenceCase(item.priorityTier)} priority
                      {item.goalTitle ? ` · Goal: ${item.goalTitle}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {outcomeSummary && outcomeSummary.totalTracked > 0 && (
              <p className="text-xs text-secondary" style={{ marginTop: 'var(--space-2)' }}>
                Followed-up suggestions: {outcomeSummary.implementedCount} of {outcomeSummary.totalTracked} acted on, {outcomeSummary.favourableObservedCount} followed by a favourable change (an observation, not proof of cause).{' '}
                <Link href="/insights#outcomes-learning" className="section-link">Review outcomes</Link>
              </p>
            )}
          </section>
        )}

        <div className="surface-muted cluster" style={{ justifyContent: 'space-between' }}>
          <span className="text-sm text-secondary">See how each area of your game has changed over time.</span>
          <Link href="/goals?view=development" className="btn btn-secondary btn-sm">Athlete development →</Link>
        </div>
      </div>
    </div>
  );
}
