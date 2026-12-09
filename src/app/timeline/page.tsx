import { labelForCode } from '@/lib/display-labels';
import { getTimelineData } from '@/actions/analysis';
import { TimelineClient, type TimelineItemView } from '@/components/timeline/TimelineClient';
import { getActiveScope } from '@/lib/environment';
import { getLongitudinalAthleteModel } from '@/services/longitudinal';
import type { TimelineCategory, TimelineSourceType } from '@/services/longitudinal/types';
import { ReturnActionLink } from '@/components/navigation/ReturnActionLink';
import { PlusIcon, TimelineIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import {
  pickFirstSearchParam,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';
import Link from 'next/link';

export const metadata = {
  title: 'Timeline — ELEVN',
  description: 'Unified chronological athlete performance timeline',
};

interface RawMatchEntry {
  match: {
    id: string;
    ownTeamName?: string | null;
    opponent?: string | null;
    format: string;
  };
  batting?: {
    runs: number;
    balls: number;
    dismissal?: string | null;
  } | null;
}

interface RawTrainingEntry {
  session: {
    id: string;
    activityType: string;
    durationMinutes: number;
    rpe?: number | null;
  };
  sessionLoad?: number | null;
}

interface RawSleepEntry {
  sleep: {
    id: string;
    durationHours?: number | null;
    quality?: number | null;
  };
}

interface RawRecoveryEntry {
  recovery: {
    id: string;
    energy?: number | null;
    fatigue?: number | null;
    soreness?: number | null;
    stress?: number | null;
  };
  score?: number | null;
}

interface RawNutritionEntry {
  nutrition: {
    id: string;
    calories?: number | null;
    proteinG?: number | null;
    carbohydratesG?: number | null;
  };
}

function toTimelineItemView(
  entry: { date: string; time?: string | null; type: string; data: unknown },
  index: number,
): TimelineItemView {
  const key = `${entry.type}-${entry.date}-${index}`;

  switch (entry.type) {
    case 'match': {
      const d = entry.data as RawMatchEntry;
      const m = d.match;
      const bat = d.batting;
      const sr = bat && bat.balls > 0 ? ((bat.runs / bat.balls) * 100).toFixed(1) : null;
      return {
        key,
        date: entry.date,
        time: entry.time ?? null,
        type: 'match',
        categoryLabel: 'Match',
        title: m.ownTeamName ? `${m.ownTeamName} vs ${m.opponent || 'Opponent'}` : `Match vs ${m.opponent || 'Unknown'}`,
        summary: `${labelForCode(m.format)} match`,
        primaryStat: bat ? `${bat.runs} (${bat.balls})` : labelForCode(m.format),
        secondaryStat: bat ? `SR ${sr ?? '—'}${bat.dismissal ? ` · ${bat.dismissal}` : ''}` : undefined,
        link: typeof m.id === 'string' && m.id ? `/matches/${m.id}` : undefined,
        entryClassName: 'timeline-entry-match',
      };
    }
    case 'training': {
      const d = entry.data as RawTrainingEntry;
      const s = d.session;
      const loadText = d.sessionLoad != null ? `Load ${d.sessionLoad} AU` : 'Load pending RPE';
      return {
        key,
        date: entry.date,
        time: entry.time ?? null,
        type: 'training',
        categoryLabel: 'Training',
        title: s.activityType.charAt(0).toUpperCase() + s.activityType.slice(1).replace(/_/g, ' '),
        summary: `${s.durationMinutes} min · RPE ${s.rpe ?? '—'} · ${loadText}`,
        primaryStat: d.sessionLoad != null ? `${d.sessionLoad} AU` : `${s.durationMinutes}m`,
        link: typeof s.id === 'string' && s.id ? `/training/${s.id}/edit` : undefined,
        entryClassName: 'timeline-entry-training',
      };
    }
    case 'sleep': {
      const d = entry.data as RawSleepEntry;
      const sl = d.sleep;
      return {
        key,
        date: entry.date,
        time: entry.time ?? null,
        type: 'sleep',
        categoryLabel: 'Sleep',
        title: 'Sleep Session',
        summary: `${sl.durationHours != null ? `${sl.durationHours.toFixed(1)}h` : 'Duration missing'}${sl.quality != null ? ` · Quality ${sl.quality}/5` : ''}`,
        primaryStat: sl.durationHours != null ? `${sl.durationHours.toFixed(1)}h` : undefined,
        link: typeof sl.id === 'string' && sl.id ? `/wellness/sleep/${sl.id}/edit` : undefined,
        entryClassName: 'timeline-entry-sleep',
      };
    }
    case 'recovery': {
      const d = entry.data as RawRecoveryEntry;
      const r = d.recovery;
      const score = d.score;
      const scoreText = score != null ? `${Math.round(score)}%` : 'Incomplete';
      return {
        key,
        date: entry.date,
        time: entry.time ?? null,
        type: 'recovery',
        categoryLabel: 'Recovery',
        title: 'Recovery Check-in',
        summary: `E${r.energy ?? '—'} · F${r.fatigue ?? '—'} · S${r.soreness ?? '—'} · St${r.stress ?? '—'}`,
        primaryStat: scoreText,
        link: typeof r.id === 'string' && r.id ? `/wellness/recovery/${r.id}/edit` : undefined,
        entryClassName: 'timeline-entry-recovery',
      };
    }
    case 'nutrition': {
      const d = entry.data as RawNutritionEntry;
      const n = d.nutrition;
      return {
        key,
        date: entry.date,
        time: entry.time ?? null,
        type: 'nutrition',
        categoryLabel: 'Nutrition',
        title: 'Nutrition Log',
        summary: `${n.calories ?? '—'} kcal · P ${n.proteinG ?? '—'}g · C ${n.carbohydratesG ?? '—'}g`,
        primaryStat: n.calories != null ? `${n.calories} kcal` : undefined,
        link: typeof n.id === 'string' && n.id ? `/wellness/nutrition/${n.id}/edit` : undefined,
        entryClassName: 'timeline-entry-nutrition',
      };
    }
    default:
      return {
        key,
        date: entry.date,
        time: entry.time ?? null,
        type: 'other',
        categoryLabel: entry.type,
        title: entry.type,
        summary: '',
        entryClassName: '',
      };
  }
}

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

const LONGITUDINAL_SOURCE_LABELS: Record<TimelineSourceType, string> = {
  athlete_recorded: 'Athlete Recorded',
  system_calculated: 'System Calculated',
  athlete_confirmed: 'Athlete Confirmed',
  analytically_inferred: 'Analytically Inferred',
};

const LONGITUDINAL_CATEGORY_MAP: Record<TimelineCategory, TimelineItemView['type']> = {
  cricket: 'match',
  physical_development: 'physical_development',
  training: 'training',
  recovery: 'recovery',
  nutrition: 'nutrition',
  goals: 'goals',
  intelligence: 'intelligence',
};

const LONGITUDINAL_CATEGORY_LABELS: Record<TimelineCategory, string> = {
  cricket: 'Cricket Milestone',
  physical_development: 'Physical Development',
  training: 'Training Shift',
  recovery: 'Recovery Milestone',
  nutrition: 'Nutrition Milestone',
  goals: 'Goal Milestone',
  intelligence: 'Intelligence Observation',
};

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
        backLabel="Return to Dashboard"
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
        milestoneItems.push({
          key: `long-${ev.id}`,
          date: ev.date,
          time: null,
          type: LONGITUDINAL_CATEGORY_MAP[ev.category] ?? 'other',
          categoryLabel: LONGITUDINAL_CATEGORY_LABELS[ev.category] ?? 'Development Event',
          title: ev.title,
          summary: ev.description,
          primaryStat: LONGITUDINAL_SOURCE_LABELS[ev.sourceType],
          secondaryStat: ev.supportingEvidence ?? undefined,
          link: ev.href || '/goals#athlete-development',
          entryClassName:
            ev.category === 'cricket'
              ? 'timeline-entry-match'
              : ev.category === 'physical_development' || ev.category === 'training'
                ? 'timeline-entry-training'
                : 'timeline-entry-intelligence',
        });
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
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Chronological Feed</div>
          <h1 className="page-title">Timeline</h1>
          <p className="page-subtitle">Unified chronological history across matches, training, and recovery</p>
        </div>
        <div className="page-actions">
          <ReturnActionLink href="/matches/new" className="btn btn-primary btn-sm">
            <PlusIcon size={14} /> Log Match
          </ReturnActionLink>
          <ReturnActionLink href="/training/new" className="btn btn-secondary btn-sm">Log Training</ReturnActionLink>
          <ReturnActionLink href="/wellness/new" className="btn btn-secondary btn-sm">Log Wellness</ReturnActionLink>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TimelineIcon size={22} /></div>
          <div className="empty-state-title">No data yet</div>
          <div className="empty-state-description">
            Your timeline will show all matches, training, sleep, recovery, and nutrition entries in chronological order.
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', justifyContent: 'center' }}>
            <Link href="/matches/new?returnTo=%2Ftimeline" className="btn btn-primary">Log Match</Link>
            <Link href="/training/new?returnTo=%2Ftimeline" className="btn btn-secondary">Log Training</Link>
            <Link href="/wellness/new?returnTo=%2Ftimeline" className="btn btn-secondary">Log Wellness</Link>
          </div>
        </div>
      ) : (
        <TimelineClient items={items} initialType={initialType} />
      )}
    </div>
  );
}
