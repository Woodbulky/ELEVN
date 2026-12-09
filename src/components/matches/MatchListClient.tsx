'use client';
import { labelForCode } from '@/lib/display-labels';
import { RecordBars } from '@/components/charts/RecordBars';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import { getValidResultsForFormat, RESULT_STATUS_CONFIG } from '@/types';
import { oversToBalls } from '@/engines/cricket-metrics';
import type { MatchResult } from '@/types';
import { EditIcon, MatchIcon } from '@/components/ui/Icons';
import { buildUrlWithParams, withReturnTo } from '@/lib/navigation/safe-return';

interface MatchRow {
  match: {
    id: string;
    date: string;
    opponent: string | null;
    format: string;
    result: string | null;
    venue: string | null;
    ownTeamName: string | null;
    ballType: string | null;
    matchEnvironment: string | null;
    pitchType: string | null;
    matchOvers: number | null;
  };
  batting: { runs: number; balls: number; dismissal: string | null } | null;
  bowling: { wickets: number | null; runsConceded: number; overs: number } | null;
  contextLabel: string;
}

interface Props {
  matches: MatchRow[];
  initialFilters?: {
    ball?: string;
    env?: string;
    format?: string;
    result?: string;
  };
}

const BALL_FILTERS = [
  { label: 'All', value: '' },
  { label: 'Leather', value: 'LEATHER' },
  { label: 'Tennis', value: 'TENNIS' },
  { label: 'Other', value: 'OTHER' },
];

const ENV_FILTERS = [
  { label: 'All', value: '' },
  { label: 'Ground', value: 'GROUND' },
  { label: 'Box/Turf', value: 'BOX_TURF' },
];

const FORMAT_FILTERS = [
  { label: 'All', value: '' },
  { label: 'T20', value: 'T20' },
  { label: 'ODI', value: 'ODI' },
  { label: 'Test', value: 'TEST' },
  { label: 'Limited Overs', value: 'LIMITED_OVERS' },
];

const PAGE_SIZE = 40;

export function MatchListClient({ matches, initialFilters }: Props) {
  const [ballFilter, setBallFilter] = useState(initialFilters?.ball ?? '');
  const [envFilter, setEnvFilter] = useState(initialFilters?.env ?? '');
  const [formatFilter, setFormatFilter] = useState(initialFilters?.format ?? '');
  const [resultFilter, setResultFilter] = useState(initialFilters?.result ?? '');
  const [displayLimit, setDisplayLimit] = useState(PAGE_SIZE);

  function syncUrlFilters(next: { ball: string; env: string; format: string; result: string }) {
    if (typeof window === 'undefined') return;
    const nextUrl = buildUrlWithParams('/matches', next);
    window.history.replaceState(null, '', nextUrl);
  }

  function updateFilters(patch: Partial<{ ball: string; env: string; format: string; result: string }>) {
    const next = {
      ball: patch.ball !== undefined ? patch.ball : ballFilter,
      env: patch.env !== undefined ? patch.env : envFilter,
      format: patch.format !== undefined ? patch.format : formatFilter,
      result: patch.result !== undefined ? patch.result : resultFilter,
    };
    setBallFilter(next.ball);
    setEnvFilter(next.env);
    setFormatFilter(next.format);
    setResultFilter(next.result);
    setDisplayLimit(PAGE_SIZE);
    syncUrlFilters(next);
  }

  const currentListHref = buildUrlWithParams('/matches', {
    ball: ballFilter,
    env: envFilter,
    format: formatFilter,
    result: resultFilter,
  });

  const filtered = useMemo(() => {
    return matches.filter(({ match }) => {
      if (ballFilter && match.ballType !== ballFilter) return false;
      if (envFilter && match.matchEnvironment !== envFilter) return false;
      if (formatFilter && match.format !== formatFilter) return false;
      // Normalize match.result in case it's in a different case in legacy records
      const canonicalResult = match.result?.toUpperCase();
      if (resultFilter && canonicalResult !== resultFilter) return false;
      return true;
    });
  }, [matches, ballFilter, envFilter, formatFilter, resultFilter]);

  const hasFilters = ballFilter || envFilter || formatFilter || resultFilter;

  return (
    <div>
      {/* ── Filter Bar (Section 10) ── */}
      <div style={{ marginBottom: 'var(--space-5)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {/* Ball Type */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', minWidth: '64px', fontWeight: 500 }}>Ball</span>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {BALL_FILTERS.map(f => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={ballFilter === f.value}
                  onClick={() => updateFilters({ ball: f.value })}
                  className={`mi-chip${ballFilter === f.value ? ' mi-chip-active' : ''}`}
                  style={{ fontSize: 'var(--text-xs)', padding: '4px 10px' }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Environment */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', minWidth: '64px', fontWeight: 500 }}>Venue</span>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {ENV_FILTERS.map(f => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={envFilter === f.value}
                  onClick={() => updateFilters({ env: f.value })}
                  className={`mi-chip${envFilter === f.value ? ' mi-chip-active' : ''}`}
                  style={{ fontSize: 'var(--text-xs)', padding: '4px 10px' }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Format */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', minWidth: '64px', fontWeight: 500 }}>Format</span>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {FORMAT_FILTERS.map(f => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={formatFilter === f.value}
                  onClick={() => {
                    const nextResult =
                      resultFilter && !getValidResultsForFormat(f.value).includes(resultFilter as MatchResult)
                        ? ''
                        : resultFilter;
                    updateFilters({ format: f.value, result: nextResult });
                  }}
                  className={`mi-chip${formatFilter === f.value ? ' mi-chip-active' : ''}`}
                  style={{ fontSize: 'var(--text-xs)', padding: '4px 10px' }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Result */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', minWidth: '64px', fontWeight: 500 }}>Result</span>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <button
                type="button"
                aria-pressed={resultFilter === ''}
                onClick={() => updateFilters({ result: '' })}
                className={`mi-chip${resultFilter === '' ? ' mi-chip-active' : ''}`}
                style={{ fontSize: 'var(--text-xs)', padding: '4px 10px' }}
              >
                All
              </button>
              {getValidResultsForFormat(formatFilter).map(resValue => (
                <button
                  key={resValue}
                  type="button"
                  aria-pressed={resultFilter === resValue}
                  onClick={() => updateFilters({ result: resValue })}
                  className={`mi-chip${resultFilter === resValue ? ' mi-chip-active' : ''}`}
                  style={{ fontSize: 'var(--text-xs)', padding: '4px 10px' }}
                >
                  {RESULT_STATUS_CONFIG[resValue]?.label || resValue}
                </button>
              ))}
            </div>
          </div>
        </div>

        {hasFilters && (
          <div style={{ marginTop: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            <span className="mono-num" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              Showing {filtered.length} of {matches.length} match{matches.length !== 1 ? 'es' : ''}
            </span>
            <button
              type="button"
              onClick={() => updateFilters({ ball: '', env: '', format: '', result: '' })}
              style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline', padding: 0 }}
            >
              Clear filters
            </button>
          </div>
        )}
      </div>

      {/* Match Cards */}
      <RecordBars title="Runs per innings" unit="Runs" records={filtered.flatMap(({ match, batting }) =>
        batting && batting.dismissal !== 'Did Not Bat' && !(batting.dismissal === 'Not Out' && !batting.runs && !batting.balls) ? [{ date: match.date, value: batting.runs, context: match.opponent ?? undefined }] : []
      )} />
      {filtered.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><MatchIcon size={22} /></div>
          <div className="empty-state-title">No matches for this filter</div>
          <div className="empty-state-description">Try adjusting the filters above.</div>
        </div>
      ) : (
        <div className="stagger-children" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {filtered.slice(0, displayLimit).map(({ match, batting, bowling, contextLabel }) => {
            const sr = batting && batting.balls > 0 ? ((batting.runs / batting.balls) * 100).toFixed(1) : null;
            const bowlingBalls = bowling ? oversToBalls(bowling.overs) : 0;
            const econ = bowling && bowlingBalls > 0 ? (bowling.runsConceded / (bowlingBalls / 6)).toFixed(2) : null;

            return (
              <div key={match.id} className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    {/* Title row */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-1)', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>vs {match.opponent || 'Unknown'}</span>
                      <span className="badge badge-purple">{labelForCode(match.format)}</span>
                      {match.result && (() => {
                        const canonicalResult = match.result.toUpperCase() as MatchResult;
                        const config = RESULT_STATUS_CONFIG[canonicalResult];
                        return (
                          <span className={`badge ${config?.badgeClass || 'badge-gray'}`}>
                            {config?.label || match.result}
                          </span>
                        );
                      })()}
                    </div>
                    {/* Date + venue */}
                    <div className="text-xs text-tertiary" style={{ marginBottom: 'var(--space-2)', overflowWrap: 'anywhere' }}>
                      {match.date} · {match.venue || 'No venue'}
                      {match.ownTeamName && ` · ${match.ownTeamName}`}
                    </div>
                    {/* Context badge */}
                    {contextLabel && (
                      <span className="badge badge-gray" style={{ fontSize: '10px', whiteSpace: 'normal' }}>{contextLabel}</span>
                    )}
                  </div>

                  {/* Stats + Actions */}
                  <div style={{ display: 'flex', gap: 'var(--space-4)', alignItems: 'center', flex: '0 1 auto', flexWrap: 'wrap', marginLeft: 'auto' }}>
                    {batting && batting.dismissal !== 'Did Not Bat' && (
                      <div
                        style={{ textAlign: 'right' }}
                        aria-label={`Batting: ${batting.runs} runs off ${batting.balls} balls, Strike Rate ${sr ?? 'unavailable'}`}
                      >
                        <div aria-hidden="true" className="mono-num" style={{ fontWeight: 700, fontSize: 'var(--text-lg)' }}>
                          {batting.runs}<span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', fontWeight: 400 }}> ({batting.balls})</span>
                        </div>
                        <div aria-hidden="true" className="text-xs text-tertiary mono-num">SR {sr}</div>
                      </div>
                    )}
                    {bowling && bowling.overs > 0 && (
                      <div
                        style={{ textAlign: 'right' }}
                        aria-label={`Bowling: ${bowling.wickets || 0} wickets for ${bowling.runsConceded} runs, Economy ${econ ?? 'unavailable'}`}
                      >
                        <div aria-hidden="true" className="mono-num" style={{ fontWeight: 700, fontSize: 'var(--text-lg)' }}>
                          {bowling.wickets || 0}/{bowling.runsConceded}
                        </div>
                        <div aria-hidden="true" className="text-xs text-tertiary mono-num">Econ {econ}</div>
                      </div>
                    )}
                    {/* View + Edit buttons */}
                    <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                      <Link
                        href={hasFilters ? withReturnTo(`/matches/${match.id}`, currentListHref) : `/matches/${match.id}`}
                        aria-label={`View match vs ${match.opponent || 'Unknown'} on ${match.date}`}
                        className="btn btn-secondary btn-sm"
                      >
                        View
                      </Link>
                      <Link
                        href={hasFilters ? withReturnTo(`/matches/${match.id}/edit`, currentListHref) : `/matches/${match.id}/edit`}
                        aria-label={`Edit match vs ${match.opponent || 'Unknown'} on ${match.date}`}
                        className="btn btn-ghost btn-sm"
                      >
                        <EditIcon size={13} /> Edit
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          {filtered.length > displayLimit && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 'var(--space-2)' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDisplayLimit(prev => prev + PAGE_SIZE)}
              >
                Show More Matches ({filtered.length - displayLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
