import { getTrainingSessions } from '@/actions/training';
import { TrainingListClient, type TrainingSessionView } from '@/components/training/TrainingListClient';
import { ReturnActionLink } from '@/components/navigation/ReturnActionLink';
import { PlusIcon, TrainingIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { PageHeader, SectionHeader } from '@/components/ui/PageHeader';
import { calculateTrainingLoad } from '@/engines/training-load';
import { describeWorkloadRatio } from '@/lib/format';
import {
  pickFirstSearchParam,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';
import Link from 'next/link';

export const metadata = {
  title: 'Training — ELEVN',
  description: 'Your training sessions, duration, RPE and training load',
};

const VALID_DOMAINS = new Set(['all', 'cricket', 'physical', 'recovery', 'other']);

export default async function TrainingPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const rawDomain = pickFirstSearchParam(sp.domain).toLowerCase();
  const initialDomain = VALID_DOMAINS.has(rawDomain) ? rawDomain : 'all';

  const result = await getTrainingSessions();
  if (!result.success) {
    return (
      <PageErrorCard
        title="Training"
        message={result.error || 'Failed to load training sessions.'}
        category={result.category}
        backHref="/"
        backLabel="Back to overview"
      />
    );
  }

  const sessions: TrainingSessionView[] = result.data.map(s => ({
    id: s.id,
    date: s.date,
    startTime: s.startTime ?? null,
    durationMinutes: s.durationMinutes,
    activityType: s.activityType,
    intensity: s.intensity ?? null,
    rpe: s.rpe ?? null,
    notes: s.notes ?? null,
  }));

  const load = calculateTrainingLoad(result.data);
  const ratio = describeWorkloadRatio(load.acwr);

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Training"
        description="Your sessions and training load. Load is duration × RPE, so sessions without an RPE count toward time but not load."
        actions={
          <ReturnActionLink href="/training/new" className="btn btn-primary">
            <PlusIcon size={15} /> Log session
          </ReturnActionLink>
        }
      />

      {sessions.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TrainingIcon size={24} /></div>
          <div className="empty-state-title">No training sessions yet</div>
          <div className="empty-state-description">Log a session with its duration and how hard it felt (RPE) to start tracking your training load.</div>
          <Link href="/training/new" className="btn btn-primary">Log your first session</Link>
        </div>
      ) : (
        <div className="stack-6">
          <section aria-labelledby="week-heading">
            <SectionHeader id="week-heading" title="Last 7 days" />
            <div className="metric-strip">
              <div className="metric">
                <div className="metric-label">Sessions</div>
                <div className="metric-value">{load.totalSessions7d}</div>
                <div className="metric-meta">
                  {load.unratedSessions7d > 0 ? `${load.unratedSessions7d} without RPE` : 'All rated'}
                </div>
              </div>
              <div className="metric">
                <div className="metric-label">Time trained</div>
                <div className="metric-value">{load.totalDuration7d}<span className="metric-unit"> min</span></div>
                <div className="metric-meta">Includes unrated sessions</div>
              </div>
              <div className="metric">
                <div className="metric-label">Training load</div>
                <div className="metric-value">
                  {load.ratedSessions7d > 0 ? load.load7d : '—'}
                  {load.ratedSessions7d > 0 && <span className="metric-unit"> AU</span>}
                </div>
                <div className="metric-meta">
                  Cricket {load.cricketLoad7d} · Physical {load.physicalLoad7d}
                </div>
              </div>
              <div className="metric">
                <div className="metric-label">Average RPE</div>
                <div className="metric-value">
                  {load.avgRPE7d ?? '—'}
                  {load.avgRPE7d != null && <span className="metric-unit"> /10</span>}
                </div>
                <div className="metric-meta">{load.ratedSessions7d} rated session{load.ratedSessions7d === 1 ? '' : 's'}</div>
              </div>
            </div>
            <div className="surface-muted text-sm" style={{ marginTop: 'var(--space-3)' }}>
              <strong>Workload ratio {ratio.value}</strong> <span className="text-secondary">· {ratio.band}</span>
              <p className="text-xs text-secondary" style={{ margin: '4px 0 0' }}>{ratio.note}</p>
            </div>
          </section>

          <TrainingListClient sessions={sessions} initialDomain={initialDomain} />
        </div>
      )}
    </div>
  );
}
