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
  type GoalProgressStatus,
  type GoalStatus,
  type ImprovementDirection,
} from '@/types';

const PROGRESS_BADGE_MAP: Record<GoalProgressStatus, { label: string; cls: string }> = {
  not_started: { label: 'Not Started', cls: 'badge-gray' },
  in_progress: { label: 'In Progress', cls: 'badge-blue' },
  on_track: { label: 'On Track', cls: 'badge-green' },
  needs_attention: { label: 'At Risk', cls: 'badge-yellow' },
  insufficient_data: { label: 'Insufficient Data', cls: 'badge-gray' },
  achieved: { label: 'Completed', cls: 'badge-green' },
  paused: { label: 'Paused', cls: 'badge-gray' },
  abandoned: { label: 'Abandoned', cls: 'badge-red' },
};

const PRIORITY_META: Record<GoalPriority, { label: string; cls: string }> = {
  high: { label: 'High Priority', cls: 'goal-priority-high' },
  medium: { label: 'Medium Priority', cls: 'goal-priority-medium' },
  low: { label: 'Low Priority', cls: 'goal-priority-low' },
};

const GROUP_FILTERS: Array<{ value: 'all' | GoalGroup; label: string }> = [
  { value: 'all', label: 'All Goals' },
  { value: 'cricket', label: 'Cricket Performance' },
  { value: 'athletic', label: 'Athletic Development' },
  { value: 'recovery_lifestyle', label: 'Recovery & Nutrition' },
  { value: 'general_development', label: 'General Development' },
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
          text: `Goal status updated to "${nextStatus === 'achieved' ? 'Completed' : nextStatus}".`,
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
    const pBadge = PROGRESS_BADGE_MAP[g.progressStatus] ?? PROGRESS_BADGE_MAP.not_started;
    const priorityInfo = PRIORITY_META[g.priority ?? 'medium'] ?? PRIORITY_META.medium;
    const isNumericGoal = g.isNumeric ?? true;
    const historyItems = g.progressHistory ?? [];
    const diagnostics = g.intelligenceDiagnostics ?? [];
    const relatedMatches = g.relatedMatches ?? { totalCount: 0, explicitlyLinkedCount: 0, recentMatches: [] };
    const isBusy = busyGoalId === g.id;
    const detailHref = withReturnTo(`/goals/${g.id}`, baseRoute);

    return (
      <article
        key={g.id}
        className="card"
        style={{
          padding: 'var(--space-5)',
          borderLeft: `3px solid ${
            g.progressStatus === 'achieved' || g.progressStatus === 'on_track'
              ? 'var(--color-success)'
              : g.progressStatus === 'needs_attention'
                ? 'var(--color-warning)'
                : 'var(--border-default)'
          }`,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px',
            flexWrap: 'wrap',
            marginBottom: '12px',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '6px' }}>
              <span className={`badge ${pBadge.cls}`}>{pBadge.label}</span>
              <span className={`badge ${priorityInfo.cls}`}>{priorityInfo.label}</span>
              <span className="badge badge-purple">{g.categoryLabel}</span>
              <span className="badge badge-gray">{isNumericGoal ? 'Metric Target' : 'Qualitative Milestone'}</span>
              {g.cricketContext.format && (
                <span className="badge badge-gray">{labelForCode(g.cricketContext.format)}</span>
              )}
              {g.cricketContext.ballType && (
                <span className="badge badge-gray">{g.cricketContext.ballType}</span>
              )}
            </div>
            <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>
              <Link href={detailHref} style={{ color: 'var(--text-primary)', textDecoration: 'none' }}>
                {g.title}
              </Link>
            </h4>
            {g.description && (
              <p className="text-sm text-secondary" style={{ margin: '4px 0 0 0' }}>
                {humanizeCodes(g.description)}
              </p>
            )}
            <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-tertiary)' }}>
              Source: <strong>{g.dataSourceLabel || 'Athlete performance logs'}</strong>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}>
            <div className="text-xs text-tertiary" style={{ fontFamily: 'var(--font-mono)', textAlign: 'right' }}>
              <div>Start: {g.startDate}</div>
              <div>Target: {g.targetDate || 'Open horizon'}</div>
              {g.lastProgressAt && <div>Last update: {g.lastProgressAt}</div>}
            </div>
            <Link href={detailHref} className="btn btn-secondary btn-sm">
              View &amp; Manage →
            </Link>
          </div>
        </div>

        {/* Baseline -> Verified Current -> Target -> Progress Indicator */}
        <div className="goals-metric-grid">
          <div style={{ background: 'var(--surface-overlay)', padding: '10px 12px', borderRadius: '6px' }}>
            <div style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
              Baseline Before Start
            </div>
            <div style={{ fontSize: '16px', fontWeight: 800, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {isNumericGoal
                ? g.baselineValue != null
                  ? `${g.baselineValue} ${labelForUnit(g.unit)}`
                  : 'Not available'
                : 'Milestone-based'}
            </div>
          </div>

          <div style={{ background: 'var(--surface-overlay)', padding: '10px 12px', borderRadius: '6px' }}>
            <div style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
              Latest Measured
            </div>
            <div style={{ fontSize: '16px', fontWeight: 800, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {isNumericGoal
                ? g.currentValue != null
                  ? `${g.currentValue} ${labelForUnit(g.unit)}`
                  : 'Awaiting logs'
                : `${historyItems.length} check-in(s)`}
            </div>
            <div style={{ fontSize: '10px', color: 'var(--text-tertiary)' }}>
              {isNumericGoal ? `n=${g.verifiedSampleCount} observation(s)` : `${g.trainingCompleted.sessionsCount} linked session(s)`}
            </div>
          </div>

          <div style={{ background: 'var(--surface-overlay)', padding: '10px 12px', borderRadius: '6px' }}>
            <div style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
              Target ({labelForCode(g.targetMetric)})
            </div>
            <div style={{ fontSize: '16px', fontWeight: 800, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {isNumericGoal && g.targetValue != null ? `${g.targetValue} ${labelForUnit(g.unit)}` : 'Qualitative goal'}
            </div>
            {g.remainingDifference != null && (
              <div style={{ fontSize: '10px', color: 'var(--text-tertiary)' }}>
                Remaining delta: {g.remainingDifference >= 0 ? `+${g.remainingDifference}` : g.remainingDifference} {labelForUnit(g.unit)}
              </div>
            )}
          </div>

          <div style={{ background: 'var(--surface-overlay)', padding: '10px 12px', borderRadius: '6px' }}>
            <div style={{ fontSize: '9px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)' }}>
              Progress Indicator
            </div>
            <div style={{ fontSize: '16px', fontWeight: 800, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
              {g.measurableBasis && g.progressPercent != null ? `${g.progressPercent}%` : 'No % basis'}
            </div>
            <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', lineHeight: 1.3 }}>
              {g.measurableBasis ? g.performanceChanges.directionLabel : isNumericGoal ? 'Unmeasured delta' : 'Checkpoints tracked'}
            </div>
          </div>
        </div>

        {/* Progress Bar ONLY when measurableBasis strictly holds */}
        {g.measurableBasis && g.progressPercent != null ? (
          <div style={{ marginBottom: '12px' }}>
            <div
              role="progressbar"
              aria-label={`${g.title} progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(Math.max(0, Math.min(100, g.progressPercent)))}
              style={{ height: '6px', width: '100%', background: 'var(--surface-overlay)', borderRadius: '4px', overflow: 'hidden' }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${Math.max(0, Math.min(100, g.progressPercent))}%`,
                  background: g.progressStatus === 'needs_attention' ? 'var(--color-warning)' : 'var(--color-success)',
                }}
              />
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
              {g.progressBasisReason}
            </div>
          </div>
        ) : (
          <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginBottom: '12px', fontStyle: 'italic' }}>
            {g.progressBasisReason}
          </div>
        )}

        {/* Intelligence Diagnostics Chips when present */}
        {diagnostics.length > 0 && (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
            {diagnostics.map(diag => (
              <span
                key={diag.code}
                className={`badge ${
                  diag.severity === 'positive'
                    ? 'badge-green'
                    : diag.severity === 'warning'
                      ? 'badge-yellow'
                      : 'badge-gray'
                }`}
                title={humanizeCodes(diag.summary)}
              >
                {diag.label}
              </span>
            ))}
          </div>
        )}

        {/* Training, Match Links & Guidance */}
        <div className="grid-2" style={{ gap: '12px', marginBottom: '12px' }}>
          <div style={{ padding: '12px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', borderRadius: '6px', fontSize: '12px' }}>
            <div style={{ fontSize: '10px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)', marginBottom: '6px' }}>
              Activity &amp; Match Linkage
            </div>
            <div>
              Training sessions: <strong>{g.trainingCompleted.sessionsCount}</strong> ({g.trainingCompleted.explicitlyLinkedCount} explicitly linked · {g.trainingCompleted.totalMinutes} min)
            </div>
            <div>
              Related matches: <strong>{relatedMatches.totalCount}</strong> ({relatedMatches.explicitlyLinkedCount} explicitly linked)
            </div>
            <div>
              Consistency:{' '}
              <strong>
                {g.consistency.weeklyConsistencyPct != null
                  ? `${g.consistency.weeklyConsistencyPct}% (${g.consistency.activeWeeksCount}/${g.consistency.weeksElapsed} weeks)`
                  : `${g.consistency.activeWeeksCount} active week(s)`}
              </strong>
            </div>
          </div>

          <div style={{ padding: '12px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', borderRadius: '6px', fontSize: '12px' }}>
            <div style={{ fontSize: '10px', fontWeight: 800, textTransform: 'uppercase', color: 'var(--text-tertiary)', marginBottom: '6px' }}>
              Evidence &amp; Intelligence Summary
            </div>
            <div style={{ color: 'var(--text-primary)', fontWeight: 500, fontSize: '12px', lineHeight: 1.45 }}>
              {g.suggestedAdjustment}
            </div>
            {g.progressOverTime.length > 0 && (
              <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                Recent points: {g.progressOverTime.slice(-3).map(p => `${p.date.slice(5)}: ${p.value}`).join(' · ')}
              </div>
            )}
          </div>
        </div>

        {/* Status Actions + Detail Link */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            flexWrap: 'wrap',
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: '10px',
          }}
        >
          <div style={{ fontSize: '11px', color: g.achievementCheck.eligible ? 'var(--color-success)' : 'var(--text-tertiary)' }}>
            {humanizeCodes(g.achievementCheck.reason)}
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <Link href={detailHref} className="btn btn-ghost btn-sm">
              Progress History ({historyItems.length})
            </Link>
            {g.goalStatus !== 'achieved' && (
              <button
                type="button"
                disabled={isBusy}
                className="btn btn-primary btn-sm"
                onClick={() => handleStatusChange(g.id, 'achieved')}
              >
                Mark Completed
              </button>
            )}
            {g.goalStatus !== 'active' && (
              <button
                type="button"
                disabled={isBusy}
                className="btn btn-secondary btn-sm"
                onClick={() => handleStatusChange(g.id, 'active')}
              >
                Reactivate
              </button>
            )}
            {g.goalStatus === 'active' && (
              <button
                type="button"
                disabled={isBusy}
                className="btn btn-ghost btn-sm"
                onClick={() => handleStatusChange(g.id, 'paused')}
              >
                Pause
              </button>
            )}
            {g.goalStatus !== 'abandoned' && (
              <button
                type="button"
                disabled={isBusy}
                className="btn btn-ghost btn-sm"
                onClick={() => setPendingAbandonGoal(g)}
              >
                Abandon
              </button>
            )}
          </div>
        </div>
      </article>
    );
  }

  return (
    <div style={{ marginTop: baseRoute === '/profile' ? 'var(--space-8)' : 0 }}>
      {/* Header Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
          borderTop: baseRoute === '/profile' ? '1px solid var(--border-subtle)' : 'none',
          paddingTop: baseRoute === '/profile' ? 'var(--space-6)' : 0,
          marginBottom: 'var(--space-4)',
        }}
      >
        <div>
          <h2 className="card-title" style={{ margin: 0 }}>
            Development Goals &amp; Verified Progress
          </h2>
          <p className="text-sm text-secondary" style={{ marginTop: '4px', marginBottom: 0 }}>
            Turn ambitions into measurable targets or qualitative milestones evaluated directly against your logged performance, training, and recovery data.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {baseRoute === '/profile' && (
            <Link href="/goals" className="btn btn-secondary btn-sm">
              Open Dedicated Goals Hub →
            </Link>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={handleToggleForm}>
            {showForm ? 'Cancel' : '+ Create Goal'}
          </button>
        </div>
      </div>

      {/* Overview KPI Strip */}
      <div className="goals-overview-grid" aria-label="Goals summary metrics">
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">Active Goals</div>
          <div className="metric-value mono-num">{activeCount}</div>
          <div className="text-xs text-tertiary">Currently tracked targets</div>
        </div>
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">On Track</div>
          <div className="metric-value mono-num" style={{ color: 'var(--color-success)' }}>{onTrackCount}</div>
          <div className="text-xs text-tertiary">Meeting verified pace</div>
        </div>
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">Completed</div>
          <div className="metric-value mono-num">{completedCount}</div>
          <div className="text-xs text-tertiary">Verified milestones achieved</div>
        </div>
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">Attention / Deadlines</div>
          <div className="metric-value mono-num" style={{ color: riskOrDeadlineCount > 0 ? 'var(--color-warning)' : undefined }}>
            {riskOrDeadlineCount}
          </div>
          <div className="text-xs text-tertiary">Stagnant, declining, or due soon</div>
        </div>
      </div>

      {banner && (
        <div
          role={banner.kind === 'err' ? 'alert' : 'status'}
          aria-live="polite"
          style={{
            marginBottom: 'var(--space-4)',
            padding: '10px 14px',
            borderRadius: 'var(--radius-md)',
            fontSize: '13px',
            border: `1px solid ${banner.kind === 'ok' ? 'var(--color-success)' : 'var(--color-danger)'}`,
            background: banner.kind === 'ok' ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
            color: banner.kind === 'ok' ? 'var(--color-success)' : 'var(--color-danger)',
          }}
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
            <h3 className="card-title">New Development Goal</h3>
            <span className="badge badge-purple">{currentCatDef.groupLabel}</span>
          </div>

          <div className="grid-2" style={{ gap: 'var(--space-4)' }}>
            <div className="form-group">
              <label htmlFor="goal-category" className="form-label form-label-required">Goal Category</label>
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
              <label htmlFor="goal-title" className="form-label form-label-required">Goal Title</label>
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
              <label className="form-label">Measurement Mode</label>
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
                  Numeric Target Metric
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${!isNumeric ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => {
                    setIsNumeric(false);
                    setImprovementDirection('qualitative');
                  }}
                >
                  Qualitative / Milestone Goal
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
                <label className="form-label">Metric Preset</label>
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
                  <label htmlFor="goal-metric-key" className="form-label form-label-required">Primary Target Metric</label>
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
                  <label htmlFor="goal-unit" className="form-label form-label-required">Measurement Unit</label>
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
                  <label htmlFor="goal-baseline" className="form-label">Baseline Value (optional)</label>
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
                  <label htmlFor="goal-target" className="form-label form-label-required">Target Value</label>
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
                  <label htmlFor="goal-direction" className="form-label">Improvement Direction</label>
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
                <label className="form-label">Connected Metrics to Monitor</label>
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
                        fontSize: '12px',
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
              <label htmlFor="goal-start-date" className="form-label form-label-required">Start Date</label>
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
              <label htmlFor="goal-target-date" className="form-label">Target Date (optional)</label>
              <input
                id="goal-target-date"
                className="form-input"
                type="date"
                value={targetDate}
                onChange={e => setTargetDate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="goal-range-start" className="form-label">Custom Evaluation Range Start (optional)</label>
              <input
                id="goal-range-start"
                className="form-input"
                type="date"
                value={dateRangeStart}
                onChange={e => setDateRangeStart(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="goal-range-end" className="form-label">Custom Evaluation Range End (optional)</label>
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
            <label htmlFor="goal-notes" className="form-label">Coaching / Personal Notes (optional)</label>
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
                <label htmlFor="goal-ball-type" className="form-label">Ball Type Scope (optional)</label>
                <select id="goal-ball-type" className="form-input" value={ballType} onChange={e => setBallType(e.target.value)}>
                  <option value="">All ball types</option>
                  {BALL_TYPES.map(b => <option key={b.value} value={b.value}>{b.label}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="goal-env" className="form-label">Environment Scope (optional)</label>
                <select id="goal-env" className="form-input" value={matchEnvironment} onChange={e => setMatchEnvironment(e.target.value)}>
                  <option value="">All environments</option>
                  {MATCH_ENVIRONMENTS.map(env => <option key={env.value} value={env.value}>{env.label}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="goal-format" className="form-label">Format Scope (optional)</label>
                <select id="goal-format" className="form-input" value={format} onChange={e => setFormat(e.target.value)}>
                  <option value="">All formats</option>
                  {MATCH_FORMATS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="goal-pitch" className="form-label">Pitch Scope (optional)</label>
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

      {/* Domain Group Filter Bar */}
      <div className="filter-bar" style={{ marginBottom: 'var(--space-4)' }}>
        {GROUP_FILTERS.map(f => (
          <button
            key={f.value}
            type="button"
            className={`btn btn-sm ${filterGroup === f.value ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => selectGroupFilter(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Active & Paused Goals */}
      {visibleGoals.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 'var(--space-8)' }}>
          <div style={{ fontWeight: 600, marginBottom: '6px' }}>No goals found in this category</div>
          <p className="text-sm text-secondary" style={{ marginBottom: '12px' }}>
            Create a measurable or qualitative development goal connected to Cricket, Athletic Development, Recovery &amp; Nutrition, or Long-Term Progression.
          </p>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowForm(true)}>
            Create Your First Goal
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
          <section aria-label="Active and paused development goals">
            <h3 className="text-sm" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-tertiary)', marginBottom: 'var(--space-3)' }}>
              Active &amp; Paused Goals ({activeOrPausedGoals.length})
            </h3>
            {activeOrPausedGoals.length === 0 ? (
              <div className="card" style={{ padding: 'var(--space-5)', fontSize: '13px', color: 'var(--text-secondary)' }}>
                No active goals right now in this filter. Create a new goal or reactivate a past goal below.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                {activeOrPausedGoals.map(renderGoalCard)}
              </div>
            )}
          </section>

          {completedOrPastGoals.length > 0 && (
            <section aria-label="Completed and archived development goals">
              <h3 className="text-sm" style={{ fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-tertiary)', marginBottom: 'var(--space-3)' }}>
                Completed &amp; Past Goals ({completedOrPastGoals.length})
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                {completedOrPastGoals.map(renderGoalCard)}
              </div>
            </section>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingAbandonGoal)}
        title="Abandon development goal?"
        description={
          pendingAbandonGoal
            ? `Mark "${pendingAbandonGoal.title}" as abandoned? Existing training and match telemetry remain intact and you can reactivate this goal later.`
            : ''
        }
        confirmLabel="Abandon Goal"
        cancelLabel="Keep Active"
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
