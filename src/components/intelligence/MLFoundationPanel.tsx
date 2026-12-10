'use client';

import { humanizeCodes, labelForUnit } from '@/lib/display-labels';
import { useState } from 'react';
import type {
  MLFoundationBundle,
  MLModelEligibilityStatus,
  MLModelRegistryEntry,
} from '@/services/ml/types';
import { getSafeUiErrorMessage, safeFetchJson } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow } from '@/components/pwa/PwaProvider';

const STATUS_META: Record<MLModelEligibilityStatus, { label: string; badgeClass: string }> = {
  VALIDATED_FOR_LIMITED_USE: { label: 'Validated (Limited Use)', badgeClass: 'badge-confidence-high' },
  EXPERIMENTAL_MODEL: { label: 'Experimental Only', badgeClass: 'badge-confidence-moderate' },
  BASELINE_ONLY: { label: 'Baseline Preferred', badgeClass: 'badge-gray' },
  INSUFFICIENT_DATA: { label: 'Insufficient Data', badgeClass: 'badge-confidence-insufficient' },
  DISABLED: { label: 'Disabled (Drift/Invalid)', badgeClass: 'badge-confidence-low' },
};

const CACHE_STATUS_LABEL: Record<MLFoundationBundle['cacheStatus'], string> = {
  loaded_from_registry: 'Registry Snapshot',
  recomputed_after_invalidation: 'Refreshed After Edit',
  computed_fresh: 'Computed Fresh',
};

export interface MLHistoryItem {
  jobId: string;
  evaluatedAt: string | null;
  watermark: string | null;
  registryEntries: MLModelRegistryEntry[];
}

export function MLFoundationPanel({
  initialBundle,
  initialHistory = [],
}: {
  initialBundle: MLFoundationBundle;
  initialHistory?: MLHistoryItem[];
}) {
  const [bundle, setBundle] = useState<MLFoundationBundle>(initialBundle);
  const [history, setHistory] = useState<MLHistoryItem[]>(initialHistory);
  const [loading, setLoading] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function handleRefreshEvaluation() {
    if (loading) return;
    setError('');
    setNotice('');
    if (checkBrowserOfflineNow()) {
      setError('You are offline — reconnect before evaluating stored model snapshots.');
      return;
    }
    setLoading(true);
    try {
      const res = await safeFetchJson<{
        deduped: boolean;
        bundle: MLFoundationBundle;
        history?: MLHistoryItem[];
      }>('/api/ml', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRecompute: false }),
      });
      if (!res.ok || !res.data?.bundle) {
        setError(res.error || 'Failed to evaluate ML foundation readiness.');
        return;
      }
      setBundle(res.data.bundle);
      if (Array.isArray(res.data.history)) {
        setHistory(res.data.history);
      }
      setNotice(
        res.data.deduped
          ? 'Latest dataset watermark already evaluated cleanly (reused stored registry snapshot).'
          : 'Updated chronological model evaluation saved to registry cleanly.'
      );
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Failed to evaluate ML foundation readiness.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section
      className="card"
      aria-labelledby="ml-foundation-heading"
      style={{ marginBottom: 'var(--space-6)' }}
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
          <div className="page-header-eyebrow" style={{ marginBottom: '2px' }}>
            Layer 3 · Machine Learning Foundation &amp; Eligibility
          </div>
          <h2 id="ml-foundation-heading" className="card-title" style={{ margin: 0 }}>
            Model readiness, baselines &amp; unusual observations
          </h2>
          <p className="text-xs text-muted" style={{ margin: '4px 0 0', lineHeight: 1.55 }}>
            Separates <strong>historical baselines</strong>, <strong>nearest patterns</strong>, and{' '}
            <strong>validated estimates</strong> strictly inside your {bundle.dataClass} cohort. Unvalidated
            models stay suppressed until chronological walk-forward error improves on simpler baselines.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="badge badge-gray" style={{ fontFamily: 'var(--font-mono)' }}>
            {CACHE_STATUS_LABEL[bundle.cacheStatus]} · {bundle.datasetWatermark}
          </span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-expanded={showDetails}
            onClick={() => setShowDetails((prev) => !prev)}
          >
            {showDetails ? 'Hide Diagnostics' : 'Inspect Diagnostics'}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void handleRefreshEvaluation()}
            disabled={loading}
          >
            {loading ? 'Evaluating...' : 'Evaluate Models'}
          </button>
        </div>
      </div>

      {notice && (
        <div role="status" className="alert alert-success" style={{ marginBottom: '12px', fontSize: 'var(--text-sm)' }}>
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="alert alert-danger" style={{ marginBottom: '12px', fontSize: 'var(--text-sm)' }}>
          {error}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: '12px',
          marginBottom: bundle.anomalies.length > 0 || showDetails ? '14px' : 0,
        }}
      >
        {bundle.registryEntries.map((entry) => {
          const pred = bundle.predictions.find((p) => p.targetId === entry.targetId);
          const readiness = bundle.dataReadiness.targets.find((t) => t.targetId === entry.targetId);
          const meta = STATUS_META[entry.eligibilityStatus];
          return (
            <div
              key={entry.targetId}
              style={{
                padding: '12px',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-subtle)',
                background: 'var(--surface-overlay)',
                display: 'flex',
                flexDirection: 'column',
                gap: '6px',
                minWidth: 0,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--text-primary)' }}>
                  {entry.targetLabel}
                </span>
                <span className={`badge ${meta.badgeClass}`}>{meta.label}</span>
              </div>

              <div style={{ fontSize: 'var(--text-xs)', fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)', wordBreak: 'break-word' }}>
                {entry.contextLabel} · n={entry.sampleSize}
                {entry.bestBaselineMae != null ? ` · Base MAE ${entry.bestBaselineMae} ${labelForUnit(entry.unit)}` : ''}
                {entry.selectedModelMae != null && entry.selectedAlgorithm !== entry.bestBaselineId
                  ? ` · ML MAE ${entry.selectedModelMae}`
                  : ''}
              </div>

              {pred && !pred.suppressed && pred.estimatedValue != null ? (
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-primary)' }}>
                  <strong>
                    Estimated next range:{' '}
                    {pred.estimatedRangeLow != null && pred.estimatedRangeHigh != null
                      ? `${pred.estimatedRangeLow}–${pred.estimatedRangeHigh} ${labelForUnit(pred.unit)}`
                      : `${pred.estimatedValue} ${labelForUnit(pred.unit)}`}
                  </strong>
                  <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '2px' }}>
                    {pred.selectedAlgorithmLabel} · {humanizeCodes(pred.rangeNote)}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', lineHeight: 1.45 }}>
                  <div>
                    {humanizeCodes(pred?.suppressionReason || readiness?.explanation)}
                    {pred?.baselineReferenceValue != null
                      ? ` (Historical reference: ${pred.baselineReferenceValue} ${labelForUnit(entry.unit)}.)`
                      : ''}
                  </div>
                  {readiness?.usefulNextRecords && (
                    <div style={{ marginTop: '4px', color: 'var(--text-secondary)' }}>
                      Next step: {readiness.usefulNextRecords}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {bundle.anomalies.length > 0 && (
        <div
          style={{
            paddingTop: '12px',
            borderTop: '1px solid var(--border-subtle)',
            marginBottom: showDetails ? '14px' : 0,
          }}
        >
          <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px' }}>
            Unusual observations requiring context (MAD/IQR · Non-Diagnostic)
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {bundle.anomalies.slice(0, 4).map((anom) => (
              <div
                key={anom.id}
                style={{
                  fontSize: 'var(--text-sm)',
                  padding: '8px 10px',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--surface-base)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {anom.metricLabel} ({anom.date}): {anom.observedValue} {labelForUnit(anom.unit)}
                  </strong>
                  <span style={{ fontSize: 'var(--text-xs)', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                    Prior median {anom.historicalMedian} · Normal band {anom.normalRangeLow ?? '—'}–{anom.normalRangeHigh ?? '—'} (n={anom.comparisonSampleSize})
                  </span>
                </div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '3px' }}>
                  {humanizeCodes(anom.interpretationNote)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {showDetails && (
        <div
          style={{
            paddingTop: '12px',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-secondary)' }}>
            Evaluation diagnostics, similar historical conditions &amp; monitoring
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
            {bundle.registryEntries.map((entry) => {
              const pred = bundle.predictions.find((p) => p.targetId === entry.targetId);
              const ridgeEval = entry.candidateEvaluations.find((c) => c.algorithmId === 'ridge_regression');
              const knnEval = entry.candidateEvaluations.find((c) => c.algorithmId === 'weighted_knn');
              const topDrivers = ridgeEval?.featureContributions?.slice(0, 3) ?? [];
              const neighbors = pred?.supportingNeighbors ?? [];
              const recentChecks = entry.monitoring?.recentEvaluations ?? [];

              return (
                <div
                  key={`diag-${entry.targetId}`}
                  style={{
                    padding: '10px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--surface-base)',
                    fontSize: 'var(--text-xs)',
                    lineHeight: 1.5,
                    color: 'var(--text-secondary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    minWidth: 0,
                  }}
                >
                  <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                    {entry.targetLabel} ({entry.modelVersion})
                  </div>
                  <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                    Window: {entry.trainingPeriod.start ?? '—'} to {entry.trainingPeriod.end ?? '—'} · Steps: {entry.evaluatedSteps}
                  </div>
                  <div>
                    <strong>Selected:</strong> {entry.selectedAlgorithmLabel}
                    {ridgeEval?.metrics.mae != null ? ` · Ridge MAE ${ridgeEval.metrics.mae} (R² ${ridgeEval.metrics.rSquared ?? '—'})` : ''}
                    {knnEval?.metrics.mae != null ? ` · KNN MAE ${knnEval.metrics.mae}` : ''}
                  </div>

                  {entry.monitoring && (
                    <div>
                      <strong>Monitoring:</strong> Error trend <code>{entry.monitoring.errorTrend}</code>
                      {entry.monitoring.monitoringNotes[0] ? ` — ${entry.monitoring.monitoringNotes[0]}` : ''}
                    </div>
                  )}

                  {topDrivers.length > 0 && (
                    <div>
                      <strong>Descriptive ridge weights (non-causal):</strong>{' '}
                      {topDrivers
                        .map((d) => `${d.label} (${d.standardizedWeight >= 0 ? '+' : ''}${d.standardizedWeight})`)
                        .join(', ')}
                    </div>
                  )}

                  {neighbors.length > 0 && (
                    <div>
                      <strong>Nearest historical analogues:</strong>{' '}
                      {neighbors
                        .map((nb) => `${nb.date}: ${nb.observedTarget} ${labelForUnit(entry.unit)} (${nb.similarityPct}% match)`)
                        .join(' · ')}
                    </div>
                  )}

                  {recentChecks.length > 0 && (
                    <div>
                      <strong>Recent Walk-Forward checks:</strong>{' '}
                      {recentChecks
                        .slice(-3)
                        .map((rc) => `${rc.predictionDate}: est ${rc.predictedValue} vs actual ${rc.actualValue}`)
                        .join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {history.length > 0 && (
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
              <strong>Persisted registry snapshots ({history.length}):</strong>{' '}
              {history
                .slice(0, 4)
                .map((h) => `${h.evaluatedAt ? h.evaluatedAt.slice(0, 16).replace('T', ' ') : 'saved'} (${h.watermark ?? '—'})`)
                .join(' · ')}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
