import { getWeeklyReportData } from '@/actions/analysis';
import { getDataQualityReport } from '@/actions/quality';
import { ReportIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { DataCompletenessPanel } from '@/components/quality/DataCompletenessPanel';
import Link from 'next/link';
import type { ReactElement } from 'react';

export const metadata = {
  title: 'Weekly Report — ELEVN',
  description: 'Weekly intelligence report — performance, training load, and recovery summary',
};

function delta(current: number | null, previous: number | null, higherIsBetter: boolean | null = null): ReactElement | null {
  if (current === null || previous === null || previous === 0) return null;
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  const positive = higherIsBetter ? pct > 0 : pct < 0;
  const arrow = pct > 0 ? '↑' : pct < 0 ? '↓' : '•';
  const label = `${arrow} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
  return (
    <span
      className={higherIsBetter == null || pct === 0 ? 'text-secondary' : positive ? 'text-success' : 'text-danger'}
      style={{ fontSize: 'var(--text-xs)', fontWeight: 600 }}
    >
      {label}{' '}
      <span className="sr-only">
        (change compared to last week)
      </span>
    </span>
  );
}

function MetricRow({
  label,
  thisVal,
  lastVal,
  unit = '',
  higherIsBetter = null,
  formatter = (v: number) => v.toFixed(1),
}: {
  label: string;
  thisVal: number | null;
  lastVal: number | null;
  unit?: string;
  higherIsBetter?: boolean | null;
  formatter?: (v: number) => string;
}) {
  return (
    <tr>
      <td className="responsive-td-primary" data-label="Metric" style={{ color: 'var(--text-secondary)' }}>{label}</td>
      <td className="mono-num" data-label="This Week" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
        {thisVal !== null ? `${formatter(thisVal)}${unit}` : <span className="text-tertiary">—</span>}
      </td>
      <td className="mono-num" data-label="Last Week" style={{ color: 'var(--text-tertiary)' }}>
        {lastVal !== null ? `${formatter(lastVal)}${unit}` : '—'}
      </td>
      <td className="mono-num" data-label="Delta" style={{ textAlign: 'right' }}>
        {thisVal !== null && lastVal !== null ? delta(thisVal, lastVal, higherIsBetter) : <span className="text-tertiary">—</span>}
      </td>
    </tr>
  );
}

export default async function ReportPage() {
  const [result, qualityResult] = await Promise.all([
    getWeeklyReportData(),
    getDataQualityReport(),
  ]);

  if (!result.success) {
    return (
      <PageErrorCard
        title="Weekly Intelligence Report"
        message={result.error || 'Could not load weekly report.'}
        category={result.category}
        backHref="/"
        backLabel="Return to Dashboard"
      />
    );
  }

  const { thisWeek, lastWeek, currentLoad, insights } = result.data;

  const noData = thisWeek.matches === 0 && thisWeek.trainingSessions === 0;

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Weekly Summary</div>
          <h1 className="page-title">Weekly Intelligence Report</h1>
          <p className="page-subtitle mono-num">
            {thisWeek.startDate} to {thisWeek.endDate}
          </p>
        </div>
        <div className="page-actions">
          <Link href="/performance?view=reports&range=7" className="btn btn-primary btn-sm">Performance report →</Link>
          <Link href="/insights" className="btn btn-secondary btn-sm">Open Intelligence</Link>
        </div>
      </div>

      {noData ? (
        <div className="empty-state">
          <div className="empty-state-icon"><ReportIcon size={22} /></div>
          <div className="empty-state-title">No data this week yet</div>
          <div className="empty-state-description">
            Log matches, training sessions, and wellness data to generate your weekly report.
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
            <Link href="/matches/new" className="btn btn-primary">Log Match</Link>
            <Link href="/training/new" className="btn btn-secondary">Log Training</Link>
          </div>
        </div>
      ) : (
        <div className="stagger-children">

          {/* ── At a Glance ── */}
          <div className="stat-grid" style={{ marginBottom: 'var(--space-6)' }}>
            <div className="card stat-card">
              <div className="card-title">Matches</div>
              <div className="card-value">{thisWeek.matches}</div>
              <div className="card-subtitle">
                this week
                {lastWeek.matches > 0 && (
                  <span className="text-tertiary"> · {lastWeek.matches} last week</span>
                )}
              </div>
            </div>

            <div className="card stat-card">
              <div className="card-title">Training Sessions</div>
              <div className="card-value">{thisWeek.trainingSessions}</div>
              <div className="card-subtitle">
                this week
                {lastWeek.trainingSessions > 0 && (
                  <span className="text-tertiary"> · {lastWeek.trainingSessions} last week</span>
                )}
              </div>
            </div>

            <div className="card stat-card">
              <div className="card-title">Training Load</div>
              <div className="card-value">{thisWeek.trainingLoad ?? '—'}</div>
              <div className="card-subtitle">
                this week · ACWR: {currentLoad.acwr !== null ? currentLoad.acwr.toFixed(2) : '—'}
              </div>
              <div style={{ marginTop: 'var(--space-2)' }}>
                <span className="badge badge-gray" style={{ fontSize: '10px' }}>
                  {currentLoad.acwrClassification}
                </span>
              </div>
            </div>

            <div className="card stat-card">
              <div className="card-title">Avg Sleep</div>
              <div className="card-value">
                {thisWeek.avgSleep !== null ? `${thisWeek.avgSleep}h` : '—'}
              </div>
              <div className="card-subtitle">
                this week
                {lastWeek.avgSleep !== null && (
                  <span className="text-tertiary"> · {lastWeek.avgSleep}h last week</span>
                )}
              </div>
            </div>
          </div>

          {/* ── This Week vs Last Week ── */}
          <section className="card" aria-labelledby="report-comp-heading" style={{ marginBottom: 'var(--space-6)' }}>
            <div className="card-header">
              <h2 id="report-comp-heading" className="card-title">This Week vs Last Week</h2>
            </div>

            <div className="table-scroll">
              <table className="data-table data-table-responsive">
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col">This Week</th>
                    <th scope="col">Last Week</th>
                    <th scope="col" style={{ textAlign: 'right' }}>Delta</th>
                  </tr>
                </thead>
                <tbody>
                  <MetricRow
                    label="Aggregate batting strike rate"
                    thisVal={thisWeek.avgBattingSR}
                    lastVal={lastWeek.avgBattingSR}
                    higherIsBetter={true}
                    formatter={(v) => v.toFixed(1)}
                  />
                  <MetricRow
                    label="Aggregate bowling economy"
                    thisVal={thisWeek.avgBowlingEcon}
                    lastVal={lastWeek.avgBowlingEcon}
                    higherIsBetter={false}
                    formatter={(v) => v.toFixed(2)}
                  />
                  <MetricRow
                    label="Training Load"
                    thisVal={thisWeek.trainingLoad}
                    lastVal={lastWeek.trainingLoad}
                    higherIsBetter={null}
                    formatter={(v) => v.toFixed(0)}
                    unit=" AU"
                  />
                  <MetricRow
                    label="Avg Sleep"
                    thisVal={thisWeek.avgSleep}
                    lastVal={lastWeek.avgSleep}
                    higherIsBetter={null}
                    formatter={(v) => v.toFixed(1)}
                    unit="h"
                  />
                  <MetricRow
                    label="Mean self-reported energy"
                    thisVal={thisWeek.avgEnergy}
                    lastVal={lastWeek.avgEnergy}
                    higherIsBetter={null}
                    formatter={(v) => v.toFixed(1)}
                    unit="/10"
                  />
                </tbody>
              </table>
            </div>
          </section>

          {/* ── Load Summary ── */}
          <section className="card" aria-labelledby="report-load-heading" style={{ marginBottom: 'var(--space-6)' }}>
            <div className="card-header">
              <h2 id="report-load-heading" className="card-title">Training Load Breakdown</h2>
            </div>
            <div className="grid-3">
              <div className="card-glass" style={{ padding: 'var(--space-4)', textAlign: 'center' }}>
                <div className="metric-label">7-day Load</div>
                <div className="metric-value mono-num" style={{ fontSize: 'var(--text-3xl)' }}>{currentLoad.load7d}</div>
                <div className="metric-unit">acute AU</div>
              </div>
              <div className="card-glass" style={{ padding: 'var(--space-4)', textAlign: 'center' }}>
                <div className="metric-label">28-day Load</div>
                <div className="metric-value mono-num" style={{ fontSize: 'var(--text-3xl)' }}>{currentLoad.load28d}</div>
                <div className="metric-unit">chronic AU</div>
              </div>
              <div className="card-glass" style={{ padding: 'var(--space-4)', textAlign: 'center' }}>
                <div className="metric-label">ACWR</div>
                <div className="metric-value mono-num" style={{ fontSize: 'var(--text-3xl)' }}>
                  {currentLoad.acwr !== null ? currentLoad.acwr.toFixed(2) : '—'}
                </div>
                <div className="metric-unit">{currentLoad.acwrClassification}</div>
              </div>
            </div>
            <div className="mono-num" style={{ marginTop: 'var(--space-4)', display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                Cricket: <strong>{currentLoad.cricketLoad7d} AU</strong>
              </div>
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                Physical: <strong>{currentLoad.physicalLoad7d} AU</strong>
              </div>
              <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                Sessions (7d): <strong>{currentLoad.totalSessions7d}</strong>
              </div>
              {currentLoad.avgRPE7d != null && (
                <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                  Avg RPE: <strong>{currentLoad.avgRPE7d}/10</strong>
                </div>
              )}
            </div>
          </section>

          {/* ── Insights This Week ── */}
          {insights.length > 0 ? (
            <section className="card" aria-labelledby="report-insights-heading" style={{ marginBottom: 'var(--space-6)' }}>
              <div className="card-header">
                <h2 id="report-insights-heading" className="card-title">ELEVN Insights This Week</h2>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                {insights.map(insight => (
                  <div key={insight.id} className="insight-card card" style={{ padding: 'var(--space-4)' }}>
                    <div className="insight-category text-brand">
                      {insight.category}
                    </div>
                    <h3 className="insight-title">{insight.title}</h3>
                    {insight.explanation && (
                      <div className="insight-body">{insight.explanation}</div>
                    )}
                    <div className="insight-footer">
                      <span className={`badge badge-confidence-${insight.confidence}`}>
                        {insight.confidence} confidence
                      </span>
                      {insight.matchId && (
                        <Link href={`/matches/${insight.matchId}?returnTo=%2Freport`} className="btn btn-ghost btn-sm" style={{ fontSize: '11px' }}>
                          View Match →
                        </Link>
                      )}
                      <Link href={`/insights?insight=${encodeURIComponent(insight.id)}`} className="btn btn-ghost btn-sm" style={{ fontSize: '11px' }}>
                        Inspect →
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : (
            <section className="card" aria-labelledby="report-insights-empty-heading" style={{ marginBottom: 'var(--space-6)' }}>
              <div className="card-header">
                <h2 id="report-insights-empty-heading" className="card-title">ELEVN Insights This Week</h2>
              </div>
              <div style={{ color: 'var(--text-tertiary)', fontSize: 'var(--text-sm)', fontStyle: 'italic', padding: 'var(--space-3) 0' }}>
                No insights generated this week yet. Insights are created when matches are logged.
              </div>
            </section>
          )}

          <div style={{ textAlign: 'center', paddingBottom: 'var(--space-6)' }}>
            <Link href="/insights" className="btn btn-ghost btn-sm">View All Insights →</Link>
          </div>
        </div>
      )}

      {qualityResult.success && (
        <DataCompletenessPanel report={qualityResult.data} />
      )}
    </div>
  );
}
