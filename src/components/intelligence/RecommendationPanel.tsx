'use client';

import { humanizeCodes } from '@/lib/display-labels';
import Link from 'next/link';
import { useRef, useState } from 'react';
import {
  generateStructuredRecommendation,
  updateRecommendationStatusAction,
} from '@/actions/intelligence';
import { getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { RECOMMENDATION_STATUS_CONFIG, type RecommendationStatus } from '@/types';
import { formatDate, toSentenceCase } from '@/lib/format';

type RecAnalysisInput = Parameters<typeof generateStructuredRecommendation>[0];
type RecInsightInput = {
  id?: string | null;
  confidence?: string | null;
  category?: string | null;
  title?: string | null;
  explanation?: string | null;
} | null | undefined;
type GeneratedRecommendationData = Extract<
  Awaited<ReturnType<typeof generateStructuredRecommendation>>,
  { success: true }
>['data'];

interface RecommendationPanelProps {
  analysis: RecAnalysisInput;
  insight: RecInsightInput;
}

export function RecommendationPanel({ analysis, insight }: RecommendationPanelProps) {
  const [loading, setLoading] = useState(false);
  const [recommendation, setRecommendation] = useState<GeneratedRecommendationData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const generateInFlightRef = useRef(false);
  const statusInFlightRef = useRef(false);

  const handleGenerate = async () => {
    if (generateInFlightRef.current) return;
    generateInFlightRef.current = true;
    setLoading(true);
    setError(null);

    try {
      const normalizedInsight = insight
        ? {
            id: insight.id ?? null,
            confidence: insight.confidence ?? null,
            category: insight.category ?? undefined,
            title: insight.title ?? undefined,
            explanation: insight.explanation ?? undefined,
          }
        : null;
      const result = await generateStructuredRecommendation(analysis, normalizedInsight);
      if (result.success) {
        setRecommendation(result.data);
      } else {
        setError(getSafeUiErrorMessage(result.error, 'Failed to generate recommendation.'));
      }
    } catch (e: unknown) {
      setError(getSafeUiErrorMessage(e, 'Unable to generate recommendation right now. Please try again.'));
    } finally {
      generateInFlightRef.current = false;
      setLoading(false);
    }
  };

  const handleStatusUpdate = async (nextStatus: RecommendationStatus) => {
    const recId = recommendation?.recommendationDto?.id;
    if (!recId || statusInFlightRef.current) return;
    statusInFlightRef.current = true;
    setStatusBusy(true);
    setError(null);
    try {
      const res = await updateRecommendationStatusAction(recId, nextStatus);
      if (res.success) {
        setRecommendation(prev =>
          prev
            ? {
                ...prev,
                status: res.data.status,
                recommendationDto: res.data,
              }
            : null,
        );
      } else {
        setError(getSafeUiErrorMessage(res.error, 'Failed to update recommendation status.'));
      }
    } catch (e: unknown) {
      setError(getSafeUiErrorMessage(e, 'Unable to update recommendation status right now.'));
    } finally {
      statusInFlightRef.current = false;
      setStatusBusy(false);
    }
  };

  if (!recommendation && !loading && !error) {
    return (
      <section className="card" aria-labelledby="match-rec-heading">
        <div className="cluster" style={{ justifyContent: 'space-between', gap: 'var(--space-3)' }}>
          <div className="stack-1">
            <h2 id="match-rec-heading" className="card-title" style={{ margin: 0 }}>Next step after this match</h2>
            <p className="text-sm text-secondary" style={{ margin: 0 }}>
              ELEVN can suggest one practical next step, based only on this match and your own records.
            </p>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleGenerate} disabled={loading}>
            Suggest a next step
          </button>
        </div>
      </section>
    );
  }

  const currentStatus: RecommendationStatus = recommendation?.status || 'new';
  const statusCfg = RECOMMENDATION_STATUS_CONFIG[currentStatus] ?? RECOMMENDATION_STATUS_CONFIG.new;

  return (
    <section className="card stack-4" aria-labelledby="match-rec-heading" aria-busy={loading}>
      <div className="cluster" style={{ justifyContent: 'space-between' }}>
        <h2 id="match-rec-heading" className="card-title" style={{ margin: 0 }}>Next step after this match</h2>
        {loading && <span className="status" role="status">Working it out…</span>}
        {recommendation && !loading && (
          <div className="cluster text-xs text-secondary">
            <span className="status status-brand">{statusCfg.label}</span>
            {recommendation.confidence && <span>{toSentenceCase(recommendation.confidence)} confidence</span>}
            {recommendation.creationDate && <span>· {formatDate(recommendation.creationDate)}</span>}
          </div>
        )}
      </div>

      {loading && (
        <div>
          <div className="skeleton skeleton-heading" style={{ width: '40%' }}></div>
          <div className="skeleton skeleton-text"></div>
          <div className="skeleton skeleton-text" style={{ width: '80%' }}></div>
        </div>
      )}

      {error && (
        <div role="alert" className="cluster" style={{ justifyContent: 'space-between' }}>
          <span className="text-sm text-danger">{error}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={handleGenerate} disabled={loading}>
            Try again
          </button>
        </div>
      )}

      {recommendation && !loading && (
        <div className="stack-4 animate-fade-in">
          <div className="rec-layer">
            <div className="rec-layer-title">What to do</div>
            <p className="rec-action" style={{ margin: 0 }}>{recommendation.recommendation}</p>
            <dl className="kv-grid" style={{ marginTop: 'var(--space-3)' }}>
              <div>
                <dt>Track</dt>
                <dd>{recommendation.monitor || '—'}</dd>
              </div>
              <div>
                <dt>Related goal</dt>
                <dd>{recommendation.relevantGoalTitle || 'No matching active goal'}</dd>
              </div>
            </dl>
          </div>

          <div className="rec-layer">
            <div className="rec-layer-title">Why ELEVN suggests it</div>
            <p style={{ margin: 0, fontWeight: 600 }}>{recommendation.headline}</p>
            {recommendation.observation && (
              <p className="text-sm" style={{ margin: 'var(--space-2) 0 0', lineHeight: 1.6 }}>
                {humanizeCodes(recommendation.observation)}
              </p>
            )}
            <p className="text-sm text-secondary" style={{ margin: 'var(--space-2) 0 0', lineHeight: 1.6 }}>
              {humanizeCodes(recommendation.summary)}
            </p>
          </div>

          {recommendation.evidence && recommendation.evidence.length > 0 && (
            <details className="disclosure">
              <summary>Supporting evidence ({recommendation.evidence.length})</summary>
              <div className="disclosure-body">
                <ul className="text-sm text-secondary stack-2" style={{ margin: 0, paddingLeft: 'var(--space-5)' }}>
                  {recommendation.evidence.map((item: string, i: number) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            </details>
          )}

          {recommendation.recommendationDto?.id && (
            <div className="cluster" style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 'var(--space-3)' }}>
              <span className="text-xs text-secondary">Mark as:</span>
              {currentStatus !== 'accepted' && (
                <button type="button" disabled={statusBusy} className="btn btn-secondary btn-sm" onClick={() => handleStatusUpdate('accepted')}>
                  Accept
                </button>
              )}
              {currentStatus !== 'in_progress' && (
                <button type="button" disabled={statusBusy} className="btn btn-secondary btn-sm" onClick={() => handleStatusUpdate('in_progress')}>
                  In progress
                </button>
              )}
              {currentStatus !== 'completed' && (
                <button type="button" disabled={statusBusy} className="btn btn-secondary btn-sm" onClick={() => handleStatusUpdate('completed')}>
                  Completed
                </button>
              )}
              {currentStatus !== 'deferred' && (
                <button type="button" disabled={statusBusy} className="btn btn-ghost btn-sm" onClick={() => handleStatusUpdate('deferred')}>
                  Later
                </button>
              )}
              {currentStatus !== 'dismissed' && (
                <button type="button" disabled={statusBusy} className="btn btn-ghost btn-sm" onClick={() => handleStatusUpdate('dismissed')}>
                  Dismiss
                </button>
              )}
              <Link
                href={`/insights?rec=${encodeURIComponent(recommendation.recommendationDto.id)}`}
                className="section-link"
                style={{ marginLeft: 'auto' }}
              >
                Open in Intelligence →
              </Link>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
