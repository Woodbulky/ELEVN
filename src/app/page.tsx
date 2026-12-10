import { labelForCode } from '@/lib/display-labels';
import { getDashboardData, getTimelineData } from '@/actions/analysis';
import { getGoalsWithProgress } from '@/actions/goals';
import { Pavilion } from '@/components/fieldbook/Pavilion';
import { getMatches } from '@/actions/matches';
import { Sparkline } from '@/components/charts/Sparkline';
import { FirstTimeGuidanceCard } from '@/components/dashboard/FirstTimeGuidanceCard';
import { GoalProgressBar, goalStatusLabel, goalStatusTone } from '@/components/goals/GoalProgressBar';
import { toTimelineItemView } from '@/components/timeline/timeline-items';
import { DashboardIcon, PlusIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { PageHeader, SectionHeader } from '@/components/ui/PageHeader';
import { describeWorkloadRatio, formatDate, formatLongDate, formatShortDate, toSentenceCase } from '@/lib/format';
import { DEVELOPMENT_PRIORITIES, ONBOARDING_FORMATS } from '@/types';
import Link from 'next/link';

export const metadata = {
  title: 'Overview — ELEVN',
  description: 'Your current focus, recent performance and next actions',
};

function priorityLabel(val: string): string {
  return DEVELOPMENT_PRIORITIES.find((p) => p.value === val)?.label ?? val;
}

function formatLabel(val: string): string {
  return ONBOARDING_FORMATS.find((f) => f.value === val)?.label ?? val;
}

/** One role-aware training shortcut, derived only from the saved profile. */
function suggestedTrainingLog(role: string | null, priorities: string[]): { href: string; label: string } {
  if (role === 'Bowler' || role === 'Bowling all-rounder' || priorities.includes('improve_bowling')) {
    return { href: '/training/new?activityType=bowling', label: 'Log bowling session' };
  }
  if (role === 'Wicketkeeper-batter') {
    return { href: '/training/new?activityType=fielding', label: 'Log keeping session' };
  }
  return { href: '/training/new?activityType=batting', label: 'Log batting session' };
}

const CONFIDENCE_LABEL: Record<string, { label: string; tone: string }> = {
  high: { label: 'High confidence', tone: 'status-good' },
  moderate: { label: 'Moderate confidence', tone: 'status-warn' },
  low: { label: 'Low confidence', tone: '' },
  insufficient: { label: 'Not enough data', tone: '' },
};

export default async function Overview() {
  const result = await getDashboardData();

  if (!result.success) {
    return (
      <PageErrorCard
        title="Overview"
        message={result.error || 'Failed to load your overview.'}
        category={result.category}
        backHref="/matches"
        backLabel="View matches"
      />
    );
  }

  const data = result.data;
  const profile = data.athleteProfile;
  const [archive, goalsResult, timelineResult] = await Promise.all([
    data.matchCount ? getMatches() : Promise.resolve(null),
    data.goalCount ? getGoalsWithProgress() : Promise.resolve(null),
    getTimelineData(),
  ]);
  const latest = archive?.success ? archive.data[0] : null;
  const hasData = data.matchCount > 0 || data.sessionCount > 0 || data.sleepCount > 0 || data.recoveryCount > 0;
  const onboardingIncomplete =
    !data.isDemoMode && profile !== null && profile.onboardingStatus !== 'completed';

  const activeGoals = goalsResult?.success
    ? goalsResult.data
        .filter((g) => g.goalStatus === 'active')
        .sort((a, b) => {
          const rank = (s: string) => (s === 'declining' || s === 'stagnant' ? 0 : s === 'at_risk' ? 1 : 2);
          return rank(a.progressStatus) - rank(b.progressStatus);
        })
    : [];

  const recentActivity = timelineResult.success
    ? timelineResult.data
        .map((entry, idx) => toTimelineItemView(entry, idx))
        .sort((a, b) => (b.date !== a.date ? b.date.localeCompare(a.date) : (b.time ?? '').localeCompare(a.time ?? '')))
        .slice(0, 6)
    : [];

  const battingSparkData = data.sparklineBattingSR.map((d) => ({ value: d.sr, label: formatShortDate(d.date) }));
  const bowlingSparkData = data.sparklineBowlingEcon.map((d) => ({ value: d.econ, label: formatShortDate(d.date) }));
  const loadSparkData = data.sparklineLoad7d.map((d) => ({ value: d.load, label: `Week to ${formatShortDate(d.date)}` }));
  const workload = describeWorkloadRatio(data.trainingLoad.acwr);
  const suggestedLog = suggestedTrainingLog(profile?.playingRole ?? null, profile?.developmentPriorities ?? []);

  const identity = [
    profile?.playingRole,
    profile?.experienceLevel ? `${profile.experienceLevel} level` : null,
    profile?.primaryFormats.length ? profile.primaryFormats.map(formatLabel).join(', ') : null,
  ].filter(Boolean);

  const today = new Date().toISOString().slice(0, 10);
  const focus = data.topPriorityRecommendation;

  return (
    <div className="animate-fade-in">
      <PageHeader
        context={formatLongDate(today)}
        title={profile?.name || 'Overview'}
        description={identity.length > 0 ? identity.join(' · ') : 'Your current focus, recent performance and what to log next.'}
        actions={
          <>
            <Link href="/matches/new" className="btn btn-primary">
              <PlusIcon size={14} /> Log match
            </Link>
            <Link href={suggestedLog.href} className="btn btn-secondary">{suggestedLog.label}</Link>
            <Link href="/wellness/new" className="btn btn-secondary">Log wellness</Link>
          </>
        }
      />

      {onboardingIncomplete && profile && (
        <div className="alert alert-info" role="status">
          <div className="alert-body">
            <span>
              <strong>
                {profile.onboardingStatus === 'in_progress'
                  ? `Profile setup is on step ${profile.onboardingStep} of 6. `
                  : 'Your athlete profile is not set up yet. '}
              </strong>
              Your role, formats and main goal let ELEVN tailor suggestions and comparisons.
            </span>
          </div>
          <div className="alert-actions">
            <Link href="/onboarding" className="btn btn-primary btn-sm">
              {profile.onboardingStatus === 'in_progress' ? 'Resume setup' : 'Start setup'}
            </Link>
          </div>
        </div>
      )}

      <FirstTimeGuidanceCard
        profile={profile}
        counts={{
          matches: data.matchCount,
          sessions: data.sessionCount,
          sleep: data.sleepCount,
          recovery: data.recoveryCount,
          nutrition: data.nutritionCount,
          insights: data.insightCount,
        }}
        isDemoMode={data.isDemoMode}
      />

      {!hasData ? (
        <div className="empty-state">
          <div className="empty-state-icon"><DashboardIcon size={20} /></div>
          <div className="empty-state-title">
            {profile?.playingRole ? `Ready for your first entries as ${profile.playingRole.toLowerCase()}` : 'Welcome to ELEVN'}
          </div>
          <div className="empty-state-description">
            Nothing has been recorded yet. Personal baselines and findings appear once you have at least three entries in an
            area — ELEVN never fills the gaps with estimated numbers.
          </div>
          <div className="cluster">
            <Link href="/training/new" className="btn btn-primary">Log training</Link>
            <Link href="/matches/new" className="btn btn-secondary">Log match</Link>
            <Link href="/wellness/new" className="btn btn-secondary">Log sleep or recovery</Link>
          </div>
        </div>
      ) : (
        <div className="home-grid">
          {/* ── Main column ── */}
          <div className="stack-5" style={{ minWidth: 0 }}>
            {/* Current focus */}
            <section className="focus-panel" aria-labelledby="focus-heading">
              <div className="cluster" style={{ justifyContent: 'space-between' }}>
                <span className="eyebrow" style={{ marginBottom: 0 }}>
                  Current focus
                  {focus && (data.activeRecommendationsCount ?? 0) > 1 ? ` · 1 of ${data.activeRecommendationsCount} open priorities` : ''}
                </span>
                {focus && (
                  <span className="status status-brand">{toSentenceCase(focus.priorityTier)} priority</span>
                )}
              </div>
              {focus ? (
                <>
                  <h2 id="focus-heading" className="focus-panel-title">{focus.title}</h2>
                  <p className="text-secondary" style={{ fontSize: 'var(--text-md)', lineHeight: 1.55, maxWidth: '70ch' }}>
                    {focus.suggestedAction}
                  </p>
                  <div className="cluster text-sm text-secondary" style={{ marginTop: 'var(--space-3)', gap: 'var(--space-2) var(--space-4)' }}>
                    {focus.goalTitle && <span>Goal: <strong className="text-primary">{focus.goalTitle}</strong></span>}
                    {focus.monitoringMetric && <span>Track: <strong className="text-primary">{labelForCode(focus.monitoringMetric)}</strong></span>}
                  </div>
                  <div className="cluster" style={{ marginTop: 'var(--space-4)' }}>
                    <Link href={`/insights?rec=${encodeURIComponent(focus.id)}`} className="btn btn-primary btn-sm">
                      See why and the evidence
                    </Link>
                    <Link href="/insights" className="btn btn-secondary btn-sm">All priorities</Link>
                  </div>
                </>
              ) : (
                <>
                  <h2 id="focus-heading" className="focus-panel-title">No open priorities right now</h2>
                  <p className="text-secondary">
                    Priorities appear when your records show a clear, evidence-backed pattern. Keep logging, or ask ELEVN about your recent data.
                  </p>
                  <div className="cluster" style={{ marginTop: 'var(--space-3)' }}>
                    <Link href="/insights" className="btn btn-secondary btn-sm">Open intelligence</Link>
                  </div>
                </>
              )}
            </section>

            {/* Performance snapshot */}
            <section aria-labelledby="snapshot-heading">
              <SectionHeader
                id="snapshot-heading"
                title="Performance snapshot"
                description="Your latest figures, each compared with your own history."
                action={<Link href="/performance" className="section-link">Explore performance →</Link>}
              />
              <div className="metric-strip">
                <div className="metric">
                  <span className="metric-label">Batting strike rate</span>
                  <span className="metric-value num">
                    {data.battingStats.overallStrikeRate !== null ? data.battingStats.overallStrikeRate.toFixed(1) : '—'}
                  </span>
                  <span className="metric-meta num">
                    {data.battingStats.totalInnings} innings
                    {data.battingStats.battingAverage !== null ? ` · avg ${data.battingStats.battingAverage.toFixed(1)}` : ''}
                  </span>
                  {battingSparkData.length >= 2 && (
                    <div style={{ marginTop: 'var(--space-2)' }}>
                      <Sparkline
                        data={battingSparkData}
                        color="var(--chart-series-1)"
                        baseline={data.battingStats.overallStrikeRate ?? undefined}
                        valuePrefix="SR "
                        decimals={1}
                        height={36}
                        ariaLabel={`Batting strike rate in the last ${battingSparkData.length} innings`}
                      />
                      <span className="text-xs text-tertiary">Last {battingSparkData.length} innings · dashed line is your average</span>
                    </div>
                  )}
                </div>
                <div className="metric">
                  <span className="metric-label">Bowling economy</span>
                  <span className="metric-value num">
                    {data.bowlingStats.overallEconomy !== null ? data.bowlingStats.overallEconomy.toFixed(2) : '—'}
                  </span>
                  <span className="metric-meta num">
                    {data.bowlingStats.totalInnings} innings
                    {data.bowlingStats.totalWickets > 0 ? ` · ${data.bowlingStats.totalWickets} wickets` : ''}
                  </span>
                  {bowlingSparkData.length >= 2 && (
                    <div style={{ marginTop: 'var(--space-2)' }}>
                      <Sparkline
                        data={bowlingSparkData}
                        color="var(--chart-series-1)"
                        baseline={data.bowlingStats.overallEconomy ?? undefined}
                        valuePrefix="Econ "
                        decimals={2}
                        height={36}
                        ariaLabel={`Bowling economy in the last ${bowlingSparkData.length} innings`}
                      />
                      <span className="text-xs text-tertiary">Last {bowlingSparkData.length} innings · lower is better</span>
                    </div>
                  )}
                </div>
                <div className="metric">
                  <span className="metric-label">Training load, last 7 days</span>
                  <span className="metric-value num">
                    {data.trainingLoad.load7d}
                    <span className="metric-unit"> AU</span>
                  </span>
                  <span className="metric-meta num">
                    {data.trainingLoad.totalSessions7d} sessions · {data.trainingLoad.loadTrend}
                    {data.trainingLoad.unratedSessions7d > 0 ? ` · ${data.trainingLoad.unratedSessions7d} unrated` : ''}
                  </span>
                  {loadSparkData.length >= 2 && (
                    <div style={{ marginTop: 'var(--space-2)' }}>
                      <Sparkline
                        data={loadSparkData}
                        color="var(--chart-series-1)"
                        valuePrefix=""
                        decimals={0}
                        height={36}
                        ariaLabel="Weekly training load over the last six weeks"
                      />
                      <span className="text-xs text-tertiary">Weekly load, last {loadSparkData.length} weeks</span>
                    </div>
                  )}
                </div>
                <div className="metric">
                  <span className="metric-label">Sleep, latest night</span>
                  <span className="metric-value num">
                    {data.latestSleep ? data.latestSleep.durationHours.toFixed(1) : '—'}
                    {data.latestSleep && <span className="metric-unit"> h</span>}
                  </span>
                  <span className="metric-meta num">
                    {data.sleepDeviation && data.sleepBaseline
                      ? `${data.sleepDeviation.percentDeviation >= 0 ? '+' : '−'}${Math.abs(data.sleepDeviation.percentDeviation)}% vs your usual`
                      : data.latestSleep
                        ? formatDate(data.latestSleep.date)
                        : 'No sleep recorded'}
                  </span>
                  {data.latestRecovery && (
                    <dl className="kv-grid" style={{ marginTop: 'var(--space-3)', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 'var(--space-2)' }}>
                      {([
                        ['Energy', data.latestRecovery.energy],
                        ['Fatigue', data.latestRecovery.fatigue],
                        ['Soreness', data.latestRecovery.soreness],
                        ['Stress', data.latestRecovery.stress],
                      ] as const).map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-xs">{label}</dt>
                          <dd style={{ fontSize: 'var(--text-base)' }}>{value != null ? `${value}/10` : '—'}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {data.latestRecovery && <span className="text-xs text-tertiary">Self-reported, {formatShortDate(data.latestRecovery.date)}</span>}
                </div>
              </div>

              {data.hasMixedCricketContexts && (data.distinctCricketContexts?.length ?? 0) > 1 && (
                <div className="context-note" role="note" style={{ marginTop: 'var(--space-3)' }}>
                  These batting and bowling figures combine {data.distinctCricketContexts!.length} different match conditions (
                  {data.distinctCricketContexts!.slice(0, 3).map((c) => `${c.label} ×${c.count}`).join(', ')}). Compare like with like
                  before reading a trend. <Link href="/performance?view=cricket">Compare match conditions</Link>
                </div>
              )}
            </section>

            {/* Findings */}
            {data.recentInsights.length > 0 && (
              <section aria-labelledby="noticed-heading">
                <SectionHeader
                  id="noticed-heading"
                  title="What ELEVN noticed"
                  description="Observations from your records. They describe patterns, not causes."
                  action={<Link href="/insights" className="section-link">All findings →</Link>}
                />
                <div className="row-list">
                  {data.recentInsights.slice(0, 3).map((insight) => {
                    const conf = CONFIDENCE_LABEL[insight.confidence] ?? { label: `${insight.confidence} confidence`, tone: '' };
                    return (
                      <article key={insight.id} className="row-item" style={{ alignItems: 'flex-start' }}>
                        <div className="row-main">
                          <div className="row-meta" style={{ marginTop: 0, marginBottom: 2 }}>
                            {toSentenceCase(labelForCode(insight.category))} · {formatDate(insight.date)}
                          </div>
                          <h3 className="row-title">{insight.title}</h3>
                          {insight.explanation && (
                            <p className="text-secondary" style={{ marginTop: 4, lineHeight: 1.55 }}>{insight.explanation}</p>
                          )}
                          <div className="cluster" style={{ marginTop: 'var(--space-2)', gap: 'var(--space-4)' }}>
                            <span className={`status ${conf.tone}`}>{conf.label}</span>
                            <Link href={`/insights?insight=${encodeURIComponent(insight.id)}`} className="section-link">
                              View evidence
                            </Link>
                            {insight.matchId && (
                              <Link href={`/matches/${insight.matchId}?returnTo=%2F`} className="section-link">
                                Open match
                              </Link>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Recent activity */}
            {recentActivity.length > 0 && (
              <section aria-labelledby="activity-heading">
                <SectionHeader
                  id="activity-heading"
                  title="Recent activity"
                  action={<Link href="/timeline" className="section-link">Full timeline →</Link>}
                />
                <div className="row-list">
                  {recentActivity.map((item) => {
                    const body = (
                      <>
                        <div className="row-main">
                          <div className="row-title">{item.title}</div>
                          <div className="row-meta">{item.title === item.categoryLabel ? '' : `${item.categoryLabel} · `}{formatDate(item.date)}{item.summary ? ` · ${item.summary}` : ''}</div>
                        </div>
                        {item.primaryStat && (
                          <div className="row-figure">
                            <strong>{item.primaryStat}</strong>
                            {item.secondaryStat && <small>{item.secondaryStat}</small>}
                          </div>
                        )}
                      </>
                    );
                    return item.link ? (
                      <Link key={item.key} href={item.link} className="row-item">{body}</Link>
                    ) : (
                      <div key={item.key} className="row-item">{body}</div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>

          {/* ── Side column ── */}
          <aside className="stack-5" style={{ minWidth: 0 }} aria-label="Match, goals and training summary">
            {/* Recent match */}
            <section className="fieldbook-cover" style={{ gridTemplateColumns: '1fr' }} aria-labelledby="latest-match-heading">
              <Pavilion />
              <div className="cover-copy">
                <div className="cover-kicker">{latest ? `Latest match · ${formatDate(latest.match.date)}` : 'Matches'}</div>
                <h2 id="latest-match-heading">
                  {latest?.match.opponent ? `vs ${latest.match.opponent}` : latest ? 'Latest scorecard' : 'No matches yet'}
                </h2>
                {latest ? (
                  <>
                    <p className="text-sm text-secondary">
                      {[latest.match.venue, labelForCode(latest.match.format), latest.match.result ? toSentenceCase(labelForCode(latest.match.result)) : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <div className="cover-score">
                      {latest.batting && (
                        <span>
                          <b>{latest.batting.runs}</b> <span className="text-secondary">({latest.batting.balls})</span>
                        </span>
                      )}
                      {latest.bowling && (
                        <span>
                          <b>{latest.bowling.wickets}/{latest.bowling.runsConceded}</b>{' '}
                          <span className="text-secondary">{latest.bowling.overs} ov</span>
                        </span>
                      )}
                    </div>
                    <Link href={`/matches/${latest.match.id}`} className="section-link" style={{ display: 'inline-block', marginTop: 'var(--space-2)' }}>
                      Open scorecard →
                    </Link>
                  </>
                ) : (
                  <Link href="/matches/new" className="section-link">Log your first match →</Link>
                )}
              </div>
            </section>

            {/* Goals */}
            <section aria-labelledby="goals-heading">
              <SectionHeader
                id="goals-heading"
                title="Active goals"
                action={<Link href="/goals" className="section-link">Manage →</Link>}
              />
              {activeGoals.length === 0 ? (
                <div className="surface-muted text-sm text-secondary">
                  No active goals. <Link href="/goals" className="section-link">Set a goal</Link> to track progress against a measured target.
                </div>
              ) : (
                <div className="row-list">
                  {activeGoals.slice(0, 3).map((goal) => {
                    const tone = goalStatusTone(goal.progressStatus);
                    return (
                      <Link key={goal.id} href={`/goals/${goal.id}`} className="row-item" style={{ display: 'block' }}>
                        <div className="row-title">{goal.title}</div>
                        <div className="cluster" style={{ justifyContent: 'space-between', margin: '4px 0 6px' }}>
                          <span className={`status ${tone}`}>{goalStatusLabel(goal.progressStatus)}</span>
                          {goal.targetDate && <span className="text-xs text-secondary">by {formatDate(goal.targetDate)}</span>}
                        </div>
                        <GoalProgressBar goal={goal} compact />
                      </Link>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Training this week */}
            <section aria-labelledby="week-heading">
              <SectionHeader
                id="week-heading"
                title="Training this week"
                action={<Link href="/training" className="section-link">Training →</Link>}
              />
              <div className="surface-muted">
                <dl className="kv-grid" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
                  <div>
                    <dt>Cricket load</dt>
                    <dd>{data.trainingLoad.cricketLoad7d} AU</dd>
                  </div>
                  <div>
                    <dt>Physical load</dt>
                    <dd>{data.trainingLoad.physicalLoad7d} AU</dd>
                  </div>
                  <div>
                    <dt>Duration</dt>
                    <dd>{data.trainingLoad.totalDuration7d} min</dd>
                  </div>
                  <div>
                    <dt>Average RPE</dt>
                    <dd>{data.trainingLoad.avgRPE7d ?? '—'}{data.trainingLoad.avgRPE7d != null ? ' /10' : ''}</dd>
                  </div>
                </dl>
                <div style={{ marginTop: 'var(--space-3)', paddingTop: 'var(--space-3)', borderTop: '1px solid var(--border-subtle)' }}>
                  <div className="text-sm">
                    Workload ratio <strong className="num">{workload.value}</strong>
                    <span className="text-secondary"> · {workload.band}</span>
                  </div>
                  <p className="text-xs text-tertiary" style={{ marginTop: 2 }}>{workload.note}</p>
                </div>
              </div>
            </section>

            {/* Athlete profile */}
            {profile && (profile.developmentPriorities.length > 0 || profile.primaryGoalTitle) && (
              <section aria-labelledby="profile-heading">
                <SectionHeader
                  id="profile-heading"
                  title="Your priorities"
                  action={<Link href="/profile" className="section-link">Edit →</Link>}
                />
                <div className="text-sm text-secondary stack-2">
                  {profile.developmentPriorities.length > 0 && (
                    <p>{profile.developmentPriorities.slice(0, 4).map(priorityLabel).join(' · ')}</p>
                  )}
                  {profile.primaryGoalTitle && (
                    <p>
                      Main goal: <span className="text-primary">{profile.primaryGoalTitle}</span>
                      {profile.primaryGoalTargetDate ? ` (by ${formatDate(profile.primaryGoalTargetDate)})` : ''}
                    </p>
                  )}
                  <p className="text-xs text-tertiary">Declared by you during setup.</p>
                </div>
              </section>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
