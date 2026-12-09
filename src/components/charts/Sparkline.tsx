'use client';

import { useId, useMemo, useState } from 'react';

interface SparklineProps {
  data: { value: number; label?: string }[];
  color?: string;
  baseline?: number;
  height?: number;
  /** Prefix shown in tooltip, e.g. "SR: " or "Econ: " */
  valuePrefix?: string;
  /** Number of decimal places for tooltip value */
  decimals?: number;
  /** Accessible description for screen readers */
  ariaLabel?: string;
}

interface PlottedPoint {
  xPct: number;
  yPct: number;
  value: number;
  label?: string;
}

function buildSmoothPath(points: PlottedPoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].xPct} ${points[0].yPct}`;

  const parts: string[] = [`M ${points[0].xPct.toFixed(2)} ${points[0].yPct.toFixed(2)}`];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];

    const c1x = p1.xPct + (p2.xPct - p0.xPct) / 6;
    const c1y = p1.yPct + (p2.yPct - p0.yPct) / 6;
    const c2x = p2.xPct - (p3.xPct - p1.xPct) / 6;
    const c2y = p2.yPct - (p3.yPct - p1.yPct) / 6;

    const minY = Math.min(p1.yPct, p2.yPct);
    const maxY = Math.max(p1.yPct, p2.yPct);
    const clampedC1y = Math.max(minY, Math.min(maxY, c1y));
    const clampedC2y = Math.max(minY, Math.min(maxY, c2y));

    parts.push(
      `C ${c1x.toFixed(2)} ${clampedC1y.toFixed(2)}, ${c2x.toFixed(2)} ${clampedC2y.toFixed(2)}, ${p2.xPct.toFixed(2)} ${p2.yPct.toFixed(2)}`
    );
  }
  return parts.join(' ');
}

export function Sparkline({
  data,
  color = 'var(--chart-series-1)',
  baseline,
  height = 48,
  valuePrefix = '',
  decimals = 1,
  ariaLabel = 'Performance trend sparkline',
}: SparklineProps) {
  const summaryId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const safeData = useMemo(
    () =>
      Array.isArray(data)
        ? data.filter(d => d && typeof d.value === 'number' && Number.isFinite(d.value))
        : [],
    [data]
  );

  const safeBaseline =
    baseline !== undefined && typeof baseline === 'number' && Number.isFinite(baseline)
      ? baseline
      : undefined;

  const geometry = useMemo(() => {
    if (safeData.length < 2) return null;

    const values = safeData.map(d => d.value);
    const firstVal = values[0];
    const latestVal = values[values.length - 1];
    const dataMin = Math.min(...values);
    const dataMax = Math.max(...values);
    const minVal = safeBaseline !== undefined ? Math.min(dataMin, safeBaseline) : dataMin;
    const maxVal = safeBaseline !== undefined ? Math.max(dataMax, safeBaseline) : dataMax;
    const span = maxVal - minVal;

    const padX = 3;
    const padY = 14;
    const usableW = 100 - padX * 2;
    const usableH = 100 - padY * 2;

    const mapY = (val: number) => {
      if (span <= 0) return 50;
      const ratio = (val - minVal) / span;
      return padY + (1 - ratio) * usableH;
    };

    const points: PlottedPoint[] = safeData.map((d, idx) => ({
      xPct: padX + (idx / (safeData.length - 1)) * usableW,
      yPct: mapY(d.value),
      value: d.value,
      label: d.label,
    }));

    const delta = latestVal - firstVal;
    const threshold = Math.max(0.05, Math.abs(firstVal) * 0.02);
    const direction = delta > threshold ? 'rising' : delta < -threshold ? 'falling' : 'steady';

    return {
      points,
      pathD: buildSmoothPath(points),
      baselineYPct: safeBaseline !== undefined ? mapY(safeBaseline) : null,
      direction,
      firstVal,
      latestVal,
      dataMin,
      dataMax,
    };
  }, [safeData, safeBaseline]);

  if (!geometry) return null;

  const summaryText = `${ariaLabel}: ${safeData.length} points, ${geometry.direction} overall from ${valuePrefix}${geometry.firstVal.toFixed(decimals)} to ${valuePrefix}${geometry.latestVal.toFixed(decimals)} (range ${geometry.dataMin.toFixed(decimals)} to ${geometry.dataMax.toFixed(decimals)}${safeBaseline !== undefined ? `, baseline ${safeBaseline.toFixed(decimals)}` : ''}).`;
  const activePoint = hoverIdx !== null ? geometry.points[hoverIdx] ?? null : null;

  return (
    <div
      role="img"
      aria-label={ariaLabel}
      aria-describedby={summaryId}
      className="sparkline-frame"
      style={{ width: '100%', minWidth: 0, height, position: 'relative' }}
      onMouseLeave={() => setHoverIdx(null)}
    >
      <span id={summaryId} className="sr-only">
        {summaryText}
      </span>

      <div aria-hidden="true" style={{ width: '100%', height, position: 'relative' }}>
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          style={{ width: '100%', height: '100%', display: 'block', overflow: 'visible' }}
        >
          {geometry.baselineYPct !== null && (
            <line
              x1="0"
              y1={geometry.baselineYPct}
              x2="100"
              y2={geometry.baselineYPct}
              stroke="var(--text-tertiary)"
              strokeDasharray="2 2"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          )}
          <path
            d={geometry.pathD}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>

        {geometry.points.map((pt, idx) => {
          const isHovered = hoverIdx === idx;
          return (
            <div
              key={`${pt.label ?? ''}-${idx}`}
              onMouseEnter={() => setHoverIdx(idx)}
              style={{
                position: 'absolute',
                left: `${pt.xPct}%`,
                top: 0,
                bottom: 0,
                width: `${100 / geometry.points.length}%`,
                transform: 'translateX(-50%)',
                cursor: 'crosshair',
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: `${pt.yPct}%`,
                  width: isHovered ? '8px' : '6px',
                  height: isHovered ? '8px' : '6px',
                  borderRadius: '999px',
                  background: color,
                  transform: 'translate(-50%, -50%)',
                  pointerEvents: 'none',
                }}
              />
            </div>
          );
        })}

        {activePoint && (
          <div
            style={{
              position: 'absolute',
              left: `${Math.max(12, Math.min(88, activePoint.xPct))}%`,
              top: 0,
              transform: 'translate(-50%, -105%)',
              background: 'var(--surface-elevated)',
              border: '1px solid var(--border-default)',
              borderRadius: '6px',
              fontSize: '11px',
              color: 'var(--text-primary)',
              padding: '3px 7px',
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
              zIndex: 10,
              fontFamily: 'var(--font-mono)',
            }}
          >
            {`${valuePrefix}${activePoint.value.toFixed(decimals)}`}
          </div>
        )}
      </div>
    </div>
  );
}
