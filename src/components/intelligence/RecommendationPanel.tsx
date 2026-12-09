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
      <div className="card" style={{ marginBottom: 'var(--space-6)', borderLeft: '2px solid var(--text-tertiary)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <div>
            <div className="card-title" style={{ marginBottom: 'var(--space-1)' }}>ELEVN Intelligence</div>
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
              Generate an evidence-based immediate recommendation for this match.
            </div>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={handleGenerate} disabled={loading}>
            Generate
          </button>
        </div>
      </div>
    );
  }

  const currentStatus: RecommendationStatus = recommendation?.status || 'new';
  const statusCfg = RECOMMENDATION_STATUS_CONFIG[currentStatus] ?? RECOMMENDATION_STATUS_CONFIG.new;

  return (
    <div className="card" style={{ marginBottom: 'var(--space-6)', borderLeft: '2px solid var(--brand-primary)', background: 'var(--surface-raised)' }}>
      <div className="card-header" style={{ borderBottom: '1px solid var(--border-subtle)', paddingBottom: 'var(--space-4)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <div className="card-title text-brand">ELEVN Intelligence</div>
        {loading && <div className="badge badge-gray">Analyzing...</div>}
        {recommendation && !loading && (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge badge-white">Immediate</span>
            <span className={`badge ${statusCfg.badgeClass}`}>{statusCfg.label}</span>
            {recommendation.confidence && (
              <span className="badge badge-gray">Confidence: {recommendation.confidence}</span>
            )}
            {recommendation.creationDate && (
              <span className="badge badge-gray">{recommendation.creationDate}</span>
            )}
          </div>
        )}
      </div>

      {loading && (
        <div style={{ paddingTop: 'var(--space-4)' }}>
          <div className="skeleton skeleton-heading" style={{ width: '40%' }}></div>
          <div className="skeleton skeleton-text"></div>
          <div className="skeleton skeleton-text" style={{ width: '80%' }}></div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          style={{
            paddingTop: 'var(--space-4)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 'var(--space-3)',
            flexWrap: 'wrap',
          }}
        >
          <span style={{ color: 'var(--color-danger)', fontSize: 'var(--text-sm)' }}>{error}</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleGenerate}
            disabled={loading}
          >
            Retry
          </button>
        </div>
      )}

      {recommendation && !loading && (
        <div style={{ paddingTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }} className="animate-fade-in">
          <div>
            <div style={{ fontSize: 'var(--text-xl)', fontWeight: 800, color: 'var(--text-primary)', marginBottom: 'var(--space-2)' }}>
              {recommendation.headline}
            </div>
            {recommendation.observation && (
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)', lineHeight: 1.6, marginBottom: 'var(--space-2)' }}>
                <strong>Observation: </strong>{humanizeCodes(recommendation.observation)}
              </div>
            )}
            <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
              <strong>Reasoning: </strong>{humanizeCodes(recommendation.summary)}
            </div>
          </div>

          <div className="grid-2">
            <div>
              <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-tertiary)', marginBottom: 'var(--space-3)' }}>
                Supporting Evidence
              </div>
              <ul style={{ paddingLeft: 'var(--space-4)', margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {recommendation.evidence?.map((item: string, i: number) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>

            <div style={{ background: 'var(--surface-overlay)', padding: 'var(--space-4)', borderRadius: 'var(--radius-sm)' }}>
              <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-primary)', marginBottom: 'var(--space-2)' }}>
                Suggested Action
              </div>
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)', fontWeight: 600, marginBottom: 'var(--space-3)' }}>
                {recommendation.recommendation}
              </div>

              <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-tertiary)', marginBottom: 'var(--space-1)' }}>
                Monitoring Metric
              </div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginBottom: 'var(--space-3)' }}>
                {recommendation.monitor}
              </div>

              <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-tertiary)', marginBottom: 'var(--space-1)' }}>
                Relevant Athlete Goal
              </div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                {recommendation.relevantGoalTitle || 'No matching active goal'}
              </div>
            </div>
          </div>

          {recommendation.recommendationDto?.id && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', borderTop: '1px solid var(--border-subtle)', paddingTop: 'var(--space-3)' }}>
              {currentStatus !== 'accepted' && (
                <button type="button" disabled={statusBusy} className="btn btn-secondary btn-sm" onClick={() => handleStatusUpdate('accepted')}>
                  Accept
                </button>
              )}
              {currentStatus !== 'in_progress' && (
                <button type="button" disabled={statusBusy} className="btn btn-secondary btn-sm" onClick={() => handleStatusUpdate('in_progress')}>
                  In Progress
                </button>
              )}
              {currentStatus !== 'completed' && (
                <button type="button" disabled={statusBusy} className="btn btn-primary btn-sm" onClick={() => handleStatusUpdate('completed')}>
                  Completed
                </button>
              )}
              {currentStatus !== 'deferred' && (
                <button type="button" disabled={statusBusy} className="btn btn-ghost btn-sm" onClick={() => handleStatusUpdate('deferred')}>
                  Defer
                </button>
              )}
              {currentStatus !== 'dismissed' && (
                <button type="button" disabled={statusBusy} className="btn btn-ghost btn-sm" onClick={() => handleStatusUpdate('dismissed')}>
                  Dismiss
                </button>
              )}
              <Link
                href={`/insights?rec=${encodeURIComponent(recommendation.recommendationDto.id)}`}
                className="btn btn-ghost btn-sm"
                style={{ marginLeft: 'auto' }}
              >
                Open in Intelligence →
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
