'use client';

import { humanizeCodes, labelForCode } from '@/lib/display-labels';
import { useRef, useState, useTransition } from 'react';
import {
  generateRecommendationsByTypeAction,
  getRecommendationsFeedAction,
  updateRecommendationStatusAction,
} from '@/actions/intelligence';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow } from '@/components/pwa/PwaProvider';
import type { StructuredRecommendationDTO } from '@/services/intelligence/recommendation-engine';
import {
  RECOMMENDATION_STATUS_CONFIG,
  type RecommendationStatus,
  type RecommendationType,
} from '@/types';

const TYPE_LABELS: Record<RecommendationType, string> = {
  immediate: 'Immediate',
  daily: 'Daily',
  weekly: 'Weekly',
};

const CONFIDENCE_BADGE_MAP: Record<string, string> = {
  high: 'badge-confidence-high',
  moderate: 'badge-confidence-moderate',
  low: 'badge-confidence-low',
};

export function RecommendationsFeed({
  initialRecommendations,
}: {
  initialRecommendations: StructuredRecommendationDTO[];
}) {
  const [items, setItems] = useState<StructuredRecommendationDTO[]>(initialRecommendations);
  const [typeFilter, setTypeFilter] = useState<'all' | RecommendationType>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | RecommendationStatus>('all');
  const [feedbackDrafts, setFeedbackDrafts] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<{ kind: 'info' | 'warn'; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isGenerating, startGenerateTransition] = useTransition();
  const generateInFlightRef = useRef(false);
  const statusInFlightRef = useRef(false);

  const visibleItems = items.filter(item => {
    if (typeFilter !== 'all' && item.recommendationType !== typeFilter) return false;
    if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    return true;
  });

  async function refreshList(): Promise<boolean> {
    try {
      const res = await getRecommendationsFeedAction({ limit: 40 });
      if (res.success) {
        setItems(res.data);
        return true;
      }
      setBanner({
        kind: 'warn',
        text: getSafeUiErrorMessage(res.error, 'Updated recommendation, though list refresh failed.'),
      });
      return false;
    } catch (err) {
      setBanner({
        kind: 'warn',
        text: getSafeUiErrorMessage(err, 'Unable to refresh recommendations list.'),
      });
      return false;
    }
  }

  function handleGenerate(type: RecommendationType) {
    if (generateInFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setBanner({
        kind: 'warn',
        text: 'You are offline — recommendation generation requires server connectivity. Reconnect and try again.',
      });
      return;
    }
    generateInFlightRef.current = true;
    setBanner(null);
    startGenerateTransition(async () => {
      try {
        const res = await generateRecommendationsByTypeAction(type);
        if (!res.success) {
          setBanner({
            kind: 'warn',
            text: getSafeUiErrorMessage(res.error, 'Unable to generate recommendation right now.'),
          });
          return;
        }

        if (res.data.generated && res.data.recommendation) {
          const refreshed = await refreshList();
          if (refreshed) {
            setBanner({
              kind: 'info',
              text: `${TYPE_LABELS[type]} recommendation updated: "${res.data.recommendation.title}".`,
            });
          }
        } else {
          const detail = res.data.feedbackContextApplied?.[0];
          if (res.data.suppressedReason === 'insufficient_evidence') {
            setBanner({
              kind: 'warn',
              text:
                detail ||
                `No ${TYPE_LABELS[type].toLowerCase()} recommendation generated because supporting evidence is currently insufficient.`,
            });
          } else if (res.data.suppressedReason === 'dismissed_cooldown') {
            setBanner({
              kind: 'info',
              text: detail || 'Skipped generation to respect your previous dismissal feedback.',
            });
          } else {
            setBanner({
              kind: 'info',
              text:
                detail ||
                `Skipped creating a duplicate ${TYPE_LABELS[type].toLowerCase()} recommendation because an equivalent one is already active.`,
            });
          }
        }
      } catch (err) {
        setBanner({
          kind: 'warn',
          text: getSafeUiErrorMessage(err, 'Unable to generate recommendation right now. Retry when ready.'),
        });
      } finally {
        generateInFlightRef.current = false;
      }
    });
  }

  async function handleStatusChange(recId: string, nextStatus: RecommendationStatus) {
    if (statusInFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setBanner({
        kind: 'warn',
        text: 'You are offline — status feedback was NOT saved. Your note remains in the field; reconnect before saving.',
      });
      return;
    }
    statusInFlightRef.current = true;
    setBusyId(recId);
    setBanner(null);
    const targetRec = items.find(i => i.id === recId);
    try {
      const note = feedbackDrafts[recId]?.trim() || undefined;
      const res = await updateRecommendationStatusAction(
        recId,
        nextStatus,
        note,
        targetRec?.updatedAt ?? undefined
      );
      if (res.success) {
        setItems(prev => prev.map(item => (item.id === recId ? res.data : item)));
        setFeedbackDrafts(prev => ({ ...prev, [recId]: '' }));
      } else {
        setBanner({ kind: 'warn', text: formatActionFailure(res, 'Failed to update recommendation status.') });
      }
    } catch (err) {
      setBanner({ kind: 'warn', text: getSafeUiErrorMessage(err, 'Unable to update recommendation status.') });
    } finally {
      statusInFlightRef.current = false;
      setBusyId(null);
    }
  }

  return (
    <section style={{ marginBottom: '48px' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          marginBottom: '16px',
        }}
      >
        <div>
          <div
            style={{
              fontSize: '11px',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.1em',
              color: 'var(--text-tertiary)',
              marginBottom: '4px',
            }}
          >
            Recommendation Engine
          </div>
          <div style={{ fontSize: '13px', color: 'var(--text-secondary)' }}>
            Evidence-gated guidance aligned with your goals and feedback. Accepts no causal claims without proof.
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isGenerating}
            onClick={() => handleGenerate('immediate')}
          >
            + Immediate
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isGenerating}
            onClick={() => handleGenerate('daily')}
          >
            + Daily
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isGenerating}
            onClick={() => handleGenerate('weekly')}
          >
            + Weekly
          </button>
        </div>
      </div>

      {/* Filters */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
          alignItems: 'center',
          marginBottom: '16px',
        }}
      >
        <div role="group" aria-label="Filter recommendations by type" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {(['all', 'immediate', 'daily', 'weekly'] as const).map(t => (
            <button
              key={t}
              type="button"
              aria-pressed={typeFilter === t}
              onClick={() => setTypeFilter(t)}
              className={`mi-chip${typeFilter === t ? ' mi-chip-active' : ''}`}
            >
              {t === 'all' ? 'All Types' : TYPE_LABELS[t]}
            </button>
          ))}
        </div>

        <span aria-hidden="true" style={{ color: 'var(--border-default)', fontSize: '12px' }}>|</span>

        <div role="group" aria-label="Filter recommendations by status" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          {(['all', 'new', 'accepted', 'in_progress', 'completed', 'dismissed'] as const).map(st => (
            <button
              key={st}
              type="button"
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(st)}
              className={`mi-chip${statusFilter === st ? ' mi-chip-active' : ''}`}
            >
              {st === 'all' ? 'All Statuses' : RECOMMENDATION_STATUS_CONFIG[st].label}
            </button>
          ))}
        </div>
      </div>

      {banner && (
        <div
          role={banner.kind === 'warn' ? 'alert' : 'status'}
          aria-live={banner.kind === 'warn' ? 'assertive' : 'polite'}
          style={{
            padding: '12px 16px',
            borderRadius: '6px',
            marginBottom: '16px',
            fontSize: '13px',
            background:
              banner.kind === 'warn' ? 'var(--color-warning-soft)' : 'var(--surface-overlay)',
            color: banner.kind === 'warn' ? 'var(--color-warning)' : 'var(--text-secondary)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          {banner.text}
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div
          style={{
            padding: '24px',
            background: 'var(--surface-card)',
            border: '1px solid var(--border-subtle)',
            borderRadius: '8px',
            fontSize: '13px',
            color: 'var(--text-secondary)',
          }}
        >
          No recommendations match the current filter. ELEVN only generates recommendations when
          comparable baseline and data-quality evidence is sufficient.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {visibleItems.map(rec => {
            const statusCfg = RECOMMENDATION_STATUS_CONFIG[rec.status];
            const confBadge = CONFIDENCE_BADGE_MAP[rec.confidence] ?? 'badge-gray';
            const isBusy = busyId === rec.id;

            return (
              <article
                key={rec.id}
                style={{
                  background: 'var(--surface-card)',
                  border: '1px solid var(--border-subtle)',
                  borderLeft: '3px solid var(--border-strong)',
                  borderRadius: '8px',
                  padding: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '14px',
                }}
              >
                {/* Header Metadata */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="badge badge-white">{TYPE_LABELS[rec.recommendationType]}</span>
                    <span className={`badge ${statusCfg.badgeClass}`}>{statusCfg.label}</span>
                    <span className={`badge ${confBadge}`}>
                      Confidence: {rec.confidence}
                      {rec.confidenceScore != null ? ` (${Math.round(rec.confidenceScore)}%)` : ''}
                    </span>
                    <span className="badge badge-gray">{rec.category}</span>
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                    Created: {rec.creationDate}
                  </div>
                </div>

                {/* Title & Observation */}
                <div>
                  <h3 style={{ fontSize: '17px', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '6px' }}>
                    {rec.title}
                  </h3>
                  <div style={{ fontSize: '13px', color: 'var(--text-primary)', lineHeight: 1.55, marginBottom: '6px' }}>
                    <strong style={{ color: 'var(--text-tertiary)', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.06em', marginRight: '6px' }}>
                      Observation:
                    </strong>
                    {humanizeCodes(rec.observation)}
                  </div>
                  <div style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                    <strong style={{ color: 'var(--text-tertiary)', fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.06em', marginRight: '6px' }}>
                      Reasoning:
                    </strong>
                    {rec.reasoning}
                  </div>
                </div>

                {/* Evidence & Action Grid */}
                <div className="grid-2" style={{ gap: '16px' }}>
                  <div
                    style={{
                      background: 'var(--surface-overlay)',
                      padding: '14px',
                      borderRadius: '6px',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '10px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.08em',
                        color: 'var(--text-tertiary)',
                        marginBottom: '8px',
                      }}
                    >
                      Supporting Evidence
                    </div>
                    <ul
                      style={{
                        paddingLeft: '16px',
                        margin: 0,
                        fontSize: '12px',
                        color: 'var(--text-secondary)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                      }}
                    >
                      {rec.supportingEvidence.map((pt, idx) => (
                        <li key={idx}>{humanizeCodes(pt)}</li>
                      ))}
                    </ul>
                  </div>

                  <div
                    style={{
                      background: 'var(--surface-overlay)',
                      padding: '14px',
                      borderRadius: '6px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    <div>
                      <div
                        style={{
                          fontSize: '10px',
                          fontWeight: 700,
                          textTransform: 'uppercase',
                          letterSpacing: '0.08em',
                          color: 'var(--text-tertiary)',
                          marginBottom: '4px',
                        }}
                      >
                        Suggested Action
                      </div>
                      <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                        {humanizeCodes(rec.suggestedAction)}
                      </div>
                    </div>

                    <div className="grid-2" style={{ gap: '10px', fontSize: '12px' }}>
                      <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                        <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-tertiary)', marginBottom: '2px' }}>
                          Monitoring Metric
                        </div>
                        <div style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: '11px' }}>
                          {labelForCode(rec.monitoringMetric) || '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-tertiary)', marginBottom: '2px' }}>
                          Relevant Athlete Goal
                        </div>
                        <div style={{ color: 'var(--text-secondary)' }}>
                          {rec.relevantGoal
                            ? `${rec.relevantGoal.title}${rec.relevantGoal.targetValue != null ? ` (target ${rec.relevantGoal.targetValue})` : ''}`
                            : 'No matching active goal'}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* User feedback & Non-causal Outcome Tracking */}
                {(rec.userFeedbackNote || rec.outcomeNote) && (
                  <div
                    style={{
                      fontSize: '12px',
                      color: 'var(--text-secondary)',
                      padding: '10px 12px',
                      borderRadius: '6px',
                      background: 'var(--surface-raised)',
                      border: '1px solid var(--border-subtle)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px',
                    }}
                  >
                    {rec.userFeedbackNote && (
                      <div>
                        <strong>Athlete Feedback:</strong> {rec.userFeedbackNote}
                      </div>
                    )}
                    {rec.outcomeNote && (
                      <div style={{ color: 'var(--text-tertiary)' }}>{rec.outcomeNote}</div>
                    )}
                  </div>
                )}

                {/* Status Transition Controls + Feedback Input */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '8px',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderTop: '1px solid var(--border-subtle)',
                    paddingTop: '12px',
                  }}
                >
                  <input
                    type="text"
                    aria-label={`Optional feedback note for recommendation ${rec.title}`}
                    value={feedbackDrafts[rec.id] ?? ''}
                    onChange={e =>
                      setFeedbackDrafts(prev => ({ ...prev, [rec.id]: e.target.value }))
                    }
                    placeholder="Optional feedback note (saved with status change)..."
                    disabled={isBusy}
                    className="form-input"
                    style={{ flex: '1 1 220px', fontSize: '12px', padding: '6px 10px' }}
                  />
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    {rec.status !== 'accepted' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-busy={isBusy}
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleStatusChange(rec.id, 'accepted')}
                      >
                        Accept
                      </button>
                    )}
                    {rec.status !== 'in_progress' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleStatusChange(rec.id, 'in_progress')}
                      >
                        In Progress
                      </button>
                    )}
                    {rec.status !== 'completed' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        className="btn btn-primary btn-sm"
                        onClick={() => handleStatusChange(rec.id, 'completed')}
                      >
                        Completed
                      </button>
                    )}
                    {rec.status !== 'deferred' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleStatusChange(rec.id, 'deferred')}
                      >
                        Defer
                      </button>
                    )}
                    {rec.status !== 'dismissed' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleStatusChange(rec.id, 'dismissed')}
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
