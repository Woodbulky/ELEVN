import { labelForCode } from '@/lib/display-labels';
import { notFound } from 'next/navigation';
import { getMatch } from '@/actions/matches';
import { getMatchAnalysis, getInsightForMatch } from '@/actions/analysis';
import { getGoalsWithProgress } from '@/actions/goals';
import { MatchGoalLinkBar } from '@/components/goals/MatchGoalLinkBar';
import { RecommendationPanel } from '@/components/intelligence/RecommendationPanel';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import { AlertIcon, EditIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { PageHeader, SectionHeader } from '@/components/ui/PageHeader';
import { formatDate, formatLongDate, formatNumber, formatSigned, toSentenceCase } from '@/lib/format';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { buildContextLabel, extractMatchContext } from '@/engines/contextual-baseline';
import { oversToBalls } from '@/engines/cricket-metrics';
import {
  getReturnLabel,
  pickFirstSearchParam,
  sanitizeReturnPath,
  withReturnTo,
  type QueryParamValue,
} from '@/lib/navigation/safe-return';
import Link from 'next/link';

import { RESULT_STATUS_CONFIG, getPitchTypeLabel } from '@/types';
import type { MatchResult } from '@/types';

export default async function MatchDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const { id } = await params;
  const sp = searchParams ? await searchParams : {};
  const safeReturnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/matches');
  const returnLabel = getReturnLabel(safeReturnTo, 'Matches');

  const result = await getMatch(id);
  if (!result.success) {
    if (result.category === 'NOT_FOUND') {
      notFound();
    }
    return (
      <PageErrorCard
        title="Match"
        message={result.error || 'Failed to load match.'}
        category={result.category}
        backHref={safeReturnTo}
        backLabel={`Back to ${returnLabel}`}
      />
    );
  }

  const detailSelfHref = withReturnTo(`/matches/${id}`, safeReturnTo === '/matches' ? undefined : safeReturnTo);

  const { match, batting, bowling, fielding } = result.data;
  const [analysisResult, insightResult, goalsResult] = await Promise.all([
    getMatchAnalysis(id),
    getInsightForMatch(id),
    getGoalsWithProgress(),
  ]);
  const analysis = analysisResult.success ? analysisResult.data : null;
  const savedInsight = insightResult.success ? insightResult.data : null;
  const allGoals = goalsResult.success ? goalsResult.data : [];

  const strikeRate = batting && batting.balls > 0 ? ((batting.runs / batting.balls) * 100).toFixed(1) : null;
  const bowlingBalls = bowling ? oversToBalls(bowling.overs) : 0;
  const economy = bowling && bowlingBalls > 0 ? (bowling.runsConceded / (bowlingBalls / 6)).toFixed(2) : null;

  // Build match context for display
  const matchCtx = extractMatchContext(match);
  const contextLabel = buildContextLabel(matchCtx);
  const contextParts = [
    match.ballType ? ({ LEATHER: 'Leather', TENNIS: 'Tennis', OTHER: match.customBallType || 'Other' } as Record<string,string>)[match.ballType] ?? match.ballType : null,
    match.matchEnvironment ? ({ GROUND: 'Ground', BOX_TURF: 'Box / turf' } as Record<string,string>)[match.matchEnvironment] ?? match.matchEnvironment : null,
    match.pitchType ? getPitchTypeLabel(match.pitchType) : null,
    match.matchOvers ? `${match.matchOvers} ov` : null,
  ].filter(Boolean) as string[];

  const resultCode = match.result ? (match.result.toUpperCase() as MatchResult) : null;
  const resultText = resultCode ? toSentenceCase(RESULT_STATUS_CONFIG[resultCode]?.label || match.result) : null;
  const resultClass = resultCode === 'WON' ? 'status-good' : resultCode === 'LOST' ? 'status-bad' : 'status-info';
  const battedThisMatch = !!batting && batting.dismissal !== 'Did Not Bat';
  const bowledThisMatch = !!bowling && bowling.overs > 0;
  // The composite recovery score (AUD-01) is not shown in the UI; the individual
  // self-reported ratings it is built from are shown on the wellness pages instead.
  const shownFactors = analysis ? analysis.factors.filter((f) => f.name !== 'recovery_score') : [];
  const missingFactors = shownFactors.filter((f) => !f.dataAvailable);
  const availableFactors = shownFactors.filter((f) => f.dataAvailable);
  const factorValue = (v: number | null) => (v == null ? '—' : Math.abs(v) >= 100 ? formatNumber(v, 0) : v.toFixed(1));
  const hasComparison = !!analysis && !!(analysis.contextualBatting || analysis.contextualBowling);

  return (
    <div className="animate-fade-in">
      <Breadcrumbs
        items={[
          { label: returnLabel, href: safeReturnTo },
          { label: `vs ${match.opponent || 'Match'}` },
        ]}
      />
      <PageHeader
        context={[formatLongDate(match.date), match.venue || 'Venue not recorded'].join(' · ')}
        title={`vs ${match.opponent || 'Unknown'}`}
        description={
          <span className="cluster" style={{ gap: 'var(--space-2) var(--space-3)' }}>
            {resultText && <span className={`status ${resultClass}`}>{resultText}</span>}
            <span>{[labelForCode(match.format), match.matchType, match.ownTeamName].filter(Boolean).join(' · ')}</span>
          </span>
        }
        actions={
          <Link href={withReturnTo(`/matches/${match.id}/edit`, detailSelfHref)} className="btn btn-secondary">
            <EditIcon size={14} /> Edit match
          </Link>
        }
      />

      <div className="stack-6">
        {/* Conditions */}
        {(contextLabel || contextParts.length > 0) && (
          <p className="text-sm text-secondary" style={{ margin: 0 }}>
            <span className="text-primary" style={{ fontWeight: 550 }}>Conditions:</span>{' '}
            {contextParts.length > 0 ? contextParts.join(' · ') : contextLabel}
            <span className="text-xs"> — ELEVN compares this match only with matches played in the same conditions.</span>
          </p>
        )}

        {/* Scorecard */}
        <section aria-labelledby="scorecard-heading">
          <SectionHeader id="scorecard-heading" title="Your scorecard" />
          {!battedThisMatch && !bowledThisMatch && !fielding ? (
            <div className="surface-muted text-sm text-secondary">No batting, bowling or fielding figures were recorded for this match.</div>
          ) : (
            <div className="metric-strip">
              <div className="metric">
                <div className="metric-label">Batting</div>
                {battedThisMatch && batting ? (
                  <>
                    <div className="metric-value" aria-label={`${batting.runs} runs off ${batting.balls} balls`}>
                      {batting.runs}
                      <span className="metric-unit"> ({batting.balls})</span>
                    </div>
                    <div className="metric-meta">
                      Strike rate {strikeRate ?? '—'} · {batting.dismissal}
                    </div>
                    <div className="metric-meta">
                      4s {batting.fours || 0} · 6s {batting.sixes || 0}
                      {batting.battingPosition ? ` · Batted at ${batting.battingPosition}` : ''}
                    </div>
                  </>
                ) : (
                  <div className="metric-meta">Did not bat</div>
                )}
              </div>
              <div className="metric">
                <div className="metric-label">Bowling</div>
                {bowledThisMatch && bowling ? (
                  <>
                    <div className="metric-value" aria-label={`${bowling.wickets || 0} wickets for ${bowling.runsConceded} runs`}>
                      {bowling.wickets || 0}/{bowling.runsConceded}
                      <span className="metric-unit"> {bowling.overs} ov</span>
                    </div>
                    <div className="metric-meta">Economy {economy ?? '—'}</div>
                    <div className="metric-meta">
                      Maidens {bowling.maidens || 0} · Wides {bowling.wides || 0} · No-balls {bowling.noBalls || 0}
                    </div>
                  </>
                ) : (
                  <div className="metric-meta">Did not bowl</div>
                )}
              </div>
              <div className="metric">
                <div className="metric-label">Fielding</div>
                {fielding ? (
                  <>
                    <div className="metric-value">{(fielding.catches || 0) + (fielding.runOuts || 0) + (fielding.stumpings || 0)}</div>
                    <div className="metric-meta">Dismissals involved in</div>
                    <div className="metric-meta">
                      Catches {fielding.catches || 0} · Run-outs {fielding.runOuts || 0} · Stumpings {fielding.stumpings || 0}
                    </div>
                  </>
                ) : (
                  <div className="metric-meta">Not recorded</div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Comparison with your usual */}
        {analysis && (hasComparison || analysis.battingAnalysis || analysis.bowlingAnalysis) && (
          <section aria-labelledby="compare-heading">
            <SectionHeader
              id="compare-heading"
              title="Compared with your usual"
              description="Your figures in this match against your own average in the same conditions."
              action={
                analysis.confidence ? (
                  <span className={`status ${analysis.confidence.level === 'high' ? 'status-good' : analysis.confidence.level === 'moderate' ? 'status-warn' : ''}`}>
                    {toSentenceCase(analysis.confidence.level)} confidence
                  </span>
                ) : undefined
              }
            />
            <div className="card stack-4">
              <p style={{ margin: 0, fontWeight: 550 }}>{analysis.overallAssessment}</p>

              {hasComparison && (
                <div className="table-scroll">
                  <table className="data-table data-table-responsive">
                    <thead>
                      <tr>
                        <th scope="col">Measure</th>
                        <th scope="col" className="num">This match</th>
                        <th scope="col" className="num">Your usual</th>
                        <th scope="col" className="num">Difference</th>
                        <th scope="col">Compared against</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analysis.contextualBatting && (
                        <tr>
                          <td data-label="Measure" className="responsive-td-primary">Strike rate</td>
                          <td data-label="This match" className="num">{analysis.contextualBatting.currentSR?.toFixed(1) ?? '—'}</td>
                          <td data-label="Your usual" className="num">
                            {analysis.contextualBatting.baseline.sampleCount > 0 ? analysis.contextualBatting.baseline.mean.toFixed(1) : '—'}
                          </td>
                          <td data-label="Difference" className="num">
                            {analysis.contextualBatting.deviation ? (
                              <span className={analysis.contextualBatting.deviation.percentDeviation >= 0 ? 'text-success' : 'text-danger'}>
                                {formatSigned(analysis.contextualBatting.deviation.percentDeviation, 1)}%
                                <span className="sr-only">
                                  ({analysis.contextualBatting.deviation.percentDeviation >= 0 ? 'above' : 'below'} baseline)
                                </span>
                              </span>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          <td data-label="Compared against" className="muted text-sm">
                            {analysis.contextualBatting.contextDescription} · {analysis.contextualBatting.sufficiencyLabel}
                          </td>
                        </tr>
                      )}
                      {analysis.contextualBowling && (
                        <tr>
                          <td data-label="Measure" className="responsive-td-primary">Economy <span className="text-xs text-secondary">(lower is better)</span></td>
                          <td data-label="This match" className="num">{analysis.contextualBowling.currentEcon?.toFixed(2) ?? '—'}</td>
                          <td data-label="Your usual" className="num">
                            {analysis.contextualBowling.baseline.sampleCount > 0 ? analysis.contextualBowling.baseline.mean.toFixed(2) : '—'}
                          </td>
                          <td data-label="Difference" className="num">
                            {analysis.contextualBowling.deviation ? (
                              <span className={analysis.contextualBowling.deviation.percentDeviation <= 0 ? 'text-success' : 'text-danger'}>
                                {formatSigned(analysis.contextualBowling.deviation.percentDeviation, 1)}%
                              </span>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                          <td data-label="Compared against" className="muted text-sm">
                            {analysis.contextualBowling.contextDescription} · {analysis.contextualBowling.sufficiencyLabel}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {availableFactors.length > 0 && (
                <div className="stack-2">
                  <h3 className="text-sm" style={{ margin: 0, fontWeight: 600 }}>Other things that were different</h3>
                  <p className="text-xs text-secondary" style={{ margin: 0 }}>
                    These measures differed from your personal baseline around this match. They are listed for context — ELEVN does not claim they caused the result.
                  </p>
                  <div className="row-list">
                    {availableFactors.map((factor) => (
                      <div key={factor.name} className="row-item">
                        <div className="row-main">
                          <div className="row-title">{toSentenceCase(factor.label)}</div>
                          <div className="row-meta tabular-nums">
                            {factorValue(factor.current)} vs {factorValue(factor.baselineMean)} usual
                          </div>
                        </div>
                        {factor.deviationPercent != null && (
                          <div className="row-figure tabular-nums">{formatSigned(factor.deviationPercent, 1)}%</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {missingFactors.length > 0 && (
                <p className="text-xs text-secondary cluster" style={{ margin: 0, gap: 'var(--space-1)' }}>
                  <AlertIcon size={13} />
                  <span>Not recorded around this match: {missingFactors.map((f) => toSentenceCase(f.label)).join(', ')}</span>
                </p>
              )}

              {analysis.confidence && (
                <details className="disclosure">
                  <summary>Why this confidence level</summary>
                  <div className="disclosure-body stack-2">
                    <ul className="text-sm text-secondary" style={{ margin: 0, paddingLeft: 'var(--space-5)' }}>
                      {analysis.confidence.reasons.map((reason, i) => (
                        <li key={i}>{reason}</li>
                      ))}
                    </ul>
                    <span className="text-xs text-secondary">{analysis.confidence.sampleSizeLabel}</span>
                  </div>
                </details>
              )}
            </div>
          </section>
        )}

        {!analysisResult.success && (
          <StatusAlertBanner
            tone="warning"
            message={`This match could not be compared with your usual right now: ${analysisResult.error}`}
          />
        )}

        {/* Recommendation Panel */}
        {analysis && <RecommendationPanel analysis={analysis} insight={savedInsight} />}

        {/* Saved observation */}
        {savedInsight && (
          <section aria-labelledby="insight-heading">
            <SectionHeader
              id="insight-heading"
              title="What ELEVN noticed"
              action={
                <Link
                  href={withReturnTo(`/insights?insight=${encodeURIComponent(savedInsight.id)}`, detailSelfHref)}
                  className="section-link"
                >
                  See the evidence →
                </Link>
              }
            />
            <div className="card stack-2">
              <div className="cluster" style={{ justifyContent: 'space-between' }}>
                <strong>{savedInsight.title}</strong>
                <span className="status">{toSentenceCase(savedInsight.confidence)} confidence</span>
              </div>
              {savedInsight.explanation && (
                <p className="text-sm text-secondary" style={{ margin: 0, lineHeight: 1.65 }}>
                  {savedInsight.explanation}
                </p>
              )}
              <span className="text-xs text-secondary">
                {toSentenceCase(labelForCode(savedInsight.category))} · {formatDate(savedInsight.date)}
              </span>
            </div>
          </section>
        )}

        {/* Connected Development Goals */}
        <MatchGoalLinkBar matchId={id} initialGoals={allGoals} returnPath={detailSelfHref} />

        {/* Notes */}
        {match.notes && (
          <section aria-labelledby="notes-heading">
            <SectionHeader id="notes-heading" title="Your notes" />
            <div className="surface-muted text-secondary" style={{ whiteSpace: 'pre-wrap' }}>{match.notes}</div>
          </section>
        )}
      </div>
    </div>
  );
}
