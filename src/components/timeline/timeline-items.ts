import { labelForCode } from '@/lib/display-labels';
import type { TimelineCategory, TimelineSourceType } from '@/services/longitudinal/types';

/** Who produced a timeline entry. Shown on every row so sources are never confused. */
export type TimelineSource = 'athlete' | 'system' | 'ai' | 'milestone';

export interface TimelineItemView {
  key: string;
  date: string;
  time: string | null;
  type:
    | 'match'
    | 'training'
    | 'physical_development'
    | 'sleep'
    | 'recovery'
    | 'nutrition'
    | 'goals'
    | 'intelligence'
    | 'other';
  categoryLabel: string;
  title: string;
  summary: string;
  primaryStat?: string;
  secondaryStat?: string;
  /** Supporting evidence for system-calculated observations (expandable). */
  evidence?: string;
  link?: string;
  /** Defaults to an athlete-recorded entry when omitted. */
  source?: TimelineSource;
  sourceLabel?: string;
  entryClassName: string;
}

interface RawMatchEntry {
  match: { id: string; ownTeamName?: string | null; opponent?: string | null; format: string };
  batting?: { runs: number; balls: number; dismissal?: string | null } | null;
}
interface RawTrainingEntry {
  session: { id: string; activityType: string; durationMinutes: number; rpe?: number | null };
  sessionLoad?: number | null;
}
interface RawSleepEntry {
  sleep: { id: string; durationHours?: number | null; quality?: number | null };
}
interface RawRecoveryEntry {
  recovery: { id: string; energy?: number | null; fatigue?: number | null; soreness?: number | null; stress?: number | null };
}
interface RawNutritionEntry {
  nutrition: { id: string; calories?: number | null; proteinG?: number | null; carbohydratesG?: number | null };
}

const ATHLETE = { source: 'athlete' as const, sourceLabel: 'You recorded' };

function sentence(value: string): string {
  const text = value.replace(/_/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function rating(label: string, value: number | null | undefined): string {
  return `${label} ${value ?? '—'}`;
}

/** Maps a raw recorded entry (from getTimelineData) to a display row. */
export function toTimelineItemView(
  entry: { date: string; time?: string | null; type: string; data: unknown },
  index: number,
): TimelineItemView {
  const key = `${entry.type}-${entry.date}-${index}`;
  const base = { key, date: entry.date, time: entry.time ?? null };

  switch (entry.type) {
    case 'match': {
      const d = entry.data as RawMatchEntry;
      const m = d.match;
      const bat = d.batting;
      const sr = bat && bat.balls > 0 ? ((bat.runs / bat.balls) * 100).toFixed(1) : null;
      return {
        ...base,
        ...ATHLETE,
        type: 'match',
        categoryLabel: 'Match',
        title: m.ownTeamName ? `${m.ownTeamName} vs ${m.opponent || 'opponent'}` : `vs ${m.opponent || 'unknown opponent'}`,
        summary: `${labelForCode(m.format)}${bat?.dismissal ? ` · ${sentence(bat.dismissal)}` : ''}`,
        primaryStat: bat ? `${bat.runs} (${bat.balls})` : undefined,
        secondaryStat: bat ? `Strike rate ${sr ?? '—'}` : undefined,
        link: typeof m.id === 'string' && m.id ? `/matches/${m.id}` : undefined,
        entryClassName: 'timeline-entry-match',
      };
    }
    case 'training': {
      const d = entry.data as RawTrainingEntry;
      const s = d.session;
      return {
        ...base,
        ...ATHLETE,
        type: 'training',
        categoryLabel: 'Training',
        title: sentence(s.activityType),
        summary: `${s.durationMinutes} min · ${s.rpe != null ? `RPE ${s.rpe}` : 'RPE not rated'}`,
        primaryStat: d.sessionLoad != null ? `${d.sessionLoad} AU` : `${s.durationMinutes} min`,
        secondaryStat: d.sessionLoad != null ? 'Session load' : 'Load needs RPE',
        link: typeof s.id === 'string' && s.id ? `/training/${s.id}/edit` : undefined,
        entryClassName: 'timeline-entry-training',
      };
    }
    case 'sleep': {
      const d = entry.data as RawSleepEntry;
      const sl = d.sleep;
      return {
        ...base,
        ...ATHLETE,
        type: 'sleep',
        categoryLabel: 'Sleep',
        title: 'Sleep',
        summary: sl.quality != null ? `Quality ${sl.quality}/5` : 'Quality not rated',
        primaryStat: sl.durationHours != null ? `${sl.durationHours.toFixed(1)} h` : 'Duration missing',
        link: typeof sl.id === 'string' && sl.id ? `/wellness/sleep/${sl.id}/edit` : undefined,
        entryClassName: 'timeline-entry-sleep',
      };
    }
    case 'recovery': {
      const d = entry.data as RawRecoveryEntry;
      const r = d.recovery;
      // Ratings are shown individually; no composite recovery score is displayed.
      return {
        ...base,
        ...ATHLETE,
        type: 'recovery',
        categoryLabel: 'Recovery check-in',
        title: 'Recovery check-in',
        summary: [
          rating('Energy', r.energy),
          rating('Fatigue', r.fatigue),
          rating('Soreness', r.soreness),
          rating('Stress', r.stress),
        ].join(' · '),
        secondaryStat: 'Self-reported, 1–10',
        link: typeof r.id === 'string' && r.id ? `/wellness/recovery/${r.id}/edit` : undefined,
        entryClassName: 'timeline-entry-recovery',
      };
    }
    case 'nutrition': {
      const d = entry.data as RawNutritionEntry;
      const n = d.nutrition;
      return {
        ...base,
        ...ATHLETE,
        type: 'nutrition',
        categoryLabel: 'Nutrition',
        title: 'Food log',
        summary: `Protein ${n.proteinG ?? '—'} g · Carbohydrate ${n.carbohydratesG ?? '—'} g`,
        primaryStat: n.calories != null ? `${n.calories} kcal` : undefined,
        link: typeof n.id === 'string' && n.id ? `/wellness/nutrition/${n.id}/edit` : undefined,
        entryClassName: 'timeline-entry-nutrition',
      };
    }
    default:
      return {
        ...base,
        ...ATHLETE,
        type: 'other',
        categoryLabel: sentence(entry.type),
        title: sentence(entry.type),
        summary: '',
        entryClassName: '',
      };
  }
}

export const LONGITUDINAL_CATEGORY_MAP: Record<TimelineCategory, TimelineItemView['type']> = {
  cricket: 'match',
  physical_development: 'physical_development',
  training: 'training',
  recovery: 'recovery',
  nutrition: 'nutrition',
  goals: 'goals',
  intelligence: 'intelligence',
};

export const LONGITUDINAL_CATEGORY_LABELS: Record<TimelineCategory, string> = {
  cricket: 'Cricket',
  physical_development: 'Physical development',
  training: 'Training',
  recovery: 'Recovery',
  nutrition: 'Nutrition',
  goals: 'Goal milestone',
  intelligence: 'Observation',
};

const LONGITUDINAL_SOURCES: Record<TimelineSourceType, { source: TimelineSource; label: string }> = {
  athlete_recorded: { source: 'athlete', label: 'You recorded' },
  athlete_confirmed: { source: 'athlete', label: 'You confirmed' },
  system_calculated: { source: 'system', label: 'Calculated by ELEVN' },
  analytically_inferred: { source: 'system', label: 'Inferred by ELEVN' },
};

/** Maps a longitudinal development event to a display row. */
export function toMilestoneItemView(ev: {
  id: string;
  date: string;
  category: TimelineCategory;
  title: string;
  description: string;
  sourceType: TimelineSourceType;
  supportingEvidence?: string | null;
  href?: string | null;
}): TimelineItemView {
  const src = LONGITUDINAL_SOURCES[ev.sourceType] ?? { source: 'system' as const, label: 'Calculated by ELEVN' };
  const isGoal = ev.category === 'goals';
  return {
    key: `long-${ev.id}`,
    date: ev.date,
    time: null,
    type: LONGITUDINAL_CATEGORY_MAP[ev.category] ?? 'other',
    categoryLabel: LONGITUDINAL_CATEGORY_LABELS[ev.category] ?? 'Development',
    title: ev.title,
    summary: ev.description,
    evidence: ev.supportingEvidence ?? undefined,
    link: ev.href || '/goals?view=development',
    source: isGoal ? 'milestone' : src.source,
    sourceLabel: isGoal ? 'Goal milestone' : src.label,
    entryClassName: 'timeline-entry-intelligence',
  };
}
