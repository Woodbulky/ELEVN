'use client';

import { humanizeCodes, labelForUnit } from '@/lib/display-labels';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import type {
  LongitudinalAthleteState,
  LongitudinalSnapshotSummary,
  LongitudinalTimescaleId,
  LongitudinalTrendClassification,
} from '@/services/longitudinal/types';

type PanelTab = 'overview' | 'trajectories' | 'strengths_goals' | 'phases_pbs' | 'coverage';

const TIMESCALE_LABELS: Array<{ id: LongitudinalTimescaleId; short: string }> = [
  { id: '7d', short: '7D' },
  { id: '14d', short: '14D' },
  { id: '28d', short: '28D' },
  { id: '30d', short: '30D' },
  { id: '90d', short: '90D' },
  { id: '6m', short: '6M' },
  { id: '12m', short: '12M' },
  { id: 'all', short: 'All' },
];

function trendBadgeClass(trend: LongitudinalTrendClassification): string {
  switch (trend) {
    case 'improving':
      return 'badge-green';
    case 'declining':
      return 'badge-red';
    case 'relatively_stable':
      return 'badge-blue';
    case 'highly_variable':
      return 'badge-yellow';
    default:
      return 'badge-gray';
  }
}

function formatTrendLabel(trend: LongitudinalTrendClassification): string {
  return trend.replaceAll('_', ' ');
}

function formatCapabilityLabel(cap: string): string {
  return cap.replaceAll('_', ' ');
}

export function AthleteDevelopmentPanel({
  initialState,
  initialSnapshots,
}: {
  initialState: LongitudinalAthleteState;
  initialSnapshots: LongitudinalSnapshotSummary[];
}) {
  const [state, setState] = useState<LongitudinalAthleteState>(initialState);
  const [snapshots, setSnapshots] = useState<LongitudinalSnapshotSummary[]>(initialSnapshots);
  const [activeTab, setActiveTab] = useState<PanelTab>('overview');
  const [selectedTimescale, setSelectedTimescale] = useState<LongitudinalTimescaleId>(
    initialState.activeTimescale || '90d'
  );
  const [phaseNotes, setPhaseNotes] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const p of initialState.developmentPhases) {
      map[p.id] = p.athleteContextNote ?? '';
    }
    return map;
  });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const activeWindow = state.timescales[selectedTimescale] ?? state.timescales['90d'];

  function handleSelectTimescale(scale: LongitudinalTimescaleId) {
    setSelectedTimescale(scale);
    setStatusMessage(null);
    setErrorMessage(null);
  }

  function handleLoadSnapshotMode(effectiveAt: string, mode: 'as_known_snapshot' | 'retrospective') {
    setErrorMessage(null);
    setStatusMessage(null);
    startTransition(async () => {
      try {
        const res = await fetch(
          `/api/longitudinal?effectiveAt=${encodeURIComponent(effectiveAt)}&timescale=${encodeURIComponent(
            selectedTimescale
          )}&mode=${mode}`,
          { cache: 'no-store' }
        );
        const data = (await res.json()) as {
          success?: boolean;
          state?: LongitudinalAthleteState;
          snapshots?: LongitudinalSnapshotSummary[];
          error?: string;
        };
        if (!res.ok || !data.success || !data.state) {
          setErrorMessage(data.error || 'Could not load requested historical state.');
          return;
        }
        setState(data.state);
        if (data.snapshots) setSnapshots(data.snapshots);
        setStatusMessage(
          `Loaded ${
            mode === 'as_known_snapshot' ? 'as-known historical snapshot' : 'retrospective reconstruction'
          } at ${effectiveAt}.`
        );
      } catch {
        setErrorMessage('Network error loading historical athlete state.');
      }
    });
  }

  function handleCaptureSnapshot() {
    setErrorMessage(null);
    setStatusMessage(null);
    startTransition(async () => {
      try {
        const res = await fetch('/api/longitudinal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'snapshot', force: true, reason: 'athlete_development_review' }),
        });
        const data = (await res.json()) as {
          success?: boolean;
          snapshots?: LongitudinalSnapshotSummary[];
          error?: string;
        };
        if (!res.ok || !data.success) {
          setErrorMessage(data.error || 'Failed to capture longitudinal snapshot.');
          return;
        }
        if (data.snapshots) setSnapshots(data.snapshots);
        setStatusMessage(`Captured as-known snapshot as of ${state.effectiveAt}.`);
      } catch {
        setErrorMessage('Network error capturing snapshot.');
      }
    });
  }

  function handleSavePhaseNote(phaseId: string) {
    const note = phaseNotes[phaseId] ?? '';
    setErrorMessage(null);
    setStatusMessage(null);
    startTransition(async () => {
      try {
        const res = await fetch('/api/longitudinal', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'phase_note', phaseId, note }),
        });
        const data = (await res.json()) as {
          success?: boolean;
          state?: LongitudinalAthleteState;
          error?: string;
        };
        if (!res.ok || !data.success || !data.state) {
          setErrorMessage(data.error || 'Failed to save phase context note.');
          return;
        }
        setState(data.state);
        setStatusMessage('Saved athlete context note for development phase.');
      } catch {
        setErrorMessage('Network error saving phase context note.');
      }
    });
  }

  return (
    <section
      id="athlete-development"
      aria-labelledby="athlete-development-heading"
      style={{ marginTop: 'var(--space-8)', paddingTop: 'var(--space-6)', borderTop: '1px solid var(--border-subtle)', scrollMarginTop: '84px' }}
    >
      <div className="card-header" style={{ alignItems: 'flex-start', marginBottom: 'var(--space-4)' }}>
        <div style={{ minWidth: 0, flex: '1 1 280px' }}>
          <div className="page-header-eyebrow">
            Longitudinal Athlete Model · {state.dataClass} · {state.reconstructionMode.replaceAll('_', ' ')} ({state.effectiveAt})
          </div>
          <h2 id="athlete-development-heading" style={{ fontSize: 'var(--text-xl)', fontWeight: 800, color: 'var(--text-primary)' }}>
            Athlete Development &amp; Trajectory Intelligence
          </h2>
          <p className="page-subtitle" style={{ marginTop: 'var(--space-1)' }}>
            Evidence-backed longitudinal tracking across independent dimensions — never reduced to synthetic overall athlete scores, career forecasts, or causal claims.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
          <Link href="/performance?view=relationships" className="btn btn-secondary btn-sm">
            Relationship Explorer
          </Link>
          <Link href="/performance?view=reports&range=90" className="btn btn-secondary btn-sm">
            Quarterly Report (90d)
          </Link>
          <Link href="/timeline" className="btn btn-secondary btn-sm">
            Unified Timeline
          </Link>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleCaptureSnapshot}
            disabled={isPending}
          >
            {isPending ? 'Updating…' : 'Capture Snapshot'}
          </button>
        </div>
      </div>

      {statusMessage && (
        <div
          role="status"
          className="card"
          style={{
            padding: 'var(--space-3) var(--space-4)',
            marginBottom: 'var(--space-4)',
            borderColor: 'var(--color-success)',
            background: 'var(--color-success-soft)',
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
          }}
        >
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div
          role="alert"
          className="card"
          style={{
            padding: 'var(--space-3) var(--space-4)',
            marginBottom: 'var(--space-4)',
            borderColor: 'var(--color-danger)',
            background: 'var(--color-danger-soft)',
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
          }}
        >
          {errorMessage}
        </div>
      )}

      {/* Multi-timescale Selector & Coverage Bar */}
      <div className="card" style={{ marginBottom: 'var(--space-5)' }}>
        <div className="card-header" style={{ marginBottom: 'var(--space-3)' }}>
          <div>
            <div className="card-title">Multi-Timescale Observation Window</div>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 2 }}>
              {activeWindow.label}: {activeWindow.startDate} to {activeWindow.endDate} ({activeWindow.calendarDays} days)
            </div>
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-1)', flexWrap: 'wrap' }} role="group" aria-label="Select timescale window">
            {TIMESCALE_LABELS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`btn btn-sm ${selectedTimescale === item.id ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => handleSelectTimescale(item.id)}
                aria-pressed={selectedTimescale === item.id}
              >
                {item.short}
              </button>
            ))}
          </div>
        </div>

        <div className="stat-grid" style={{ gap: 'var(--space-3)' }}>
          <div className="stat-card" style={{ padding: 'var(--space-3)' }}>
            <div className="card-title">Matches</div>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 800, color: 'var(--text-primary)' }}>
              {activeWindow.contributingMatches}
            </div>
            <div className="card-subtitle">
              {activeWindow.dominantContextLabel || 'No match context in window'}
            </div>
          </div>
          <div className="stat-card" style={{ padding: 'var(--space-3)' }}>
            <div className="card-title">Training Sessions</div>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 800, color: 'var(--text-primary)' }}>
              {activeWindow.contributingTrainingSessions}
            </div>
            <div className="card-subtitle">
              {activeWindow.summaryMetrics.trainingDurationMinutes} min · Load {activeWindow.summaryMetrics.trainingLoadAU ?? '—'} AU
            </div>
          </div>
          <div className="stat-card" style={{ padding: 'var(--space-3)' }}>
            <div className="card-title">Recovery &amp; Sleep</div>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 800, color: 'var(--text-primary)' }}>
              {activeWindow.contributingSleepLogs} / {activeWindow.contributingRecoveryLogs}
            </div>
            <div className="card-subtitle">
              Mean sleep {activeWindow.summaryMetrics.meanSleepHours != null ? `${activeWindow.summaryMetrics.meanSleepHours}h` : '—'}
            </div>
          </div>
          <div className="stat-card" style={{ padding: 'var(--space-3)' }}>
            <div className="card-title">Nutrition Logs</div>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 800, color: 'var(--text-primary)' }}>
              {activeWindow.contributingNutritionLogs}
            </div>
            <div className="card-subtitle">{activeWindow.dataCoverageNote}</div>
          </div>
        </div>

        {activeWindow.missingDataLimitations.length > 0 && (
          <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            <strong>Window Limitations:</strong> {activeWindow.missingDataLimitations.join(' · ')}
          </div>
        )}
      </div>

      {/* Navigation Tabs */}
      <div className="tabs" role="tablist" aria-label="Longitudinal Athlete Model Sections">
        {[
          { id: 'overview', label: 'Identity & Trajectories' },
          { id: 'trajectories', label: 'Metrics & Baseline Evolution' },
          { id: 'strengths_goals', label: 'Strengths & Goal Alignment' },
          { id: 'phases_pbs', label: 'Phases & Personal Bests' },
          { id: 'coverage', label: 'Coverage & Snapshots' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={activeTab === t.id}
            className={`tab ${activeTab === t.id ? 'tab-active' : ''}`}
            onClick={() => setActiveTab(t.id as PanelTab)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: Overview — Identity, Role Evolution, Dimension Trajectories */}
      {activeTab === 'overview' && (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Dimension A · Athlete Identity &amp; Role Context</div>
                <div style={{ fontSize: 'var(--text-md)', fontWeight: 700, marginTop: 4 }}>
                  Declared: {state.roleEvolution.declared.playingRole || 'Not specified'}
                </div>
              </div>
              {state.roleEvolution.roleTransitionObserved && (
                <span className="badge badge-yellow">Role / Activity Shift Observed</span>
              )}
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: 'var(--space-3)',
                fontSize: 'var(--text-xs)',
                color: 'var(--text-secondary)',
              }}
            >
              <div className="card" style={{ padding: 'var(--space-3)' }}>
                <div className="card-title" style={{ marginBottom: 6 }}>Athlete-Declared Profile</div>
                <p><strong>Batting Style:</strong> {state.roleEvolution.declared.battingStyle || 'Not set'}</p>
                <p><strong>Bowling Style:</strong> {state.roleEvolution.declared.bowlingStyle || 'Not set'}</p>
                <p><strong>Preferred Position:</strong> {state.roleEvolution.declared.preferredBattingPosition || 'Not set'}</p>
                <p><strong>Priorities:</strong> {state.roleEvolution.declared.developmentPriorities.join(', ') || 'None specified'}</p>
              </div>
              <div className="card" style={{ padding: 'var(--space-3)' }}>
                <div className="card-title" style={{ marginBottom: 6 }}>Analytically Inferred Participation</div>
                <p>{state.roleEvolution.inferredParticipationSummary}</p>
                {state.identity.dominantCricketContextLabel && (
                  <p style={{ marginTop: 6 }}>
                    <strong>Dominant Context:</strong> {state.identity.dominantCricketContextLabel} ({state.identity.activeContextsCount} active context(s))
                  </p>
                )}
                {state.roleEvolution.roleTransitionNote && (
                  <p style={{ marginTop: 6, color: 'var(--text-primary)', fontWeight: 600 }}>
                    {state.roleEvolution.roleTransitionNote}
                  </p>
                )}
              </div>
            </div>
            {state.roleEvolution.incompatibleContextWarnings.length > 0 && (
              <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-xs)', color: 'var(--color-warning)' }}>
                <strong>Context Separation Notice:</strong> {state.roleEvolution.incompatibleContextWarnings.join(' · ')}
              </div>
            )}
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 'var(--space-4)',
            }}
          >
            {state.trajectories.map((traj) => (
              <div key={traj.dimension} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div className="card-title">{traj.label}</div>
                  <span className={`badge ${trendBadgeClass(traj.trend)}`}>{formatTrendLabel(traj.trend)}</span>
                </div>
                <div style={{ fontSize: 'var(--text-sm)', fontWeight: 700, color: 'var(--text-primary)' }}>
                  {traj.currentState}
                </div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  <strong>Start:</strong> {traj.startingPoint}
                </div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  <strong>Consistency:</strong> {traj.consistencyNote}
                </div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  <strong>Baseline:</strong> {traj.baselineShiftNote}
                </div>
                {traj.personalBestNote !== 'None eligible' && (
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-brand)', fontWeight: 600 }}>
                    PB: {traj.personalBestNote}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: Metrics, Consistency & Baseline Evolution */}
      {activeTab === 'trajectories' && (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div className="card">
            <div className="card-header">
              <div className="card-title">Cricket &amp; Physical Longitudinal Metric Snapshots (Context-Isolated)</div>
            </div>
            {[...state.cricketMetrics, ...state.physicalMetrics].length === 0 ? (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                No longitudinal metrics recorded yet through {state.effectiveAt}.
              </p>
            ) : (
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Metric &amp; Context</th>
                      <th>Latest</th>
                      <th>Baseline</th>
                      <th>Change</th>
                      <th>Consistency (SD / MAD / IQR)</th>
                      <th>Trend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...state.cricketMetrics, ...state.physicalMetrics].map((m) => (
                      <tr key={m.metricId}>
                        <td>
                          <strong>{m.label}</strong>
                          <small style={{ display: 'block', color: 'var(--text-tertiary)' }}>
                            {m.contextLabel} · n={m.observationCount}
                          </small>
                        </td>
                        <td>{m.currentValue != null ? `${m.currentValue} ${labelForUnit(m.unit)}` : '—'}</td>
                        <td>{m.baselineValue != null ? `${m.baselineValue} ${labelForUnit(m.unit)}` : '—'}</td>
                        <td>
                          {m.absoluteChange != null
                            ? `${m.absoluteChange > 0 ? '+' : ''}${m.absoluteChange} (${
                                m.relativeChangePct != null ? `${m.relativeChangePct}%` : '—'
                              })`
                            : '—'}
                        </td>
                        <td style={{ fontSize: 'var(--text-xs)' }}>
                          SD {m.consistency.stdDev ?? '—'} · MAD {m.consistency.mad ?? '—'} · IQR {m.consistency.iqr ?? '—'}
                          <small style={{ display: 'block', color: 'var(--text-tertiary)' }}>
                            {m.consistency.consistencyChange.replaceAll('_', ' ')}
                          </small>
                        </td>
                        <td>
                          <span className={`badge ${trendBadgeClass(m.trend)}`}>{formatTrendLabel(m.trend)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">Personal Baseline Evolution Across Time Epochs</div>
            </div>
            {state.baselineEvolution.length === 0 ? (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                Requires at least 6 context-compatible observations across chronological periods to compute historical baseline shifts.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
                {state.baselineEvolution.map((evo) => (
                  <div key={evo.metricId} className="card" style={{ padding: 'var(--space-3)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <strong>{evo.label}</strong> ({evo.contextLabel})
                      </div>
                      <span className={`badge ${evo.meaningfulShift ? 'badge-green' : 'badge-gray'}`}>
                        {evo.meaningfulShift ? 'Meaningful Baseline Shift' : 'No Significant Shift'}
                      </span>
                    </div>
                    <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 4 }}>
                      {evo.shiftSummary} · Method: {evo.calculationMethod}
                    </p>
                    <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 8 }}>
                      {evo.periods.map((p) => (
                        <div
                          key={p.periodLabel}
                          style={{
                            padding: '6px 10px',
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 'var(--radius-sm)',
                            fontSize: 'var(--text-xs)',
                            background: 'var(--surface-base)',
                          }}
                        >
                          <div style={{ fontWeight: 700 }}>{p.periodLabel} (n={p.sampleSize})</div>
                          <div>
                            Mean {p.mean ?? '—'} · Median {p.median ?? '—'} · EWMA {p.ewma ?? '—'} {labelForUnit(evo.unit)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Strengths, Opportunities, Training Profile & Goal Alignment */}
      {activeTab === 'strengths_goals' && (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 'var(--space-4)' }}>
            <div className="card">
              <div className="card-header">
                <div className="card-title">Demonstrated Strengths (Personal History)</div>
              </div>
              {state.strengths.length === 0 ? (
                <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  No strength finding meets minimum evidence thresholds yet.
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
                  {state.strengths.map((s) => (
                    <div key={s.id} style={{ borderBottom: '1px solid var(--border-subtle)', paddingBottom: 'var(--space-2)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ fontSize: 'var(--text-sm)' }}>{s.title}</strong>
                        <span className={`badge badge-confidence-${s.confidence}`}>{s.confidence}</span>
                      </div>
                      <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 4 }}>{humanizeCodes(s.observation)}</p>
                      <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                        {humanizeCodes(s.supportingEvidence)} · {s.contextLabel} (n={s.sampleSize})
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <div className="card-header">
                <div className="card-title">Development Opportunities</div>
              </div>
              {state.developmentOpportunities.length === 0 ? (
                <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  No persistent declining metrics or training misalignments detected.
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
                  {state.developmentOpportunities.map((o) => (
                    <div key={o.id} style={{ borderBottom: '1px solid var(--border-subtle)', paddingBottom: 'var(--space-2)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ fontSize: 'var(--text-sm)' }}>{o.title}</strong>
                        <span className={`badge badge-confidence-${o.confidence}`}>{o.confidence}</span>
                      </div>
                      <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 4 }}>{humanizeCodes(o.observation)}</p>
                      <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                        {humanizeCodes(o.supportingEvidence)} · {o.contextLabel} (n={o.sampleSize})
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <div className="card-title">Goal Alignment Intelligence (Athlete Review Required — Never Auto-Modified)</div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 2 }}>
                  {state.goalsSummary.priorityAlignmentOverview}
                </div>
              </div>
            </div>
            {state.goalsSummary.alignment.length === 0 ? (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                No development goals registered yet.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
                {state.goalsSummary.alignment.map((g) => (
                  <div key={g.goalId} className="card" style={{ padding: 'var(--space-3)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <Link href={`/goals/${g.goalId}`} style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                          {g.title}
                        </Link>
                        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
                          {g.categoryLabel} · Current {g.currentValue ?? '—'} vs Target {g.targetValue ?? '—'} {labelForUnit(g.unit)}
                        </div>
                      </div>
                      <span
                        className={`badge ${
                          g.alignmentStatus === 'aligned' || g.alignmentStatus === 'achieved'
                            ? 'badge-green'
                            : g.alignmentStatus === 'under_allocated'
                              ? 'badge-yellow'
                              : 'badge-gray'
                        }`}
                      >
                        {g.alignmentStatus.replaceAll('_', ' ')}
                      </span>
                    </div>
                    <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 6 }}>
                      {g.alignmentObservation} ({g.alignedTrainingSessions} aligned session(s), {g.alignedTrainingMinutes} min
                      {g.shareOfRecentSessionsPct != null ? `, ${g.shareOfRecentSessionsPct}% of recent sessions` : ''}).
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">Training Distribution &amp; Recovery Completeness ({state.skillAndTrainingProfile.windowLabel})</div>
            </div>
            <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginBottom: 'var(--space-3)' }}>
              {state.skillAndTrainingProfile.priorityEvolutionNote} · {state.skillAndTrainingProfile.consistencyNote}
            </p>
            {state.skillAndTrainingProfile.skillDistribution.length > 0 && (
              <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
                {state.skillAndTrainingProfile.skillDistribution.slice(0, 6).map((s) => (
                  <div key={s.activityType} style={{ fontSize: 'var(--text-xs)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                      <span>{s.activityType.replaceAll('_', ' ')}</span>
                      <span>
                        {s.sessions} sess · {s.durationMinutes} min ({s.sharePct}%)
                      </span>
                    </div>
                    <div style={{ height: 6, background: 'var(--surface-overlay)', borderRadius: 4, overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${Math.min(100, Math.max(2, s.sharePct))}%`,
                          height: '100%',
                          background: 'var(--brand-primary)',
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
              Sleep completeness: {state.recoveryAndNutritionProfile.sleep.loggingCompletenessPct}% ({state.recoveryAndNutritionProfile.sleep.loggedNights} nights) · Recovery completeness: {state.recoveryAndNutritionProfile.recovery.loggingCompletenessPct}% · Nutrition completeness: {state.recoveryAndNutritionProfile.nutrition.loggingCompletenessPct}% (missing logs never treated as zero intake).
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Development Phases & Personal Bests */}
      {activeTab === 'phases_pbs' && (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div className="card">
            <div className="card-header">
              <div className="card-title">Eligible Personal Bests &amp; Verified Milestones</div>
            </div>
            {state.personalBests.length === 0 ? (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                No personal best meets minimum contextual workload thresholds yet (e.g., bowling economy requires &gt;= 2.0 overs; batting strike rate requires &gt;= 15 balls faced).
              </p>
            ) : (
              <div className="stat-grid" style={{ gap: 'var(--space-3)' }}>
                {state.personalBests.map((pb) => (
                  <div key={pb.id} className="stat-card" style={{ padding: 'var(--space-3)' }}>
                    <div className="card-title">{pb.label}</div>
                    <div style={{ fontSize: 'var(--text-lg)', fontWeight: 800, color: 'var(--text-primary)', marginTop: 4 }}>
                      {pb.formattedValue}
                    </div>
                    <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 2 }}>
                      {pb.date} · {pb.contextLabel}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: 4 }}>
                      Eligibility: {pb.eligibilityRule}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">Detected Development Phases &amp; Athlete Context Notes</div>
            </div>
            <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
              {state.developmentPhases.map((phase) => (
                <div key={phase.id} className="card" style={{ padding: 'var(--space-3)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <strong>{phase.label}</strong> ({phase.startDate} to {phase.endDate})
                    </div>
                    <span className="badge badge-blue">{phase.phaseType.replaceAll('_', ' ')}</span>
                  </div>
                  <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 4 }}>{humanizeCodes(phase.summary)}</p>
                  <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: 2 }}>
                    Evidence basis: {phase.evidenceBasis}
                  </p>
                  <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-2)', flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      className="form-input"
                      aria-label={`Context note for ${phase.label}`}
                      placeholder="Optional athlete context note (e.g., exam block, tournament prep)..."
                      value={phaseNotes[phase.id] ?? ''}
                      onChange={(e) => setPhaseNotes((prev) => ({ ...prev, [phase.id]: e.target.value }))}
                      style={{ flex: '1 1 220px', fontSize: 'var(--text-xs)' }}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleSavePhaseNote(phase.id)}
                      disabled={isPending}
                    >
                      Save Context Note
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Coverage Matrix & Historical Snapshots */}
      {activeTab === 'coverage' && (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div className="card">
            <div className="card-header">
              <div className="card-title">Analytical Capability Coverage (Not Athlete Ability Ratings)</div>
            </div>
            <div className="report-table-wrap">
              <table className="report-table">
                <thead>
                  <tr>
                    <th>Dimension</th>
                    <th>Records &amp; Span</th>
                    <th>Analytical Capability Tier</th>
                    <th>Missing Fields</th>
                    <th>What Improves Coverage</th>
                  </tr>
                </thead>
                <tbody>
                  {state.coverageMatrix.map((c) => (
                    <tr key={c.dimension}>
                      <td><strong>{c.label}</strong></td>
                      <td>
                        {c.recordCount} records
                        {c.dateStart && (
                          <small style={{ display: 'block', color: 'var(--text-tertiary)' }}>
                            {c.dateStart} to {c.dateEnd ?? state.effectiveAt}
                          </small>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${c.recordCount > 0 ? 'badge-blue' : 'badge-gray'}`}>
                          {formatCapabilityLabel(c.capabilityLevel)}
                        </span>
                      </td>
                      <td style={{ fontSize: 'var(--text-xs)' }}>
                        {c.missingFields.length > 0 ? c.missingFields.join(', ') : 'None'}
                      </td>
                      <td style={{ fontSize: 'var(--text-xs)' }}>{c.nextStepGuidance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">As-Known Historical Snapshots vs Retrospective Reconstructions</div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleLoadSnapshotMode(state.effectiveAt, 'retrospective')}
                disabled={isPending}
              >
                Reset to Live Retrospective State
              </button>
            </div>
            {snapshots.length === 0 ? (
              <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                No historical as-known snapshots saved yet. Click &ldquo;Capture Snapshot&rdquo; above to preserve a reproducible point-in-time longitudinal record.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
                {snapshots.map((snap) => (
                  <div
                    key={snap.jobId}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 8,
                      padding: 'var(--space-2) var(--space-3)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: 'var(--text-xs)',
                    }}
                  >
                    <div>
                      <strong>{snap.effectiveAt}</strong> · Matches {snap.headlineMetrics.matchesCount} · Sessions{' '}
                      {snap.headlineMetrics.sessionsCount} · Goals {snap.headlineMetrics.activeGoalsCount} · PBs{' '}
                      {snap.headlineMetrics.pbCount}
                      <div style={{ color: 'var(--text-tertiary)' }}>
                        Captured {snap.capturedAt} · Reason: {snap.reason}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleLoadSnapshotMode(snap.effectiveAt, 'as_known_snapshot')}
                        disabled={isPending}
                      >
                        Load As-Known
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleLoadSnapshotMode(snap.effectiveAt, 'retrospective')}
                        disabled={isPending}
                      >
                        Reconstruct
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
