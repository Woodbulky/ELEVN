import type { GoalEvaluationDTO } from '@/services/goals/goal-monitor';
import { labelForUnit } from '@/lib/display-labels';
import { formatNumber } from '@/lib/format';

/**
 * Shared goal progress presentation.
 *
 * - Progress is drawn only when the goal has a measurable basis (`progressPercent` non-null).
 * - Movement away from the target is drawn as a hatched bar from the left edge and labelled
 *   "Moving away from target", never clamped silently to 0%.
 * - A full bar is never shown as "achieved" unless the evaluation says so.
 */

const STATUS_LABELS: Record<string, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  on_track: 'On track',
  needs_attention: 'Needs attention',
  insufficient_data: 'Not enough data',
  achieved: 'Achieved',
  paused: 'Paused',
  abandoned: 'Abandoned',
};

export function goalStatusLabel(status: string | null | undefined): string {
  if (!status) return 'Unknown';
  return STATUS_LABELS[status] ?? status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export function goalStatusTone(status: string | null | undefined): string {
  switch (status) {
    case 'achieved':
    case 'on_track':
      return 'status-good';
    case 'needs_attention':
      return 'status-warn';
    case 'in_progress':
      return 'status-brand';
    case 'abandoned':
      return 'status-bad';
    default:
      return '';
  }
}

function valueWithUnit(value: number | null, unit: string | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const u = labelForUnit(unit);
  const n = formatNumber(value, Number.isInteger(value) ? 0 : 1);
  return u ? `${n} ${u}` : n;
}

export function GoalProgressBar({ goal, compact = false }: { goal: GoalEvaluationDTO; compact?: boolean }) {
  const measurable = goal.measurableBasis && goal.progressPercent != null && Number.isFinite(goal.progressPercent);
  const achieved = goal.progressStatus === 'achieved';

  if (!measurable) {
    return (
      <div className="text-xs text-secondary">
        <span>Not measurable yet</span>
        {!compact && goal.progressBasisReason ? <span> · {goal.progressBasisReason}</span> : null}
      </div>
    );
  }

  const raw = goal.progressPercent as number;
  const negative = raw < 0;
  const width = Math.max(0, Math.min(100, Math.abs(raw)));
  const rounded = Math.round(raw);
  const valueText = negative
    ? `${Math.abs(rounded)}% moving away from target`
    : achieved
      ? `${rounded}% · achieved`
      : `${rounded}% of the way from baseline to target`;

  const fillClass = negative ? 'progress-fill progress-fill-negative' : achieved ? 'progress-fill progress-fill-complete' : 'progress-fill';

  return (
    <div className="stack-1">
      <div
        className="progress"
        role="progressbar"
        aria-label={`${goal.title} progress`}
        aria-valuemin={negative ? -100 : 0}
        aria-valuemax={100}
        aria-valuenow={Math.max(-100, Math.min(100, rounded))}
        aria-valuetext={valueText}
      >
        <div className={fillClass} style={{ width: `${width}%` }} />
      </div>
      <div className="cluster text-xs text-secondary" style={{ justifyContent: 'space-between' }}>
        <span className="tabular-nums">
          {valueWithUnit(goal.baselineValue, goal.unit)} → <strong className="text-primary">{valueWithUnit(goal.currentValue, goal.unit)}</strong> → {valueWithUnit(goal.targetValue, goal.unit)}
        </span>
        <span className={`tabular-nums ${negative ? 'text-danger' : ''}`}>
          {negative ? `−${Math.abs(rounded)}% · moving away` : `${rounded}%`}
        </span>
      </div>
      {!compact && goal.progressBasisReason ? (
        <p className="text-xs text-secondary" style={{ margin: 0 }}>{goal.progressBasisReason}</p>
      ) : null}
    </div>
  );
}
