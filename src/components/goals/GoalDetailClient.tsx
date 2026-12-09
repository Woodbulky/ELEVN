'use client';

import { humanizeCodes, labelForCode, labelForUnit } from '@/lib/display-labels';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import {
  logGoalProgressEntry,
  refreshGoalProgress,
  toggleGoalLink,
  updateGoalDetails,
  updateGoalStatus,
} from '@/actions/goals';
import { Sparkline } from '@/components/charts/Sparkline';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { withReturnTo } from '@/lib/navigation/safe-return';
import { checkBrowserOfflineNow } from '@/components/pwa/PwaProvider';
import type { GoalDetailBundleDTO } from '@/services/goals';
import {
  GOAL_CATEGORY_DEFINITIONS,
  GOAL_PRIORITIES,
  type GoalCategory,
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

const PRIORITY_CLS: Record<GoalPriority, string> = {
  high: 'goal-priority-high',
  medium: 'goal-priority-medium',
  low: 'goal-priority-low',
};

export function GoalDetailClient({
  initialDetail,
  returnTo,
  returnLabel,
}: {
  initialDetail: GoalDetailBundleDTO;
  returnTo: string;
  returnLabel: string;
}) {
  const [detail, setDetail] = useState<GoalDetailBundleDTO>(initialDetail);
  const g = detail.goal;
  const [todayDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [showEdit, setShowEdit] = useState(false);
  const [pendingAbandon, setPendingAbandon] = useState(false);
  const [isPending, startTransition] = useTransition();

  // Edit Form State
  const [editTitle, setEditTitle] = useState(g.title);
  const [editDescription, setEditDescription] = useState(g.description ?? '');
  const [editNotes, setEditNotes] = useState(g.notes ?? '');
  const [editCategory, setEditCategory] = useState<GoalCategory>(g.category);
  const [editPriority, setEditPriority] = useState<GoalPriority>(g.priority ?? 'medium');
  const [editIsNumeric, setEditIsNumeric] = useState<boolean>(g.isNumeric ?? true);
  const [editDirection, setEditDirection] = useState<ImprovementDirection>(g.improvementDirection ?? 'higher_is_better');
  const [editMetric, setEditMetric] = useState(g.targetMetric ?? '');
  const [editUnit, setEditUnit] = useState(g.unit ?? '');
  const [editBaseline, setEditBaseline] = useState(
    g.baselineValue != null ? String(g.baselineValue) : ''
  );
  const [editTarget, setEditTarget] = useState(
    g.targetValue != null ? String(g.targetValue) : ''
  );
  const [editStartDate, setEditStartDate] = useState(g.startDate);
  const [editTargetDate, setEditTargetDate] = useState(g.targetDate ?? '');
  const [editRangeStart, setEditRangeStart] = useState(g.dateRangeStart ?? '');
  const [editRangeEnd, setEditRangeEnd] = useState(g.dateRangeEnd ?? '');

  // Manual Progress Log State
  const [logDate, setLogDate] = useState(todayDate);
  const [logType, setLogType] = useState<'manual' | 'milestone' | 'status_note'>(
    g.isNumeric ? 'manual' : 'milestone'
  );
  const [logValue, setLogValue] = useState('');
  const [logNote, setLogNote] = useState('');
  const [logSource, setLogSource] = useState('');

  // Linking Pickers State
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [selectedMatchId, setSelectedMatchId] = useState('');

  const badge = PROGRESS_BADGE_MAP[g.progressStatus] ?? PROGRESS_BADGE_MAP.not_started;
  const gPriority = g.priority ?? 'medium';
  const gIsNumeric = g.isNumeric ?? true;
  const gDiagnostics = g.intelligenceDiagnostics ?? [];
  const gHistory = g.progressHistory ?? [];
  const gRelatedMatches = g.relatedMatches ?? { totalCount: 0, explicitlyLinkedCount: 0, recentMatches: [] };
  const selfPath = `/goals/${g.id}`;
  const unlinkedSessions = detail.availableSessions.filter(s => !s.linked);
  const unlinkedMatches = detail.availableMatches.filter(m => !m.linked);

  function syncGoalUpdate(nextGoal: GoalDetailBundleDTO['goal']) {
    setDetail(prev => ({ ...prev, goal: nextGoal }));
  }

  function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (checkBrowserOfflineNow()) {
      setBanner({ kind: 'err', text: 'You are offline — changes cannot be saved right now.' });
      return;
    }
    if (!editTitle.trim()) {
      setBanner({ kind: 'err', text: 'Goal title cannot be empty.' });
      return;
    }
    const baselineNum = editBaseline.trim() !== '' ? Number(editBaseline) : null;
    const targetNum = editTarget.trim() !== '' ? Number(editTarget) : null;
    if (baselineNum !== null && (!Number.isFinite(baselineNum) || baselineNum < 0)) {
      setBanner({ kind: 'err', text: 'Baseline must be a valid non-negative number.' });
      return;
    }
    if (editIsNumeric && (targetNum === null || !Number.isFinite(targetNum) || targetNum < 0)) {
      setBanner({ kind: 'err', text: 'Numeric goal requires a non-negative target value.' });
      return;
    }

    startTransition(async () => {
      try {
        const res = await updateGoalDetails(g.id, {
          title: editTitle.trim(),
          description: editDescription.trim() || null,
          notes: editNotes.trim() || null,
          category: editCategory,
          priority: editPriority,
          isNumeric: editIsNumeric,
          improvementDirection: editIsNumeric ? editDirection : 'qualitative',
          targetMetric: editIsNumeric ? editMetric.trim() || null : 'manual_milestone',
          unit: editIsNumeric ? editUnit.trim() || null : 'qualitative',
          baselineValue: editIsNumeric ? baselineNum : null,
          targetValue: editIsNumeric ? targetNum : null,
          startDate: editStartDate,
          targetDate: editTargetDate || null,
          dateRangeStart: editRangeStart || null,
          dateRangeEnd: editRangeEnd || null,
        });
        if (res.success) {
          syncGoalUpdate(res.data);
          setShowEdit(false);
          setBanner({
            kind: 'ok',
            text: 'Goal details updated cleanly. Existing progress history was preserved.',
          });
        } else {
          setBanner({ kind: 'err', text: formatActionFailure(res, 'Failed to update goal.') });
        }
      } catch (err) {
        setBanner({ kind: 'err', text: getSafeUiErrorMessage(err, 'Unable to update goal.') });
      }
    });
  }

  function handleLogProgress(e: React.FormEvent) {
    e.preventDefault();
    if (checkBrowserOfflineNow()) {
      setBanner({ kind: 'err', text: 'You are offline — progress check-in cannot be saved.' });
      return;
    }
    const parsedVal = logValue.trim() !== '' ? Number(logValue) : null;
    if (parsedVal !== null && (!Number.isFinite(parsedVal) || parsedVal < 0)) {
      setBanner({ kind: 'err', text: 'Progress value must be a valid non-negative number.' });
      return;
    }
    if (parsedVal === null && !logNote.trim()) {
      setBanner({ kind: 'err', text: 'Enter either a measured value or a milestone/progress note.' });
      return;
    }

    startTransition(async () => {
      try {
        const res = await logGoalProgressEntry({
          goalId: g.id,
          recordedDate: logDate,
          entryType: logType,
          value: parsedVal,
          unit: g.unit || undefined,
          note: logNote.trim() || null,
          dataSourceLabel: logSource.trim() || null,
        });
        if (res.success) {
          syncGoalUpdate(res.data);
          setLogValue('');
          setLogNote('');
          setLogSource('');
          setBanner({ kind: 'ok', text: `Progress check-in recorded for ${logDate}.` });
        } else {
          setBanner({ kind: 'err', text: formatActionFailure(res, 'Failed to record progress entry.') });
        }
      } catch (err) {
        setBanner({ kind: 'err', text: getSafeUiErrorMessage(err, 'Unable to record progress entry.') });
      }
    });
  }

  function handleRefreshTelemetry() {
    startTransition(async () => {
      try {
        const res = await refreshGoalProgress(g.id);
        if (res.success) {
          syncGoalUpdate(res.data);
          setBanner({ kind: 'ok', text: 'Telemetry evaluated and progress snapshot refreshed.' });
        } else {
          setBanner({ kind: 'err', text: formatActionFailure(res, 'Failed to refresh goal progress.') });
        }
      } catch (err) {
        setBanner({ kind: 'err', text: getSafeUiErrorMessage(err, 'Unable to refresh progress.') });
      }
    });
  }

  function handleStatusUpdate(nextStatus: GoalStatus) {
    startTransition(async () => {
      try {
        const res = await updateGoalStatus(g.id, nextStatus, g.updatedAt ?? undefined);
        if (res.success) {
          syncGoalUpdate(res.data);
          setBanner({
            kind: 'ok',
            text: `Goal marked as ${nextStatus === 'achieved' ? 'Completed' : nextStatus}.`,
          });
        } else {
          setBanner({ kind: 'err', text: formatActionFailure(res, 'Status update rejected.') });
        }
      } catch (err) {
        setBanner({ kind: 'err', text: getSafeUiErrorMessage(err, 'Unable to update goal status.') });
      }
    });
  }

  function handleToggleLink(targetType: 'session' | 'match', targetId: string, action: 'link' | 'unlink') {
    if (!targetId) return;
    startTransition(async () => {
      try {
        const res = await toggleGoalLink({
          goalId: g.id,
          targetType,
          targetId,
          action,
        });
        if (res.success) {
          syncGoalUpdate(res.data);
          setDetail(prev => ({
            ...prev,
            goal: res.data,
            availableSessions:
              targetType === 'session'
                ? prev.availableSessions.map(s => (s.id === targetId ? { ...s, linked: action === 'link' } : s))
                : prev.availableSessions,
            availableMatches:
              targetType === 'match'
                ? prev.availableMatches.map(m => (m.id === targetId ? { ...m, linked: action === 'link' } : m))
                : prev.availableMatches,
          }));
          if (targetType === 'session') setSelectedSessionId('');
          if (targetType === 'match') setSelectedMatchId('');
          setBanner({
            kind: 'ok',
            text: `${targetType === 'session' ? 'Training session' : 'Match'} ${action === 'link' ? 'linked to' : 'unlinked from'} goal.`,
          });
        } else {
          setBanner({ kind: 'err', text: formatActionFailure(res, 'Failed to update link.') });
        }
      } catch (err) {
        setBanner({ kind: 'err', text: getSafeUiErrorMessage(err, 'Unable to update link.') });
      }
    });
  }

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <Breadcrumbs
            items={[
              { label: returnLabel, href: returnTo },
              { label: g.title },
            ]}
          />
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' }}>
            <span className={`badge ${badge.cls}`}>{badge.label}</span>
            <span className={`badge ${PRIORITY_CLS[gPriority]}`}>{gPriority.toUpperCase()} PRIORITY</span>
            <span className="badge badge-purple">{g.categoryLabel}</span>
            <span className="badge badge-gray">{gIsNumeric ? 'Numeric Target' : 'Qualitative Milestone'}</span>
            {g.cricketContext.format && <span className="badge badge-gray">{labelForCode(g.cricketContext.format)}</span>}
            {g.cricketContext.ballType && <span className="badge badge-gray">{g.cricketContext.ballType}</span>}
          </div>
          <h1 className="page-title" style={{ marginBottom: '6px' }}>{g.title}</h1>
          {g.description && (
            <p className="page-subtitle" style={{ marginBottom: '6px' }}>{humanizeCodes(g.description)}</p>
          )}
          <div className="text-xs text-tertiary">
            Data Source: <strong>{g.dataSourceLabel || 'Athlete performance logs'}</strong> · Start: {g.startDate} · Target Date: {g.targetDate || 'Open horizon'}
            {g.dateRangeStart || g.dateRangeEnd ? ` · Window: ${g.dateRangeStart || g.startDate} → ${g.dateRangeEnd || 'Current'}` : ''}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isPending}
            onClick={() => setShowEdit(v => !v)}
          >
            {showEdit ? 'Close Editor' : 'Edit Goal'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isPending}
            onClick={handleRefreshTelemetry}
          >
            Refresh Telemetry
          </button>
          <Link
            href={withReturnTo(`/insights?focusGoalId=${encodeURIComponent(g.id)}`, selfPath)}
            className="btn btn-primary btn-sm"
          >
            Discuss in Intelligence →
          </Link>
        </div>
      </div>

      {banner && (
        <div
          role={banner.kind === 'err' ? 'alert' : 'status'}
          style={{
            marginBottom: 'var(--space-5)',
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

      {/* Edit Goal Drawer */}
      {showEdit && (
        <form onSubmit={handleSaveEdit} className="card" style={{ marginBottom: 'var(--space-6)', padding: 'var(--space-5)' }}>
          <div className="card-header">
            <h2 className="card-title">Edit Goal (Preserves Progress History)</h2>
          </div>
          <div className="grid-2" style={{ gap: 'var(--space-4)' }}>
            <div className="form-group">
              <label htmlFor="edit-goal-title" className="form-label form-label-required">Goal Title</label>
              <input
                id="edit-goal-title"
                className="form-input"
                type="text"
                required
                value={editTitle}
                onChange={e => setEditTitle(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label htmlFor="edit-goal-category" className="form-label">Category</label>
              <select
                id="edit-goal-category"
                className="form-input"
                value={editCategory}
                onChange={e => setEditCategory(e.target.value as GoalCategory)}
              >
                {GOAL_CATEGORY_DEFINITIONS.map(d => (
                  <option key={d.value} value={d.value}>
                    {d.groupLabel} — {d.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="edit-goal-priority" className="form-label">Priority</label>
              <select
                id="edit-goal-priority"
                className="form-input"
                value={editPriority}
                onChange={e => setEditPriority(e.target.value as GoalPriority)}
              >
                {GOAL_PRIORITIES.map(p => (
                  <option key={p} value={p}>{p.charAt(0).toUpperCase() + p.slice(1)}</option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Measurement Mode</label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className={`btn btn-sm ${editIsNumeric ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => setEditIsNumeric(true)}
                >
                  Numeric Target
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${!editIsNumeric ? 'btn-primary' : 'btn-ghost'}`}
                  onClick={() => {
                    setEditIsNumeric(false);
                    setEditDirection('qualitative');
                  }}
                >
                  Qualitative Milestone
                </button>
              </div>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="edit-goal-desc" className="form-label">Description</label>
            <textarea
              id="edit-goal-desc"
              className="form-input"
              rows={2}
              value={editDescription}
              onChange={e => setEditDescription(e.target.value)}
            />
          </div>

          {editIsNumeric && (
            <div className="grid-2" style={{ gap: 'var(--space-4)' }}>
              <div className="form-group">
                <label htmlFor="edit-goal-metric" className="form-label">Target Metric</label>
                <input id="edit-goal-metric" className="form-input" value={editMetric} onChange={e => setEditMetric(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="edit-goal-unit" className="form-label">Unit</label>
                <input id="edit-goal-unit" className="form-input" value={editUnit} onChange={e => setEditUnit(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="edit-goal-baseline" className="form-label">Baseline Value</label>
                <input id="edit-goal-baseline" type="number" step="any" min="0" className="form-input" value={editBaseline} onChange={e => setEditBaseline(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="edit-goal-target" className="form-label">Target Value</label>
                <input id="edit-goal-target" type="number" step="any" min="0" className="form-input" value={editTarget} onChange={e => setEditTarget(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="edit-goal-direction" className="form-label">Improvement Direction</label>
                <select
                  id="edit-goal-direction"
                  className="form-input"
                  value={editDirection}
                  onChange={e => setEditDirection(e.target.value as ImprovementDirection)}
                >
                  <option value="higher_is_better">Higher is better</option>
                  <option value="lower_is_better">Lower is better</option>
                </select>
              </div>
            </div>
          )}

          <div className="grid-2" style={{ gap: 'var(--space-4)' }}>
            <div className="form-group">
              <label htmlFor="edit-goal-start" className="form-label">Start Date</label>
              <input id="edit-goal-start" type="date" className="form-input" value={editStartDate} onChange={e => setEditStartDate(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="edit-goal-deadline" className="form-label">Target Date</label>
              <input id="edit-goal-deadline" type="date" className="form-input" value={editTargetDate} onChange={e => setEditTargetDate(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="edit-goal-rstart" className="form-label">Range Start</label>
              <input id="edit-goal-rstart" type="date" className="form-input" value={editRangeStart} onChange={e => setEditRangeStart(e.target.value)} />
            </div>
            <div className="form-group">
              <label htmlFor="edit-goal-rend" className="form-label">Range End</label>
              <input id="edit-goal-rend" type="date" className="form-input" value={editRangeEnd} onChange={e => setEditRangeEnd(e.target.value)} />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="edit-goal-notes" className="form-label">Notes</label>
            <textarea id="edit-goal-notes" className="form-input" rows={2} value={editNotes} onChange={e => setEditNotes(e.target.value)} />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowEdit(false)}>Cancel</button>
            <button type="submit" disabled={isPending} className="btn btn-primary btn-sm">
              {isPending ? 'Saving...' : 'Save Goal Changes'}
            </button>
          </div>
        </form>
      )}

      {/* Metrics Summary */}
      <div className="goals-metric-grid">
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">Starting Value</div>
          <div className="metric-value mono-num">
            {gIsNumeric ? (g.baselineValue != null ? String(g.baselineValue) : '—') : 'Qualitative'}
          </div>
          <div className="text-xs text-tertiary">
            {gIsNumeric ? (g.baselineValue != null ? labelForUnit(g.unit) || 'baseline' : 'Not recorded') : 'Milestone-based'}
          </div>
        </div>
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">Current Value</div>
          <div className="metric-value mono-num">
            {gIsNumeric
              ? g.currentValue != null
                ? String(g.currentValue)
                : '—'
              : `${gHistory.length}`}
          </div>
          <div className="text-xs text-tertiary">
            {gIsNumeric
              ? g.currentValue != null
                ? `${labelForUnit(g.unit)} (n=${g.verifiedSampleCount})`
                : 'Awaiting measurements'
              : 'milestone check-in(s)'}
          </div>
        </div>
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">Target Value</div>
          <div className="metric-value mono-num">
            {gIsNumeric && g.targetValue != null ? String(g.targetValue) : 'Milestone'}
          </div>
          <div className="text-xs text-tertiary">
            {gIsNumeric && g.targetValue != null ? labelForUnit(g.unit) || labelForCode(g.targetMetric) || 'target' : 'Qualitative checkpoint'}
          </div>
        </div>
        <div className="card" style={{ padding: 'var(--space-4)' }}>
          <div className="metric-label">Remaining / Progress</div>
          <div className="metric-value mono-num">
            {g.measurableBasis && g.progressPercent != null ? `${g.progressPercent}%` : 'No % basis'}
          </div>
          <div className="text-xs text-tertiary">
            {g.remainingDifference != null
              ? `Remaining diff: ${g.remainingDifference >= 0 ? `+${g.remainingDifference}` : g.remainingDifference} ${labelForUnit(g.unit)}`
              : g.performanceChanges.directionLabel}
          </div>
        </div>
      </div>

      {/* Main Two-Column Detail Grid */}
      <div className="goal-detail-layout">
        {/* Left Column: Chart + Progress History + Log Check-in */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          {/* Trend Chart */}
          <div className="card" style={{ padding: 'var(--space-5)' }}>
            <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
              <h2 className="card-title">Progress Trend Over Time</h2>
              <span className="badge badge-gray">
                {g.progressOverTime.length} verified observation(s)
              </span>
            </div>
            {g.progressOverTime.length >= 2 ? (
              <div>
                <Sparkline
                  data={g.progressOverTime.map(p => ({ value: p.value, label: p.label }))}
                  baseline={g.targetValue ?? g.baselineValue ?? undefined}
                  height={92}
                  valuePrefix={`${labelForCode(g.targetMetric)}: `}
                  decimals={1}
                  ariaLabel={`${g.title} progress trend`}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '8px', fontSize: '11px', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                  <span>First: {g.progressOverTime[0].date} ({g.progressOverTime[0].value})</span>
                  <span>Latest: {g.progressOverTime[g.progressOverTime.length - 1].date} ({g.progressOverTime[g.progressOverTime.length - 1].value})</span>
                </div>
              </div>
            ) : (
              <div style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                At least 2 verified observations are needed to plot a trend curve. ELEVN does not interpolate or fabricate missing intermediate points.
              </div>
            )}
          </div>

          {/* Log Manual Progress Entry */}
          <form onSubmit={handleLogProgress} className="card" style={{ padding: 'var(--space-5)' }}>
            <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
              <h2 className="card-title">Log Progress Entry / Check-In</h2>
              <span className="text-xs text-tertiary">Immutable audit trail</span>
            </div>
            <div className="grid-2" style={{ gap: 'var(--space-3)' }}>
              <div className="form-group">
                <label htmlFor="log-date" className="form-label form-label-required">Date</label>
                <input id="log-date" type="date" className="form-input" required value={logDate} onChange={e => setLogDate(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="log-type" className="form-label">Entry Type</label>
                <select
                  id="log-type"
                  className="form-input"
                  value={logType}
                  onChange={e => setLogType(e.target.value as 'manual' | 'milestone' | 'status_note')}
                >
                  <option value="manual">Measured Value</option>
                  <option value="milestone">Qualitative Milestone</option>
                  <option value="status_note">Coaching / Status Note</option>
                </select>
              </div>
              {g.isNumeric && logType === 'manual' && (
                <div className="form-group">
                  <label htmlFor="log-val" className="form-label">Measured Value ({labelForUnit(g.unit) || 'unit'})</label>
                  <input
                    id="log-val"
                    type="number"
                    step="any"
                    min="0"
                    className="form-input"
                    placeholder="e.g., 132.5"
                    value={logValue}
                    onChange={e => setLogValue(e.target.value)}
                  />
                </div>
              )}
              <div className="form-group">
                <label htmlFor="log-source" className="form-label">Data Source Label (optional)</label>
                <input
                  id="log-source"
                  type="text"
                  className="form-input"
                  placeholder="e.g., Club net timing sheet"
                  value={logSource}
                  onChange={e => setLogSource(e.target.value)}
                />
              </div>
            </div>
            <div className="form-group">
              <label htmlFor="log-note" className="form-label">Progress Note / Observation</label>
              <textarea
                id="log-note"
                className="form-input"
                rows={2}
                placeholder="What changed, context notes, or milestone reached..."
                value={logNote}
                onChange={e => setLogNote(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" disabled={isPending} className="btn btn-primary btn-sm">
                {isPending ? 'Recording...' : 'Record Progress Entry'}
              </button>
            </div>
          </form>

          {/* Immutable Progress History Timeline */}
          <div className="card" style={{ padding: 'var(--space-5)' }}>
            <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
              <h2 className="card-title">Progress History Timeline ({gHistory.length})</h2>
            </div>
            {gHistory.length === 0 ? (
              <div className="text-sm text-secondary">
                No progress entries or verified observations logged yet since {g.startDate}.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {gHistory.map(entry => (
                  <div key={entry.id} className="goal-history-item">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '4px' }}>
                        <span className="badge badge-gray" style={{ fontFamily: 'var(--font-mono)' }}>
                          {entry.recordedDate}
                        </span>
                        <span className="badge badge-purple">{entry.entryType.replace('_', ' ')}</span>
                        <span className="text-xs text-tertiary">{entry.dataSourceLabel}</span>
                      </div>
                      {entry.note && (
                        <div className="text-sm text-primary" style={{ lineHeight: 1.45 }}>
                          {entry.note}
                        </div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
                      {entry.value != null && (
                        <div style={{ fontWeight: 700, fontSize: '14px' }}>
                          {entry.value} {labelForUnit(entry.unit)}
                        </div>
                      )}
                      {entry.progressPercent != null && (
                        <div className="text-xs text-tertiary">{entry.progressPercent}%</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Diagnostics, Lifecycle Status, Linked Training & Linked Matches */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
          {/* Intelligence Diagnostics */}
          <div className="card" style={{ padding: 'var(--space-5)' }}>
            <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
              <h2 className="card-title">ELEVN Intelligence Diagnostics</h2>
            </div>
            {gDiagnostics.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' }}>
                {gDiagnostics.map(diag => (
                  <div
                    key={diag.code}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '6px',
                      background: 'var(--surface-base)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: '12px', marginBottom: '2px' }}>{diag.label}</div>
                    <div className="text-xs text-secondary">{humanizeCodes(diag.summary)}</div>
                  </div>
                ))}
              </div>
            )}
            <div className="text-sm" style={{ fontWeight: 500, lineHeight: 1.5, marginBottom: '10px' }}>
              {g.suggestedAdjustment}
            </div>
            {g.notes && (
              <div style={{ padding: '10px 12px', background: 'var(--surface-overlay)', borderRadius: '6px', fontSize: '12px', marginBottom: '10px' }}>
                <div className="metric-label" style={{ marginBottom: '4px' }}>Goal Notes</div>
                <div>{g.notes}</div>
              </div>
            )}
            <div className="text-xs text-tertiary" style={{ lineHeight: 1.45 }}>
              {g.relevantEvidence.limitations.join(' ')}
            </div>
          </div>

          {/* Goal Lifecycle Controls */}
          <div className="card" style={{ padding: 'var(--space-5)' }}>
            <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
              <h2 className="card-title">Goal Completion &amp; Lifecycle</h2>
            </div>
            <p className="text-xs text-secondary" style={{ marginBottom: '12px' }}>
              {humanizeCodes(g.achievementCheck.reason)}
            </p>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {g.goalStatus !== 'achieved' && (
                <button
                  type="button"
                  disabled={isPending}
                  className="btn btn-primary btn-sm"
                  onClick={() => handleStatusUpdate('achieved')}
                >
                  Mark Completed
                </button>
              )}
              {g.goalStatus !== 'active' && (
                <button
                  type="button"
                  disabled={isPending}
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleStatusUpdate('active')}
                >
                  Reactivate
                </button>
              )}
              {g.goalStatus === 'active' && (
                <button
                  type="button"
                  disabled={isPending}
                  className="btn btn-ghost btn-sm"
                  onClick={() => handleStatusUpdate('paused')}
                >
                  Pause
                </button>
              )}
              {g.goalStatus !== 'abandoned' && (
                <button
                  type="button"
                  disabled={isPending}
                  className="btn btn-ghost btn-sm"
                  onClick={() => setPendingAbandon(true)}
                >
                  Abandon
                </button>
              )}
            </div>
          </div>

          {/* Linked Training Sessions */}
          <div className="card" style={{ padding: 'var(--space-5)' }}>
            <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
              <h2 className="card-title">Connected Training ({g.trainingCompleted.sessionsCount})</h2>
              <Link
                href={withReturnTo(`/training/new?goalId=${encodeURIComponent(g.id)}`, selfPath)}
                className="btn btn-secondary btn-sm"
              >
                + Log Linked Session
              </Link>
            </div>
            {unlinkedSessions.length > 0 && (
              <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
                <select
                  aria-label="Link existing training session"
                  className="form-input"
                  style={{ flex: '1 1 180px' }}
                  value={selectedSessionId}
                  onChange={e => setSelectedSessionId(e.target.value)}
                >
                  <option value="">Attach an existing training session...</option>
                  {unlinkedSessions.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.date} · {s.activityType} ({s.durationMinutes} min)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedSessionId || isPending}
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleToggleLink('session', selectedSessionId, 'link')}
                >
                  Link Session
                </button>
              </div>
            )}
            {g.trainingCompleted.recentSessions.length === 0 ? (
              <div className="text-xs text-secondary">No aligned or explicitly linked training sessions yet.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {g.trainingCompleted.recentSessions.map(s => (
                  <div
                    key={s.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      background: 'var(--surface-base)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: '12px',
                    }}
                  >
                    <div>
                      <Link
                        href={withReturnTo(`/training/${s.id}/edit`, selfPath)}
                        style={{ color: 'var(--text-primary)', fontWeight: 600 }}
                      >
                        {s.date} · {s.activityType}
                      </Link>
                      <div className="text-xs text-tertiary">
                        {s.durationMinutes} min{s.rpe != null ? ` · RPE ${s.rpe}` : ''} · {s.explicitlyLinked ? 'Explicit link' : 'Auto domain match'}
                      </div>
                    </div>
                    {s.explicitlyLinked && (
                      <button
                        type="button"
                        disabled={isPending}
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleToggleLink('session', s.id, 'unlink')}
                      >
                        Unlink
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Linked Matches */}
          <div className="card" style={{ padding: 'var(--space-5)' }}>
            <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
              <h2 className="card-title">Connected Matches ({gRelatedMatches.totalCount})</h2>
            </div>
            {unlinkedMatches.length > 0 && (
              <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap' }}>
                <select
                  aria-label="Link existing match"
                  className="form-input"
                  style={{ flex: '1 1 180px' }}
                  value={selectedMatchId}
                  onChange={e => setSelectedMatchId(e.target.value)}
                >
                  <option value="">Attach an existing match...</option>
                  {unlinkedMatches.map(m => (
                    <option key={m.id} value={m.id}>
                      {m.date} · vs {m.opponent || 'Opponent'} ({labelForCode(m.format) || 'Match'})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!selectedMatchId || isPending}
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleToggleLink('match', selectedMatchId, 'link')}
                >
                  Link Match
                </button>
              </div>
            )}
            {gRelatedMatches.recentMatches.length === 0 ? (
              <div className="text-xs text-secondary">No compatible or explicitly linked matches found in window.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {gRelatedMatches.recentMatches.map(m => (
                  <div
                    key={m.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      background: 'var(--surface-base)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: '12px',
                    }}
                  >
                    <div>
                      <Link
                        href={withReturnTo(`/matches/${m.id}`, selfPath)}
                        style={{ color: 'var(--text-primary)', fontWeight: 600 }}
                      >
                        {m.date} · vs {m.opponent || 'Opponent'}
                      </Link>
                      <div className="text-xs text-tertiary">
                        {labelForCode(m.format) || 'Match'}{m.result ? ` · ${m.result}` : ''} · {m.explicitlyLinked ? 'Explicit link' : 'Context match'}
                      </div>
                    </div>
                    {m.explicitlyLinked && (
                      <button
                        type="button"
                        disabled={isPending}
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleToggleLink('match', m.id, 'unlink')}
                      >
                        Unlink
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={pendingAbandon}
        title="Abandon development goal?"
        description={`Mark "${g.title}" as abandoned? Existing progress history stays intact and you can reactivate it later.`}
        confirmLabel="Abandon Goal"
        cancelLabel="Keep Active"
        confirmTone="danger"
        busy={isPending}
        onCancel={() => setPendingAbandon(false)}
        onConfirm={() => {
          setPendingAbandon(false);
          handleStatusUpdate('abandoned');
        }}
      />
    </div>
  );
}
