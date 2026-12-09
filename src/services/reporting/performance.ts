import {
  computeBattingAnalytics,
  computeBowlingAnalytics,
  computeFieldingAnalytics,
  computeMatchConsistency,
  buildCricketContextIdentity,
} from '@/services/analytics/cricket-performance';
import { calculateSessionLoad } from '@/engines/training-load';
import { oversToBalls } from '@/engines/cricket-metrics';
import { computeBaseline } from '@/engines/personal-baseline';
import { meanOrNull } from '@/services/analytics/utils';
import { getTrainingDomainForActivity } from '@/types';
import type { ScopedDatasetCache } from '@/services/analytics/shared-dataset';
import { between, length, groups, metric, one, shift, type Section, type Period, type Plot, type Query } from './model';

export function cricket(ds: ScopedDatasetCache, p: Period, q: Query, detail: boolean): Section[] {
  const matches = ds
    .matches()
    .filter(
      (m) =>
        between(m.date, p) &&
        (!one(q, 'source') || m.source === q.source) &&
        (['format', 'pitchType', 'ballType', 'matchEnvironment'] as const).every((k) => !one(q, k) || m[k] === q[k])
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const byId = new Map(matches.map((m) => [m.id, m]));
  const batting = groups(
    ds.battingPerformances().filter((r) => byId.has(r.matchId)),
    (r) => r.matchId
  );
  const bowling = groups(
    ds.bowlingPerformances().filter((r) => byId.has(r.matchId)),
    (r) => r.matchId
  );
  const fielding = groups(
    ds.fieldingPerformances().filter((r) => byId.has(r.matchId)),
    (r) => r.matchId
  );
  const contexts = groups(matches, (m) => buildCricketContextIdentity(m).contextSignature);
  const historicalMatches = new Map(
    ds
      .matches()
      .filter((m) => m.date < p.start && (!one(q, 'source') || m.source === q.source))
      .map((m) => [m.id, buildCricketContextIdentity(m).contextSignature])
  );
  const historicalBat = groups(
    ds
      .battingPerformances()
      .filter(
        (r) =>
          historicalMatches.has(r.matchId) &&
          r.dismissal !== 'Did Not Bat' &&
          !(r.dismissal === 'Not Out' && !r.balls && !r.runs)
      ),
    (r) => historicalMatches.get(r.matchId)!
  );
  const historicalBowl = groups(
    ds.bowlingPerformances().filter((r) => historicalMatches.has(r.matchId) && oversToBalls(r.overs) > 0),
    (r) => historicalMatches.get(r.matchId)!
  );
  const sections: Section[] = [];
  let runs = 0;
  let wickets = 0;
  let innings = 0;
  let spells = 0;

  for (const [signature, cohort] of contexts) {
    const ctx = buildCricketContextIdentity(cohort[0]);
    const bat = cohort
      .flatMap((m) => batting.get(m.id) ?? [])
      .filter((r) => r.dismissal !== 'Did Not Bat' && !(r.runs === 0 && r.balls === 0 && r.dismissal === 'Not Out'));
    const bowl = cohort.flatMap((m) => bowling.get(m.id) ?? []).filter((r) => oversToBalls(r.overs) > 0 || r.runsConceded > 0);
    const field = cohort.flatMap((m) => fielding.get(m.id) ?? []);
    const b = computeBattingAnalytics(bat);
    const w = computeBowlingAnalytics(bowl);
    const f = computeFieldingAnalytics(field);
    const runsPerInnings = bat.length > 0 ? b.totalRuns / bat.length : null;
    runs += b.totalRuns;
    wickets += w.totalWickets;
    innings += bat.length;
    spells += bowl.length;
    const cons = computeMatchConsistency(cohort, bat, bowl, ctx);
    const plots: Plot[] = [];
    const histRuns = (historicalBat.get(signature) ?? []).map((r) => r.runs);
    const histEcon = (historicalBowl.get(signature) ?? [])
      .filter((r) => oversToBalls(r.overs) > 0)
      .map((r) => (r.runsConceded * 6) / oversToBalls(r.overs));
    const histMeanRuns = histRuns.length >= 3 ? computeBaseline(histRuns, 'mean', 'all').mean : null;
    const histMeanEcon = histEcon.length >= 3 ? computeBaseline(histEcon, 'mean', 'all').mean : null;

    function series<T extends { matchId: string }>(
      title: string,
      unit: string,
      rows: T[],
      pick: (r: T, i: number) => number | null,
      options?: {
        kind?: Plot['kind'];
        baseline?: number | null;
        baselineLabel?: string;
        higherIsBetter?: boolean | null;
        emptyGuidance?: string;
      }
    ) {
      plots.push({
        title,
        unit,
        kind: options?.kind ?? 'bar',
        baseline: options?.baseline,
        baselineLabel: options?.baselineLabel,
        higherIsBetter: options?.higherIsBetter ?? null,
        emptyGuidance: options?.emptyGuidance,
        points: rows.flatMap((r, i) => {
          const value = pick(r, i);
          const m = byId.get(r.matchId)!;
          return value === null ? [] : [{ label: m.date, value, note: m.opponent ?? 'Match', href: `/matches/${m.id}` }];
        }),
      });
    }

    if (detail) {
      series('Runs per innings', 'runs', bat, (r) => r.runs, {
        kind: 'bar',
        baseline: runsPerInnings,
        baselineLabel: 'Innings mean',
        higherIsBetter: true,
        emptyGuidance: 'Log batting innings in this match context to track runs across matches.',
      });
      series(
        'Rolling batting average · up to 5 innings',
        'runs/out',
        bat,
        (_, i) => computeBattingAnalytics(bat.slice(Math.max(0, i - 4), i + 1)).battingAverage,
        {
          kind: 'line',
          baseline: histMeanRuns,
          baselineLabel: 'Prior mean runs',
          higherIsBetter: true,
          emptyGuidance: 'Requires at least one dismissal within comparable innings.',
        }
      );
      series(
        'Rolling strike rate · up to 5 innings',
        'runs/100 balls',
        bat,
        (_, i) => computeBattingAnalytics(bat.slice(Math.max(0, i - 4), i + 1)).strikeRate,
        {
          kind: 'line',
          baseline: b.strikeRate,
          baselineLabel: 'Period SR',
          higherIsBetter: true,
        }
      );
      series('Wickets per spell', 'wickets', bowl, (r) => r.wickets, {
        kind: 'bar',
        higherIsBetter: true,
      });
      series('Economy per spell', 'runs/over', bowl, (r) => computeBowlingAnalytics([r]).economy, {
        kind: 'line',
        baseline: histMeanEcon ?? w.economy,
        baselineLabel: histMeanEcon != null ? 'Prior econ' : 'Period econ',
        higherIsBetter: false,
      });
      series(
        'Bowling average · up to 5 spells',
        'runs/wicket',
        bowl,
        (_, i) => computeBowlingAnalytics(bowl.slice(Math.max(0, i - 4), i + 1)).bowlingAverage,
        { kind: 'line', higherIsBetter: false }
      );
      series(
        'Bowling strike rate · up to 5 spells',
        'balls/wicket',
        bowl,
        (_, i) => computeBowlingAnalytics(bowl.slice(Math.max(0, i - 4), i + 1)).bowlingStrikeRate,
        { kind: 'line', higherIsBetter: false }
      );
      series('Bowling workload', 'balls', bowl, (r) => oversToBalls(r.overs), {
        kind: 'bar',
        higherIsBetter: null,
      });
      series(
        'Fielding dismissals',
        'contributions',
        field,
        (r) => (r.catches == null && r.runOuts == null && r.stumpings == null ? null : (r.catches ?? 0) + (r.runOuts ?? 0) + (r.stumpings ?? 0)),
        { kind: 'bar', higherIsBetter: true }
      );
      for (const [title, unit, past, current, higherIsBetter] of [
        ['Typical innings versus historical baseline', 'median runs', histRuns, bat.map((r) => r.runs), true],
        [
          'Typical spell versus historical baseline',
          'median runs/over',
          histEcon,
          bowl.filter((r) => oversToBalls(r.overs) > 0).map((r) => (r.runsConceded * 6) / oversToBalls(r.overs)),
          false,
        ],
      ] as const) {
        plots.push({
          title,
          unit,
          kind: 'bar',
          higherIsBetter,
          emptyGuidance: 'Needs at least 3 comparable entries before and during this window for median comparison.',
          points: (
            [
              ['Before period', past],
              ['Selected period', current],
            ] as const
          ).flatMap(([label, values]) =>
            values.length < 3
              ? []
              : [
                  {
                    label,
                    value: computeBaseline([...values], 'median', 'all').median,
                    note: `${values.length} comparable observations; minimum 3`,
                  },
                ]
          ),
        });
      }
      plots.push({
        title: 'Score distribution',
        unit: 'innings',
        kind: 'distribution',
        emptyGuidance: 'No batting innings recorded in this context.',
        points: [
          [0, 9],
          [10, 29],
          [30, 49],
          [50, 99],
          [100, Infinity],
        ].map(([lo, hi]) => ({
          label: hi === Infinity ? '100+' : `${lo}–${hi}`,
          value: bat.filter((r) => r.runs >= lo && r.runs <= hi).length,
        })),
      });
    }

    const totalFieldingDismissals =
      field.length > 0 ? (f.totalCatches ?? 0) + (f.totalRunOuts ?? 0) + (f.totalStumpings ?? 0) : null;

    const tableRows = cohort
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 12)
      .map((m) => {
        const mBat = (batting.get(m.id) ?? []).filter(
          (r) => r.dismissal !== 'Did Not Bat' && !(r.runs === 0 && r.balls === 0 && r.dismissal === 'Not Out')
        );
        const mBowl = (bowling.get(m.id) ?? []).filter((r) => oversToBalls(r.overs) > 0 || r.runsConceded > 0);
        const batText = mBat.length
          ? mBat
              .map((r) => `${r.runs}${r.dismissal === 'Not Out' || r.dismissal === 'not_out' ? '*' : ''} (${r.balls}b)`)
              .join(', ')
          : 'DNB';
        const bowlText = mBowl.length
          ? mBowl
              .map((r) => {
                const ec = oversToBalls(r.overs) > 0 ? ((r.runsConceded * 6) / oversToBalls(r.overs)).toFixed(2) : '—';
                return `${r.wickets ?? 0}/${r.runsConceded} (${r.overs} ov · ${ec} RPO)`;
              })
              .join(', ')
          : 'Did not bowl';
        return {
          label: m.date,
          cells: [m.opponent || 'Match', m.format, batText, bowlText],
          badge: m.result || undefined,
          tone: (m.result === 'WON' ? 'good' : 'muted') as 'good' | 'muted',
          href: `/matches/${m.id}`,
        };
      });

    sections.push({
      key: `cricket-${signature}`,
      title: ctx.contextLabel,
      reportSectionCode: 'B',
      question: 'How am I performing, trending, and maintaining consistency in like-for-like match conditions?',
      note: 'Like-for-like match conditions. Rolling rates use pooled runs, balls and dismissals within this selection.',
      diagnostics: [
        'Ball-by-ball dot-ball % and boundary-conceded % are unavailable in current match scorecard logs (innings aggregates only).',
      ],
      metrics: [
        metric('Matches', 'matches', cohort.length, cohort.length),
        metric('Runs', 'runs', bat.length ? b.totalRuns : null, bat.length),
        metric('Innings', 'innings', bat.length, bat.length),
        metric('Dismissals', 'outs', bat.length ? b.dismissals : null, bat.length),
        metric('Batting average', 'runs/out', b.battingAverage, bat.length),
        metric('Runs per innings', 'runs', runsPerInnings, bat.length),
        metric('Strike rate', 'runs/100 balls', b.strikeRate, bat.length),
        metric('Recent batting avg (5)', 'runs/out', bat.length ? b.recent5Average : null, Math.min(bat.length, 5)),
        metric('Recent strike rate (5)', 'runs/100 balls', bat.length ? b.recent5StrikeRate : null, Math.min(bat.length, 5)),
        metric('Highest score', 'runs', bat.length ? b.highScore : null, bat.length),
        metric('Boundary share of runs', '%', b.boundaryPercentageOfRuns, bat.length, false),
        metric('Balls per boundary', 'balls', b.ballsPerBoundary, bat.length),
        metric('Spread of innings scores', 'SD runs', bat.length > 1 ? cons.batting.runsStdDev : null, bat.length),
        metric('Wickets', 'wickets', bowl.length ? w.totalWickets : null, bowl.length),
        metric('Bowling workload', 'legal balls', bowl.length ? w.totalBallsBowled : null, bowl.length),
        metric('Overs', 'overs.balls', bowl.length ? w.totalOvers : null, bowl.length, false),
        metric('Runs conceded', 'runs', bowl.length ? w.totalRunsConceded : null, bowl.length),
        metric('Economy', 'runs/over', w.economy, bowl.length),
        metric('Recent bowling econ (5)', 'runs/over', bowl.length ? w.recent5Economy : null, Math.min(bowl.length, 5)),
        metric('Bowling average', 'runs/wicket', w.bowlingAverage, bowl.length),
        metric('Bowling strike rate', 'balls/wicket', w.bowlingStrikeRate, bowl.length),
        metric('Wickets per recorded spell', 'wickets', w.wicketsPerInnings, bowl.length),
        metric('Economy spread', 'SD runs/over', bowl.length > 1 ? cons.bowling.economyStdDev : null, bowl.length),
        metric('Fielding dismissals', 'events', totalFieldingDismissals, field.length),
        ...([
          ['Catches', 'catches', f.totalCatches],
          ['Run-outs', 'runOuts', f.totalRunOuts],
          ['Stumpings', 'stumpings', f.totalStumpings],
        ] as const).map(([name, key, total]) => {
          const n = field.filter((r) => r[key] != null).length;
          return metric(name, 'events', n ? total : null, n);
        }),
      ],
      plots,
      tableHeaders: ['Date', 'Opponent', 'Format', 'Batting', 'Bowling'],
      tableRows,
    });
  }

  const contextPlots: Plot[] = detail
    ? [
        {
          title: 'Scoring rate versus batting average by playing context',
          unit: 'runs/100 balls',
          xLabel: 'Batting average (runs/out)',
          kind: 'scatter',
          emptyGuidance: 'Needs at least one batting dismissal and strike rate in a match context.',
          points: sections.flatMap((s) => {
            const avg = s.metrics.find((m) => m.name === 'Batting average');
            const sr = s.metrics.find((m) => m.name === 'Strike rate');
            return avg?.value != null && sr?.value != null
              ? [{ label: s.title, x: avg.value, value: sr.value, note: `${avg.n} innings` }]
              : [];
          }),
        },
        ...(sections.length > 1
          ? [
              {
                title: 'Context comparison · batting average by condition',
                unit: 'runs/out',
                kind: 'bar' as const,
                higherIsBetter: true,
                points: sections.flatMap((s) => {
                  const avg = s.metrics.find((m) => m.name === 'Batting average');
                  return avg?.value != null ? [{ label: s.title, value: avg.value, note: `${avg.n} innings` }] : [];
                }),
              },
            ]
          : []),
      ]
    : [];

  return [
    {
      key: 'match-volume',
      title: 'Match activity',
      reportSectionCode: 'B',
      question: 'How much match cricket was played, and do different formats or conditions behave differently?',
      note: 'Totals span the selected conditions. Each point in cross-context charts represents a separate format, ball type, pitch, or ground context.',
      diagnostics:
        contexts.size > 1
          ? ['Cross-context charts compare cohorts side by side; never average leather/turf and tennis/box-turf rates into one figure.']
          : undefined,
      metrics: [
        metric('Matches played', 'matches', matches.length, matches.length),
        metric('Recorded runs', 'runs', innings ? runs : null, innings),
        metric('Recorded wickets', 'wickets', spells ? wickets : null, spells),
      ],
      plots: contextPlots,
      links: [{ label: 'Open Match Centre', href: '/matches' }],
    },
    ...sections,
  ];
}

export function training(
  ds: ScopedDatasetCache,
  p: Period,
  q: Query,
  detail: boolean,
  options?: { allowedSessionIds?: Set<string> | null }
): Section {
  const allowedIds = options?.allowedSessionIds ?? null;
  const eligible = ds
    .activitySessions()
    .filter(
      (s) =>
        s.date <= p.end &&
        (!one(q, 'source') || s.source === q.source) &&
        (!one(q, 'activity') || s.activityType === q.activity) &&
        (!one(q, 'category') || getTrainingDomainForActivity(s.activityType) === q.category) &&
        (!allowedIds || allowedIds.has(s.id))
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const rows = eligible.filter((s) => between(s.date, p));
  type Rows = typeof rows;
  const duration = (rs: Rows) => rs.reduce((sum, s) => sum + s.durationMinutes, 0);
  const load = (rs: Rows) => rs.reduce((sum, s) => sum + calculateSessionLoad(s.durationMinutes, s.rpe!), 0);
  const rated = rows.filter((s) => s.rpe != null);
  const daily = groups(rows, (s) => s.date);
  const plots: Plot[] = [];

  if (detail) {
    const week = (d: string) => shift(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
    for (const [title, unit, kind, key, measure] of [
      ['Daily duration', 'min', 'bar', (s: Rows[number]) => s.date, duration],
      ['Weekly duration', 'min', 'bar', (s: Rows[number]) => week(s.date), duration],
      ['Weekly training consistency', 'logged days', 'line', (s: Rows[number]) => week(s.date), (rs: Rows) => new Set(rs.map((s) => s.date)).size],
      ['Logged training days', 'sessions', 'calendar', (s: Rows[number]) => s.date, (rs: Rows) => rs.length],
      ['Weekly load', 'AU', 'bar', (s: Rows[number]) => week(s.date), load],
      ['Monthly load', 'AU', 'bar', (s: Rows[number]) => s.date.slice(0, 7), load],
      ['Training distribution', 'min', 'bar', (s: Rows[number]) => s.activityType.replaceAll('_', ' '), duration],
      ['Domain distribution', 'min', 'bar', (s: Rows[number]) => getTrainingDomainForActivity(s.activityType).replaceAll('_', ' '), duration],
      ['Perceived intensity', 'sessions', 'distribution', (s: Rows[number]) => `RPE ${s.rpe}`, (rs: Rows) => rs.length],
    ] as const) {
      const buckets = groups(unit === 'AU' || title === 'Perceived intensity' ? rated : rows, key);
      plots.push({
        title,
        unit,
        kind,
        points: [...buckets].map(([label, rs]) => ({
          label,
          value: measure(rs),
          note: `${rs.length} sessions`,
        })),
      });
    }

    // Stacked weekly cricket vs physical breakdown
    const weekBuckets = groups(rows, (s) => week(s.date));
    plots.splice(2, 0, {
      title: 'Weekly cricket vs physical volume',
      unit: 'min',
      kind: 'stacked',
      emptyGuidance: 'Log training sessions to view weekly domain splits.',
      points: [...weekBuckets].map(([label, rs]) => {
        const cricketMins = duration(rs.filter((r) => getTrainingDomainForActivity(r.activityType) === 'CRICKET_SKILL'));
        const physicalMins = duration(rs.filter((r) => getTrainingDomainForActivity(r.activityType) === 'PHYSICAL'));
        const recoveryMins = duration(rs.filter((r) => getTrainingDomainForActivity(r.activityType) === 'RECOVERY'));
        return {
          label,
          value: cricketMins + physicalMins + recoveryMins,
          note: `${rs.length} sessions`,
          stack: [
            { name: 'Cricket Skill', value: cricketMins, colorVar: 'var(--chart-series-1)' },
            { name: 'Physical Training', value: physicalMins, colorVar: 'var(--chart-series-3)' },
            { name: 'Recovery', value: recoveryMins, colorVar: 'var(--chart-series-2)' },
          ],
        };
      }),
    });

    plots.unshift({
      title: 'Load per rated session',
      unit: 'AU',
      kind: 'bar',
      emptyGuidance: 'Log RPE (1–10) alongside sessions to compute session training load (Duration x RPE).',
      points: rated.map((s) => ({
        label: s.date,
        value: calculateSessionLoad(s.durationMinutes, s.rpe!),
        note: s.activityType.replaceAll('_', ' '),
        href: `/training/${s.id}/edit`,
      })),
    });

    plots.push({
      title: 'Duration for each recorded session',
      unit: 'min',
      kind: 'bar',
      points: rows.map((s) => ({
        label: s.date,
        value: s.durationMinutes,
        note: s.activityType.replaceAll('_', ' '),
        href: `/training/${s.id}/edit`,
      })),
    });

    const history = eligible.filter((s) => s.rpe != null);
    for (const days of [7, 14, 28]) {
      let lo = 0;
      let hi = 0;
      let total = 0;
      const points = [];
      for (const [date] of daily) {
        while (hi < history.length && history[hi].date <= date) {
          const s = history[hi++];
          total += calculateSessionLoad(s.durationMinutes, s.rpe!);
        }
        const start = shift(date, 1 - days);
        while (lo < hi && history[lo].date < start) {
          const s = history[lo++];
          total -= calculateSessionLoad(s.durationMinutes, s.rpe!);
        }
        if (hi > lo) points.push({ label: date, value: total, note: `${hi - lo} rated sessions` });
      }
      plots.push({
        title: `Trailing ${days}-day load on training days`,
        unit: 'AU',
        kind: 'line',
        points,
      });
    }
  }

  const missingRpeCount = rows.length - rated.length;
  const diagnostics: string[] = [
    'Session Load (AU) = Duration (min) x Session RPE. Rising workload metrics reflect training volume, not validated injury-risk predictions.',
  ];
  if (missingRpeCount > 0) {
    diagnostics.push(`${missingRpeCount} session(s) missing RPE excluded from training load (missing RPE is never treated as zero intensity).`);
  }

  const tableRows = rows
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 12)
    .map((s) => ({
      label: s.date,
      cells: [
        s.activityType.replaceAll('_', ' '),
        getTrainingDomainForActivity(s.activityType).replaceAll('_', ' '),
        `${s.durationMinutes} min`,
        s.rpe != null ? `RPE ${s.rpe} · ${calculateSessionLoad(s.durationMinutes, s.rpe)} AU` : 'RPE unrecorded',
      ],
      href: `/training/${s.id}/edit`,
    }));

  return {
    key: 'training',
    title: 'Training volume and load',
    reportSectionCode: 'C',
    question: 'How much and how effectively am I balancing cricket skills and physical training?',
    note: 'Duration includes every logged session. Load includes rated sessions only. Missing days have no entry. Partial weeks and months include only the selected dates.',
    diagnostics,
    metrics: [
      metric('Sessions', 'sessions', rows.length, rows.length),
      metric('Recorded duration', 'min', rows.length ? duration(rows) : null, rows.length),
      metric('Mean session duration', 'min', meanOrNull(rows.map((s) => s.durationMinutes)), rows.length),
      ...(['CRICKET_SKILL', 'PHYSICAL', 'RECOVERY'] as const).map((d) => {
        const subset = rows.filter((s) => getTrainingDomainForActivity(s.activityType) === d);
        return metric(
          d === 'CRICKET_SKILL' ? 'Cricket training' : d === 'PHYSICAL' ? 'Physical training' : 'Recovery activities',
          'min',
          duration(subset),
          subset.length
        );
      }),
      metric('Active days', 'days', daily.size, rows.length),
      metric('Training frequency', 'sessions/week', (rows.length * 7) / length(p), rows.length),
      metric('Mean recorded effort', 'RPE', meanOrNull(rated.map((s) => s.rpe)), rated.length, false),
      metric('Session load', 'AU', rated.length ? load(rated) : null, rated.length),
      metric('Missing RPE', 'sessions', missingRpeCount, rows.length),
    ],
    plots,
    tableHeaders: ['Date', 'Activity', 'Domain', 'Duration', 'Intensity & Load'],
    tableRows,
    links: [{ label: 'Open Training Log', href: '/training' }],
  };
}
