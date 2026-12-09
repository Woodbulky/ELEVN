import { humanizeCodes, labelForCode } from '@/lib/display-labels';
import { eq } from 'drizzle-orm';
import { getActiveScope } from '@/lib/environment';
import type { DataClass, EnvironmentMode } from '@/types';
import { buildCricketContextIdentity, computeBowlingAnalytics } from '@/services/analytics/cricket-performance';
import { oversToBalls } from '@/engines/cricket-metrics';
import { getDb, schema } from '@/lib/db';
import { getAthlete } from '@/actions/profile';
import { createScopedDatasetCache } from '@/services/analytics/shared-dataset';
import { computePerformanceRelationships } from '@/services/analytics/performance-relationships';
import { evaluateAllGoalsProgress, type GoalEvaluationDTO } from '@/services/goals/goal-monitor';
import { getLongitudinalAthleteModel } from '@/services/longitudinal';
import { getContextualRelationshipBundle, type ContextualRelationshipBundle } from '@/services/relationships';
import { evaluateDecisionSupportBundle, parseStoredRecommendationDecisionMetadata } from '@/services/decisions';
import { getOutcomeIntelligenceBundle } from '@/services/outcomes';
import {
  buildUnifiedAthleteIntelligenceProfile,
  parseStoredPersonalizationState,
} from '@/services/personalization';
import type { CricketContextFilter } from '@/services/analytics/cricket-performance';
import { cricket, training } from './performance';
import { athletic, wellness, type WellnessTargets } from './development';
import {
  between,
  fmt,
  length,
  metric,
  one,
  period,
  shift,
  views,
  type Period,
  type Query,
  type ReportSectionExtension,
  type Section,
  type View,
} from './model';

export type FilterOption = { key: string; label: string; options: { value: string; label: string }[] };

function resolveLinkedSessionIdsForGoal(
  ds: ReturnType<typeof createScopedDatasetCache>,
  goalId: string
): Set<string> {
  const ids = new Set<string>(ds.goalSupplements(goalId).sessionIds);
  for (const cs of ds.cricketSkillTraining()) {
    if (cs.goalId === goalId && cs.sessionId) ids.add(cs.sessionId);
  }
  for (const ph of ds.physicalTraining()) {
    if (ph.goalId === goalId && ph.sessionId) ids.add(ph.sessionId);
  }
  return ids;
}

function extractWellnessTargets(ds: ReturnType<typeof createScopedDatasetCache>, endDate: string): WellnessTargets {
  const active = ds.goals().filter((g) => g.goalStatus === 'active' && g.date <= endDate && g.targetValue != null);
  const targets: WellnessTargets = {};
  for (const g of active) {
    const m = (g.targetMetric || '').toLowerCase();
    if (m.includes('protein') && targets.proteinG == null) targets.proteinG = g.targetValue;
    else if (m.includes('calor') && targets.calories == null) targets.calories = g.targetValue;
    else if ((m.includes('water') || m.includes('hydra')) && targets.waterMl == null) targets.waterMl = g.targetValue;
    else if ((m.includes('sleep') && !m.includes('bed')) && targets.sleepHours == null) targets.sleepHours = g.targetValue;
  }
  return targets;
}

export async function loadWorkspace(
  q: Query,
  scopeOverride?: {
    athleteId: string;
    dataClass: DataClass;
    mode?: EnvironmentMode;
    userId?: string;
    userName?: string;
    userEmail?: string;
  },
  extOptions?: {
    extensionSections?: readonly ReportSectionExtension[];
  }
) {
  const scope = scopeOverride
    ? {
        mode: scopeOverride.mode ?? (scopeOverride.dataClass === 'DEMO' ? 'demo' : 'real'),
        dataClass: scopeOverride.dataClass,
        athleteId: scopeOverride.athleteId,
        userId: scopeOverride.userId ?? 'scoped-user',
        userName: scopeOverride.userName ?? 'Athlete',
        userEmail: scopeOverride.userEmail ?? '',
      }
    : await getActiveScope();

  const db = getDb();
  const ds = createScopedDatasetCache(db, scope.athleteId, scope.dataClass);
  const athlete = scopeOverride
    ? db.select().from(schema.athletes).where(eq(schema.athletes.id, scope.athleteId)).get() ?? null
    : await getAthlete();

  const storedPersonalization = parseStoredPersonalizationState(athlete);
  const vRaw = one(q, 'view');
  const vDefault =
    !vRaw && storedPersonalization.explicitPreferences.product.preferredAnalyticsView !== 'auto'
      ? storedPersonalization.explicitPreferences.product.preferredAnalyticsView
      : vRaw;
  const view: View = Object.hasOwn(views, vDefault) ? (vDefault as View) : 'overview';
  const report = view === 'reports';
  const overview = view === 'overview';
  const all = report || overview;
  const timezone = one(q, 'tz') || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let today: string;
  try {
    today = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return { error: 'Choose a valid reporting timezone.' } as const;
  }

  const qWithPersonalizedRange: Query =
    !one(q, 'range') && storedPersonalization.explicitPreferences.product.preferredReportRange
      ? { ...q, range: storedPersonalization.explicitPreferences.product.preferredReportRange }
      : q;

  let earliest = today;
  if (qWithPersonalizedRange.range === 'all') {
    const tables = [
      ds.matches(),
      ds.activitySessions(),
      ds.sleepRecords(),
      ds.nutritionRecords(),
      ds.recoveryRecords(),
      ds.physicalTraining(),
      ds.goals(),
      ds.insights(),
      ds.recommendations(),
    ];
    for (const rows of tables) {
      for (const r of rows) {
        if (r.date < earliest) earliest = r.date;
      }
    }
  }

  let window;
  try {
    window = period(qWithPersonalizedRange, today, earliest);
  } catch (e) {
    return { error: (e as Error).message } as const;
  }
  if (view === 'relationships' || view === 'goals') window.previous = null;

  const filters: FilterOption[] = [];
  const effective: Query = {};
  function options(key: string, label: string, values: (string | null)[]) {
    filters.push({
      key,
      label,
      options: [...new Set(values.filter((s): s is string => !!s))]
        .sort()
        .map((value) => ({ value, label: value.replaceAll('_', ' ') })),
    });
    effective[key] = one(q, key);
  }

  if (view === 'cricket' || view === 'relationships') {
    const matches = ds.matches();
    for (const [key, label] of [
      ['format', 'Format'],
      ['ballType', 'Ball'],
      ['pitchType', 'Pitch'],
      ['matchEnvironment', 'Environment'],
    ] as const) {
      options(
        key,
        label,
        matches.map((m) => m[key])
      );
    }
    if (view === 'cricket') {
      options(
        'source',
        'Match source',
        matches.map((m) => m.source)
      );
    }
  }
  if (view === 'training') {
    options('category', 'Training domain', ['CRICKET_SKILL', 'PHYSICAL', 'RECOVERY']);
    options(
      'activity',
      'Activity',
      ds.activitySessions().map((s) => s.activityType)
    );
    options(
      'source',
      'Source',
      ds.activitySessions().map((s) => s.source)
    );
  }
  if (view === 'nutrition') {
    options(
      'source',
      'Source',
      ds.nutritionRecords().map((r) => r.source)
    );
  }
  if (view === 'recovery') {
    options(
      'source',
      'Source',
      [...ds.sleepRecords(), ...ds.recoveryRecords()].map((r) => r.source)
    );
  }
  if (view === 'athletic') {
    options(
      'source',
      'Source',
      [...ds.physicalTraining(), ...ds.activitySessions()].map((r) => r.source)
    );
  }

  // Shared Goal Filter support on goals, training & athletic views
  const selectedGoalId = (view === 'goals' || view === 'training' || view === 'athletic') ? one(q, 'goal') : '';
  const allowedSessionIds =
    selectedGoalId && (view === 'training' || view === 'athletic')
      ? resolveLinkedSessionIdsForGoal(ds, selectedGoalId)
      : null;

  const wellnessTargets = extractWellnessTargets(ds, window.end);

  function base(w: Period, charts: boolean) {
    const sections: Section[] = [];
    if (all || view === 'cricket') {
      const parts = cricket(ds, w, effective, charts && (report || view === 'cricket'));
      if (overview) {
        const summary = parts[0];
        if (charts) {
          const latest = ds
            .matches()
            .filter((m) => between(m.date, w))
            .sort((a, b) => b.date.localeCompare(a.date))[0];
          if (latest) {
            const context = buildCricketContextIdentity(latest);
            const same = ds
              .matches()
              .filter((m) => between(m.date, w) && buildCricketContextIdentity(m).contextSignature === context.contextSignature);
            const ids = new Map(same.map((m) => [m.id, m]));
            const bat = ds
              .battingPerformances()
              .filter(
                (r) =>
                  ids.has(r.matchId) &&
                  r.dismissal !== 'Did Not Bat' &&
                  !(r.runs === 0 && r.balls === 0 && r.dismissal === 'Not Out')
              );
            const bowls = ds.bowlingPerformances().filter((r) => ids.has(r.matchId) && oversToBalls(r.overs) > 0);
            summary.plots.push(
              {
                title: `Recent batting · ${context.contextLabel}`,
                unit: 'runs',
                kind: 'bar',
                higherIsBetter: true,
                points: bat
                  .map((r) => ({ label: ids.get(r.matchId)!.date, value: r.runs, href: `/matches/${r.matchId}` }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              },
              {
                title: `Recent bowling · ${context.contextLabel}`,
                unit: 'runs/over',
                kind: 'line',
                higherIsBetter: false,
                points: bowls
                  .map((r) => ({
                    label: ids.get(r.matchId)!.date,
                    value: computeBowlingAnalytics([r]).economy!,
                    href: `/matches/${r.matchId}`,
                  }))
                  .sort((a, b) => a.label.localeCompare(b.label)),
              }
            );
          }
        }
        sections.push(summary);
      } else sections.push(...parts);
    }
    if (all || view === 'training') {
      sections.push(
        training(ds, w, effective, charts && (report || view === 'training' || overview), {
          allowedSessionIds,
        })
      );
    }
    if (report || view === 'athletic') {
      sections.push(
        athletic(ds, w, effective, charts, {
          weightKg: athlete?.weightKg ?? null,
          allowedSessionIds,
        })
      );
    }
    for (const d of ['recovery', 'nutrition'] as const) {
      if (all || view === d) {
        sections.push(wellness(ds, w, effective, d, charts && !overview, { targets: wellnessTargets }));
      }
    }
    return sections;
  }

  let priorities: string[] = [];
  try {
    const value: unknown = JSON.parse(athlete?.developmentPrioritiesJson || '[]');
    if (Array.isArray(value)) {
      priorities = value.filter((x): x is string => typeof x === 'string').map((x) => x.replaceAll('_', ' '));
    }
  } catch {
    // ignore malformed json
  }
  const name = athlete?.name ?? (scope.mode === 'demo' ? 'Demo athlete' : scope.userName);

  const sections = base(window, true);
  const previous = window.previous ? base(window.previous, false) : [];

  // Structured Section A (Athlete Context) for Performance Report view
  if (report) {
    const contextRows = [
      { label: 'Athlete', cells: [name, athlete?.playingRole || 'Not specified'] },
      { label: 'Playing Level & Environment', cells: [athlete?.experienceLevel || 'Self-reported not set', athlete?.trainingEnvironment || 'Not set'] },
      { label: 'Development Priorities', cells: [priorities.length ? priorities.join(' · ') : 'None selected', athlete?.primaryGoalTitle || 'No primary goal selected'] },
      { label: 'Reporting Window', cells: [`${window.start} to ${window.end} (${length(window)} days)`, `Timezone: ${timezone}`] },
    ];
    sections.unshift({
      key: 'athlete-context',
      title: 'Athlete context',
      reportSectionCode: 'A',
      question: 'Who is this report for, what is the active window, and which priorities frame it?',
      note: 'Report calculations use deterministic active database records strictly inside the selected date boundary and athlete scope.',
      metrics: [
        metric('Reporting span', 'days', length(window), 1, false),
        metric('Weekly cricket target', 'sessions', athlete?.cricketSessionsPerWeek ?? null, athlete?.cricketSessionsPerWeek != null ? 1 : 0, false),
        metric('Weekly physical target', 'sessions', athlete?.physicalSessionsPerWeek ?? null, athlete?.physicalSessionsPerWeek != null ? 1 : 0, false),
      ],
      plots: [],
      tableHeaders: ['Context Field', 'Detail', 'Secondary'],
      tableRows: contextRows,
    });
  }

  if (view === 'nutrition' || view === 'athletic') {
    const categories =
      view === 'nutrition'
        ? ['nutrition_targets', 'hydration_habits', 'nutrition']
        : ['strength', 'speed', 'endurance', 'conditioning', 'mobility', 'overall_fitness', 'physical'];
    const targets = ds.goals().filter((g) => g.goalStatus === 'active' && g.date <= window.end && categories.includes(g.category ?? g.domain));
    if (targets.length) {
      sections.push({
        key: 'targets',
        title: 'Your development targets',
        note: 'Athlete-defined goals. Open a goal to compare its baseline, measured progress and target using its own evaluation window.',
        metrics: [],
        plots: [],
        links: targets.map((g) => ({
          label: `${g.title}${g.targetValue != null ? ` · ${g.targetValue} ${g.unit ?? ''}` : ''}`,
          href: `/goals/${g.id}`,
        })),
      });
    }
  }

  let evaluatedGoalsCache: GoalEvaluationDTO[] | null = null;
  if (overview || report || view === 'goals' || view === 'training' || view === 'athletic') {
    evaluatedGoalsCache = evaluateAllGoalsProgress({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      db,
      datasetCache: ds,
      referenceDate: window.end,
    }).filter((g) => g.startDate <= window.end);

    if (view === 'goals' || view === 'training' || view === 'athletic') {
      filters.push({
        key: 'goal',
        label: 'Goal',
        options: evaluatedGoalsCache.map((g) => ({ value: g.id, label: g.title })),
      });
    }
  }

  if (overview || report || view === 'goals') {
    const goals = evaluatedGoalsCache ?? [];
    const selected = goals.filter((g) => view !== 'goals' || !selectedGoalId || g.id === selectedGoalId);
    const section: Section = {
      key: 'goals',
      title: 'Development goals',
      reportSectionCode: 'F',
      question: 'Am I progressing toward my goals, and do they have sufficient measurement data?',
      note: `Measurement history ends on ${window.end}. Goal definitions and lifecycle labels reflect their current saved state. Activity sessions completed never imply outcome improvement on their own.`,
      metrics: [
        metric('Active goals', 'goals', selected.filter((g) => g.goalStatus === 'active').length, selected.length),
        metric('Completed goals', 'goals', selected.filter((g) => g.goalStatus === 'achieved').length, selected.length),
        metric('Without measured progress', 'goals', selected.filter((g) => g.currentValue == null).length, selected.length),
        metric(
          'Due within 14 days of period end',
          'goals',
          selected.filter((g) => g.goalStatus === 'active' && g.targetDate && g.targetDate >= window.end && g.targetDate <= shift(window.end, 14)).length,
          selected.length
        ),
      ],
      plots:
        view === 'goals'
          ? [
              {
                title: 'Goal completion progress',
                unit: '%',
                kind: 'bar',
                target: 100,
                targetLabel: 'Target reached',
                higherIsBetter: true,
                emptyGuidance: 'Log verified measurements or checkpoints on numeric goals to compare progress.',
                points: selected
                  .filter((g) => g.progressPercent != null)
                  .map((g) => ({
                    label: g.title.length > 26 ? `${g.title.slice(0, 24)}…` : g.title,
                    value: Math.round(g.progressPercent!),
                    href: `/goals/${g.id}`,
                    note: `${g.currentValue ?? '—'} / ${g.targetValue ?? '—'} ${g.unit ?? ''}`.trim(),
                  })),
              },
            ]
          : [],
      links: [{ label: 'Manage goals', href: '/goals' }],
    };

    if (overview || report) {
      section.tableHeaders = ['Goal Title', 'Status & Priority', 'Progress / Value', 'Activity Completed'];
      section.tableRows = selected.map((g) => ({
        label: g.title,
        cells: [
          `${(g.priority || 'medium').toUpperCase()} · ${g.progressStatusLabel || g.progressStatus.replaceAll('_', ' ')}`,
          g.currentValue != null
            ? `${g.baselineValue ?? '—'} → ${g.currentValue}${g.targetValue != null ? ` / ${g.targetValue}` : ''} ${g.unit ?? ''}${g.progressPercent != null ? ` (${Math.round(g.progressPercent)}%)` : ''}`
            : g.isNumeric === false
              ? 'Qualitative milestone'
              : 'Insufficient records',
          `${g.trainingCompleted.sessionsCount} session(s) · ${g.trainingCompleted.totalMinutes} min`,
        ],
        badge: g.goalStatus,
        tone: g.progressStatus === 'in_progress' || g.goalStatus === 'achieved' ? 'good' : g.progressStatus === 'needs_attention' ? 'warn' : 'muted',
        href: `/goals/${g.id}`,
      }));
      const measured = selected.filter((g) => g.verifiedSampleCount > 0 && g.currentValue != null && g.baselineValue != null);
      if (overview) {
        section.links?.unshift(
          ...measured.map((g) => ({
            label: `${g.title} · ${g.baselineValue} → ${g.currentValue} ${g.unit ?? ''} · ${g.performanceChanges.directionLabel}`,
            href: `/goals/${g.id}`,
          }))
        );
      }
    }
    sections.push(section);

    if (!overview) {
      for (const g of selected) {
        const unit = g.unit || 'units';
        const diagnostics = (g.intelligenceDiagnostics ?? []).map((d) => `${d.label}: ${d.summary}`);
        if (diagnostics.length === 0) {
          diagnostics.push(g.suggestedAdjustment);
        }
        diagnostics.push(
          `Related activity: ${g.trainingCompleted.sessionsCount} session(s) (${g.trainingCompleted.totalMinutes} min${g.trainingCompleted.totalLoadAU != null ? `, ${g.trainingCompleted.totalLoadAU} AU` : ''}) and ${g.relatedMatches?.totalCount ?? 0} match(es) — shown separately from metric improvement.`
        );

        sections.push({
          key: `goal-${g.id}`,
          title: g.title,
          reportSectionCode: 'F',
          question: g.targetMetric ? `How is ${g.targetMetric.replaceAll('_', ' ')} tracking relative to target?` : undefined,
          note: [
            g.categoryLabel,
            `Priority: ${g.priority || 'medium'}`,
            g.isNumeric === false ? 'Qualitative' : g.improvementDirection === 'lower_is_better' ? 'Lower is better' : 'Higher is better',
            g.targetDate ? `Due ${g.targetDate}` : 'No deadline',
            g.dataSourceLabel ? `Source: ${g.dataSourceLabel}` : 'Source: manual / telemetry',
            g.progressBasisReason,
          ].join(' · '),
          diagnostics,
          metrics: [
            metric('Starting value', unit, g.baselineValue, g.baselineValue == null ? 0 : 1),
            metric('Measured value', unit, g.currentValue, g.verifiedSampleCount),
            metric('Target', unit, g.targetValue, g.targetValue == null ? 0 : 1),
            metric(
              'Remaining difference',
              unit,
              g.remainingDifference ?? (g.currentValue != null && g.targetValue != null ? g.targetValue - g.currentValue : null),
              g.verifiedSampleCount
            ),
            metric('Verified progress', '%', g.progressPercent, g.verifiedSampleCount, false),
            metric('Related training sessions', 'sessions', g.trainingCompleted.sessionsCount, g.trainingCompleted.sessionsCount),
          ],
          plots: [
            {
              title: 'Measured checkpoints',
              unit,
              kind: 'line',
              baseline: g.baselineValue,
              baselineLabel: 'Baseline',
              target: g.targetValue,
              targetLabel: 'Target',
              higherIsBetter: g.improvementDirection === 'lower_is_better' ? false : g.improvementDirection === 'higher_is_better' ? true : null,
              emptyGuidance: 'Log verified records or goal checkpoints within this period to view progress over time.',
              points: g.progressOverTime
                .filter((pt) => between(pt.date, window))
                .map((pt) => ({ label: pt.date, value: pt.value, href: `/goals/${g.id}` })),
            },
          ],
          tableHeaders: ['Type / Source', 'Date', 'Value / Note'],
          tableRows: (g.progressHistory ?? []).slice(0, 8).map((h) => ({
            label: `${h.entryType} · ${h.dataSourceLabel}`,
            cells: [h.recordedDate, h.value != null ? `${h.value} ${h.unit || unit}${h.note ? ` — ${h.note}` : ''}` : h.note || 'Milestone note'],
            href: `/goals/${g.id}`,
          })),
          links: [{ label: 'Inspect linked records and evidence', href: `/goals/${g.id}` }],
        });
      }
    }
  }

  if (report || view === 'relationships') {
    const rel = computePerformanceRelationships(
      {
        matches: ds.matches(),
        battingPerformances: ds.battingPerformances(),
        bowlingPerformances: ds.bowlingPerformances(),
        activitySessions: ds.activitySessions(),
        cricketSkillTraining: ds.cricketSkillTraining(),
        physicalTraining: ds.physicalTraining(),
        sleepRecords: ds.sleepRecords(),
        recoveryRecords: ds.recoveryRecords(),
      },
      { referenceDate: window.end, windowDays: length(window) }
    );
    const sorted = rel.relationships.slice().sort((a, b) => b.numberOfRecords - a.numberOfRecords || a.id.localeCompare(b.id));

    const summaryRows = sorted.slice(0, 18).map((item) => {
      const pStat = item.statistics?.pearson;
      const sStat = item.statistics?.spearman;
      return {
        label: item.title,
        cells: [
          item.contextScope,
          `${item.numberOfRecords} / ${item.minRequiredSampleSize}`,
          pStat ? `${fmt(pStat.r)} (p=${pStat.pValue != null ? fmt(pStat.pValue) : '—'})` : 'Insufficient / flat',
          sStat ? fmt(sStat.r) : '—',
          item.adequateSample && pStat ? `${humanizeCodes(pStat.strength)} ${pStat.direction} (exploratory)` : 'Insufficient paired sample',
        ],
        badge: item.adequateSample && pStat ? 'Evaluated' : 'Need data',
        tone: (item.adequateSample && pStat ? 'good' : 'muted') as 'good' | 'muted',
        href: `/performance?view=relationships&range=custom&start=${window.start}&end=${window.end}&relationship=${encodeURIComponent(item.id)}`,
      };
    });

    sections.push({
      key: 'relationships',
      title: 'Performance relationships',
      reportSectionCode: 'G',
      question: 'What exploratory patterns connect training load, sleep, recovery, and match performance?',
      note: 'Exploratory associations from matched observations only — correlation NEVER implies causation. Preceding sleep or load windows can start prior to the outcome date.',
      diagnostics: [
        rel.epistemicGuardrail,
        `${rel.adequateRelationshipsCount} of ${sorted.length} evaluated candidate pairs met minimum sample size (${rel.minRequiredSampleSize}).`,
      ],
      metrics: [
        metric('Relationships evaluated', 'comparisons', sorted.length, sorted.length),
        metric('Reached sample threshold', 'comparisons', rel.adequateRelationshipsCount, sorted.length),
      ],
      plots: [],
      tableHeaders: ['Relationship', 'Context', 'Paired n / Min', 'Pearson r (p)', 'Spearman ρ', 'Evidence Summary'],
      tableRows: summaryRows,
      links: report
        ? [
            {
              label: 'Inspect interactive scatter plots',
              href: `/performance?view=relationships&range=custom&start=${window.start}&end=${window.end}`,
            },
          ]
        : [],
    });

    if (view === 'relationships' && sorted.length) {
      filters.push({
        key: 'relationship',
        label: 'Evidence series',
        options: sorted.map((r) => ({ value: r.id, label: `${r.title} · ${r.contextScope} · n=${r.numberOfRecords}` })),
      });
      const r = one(q, 'relationship') ? sorted.find((item) => item.id === q.relationship) : sorted[0];
      if (r) {
        const stat = r.statistics?.pearson;
        const reg = r.statistics?.regression;
        const direction = stat
          ? `Exploratory evidence · ${stat.strength} ${stat.direction} association (linear R² = ${reg ? fmt(reg.rSquared) : '—'})`
          : 'Insufficient paired evidence or zero variance. Log both measurements around comparable events.';
        sections.splice(sections.length - 1, 0, {
          key: r.id,
          title: r.title,
          reportSectionCode: 'G',
          question: `${r.factorLabel} paired with ${r.targetLabel}`,
          note: [
            r.contextScope,
            r.lagDescription,
            direction,
            `Minimum ${r.minRequiredSampleSize} paired observations`,
            r.timePeriod.earliestDate && r.timePeriod.latestDate ? `${r.timePeriod.earliestDate} – ${r.timePeriod.latestDate}` : 'No paired dates',
            ...r.limitations,
            ...r.missingData.details,
          ].join(' · '),
          diagnostics: r.limitations,
          metrics: [
            metric('Paired observations', 'pairs', r.numberOfRecords, r.numberOfRecords),
            metric('Missing or excluded', 'events', r.missingData.excludedCount, r.missingData.totalCandidateEvents),
            metric('Pearson correlation', 'r', stat?.r ?? null, r.numberOfRecords, false),
            metric('Spearman rank correlation', 'ρ', r.statistics?.spearman?.r ?? null, r.numberOfRecords, false),
            metric('Linear variance explained', 'R²', reg?.rSquared ?? null, r.numberOfRecords, false),
          ],
          plots: [
            {
              title: `${r.targetLabel} vs ${r.factorLabel} · latest pairs`,
              unit: r.targetLabel,
              xLabel: r.factorLabel,
              kind: 'scatter',
              emptyGuidance: 'Log both factor and outcome variables across matching dates to visualize scatter pairs.',
              points: r.comparableObservations.map((pt) => ({
                label: pt.date,
                x: pt.xValue,
                value: pt.yValue,
                note: `Factor recorded ${pt.factorDate}${pt.note ? ` · ${pt.note}` : ''}`,
              })),
            },
          ],
        });
      }
    }
  }

  if (all) {
    const findings = ds
      .insights()
      .filter((r) => between(r.date, window) && r.status !== 'dismissed' && r.status !== 'archived')
      .sort((a, b) => b.date.localeCompare(a.date));
    const recs = ds
      .recommendations()
      .filter((r) => between(r.date, window) && r.feedbackStatus !== 'dismissed')
      .sort((a, b) => b.date.localeCompare(a.date));

    sections.push({
      key: 'findings',
      title: 'Intelligence findings',
      reportSectionCode: 'G',
      question: 'What meaningful changes and evidence-supported patterns has ELEVN identified?',
      note: findings.length
        ? 'Saved observations within the reporting period. Open a finding for the underlying evidence.'
        : 'No saved findings for this period. Continue logging comparable matches, training, and recovery to generate evidence.',
      metrics: [metric('Saved findings', 'insights', findings.length, findings.length)],
      plots: [],
      tableHeaders: findings.length ? ['Date', 'Finding', 'Category', 'Confidence'] : undefined,
      tableRows: findings.slice(0, 10).map((i) => ({
        label: i.date,
        cells: [i.title, i.category, `${i.confidence} confidence`],
        badge: i.confidence,
        tone: i.confidence === 'high' ? 'good' : 'muted',
        href: `/insights?insight=${encodeURIComponent(i.id)}`,
      })),
      links: findings.map((i) => ({
        label: `${i.date} · ${i.title} · ${i.confidence} confidence`,
        href: `/insights?insight=${encodeURIComponent(i.id)}`,
      })),
    });

    const decisionBundle =
      scope.dataClass === 'REAL' || scope.dataClass === 'DEMO'
        ? evaluateDecisionSupportBundle({
            athleteId: scope.athleteId,
            dataClass: scope.dataClass,
            effectiveAt: window.end,
            db,
            datasetCache: ds,
          })
        : null;

    const topDecisions = decisionBundle?.prioritizedDecisions.slice(0, 4) ?? [];
    const dataCollectionGaps = decisionBundle?.dataCollectionDecisions.slice(0, 2) ?? [];

    sections.push({
      key: 'actions',
      title: 'Next development priorities',
      reportSectionCode: 'H',
      question: 'What concrete actions and metrics should I focus on next?',
      note:
        topDecisions.length > 0 || recs.length > 0
          ? `Decision-support priorities grounded in deterministic analytics, longitudinal trends, and explicit athlete constraints.${
              decisionBundle && decisionBundle.conflicts.length > 0
                ? ` ${decisionBundle.conflicts.length} conflict note(s) resolved explicitly.`
                : ''
            }`
          : 'No saved or eligible priority in this period. Continue recording matches, training and wellness to build evidence.',
      metrics: [
        metric('Saved recommendations', 'items', recs.length, recs.length),
        metric('Eligible decision priorities', 'priorities', topDecisions.length, topDecisions.length),
        metric('Data gaps highlighted', 'gaps', dataCollectionGaps.length, dataCollectionGaps.length),
      ],
      plots: [],
      diagnostics: [
        ...topDecisions.slice(0, 2).map(
          d =>
            `[${d.metadata.categoryCode} · ${d.metadata.priorityTier.toUpperCase()} · ${labelForCode(d.metadata.eligibilityStatus)}] ${d.opportunity.title}: ${humanizeCodes(d.opportunity.suggestedAction)} | Monitor (Process): ${d.metadata.monitoringPlan.processMetrics.map(labelForCode).join(', ')} | (Outcome): ${d.metadata.monitoringPlan.outcomeMetrics.map(labelForCode).join(', ')}.`
        ),
        ...dataCollectionGaps.map(
          g => `[H · Data Collection] ${g.opportunity.title}: ${g.opportunity.observation} (${g.opportunity.suggestedAction})`
        ),
      ],
      tableHeaders:
        recs.length || topDecisions.length
          ? ['Focus', 'Action', 'Monitor (Process / Outcome)', 'Eligibility / Status', 'Alternatives & Conflicts']
          : undefined,
      tableRows: [
        ...recs.slice(0, 8).map((r) => {
          const dsMeta = parseStoredRecommendationDecisionMetadata(r.sourceMetadata);
          const procOut = dsMeta?.monitoringPlan
            ? `Process: ${dsMeta.monitoringPlan.processMetrics[0] ?? '—'} | Outcome: ${dsMeta.monitoringPlan.outcomeMetrics[0] ?? r.monitorMetric ?? '—'}`
            : r.monitorMetric || 'General performance';
          return {
            label: r.headline,
            cells: [
              r.actionText,
              procOut,
              `${dsMeta?.eligibilityStatus ?? 'ELIGIBLE'} · ${dsMeta?.effectiveStatus ?? r.feedbackStatus}`,
              `${dsMeta?.alternativeActions?.length ?? 1} option(s)${dsMeta?.conflictNotes?.length ? ` · Conflict note` : ''}`,
            ],
            badge: dsMeta?.priorityTier ?? r.feedbackStatus,
            href: r.goalId ? `/goals/${r.goalId}` : '/insights',
          };
        }),
        ...topDecisions
          .filter(d => !recs.some(r => r.topicKey === d.opportunity.topicKey))
          .slice(0, 3)
          .map(d => ({
            label: d.opportunity.title,
            cells: [
              d.opportunity.suggestedAction,
              `Process: ${d.metadata.monitoringPlan.processMetrics[0] ?? '—'} | Outcome: ${d.metadata.monitoringPlan.outcomeMetrics[0] ?? '—'}`,
              d.metadata.eligibilityStatus,
              `${d.metadata.alternativeActions.length} alternative(s)${d.metadata.conflictNotes.length ? ' · Conflict resolved' : ''}`,
            ],
            badge: d.metadata.priorityTier,
            href: d.opportunity.relatedGoalId ? `/goals/${d.opportunity.relatedGoalId}` : '/insights',
          })),
      ],
      links: [
        ...recs.map((r) => ({
          label: [r.headline, r.actionText, r.monitorMetric, r.confidence].filter(Boolean).join(' · '),
          href: r.goalId ? `/goals/${r.goalId}` : '/insights',
        })),
        ...topDecisions.map(d => ({
          label: `[${d.metadata.categoryCode} · ${d.metadata.priorityTier}] ${d.opportunity.title} · Review by ${d.metadata.monitoringPlan.targetReviewDate}`,
          href: '/insights',
        })),
      ],
    });

    if (report) {
      const sourceCounts = new Map<string, number>();
      const logs = [ds.matches(), ds.activitySessions(), ds.sleepRecords(), ds.recoveryRecords(), ds.nutritionRecords()];
      for (const rows of logs) {
        for (const row of rows) {
          if (between(row.date, window)) {
            sourceCounts.set(row.source, (sourceCounts.get(row.source) ?? 0) + 1);
          }
        }
      }
      const unratedSessions = ds.activitySessions().filter((s) => between(s.date, window) && s.rpe == null).length;
      const sleepDays = new Set(ds.sleepRecords().filter((s) => between(s.date, window)).map((s) => s.date)).size;
      const totalDays = length(window);

      sections.push({
        key: 'quality',
        title: 'Data quality',
        reportSectionCode: 'I',
        question: 'How complete are the underlying records, and what limitations apply to this report?',
        note: `Recorded sources: ${[...sourceCounts].map(([k, n]) => `${k} (${n})`).join(', ') || 'none'}. Counts include active scoped records only. Missing entries are never fabricated or treated as zeros.`,
        diagnostics: [
          `Sleep logs cover ${sleepDays} of ${totalDays} period day(s) (${Math.round((100 * sleepDays) / totalDays)}%).`,
          unratedSessions > 0
            ? `${unratedSessions} training session(s) missing RPE excluded from load calculations.`
            : 'All logged training sessions in period include Session RPE.',
          'Dataset classifications (REAL vs DEMO vs TEST) are strictly isolated.',
        ],
        metrics: [
          ...(
            [
              ['Matches', ds.matches()],
              ['Training sessions', ds.activitySessions()],
              ['Sleep logs', ds.sleepRecords()],
              ['Recovery logs', ds.recoveryRecords()],
              ['Nutrition entries', ds.nutritionRecords()],
            ] as const
          ).map(([label, rs]) => {
            const n = rs.filter((r) => between(r.date, window)).length;
            return metric(label, 'records', n, n);
          }),
        ],
        plots: [],
      });

      const longitudinalModel = getLongitudinalAthleteModel({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: window.end,
        includeMl: false,
        db,
        datasetCache: ds,
      });

      const longitudinalRows = [
        ...longitudinalModel.baselineEvolution.slice(0, 3).map((b) => ({
          label: `Baseline Evolution: ${b.label}`,
          cells: [
            b.latestValue != null ? `${b.latestValue} ${b.unit}` : '—',
            b.earliestValue != null ? `From ${b.earliestValue} ${b.unit} (${b.contextLabel})` : b.contextLabel,
            b.meaningfulShift ? b.shiftSummary : 'Stable / exploratory',
          ],
          badge: b.meaningfulShift ? 'Baseline shift' : 'Tracked',
          tone: (b.meaningfulShift ? 'good' : 'muted') as 'good' | 'muted',
          href: '/goals#athlete-development',
        })),
        ...longitudinalModel.personalBests.slice(0, 3).map((pb) => ({
          label: `Personal Best: ${pb.label}`,
          cells: [pb.formattedValue, `${pb.date} · ${pb.contextLabel}`, 'Eligible PB'],
          badge: 'Personal best',
          tone: 'good' as const,
          href: '/goals#athlete-development',
        })),
        ...longitudinalModel.strengths.slice(0, 2).map((s) => ({
          label: `Strength: ${s.title}`,
          cells: [s.observation, `${s.historicalComparison} (n=${s.sampleSize})`, `${s.confidence} confidence`],
          badge: 'Strength',
          tone: 'good' as const,
          href: '/goals#athlete-development',
        })),
        ...longitudinalModel.developmentOpportunities.slice(0, 2).map((o) => ({
          label: `Opportunity: ${o.title}`,
          cells: [o.observation, `${o.historicalComparison} (n=${o.sampleSize})`, `${o.confidence} confidence`],
          badge: 'Monitor',
          tone: 'muted' as const,
          href: '/goals#athlete-development',
        })),
        ...longitudinalModel.coverageMatrix.slice(0, 4).map((c) => ({
          label: `Coverage: ${c.label}`,
          cells: [
            `${c.recordCount} records${c.dateStart ? ` (${c.dateStart}..${c.dateEnd ?? window.end})` : ''}`,
            c.nextStepGuidance || 'Coverage adequate for active analytical tier',
            c.capabilityLevel.replaceAll('_', ' '),
          ],
          badge: c.capabilityLevel.replaceAll('_', ' '),
          tone: (c.recordCount > 0 ? 'good' : 'muted') as 'good' | 'muted',
          href: '/goals#athlete-development',
        })),
      ];

      sections.push({
        key: 'longitudinal',
        title: 'Longitudinal athlete development',
        reportSectionCode: 'J',
        question: 'How have personal baselines, consistency, role evolution, and development priorities progressed across timescales?',
        note: `Declared role: ${longitudinalModel.roleEvolution.declared.playingRole ?? 'Not set'}. ${longitudinalModel.identity.inferredParticipationContext} Longitudinal dimensions remain independent without synthetic overall ratings.`,
        diagnostics: [
          longitudinalModel.skillAndTrainingProfile.priorityEvolutionNote,
          ...longitudinalModel.limitations.slice(0, 3),
        ],
        metrics: [
          ...longitudinalModel.cricketMetrics.slice(0, 4).map((m) =>
            metric(
              m.label,
              m.unit || 'value',
              m.currentValue,
              m.observationCount,
              m.polarity === 'higher_is_better' ? true : m.polarity === 'lower_is_better' ? false : undefined
            )
          ),
          ...longitudinalModel.physicalMetrics.slice(0, 2).map((m) =>
            metric(
              m.label,
              m.unit || 'value',
              m.currentValue,
              m.observationCount,
              m.polarity === 'higher_is_better' ? true : m.polarity === 'lower_is_better' ? false : undefined
            )
          ),
        ],
        plots: [],
        tableHeaders: ['Dimension / Finding', 'Current Observation', 'Historical Baseline / Context', 'Tier / Status'],
        tableRows: longitudinalRows,
        links: [
          { label: 'Open Athlete Development Hub', href: '/goals#athlete-development' },
          { label: 'Open Unified Timeline', href: '/timeline' },
        ],
      });

      const outcomeBundle = getOutcomeIntelligenceBundle({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: window.end,
        db,
        datasetCache: ds,
        skipJobHistoryLookup: true,
      });

      sections.push({
        key: 'actions_outcomes',
        title: 'Development actions and observed outcomes',
        reportSectionCode: 'K',
        question: 'Which accepted recommendations were implemented, what changed afterward under comparable conditions, and what did you find useful?',
        note:
          outcomeBundle.summaryCounts.totalTracked > 0
            ? `${outcomeBundle.summaryCounts.totalTracked} tracked recommendation(s) (${outcomeBundle.summaryCounts.implementedCount} marked implemented). Acceptance, implementation, observed metric shifts, and perceived usefulness are reported independently without causal effectiveness claims.`
            : 'No accepted or tracked recommendations in this period yet. Accept a recommendation and record implementation to start longitudinal outcome monitoring.',
        diagnostics: outcomeBundle.limitations.slice(0, 3),
        metrics: [
          metric('Tracked actions', 'items', outcomeBundle.summaryCounts.totalTracked, outcomeBundle.summaryCounts.totalTracked),
          metric('Implemented actions', 'items', outcomeBundle.summaryCounts.implementedCount, outcomeBundle.summaryCounts.implementedCount),
          metric('Favourable observed changes', 'items', outcomeBundle.summaryCounts.favourableObservedCount, outcomeBundle.summaryCounts.favourableObservedCount),
          metric('Pending / monitoring', 'items', outcomeBundle.summaryCounts.inconclusiveOrPendingCount, outcomeBundle.summaryCounts.inconclusiveOrPendingCount),
        ],
        plots: [],
        tableHeaders:
          outcomeBundle.activeEvaluations.length > 0
            ? ['Recommendation', 'Implementation', 'Observed Change (Before -> After)', 'Usefulness & Review Decision']
            : undefined,
        tableRows: outcomeBundle.activeEvaluations.slice(0, 8).map((ev) => {
          const primary = ev.outcomeMetricResults[0] ?? ev.processMetricResults[0];
          const deltaTxt = primary
            ? `${ev.outcomeClassification.replace(/_/g, ' ')} · ${primary.label}: ${primary.baselineValue ?? '—'} -> ${primary.followUpValue ?? '—'} ${primary.unit}`
            : ev.outcomeClassification.replace(/_/g, ' ');
          const feedbackTxt = `${ev.independentDimensions.dimensionF_perceivedUsefulness.replace(/_/g, ' ')} · Review: ${(ev.confirmedReviewDecision?.decision ?? ev.suggestedReviewDecision).replace(/_/g, ' ')}`;
          return {
            label: ev.recommendationTitle,
            cells: [
              ev.implementation.status.replace(/_/g, ' '),
              deltaTxt,
              feedbackTxt,
            ],
            badge: ev.outcomeClassification.replace(/_/g, ' '),
            href: '/insights#outcomes-learning',
          };
        }),
        links: [
          { label: 'Review Outcomes & Action Tracking', href: '/insights#outcomes-learning' },
        ],
      });

      const personalizationProfile = buildUnifiedAthleteIntelligenceProfile({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: window.end,
        db,
        datasetCache: ds,
        athleteRow: athlete,
        longitudinalState: longitudinalModel,
        outcomeBundle,
        skipJobHistoryLookup: true,
      });

      sections.push({
        key: 'personalization_context',
        title: 'Athlete development context & personalization',
        reportSectionCode: 'L',
        question: 'Which confirmed role, ambitions, priorities, and preferences frame this report without altering metric math?',
        note: `${personalizationProfile.maturity.title}. Confirmed role: ${personalizationProfile.identityContext.currentCompetitiveRole ?? 'Unset'}${personalizationProfile.identityContext.declaredTargetRole ? ` (Target: ${personalizationProfile.identityContext.declaredTargetRole})` : ''}. Explanation preference: ${personalizationProfile.preferenceContext.explicit.intelligence.explanationDetail}. Personalization never suppresses contradictory evidence or alters metric definitions.`,
        diagnostics: [
          ...personalizationProfile.unknownDimensions.slice(0, 2),
          ...personalizationProfile.conflicts.slice(0, 2).map(c => `Conflict check: ${c.explanation}`),
        ],
        metrics: [
          metric('Personalization maturity level', 'level', personalizationProfile.maturity.level, 1),
          metric('Confirmed memories', 'notes', personalizationProfile.memoryItems.filter(m => m.confirmationStatus === 'confirmed').length, 1),
          metric('Knowledge provenance items', 'items', personalizationProfile.knowledgeItems.length, personalizationProfile.knowledgeItems.length),
        ],
        plots: [],
        links: [
          { label: 'Configure Athlete Intelligence Profile & Preferences', href: '/profile?tab=intelligence' },
        ],
      });
    }
  }

  if (extOptions?.extensionSections && extOptions.extensionSections.length > 0) {
    for (const ext of extOptions.extensionSections) {
      if (!ext.supportedViews.includes(view)) continue;
      const customSec = ext.buildSection({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        window: { start: window.start, end: window.end },
        between,
        makeMetric: metric,
      });
      if (customSec) sections.push(customSec);
    }
  }

  const source =
    filters.find((f) => f.key === 'source')?.options.find((opt) => opt.value === one(q, 'source'))?.label ||
    'All recorded sources';

  const contextualRelationships: ContextualRelationshipBundle | null =
    view === 'relationships'
      ? getContextualRelationshipBundle({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          effectiveAt: window.end,
          cricketFilter: {
            format: (effective.format as CricketContextFilter['format']) || undefined,
            ballType: (effective.ballType as CricketContextFilter['ballType']) || undefined,
            pitchType: (effective.pitchType as CricketContextFilter['pitchType']) || undefined,
            matchEnvironment: (effective.matchEnvironment as CricketContextFilter['matchEnvironment']) || undefined,
          },
          includeExploratoryLags: false,
          includeMultivariable: true,
          includeHistory: true,
          db,
          datasetCache: ds,
        })
      : null;

  return {
    view,
    window,
    today,
    timezone,
    sections,
    previous,
    filters,
    identity: name,
    classification: scope.dataClass,
    source,
    profile: [athlete?.playingRole, athlete?.experienceLevel, ...priorities].filter(Boolean).join(' · '),
    contextualRelationships,
    generated: new Date().toISOString(),
  } as const;
}
