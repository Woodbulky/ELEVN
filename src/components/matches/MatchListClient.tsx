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
import { formatDate, formatNumber } from '@/lib/format';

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
  { label: 'Any venue', value: '' },
  { label: 'Ground', value: 'GROUND' },
  { label: 'Box / turf', value: 'BOX_TURF' },
];

const FORMAT_FILTERS = [
  { label: 'Any format', value: '' },
  { label: 'T20', value: 'T20' },
  { label: 'ODI', value: 'ODI' },
  { label: 'Test', value: 'TEST' },
  { label: 'Limited overs', value: 'LIMITED_OVERS' },
];

const PAGE_SIZE = 40;

function resultTone(result: string | null): string {
  switch (result) {
    case 'WON':
      return 'status-good';
    case 'LOST':
      return 'status-bad';
    case 'TIED':
    case 'DRAW':
      return 'status-info';
    default:
      return '';
  }
}

function resultLabel(result: string): string {
  const config = RESULT_STATUS_CONFIG[result as MatchResult];
  const label = config?.label || result;
  return label.charAt(0) + label.slice(1).toLowerCase();
}

function battedIn(batting: MatchRow['batting']): batting is NonNullable<MatchRow['batting']> {
  return !!batting && batting.dismissal !== 'Did Not Bat';
}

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

  // Summary of the filtered set. Same definitions as the per-row figures:
  // strike rate = runs / balls × 100 (innings where the athlete batted),
  // economy = runs conceded / overs, with overs converted from base-6 notation.
  const summary = useMemo(() => {
    let innings = 0;
    let runs = 0;
    let balls = 0;
    let bowlingBalls = 0;
    let runsConceded = 0;
    let wickets = 0;
    let spells = 0;
    const contexts = new Set<string>();
    for (const { batting, bowling, contextLabel } of filtered) {
      if (contextLabel) contexts.add(contextLabel);
      if (battedIn(batting)) {
        innings += 1;
        runs += batting.runs;
        balls += batting.balls;
      }
      if (bowling && bowling.overs > 0) {
        spells += 1;
        bowlingBalls += oversToBalls(bowling.overs);
        runsConceded += bowling.runsConceded;
        wickets += bowling.wickets || 0;
      }
    }
    return {
      innings,
      runs,
      strikeRate: balls > 0 ? (runs / balls) * 100 : null,
      spells,
      wickets,
      economy: bowlingBalls > 0 ? runsConceded / (bowlingBalls / 6) : null,
      contextCount: contexts.size,
    };
  }, [filtered]);

  const hasFilters = ballFilter || envFilter || formatFilter || resultFilter;

  return (
    <div className="stack-5">
      {/* ── Filters ── */}
      <div>
        <div className="toolbar" role="group" aria-label="Filter matches">
          <div className="filter-field">
            <span id="match-filter-ball">Ball</span>
            <div className="segmented" role="group" aria-labelledby="match-filter-ball">
              {BALL_FILTERS.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={ballFilter === f.value}
                  onClick={() => updateFilters({ ball: f.value })}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <label className="filter-field">
            <span>Venue</span>
            <select value={envFilter} onChange={(e) => updateFilters({ env: e.target.value })}>
              {ENV_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>{f.label}</option>
              ))}
            </select>
          </label>

          <label className="filter-field">
            <span>Format</span>
            <select
              value={formatFilter}
              onChange={(e) => {
                const value = e.target.value;
                const nextResult =
                  resultFilter && !getValidResultsForFormat(value).includes(resultFilter as MatchResult) ? '' : resultFilter;
                updateFilters({ format: value, result: nextResult });
              }}
            >
              {FORMAT_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>{f.label}</option>
              ))}
            </select>
          </label>

          <label className="filter-field">
            <span>Result</span>
            <select value={resultFilter} onChange={(e) => updateFilters({ result: e.target.value })}>
              <option value="">Any result</option>
              {getValidResultsForFormat(formatFilter).map((resValue) => (
                <option key={resValue} value={resValue}>{resultLabel(resValue)}</option>
              ))}
            </select>
          </label>

          <div className="filter-summary" aria-live="polite">
            <span className="tabular-nums">
              {hasFilters
                ? `Showing ${filtered.length} of ${matches.length} match${matches.length !== 1 ? 'es' : ''}`
                : `${matches.length} match${matches.length !== 1 ? 'es' : ''}`}
            </span>
            {hasFilters && (
              <button type="button" className="btn-link" onClick={() => updateFilters({ ball: '', env: '', format: '', result: '' })}>
                Clear filters
              </button>
            )}
          </div>
        </div>
      </div>

      {filtered.length > 0 && (
        <section aria-label="Summary of the matches shown" className="stack-3">
          <div className="metric-strip">
            <div className="metric">
              <div className="metric-label">Innings</div>
              <div className="metric-value">{summary.innings}</div>
              <div className="metric-meta">{summary.runs} runs</div>
            </div>
            <div className="metric">
              <div className="metric-label">Strike rate</div>
              <div className="metric-value">{formatNumber(summary.strikeRate, 1)}</div>
              <div className="metric-meta">Runs per 100 balls</div>
            </div>
            <div className="metric">
              <div className="metric-label">Wickets</div>
              <div className="metric-value">{summary.spells > 0 ? summary.wickets : '—'}</div>
              <div className="metric-meta">{summary.spells} spell{summary.spells === 1 ? '' : 's'} bowled</div>
            </div>
            <div className="metric">
              <div className="metric-label">Economy</div>
              <div className="metric-value">{formatNumber(summary.economy, 2)}</div>
              <div className="metric-meta">Runs per over</div>
            </div>
          </div>
          {summary.contextCount > 1 && (
            <p className="context-note">
              These figures combine {summary.contextCount} different match conditions. Filter by ball and venue to compare like with like.
            </p>
          )}
        </section>
      )}

      <RecordBars
        title="Runs per innings"
        unit="Runs"
        records={filtered.flatMap(({ match, batting }) =>
          batting && batting.dismissal !== 'Did Not Bat' && !(batting.dismissal === 'Not Out' && !batting.runs && !batting.balls)
            ? [{ date: match.date, value: batting.runs, context: match.opponent ?? undefined }]
            : []
        )}
      />

      {filtered.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><MatchIcon size={22} /></div>
          <div className="empty-state-title">No matches match these filters</div>
          <div className="empty-state-description">Try a different ball type, venue or format, or clear the filters.</div>
        </div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="table-scroll">
            <table className="data-table data-table-responsive data-table-compact">
              <caption className="sr-only">Match history, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Match</th>
                  <th scope="col">Conditions</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="num">Batting</th>
                  <th scope="col" className="num">Bowling</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, displayLimit).map(({ match, batting, bowling, contextLabel }) => {
                  const sr = batting && batting.balls > 0 ? ((batting.runs / batting.balls) * 100).toFixed(1) : null;
                  const bowlingBalls = bowling ? oversToBalls(bowling.overs) : 0;
                  const econ = bowling && bowlingBalls > 0 ? (bowling.runsConceded / (bowlingBalls / 6)).toFixed(2) : null;
                  const opponent = match.opponent || 'Unknown';
                  const viewHref = hasFilters ? withReturnTo(`/matches/${match.id}`, currentListHref) : `/matches/${match.id}`;
                  const editHref = hasFilters ? withReturnTo(`/matches/${match.id}/edit`, currentListHref) : `/matches/${match.id}/edit`;
                  const canonicalResult = match.result ? match.result.toUpperCase() : null;

                  return (
                    <tr key={match.id}>
                      <td data-label="Date" className="muted" style={{ whiteSpace: 'nowrap' }}>{formatDate(match.date)}</td>
                      <td data-label="Match" className="cell-primary">
                        <div className="stack-1" style={{ alignItems: 'inherit' }}>
                          <Link href={viewHref} className="responsive-td-primary" style={{ color: 'var(--text-primary)' }}>
                            vs {opponent}
                          </Link>
                          <span className="text-xs text-secondary">
                            {[match.venue, match.ownTeamName].filter(Boolean).join(' · ') || labelForCode(match.format)}
                          </span>
                        </div>
                      </td>
                      <td data-label="Conditions" className="muted text-sm">{contextLabel || '—'}</td>
                      <td data-label="Result">
                        {canonicalResult ? (
                          <span className={`status ${resultTone(canonicalResult)}`}>{resultLabel(canonicalResult)}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td data-label="Batting" className="num">
                        {battedIn(batting) ? (
                          <span aria-label={`Batting: ${batting.runs} runs off ${batting.balls} balls, Strike Rate ${sr ?? 'unavailable'}`}>
                            <span aria-hidden="true">
                              <strong>{batting.runs}</strong>
                              <span className="text-secondary"> ({batting.balls})</span>
                              <span className="text-xs text-secondary" style={{ display: 'block' }}>SR {sr ?? '—'}</span>
                            </span>
                          </span>
                        ) : (
                          <span className="muted">Did not bat</span>
                        )}
                      </td>
                      <td data-label="Bowling" className="num">
                        {bowling && bowling.overs > 0 ? (
                          <span aria-label={`Bowling: ${bowling.wickets || 0} wickets for ${bowling.runsConceded} runs, Economy ${econ ?? 'unavailable'}`}>
                            <span aria-hidden="true">
                              <strong>{bowling.wickets || 0}/{bowling.runsConceded}</strong>
                              <span className="text-secondary"> ({bowling.overs} ov)</span>
                              <span className="text-xs text-secondary" style={{ display: 'block' }}>Econ {econ ?? '—'}</span>
                            </span>
                          </span>
                        ) : (
                          <span className="muted">Did not bowl</span>
                        )}
                      </td>
                      <td data-label="Actions" className="num cell-actions">
                        <div className="cluster" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                          <Link
                            href={viewHref}
                            aria-label={`View match vs ${opponent} on ${match.date}`}
                            className="btn btn-secondary btn-sm"
                          >
                            View
                          </Link>
                          <Link
                            href={editHref}
                            aria-label={`Edit match vs ${opponent} on ${match.date}`}
                            className="btn btn-ghost btn-sm"
                          >
                            <EditIcon size={13} /> Edit
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filtered.length > displayLimit && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-3)', borderTop: '1px solid var(--border-subtle)' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDisplayLimit((prev) => prev + PAGE_SIZE)}
              >
                Show more matches ({filtered.length - displayLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
