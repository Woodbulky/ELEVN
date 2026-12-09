'use client';

import { humanizeCodes, labelForCode } from '@/lib/display-labels';
import { useMemo, useState, useTransition } from 'react';
import type {
  ContextualRelationshipBundle,
  PerformanceRelationshipEvidence,
  RelationshipCategoryCode,
  RelationshipEligibilityStatus,
} from '@/services/relationships/types';

function eligibilityBadgeClass(status: RelationshipEligibilityStatus): string {
  switch (status) {
    case 'ROBUST_HISTORICAL_ASSOCIATION':
    case 'SUPPORTED_HISTORICAL_ASSOCIATION':
      return 'badge-green';
    case 'EXPLORATORY_PATTERN':
      return 'badge-yellow';
    case 'INSUFFICIENT_EVIDENCE':
      return 'badge-blue';
    default:
      return 'badge-gray';
  }
}

function formatEligibilityLabel(status: RelationshipEligibilityStatus): string {
  return status.replaceAll('_', ' ');
}

function formatNum(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return Number(value.toFixed(digits)).toString();
}

const CATEGORY_LABELS: Array<{ code: 'ALL' | RelationshipCategoryCode; label: string }> = [
  { code: 'ALL', label: 'All Categories (A–G)' },
  { code: 'A', label: 'A · Cricket Training' },
  { code: 'B', label: 'B · Physical Training' },
  { code: 'C', label: 'C · Sleep & Recovery' },
  { code: 'D', label: 'D · Nutrition (Completeness-Gated)' },
  { code: 'E', label: 'E · Training Load' },
  { code: 'G', label: 'G · Goal Alignment' },
];

type ExplorerTab = 'hypotheses' | 'inspector' | 'stratification' | 'multivariable';

function RelationshipScatterSvg({ evidence }: { evidence: PerformanceRelationshipEvidence }) {
  const points = evidence.pairedObservations;
  if (points.length === 0) {
    return (
      <div style={{ padding: 'var(--space-6)', textAlign: 'center', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        No matched predictor–outcome pairs available in this context for scatter plotting.
      </div>
    );
  }

  const width = 460;
  const height = 240;
  const padLeft = 48;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const xs = points.map((p) => p.xValue);
  const ys = points.map((p) => p.yValue);
  let minX = Math.min(...xs);
  let maxX = Math.max(...xs);
  let minY = Math.min(...ys);
  let maxY = Math.max(...ys);

  if (maxX === minX) {
    minX -= 1;
    maxX += 1;
  } else {
    const pad = (maxX - minX) * 0.08;
    minX -= pad;
    maxX += pad;
  }
  if (maxY === minY) {
    minY -= 1;
    maxY += 1;
  } else {
    const pad = (maxY - minY) * 0.1;
    minY -= pad;
    maxY += pad;
  }

  const scaleX = (x: number) => padLeft + ((x - minX) / (maxX - minX)) * plotW;
  const scaleY = (y: number) => padTop + plotH - ((y - minY) / (maxY - minY)) * plotH;

  const canShowFitLine =
    (evidence.eligibilityStatus === 'SUPPORTED_HISTORICAL_ASSOCIATION' ||
      evidence.eligibilityStatus === 'ROBUST_HISTORICAL_ASSOCIATION') &&
    evidence.relationshipEstimate.linearRegression != null;

  const reg = evidence.relationshipEstimate.linearRegression;
  let lineCoords: { x1: number; y1: number; x2: number; y2: number } | null = null;
  if (canShowFitLine && reg) {
    const yStart = reg.intercept + reg.slope * minX;
    const yEnd = reg.intercept + reg.slope * maxX;
    lineCoords = {
      x1: scaleX(minX),
      y1: Math.max(padTop, Math.min(padTop + plotH, scaleY(yStart))),
      x2: scaleX(maxX),
      y2: Math.max(padTop, Math.min(padTop + plotH, scaleY(yEnd))),
    };
  }

  return (
    <div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block', background: 'var(--surface-base)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-subtle)' }}
        role="img"
        aria-label={`Scatter plot of ${evidence.predictorLabel} versus ${evidence.outcomeLabel}`}
      >
        {/* Grid */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = padTop + plotH * frac;
          return (
            <line
              key={`gy-${frac}`}
              x1={padLeft}
              y1={y}
              x2={width - padRight}
              y2={y}
              stroke="var(--border-subtle)"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          );
        })}
        <line x1={padLeft} y1={padTop} x2={padLeft} y2={padTop + plotH} stroke="var(--border-strong)" strokeWidth={1.2} />
        <line x1={padLeft} y1={padTop + plotH} x2={width - padRight} y2={padTop + plotH} stroke="var(--border-strong)" strokeWidth={1.2} />

        {/* Y axis labels */}
        <text x={padLeft - 6} y={padTop + 8} textAnchor="end" fontSize="10" fill="var(--text-secondary)">
          {formatNum(maxY, 1)}
        </text>
        <text x={padLeft - 6} y={padTop + plotH} textAnchor="end" fontSize="10" fill="var(--text-secondary)">
          {formatNum(minY, 1)}
        </text>

        {/* X axis labels */}
        <text x={padLeft} y={height - 16} textAnchor="start" fontSize="10" fill="var(--text-secondary)">
          {formatNum(minX, 1)}
        </text>
        <text x={width - padRight} y={height - 16} textAnchor="end" fontSize="10" fill="var(--text-secondary)">
          {formatNum(maxX, 1)}
        </text>
        <text x={padLeft + plotW / 2} y={height - 4} textAnchor="middle" fontSize="10" fontWeight="600" fill="var(--text-primary)">
          {evidence.predictorLabel} ({evidence.predictorUnit})
        </text>

        {/* Supported regression trend line (hidden when exploratory or insufficient) */}
        {lineCoords && (
          <line
            x1={lineCoords.x1}
            y1={lineCoords.y1}
            x2={lineCoords.x2}
            y2={lineCoords.y2}
            stroke="var(--brand-primary)"
            strokeWidth={2}
            strokeDasharray="5 3"
          />
        )}

        {/* Data points */}
        {points.map((pt, idx) => (
          <circle
            key={`${pt.sourceOutcomeId}-${idx}`}
            cx={scaleX(pt.xValue)}
            cy={scaleY(pt.yValue)}
            r={4.2}
            fill="var(--brand-primary)"
            fillOpacity={0.82}
            stroke="#f8f7ef"
            strokeWidth={1.2}
          >
            <title>
              {`${pt.factorDate} -> ${pt.date}: ${pt.xValue} ${evidence.predictorUnit} -> ${pt.yValue} ${evidence.outcomeUnit} (${pt.contextLabel})`}
            </title>
          </circle>
        ))}
      </svg>
      <p style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: 'var(--space-2)' }}>
        {canShowFitLine
          ? `OLS reference line shown for historical visualization (${evidence.eligibilityStatus.replaceAll('_', ' ')}; observational slope = ${formatNum(reg?.slope, 3)}). Does not establish causation.`
          : `Linear trend line suppressed — current eligibility status is ${formatEligibilityLabel(evidence.eligibilityStatus)}. Requires SUPPORTED or ROBUST historical evidence.`}
      </p>
    </div>
  );
}

export function RelationshipExplorerClient({
  initialBundle,
}: {
  initialBundle: ContextualRelationshipBundle;
}) {
  const [bundle, setBundle] = useState<ContextualRelationshipBundle>(initialBundle);
  const [activeTab, setActiveTab] = useState<ExplorerTab>('hypotheses');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | RelationshipCategoryCode>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | RelationshipEligibilityStatus>('ALL');
  const [predictorFilter, setPredictorFilter] = useState<string>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<string>('ALL');
  const [includeExploratoryLags, setIncludeExploratoryLags] = useState<boolean>(false);
  const [selectedHypothesisId, setSelectedHypothesisId] = useState<string>(
    initialBundle.prioritizedFindings[0]?.hypothesisId ?? initialBundle.evaluations[0]?.hypothesisId ?? ''
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const predictorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const ev of bundle.evaluations) map.set(ev.predictorMetricId, ev.predictorLabel);
    return [...map.entries()];
  }, [bundle.evaluations]);

  const outcomeOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const ev of bundle.evaluations) map.set(ev.outcomeMetricId, ev.outcomeLabel);
    return [...map.entries()];
  }, [bundle.evaluations]);

  const filteredEvaluations = useMemo(() => {
    return bundle.prioritizedFindings.filter((ev) => {
      if (categoryFilter !== 'ALL' && ev.categoryCode !== categoryFilter) return false;
      if (statusFilter !== 'ALL' && ev.eligibilityStatus !== statusFilter) return false;
      if (predictorFilter !== 'ALL' && ev.predictorMetricId !== predictorFilter) return false;
      if (outcomeFilter !== 'ALL' && ev.outcomeMetricId !== outcomeFilter) return false;
      return true;
    });
  }, [bundle.prioritizedFindings, categoryFilter, statusFilter, predictorFilter, outcomeFilter]);

  const activeEvidence = useMemo(() => {
    return (
      filteredEvaluations.find((ev) => ev.hypothesisId === selectedHypothesisId) ??
      filteredEvaluations[0] ??
      bundle.prioritizedFindings[0] ??
      null
    );
  }, [filteredEvaluations, bundle.prioritizedFindings, selectedHypothesisId]);

  function refreshFromServer(nextIncludeLags: boolean) {
    setErrorMessage(null);
    setStatusMessage(null);
    startTransition(async () => {
      try {
        const params = new URLSearchParams({
          effectiveAt: bundle.effectiveAt,
          includeExploratoryLags: nextIncludeLags ? 'true' : 'false',
          includeMultivariable: 'true',
          includeHistory: 'true',
        });
        if (bundle.filterApplied.format) params.set('format', bundle.filterApplied.format);
        if (bundle.filterApplied.ballType) params.set('ballType', bundle.filterApplied.ballType);
        if (bundle.filterApplied.pitchType) params.set('pitchType', bundle.filterApplied.pitchType);
        if (bundle.filterApplied.matchEnvironment) params.set('matchEnvironment', bundle.filterApplied.matchEnvironment);

        const res = await fetch(`/api/analytics/relationships?${params.toString()}`, { cache: 'no-store' });
        const payload = (await res.json()) as {
          success?: boolean;
          data?: { contextualIntelligence?: ContextualRelationshipBundle };
          error?: string;
        };
        if (!res.ok || !payload.success || !payload.data?.contextualIntelligence) {
          setErrorMessage(payload.error || 'Could not refresh relationship explorer data.');
          return;
        }
        setBundle(payload.data.contextualIntelligence);
        setIncludeExploratoryLags(nextIncludeLags);
        setStatusMessage(
          nextIncludeLags
            ? 'Loaded contextual relationships including exploratory lag sensitivity (BH-FDR adjusted).'
            : 'Loaded planned primary relationship evaluations.'
        );
      } catch {
        setErrorMessage('Network error reloading contextual relationships.');
      }
    });
  }

  function handleEvaluateAndSaveSnapshot() {
    setErrorMessage(null);
    setStatusMessage(null);
    startTransition(async () => {
      try {
        const res = await fetch('/api/analytics/relationships', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'evaluate',
            effectiveAt: bundle.effectiveAt,
            cricketFilter: bundle.filterApplied,
            force: true,
          }),
        });
        const payload = (await res.json()) as {
          success?: boolean;
          deduped?: boolean;
          snapshot?: { watermark: string; evaluatedAt: string };
          contextualIntelligence?: ContextualRelationshipBundle;
          data?: { contextualIntelligence?: ContextualRelationshipBundle };
          error?: string;
        };
        const updatedBundle = payload.contextualIntelligence ?? payload.data?.contextualIntelligence;
        if (!res.ok || !payload.success || !updatedBundle) {
          setErrorMessage(payload.error || 'Could not persist relationship KB snapshot.');
          return;
        }
        setBundle(updatedBundle);
        setStatusMessage(
          `Saved Knowledge Base evaluation snapshot (watermark ${payload.snapshot?.watermark ?? 'updated'}).`
        );
      } catch {
        setErrorMessage('Network error persisting relationship KB snapshot.');
      }
    });
  }

  function resetLocalFilters() {
    setCategoryFilter('ALL');
    setStatusFilter('ALL');
    setPredictorFilter('ALL');
    setOutcomeFilter('ALL');
  }

  return (
    <section
      id="relationship-explorer"
      aria-labelledby="relationship-explorer-heading"
      style={{ marginTop: 'var(--space-4)', marginBottom: 'var(--space-6)', minWidth: 0, maxWidth: '100%' }}
    >
      {/* Header & Epistemic Notice */}
      <div className="card" style={{ marginBottom: 'var(--space-4)', minWidth: 0, maxWidth: '100%' }}>
        <div className="card-header" style={{ alignItems: 'flex-start', gap: 'var(--space-3)' }}>
          <div style={{ minWidth: 0, flex: '1 1 260px' }}>
            <div className="page-header-eyebrow">
              Contextual Relationship Engine · {bundle.dataClass === 'DEMO' ? 'Demo data' : 'Your data'}
            </div>
            <h2 id="relationship-explorer-heading" style={{ fontSize: 'var(--text-xl)', fontWeight: 700, color: 'var(--text-primary)' }}>
              Contextual Performance Relationship Explorer
            </h2>
            <p className="report-note" style={{ marginTop: 'var(--space-1)' }}>
              {bundle.epistemicGuardrail}
            </p>
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => refreshFromServer(!includeExploratoryLags)}
              disabled={isPending}
            >
              {includeExploratoryLags ? 'Hide Exploratory Lags' : 'Run Exploratory Multi-Lag'}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleEvaluateAndSaveSnapshot}
              disabled={isPending}
            >
              {isPending ? 'Evaluating…' : 'Evaluate & Save KB Snapshot'}
            </button>
          </div>
        </div>

        {/* Summary Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(125px, 100%), 1fr))',
            gap: 'var(--space-2)',
            marginTop: 'var(--space-3)',
          }}
        >
          {[
            ['Hypotheses', bundle.summaryCounts.hypothesesRegistered],
            ['Robust', bundle.summaryCounts.robustCount],
            ['Supported', bundle.summaryCounts.supportedCount],
            ['Exploratory', bundle.summaryCounts.exploratoryCount],
            ['Insufficient Data', bundle.summaryCounts.insufficientCount],
            ['Not Evaluable', bundle.summaryCounts.notEvaluableCount],
          ].map(([label, count]) => (
            <div
              key={String(label)}
              style={{
                padding: 'var(--space-2) var(--space-3)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--surface-base)',
              }}
            >
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>{label}</div>
              <div style={{ fontSize: 'var(--text-lg)', fontWeight: 700, color: 'var(--text-primary)' }}>{count}</div>
            </div>
          ))}
        </div>

        {/* Filter Controls */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(165px, 100%), 1fr))',
            gap: 'var(--space-2)',
            marginTop: 'var(--space-4)',
            alignItems: 'end',
          }}
        >
          <label style={{ fontSize: 'var(--text-xs)', display: 'grid', gap: 4, minWidth: 0 }}>
            Category (A–G)
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | RelationshipCategoryCode)}
              aria-label="Filter by relationship category"
              style={{ width: '100%', minWidth: 0, maxWidth: '100%' }}
            >
              {CATEGORY_LABELS.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>

          <label style={{ fontSize: 'var(--text-xs)', display: 'grid', gap: 4, minWidth: 0 }}>
            Eligibility Tier
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | RelationshipEligibilityStatus)}
              aria-label="Filter by eligibility tier"
              style={{ width: '100%', minWidth: 0, maxWidth: '100%' }}
            >
              <option value="ALL">All Eligibility Tiers</option>
              <option value="ROBUST_HISTORICAL_ASSOCIATION">Robust Historical Association</option>
              <option value="SUPPORTED_HISTORICAL_ASSOCIATION">Supported Historical Association</option>
              <option value="EXPLORATORY_PATTERN">Exploratory Pattern</option>
              <option value="INSUFFICIENT_EVIDENCE">Insufficient Evidence</option>
              <option value="NOT_EVALUABLE">Not Evaluable</option>
            </select>
          </label>

          <label style={{ fontSize: 'var(--text-xs)', display: 'grid', gap: 4, minWidth: 0 }}>
            Predictor Variable
            <select
              value={predictorFilter}
              onChange={(e) => setPredictorFilter(e.target.value)}
              aria-label="Filter by predictor variable"
              style={{ width: '100%', minWidth: 0, maxWidth: '100%' }}
            >
              <option value="ALL">All Predictors</option>
              {predictorOptions.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <label style={{ fontSize: 'var(--text-xs)', display: 'grid', gap: 4, minWidth: 0 }}>
            Outcome Variable
            <select
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value)}
              aria-label="Filter by outcome variable"
              style={{ width: '100%', minWidth: 0, maxWidth: '100%' }}
            >
              <option value="ALL">All Outcomes</option>
              {outcomeOptions.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <button type="button" className="btn btn-secondary btn-sm" onClick={resetLocalFilters}>
            Reset Hypothesis Filters
          </button>
        </div>

        {/* Sub-view Tabs */}
        <div
          role="tablist"
          aria-label="Relationship explorer sections"
          style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 'var(--space-4)', borderTop: '1px solid var(--border-subtle)', paddingTop: 'var(--space-3)' }}
        >
          {(
            [
              ['hypotheses', `Prioritized Hypotheses (${filteredEvaluations.length})`],
              ['inspector', 'Scatter, Quantiles & Robustness'],
              ['stratification', 'Context Stratification (Cat F)'],
              ['multivariable', `Multivariable & KB History (${bundle.history.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              className={`btn btn-sm ${activeTab === id ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setActiveTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {statusMessage && (
        <div
          role="status"
          className="card"
          style={{
            marginBottom: 'var(--space-4)',
            padding: 'var(--space-3)',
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
            marginBottom: 'var(--space-4)',
            padding: 'var(--space-3)',
            borderColor: 'var(--color-danger)',
            background: 'var(--color-danger-soft)',
            fontSize: 'var(--text-xs)',
            fontWeight: 600,
          }}
        >
          {errorMessage}
        </div>
      )}

      {/* TAB 1: PRIORITIZED HYPOTHESES */}
      {activeTab === 'hypotheses' && (
        <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
          {filteredEvaluations.length === 0 ? (
            <div className="card">
              <p className="report-note">No hypotheses match the current filter selection. Reset hypothesis filters to inspect all registered evaluations.</p>
            </div>
          ) : (
            filteredEvaluations.map((ev) => (
              <article key={ev.id} className="card">
                <div className="card-header" style={{ alignItems: 'flex-start', gap: 'var(--space-2)' }}>
                  <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                    <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center', marginBottom: 4 }}>
                      <span className={`badge ${eligibilityBadgeClass(ev.eligibilityStatus)}`}>
                        {formatEligibilityLabel(ev.eligibilityStatus)}
                      </span>
                      <span className="badge badge-gray">Category {ev.categoryCode}</span>
                      <span className="badge badge-gray">
                        n={ev.observationCount} (min {ev.minRequiredSampleSize})
                      </span>
                      <span className="badge badge-gray">Priority Score: {formatNum(ev.prioritizationRankScore, 1)}</span>
                      {ev.goalAligned && <span className="badge badge-cyan">Goal Aligned</span>}
                      {ev.priorityAligned && <span className="badge badge-blue">Priority Aligned</span>}
                      {ev.confoundingAudit.directionReversedOrCollapsedWhenStratified && (
                        <span className="badge badge-red">Confounder Alert (Simpson Split)</span>
                      )}
                      {ev.robustnessResults.evaluated && (
                        <span className={`badge ${ev.robustnessResults.classification === 'outlier_driven' ? 'badge-red' : 'badge-gray'}`}>
                          LOO: {ev.robustnessResults.classification.replaceAll('_', ' ')}
                        </span>
                      )}
                    </div>
                    <h3 style={{ fontSize: 'var(--text-base)', fontWeight: 700, color: 'var(--text-primary)' }}>
                      {ev.name}
                    </h3>
                    <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: 2 }}>
                      {ev.athleteQuestion}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSelectedHypothesisId(ev.hypothesisId);
                      setActiveTab('inspector');
                    }}
                  >
                    Inspect Plot &amp; Evidence →
                  </button>
                </div>

                <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-primary)', marginTop: 'var(--space-2)' }}>
                  {ev.plainLanguageConclusion}
                </p>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                    gap: 'var(--space-2)',
                    marginTop: 'var(--space-3)',
                    fontSize: 'var(--text-xs)',
                  }}
                >
                  <div>
                    <span style={{ color: 'var(--text-tertiary)' }}>Pearson r: </span>
                    <strong>{formatNum(ev.relationshipEstimate.pearson?.r, 3)}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--text-tertiary)' }}>Spearman ρ: </span>
                    <strong>{formatNum(ev.relationshipEstimate.spearman?.r, 3)}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--text-tertiary)' }}>Kendall τb: </span>
                    <strong>{formatNum(ev.relationshipEstimate.kendall?.tauB, 3)}</strong>
                  </div>
                  <div>
                    <span style={{ color: 'var(--text-tertiary)' }}>Holm p / FDR q: </span>
                    <strong>
                      {formatNum(ev.relationshipEstimate.holmAdjustedPValue, 3)} / {formatNum(ev.relationshipEstimate.fdrAdjustedPValue, 3)}
                    </strong>
                  </div>
                </div>

                <div style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: 'var(--space-2)' }}>
                  Context: {ev.contextLabel} ({ev.contextMatchTier.replaceAll('_', ' ')}) · Same-day excluded: {ev.missingDataSummary.excludedSameDayAmbiguousCount} · Unrated RPE excluded: {ev.missingDataSummary.excludedUnratedLoadCount} · Missing factor excluded: {ev.missingDataSummary.excludedMissingFactorCount}
                </div>
              </article>
            ))
          )}
        </div>
      )}

      {/* TAB 2: SCATTER, QUANTILES & ROBUSTNESS */}
      {activeTab === 'inspector' && activeEvidence && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 'var(--space-4)' }}>
          <div className="card" style={{ minWidth: 0, maxWidth: '100%' }}>
            <div className="card-header" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
              <label style={{ fontSize: 'var(--text-xs)', display: 'grid', gap: 4, flex: '1 1 240px', minWidth: 0 }}>
                Select Evaluated Hypothesis
                <select
                  value={activeEvidence.hypothesisId}
                  onChange={(e) => setSelectedHypothesisId(e.target.value)}
                  aria-label="Select relationship hypothesis to inspect"
                  style={{ width: '100%', minWidth: 0, maxWidth: '100%' }}
                >
                  {filteredEvaluations.map((ev) => (
                    <option key={ev.id} value={ev.hypothesisId}>
                      [{labelForCode(ev.eligibilityStatus)}] {ev.name} (n={ev.observationCount})
                    </option>
                  ))}
                </select>
              </label>
              <span className={`badge ${eligibilityBadgeClass(activeEvidence.eligibilityStatus)}`}>
                {formatEligibilityLabel(activeEvidence.eligibilityStatus)} · Confidence {activeEvidence.evidenceConfidence}
              </span>
            </div>
            <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-primary)', marginTop: 'var(--space-2)' }}>
              {activeEvidence.plainLanguageConclusion}
            </p>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(280px, 100%), 1fr))',
              gap: 'var(--space-4)',
            }}
          >
            {/* Scatter Plot Card */}
            <div className="card">
              <div className="card-header">
                <div className="card-title">Matched Observation Scatter ({activeEvidence.observationCount} pairs)</div>
              </div>
              <RelationshipScatterSvg evidence={activeEvidence} />
            </div>

            {/* Descriptive Quantile Buckets */}
            <div className="card">
              <div className="card-header">
                <div className="card-title">Quantile Group Comparison</div>
              </div>
              {activeEvidence.relationshipEstimate.groupedComparison ? (
                <div style={{ display: 'grid', gap: 'var(--space-2)' }}>
                  <p style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                    {activeEvidence.relationshipEstimate.groupedComparison.method} · Extreme mean diff:{' '}
                    <strong>{formatNum(activeEvidence.relationshipEstimate.groupedComparison.meanDifferenceExtremeBuckets, 2)}</strong> · Median diff:{' '}
                    <strong>{formatNum(activeEvidence.relationshipEstimate.groupedComparison.medianDifferenceExtremeBuckets, 2)}</strong>
                  </p>
                  {activeEvidence.relationshipEstimate.groupedComparison.buckets.map((b) => (
                    <div
                      key={b.groupLabel}
                      style={{
                        padding: 'var(--space-2)',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-sm)',
                        fontSize: 'var(--text-xs)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                        <span>{b.groupLabel} [{formatNum(b.rangeMin, 1)}–{formatNum(b.rangeMax, 1)} {activeEvidence.predictorUnit}]</span>
                        <span>n={b.count}</span>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                        Mean: <strong>{formatNum(b.mean, 2)}</strong> · Median: <strong>{formatNum(b.median, 2)}</strong> · MAD: {formatNum(b.mad, 2)} · IQR: {formatNum(b.iqr, 2)}
                      </div>
                    </div>
                  ))}
                  <p style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>
                    {activeEvidence.relationshipEstimate.groupedComparison.alternateThresholdShiftNote}
                  </p>
                  <p style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>
                    {activeEvidence.relationshipEstimate.groupedComparison.arbitraryThresholdWarning}
                  </p>
                </div>
              ) : (
                <p className="report-note">Quantile bucket comparison requires at least 3 matched observations with predictor spread.</p>
              )}
            </div>
          </div>

          {/* Statistical Breakdown, Confounding, Stability & Missing Data Audit */}
          <div className="card">
            <div className="card-header">
              <div className="card-title">Statistical, Confounding, Stability &amp; Selection-Bias Audit</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--space-3)', fontSize: 'var(--text-xs)' }}>
              <div style={{ padding: 'var(--space-2)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)' }}>
                <strong>Confounding Audit</strong>
                <p style={{ color: 'var(--text-secondary)', marginTop: 4 }}>{humanizeCodes(activeEvidence.confoundingAudit.summary)}</p>
                {activeEvidence.confoundingAudit.identifiedConfounders.length > 0 && (
                  <p style={{ color: 'var(--text-tertiary)', marginTop: 4 }}>
                    Confounders tracked: {activeEvidence.confoundingAudit.identifiedConfounders.join(', ')}
                  </p>
                )}
              </div>

              <div style={{ padding: 'var(--space-2)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)' }}>
                <strong>Outlier LOO Robustness</strong>
                <p style={{ color: 'var(--text-secondary)', marginTop: 4 }}>{humanizeCodes(activeEvidence.robustnessResults.summary)}</p>
                {activeEvidence.robustnessResults.mostInfluentialDate && (
                  <p style={{ color: 'var(--text-tertiary)', marginTop: 4 }}>
                    Most influential: {activeEvidence.robustnessResults.mostInfluentialDate} (Δr max {formatNum(activeEvidence.robustnessResults.maxAbsDeltaR, 3)})
                  </p>
                )}
              </div>

              <div style={{ padding: 'var(--space-2)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)' }}>
                <strong>Temporal Stability</strong>
                <p style={{ color: 'var(--text-secondary)', marginTop: 4 }}>{humanizeCodes(activeEvidence.stabilityResults.summary)}</p>
                {activeEvidence.stabilityResults.earlyPeriod && activeEvidence.stabilityResults.recentPeriod && (
                  <p style={{ color: 'var(--text-tertiary)', marginTop: 4 }}>
                    Early ({activeEvidence.stabilityResults.earlyPeriod.sampleSize}): r={formatNum(activeEvidence.stabilityResults.earlyPeriod.pearsonR, 2)} · Recent ({activeEvidence.stabilityResults.recentPeriod.sampleSize}): r={formatNum(activeEvidence.stabilityResults.recentPeriod.pearsonR, 2)}
                  </p>
                )}
              </div>

              <div style={{ padding: 'var(--space-2)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)' }}>
                <strong>Missing-Data &amp; Same-Day Audit</strong>
                <p style={{ color: 'var(--text-secondary)', marginTop: 4 }}>
                  Candidate events: {activeEvidence.missingDataSummary.totalCandidateEvents} · Paired: {activeEvidence.missingDataSummary.pairedObservationsCount} · Completeness: {activeEvidence.missingDataSummary.factorCompletenessPct}% ({activeEvidence.missingDataSummary.selectionBiasRisk} selection risk)
                </p>
                {activeEvidence.missingDataSummary.selectionBiasNotes.map((n) => (
                  <p key={n} style={{ color: 'var(--text-tertiary)', marginTop: 2 }}>{n}</p>
                ))}
              </div>
            </div>

            {activeEvidence.lagSensitivitySeries.length > 0 && (
              <div style={{ marginTop: 'var(--space-3)' }}>
                <strong style={{ fontSize: 'var(--text-xs)' }}>Exploratory Multi-Lag Sensitivity (BH-FDR Controlled)</strong>
                <div className="report-table-wrap" style={{ marginTop: 'var(--space-2)' }}>
                  <table className="report-table">
                    <thead>
                      <tr>
                        <th>Lag Window</th>
                        <th>Sample (n)</th>
                        <th>Pearson r</th>
                        <th>Spearman ρ</th>
                        <th>Raw p</th>
                        <th>BH-FDR q</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeEvidence.lagSensitivitySeries.map((lag) => (
                        <tr key={lag.lagLabel}>
                          <td>{lag.lagLabel}</td>
                          <td>{lag.sampleSize}</td>
                          <td>{formatNum(lag.pearsonR, 3)}</td>
                          <td>{formatNum(lag.spearmanR, 3)}</td>
                          <td>{formatNum(lag.pValueRaw, 3)}</td>
                          <td>{formatNum(lag.pValueFdrAdjusted, 3)}</td>
                          <td>{formatEligibilityLabel(lag.eligibleStatus)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeEvidence.comparableMatchPeers.length > 0 && (
              <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-xs)' }}>
                <strong>Nearest Comparable Historical Matches:</strong>
                <ul style={{ marginTop: 4, paddingLeft: 18, color: 'var(--text-secondary)' }}>
                  {activeEvidence.comparableMatchPeers.map((peer) => (
                    <li key={peer.matchId}>
                      {peer.date} {peer.opponent ? `vs ${peer.opponent}` : ''} — {peer.contextLabel} (
                      {peer.outcome.runs != null ? `${peer.outcome.runs} runs` : 'batting N/A'}
                      {peer.outcome.wickets != null ? `, ${peer.outcome.wickets} wkts` : ''})
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              <strong>Monitoring &amp; Next Evidence Guidance:</strong> {activeEvidence.monitoringSuggestion} {activeEvidence.additionalDataGuidance}
              <ul style={{ marginTop: 4, paddingLeft: 18, color: 'var(--text-tertiary)' }}>
                {activeEvidence.limitations.map((lim) => (
                  <li key={lim}>{lim}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: CATEGORY F CONTEXT STRATIFICATION */}
      {activeTab === 'stratification' && (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div className="card">
            <div className="card-header">
              <div className="card-title">Category F · Batting Context Stratification (Isolated by Format / Ball / Pitch / Environment)</div>
            </div>
            {bundle.contextStratifications.battingByContext.length === 0 ? (
              <p className="report-note">No batting context groups recorded up to {bundle.effectiveAt}.</p>
            ) : (
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Context Group</th>
                      <th>Match Tier</th>
                      <th>Sample (n)</th>
                      <th>Runs Mean</th>
                      <th>Runs Median</th>
                      <th>Runs MAD</th>
                      <th>Limitations</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bundle.contextStratifications.battingByContext.map((row) => (
                      <tr key={row.contextSignature}>
                        <td>{row.contextLabel}</td>
                        <td>{row.matchTier.replaceAll('_', ' ')}</td>
                        <td>{row.sampleSize}</td>
                        <td>{formatNum(row.outcomeMean, 2)}</td>
                        <td>{formatNum(row.outcomeMedian, 2)}</td>
                        <td>{formatNum(row.outcomeMad, 2)}</td>
                        <td>{row.contextLimitations.join(' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">Category F · Bowling Context Stratification (Isolated by Style / Format / Ball / Pitch)</div>
            </div>
            {bundle.contextStratifications.bowlingByContext.length === 0 ? (
              <p className="report-note">No bowling context groups recorded up to {bundle.effectiveAt}.</p>
            ) : (
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Context Group</th>
                      <th>Match Tier</th>
                      <th>Sample (n)</th>
                      <th>Economy Mean</th>
                      <th>Economy Median</th>
                      <th>Economy MAD</th>
                      <th>Limitations</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bundle.contextStratifications.bowlingByContext.map((row) => (
                      <tr key={row.contextSignature}>
                        <td>{row.contextLabel}</td>
                        <td>{row.matchTier.replaceAll('_', ' ')}</td>
                        <td>{row.sampleSize}</td>
                        <td>{formatNum(row.outcomeMean, 2)}</td>
                        <td>{formatNum(row.outcomeMedian, 2)}</td>
                        <td>{formatNum(row.outcomeMad, 2)}</td>
                        <td>{row.contextLimitations.join(' ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: MULTIVARIABLE MODELS & KB HISTORY */}
      {activeTab === 'multivariable' && (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          <div className="card">
            <div className="card-header">
              <div className="card-title">Constrained Multivariable Exploratory Models (OLS / L2 Ridge with VIF Audit)</div>
            </div>
            <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
              {bundle.multivariableModels.map((mv) => (
                <div
                  key={mv.targetMetricId}
                  style={{
                    padding: 'var(--space-3)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: 'var(--text-xs)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <strong>
                      {mv.targetLabel} · {mv.contextLabel}
                    </strong>
                    <span className={`badge ${mv.method === 'suppressed' ? 'badge-gray' : 'badge-yellow'}`}>
                      {mv.method.replaceAll('_', ' ')} (n={mv.sampleSize}, p={mv.predictorCount})
                    </span>
                  </div>
                  <p style={{ color: 'var(--text-secondary)', marginTop: 4 }}>{humanizeCodes(mv.summary)}</p>
                  {mv.blockReason && (
                    <p style={{ color: 'var(--text-tertiary)', marginTop: 4 }}>Suppression rationale: {mv.blockReason}</p>
                  )}
                  {mv.coefficients.length > 0 && (
                    <div className="report-table-wrap" style={{ marginTop: 'var(--space-2)' }}>
                      <table className="report-table">
                        <thead>
                          <tr>
                            <th>Predictor</th>
                            <th>Standardized β</th>
                            <th>Raw Slope</th>
                            <th>VIF</th>
                          </tr>
                        </thead>
                        <tbody>
                          {mv.coefficients.map((c) => (
                            <tr key={c.variableId}>
                              <td>{c.label}</td>
                              <td>{formatNum(c.standardizedBeta, 3)}</td>
                              <td>{formatNum(c.rawSlope, 3)}</td>
                              <td>{formatNum(c.vif, 2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title">Knowledge Base Evaluation Snapshots (Watermark-Gated)</div>
            </div>
            {bundle.history.length === 0 ? (
              <p className="report-note">
                No Knowledge Base relationship evaluation snapshots persisted yet. Click &ldquo;Evaluate &amp; Save KB Snapshot&rdquo; above to archive a reproducible run.
              </p>
            ) : (
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Effective Date</th>
                      <th>Evaluated At</th>
                      <th>Data version</th>
                      <th>Supported</th>
                      <th>Exploratory</th>
                      <th>Insufficient</th>
                      <th>Top Finding</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bundle.history.map((h) => (
                      <tr key={h.jobId}>
                        <td>{h.effectiveAt}</td>
                        <td>{h.evaluatedAt.slice(0, 19).replace('T', ' ')}</td>
                        <td>{String(h.watermark).slice(0, 8)}</td>
                        <td>{h.supportedCount}</td>
                        <td>{h.exploratoryCount}</td>
                        <td>{h.insufficientCount}</td>
                        <td>{h.topFindingTitle ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
