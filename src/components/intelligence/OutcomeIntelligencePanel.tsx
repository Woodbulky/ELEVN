'use client';

import { humanizeCodes, labelForCode } from '@/lib/display-labels';
import { useState, useTransition } from 'react';
import type {
  ActionImplementationStatus,
  AthleteLearningPreferenceProfile,
  OutcomeClassification,
  OutcomeIntelligenceBundle,
  PerceivedUsefulnessCategory,
  RecommendationOutcomeEvidence,
  RecommendationReviewDecision,
} from '@/services/outcomes/types';
import type { HistoricalOutcomeSnapshotRecord as SnapshotRecordType } from '@/services/outcomes/service';
import {
  confirmRecommendationReviewAction,
  evaluateOutcomeSnapshotsAction,
  recordActionImplementationAction,
  recordPerceivedUsefulnessAction,
  resetAthleteLearningPreferencesAction,
} from '@/actions/outcomes';
import { getSafeUiErrorMessage } from '@/lib/errors/client-fetch';

type OutcomeTab = 'actions' | 'reviews' | 'history' | 'learning';

const IMPLEMENTATION_LABELS: Record<ActionImplementationStatus, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  partially_implemented: 'Partially Implemented',
  implemented: 'Implemented',
  modified: 'Modified Action',
  paused: 'Paused',
  abandoned: 'Abandoned',
  unknown: 'Unknown (Needs Confirmation)',
};

const OUTCOME_BADGE_MAP: Record<OutcomeClassification, string> = {
  NOT_YET_EVALUABLE: 'badge-gray',
  INSUFFICIENT_EVIDENCE: 'badge-yellow',
  OBSERVED_FAVOURABLE_CHANGE: 'badge-green',
  NO_CLEAR_CHANGE: 'badge-blue',
  OBSERVED_UNFAVOURABLE_CHANGE: 'badge-red',
  MIXED_OUTCOME: 'badge-yellow',
  NOT_COMPARABLE: 'badge-yellow',
  NOT_IMPLEMENTED: 'badge-gray',
  INVALIDATED: 'badge-red',
};

const REVIEW_DECISION_LABELS: Record<RecommendationReviewDecision, string> = {
  continue_monitoring: 'Continue Monitoring',
  continue_current_action: 'Continue Current Action',
  review_action: 'Review Action Plan',
  modify_action: 'Modify Action Plan',
  complete_review: 'Complete Review Cycle',
  supersede_recommendation: 'Supersede Recommendation',
  archive_recommendation: 'Archive Recommendation',
};

const USEFULNESS_LABELS: Record<PerceivedUsefulnessCategory, string> = {
  useful: 'Useful',
  somewhat_useful: 'Somewhat Useful',
  not_useful: 'Not Useful',
  not_applicable: 'Not Applicable',
  too_early_to_evaluate: 'Too Early To Evaluate',
  already_implementing: 'Already Implementing',
  not_practical: 'Not Practical',
  conflicting_priorities: 'Conflicting Priorities',
};

function NativeBeforeAfterChart({ ev }: { ev: RecommendationOutcomeEvidence }) {
  const points = ev.chartComparisonSeries.filter(p => p.baseline !== null || p.followUp !== null);
  if (points.length === 0) {
    return (
      <div
        style={{
          padding: '12px',
          borderRadius: '6px',
          border: '1px dashed var(--border-subtle)',
          fontSize: 'var(--text-sm)',
          color: 'var(--text-tertiary)',
        }}
      >
        Before-and-after chart will populate once both frozen baseline and follow-up observations contain valid measurements.
      </div>
    );
  }

  const maxVal = Math.max(
    1,
    ...points.flatMap(p => [Math.abs(p.baseline ?? 0), Math.abs(p.followUp ?? 0)])
  );
  const svgWidth = 540;
  const rowHeight = 52;
  const svgHeight = points.length * rowHeight + 24;

  return (
    <div
      style={{
        padding: '12px',
        borderRadius: '6px',
        background: 'var(--surface-base)',
        border: '1px solid var(--border-subtle)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '8px',
          marginBottom: '8px',
        }}
      >
        <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-tertiary)' }}>
          Before vs after comparison (Non-Causal observational view)
        </div>
        <div style={{ display: 'flex', gap: '12px', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
          <span>■ Frozen Baseline ({ev.evaluationPlan.baselinePeriod.start} → {ev.evaluationPlan.baselinePeriod.end})</span>
          <span style={{ color: 'var(--color-primary)' }}>■ Follow-Up ({ev.followUpPeriod.start} → {ev.followUpPeriod.end})</span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        width="100%"
        height={svgHeight}
        preserveAspectRatio="xMinYMid meet"
        role="img"
        aria-label={`Before vs after metric comparison for ${ev.recommendationTitle}`}
        style={{ display: 'block', maxWidth: '100%' }}
      >
        {points.map((pt, idx) => {
          const y = idx * rowHeight + 10;
          const bVal = pt.baseline ?? 0;
          const fVal = pt.followUp ?? 0;
          const bWidth = pt.baseline !== null ? Math.max(6, Math.round((Math.abs(bVal) / maxVal) * 260)) : 0;
          const fWidth = pt.followUp !== null ? Math.max(6, Math.round((Math.abs(fVal) / maxVal) * 260)) : 0;
          return (
            <g key={pt.label} transform={`translate(0, ${y})`}>
              <text x="0" y="12" fontSize="11" fontWeight="600" fill="#193e32">
                {pt.label} ({pt.unit})
              </text>
              <rect x="0" y="18" width={bWidth} height="9" rx="3" fill="#94a399" />
              <text x={bWidth + 6} y="26" fontSize="10" fill="#4f5f57">
                Before: {pt.baseline !== null ? pt.baseline : '—'}
              </text>
              <rect x="0" y="30" width={fWidth} height="9" rx="3" fill="#193e32" />
              <text x={fWidth + 6} y="38" fontSize="10" fontWeight="600" fill="#193e32">
                Follow-up: {pt.followUp !== null ? pt.followUp : '—'}
              </text>
            </g>
          );
        })}
      </svg>

      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '6px' }}>
        {ev.confounders.attributionCaveat}
      </div>
    </div>
  );
}

export function OutcomeIntelligencePanel(props: {
  initialBundle: OutcomeIntelligenceBundle;
  initialHistory: SnapshotRecordType[];
}) {
  const [bundle, setBundle] = useState<OutcomeIntelligenceBundle>(props.initialBundle);
  const [history, setHistory] = useState<SnapshotRecordType[]>(props.initialHistory);
  const [activeTab, setActiveTab] = useState<OutcomeTab>('actions');
  const [selectedRecId, setSelectedRecId] = useState<string>(
    props.initialBundle.activeEvaluations[0]?.recommendationId ?? ''
  );
  const [historyFilter, setHistoryFilter] = useState<string>('ALL');
  const [banner, setBanner] = useState<{ tone: 'info' | 'warn'; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const selectedEval =
    bundle.activeEvaluations.find(e => e.recommendationId === selectedRecId) ??
    bundle.activeEvaluations[0] ??
    null;

  // Controlled form state for selected item
  const [implStatus, setImplStatus] = useState<ActionImplementationStatus>(
    selectedEval?.implementation.status ?? 'not_started'
  );
  const [actionStartDate, setActionStartDate] = useState<string>(
    selectedEval?.implementation.actionStartDate ?? bundle.effectiveAt
  );
  const [actionNotes, setActionNotes] = useState<string>(
    selectedEval?.implementation.athleteNotes ?? ''
  );
  const [practicalConstraints, setPracticalConstraints] = useState<string>(
    selectedEval?.implementation.practicalConstraints ?? ''
  );
  const [usefulness, setUsefulness] = useState<PerceivedUsefulnessCategory>(
    selectedEval?.perceivedFeedback?.usefulness ?? 'useful'
  );
  const [feedbackNote, setFeedbackNote] = useState<string>(
    selectedEval?.perceivedFeedback?.note ?? ''
  );
  const [wasRelevant, setWasRelevant] = useState<boolean>(
    selectedEval?.perceivedFeedback?.wasRelevant ?? true
  );
  const [wasPractical, setWasPractical] = useState<boolean>(
    selectedEval?.perceivedFeedback?.wasPractical ?? true
  );
  const [conflictedWithCoach, setConflictedWithCoach] = useState<boolean>(
    selectedEval?.perceivedFeedback?.conflictedWithCoach ?? false
  );

  function selectRecommendation(ev: RecommendationOutcomeEvidence) {
    setSelectedRecId(ev.recommendationId);
    setImplStatus(ev.implementation.status);
    setActionStartDate(ev.implementation.actionStartDate ?? bundle.effectiveAt);
    setActionNotes(ev.implementation.athleteNotes ?? '');
    setPracticalConstraints(ev.implementation.practicalConstraints ?? '');
    setUsefulness(ev.perceivedFeedback?.usefulness ?? 'useful');
    setFeedbackNote(ev.perceivedFeedback?.note ?? '');
    setWasRelevant(ev.perceivedFeedback?.wasRelevant ?? true);
    setWasPractical(ev.perceivedFeedback?.wasPractical ?? true);
    setConflictedWithCoach(ev.perceivedFeedback?.conflictedWithCoach ?? false);
  }

  function handleSaveImplementation(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEval) return;
    startTransition(async () => {
      try {
        const res = await recordActionImplementationAction({
          recommendationId: selectedEval.recommendationId,
          status: implStatus,
          actionStartDate: actionStartDate || null,
          athleteNotes: actionNotes || null,
          practicalConstraints: practicalConstraints || null,
        });
        if (res.success) {
          setBundle(res.data.bundle);
          setBanner({ tone: 'info', text: `Implementation status updated to "${IMPLEMENTATION_LABELS[implStatus]}".` });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Could not update implementation status.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Unable to save implementation status.') });
      }
    });
  }

  function handleSaveFeedback(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedEval) return;
    startTransition(async () => {
      try {
        const res = await recordPerceivedUsefulnessAction({
          recommendationId: selectedEval.recommendationId,
          usefulness,
          wasRelevant,
          wasPractical,
          didImplement: implStatus === 'implemented' || implStatus === 'partially_implemented' || implStatus === 'modified',
          conflictedWithCoach,
          note: feedbackNote || null,
        });
        if (res.success) {
          setBundle(res.data.bundle);
          setBanner({ tone: 'info', text: 'Perceived usefulness feedback saved independently of measured performance outcomes.' });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Could not save feedback.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Unable to save usefulness feedback.') });
      }
    });
  }

  function handleConfirmReviewDecision(decision: RecommendationReviewDecision) {
    if (!selectedEval) return;
    startTransition(async () => {
      try {
        const res = await confirmRecommendationReviewAction({
          recommendationId: selectedEval.recommendationId,
          decision,
          note: `Confirmed via Outcome Intelligence workspace on ${bundle.effectiveAt}`,
        });
        if (res.success) {
          setBundle(res.data.bundle);
          setBanner({ tone: 'info', text: `Review decision confirmed: "${REVIEW_DECISION_LABELS[decision]}".` });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Could not confirm review decision.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Unable to confirm review decision.') });
      }
    });
  }

  function handleEvaluateAndPersistSnapshots() {
    startTransition(async () => {
      try {
        const res = await evaluateOutcomeSnapshotsAction(true);
        if (res.success) {
          setBundle(res.data.bundle);
          setHistory(res.data.history);
          setBanner({
            tone: 'info',
            text: `Outcome evaluation refreshed (${res.data.persistedSnapshotsCount} historical snapshot(s) persisted).`,
          });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Unable to evaluate outcomes.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Unable to run outcome evaluation.') });
      }
    });
  }

  function handleResetLearning() {
    startTransition(async () => {
      try {
        const res = await resetAthleteLearningPreferencesAction();
        if (res.success) {
          setBundle(res.data.bundle);
          setBanner({ tone: 'info', text: 'Learned recommendation preference nudges have been reset cleanly.' });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Unable to reset learned preferences.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Unable to reset learned preferences.') });
      }
    });
  }

  const filteredHistory =
    historyFilter === 'ALL'
      ? history
      : history.filter(h => h.outcomeClassification === historyFilter);

  const learning: AthleteLearningPreferenceProfile = bundle.learningProfile;

  return (
    <section
      id="outcomes-learning"
      className="card"
      aria-label="Recommendation Outcome Evaluation and Continuous Learning"
      style={{ marginTop: 'var(--space-6)' }}
    >
      <div className="card-header">
        <div>
          <div className="eyebrow">Closed-Loop Learning · Observational Outcome Audit</div>
          <h2 className="card-title">Recommendation actions, Follow-Up outcomes &amp; learning</h2>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={isPending}
          onClick={handleEvaluateAndPersistSnapshots}
        >
          {isPending ? 'Evaluating...' : 'Evaluate & Save Snapshot'}
        </button>
      </div>

      {/* Honest Metrics Summary Bar */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
          gap: '10px',
          marginBottom: '14px',
        }}
      >
        <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', fontWeight: 600 }}>Tracked actions</div>
          <div style={{ fontSize: '20px', fontWeight: 600, color: 'var(--text-primary)' }}>{bundle.summaryCounts.totalTracked}</div>
        </div>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', fontWeight: 600 }}>Implemented / modified</div>
          <div style={{ fontSize: '20px', fontWeight: 600, color: 'var(--text-primary)' }}>{bundle.summaryCounts.implementedCount}</div>
        </div>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', fontWeight: 600 }}>Observed favourable</div>
          <div style={{ fontSize: '20px', fontWeight: 600, color: 'var(--color-primary)' }}>{bundle.summaryCounts.favourableObservedCount}</div>
        </div>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', fontWeight: 600 }}>Inconclusive / monitoring</div>
          <div style={{ fontSize: '20px', fontWeight: 600, color: 'var(--text-secondary)' }}>{bundle.summaryCounts.inconclusiveOrPendingCount}</div>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '14px' }} role="tablist" aria-label="Outcome Intelligence Views">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'actions'}
          onClick={() => setActiveTab('actions')}
          className={`mi-chip${activeTab === 'actions' ? ' mi-chip-active' : ''}`}
        >
          Active actions ({bundle.activeEvaluations.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'reviews'}
          onClick={() => setActiveTab('reviews')}
          className={`mi-chip${activeTab === 'reviews' ? ' mi-chip-active' : ''}`}
        >
          Outcome reviews
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'history'}
          onClick={() => setActiveTab('history')}
          className={`mi-chip${activeTab === 'history' ? ' mi-chip-active' : ''}`}
        >
          Snapshot history ({history.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'learning'}
          onClick={() => setActiveTab('learning')}
          className={`mi-chip${activeTab === 'learning' ? ' mi-chip-active' : ''}`}
        >
          Learning &amp; safeguards
        </button>
      </div>

      {banner && (
        <div
          role={banner.tone === 'warn' ? 'alert' : 'status'}
          style={{
            padding: '10px 12px',
            marginBottom: '12px',
            borderRadius: '6px',
            fontSize: 'var(--text-sm)',
            background: banner.tone === 'warn' ? 'rgba(180,83,9,0.08)' : 'rgba(25,62,50,0.08)',
            border: `1px solid ${banner.tone === 'warn' ? 'var(--color-warning)' : 'var(--color-primary)'}`,
            color: 'var(--text-primary)',
          }}
        >
          {banner.text}
        </div>
      )}

      {bundle.activeEvaluations.length === 0 && activeTab !== 'learning' && activeTab !== 'history' ? (
        <div
          style={{
            padding: '16px',
            borderRadius: '6px',
            border: '1px dashed var(--border-default)',
            fontSize: 'var(--text-sm)',
            color: 'var(--text-secondary)',
          }}
        >
          No accepted, active, or deferred recommendations are currently tracked for outcome evaluation. Accept a validated recommendation above to create its frozen baseline plan and start implementation tracking.
        </div>
      ) : null}

      {/* Tracked recommendation selector when multiple exist */}
      {bundle.activeEvaluations.length > 0 && (activeTab === 'actions' || activeTab === 'reviews') && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}>
          {bundle.activeEvaluations.map(ev => {
            const isSelected = selectedEval?.recommendationId === ev.recommendationId;
            return (
              <button
                key={ev.recommendationId}
                type="button"
                onClick={() => selectRecommendation(ev)}
                className={`mi-chip${isSelected ? ' mi-chip-active' : ''}`}
              >
                {ev.recommendationTitle} · {ev.outcomeClassification.replace(/_/g, ' ')}
              </button>
            );
          })}
        </div>
      )}

      {/* TAB 1: Active Actions & Implementation Form */}
      {activeTab === 'actions' && selectedEval && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ padding: '12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' }}>
              <span className="badge badge-blue">Accepted: {selectedEval.recommendationStatus}</span>
              <span className="badge badge-yellow">Impl: {IMPLEMENTATION_LABELS[selectedEval.implementation.status]}</span>
              <span className={`badge ${OUTCOME_BADGE_MAP[selectedEval.outcomeClassification]}`}>
                {selectedEval.outcomeClassification.replace(/_/g, ' ')}
              </span>
            </div>
            <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
              {selectedEval.recommendationTitle}
            </div>
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', marginBottom: '6px' }}>
              <strong>Evaluation plan window:</strong> {selectedEval.evaluationPlan.evaluationWindowType.replace(/_/g, ' ')} ·{' '}
              Review target: {selectedEval.evaluationPlan.reviewDate} · Min comparable observations: {selectedEval.evaluationPlan.observationRequirements.minOutcomeObservations} · Context: {selectedEval.evaluationPlan.baselineContextLabel}
            </div>
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
              <strong>System activity observation:</strong> {selectedEval.implementation.systemObservedActivityNote}
            </div>
          </div>

          <form
            onSubmit={handleSaveImplementation}
            style={{
              padding: '12px',
              borderRadius: '6px',
              background: 'var(--surface-base)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
            }}
          >
            <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>
              Record action implementation (distinct from recommendation acceptance)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
              <label style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Implementation status
                <select
                  className="form-input"
                  value={implStatus}
                  onChange={e => setImplStatus(e.target.value as ActionImplementationStatus)}
                >
                  {(Object.keys(IMPLEMENTATION_LABELS) as ActionImplementationStatus[]).map(st => (
                    <option key={st} value={st}>
                      {IMPLEMENTATION_LABELS[st]}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Action start date
                <input
                  type="date"
                  className="form-input"
                  value={actionStartDate}
                  onChange={e => setActionStartDate(e.target.value)}
                />
              </label>
              <label style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Practical constraints / barriers
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g., exam week, wet outfield..."
                  value={practicalConstraints}
                  onChange={e => setPracticalConstraints(e.target.value)}
                />
              </label>
            </div>
            <label style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Implementation notes / modifications
              <input
                type="text"
                className="form-input"
                placeholder="What specific drills or adjustments did you apply?"
                value={actionNotes}
                onChange={e => setActionNotes(e.target.value)}
              />
            </label>
            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={isPending}>
                Save implementation record
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 2: Outcome Reviews */}
      {activeTab === 'reviews' && selectedEval && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <NativeBeforeAfterChart ev={selectedEval} />

          {/* Independent 8 Dimensions & Metrics Table */}
          <div style={{ padding: '12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
            <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: '8px' }}>
              Independent evaluation dimensions (never collapsed into a single score)
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px', fontSize: 'var(--text-xs)' }}>
              <div><strong>Relevance:</strong> {selectedEval.independentDimensions.dimensionA_relevance}</div>
              <div><strong>Acceptance:</strong> {selectedEval.independentDimensions.dimensionB_acceptance}</div>
              <div><strong>Implementation:</strong> {selectedEval.independentDimensions.dimensionC_implementation}</div>
              <div><strong>Outcome status:</strong> {selectedEval.outcomeClassification}</div>
              <div><strong>Evidence eligibility:</strong> {labelForCode(selectedEval.eligibilityStatus)}</div>
              <div><strong>Perceived usefulness:</strong> {selectedEval.independentDimensions.dimensionF_perceivedUsefulness}</div>
              <div><strong>Context comparability:</strong> {selectedEval.contextMetricsSummary.comparability}</div>
              <div><strong>Causal proof:</strong> Unestablished (Observational)</div>
            </div>
          </div>

          {/* Process & Outcome Deltas */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
            <div style={{ padding: '12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: '6px' }}>
                Process changes
              </div>
              {selectedEval.processMetricResults.length === 0 ? (
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)' }}>No separate process metric recorded.</div>
              ) : (
                selectedEval.processMetricResults.map(m => (
                  <div key={m.metricId} style={{ fontSize: 'var(--text-sm)', marginBottom: '6px' }}>
                    <strong>{m.label}:</strong> {m.baselineValue ?? '—'} (n={m.baselineSampleSize}) → {m.followUpValue ?? '—'} (n={m.followUpSampleSize}) {m.unit}
                    {m.relativeDiffPct !== null ? ` (${m.relativeDiffPct > 0 ? '+' : ''}${m.relativeDiffPct}%)` : ''}
                  </div>
                ))
              )}
            </div>
            <div style={{ padding: '12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: '6px' }}>
                Observed outcome metrics
              </div>
              {selectedEval.outcomeMetricResults.map(m => (
                <div key={m.metricId} style={{ fontSize: 'var(--text-sm)', marginBottom: '6px' }}>
                  <strong>{m.label}:</strong> {m.baselineValue ?? '—'} (n={m.baselineSampleSize}) → {m.followUpValue ?? '—'} (n={m.followUpSampleSize}) {m.unit}
                  {m.retrospectiveBaselineValue !== null && m.retrospectiveBaselineValue !== m.baselineValue
                    ? ` · Retrospectively corrected baseline: ${m.retrospectiveBaselineValue}`
                    : ''}
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>{m.practicalNote}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Confounders & Safeguards */}
          {(selectedEval.confounders.overlappingRecommendations.length > 0 ||
            selectedEval.confounders.regressionToMeanRisk ||
            selectedEval.confounders.contextChangedBetweenPeriods) && (
            <div style={{ padding: '10px 12px', borderRadius: '6px', background: 'rgba(180,83,9,0.06)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
              <strong>Confounder &amp; comparability warnings:</strong>
              {selectedEval.confounders.contextChangeDetails.map((d, i) => (
                <div key={i}>• {d}</div>
              ))}
              {selectedEval.confounders.regressionToMeanNote && (
                <div>• {selectedEval.confounders.regressionToMeanNote}</div>
              )}
              {selectedEval.confounders.overlappingRecommendations.map(o => (
                <div key={o.recommendationId}>
                  • Overlaps with active recommendation &ldquo;{o.title}&rdquo; ({o.overlapDays}d overlap) — individual effects cannot be separated.
                </div>
              ))}
            </div>
          )}

          {/* Review Decision Confirmation & Voluntary Feedback */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px' }}>
            <form
              onSubmit={handleSaveFeedback}
              style={{ padding: '12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: '8px' }}
            >
              <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>
                Voluntary perceived usefulness feedback
              </div>
              <select
                className="form-input"
                value={usefulness}
                onChange={e => setUsefulness(e.target.value as PerceivedUsefulnessCategory)}
              >
                {(Object.keys(USEFULNESS_LABELS) as PerceivedUsefulnessCategory[]).map(k => (
                  <option key={k} value={k}>
                    {USEFULNESS_LABELS[k]}
                  </option>
                ))}
              </select>
              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: 'var(--text-xs)' }}>
                <label><input type="checkbox" checked={wasRelevant} onChange={e => setWasRelevant(e.target.checked)} /> Relevant</label>
                <label><input type="checkbox" checked={wasPractical} onChange={e => setWasPractical(e.target.checked)} /> Practical</label>
                <label><input type="checkbox" checked={conflictedWithCoach} onChange={e => setConflictedWithCoach(e.target.checked)} /> Conflicted w/ Coach</label>
              </div>
              <input
                type="text"
                className="form-input"
                placeholder="Optional note on usefulness or practicality..."
                value={feedbackNote}
                onChange={e => setFeedbackNote(e.target.value)}
              />
              <button type="submit" className="btn btn-secondary btn-sm" disabled={isPending}>
                Submit usefulness feedback
              </button>
            </form>

            <div style={{ padding: '12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>
                Review decision (athlete confirmation required)
              </div>
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                <strong>Suggested:</strong> {REVIEW_DECISION_LABELS[selectedEval.suggestedReviewDecision]} — {selectedEval.suggestedReviewReason}
              </div>
              {selectedEval.confirmedReviewDecision && (
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-primary)', fontWeight: 600 }}>
                  Confirmed: {REVIEW_DECISION_LABELS[selectedEval.confirmedReviewDecision.decision]} ({selectedEval.confirmedReviewDecision.confirmedAt.slice(0, 10)})
                </div>
              )}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {(
                  [
                    'continue_monitoring',
                    'continue_current_action',
                    'modify_action',
                    'complete_review',
                    'archive_recommendation',
                  ] as RecommendationReviewDecision[]
                ).map(dec => (
                  <button
                    key={dec}
                    type="button"
                    disabled={isPending}
                    className="btn btn-secondary btn-sm"
                    onClick={() => handleConfirmReviewDecision(dec)}
                  >
                    {REVIEW_DECISION_LABELS[dec]}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Historical Snapshots */}
      {activeTab === 'history' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {['ALL', 'OBSERVED_FAVOURABLE_CHANGE', 'NO_CLEAR_CHANGE', 'INSUFFICIENT_EVIDENCE', 'NOT_IMPLEMENTED', 'NOT_COMPARABLE'].map(flt => (
              <button
                key={flt}
                type="button"
                onClick={() => setHistoryFilter(flt)}
                className={`mi-chip${historyFilter === flt ? ' mi-chip-active' : ''}`}
              >
                {flt === 'ALL' ? 'All Snapshots' : flt.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
          {filteredHistory.length === 0 ? (
            <div style={{ padding: '14px', border: '1px dashed var(--border-subtle)', borderRadius: '6px', fontSize: 'var(--text-sm)', color: 'var(--text-tertiary)' }}>
              No persisted historical snapshots yet. Click &ldquo;Evaluate &amp; Save Snapshot&rdquo; to archive an immutable point-in-time evaluation.
            </div>
          ) : (
            filteredHistory.map(item => (
              <div key={item.snapshotId} style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                  <span className="badge badge-white">v{item.version}</span>
                  <span className={`badge ${OUTCOME_BADGE_MAP[item.outcomeClassification]}`}>
                    {item.outcomeClassification.replace(/_/g, ' ')}
                  </span>
                  <span className="badge badge-gray">Impl: {item.implementationStatus}</span>
                </div>
                <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{item.recommendationTitle}</div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
                  Evaluated {item.evaluatedAt.slice(0, 10)} · Review: {(item.confirmedReviewDecision ?? item.suggestedReviewDecision).replace(/_/g, ' ')}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 4: Learning & Safeguards */}
      {activeTab === 'learning' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ padding: '12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-sm)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
              <div>
                <strong>Transparent preference summary</strong> · {learning.resettableNote}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={isPending}
                onClick={handleResetLearning}
              >
                Reset learned preferences
              </button>
            </div>
            {learning.recurringPracticalBarriers.length > 0 && (
              <div style={{ marginBottom: '8px' }}>
                <strong>Recurring practical barriers:</strong> {learning.recurringPracticalBarriers.join(' · ')}
              </div>
            )}
            {learning.categorySignals.length === 0 ? (
              <div style={{ color: 'var(--text-tertiary)' }}>
                No category preference signals active yet (or cleared by athlete reset). Default deterministic prioritization applies.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {learning.categorySignals.map(sig => (
                  <div key={sig.categoryCode} style={{ padding: '8px', borderRadius: '4px', background: 'var(--surface-card)', border: '1px solid var(--border-subtle)' }}>
                    <strong>{humanizeCodes(sig.rationale)}</strong> · Advisory Weight: {sig.relevanceAdjustment > 0 ? `+${sig.relevanceAdjustment}` : sig.relevanceAdjustment} (capped in [-10, +10])
                  </div>
                ))}
              </div>
            )}
          </div>
          <div style={{ padding: '10px 12px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            <strong>Learning safeguards always enforced:</strong>
            <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
              {learning.safeguardsApplied.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
