import { getTrainingSessions } from '@/actions/training';
import { TrainingListClient, type TrainingSessionView } from '@/components/training/TrainingListClient';
import { ReturnActionLink } from '@/components/navigation/ReturnActionLink';
import { PlusIcon, TrainingIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import {
  pickFirstSearchParam,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';
import Link from 'next/link';

export const metadata = {
  title: 'Training — ELEVN',
  description: 'Training workload sessions, duration, RPE, and domain logs',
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
        backLabel="Return to Dashboard"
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

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Workload Tracker</div>
          <h1 className="page-title">Training</h1>
          <p className="page-subtitle mono-num">{sessions.length} session{sessions.length !== 1 ? 's' : ''} recorded</p>
        </div>
        <div className="page-actions">
          <ReturnActionLink href="/training/new" className="btn btn-primary">
            <PlusIcon size={15} /> Log Session
          </ReturnActionLink>
        </div>
      </div>

      {sessions.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TrainingIcon size={24} /></div>
          <div className="empty-state-title">No training sessions yet</div>
          <div className="empty-state-description">Log your training sessions to track workload and identify patterns.</div>
          <Link href="/training/new" className="btn btn-primary">Log First Session</Link>
        </div>
      ) : (
        <TrainingListClient sessions={sessions} initialDomain={initialDomain} />
      )}
    </div>
  );
}
