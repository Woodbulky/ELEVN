import { labelForCode } from '@/lib/display-labels';
import { getDashboardData } from '@/actions/analysis';
import { Pavilion } from '@/components/fieldbook/Pavilion';
import { getMatches } from '@/actions/matches';
import { Sparkline } from '@/components/charts/Sparkline';
import { FirstTimeGuidanceCard } from '@/components/dashboard/FirstTimeGuidanceCard';
import { DashboardIcon, PlusIcon } from '@/components/ui/Icons';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { DEVELOPMENT_PRIORITIES, ONBOARDING_FORMATS } from '@/types';
import Link from 'next/link';

export const metadata = {
  title: 'Dashboard — ELEVN',
  description: 'Your performance intelligence at a glance',
};

function priorityLabel(val: string): string {
  return DEVELOPMENT_PRIORITIES.find((p) => p.value === val)?.label ?? val;
}

function formatLabel(val: string): string {
  return ONBOARDING_FORMATS.find((f) => f.value === val)?.label ?? val;
}

function buildRoleTailoredShortcuts(params: {
  role: string | null;
  priorities: string[];
}): Array<{ href: string; label: string }> {
  const { role, priorities } = params;
  const shortcuts: Array<{ href: string; label: string }> = [];

  if (role === 'Bowler' || role === 'Bowling all-rounder' || priorities.includes('improve_bowling')) {
    shortcuts.push({ href: '/training/new?activityType=bowling', label: 'Log Bowling Session' });
  } else if (role === 'Wicketkeeper-batter') {
    shortcuts.push({ href: '/training/new?activityType=fielding', label: 'Log Keeping / Fielding' });
  } else {
    shortcuts.push({ href: '/training/new?activityType=batting', label: 'Log Skill Session' });
  }

  if (
    priorities.includes('improve_strength') ||
    priorities.includes('improve_speed_conditioning') ||
    priorities.includes('improve_endurance') ||
    priorities.includes('improve_mobility')
  ) {
    shortcuts.push({ href: '/training/new?activityType=gym', label: 'Log Physical Session' });
  }

  if (priorities.includes('improve_nutrition')) {
    shortcuts.push({ href: '/wellness/new?tab=nutrition', label: 'Log Nutrition' });
  }
  if (priorities.includes('improve_recovery')) {
    shortcuts.push({ href: '/wellness/new?tab=recovery', label: 'Log Sleep & Recovery' });
  }

  return [
    ...shortcuts,
    { href: '/goals', label: 'Goals' },
    { href: '/timeline', label: 'Timeline' },
    { href: '/matches', label: 'Matches' },
    { href: '/training', label: 'Training' },
    { href: '/wellness', label: 'Wellness' },
    { href: '/performance?view=reports&range=7', label: 'Weekly Report' },
    { href: '/performance', label: 'Performance Analytics' },
    { href: '/insights', label: 'Intelligence' },
  ].filter((item, idx, arr) => arr.findIndex((x) => x.href === item.href) === idx);
}

export default async function Dashboard() {
  const result = await getDashboardData();

  if (!result.success) {
    return (
      <PageErrorCard
        title="Dashboard"
        message={result.error || 'Failed to load dashboard data.'}
        category={result.category}
        backHref="/matches"
        backLabel="View Matches"
      />
    );
  }

  const data = result.data;
  const profile = data.athleteProfile;
  const archive = data.matchCount ? await getMatches() : null;
  const latest = archive?.success ? archive.data[0] : null;
  const hasData = data.matchCount > 0 || data.sessionCount > 0 || data.sleepCount > 0 || data.recoveryCount > 0;
  const onboardingIncomplete =
    !data.isDemoMode && profile !== null && profile.onboardingStatus !== 'completed';

  const battingSparkData = data.sparklineBattingSR.map((d) => ({ value: d.sr, label: d.date }));
  const bowlingSparkData = data.sparklineBowlingEcon.map((d) => ({ value: d.econ, label: d.date }));
  const loadSparkData = data.sparklineLoad7d.map((d) => ({ value: d.load, label: d.date }));

  const shortcuts = buildRoleTailoredShortcuts({
    role: profile?.playingRole ?? null,
    priorities: profile?.developmentPriorities ?? [],
  });

  const subtitleParts = [
    profile?.playingRole,
    profile?.experienceLevel ? `${profile.experienceLevel} (Self-reported)` : null,
    profile?.trainingEnvironment,
  ].filter(Boolean);

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">
            {profile?.name ? `${profile.name} · Performance Overview` : 'Performance Overview'}
          </div>
          <h1 className="page-title">The fieldbook</h1>
          <p className="page-subtitle">
            {subtitleParts.length > 0
              ? `${subtitleParts.join(' · ')} — contextual match baselines, training load, and recovery state`
              : 'Contextual match baselines, training load, and recovery state'}
          </p>
        </div>
        <div className="page-actions">
          <Link href="/matches/new" className="btn btn-primary btn-sm">
            <PlusIcon size={14} /> Log Match
          </Link>
          <Link href="/training/new" className="btn btn-secondary btn-sm">Log Training</Link>
          <Link href="/wellness/new" className="btn btn-secondary btn-sm">Log Wellness</Link>
          <Link href="/performance?view=overview" className="btn btn-ghost btn-sm">Performance Hub →</Link>
        </div>
      </div>

      <section className="fieldbook-cover" aria-label={latest ? 'Latest match' : 'Match archive'}>
        <div className="cover-copy">
          <div className="cover-kicker">{latest ? 'Latest match' : 'Match archive'}</div>
          <h2>{latest?.match.opponent ? `vs. ${latest.match.opponent}` : latest ? 'Match scorecard' : 'Your scorebook'}</h2>
          {latest ? (
            <>
              <p>{[latest.match.date, latest.match.venue, labelForCode(latest.match.format)].filter(Boolean).join(' · ')}</p>
              <div className="cover-score">
                {latest.batting && <span><b>{latest.batting.runs}</b> off {latest.batting.balls} balls</span>}
                <Link href={`/matches/${latest.match.id}`}>Open scorecard ↗</Link>
              </div>
            </>
          ) : <Link href="/matches">View match archive →</Link>}
        </div>
        <Pavilion />
      </section>

      {/* Incomplete Onboarding Banner (real athlete only) */}
      {onboardingIncomplete && profile && (
        <section
          className="card"
          aria-label="Resume athlete onboarding"
          style={{
            marginBottom: 'var(--space-5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-4)',
            flexWrap: 'wrap',
            borderColor: 'var(--border-default)',
          }}
        >
          <div>
            <div className="telemetry-label" style={{ marginBottom: '2px' }}>
              {profile.onboardingStatus === 'in_progress'
                ? `Onboarding In Progress · Step ${profile.onboardingStep} of 6`
                : 'Profile Setup Required'}
            </div>
            <p className="text-sm text-secondary">
              {profile.onboardingStatus === 'in_progress'
                ? 'Resume your saved setup step so ELEVN can tailor shortcuts, baselines, and development tracking to your profile.'
                : 'Complete your athlete onboarding profile to personalize role shortcuts, formats, and primary performance focus.'}
            </p>
          </div>
          <Link href="/onboarding" className="btn btn-primary btn-sm">
            {profile.onboardingStatus === 'in_progress' ? 'Resume Setup →' : 'Start Setup →'}
          </Link>
        </section>
      )}

      {/* Saved Athlete Role, Formats, Priorities & Primary Objective Strip */}
      {profile &&
        (profile.playingRole ||
          profile.primaryFormats.length > 0 ||
          profile.developmentPriorities.length > 0 ||
          profile.primaryGoalTitle) && (
          <section
            className="card"
            aria-label="Configured athlete focus"
            style={{ marginBottom: 'var(--space-5)' }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 'var(--space-4)',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
                  {profile.playingRole && <span className="badge badge-white">{profile.playingRole}</span>}
                  {data.personalizationSummary?.targetRole && (
                    <span className="badge badge-green">Target Role: {data.personalizationSummary.targetRole}</span>
                  )}
                  {profile.experienceLevel && (
                    <span className="badge badge-gray">{profile.experienceLevel}</span>
                  )}
                  {profile.primaryFormats.map((fmt) => (
                    <span key={fmt} className="badge badge-blue">
                      {formatLabel(fmt)}
                    </span>
                  ))}
                  {profile.trainingAvailability && (
                    <span className="badge badge-gray">{profile.trainingAvailability}</span>
                  )}
                  {data.personalizationSummary?.emphasis && data.personalizationSummary.emphasis !== 'auto' && (
                    <span className="badge badge-gray">
                      Focus: {data.personalizationSummary.emphasis.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>

                {profile.developmentPriorities.length > 0 && (
                  <div className="text-xs text-secondary">
                    <strong className="text-primary">Priorities:</strong>{' '}
                    {profile.developmentPriorities.slice(0, 4).map(priorityLabel).join(' · ')}
                    {profile.developmentPriorities.length > 4
                      ? ` (+${profile.developmentPriorities.length - 4} more)`
                      : ''}
                  </div>
                )}

                {profile.primaryGoalTitle && (
                  <div className="text-xs text-secondary">
                    <strong className="text-primary">Primary Goal:</strong> {profile.primaryGoalTitle}
                    {profile.primaryGoalTargetDate ? ` (Target: ${profile.primaryGoalTargetDate})` : ''}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', flexShrink: 0 }}>
                <Link href="/profile?tab=intelligence" className="btn btn-ghost btn-sm">
                  Intelligence Profile →
                </Link>
                <Link href="/goals" className="btn btn-ghost btn-sm">
                  Goals →
                </Link>
              </div>
            </div>
          </section>
        )}

      {/* Dismissible First-Time Guidance Checklist */}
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
          <div className="empty-state-icon"><DashboardIcon size={24} /></div>
          <div className="empty-state-title">
            {profile?.playingRole
              ? `Ready for Your First ${profile.playingRole} Entries`
              : 'Welcome to ELEVN'}
          </div>
          <div className="empty-state-description">
            No matches, training sessions, or wellness records have been logged yet. ELEVN requires at least 3 recorded entries per domain before computing personal baselines or generating evidence-backed insights — zero statistics or trends are fabricated before real data exists.
          </div>
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', justifyContent: 'center' }}>
            <Link href="/training/new" className="btn btn-primary">Record First Training</Link>
            <Link href="/matches/new" className="btn btn-secondary">Log First Match</Link>
            <Link href="/wellness/new" className="btn btn-secondary">Log Sleep &amp; Recovery</Link>
          </div>
        </div>
      ) : (
        <div className="stagger-children">
          {/* ── Stat Grid ── */}
          <div className="stat-grid" style={{ marginBottom: 'var(--space-6)' }}>
            {/* Batting */}
            <div className="card stat-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 className="card-title">Batting</h2>
                <Link href="/performance?view=cricket" className="text-xs text-brand" style={{ textDecoration: 'none', fontWeight: 600 }}>Analytics →</Link>
              </div>
              <div className="card-value mono-num">
                {data.battingStats.overallStrikeRate !== null
                  ? data.battingStats.overallStrikeRate.toFixed(1)
                  : '—'}
              </div>
              <div className="card-subtitle">
                Strike Rate · {data.battingStats.totalInnings} innings
              </div>
              {data.battingStats.battingAverage !== null && (
                <div className="mono-num" style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                  Avg {data.battingStats.battingAverage.toFixed(1)} · HS {data.battingStats.highScore}
                </div>
              )}
              {battingSparkData.length >= 2 && (
                <div style={{ marginTop: 'var(--space-3)' }}>
                  <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', marginBottom: 'var(--space-1)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Strike Rate trend (last {battingSparkData.length})
                  </div>
                  <Sparkline
                    data={battingSparkData}
                    color="var(--chart-series-1)"
                    baseline={data.battingStats.overallStrikeRate ?? undefined}
                    valuePrefix="SR: "
                    decimals={1}
                    ariaLabel={`Batting strike rate trend across ${battingSparkData.length} innings`}
                  />
                </div>
              )}
            </div>

            {/* Bowling */}
            <div className="card stat-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 className="card-title">Bowling</h2>
                <Link href="/performance?view=cricket" className="text-xs text-brand" style={{ textDecoration: 'none', fontWeight: 600 }}>Analytics →</Link>
              </div>
              <div className="card-value mono-num">
                {data.bowlingStats.overallEconomy !== null
                  ? data.bowlingStats.overallEconomy.toFixed(2)
                  : '—'}
              </div>
              <div className="card-subtitle">
                Economy · {data.bowlingStats.totalInnings} innings
              </div>
              {data.bowlingStats.totalWickets > 0 && (
                <div className="mono-num" style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
                  Wickets {data.bowlingStats.totalWickets} · Best {data.bowlingStats.bestFigures}
                </div>
              )}
              {bowlingSparkData.length >= 2 && (
                <div style={{ marginTop: 'var(--space-3)' }}>
                  <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', marginBottom: 'var(--space-1)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Economy trend (last {bowlingSparkData.length})
                  </div>
                  <Sparkline
                    data={bowlingSparkData}
                    color="var(--chart-series-2)"
                    baseline={data.bowlingStats.overallEconomy ?? undefined}
                    valuePrefix="Econ: "
                    decimals={2}
                    ariaLabel={`Bowling economy trend across ${bowlingSparkData.length} innings`}
                  />
                </div>
              )}
            </div>

            {/* Training Load */}
            <div className="card stat-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 className="card-title">Training Load (7d)</h2>
                <Link href="/performance?view=training" className="text-xs text-brand" style={{ textDecoration: 'none', fontWeight: 600 }}>Analytics →</Link>
              </div>
              <div className="card-value mono-num">{data.trainingLoad.load7d}</div>
              <div className="card-subtitle">
                {data.trainingLoad.totalSessions7d} sessions · {data.trainingLoad.loadTrend}
              </div>
              <div style={{ marginTop: 'var(--space-2)' }}>
                <span className="badge badge-gray mono-num" style={{ fontSize: '10px' }}>
                  ACWR: {data.trainingLoad.acwr !== null ? data.trainingLoad.acwr.toFixed(2) : '—'} · {data.trainingLoad.acwrClassification}
                </span>
              </div>
              {loadSparkData.length >= 2 && (
                <div style={{ marginTop: 'var(--space-3)' }}>
                  <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', marginBottom: 'var(--space-1)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    6-week load history
                  </div>
                  <Sparkline
                    data={loadSparkData}
                    color="var(--chart-series-3)"
                    valuePrefix="Load: "
                    decimals={0}
                    ariaLabel="6-week weekly training load trend"
                  />
                </div>
              )}
            </div>

            {/* Recovery */}
            <div className="card stat-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 className="card-title">Self-reported energy</h2>
                <Link href="/performance?view=recovery" className="text-xs text-brand" style={{ textDecoration: 'none', fontWeight: 600 }}>Analytics →</Link>
              </div>
              <div className="card-value mono-num">
                {data.latestRecovery?.energy != null ? `${data.latestRecovery.energy}/10` : '—'}
              </div>
              <div className="card-subtitle">
                {data.latestSleep
                  ? `Latest sleep: ${data.latestSleep.durationHours.toFixed(1)}h`
                  : 'No sleep data'}
                {data.sleepDeviation && (
                  <span className="text-secondary">
                    {' '}({data.sleepDeviation.percentDeviation >= 0 ? '↑ +' : '↓ '}{data.sleepDeviation.percentDeviation}% vs baseline)
                  </span>
                )}
              </div>
              {data.latestRecovery && (
                <div style={{ marginTop: 'var(--space-3)', display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                  <span className="badge badge-gray mono-num" style={{ fontSize: '10px' }}>
                    Energy {data.latestRecovery.energy ?? '—'}
                  </span>
                  <span className="badge badge-gray mono-num" style={{ fontSize: '10px' }}>
                    Fatigue {data.latestRecovery.fatigue ?? '—'}
                  </span>
                  <span className="badge badge-gray mono-num" style={{ fontSize: '10px' }}>
                    Soreness {data.latestRecovery.soreness ?? '—'}
                  </span>
                  <span className="badge badge-gray mono-num" style={{ fontSize: '10px' }}>
                    Stress {data.latestRecovery.stress ?? '—'}
                  </span>
                </div>
              )}
            </div>
          </div>

          {data.hasMixedCricketContexts && (data.distinctCricketContexts?.length ?? 0) > 1 && (
            <div
              role="note"
              aria-label="Mixed cricket match contexts notice"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--space-3)',
                flexWrap: 'wrap',
                padding: '10px 14px',
                marginBottom: 'var(--space-5)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-elevated)',
                fontSize: 'var(--text-xs)',
                color: 'var(--text-secondary)',
              }}
            >
              <span>
                <strong style={{ color: 'var(--text-primary)' }}>Context notice:</strong>{' '}
                Headline batting and bowling figures aggregate{' '}
                <strong>{data.distinctCricketContexts!.length}</strong> distinct match contexts (
                {data.distinctCricketContexts!
                  .slice(0, 3)
                  .map((c) => `${c.label} ×${c.count}`)
                  .join(', ')}
                ). Compare isolated cohorts before drawing trend conclusions.
              </span>
              <Link
                href="/performance?view=cricket"
                className="btn btn-ghost btn-sm"
                style={{ fontSize: 'var(--text-xs)' }}
              >
                Inspect Context Cohorts →
              </Link>
            </div>
          )}

          {/* ── Role-Tailored Quick Navigation ── */}
          <nav className="shortcut-bar" aria-label="Quick section shortcuts" style={{ marginBottom: 'var(--space-6)' }}>
            <span className="telemetry-label">Shortcuts</span>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              {shortcuts.map((sc) => (
                <Link key={sc.href} href={sc.href} className="btn btn-ghost btn-sm">
                  {sc.label}
                </Link>
              ))}
            </div>
          </nav>

          {/* ── Decision Priority Summary Card ── */}
          {data.topPriorityRecommendation && (
            <section
              className="card"
              aria-label="Top development priority recommendation"
              style={{ marginBottom: 'var(--space-6)', borderLeft: '3px solid var(--brand-primary)' }}
            >
              <div className="card-header">
                <div>
                  <div className="eyebrow">Current Priority ({data.activeRecommendationsCount ?? 1} open)</div>
                  <h2 className="card-title">{data.topPriorityRecommendation.title}</h2>
                </div>
                <Link
                  href={`/insights?rec=${encodeURIComponent(data.topPriorityRecommendation.id)}`}
                  className="btn btn-secondary btn-sm"
                >
                  Open in Intelligence →
                </Link>
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '8px' }}>
                <span className="badge badge-blue">
                  {data.topPriorityRecommendation.priorityTier.toUpperCase()} priority
                </span>
                <span className="badge badge-white">
                  {labelForCode(data.topPriorityRecommendation.eligibilityStatus)}
                </span>
                {data.topPriorityRecommendation.goalTitle && (
                  <span className="badge badge-green">Goal: {data.topPriorityRecommendation.goalTitle}</span>
                )}
              </div>
              <p className="text-sm text-secondary" style={{ lineHeight: 1.5, margin: 0 }}>
                {data.topPriorityRecommendation.suggestedAction}
              </p>
              {data.topPriorityRecommendation.monitoringMetric && (
                <div className="text-xs text-tertiary" style={{ marginTop: '6px' }}>
                  Monitor: <strong>{labelForCode(data.topPriorityRecommendation.monitoringMetric)}</strong>
                </div>
              )}
            </section>
          )}

          {/* ── ELEVN Noticed ── */}
          {data.recentInsights.length > 0 && (
            <section className="card" aria-labelledby="dash-noticed-heading" style={{ marginBottom: 'var(--space-6)' }}>
              <div className="card-header">
                <h2 id="dash-noticed-heading" className="card-title">ELEVN Noticed</h2>
                <Link href="/insights" className="btn btn-ghost btn-sm" style={{ fontSize: '12px' }}>
                  View all →
                </Link>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                {data.recentInsights.map((insight) => (
                  <div key={insight.id} className="insight-card card" style={{ padding: 'var(--space-4)' }}>
                    <div className="insight-category text-brand">{insight.category}</div>
                    <h3 className="insight-title">{insight.title}</h3>
                    {insight.explanation && (
                      <div className="insight-body">{insight.explanation}</div>
                    )}
                    <div className="insight-footer">
                      <span className={`badge badge-confidence-${insight.confidence}`}>
                        {insight.confidence} confidence
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                        <span className="text-xs text-tertiary">{insight.date}</span>
                        {insight.matchId && (
                          <Link href={`/matches/${insight.matchId}?returnTo=%2F`} className="btn btn-ghost btn-sm" style={{ fontSize: '11px' }}>
                            View Match →
                          </Link>
                        )}
                        <Link href={`/insights?insight=${encodeURIComponent(insight.id)}`} className="btn btn-ghost btn-sm" style={{ fontSize: '11px' }}>
                          Explore →
                        </Link>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* ── Summary Row ── */}
          <div className="grid-3">
            <div className="card">
              <h2 className="card-title" style={{ marginBottom: 'var(--space-3)' }}>Cricket Load (7d)</h2>
              <div className="metric-display">
                <span className="metric-value" style={{ fontSize: 'var(--text-2xl)' }}>
                  {data.trainingLoad.cricketLoad7d}
                </span>
                <span className="metric-unit">load units</span>
              </div>
            </div>
            <div className="card">
              <h2 className="card-title" style={{ marginBottom: 'var(--space-3)' }}>Physical Load (7d)</h2>
              <div className="metric-display">
                <span className="metric-value" style={{ fontSize: 'var(--text-2xl)' }}>
                  {data.trainingLoad.physicalLoad7d}
                </span>
                <span className="metric-unit">load units</span>
              </div>
            </div>
            <div className="card">
              <h2 className="card-title" style={{ marginBottom: 'var(--space-3)' }}>Avg RPE (7d)</h2>
              <div className="metric-display">
                <span className="metric-value" style={{ fontSize: 'var(--text-2xl)' }}>
                  {data.trainingLoad.avgRPE7d ?? '—'}
                </span>
                <span className="metric-unit">/ 10</span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
