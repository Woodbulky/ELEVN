import { getTimelineData } from '@/actions/analysis';
import { TimelineClient } from '@/components/timeline/TimelineClient';
import { toMilestoneItemView, toTimelineItemView, type TimelineItemView } from '@/components/timeline/timeline-items';
import { getActiveScope } from '@/lib/environment';
import { getLongitudinalAthleteModel } from '@/services/longitudinal';
import { TimelineIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { PageHeader } from '@/components/ui/PageHeader';
import {
  pickFirstSearchParam,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';
import Link from 'next/link';

export const metadata = {
  title: 'Timeline — ELEVN',
  description: 'Everything you have recorded, and what ELEVN noticed, in date order',
};

const VALID_TIMELINE_TYPES = new Set([
  'all',
  'match',
  'training',
  'physical_development',
  'sleep',
  'recovery',
  'nutrition',
  'goals',
  'intelligence',
]);

export default async function TimelinePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const rawType = pickFirstSearchParam(sp.type).toLowerCase();
  const initialType = VALID_TIMELINE_TYPES.has(rawType) ? rawType : 'all';

  const result = await getTimelineData();
  if (!result.success) {
    return (
      <PageErrorCard
        title="Timeline"
        message={result.error || 'Failed to load athlete timeline.'}
        category={result.category}
        backHref="/"
        backLabel="Back to overview"
      />
    );
  }

  const rawItems = result.data.map((entry, idx) => toTimelineItemView(entry, idx));

  const milestoneItems: TimelineItemView[] = [];
  try {
    const scope = await getActiveScope();
    if (scope.dataClass === 'REAL' || scope.dataClass === 'DEMO') {
      const longModel = getLongitudinalAthleteModel({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        includeMl: false,
      });
      for (const ev of longModel.timeline) {
        milestoneItems.push(toMilestoneItemView(ev));
      }
    }
  } catch {
    // Timeline remains fully functional with raw recorded entries even if milestone projection fails
  }

  const items = [...rawItems, ...milestoneItems].sort((a, b) =>
    b.date !== a.date ? b.date.localeCompare(a.date) : (b.time ?? '').localeCompare(a.time ?? '')
  );

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Timeline"
        description="Everything you have recorded and what ELEVN noticed, newest first."
      />

      {items.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TimelineIcon size={20} /></div>
          <div className="empty-state-title">Your timeline is empty</div>
          <div className="empty-state-description">
            Matches, training sessions, sleep, recovery check-ins and food logs appear here in date order as soon as you record them.
          </div>
          <div className="cluster">
            <Link href="/matches/new?returnTo=%2Ftimeline" className="btn btn-primary">Log match</Link>
            <Link href="/training/new?returnTo=%2Ftimeline" className="btn btn-secondary">Log training</Link>
            <Link href="/wellness/new?returnTo=%2Ftimeline" className="btn btn-secondary">Log wellness</Link>
          </div>
        </div>
      ) : (
        <TimelineClient items={items} initialType={initialType} />
      )}
    </div>
  );
}
