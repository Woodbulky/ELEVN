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
        title="Match Detail"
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
    match.matchEnvironment ? ({ GROUND: 'Ground', BOX_TURF: 'Box/Turf' } as Record<string,string>)[match.matchEnvironment] ?? match.matchEnvironment : null,
    match.pitchType ? getPitchTypeLabel(match.pitchType) : null,
    match.matchOvers ? `${match.matchOvers} ov` : null,
  ].filter(Boolean) as string[];

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div style={{ flex: 1 }}>
          <Breadcrumbs
            items={[
              { label: returnLabel, href: safeReturnTo },
              { label: `vs ${match.opponent || 'Match'}` },
            ]}
          />
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginBottom: 'var(--space-3)' }}>
            <span className="badge badge-purple">{labelForCode(match.format)}</span>
            {match.matchType && <span className="badge badge-gray">{match.matchType}</span>}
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

          <h1 className="page-title">vs {match.opponent || 'Unknown'}</h1>
          <p className="page-subtitle mono-num">{match.date} · {match.venue || 'Venue not recorded'}</p>

          {/* Context label row */}
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 'var(--space-3)' }}>
            {contextLabel && <span className="badge badge-purple" style={{ fontSize: '11px' }}>{contextLabel}</span>}
            {contextParts.map((p, i) => (
              <span key={i} className="badge badge-gray" style={{ fontSize: '11px' }}>{p}</span>
            ))}
            {match.ownTeamName && (
              <span className="badge badge-gray" style={{ fontSize: '11px' }}>{match.ownTeamName}</span>
            )}
          </div>
        </div>

        <div className="page-actions">
          <Link href={withReturnTo(`/matches/${match.id}/edit`, detailSelfHref)} className="btn btn-secondary btn-sm">
            <EditIcon size={14} /> Edit Match
          </Link>
        </div>
      </div>

      <div className="stagger-children">
        {/* Performance Cards */}
        <div className="stat-grid" style={{ marginBottom: 'var(--space-6)' }}>
          {batting && batting.dismissal !== 'Did Not Bat' && (
            <div className="card stat-card">
              <h2 className="card-title">Batting</h2>
              <div className="card-value mono-num" aria-label={`${batting.runs} runs off ${batting.balls} balls`}>
                {batting.runs}<span style={{ fontSize: 'var(--text-base)', color: 'var(--text-secondary)', fontWeight: 400 }}> ({batting.balls})</span>
              </div>
              <div className="card-subtitle mono-num">SR {strikeRate} · {batting.dismissal}</div>
              <div className="mono-num" style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                4s {batting.fours || 0} · 6s {batting.sixes || 0}
                {batting.battingPosition ? ` · Pos #${batting.battingPosition}` : ''}
              </div>
            </div>
          )}

          {bowling && bowling.overs > 0 && (
            <div className="card stat-card">
              <h2 className="card-title">Bowling</h2>
              <div className="card-value mono-num" aria-label={`${bowling.wickets || 0} wickets for ${bowling.runsConceded} runs`}>
                {bowling.wickets || 0}/{bowling.runsConceded}
              </div>
              <div className="card-subtitle mono-num">Econ {economy} · {bowling.overs} ov</div>
              <div className="mono-num" style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                Maidens {bowling.maidens || 0} · Wd {bowling.wides || 0} · Nb {bowling.noBalls || 0}
              </div>
            </div>
          )}

          {fielding && (
            <div className="card stat-card">
              <h2 className="card-title">Fielding</h2>
              <div className="card-value mono-num">{(fielding.catches || 0) + (fielding.runOuts || 0) + (fielding.stumpings || 0)}</div>
              <div className="card-subtitle">Dismissals</div>
              <div className="mono-num" style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                Catches {fielding.catches || 0} · RO {fielding.runOuts || 0} · St {fielding.stumpings || 0}
              </div>
            </div>
          )}
        </div>

        {/* ── ELEVN Contextual Analysis ── */}
        {analysis && (analysis.contextualBatting || analysis.contextualBowling || analysis.battingAnalysis || analysis.bowlingAnalysis) && (
          <div className="evidence-panel" style={{ marginBottom: 'var(--space-6)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-5)' }}>
              <h2 style={{ fontSize: 'var(--text-lg)', fontWeight: 700 }}>ELEVN Analysis</h2>
              {analysis.confidence && (
                <span className={`badge badge-confidence-${analysis.confidence.level}`}>
                  Confidence: {analysis.confidence.level}
                </span>
              )}
            </div>

            {/* Overall Assessment */}
            <div className="card-glass" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-5)', textAlign: 'center' }}>
              <div className="metric-label">Overall Assessment</div>
              <div style={{ fontSize: 'var(--text-lg)', fontWeight: 700, color: 'var(--text-primary)', marginTop: 'var(--space-1)' }}>
                {analysis.overallAssessment}
              </div>
            </div>

            {/* Batting — Contextual Comparison (Section 9) */}
            {analysis.contextualBatting && (
              <div className="evidence-section">
                <h3 className="evidence-section-title">Batting Performance</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)', flexWrap: 'wrap', marginBottom: 'var(--space-4)' }}>
                  <div>
                    <div className="metric-label">Current SR</div>
                    <div className="metric-value mono-num" style={{ fontSize: 'var(--text-2xl)' }}>
                      {analysis.contextualBatting.currentSR?.toFixed(1) ?? '—'}
                    </div>
                  </div>
                  <div style={{ fontSize: 'var(--text-xl)', color: 'var(--text-tertiary)' }}>vs</div>
                  <div>
                    <div className="metric-label">Contextual Baseline SR</div>
                    <div className="metric-value mono-num" style={{ fontSize: 'var(--text-2xl)', color: 'var(--text-secondary)' }}>
                      {analysis.contextualBatting.baseline.sampleCount > 0
                        ? analysis.contextualBatting.baseline.mean.toFixed(1)
                        : '—'}
                    </div>
                  </div>
                  {analysis.contextualBatting.deviation && (
                    <>
                      <div style={{ fontSize: 'var(--text-xl)', color: 'var(--text-tertiary)' }}>|</div>
                      <div>
                        <div className="metric-label">Deviation</div>
                        <div className={`deviation mono-num ${analysis.contextualBatting.deviation.percentDeviation >= 0 ? 'deviation-up' : 'deviation-down'}`}>
                          {analysis.contextualBatting.deviation.percentDeviation >= 0 ? '↑ +' : '↓ '}
                          {analysis.contextualBatting.deviation.percentDeviation.toFixed(1)}%
                          <span className="sr-only">
                            ({analysis.contextualBatting.deviation.percentDeviation >= 0 ? 'above' : 'below'} baseline)
                          </span>
                        </div>
                      </div>
                    </>
                  )}
                </div>
                {/* Context info */}
                <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>Comparison:</span>
                  <span className="badge badge-purple" style={{ fontSize: '11px' }}>
                    {analysis.contextualBatting.contextDescription}
                  </span>
                  <span className={`badge ${
                    analysis.contextualBatting.sufficiency === 'none' ? 'badge-red' : 'badge-gray'
                  }`} style={{ fontSize: '11px' }}>
                    {analysis.contextualBatting.sufficiencyLabel}
                  </span>
                </div>
              </div>
            )}

            {/* Bowling — Contextual Comparison (Section 9) */}
            {analysis.contextualBowling && (
              <div className="evidence-section">
                <h3 className="evidence-section-title">Bowling Performance</h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)', flexWrap: 'wrap', marginBottom: 'var(--space-4)' }}>
                  <div>
                    <div className="metric-label">Current Economy</div>
                    <div className="metric-value mono-num" style={{ fontSize: 'var(--text-2xl)' }}>
                      {analysis.contextualBowling.currentEcon?.toFixed(2) ?? '—'}
                    </div>
                  </div>
                  <div style={{ fontSize: 'var(--text-xl)', color: 'var(--text-tertiary)' }}>vs</div>
                  <div>
                    <div className="metric-label">Contextual Baseline Economy</div>
                    <div className="metric-value mono-num" style={{ fontSize: 'var(--text-2xl)', color: 'var(--text-secondary)' }}>
                      {analysis.contextualBowling.baseline.sampleCount > 0
                        ? analysis.contextualBowling.baseline.mean.toFixed(2)
                        : '—'}
                    </div>
                  </div>
                  {analysis.contextualBowling.deviation && (
                    <>
                      <div style={{ fontSize: 'var(--text-xl)', color: 'var(--text-tertiary)' }}>|</div>
                      <div>
                        <div className="metric-label">Deviation</div>
                        <div className={`deviation mono-num ${analysis.contextualBowling.deviation.percentDeviation <= 0 ? 'deviation-up' : 'deviation-down'}`}>
                          {analysis.contextualBowling.deviation.percentDeviation >= 0 ? '+' : ''}{analysis.contextualBowling.deviation.percentDeviation.toFixed(1)}%
                        </div>
                      </div>
                    </>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>Comparison:</span>
                  <span className="badge badge-purple" style={{ fontSize: '11px' }}>
                    {analysis.contextualBowling.contextDescription}
                  </span>
                  <span className={`badge ${
                    analysis.contextualBowling.sufficiency === 'none' ? 'badge-red' : 'badge-gray'
                  }`} style={{ fontSize: '11px' }}>
                    {analysis.contextualBowling.sufficiencyLabel}
                  </span>
                </div>
              </div>
            )}

            {/* Contributing Factors */}
            {analysis.factors.length > 0 && (
              <div className="evidence-section">
                <div className="evidence-section-title">Potential Contributing Factors</div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginBottom: 'var(--space-3)', fontStyle: 'italic' }}>
                  These factors showed deviations from your personal baseline. ELEVN does not claim causation.
                </div>
                {analysis.factors.filter(f => f.dataAvailable).map(factor => (
                  <div key={factor.name} className="evidence-factor">
                    <div className="evidence-factor-name">{factor.label}</div>
                    <div className="evidence-factor-values mono-num">
                      <span className="evidence-factor-current">{factor.current != null ? factor.current.toFixed(1) : '—'}</span>
                      <span className="evidence-factor-baseline">vs {factor.baselineMean != null ? factor.baselineMean.toFixed(1) : '—'} baseline</span>
                      {factor.deviationPercent != null && (
                        <span className={`deviation ${factor.deviationPercent >= 0 ? 'deviation-up' : 'deviation-down'}`}>
                          {factor.deviationPercent >= 0 ? '↑ +' : '↓ '}{factor.deviationPercent.toFixed(1)}%
                        </span>
                      )}
                    </div>
                  </div>
                ))}
                {analysis.factors.filter(f => !f.dataAvailable).length > 0 && (
                  <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
                    <AlertIcon size={13} />
                    <span>Missing data for: {analysis.factors.filter(f => !f.dataAvailable).map(f => f.label).join(', ')}</span>
                  </div>
                )}
              </div>
            )}

            {/* Confidence */}
            {analysis.confidence && (
              <div className="evidence-section" style={{ borderBottom: 'none', paddingBottom: 0, marginBottom: 0 }}>
                <div className="evidence-section-title">Confidence Assessment</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {analysis.confidence.reasons.map((reason, i) => (
                    <div key={i} style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                      • {reason}
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: 'var(--space-3)' }}>
                  <span className="badge badge-gray">{analysis.confidence.sampleSizeLabel}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {!analysisResult.success && (
          <div style={{ marginBottom: 'var(--space-6)' }}>
            <StatusAlertBanner
              tone="warning"
              message={`Match performance analysis could not be evaluated right now: ${analysisResult.error}`}
            />
          </div>
        )}

        {/* Recommendation Panel */}
        {analysis && (
          <RecommendationPanel analysis={analysis} insight={savedInsight} />
        )}

        {/* Saved ELEVN Insight */}
        {savedInsight && (
          <div className="card" style={{ marginBottom: 'var(--space-6)' }}>
            <div className="card-header">
              <h2 className="card-title">Saved ELEVN Insight</h2>
              <span className={`badge badge-confidence-${savedInsight.confidence}`}>
                Confidence: {savedInsight.confidence}
              </span>
            </div>
            <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: 'var(--space-3)' }}>
              {savedInsight.title}
            </div>
            {savedInsight.explanation && (
              <p style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', lineHeight: 1.7, margin: '0 0 var(--space-3)' }}>
                {savedInsight.explanation}
              </p>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <span className="badge badge-gray" style={{ fontSize: '10px' }}>{savedInsight.category}</span>
                <span className="badge badge-gray" style={{ fontSize: '10px' }}>{savedInsight.date}</span>
              </div>
              <Link
                href={withReturnTo(`/insights?insight=${encodeURIComponent(savedInsight.id)}`, detailSelfHref)}
                className="btn btn-ghost btn-sm"
              >
                Inspect in Intelligence →
              </Link>
            </div>
          </div>
        )}

        {/* Connected Development Goals */}
        <MatchGoalLinkBar matchId={id} initialGoals={allGoals} returnPath={detailSelfHref} />

        {/* Notes */}
        {match.notes && (
          <div className="card">
            <h2 className="card-title" style={{ marginBottom: 'var(--space-3)' }}>Notes</h2>
            <p className="text-secondary">{match.notes}</p>
          </div>
        )}
      </div>
    </div>
  );
}
