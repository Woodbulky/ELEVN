'use client';

import { labelForUnit } from '@/lib/display-labels';
import { useState } from 'react';
import { fmt, type Plot, type Point } from '@/services/reporting/model';
import { TrainingCalendar } from './TrainingCalendar';
import { formatDate } from '@/lib/format';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Chart labels that are calendar dates read as "8 Dec 2026"; other labels pass through. */
function dateLabel(label: string): string {
  return ISO_DATE.test(label) ? formatDate(label) : label;
}

function SinglePlotCard({ plot, compact }: { plot: Plot; compact?: boolean }) {
  const [page, setPage] = useState(0);
  const [active, setActive] = useState(0);

  if (plot.kind === 'calendar' || plot.title === 'Logged training days') {
    return (
      <div className="report-plot-card">
        <div className="report-plot-head">
          <h3>{plot.title}</h3>
        </div>
        {plot.points.length === 0 ? (
          <div className="report-empty-chart">{plot.emptyGuidance || 'No logged sessions inside this date window.'}</div>
        ) : (
          <TrainingCalendar points={plot.points} />
        )}
      </div>
    );
  }

  const perPage = 24;
  const pageCount = Math.max(1, Math.ceil(plot.points.length / perPage));
  const sliceIndex = Math.min(page, pageCount - 1);
  const start = sliceIndex * perPage;
  const points: Point[] = plot.kind === 'scatter' ? plot.points.slice(-18) : plot.points.slice(start, start + perPage);
  const inspected = points[Math.min(active, Math.max(0, points.length - 1))];

  const width = compact ? 520 : 680;
  const height = compact ? 200 : 220;
  const padL = 52;
  const padR = 18;
  const padT = 18;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const extraVals = [plot.baseline, plot.target].filter((v): v is number => v != null && Number.isFinite(v));
  const rawYValues = [...points.map((p) => p.value), ...extraVals];
  const minRaw = rawYValues.length ? Math.min(...rawYValues) : 0;
  const maxRaw = rawYValues.length ? Math.max(...rawYValues) : 1;

  // Keep bar/distribution baseline anchored at zero; line/scatter zooms cleanly with margin
  const yMin =
    plot.kind === 'line' || plot.kind === 'scatter'
      ? Math.max(0, minRaw === maxRaw ? minRaw * 0.85 : minRaw - (maxRaw - minRaw) * 0.14)
      : 0;
  const yMax = Math.max(yMin + 0.01, maxRaw === minRaw ? maxRaw * 1.15 || 1 : maxRaw + (maxRaw - yMin) * 0.08);
  const spanY = Math.max(0.001, yMax - yMin);
  const yOf = (val: number) => padT + innerH - ((val - yMin) / spanY) * innerH;

  const isScatter = plot.kind === 'scatter' || Boolean(plot.xLabel);
  const xValues = points.map((p) => p.x ?? 0);
  const xMin = xValues.length ? Math.min(...xValues) : 0;
  const xMax = xValues.length ? Math.max(...xValues) : 1;
  const xSpan = Math.max(0.001, xMax - xMin);
  const xScatterOf = (xVal: number) =>
    xMax === xMin ? padL + innerW / 2 : padL + ((xVal - xMin) / xSpan) * innerW;

  const yTicks = [yMax, (yMin + yMax) / 2, yMin];
  const slotW = innerW / Math.max(1, points.length);
  const barW = Math.min(28, Math.max(7, slotW * 0.56));

  return (
    <div className="report-plot-card">
      <div className="report-plot-head">
        <div>
          <h3>{plot.title}</h3>
          <p className="report-plot-meta">
            Unit: {labelForUnit(plot.unit)}
            {plot.xLabel ? ` · X-axis: ${plot.xLabel}` : ''}
            {plot.baseline != null ? ` · ${plot.baselineLabel || 'Baseline'}: ${fmt(plot.baseline)}` : ''}
            {plot.target != null ? ` · ${plot.targetLabel || 'Target'}: ${fmt(plot.target)}` : ''}
            {plot.higherIsBetter === true ? ' · Higher is better' : plot.higherIsBetter === false ? ' · Lower is better' : ''}
          </p>
        </div>
      </div>

      {points.length === 0 ? (
        <div className="report-empty-chart">
          {plot.emptyGuidance || `No recorded measurements for "${plot.title}" within this period.`}
        </div>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`${plot.title} (${labelForUnit(plot.unit)})`}
            className="report-chart-svg"
          >
            {yTicks.map((v, i) => {
              const y = yOf(v);
              return (
                <g key={i}>
                  <line x1={padL} x2={width - padR} y1={y} y2={y} className="chart-grid" />
                  <text x={padL - 8} y={y + 4} textAnchor="end" className="chart-axis">
                    {fmt(v)}
                  </text>
                </g>
              );
            })}

            {/* Baseline reference guideline */}
            {plot.baseline != null && Number.isFinite(plot.baseline) && (
              <line
                x1={padL}
                x2={width - padR}
                y1={yOf(plot.baseline)}
                y2={yOf(plot.baseline)}
                className="chart-guide-baseline"
              />
            )}

            {/* Target reference guideline */}
            {plot.target != null && Number.isFinite(plot.target) && (
              <line
                x1={padL}
                x2={width - padR}
                y1={yOf(plot.target)}
                y2={yOf(plot.target)}
                className="chart-guide-target"
              />
            )}

            {/* Scatter plot */}
            {isScatter &&
              points.map((pt, i) => {
                const cx = xScatterOf(pt.x ?? 0);
                const cy = yOf(pt.value);
                const selected = i === active;
                return (
                  <circle
                    key={`${pt.label}-${i}`}
                    cx={cx}
                    cy={cy}
                    r={selected ? 7 : 5}
                    className={selected ? 'chart-dot active' : 'chart-dot'}
                    onPointerDown={() => setActive(i)}
                    onClick={() => setActive(i)}
                  >
                    <title>{`${dateLabel(pt.label)}: X=${fmt(pt.x)}, Y=${fmt(pt.value)} ${labelForUnit(plot.unit)}`}</title>
                  </circle>
                );
              })}

            {/* Line chart */}
            {!isScatter && plot.kind === 'line' && (
              <>
                {points.length > 1 && (
                  <path
                    d={points
                      .map((pt, i) => {
                        const x = padL + i * slotW + slotW / 2;
                        const y = yOf(pt.value);
                        return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
                      })
                      .join(' ')}
                    fill="none"
                    className="chart-line-stroke"
                  />
                )}
                {points.map((pt, i) => {
                  const cx = padL + i * slotW + slotW / 2;
                  const cy = yOf(pt.value);
                  const selected = i === active;
                  return (
                    <g key={`${pt.label}-${i}`}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={selected ? 6.5 : 4}
                        className={selected ? 'chart-line-dot active' : 'chart-line-dot'}
                        onPointerDown={() => setActive(i)}
                        onClick={() => setActive(i)}
                      >
                        <title>{`${dateLabel(pt.label)}: ${fmt(pt.value)} ${labelForUnit(plot.unit)}`}</title>
                      </circle>
                    </g>
                  );
                })}
              </>
            )}

            {/* Stacked bar chart */}
            {!isScatter && plot.kind === 'stacked' &&
              points.map((pt, i) => {
                const x = padL + i * slotW + (slotW - barW) / 2;
                let currentBottomY = yOf(0);
                const segments = pt.stack ?? [];
                return (
                  <g
                    key={`${pt.label}-${i}`}
                    onPointerDown={() => setActive(i)}
                    onClick={() => setActive(i)}
                    style={{ cursor: 'pointer' }}
                  >
                    {segments.map((seg, sIdx) => {
                      if (seg.value <= 0) return null;
                      const segH = Math.max(1, (seg.value / spanY) * innerH);
                      const segY = currentBottomY - segH;
                      currentBottomY = segY;
                      return (
                        <rect
                          key={seg.name}
                          x={x}
                          y={segY}
                          width={barW}
                          height={segH}
                          rx={sIdx === segments.length - 1 ? 3 : 0}
                          fill={seg.colorVar || 'var(--chart-series-1)'}
                          opacity={i === active ? 1 : 0.86}
                        >
                          <title>{`${dateLabel(pt.label)} · ${seg.name}: ${fmt(seg.value)} ${labelForUnit(plot.unit)}`}</title>
                        </rect>
                      );
                    })}
                  </g>
                );
              })}

            {/* Bar / Distribution chart */}
            {!isScatter && plot.kind !== 'line' && plot.kind !== 'stacked' &&
              points.map((pt, i) => {
                const y = yOf(pt.value);
                const x = padL + i * slotW + (slotW - barW) / 2;
                const h = Math.max(2, yOf(yMin) - y);
                return (
                  <rect
                    key={`${pt.label}-${i}`}
                    x={x}
                    y={y}
                    width={barW}
                    height={h}
                    rx={3}
                    className={i === active ? 'chart-bar active' : 'chart-bar'}
                    onPointerDown={() => setActive(i)}
                    onClick={() => setActive(i)}
                  >
                    <title>{`${dateLabel(pt.label)}: ${fmt(pt.value)} ${labelForUnit(plot.unit)}`}</title>
                  </rect>
                );
              })}

            {/* X-axis end ticks */}
            {isScatter ? (
              <>
                <text x={padL} y={height - 10} textAnchor="start" className="chart-axis">
                  {fmt(xMin)}
                </text>
                {xMax !== xMin && (
                  <text x={padL + innerW / 2} y={height - 10} textAnchor="middle" className="chart-axis">
                    {fmt((xMin + xMax) / 2)}
                  </text>
                )}
                <text x={width - padR} y={height - 10} textAnchor="end" className="chart-axis">
                  {fmt(xMax)}
                </text>
              </>
            ) : (
              points.length > 0 && (
                <>
                  <text x={padL} y={height - 10} textAnchor="start" className="chart-axis">
                    {dateLabel(points[0].label)}
                  </text>
                  {points.length > 2 && (
                    <text x={padL + innerW / 2} y={height - 10} textAnchor="middle" className="chart-axis">
                      {dateLabel(points[Math.floor(points.length / 2)].label)}
                    </text>
                  )}
                  {points.length > 1 && (
                    <text x={width - padR} y={height - 10} textAnchor="end" className="chart-axis">
                      {dateLabel(points[points.length - 1].label)}
                    </text>
                  )}
                </>
              )
            )}
          </svg>

          {plot.kind === 'stacked' && points[0]?.stack && (
            <div className="report-stack-legend">
              {points[0].stack.map((seg) => (
                <span key={seg.name} className="report-legend-item">
                  <span className="report-legend-swatch" style={{ background: seg.colorVar || 'var(--chart-series-1)' }} />
                  {seg.name}
                </span>
              ))}
            </div>
          )}

          {pageCount > 1 && !isScatter && (
            <div className="chart-pager">
              <button type="button" disabled={sliceIndex === 0} onClick={() => setPage(sliceIndex - 1)}>
                Earlier
              </button>
              <span>
                {start + 1}–{start + points.length} of {plot.points.length}
              </span>
              <button type="button" disabled={sliceIndex + 1 >= pageCount} onClick={() => setPage(sliceIndex + 1)}>
                Later
              </button>
            </div>
          )}

          {inspected && (
            <div className="report-inspect-bar">
              <div>
                <strong>{dateLabel(inspected.label)}</strong>
                <span>
                  {' '}
                  · {fmt(inspected.value)} {labelForUnit(plot.unit)}
                  {inspected.x != null ? ` (X: ${fmt(inspected.x)})` : ''}
                </span>
                {inspected.stack && (
                  <span>
                    {' '}
                    ·{' '}
                    {inspected.stack
                      .filter((s) => s.value > 0)
                      .map((s) => `${s.name} ${fmt(s.value)}`)
                      .join(', ')}
                  </span>
                )}
                {inspected.note && <small> · {inspected.note}</small>}
              </div>
              {inspected.href && (
                <a href={inspected.href} className="report-inspect-link">
                  Open record →
                </a>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function ReportChart({ plots }: { plots: Plot[] }) {
  const [selectedIndex, setSelectedIndex] = useState(-1); // -1 = overview pair + selector; >= 0 = focus specific chart
  if (!plots.length) return null;

  const nonCalendarPlots = plots.filter((p) => p.kind !== 'calendar' && p.title !== 'Logged training days');
  const calendarPlots = plots.filter((p) => p.kind === 'calendar' || p.title === 'Logged training days');

  // Show top 2 visible primary charts by default when -1, or focused single plot when chosen
  const displayedPlots =
    selectedIndex >= 0 && plots[selectedIndex]
      ? [plots[selectedIndex]]
      : [...nonCalendarPlots.slice(0, 2), ...calendarPlots.slice(0, 1)];

  return (
    <div className="report-chart">
      {plots.length > 1 && (
        <div className="report-chart-toolbar">
          {plots.length <= 6 ? (
            <div className="report-plot-pills" role="group" aria-label="Choose a chart">
              <button
                type="button"
                aria-pressed={selectedIndex === -1}
                className={selectedIndex === -1 ? 'plot-pill active' : 'plot-pill'}
                onClick={() => setSelectedIndex(-1)}
              >
                Key charts
              </button>
              {plots.map((pl, idx) => (
                <button
                  key={pl.title}
                  type="button"
                  aria-pressed={selectedIndex === idx}
                  className={selectedIndex === idx ? 'plot-pill active' : 'plot-pill'}
                  onClick={() => setSelectedIndex(idx)}
                >
                  {pl.title}
                </button>
              ))}
            </div>
          ) : (
            <label className="report-more-select">
              Chart
              <select value={selectedIndex} onChange={(e) => setSelectedIndex(Number(e.target.value))}>
                <option value={-1}>Key charts</option>
                {plots.map((pl, i) => (
                  <option key={pl.title} value={i}>
                    {pl.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      <div className={displayedPlots.length > 1 ? 'report-charts-grid' : 'report-charts-single'}>
        {displayedPlots.map((plot) => (
          <SinglePlotCard key={plot.title} plot={plot} compact={displayedPlots.length > 1} />
        ))}
      </div>
    </div>
  );
}
