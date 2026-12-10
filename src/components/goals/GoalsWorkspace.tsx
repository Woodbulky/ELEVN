'use client';

import { humanizeCodes, labelForCode, labelForUnit } from '@/lib/display-labels';
import { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import {
  createAthleteGoal,
  getGoalsWithProgress,
  updateGoalStatus,
} from '@/actions/goals';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { buildUrlWithParams, withReturnTo } from '@/lib/navigation/safe-return';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { useOptionalUnsavedChanges } from '@/components/navigation/UnsavedChangesContext';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';
import type { GoalEvaluationDTO } from '@/services/goals';
import { GoalProgressBar, goalStatusLabel, goalStatusTone } from '@/components/goals/GoalProgressBar';
import { SectionHeader } from '@/components/ui/PageHeader';
import { formatDate, formatShortDate, toSentenceCase } from '@/lib/format';
import {
  BALL_TYPES,
  GOAL_CATEGORY_DEFINITIONS,
  GOAL_PRIORITIES,
  MATCH_ENVIRONMENTS,
  MATCH_FORMATS,
  PITCH_TYPES,
  type GoalCategory,
  type GoalGroup,
  type GoalPriority,
  type GoalStatus,
  type ImprovementDirection,
} from '@/types';

const PRIORITY_META: Record<GoalPriority, { label: string; cls: string }> = {
  high: { label: 'High priority', cls: 'goal-priority-high' },
  medium: { label: 'Medium priority', cls: 'goal-priority-medium' },
  low: { label: 'Low priority', cls: 'goal-priority-low' },
};

const GROUP_FILTERS: Array<{ value: 'all' | GoalGroup; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'cricket', label: 'Cricket' },
  { value: 'athletic', label: 'Athletic' },
  { value: 'recovery_lifestyle', label: 'Recovery & nutrition' },
  { value: 'general_development', label: 'General' },
];

export function GoalsWorkspace({
  initialGoals,
  initialGroup = 'all',
  baseRoute = '/goals',
}: {
  initialGoals: GoalEvaluationDTO[];
  initialGroup?: 'all' | GoalGroup;
  baseRoute?: '/goals' | '/profile';
}) {
  const unsaved = useOptionalUnsavedChanges();
  const [defaultStartDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [goals, setGoals] = useState<GoalEvaluationDTO[]>(initialGoals);
  const [showForm, setShowForm] = useState(false);
  const [pendingAbandonGoal, setPendingAbandonGoal] = useState<GoalEvaluationDTO | null>(null);

  const [category, setCategory] = useState<GoalCategory>('batting');
  const [priority, setPriority] = useState<GoalPriority>('medium');
  const [isNumeric, setIsNumeric] = useState(true);
  const [improvementDirection, setImprovementDirection] = useState<ImprovementDirection>('higher_is_better');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [targetMetric, setTargetMetric] = useState('batting_strike_rate');
  const [unit, setUnit] = useState('strike_rate');
  const [baselineValue, setBaselineValue] = useState('');
  const [targetValue, setTargetValue] = useState('');
  const [startDate, setStartDate] = useState(defaultStartDate);
  const [targetDate, setTargetDate] = useState('');
  const [dateRangeStart, setDateRangeStart] = useState('');
  const [dateRangeEnd, setDateRangeEnd] = useState('');
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([
    'batting_strike_rate',
    'batting_average',
    'boundary_frequency_pct',
  ]);
  const [ballType, setBallType] = useState('');
  const [matchEnvironment, setMatchEnvironment] = useState('');
  const [format, setFormat] = useState('');
  const [pitchType, setPitchType] = useState('');
  const [filterGroup, setFilterGroup] = useState<'all' | GoalGroup>(initialGroup);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busyGoalId, setBusyGoalId] = useState<string | null>(null);
  const [isCreating, startCreateTransition] = useTransition();
  const createInFlightRef = useRef(false);
  const statusInFlightRef = useRef(false);
  const isOnline = useOnlineStatus();

  const isGoalDraftDirty =
    showForm &&
    Boolean(
      title.trim() ||
        description.trim() ||
        notes.trim() ||
        baselineValue.trim() ||
        targetValue.trim() ||
        targetDate.trim() ||
        dateRangeStart.trim() ||
        dateRangeEnd.trim() ||
        ballType ||
        matchEnvironment ||
        format ||
        pitchType
    );

  const { markSavedAndBypass } = useUnsavedChangesGuard({
    isDirty: isGoalDraftDirty,
    message: 'You have an unfinished development goal draft. Leaving or closing now will discard it.',
  });

  function resetDraftAndClose() {
    markSavedAndBypass();
    setTitle('');
    setDescription('');
    setNotes('');
    setBaselineValue('');
    setTargetValue('');
    setTargetDate('');
    setDateRangeStart('');
    setDateRangeEnd('');
    setBallType('');
    setMatchEnvironment('');
    setFormat('');
    setPitchType('');
    setShowForm(false);
  }

  function handleToggleForm() {
    if (!showForm) {
      setShowForm(true);
      return;
    }
    if (isGoalDraftDirty && unsaved) {
      unsaved.confirmIfDirty(
        () => resetDraftAndClose(),
        'Closing the form will discard your unfinished development goal draft.'
      );
      return;
    }
    resetDraftAndClose();
  }

  function selectGroupFilter(nextGroup: 'all' | GoalGroup) {
    setFilterGroup(nextGroup);
    if (typeof window !== 'undefined') {
      const url = buildUrlWithParams(
        baseRoute,
        { group: nextGroup !== 'all' ? nextGroup : undefined },
        baseRoute === '/profile' ? 'goals-section' : undefined
      );
      window.history.replaceState(null, '', url);
    }
  }

  const currentCatDef =
    GOAL_CATEGORY_DEFINITIONS.find(d => d.value === category) ??
    GOAL_CATEGORY_DEFINITIONS[0];

  function handleCategoryChange(nextCat: GoalCategory) {
    setCategory(nextCat);
    const def = GOAL_CATEGORY_DEFINITIONS.find(d => d.value === nextCat);
    if (def) {
      setIsNumeric(def.supportsNumericMetric);
      setImprovementDirection(def.defaultPolarity);
      setTargetMetric(def.defaultMetric);
      setUnit(def.defaultUnit);
      setSelectedMetrics(def.defaultRelevantMetrics);
    }
  }

  function handlePresetMetricSelect(metricKey: string) {
    setTargetMetric(metricKey);
    const preset = currentCatDef.metricPresets.find(p => p.metric === metricKey);
    if (preset) {
      setUnit(preset.unit);
      if (isNumeric) setImprovementDirection(preset.polarity);
    }
    if (!selectedMetrics.includes(metricKey)) {
      setSelectedMetrics(prev => [...prev, metricKey]);
    }
  }

  function toggleRelevantMetric(m: string) {
    setSelectedMetrics(prev =>
      prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m]
    );
  }

  async function refreshGoals(): Promise<boolean> {
    try {
      const res = await getGoalsWithProgress();
      if (res.success) {
        setGoals(res.data);
        return true;
      }
      setBanner({
        kind: 'err',
        text: getSafeUiErrorMessage(res.error, 'Saved changes, though goal list refresh failed.'),
      });
      return false;
    } catch (err) {
      setBanner({ kind: 'err', text: getSafeUiErrorMessage(err, 'Unable to refresh goals list.') });
      return false;
    }
  }

  function handleCreateGoal(e: React.FormEvent) {
    e.preventDefault();
    if (createInFlightRef.current) return;
    setBanner(null);

    if (checkBrowserOfflineNow()) {
      setBanner({
        kind: 'err',
        text: 'You are offline — new goal was NOT saved. Your draft entries are preserved; reconnect before saving.',
      });
      return;
    }

    if (!title.trim()) {
      setBanner({ kind: 'err', text: 'Goal title is required.' });
      return;
    }

    let parsedTarget: number | null = null;
    let parsedBaseline: number | null = null;

    if (isNumeric) {
      parsedTarget = Number(targetValue);
      if (!targetValue.trim() || !Number.isFinite(parsedTarget) || parsedTarget < 0) {
        setBanner({
          kind: 'err',
          text: 'Enter a non-negative numeric target value or switch to Qualitative / Milestone mode.',
        });
        return;
      }
      parsedBaseline = baselineValue.trim() !== '' ? Number(baselineValue) : null;
      if (parsedBaseline !== null && (!Number.isFinite(parsedBaseline) || parsedBaseline < 0)) {
        setBanner({ kind: 'err', text: 'Baseline measurement must be a valid non-negative number.' });
        return;
      }
      if (!unit.trim()) {
        setBanner({ kind: 'err', text: 'Measurement unit is required for numeric goals.' });
        return;
      }
    }

    if (targetDate && targetDate < startDate) {
      setBanner({ kind: 'err', text: 'Target date must be on or after start date.' });
      return;
    }
    if (dateRangeStart && dateRangeEnd && dateRangeEnd < dateRangeStart) {
      setBanner({ kind: 'err', text: 'Evaluation range end date must be on or after range start date.' });
      return;
    }

    createInFlightRef.current = true;
    startCreateTransition(async () => {
      try {
        const res = await createAthleteGoal({
          title: title.trim(),
          description: description.trim() || undefined,
          notes: notes.trim() || undefined,
          category,
          domain: category,
          priority,
          isNumeric,
          improvementDirection: isNumeric ? improvementDirection : 'qualitative',
          targetMetric: isNumeric ? targetMetric.trim() || currentCatDef.defaultMetric : 'manual_milestone',
          unit: isNumeric ? unit.trim() : 'qualitative',
          relevantMetrics:
            selectedMetrics.length > 0 ? selectedMetrics : currentCatDef.defaultRelevantMetrics,
          baselineValue: parsedBaseline,
          targetValue: parsedTarget,
          startDate,
          date: startDate,
          targetDate: targetDate || undefined,
          dateRangeStart: dateRangeStart || undefined,
          dateRangeEnd: dateRangeEnd || undefined,
          ballType: currentCatDef.group === 'cricket' && ballType ? ballType : undefined,
          matchEnvironment:
            currentCatDef.group === 'cricket' && matchEnvironment ? matchEnvironment : undefined,
          format: currentCatDef.group === 'cricket' && format ? format : undefined,
          pitchType: currentCatDef.group === 'cricket' && pitchType ? pitchType : undefined,
        });

        if (!res.success) {
          setBanner({ kind: 'err', text: formatActionFailure(res, 'Failed to create development goal.') });
          return;
        }

        resetDraftAndClose();
        const refreshed = await refreshGoals();
        if (refreshed) {
          setBanner({
            kind: 'ok',
            text: `Goal "${res.data.title}" saved.${res.data.baselineValue != null ? ` Baseline: ${res.data.baselineValue} ${labelForUnit(res.data.unit)}.` : ''}`,
          });
        }
      } catch (err) {
        setBanner({
          kind: 'err',
          text: getSafeUiErrorMessage(err, 'Unable to save goal. Your entries are preserved.'),
        });
      } finally {
        createInFlightRef.current = false;
      }
    });
  }

  async function handleStatusChange(goalId: string, nextStatus: GoalStatus) {
    if (statusInFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setBanner({ kind: 'err', text: 'You are offline — goal status was NOT updated. Reconnect and try again.' });
      return;
    }
    statusInFlightRef.current = true;
    setBusyGoalId(goalId);
    setBanner(null);
    const currentGoal = goals.find(g => g.id === goalId);
    try {
      const res = await updateGoalStatus(goalId, nextStatus, currentGoal?.updatedAt ?? undefined);
      if (res.success) {
        setGoals(prev => prev.map(g => (g.id === goalId ? res.data : g)));
        setBanner({
          kind: 'ok',
          text: `Goal marked as ${nextStatus === 'achieved' ? 'achieved' : nextStatus}.`,
        });
      } else {
        setBanner({ kind: 'err', text: formatActionFailure(res, 'Failed to update goal status.') });
      }
    } catch (err) {
      setBanner({
        kind: 'err',
        text: getSafeUiErrorMessage(err, 'Unable to update goal status right now.'),
      });
    } finally {
      statusInFlightRef.current = false;
      setBusyGoalId(null);
    }
  }

  const visibleGoals = goals.filter(g => {
    if (filterGroup === 'all') return true;
    const def = GOAL_CATEGORY_DEFINITIONS.find(d => d.value === g.category);
    return def?.group === filterGroup;
  });

  const activeOrPausedGoals = visibleGoals.filter(
    g => g.goalStatus === 'active' || g.goalStatus === 'paused'
  );
  const completedOrPastGoals = visibleGoals.filter(
    g => g.goalStatus === 'achieved' || g.goalStatus === 'abandoned'
  );

  // Overview stats across visible dataset
  const activeCount = goals.filter(g => g.goalStatus === 'active').length;
  const completedCount = goals.filter(g => g.goalStatus === 'achieved').length;
  const onTrackCount = goals.filter(
    g => g.goalStatus === 'active' && g.progressStatus === 'on_track'
  ).length;
  const riskOrDeadlineCount = goals.filter(
    g =>
      g.goalStatus === 'active' &&
      (g.progressStatus === 'needs_attention' ||
        (g.intelligenceDiagnostics ?? []).some(
          d => d.code === 'stagnant' || d.code === 'approaching_deadline' || d.code === 'moving_away'
        ))
  ).length;

  function renderGoalCard(g: GoalEvaluationDTO) {
    const priorityInfo = PRIORITY_META[g.priority ?? 'medium'] ?? PRIORITY_META.medium;
    const isNumericGoal = g.isNumeric ?? true;
    const historyItems = g.progressHistory ?? [];
    const diagnostics = g.intelligenceDiagnostics ?? [];
    const relatedMatches = g.relatedMatches ?? { totalCount: 0, explicitlyLinkedCount: 0, recentMatches: [] };
    const isBusy = busyGoalId === g.id;
    const detailHref = withReturnTo(`/goals/${g.id}`, baseRoute);
    const contextBits = [
      g.categoryLabel,
      g.cricketContext.format ? labelForCode(g.cricketContext.format) : null,
      g.cricketContext.ballType ? toSentenceCase(g.cricketContext.ballType) : null,
    ].filter(Boolean);
    const valueOf = (v: number | null) => (v != null ? `${v} ${labelForUnit(g.unit)}`.trim() : '—');

    return (
      <article key={g.id} className="goal-card" aria-labelledby={`goal-${g.id}-title`}>
        <div className="cluster" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-3)' }}>
          <div className="stack-1" style={{ minWidth: 0, flex: '1 1 280px' }}>
            <h3 id={`goal-${g.id}-title`} style={{ margin: 0, fontSize: 'var(--text-md)', fontWeight: 600 }}>
              <Link href={detailHref} style={{ color: 'var(--text-primary)' }}>
                {g.title}
              </Link>
            </h3>
            <div className="cluster text-sm text-secondary" style={{ gap: 'var(--space-1) var(--space-3)' }}>
              <span className={`status ${goalStatusTone(g.progressStatus)}`}>{goalStatusLabel(g.progressStatus)}</span>
              {g.goalStatus === 'paused' && g.progressStatus !== 'paused' && <span className="status">Paused</span>}
              <span>{priorityInfo.label}</span>
              <span>{contextBits.join(' · ')}</span>
              <span>{g.targetDate ? `Target ${formatDate(g.targetDate)}` : 'No target date'}</span>
            </div>
          </div>
          <Link href={detailHref} className="btn btn-secondary btn-sm">
            Open goal
          </Link>
        </div>

        <div style={{ marginTop: 'var(--space-4)', maxWidth: '760px' }}>
          {isNumericGoal ? (
            <GoalProgressBar goal={g} compact />
          ) : (
            <p className="text-sm text-secondary" style={{ margin: 0 }}>
              Milestone goal · {historyItems.length} check-in{historyItems.length === 1 ? '' : 's'} · {g.trainingCompleted.sessionsCount} linked session{g.trainingCompleted.sessionsCount === 1 ? '' : 's'}
            </p>
          )}
        </div>

        {g.suggestedAdjustment && (
          <p className="text-sm" style={{ margin: 'var(--space-3) 0 0', lineHeight: 1.55, maxWidth: '72ch' }}>
            <span className="text-secondary">Next: </span>
            {humanizeCodes(g.suggestedAdjustment)}
          </p>
        )}

        <details className="disclosure" style={{ marginTop: 'var(--space-3)' }}>
          <summary>Details</summary>
          <div className="disclosure-body stack-3">
            <dl className="kv-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
              <div>
                <dt>Baseline before start</dt>
                <dd>{isNumericGoal ? (g.baselineValue != null ? valueOf(g.baselineValue) : 'Not available') : 'Milestone-based'}</dd>
              </div>
              <div>
                <dt>Latest measured</dt>
                <dd>{isNumericGoal ? (g.currentValue != null ? valueOf(g.currentValue) : 'Awaiting records') : `${historyItems.length} check-in(s)`}</dd>
              </div>
              <div>
                <dt>Target{g.targetMetric ? ` (${labelForCode(g.targetMetric)})` : ''}</dt>
                <dd>{isNumericGoal && g.targetValue != null ? valueOf(g.targetValue) : 'Qualitative goal'}</dd>
              </div>
              <div>
                <dt>Observations</dt>
                <dd>{g.verifiedSampleCount}</dd>
              </div>
              <div>
                <dt>Training sessions</dt>
                <dd>
                  {g.trainingCompleted.sessionsCount}{' '}
                  <span className="text-xs text-secondary">({g.trainingCompleted.explicitlyLinkedCount} linked · {g.trainingCompleted.totalMinutes} min)</span>
                </dd>
              </div>
              <div>
                <dt>Related matches</dt>
                <dd>
                  {relatedMatches.totalCount} <span className="text-xs text-secondary">({relatedMatches.explicitlyLinkedCount} linked)</span>
                </dd>
              </div>
              <div>
                <dt>Consistency</dt>
                <dd>
                  {g.consistency.weeklyConsistencyPct != null
                    ? `${g.consistency.weeklyConsistencyPct}% (${g.consistency.activeWeeksCount}/${g.consistency.weeksElapsed} weeks)`
                    : `${g.consistency.activeWeeksCount} active week(s)`}
                </dd>
              </div>
              <div>
                <dt>Started</dt>
                <dd>{formatDate(g.startDate)}</dd>
              </div>
            </dl>

            {g.progressBasisReason && <p className="text-xs text-secondary" style={{ margin: 0 }}>{g.progressBasisReason}</p>}

            {diagnostics.length > 0 && (
              <ul className="stack-1 text-sm" style={{ margin: 0, paddingLeft: 'var(--space-5)' }}>
                {diagnostics.map((diag) => (
                  <li key={diag.code}>
                    <span className={diag.severity === 'positive' ? 'text-success' : diag.severity === 'warning' ? 'text-warning' : ''} style={{ fontWeight: 550 }}>
                      {toSentenceCase(diag.label)}
                    </span>
                    {diag.summary ? <span className="text-secondary"> — {humanizeCodes(diag.summary)}</span> : null}
                  </li>
                ))}
              </ul>
            )}

            {g.progressOverTime.length > 0 && (
              <p className="text-xs text-secondary tabular-nums" style={{ margin: 0 }}>
                Recent points: {g.progressOverTime.slice(-3).map((p) => `${formatShortDate(p.date)}: ${p.value}`).join(' · ')}
              </p>
            )}

            <p className={`text-xs ${g.achievementCheck.eligible ? 'text-success' : 'text-secondary'}`} style={{ margin: 0 }}>
              {humanizeCodes(g.achievementCheck.reason)}
            </p>
            <p className="text-xs text-secondary" style={{ margin: 0 }}>
              Source: {g.dataSourceLabel || 'Your performance records'}
              {g.lastProgressAt ? ` · last update ${formatDate(g.lastProgressAt)}` : ''}
            </p>

            <div className="cluster">
              <Link href={detailHref} className="btn btn-ghost btn-sm">
                Progress history ({historyItems.length})
              </Link>
              {g.goalStatus !== 'achieved' && (
                <button
                  type="button"
                  disabled={isBusy}
                  className={`btn btn-sm ${g.achievementCheck.eligible ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => handleStatusChange(g.id, 'achieved')}
                >
                  Mark achieved
                </button>
              )}
              {g.goalStatus !== 'active' && (
                <button type="button" disabled={isBusy} className="btn btn-secondary btn-sm" onClick={() => handleStatusChange(g.id, 'active')}>
                  Reactivate
                </button>
              )}
              {g.goalStatus === 'active' && (
                <button type="button" disabled={isBusy} className="btn btn-ghost btn-sm" onClick={() => handleStatusChange(g.id, 'paused')}>
                  Pause
                </button>
              )}
              {g.goalStatus !== 'abandoned' && (
                <button type="button" disabled={isBusy} className="btn btn-ghost btn-sm" onClick={() => setPendingAbandonGoal(g)}>
                  Abandon
                </button>
              )}
            </div>
          </div>
        </details>
      </article>
    );
  }

  return (
    <div style={{ marginTop: baseRoute === '/profile' ? 'var(--space-8)' : 0 }}>
      {/* Header Bar */}
      <div className="cluster" style={{ justifyContent: 'space-between', marginBottom: 'var(--space-4)' }}>
        <div className="metric-strip" aria-label="Goals summary metrics" style={{ flex: '1 1 520px' }}>
          <div className="metric">
            <div className="metric-label">Active goals</div>
            <div className="metric-value">{activeCount}</div>
          </div>
          <div className="metric">
            <div className="metric-label">On track</div>
            <div className="metric-value">{onTrackCount}</div>
          </div>
          <div className="metric">
            <div className="metric-label">Need attention</div>
            <div className="metric-value">{riskOrDeadlineCount}</div>
            <div className="metric-meta">Stalled, moving away or due soon</div>
          </div>
          <div className="metric">
            <div className="metric-label">Achieved</div>
            <div className="metric-value">{completedCount}</div>
          </div>
        </div>
      </div>

      <div className="toolbar" style={{ justifyContent: 'space-between' }}>
        <div className="segmented" role="group" aria-label="Filter goals by area">
          {GROUP_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filterGroup === f.value}
              onClick={() => selectGroupFilter(f.value)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button type="button" className={`btn btn-sm ${showForm ? 'btn-secondary' : 'btn-primary'}`} onClick={handleToggleForm}>
          {showForm ? 'Cancel new goal' : '+ New goal'}
        </button>
      </div>

      {banner && (
        <div
          role={banner.kind === 'err' ? 'alert' : 'status'}
          aria-live="polite"
          className={`alert ${banner.kind === 'ok' ? 'alert-success' : 'alert-danger'}`}
          style={{ marginBottom: 'var(--space-4)' }}
        >
          {banner.text}
        </div>
      )}

      {/* Goal Creation Form */}
      {showForm && (
        <form
          onSubmit={handleCreateGoal}
          className="card"
          style={{ marginBottom: 'var(--space-6)', padding: 'var(--space-5)' }}
        >
          <div className="card-header" style={{ marginBottom: 'var(--space-4)' }}>
            <h3 className="card-title">New development goal</h3>
            <span className="badge badge-purple">{currentCatDef.groupLabel}</span>
          </div>

          <div className="grid-2" style={{ gap: 'var(--space-4)' }}>
            <div className="form-group">
              <label htmlFor="goal-category" className="form-label form-label-required">Goal category</label>
              <select
                id="goal-category"
                className="form-input"
                value={category}
                onChange={e => handleCategoryChange(e.target.value as GoalCategory)}
              >
                <optgroup label="Cricket Performance">
                  {GOAL_CATEGORY_DEFINITIONS.filter(d => d.group === 'cricket').map(d => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                </optgroup>
                <optgroup label="Athletic Development">
                  {GOAL_CATEGORY_DEFINITIONS.filter(d => d.group === 'athletic').map(d => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                </optgroup>
                <optgroup label="Recovery &amp; Nutrition">
                  {GOAL_CATEGORY_DEFINITIONS.filter(d => d.group === 'recovery_lifestyle').map(d => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                </optgroup>
                <optgroup label="General Development">
                  {GOAL_CATEGORY_DEFINITIONS.filter(d => d.group === 'general_development').map(d => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                </optgroup>
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="goal-title" className="form-label form-label-required">Goal title</label>
              <input
                id="goal-title"
                className="form-input"
                type="text"
                required
                placeholder="e.g., Lower T20 Leather Bowling Economy <= 6.5"
                value={title}
                onChange={e => setTitle(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="goal-priority" className="form-label">Priority</label>
              <select
                id="goal-priority"
                className="form-input"
                value={priority}
                onChange={e => setPriority(e.target.value as GoalPriority)}
              >
                {GOAL_PRIORITIES.map(p => (
                  <option key={p} value={p}>
                    {p.charAt(0).toUpperCase() + p.slice(1)} Priority
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">Measurement mode</label>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`btn btn-sm ${isNumeric ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => {
                    setIsNumeric(true);
                    if (improvementDirection === 'qualitative') {
                      setImprovementDirection(
                        currentCatDef.defaultPolarity === 'qualitative' ? 'higher_is_better' : currentCatDef.defaultPolarity
                      );
                    }
                    if (!unit || unit === 'qualitative') setUnit(currentCatDef.defaultUnit === 'qualitative' ? 'count' : currentCatDef.defaultUnit);
                  }}
                >
                  Numeric target metric
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${!isNumeric ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => {
                    setIsNumeric(false);
                    setImprovementDirection('qualitative');
                  }}
                >
                  Qualitative / milestone goal
                </button>
              </div>
              <div className="form-hint">
                Qualitative goals track milestone notes, training sessions, and matches without inventing fake percentages.
              </div>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="goal-description" className="form-label">Description (optional)</label>
            <textarea
              id="goal-description"
              className="form-input"
              rows={2}
              placeholder="Success criteria, playing context, or actionable plan..."
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </div>

          {isNumeric && (
            <>
              <div className="form-group">
                <label className="form-label">Metric preset</label>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' }}>
                  {currentCatDef.metricPresets.map(preset => (
                    <button
                      key={preset.metric}
                      type="button"
                      className={`btn btn-sm ${targetMetric === preset.metric ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() => handlePresetMetricSelect(preset.metric)}
                    >
                      {preset.label} ({preset.unit})
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid-2" style={{ gap: 'var(--space-4)' }}>
                <div className="form-group">
                  <label htmlFor="goal-metric-key" className="form-label form-label-required">Primary target metric</label>
                  <input
                    id="goal-metric-key"
                    className="form-input"
                    type="text"
                    required
                    value={targetMetric}
                    onChange={e => setTargetMetric(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="goal-unit" className="form-label form-label-required">Measurement unit</label>
                  <input
                    id="goal-unit"
                    className="form-input"
                    type="text"
                    required
                    value={unit}
                    onChange={e => setUnit(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="goal-baseline" className="form-label">Baseline value (optional)</label>
                  <input
                    id="goal-baseline"
                    className="form-input"
                    type="number"
                    step="any"
                    min="0"
                    placeholder="Leave blank to derive from pre-start logs"
                    value={baselineValue}
                    onChange={e => setBaselineValue(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="goal-target" className="form-label form-label-required">Target value</label>
                  <input
                    id="goal-target"
                    className="form-input"
                    type="number"
                    step="any"
                    min="0"
                    required
                    placeholder="e.g., 135 or 6.5"
                    value={targetValue}
                    onChange={e => setTargetValue(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="goal-direction" className="form-label">Improvement direction</label>
                  <select
                    id="goal-direction"
                    className="form-input"
                    value={improvementDirection}
                    onChange={e => setImprovementDirection(e.target.value as ImprovementDirection)}
                  >
                    <option value="higher_is_better">Higher is better (e.g., Strike rate, Distance, Protein)</option>
                    <option value="lower_is_better">Lower is better (e.g., Economy, Errors, Pace)</option>
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Connected metrics to monitor</label>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {currentCatDef.defaultRelevantMetrics.map(m => (
                    <label
                      key={m}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '4px 10px',
                        borderRadius: '6px',
                        background: 'var(--surface-overlay)',
                        fontSize: 'var(--text-sm)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedMetrics.includes(m)}
                        onChange={() => toggleRelevantMetric(m)}
                      />
                      <span>{m}</span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          <div className="grid-2" style={{ gap: 'var(--space-4)' }}>
            <div className="form-group">
              <label htmlFor="goal-start-date" className="form-label form-label-required">Start date</label>
              <input
                id="goal-start-date"
                className="form-input"
                type="date"
                required
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="goal-target-date" className="form-label">Target date (optional)</label>
              <input
                id="goal-target-date"
                className="form-input"
                type="date"
                value={targetDate}
                onChange={e => setTargetDate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="goal-range-start" className="form-label">Custom evaluation range start (optional)</label>
              <input
                id="goal-range-start"
                className="form-input"
                type="date"
                value={dateRangeStart}
                onChange={e => setDateRangeStart(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="goal-range-end" className="form-label">Custom evaluation range end (optional)</label>
              <input
                id="goal-range-end"
                className="form-input"
                type="date"
                value={dateRangeEnd}
                onChange={e => setDateRangeEnd(e.target.value)}
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="goal-notes" className="form-label">Coaching / personal notes (optional)</label>
            <textarea
              id="goal-notes"
              className="form-input"
              rows={2}
              placeholder="Specific checkpoints, constraints, or cues to watch..."
              value={notes}
              onChange={e => setNotes(e.target.value)}
            />
          </div>

          {/* Optional Cricket Context Isolation */}
          {currentCatDef.group === 'cricket' && (
            <div className="grid-2" style={{ gap: 'var(--space-4)', marginTop: 'var(--space-2)' }}>
              <div className="form-group">
                <label htmlFor="goal-ball-type" className="form-label">Ball type scope (optional)</label>
                <select id="goal-ball-type" className="form-input" value={ballType} onChange={e => setBallType(e.target.value)}>
                  <option value="">All ball types</option>
                  {BALL_TYPES.map(b => <option key={b.value} value={b.value}>{b.label}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="goal-env" className="form-label">Environment scope (optional)</label>
                <select id="goal-env" className="form-input" value={matchEnvironment} onChange={e => setMatchEnvironment(e.target.value)}>
                  <option value="">All environments</option>
                  {MATCH_ENVIRONMENTS.map(env => <option key={env.value} value={env.value}>{env.label}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="goal-format" className="form-label">Format scope (optional)</label>
                <select id="goal-format" className="form-input" value={format} onChange={e => setFormat(e.target.value)}>
                  <option value="">All formats</option>
                  {MATCH_FORMATS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="goal-pitch" className="form-label">Pitch scope (optional)</label>
                <select id="goal-pitch" className="form-input" value={pitchType} onChange={e => setPitchType(e.target.value)}>
                  <option value="">All pitch types</option>
                  {PITCH_TYPES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                </select>
              </div>
            </div>
          )}

          <OfflineFormNotice isOnline={isOnline} itemLabel="development goal" />

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: 'var(--space-4)' }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={handleToggleForm}>
              Cancel
            </button>
            <button type="submit" disabled={isCreating} className="btn btn-primary btn-sm">
              {isCreating ? 'Creating Goal...' : 'Save Development Goal'}
            </button>
          </div>
        </form>
      )}

      {/* Goals list */}
      {visibleGoals.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-title">No goals in this area yet</div>
          <div className="empty-state-description">
            Set a measurable target (for example a strike rate in T20 leather matches) or a milestone you want to reach.
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowForm(true)}>
            Create a goal
          </button>
        </div>
      ) : (
        <div className="stack-6">
          <section aria-labelledby="goals-active-heading">
            <SectionHeader id="goals-active-heading" title={`Active and paused (${activeOrPausedGoals.length})`} />
            {activeOrPausedGoals.length === 0 ? (
              <div className="surface-muted text-sm text-secondary">
                No active goals in this area. Create one, or reactivate a past goal below.
              </div>
            ) : (
              <div className="card" style={{ padding: 0 }}>{activeOrPausedGoals.map(renderGoalCard)}</div>
            )}
          </section>

          {completedOrPastGoals.length > 0 && (
            <section aria-labelledby="goals-past-heading">
              <SectionHeader id="goals-past-heading" title={`Achieved and abandoned (${completedOrPastGoals.length})`} />
              <div className="card" style={{ padding: 0 }}>{completedOrPastGoals.map(renderGoalCard)}</div>
            </section>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingAbandonGoal)}
        title="Abandon development goal?"
        description={
          pendingAbandonGoal
            ? `Mark "${pendingAbandonGoal.title}" as abandoned? Your training and match records stay as they are and you can reactivate this goal later.`
            : ''
        }
        confirmLabel="Abandon goal"
        cancelLabel="Keep active"
        confirmTone="danger"
        busy={busyGoalId === pendingAbandonGoal?.id}
        onCancel={() => setPendingAbandonGoal(null)}
        onConfirm={() => {
          const goal = pendingAbandonGoal;
          setPendingAbandonGoal(null);
          if (goal) {
            void handleStatusChange(goal.id, 'abandoned');
          }
        }}
      />
    </div>
  );
}
