import { createHash } from 'node:crypto';
import { subtractDaysIso } from '@/services/analytics/utils';
import type { GoalEvaluationDTO } from '@/services/goals/goal-monitor';
import {
  LONGITUDINAL_MODEL_VERSION,
  analyzeRoleEvolution,
  analyzeTrainingAndWellnessProfiles,
  buildCricketAndPhysicalMetricSnapshots,
  computeBaselineEvolution,
  computeMultiTimescaleWindows,
  extractPersonalBests,
  identifyDevelopmentPhases,
  isValidBattingRow,
  scopeRecordsToEffectiveDate,
  type LongitudinalSourceInput,
  type ScopedLongitudinalRecords,
} from './analytics';
import { oversToBalls } from '@/engines/cricket-metrics';
import { parseStoredOutcomeTracking } from '@/services/outcomes/engine';
import type {
  CoverageCapabilityLevel,
  DevelopmentTimelineEvent,
  DimensionCoverageReport,
  DimensionTrajectorySummary,
  GoalAlignmentEntry,
  LongitudinalAthleteState,
  LongitudinalEvidenceItem,
  LongitudinalTimescaleId,
  StrengthOrOpportunityFinding,
} from './types';

function computeLongitudinalWatermark(
  athleteId: string,
  dataClass: string,
  effectiveAt: string,
  scoped: ScopedLongitudinalRecords,
  athleteUpdatedAt: string | null
): string {
  const seed = [
    athleteId,
    dataClass,
    effectiveAt,
    athleteUpdatedAt ?? '',
    scoped.matches.map((m) => `${m.id}:${m.updatedAt ?? m.date}`).join(','),
    scoped.batting.map((b) => `${b.id}:${b.runs}:${b.balls}`).join(','),
    scoped.bowling.map((bw) => `${bw.id}:${bw.overs}:${bw.runsConceded}:${bw.wickets}`).join(','),
    scoped.sessions.map((s) => `${s.id}:${s.updatedAt ?? s.date}`).join(','),
    scoped.sleep.map((s) => `${s.id}:${s.updatedAt ?? s.date}`).join(','),
    scoped.recovery.map((r) => `${r.id}:${r.updatedAt ?? r.date}`).join(','),
    scoped.nutrition.map((n) => `${n.id}:${n.updatedAt ?? n.date}`).join(','),
    scoped.goals.map((g) => `${g.id}:${g.updatedAt ?? g.startDate}:${g.goalStatus}`).join(','),
    scoped.insights.map((i) => i.id).join(','),
    scoped.recommendations.map((r) => `${r.id}:${r.feedbackStatus}`).join(','),
  ].join('|');
  return createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

export function computeGoalAlignment(
  scoped: ScopedLongitudinalRecords,
  goalEvaluations: GoalEvaluationDTO[],
  declaredPriorities: string[]
): { entries: GoalAlignmentEntry[]; overview: string } {
  const recentStart = subtractDaysIso(scoped.effectiveAt, 29);
  const recentSessionsCount = scoped.sessions.filter(
    (s) => s.date >= recentStart && s.date <= scoped.effectiveAt
  ).length;
  const priorityBlob = declaredPriorities.join(' ').toLowerCase();

  const entries: GoalAlignmentEntry[] = goalEvaluations.map((g) => {
    const recentAligned = (g.trainingCompleted?.recentSessions ?? []).filter(
      (s) => s.date <= scoped.effectiveAt
    );
    const alignedSessions = g.trainingCompleted.sessionsCount;
    const alignedMinutes = g.trainingCompleted.totalMinutes;
    const sharePct =
      recentSessionsCount > 0 && recentAligned.length > 0
        ? Math.min(100, Math.round((recentAligned.length / recentSessionsCount) * 1000) / 10)
        : recentSessionsCount > 0 && g.goalStatus === 'active'
          ? 0
          : null;

    const catLower = `${g.category} ${g.categoryLabel} ${g.title}`.toLowerCase();
    const priorityMatched =
      priorityBlob.length > 0 &&
      ((catLower.includes('bat') && priorityBlob.includes('bat')) ||
        (catLower.includes('bowl') && priorityBlob.includes('bowl')) ||
        (catLower.includes('field') && priorityBlob.includes('field')) ||
        ((catLower.includes('run') || catLower.includes('strength') || catLower.includes('speed') || catLower.includes('endurance') || catLower.includes('conditioning')) &&
          /fitness|physical|speed|strength|stamina|endurance/.test(priorityBlob)) ||
        (catLower.includes('sleep') && priorityBlob.includes('sleep')) ||
        (catLower.includes('nutrition') && priorityBlob.includes('nutrition')));

    let alignmentStatus: GoalAlignmentEntry['alignmentStatus'];
    let alignmentObservation: string;

    if (g.goalStatus === 'achieved') {
      alignmentStatus = 'achieved';
      alignmentObservation = `Goal achieved with ${alignedSessions} aligned session(s) and verified target progress.`;
    } else if (g.goalStatus !== 'active') {
      alignmentStatus = 'paused_or_closed';
      alignmentObservation = `Goal is currently ${g.goalStatus}; excluded from active training allocation checks.`;
    } else if (!g.measurableBasis && g.verifiedSampleCount === 0) {
      alignmentStatus = 'unmeasured_target';
      alignmentObservation = `Active goal has ${alignedSessions} related session(s) (${alignedMinutes} min) but lacks verified metric outcome logs.`;
    } else if (alignedSessions === 0 && (g.relatedMatches?.totalCount ?? 0) === 0) {
      alignmentStatus = 'under_allocated';
      alignmentObservation = `Active goal currently has 0 logged training sessions or linked matches since ${g.startDate}.`;
    } else if (
      (alignedSessions >= 2 || (g.relatedMatches?.totalCount ?? 0) >= 2) &&
      (g.progressStatus === 'on_track' || g.progressStatus === 'in_progress' || g.progressStatus === 'achieved')
    ) {
      alignmentStatus = 'aligned';
      alignmentObservation = `${alignedSessions} aligned session(s) (${alignedMinutes} min) and ${g.relatedMatches?.totalCount ?? 0} match(es) recorded alongside ${g.progressStatus.replace('_', ' ')} progress.`;
    } else {
      alignmentStatus = alignedSessions >= 2 ? 'aligned' : 'under_allocated';
      alignmentObservation = `${alignedSessions} related session(s) (${alignedMinutes} min) logged; review metric progress (${g.progressStatusLabel}) before adjusting targets.`;
    }

    return {
      goalId: g.id,
      title: g.title,
      categoryLabel: g.categoryLabel,
      goalStatus: g.goalStatus,
      progressStatus: g.progressStatus,
      targetMetric: g.targetMetric,
      startValue: g.baselineValue,
      currentValue: g.currentValue,
      targetValue: g.targetValue,
      unit: g.unit,
      targetDate: g.targetDate,
      progressPercent: g.progressPercent,
      alignedTrainingSessions: alignedSessions,
      alignedTrainingMinutes: alignedMinutes,
      shareOfRecentSessionsPct: sharePct,
      relatedMatchesCount: g.relatedMatches?.totalCount ?? 0,
      priorityMatched,
      alignmentStatus,
      alignmentObservation,
      requiresAthleteConfirmation: true,
      limitations: [
        'Recorded activity alignment is observational only and does not prove that training alone caused metric changes.',
        'ELEVN never modifies or archives athlete goals without explicit athlete confirmation.',
      ],
    };
  });

  const activeEntries = entries.filter((e) => e.goalStatus === 'active');
  const alignedCount = activeEntries.filter((e) => e.alignmentStatus === 'aligned').length;
  const underAllocated = activeEntries.filter((e) => e.alignmentStatus === 'under_allocated').length;
  const overview =
    activeEntries.length === 0
      ? 'No active development goals defined; create a measurable goal to evaluate training alignment.'
      : `${alignedCount} of ${activeEntries.length} active goal(s) show aligned recorded activity; ${underAllocated} active goal(s) currently have limited supporting logs.`;

  return { entries, overview };
}

export function deriveStrengthsAndOpportunities(params: {
  cricketMetrics: ReturnType<typeof buildCricketAndPhysicalMetricSnapshots>['cricketMetrics'];
  physicalMetrics: ReturnType<typeof buildCricketAndPhysicalMetricSnapshots>['physicalMetrics'];
  baselineEvolution: ReturnType<typeof computeBaselineEvolution>;
  personalBests: ReturnType<typeof extractPersonalBests>;
  goalAlignment: GoalAlignmentEntry[];
  trainingProfile: ReturnType<typeof analyzeTrainingAndWellnessProfiles>['trainingProfile'];
  declaredPriorities: string[];
}): {
  strengths: StrengthOrOpportunityFinding[];
  opportunities: StrengthOrOpportunityFinding[];
} {
  const strengths: StrengthOrOpportunityFinding[] = [];
  const opportunities: StrengthOrOpportunityFinding[] = [];

  for (const m of [...params.cricketMetrics, ...params.physicalMetrics]) {
    if (m.observationCount >= 4 && m.trend === 'improving') {
      strengths.push({
        id: `str-trend-${m.metricId}`,
        kind: 'strength',
        title: `Upward Progression in ${m.label}`,
        dimension: m.domain,
        observation: m.trendNote,
        supportingEvidence: `${m.observationCount} observations (${m.dateRange.start} to ${m.dateRange.end}); baseline ${m.baselineValue} ${m.unit}.`,
        historicalComparison: `Baseline ${m.baselineValue} ${m.unit} vs latest ${m.currentValue} ${m.unit}.`,
        sampleSize: m.observationCount,
        contextLabel: m.contextLabel,
        confidence: m.observationCount >= 8 ? 'high' : 'moderate',
        limitations: m.limitations,
        relatedGoalId: null,
        sourceRecordIds: [],
      });
    } else if (m.observationCount >= 4 && m.trend === 'declining') {
      opportunities.push({
        id: `opp-trend-${m.metricId}`,
        kind: 'opportunity',
        title: `Declining Trend in ${m.label}`,
        dimension: m.domain,
        observation: m.trendNote,
        supportingEvidence: `${m.observationCount} observations (${m.dateRange.start} to ${m.dateRange.end}).`,
        historicalComparison: `Baseline ${m.baselineValue} ${m.unit} vs latest ${m.currentValue} ${m.unit}.`,
        sampleSize: m.observationCount,
        contextLabel: m.contextLabel,
        confidence: m.observationCount >= 8 ? 'high' : 'moderate',
        limitations: m.limitations,
        relatedGoalId: null,
        sourceRecordIds: [],
      });
    } else if (m.observationCount >= 6 && m.consistency.consistencyChange === 'more_consistent') {
      strengths.push({
        id: `str-cons-${m.metricId}`,
        kind: 'strength',
        title: `Narrowed Spread in ${m.label}`,
        dimension: m.domain,
        observation: `Observation-to-observation spread narrowed across recent records (MAD ${m.consistency.mad} ${m.unit}).`,
        supportingEvidence: `${m.observationCount} comparable observations.`,
        historicalComparison: `Mean ${m.consistency.mean} vs median ${m.consistency.median} ${m.unit}.`,
        sampleSize: m.observationCount,
        contextLabel: m.contextLabel,
        confidence: 'moderate',
        limitations: m.consistency.limitations,
        relatedGoalId: null,
        sourceRecordIds: [],
      });
    }
  }

  for (const evo of params.baselineEvolution) {
    if (!evo.meaningfulShift) continue;
    const isPositive =
      evo.polarity === 'higher_is_better'
        ? (evo.absoluteChange ?? 0) > 0
        : evo.polarity === 'lower_is_better'
          ? (evo.absoluteChange ?? 0) < 0
          : false;
    if (isPositive && !strengths.some((s) => s.title.includes(evo.label))) {
      strengths.push({
        id: `str-evo-${evo.metricId}`,
        kind: 'strength',
        title: `Historical Baseline Lift: ${evo.label}`,
        dimension: evo.metricId.split(':')[0] ?? 'cricket',
        observation: evo.shiftSummary,
        supportingEvidence: `${evo.periods.length} chronological epochs (${evo.periods[0].startDate} to ${evo.periods[evo.periods.length - 1].endDate}).`,
        historicalComparison: `${evo.earliestValue} -> ${evo.latestValue} ${evo.unit}`,
        sampleSize: evo.periods.reduce((s, p) => s + p.sampleSize, 0),
        contextLabel: evo.contextLabel,
        confidence: 'moderate',
        limitations: evo.limitations,
        relatedGoalId: null,
        sourceRecordIds: [],
      });
    }
  }

  // Demonstrated personal bests when cohort has >= 3 records
  for (const pb of params.personalBests.slice(0, 3)) {
    if (pb.domain === 'development') continue;
    if (strengths.length < 6) {
      strengths.push({
        id: `str-pb-${pb.id}`,
        kind: 'strength',
        title: `Demonstrated Personal Best: ${pb.label}`,
        dimension: pb.domain,
        observation: `Recorded ${pb.formattedValue} on ${pb.date} inside ${pb.contextLabel}.`,
        supportingEvidence: pb.eligibilityRule,
        historicalComparison:
          pb.previousBestValue !== null
            ? `Prior best ${pb.previousBestValue} ${pb.unit} (${pb.previousBestDate ?? 'earlier'}).`
            : 'Initial personal best benchmark recorded.',
        sampleSize: 1,
        contextLabel: pb.contextLabel,
        confidence: 'moderate',
        limitations: ['Single-event peak demonstrates upper capability, not typical match expectation.'],
        relatedGoalId: null,
        sourceRecordIds: [pb.sourceRecordId],
      });
    }
  }

  // Goal & Priority alignment opportunities
  for (const ga of params.goalAlignment) {
    if (ga.goalStatus !== 'active') continue;
    if (
      ga.alignmentStatus === 'under_allocated' ||
      ga.progressStatus === 'needs_attention'
    ) {
      opportunities.push({
        id: `opp-goal-${ga.goalId}`,
        kind: 'opportunity',
        title:
          ga.alignmentStatus === 'under_allocated'
            ? `Low Activity Allocation for Goal: ${ga.title}`
            : `Goal Progress Needs Attention: ${ga.title}`,
        dimension: 'goals',
        observation: ga.alignmentObservation,
        supportingEvidence: `${ga.alignedTrainingSessions} aligned session(s), ${ga.relatedMatchesCount} match(es), status '${ga.progressStatus}'.`,
        historicalComparison:
          ga.startValue !== null && ga.currentValue !== null
            ? `Start ${ga.startValue} -> Current ${ga.currentValue}${ga.targetValue !== null ? ` (Target ${ga.targetValue})` : ''}`
            : 'Baseline/target comparison pending numeric entries.',
        sampleSize: ga.alignedTrainingSessions + ga.relatedMatchesCount,
        contextLabel: ga.categoryLabel,
        confidence: ga.alignedTrainingSessions + ga.relatedMatchesCount >= 3 ? 'moderate' : 'low',
        limitations: ga.limitations,
        relatedGoalId: ga.goalId,
        sourceRecordIds: [],
      });
    }
  }

  if (params.declaredPriorities.length > 0 && params.trainingProfile.sessionCount === 0) {
    opportunities.push({
      id: `opp-priority-gap`,
      kind: 'opportunity',
      title: 'Limited Training Logs Relative to Stated Priorities',
      dimension: 'training',
      observation: params.trainingProfile.priorityEvolutionNote,
      supportingEvidence: `0 sessions recorded in ${params.trainingProfile.windowLabel}.`,
      historicalComparison: 'No recent training sessions logged for priority review.',
      sampleSize: 0,
      contextLabel: 'Training Distribution',
      confidence: 'insufficient',
      limitations: ['Absence of logs reflects missing data, not inability.'],
      relatedGoalId: null,
      sourceRecordIds: [],
    });
  }

  return {
    strengths: strengths.slice(0, 8),
    opportunities: opportunities.slice(0, 8),
  };
}

export function buildDevelopmentTimeline(params: {
  athleteId: string;
  scoped: ScopedLongitudinalRecords;
  athleteCreatedAt: string | null;
  athleteUpdatedAt: string | null;
  personalBests: ReturnType<typeof extractPersonalBests>;
  baselineEvolution: ReturnType<typeof computeBaselineEvolution>;
  phases: ReturnType<typeof identifyDevelopmentPhases>;
  roleEvolution: ReturnType<typeof analyzeRoleEvolution>;
}): DevelopmentTimelineEvent[] {
  const events: DevelopmentTimelineEvent[] = [];
  const { athleteId, scoped } = params;

  if (params.athleteCreatedAt) {
    const createdDate = params.athleteCreatedAt.slice(0, 10);
    if (createdDate <= scoped.effectiveAt) {
      events.push({
        id: `tl-profile-init-${athleteId}`,
        athleteId,
        date: createdDate,
        category: 'cricket',
        title: 'Athlete Profile Established',
        description: `Declared role: ${params.roleEvolution.declared.playingRole ?? 'Not specified'} · Level: ${params.roleEvolution.declared.developmentPriorities.length > 0 ? params.roleEvolution.declared.developmentPriorities.join(', ') : 'General development'}.`,
        sourceType: 'athlete_recorded',
        sourceRecordId: athleteId,
        sourceTable: 'athletes',
        supportingEvidence: 'Athlete onboarding / profile record.',
        href: '/profile',
      });
    }
  }

  for (const pb of params.personalBests) {
    const category =
      pb.domain === 'cricket'
        ? 'cricket'
        : pb.domain === 'athletic'
          ? 'physical_development'
          : 'goals';
    events.push({
      id: `tl-pb-${pb.id}`,
      athleteId,
      date: pb.date,
      category,
      title: `Personal Best · ${pb.label}`,
      description: `${pb.formattedValue} inside ${pb.contextLabel}${pb.previousBestValue !== null ? ` (previous best ${pb.previousBestValue} ${pb.unit})` : ''}.`,
      sourceType: 'system_calculated',
      sourceRecordId: pb.sourceRecordId,
      sourceTable: pb.sourceTable,
      supportingEvidence: pb.eligibilityRule,
      href: pb.sourceTable.includes('match') || pb.sourceTable.includes('performance') ? `/matches/${pb.sourceRecordId}` : undefined,
    });
  }

  for (const evo of params.baselineEvolution) {
    if (!evo.meaningfulShift || evo.periods.length < 2) continue;
    const latest = evo.periods[evo.periods.length - 1];
    events.push({
      id: `tl-base-${evo.metricId}-${latest.endDate}`,
      athleteId,
      date: latest.endDate,
      category: evo.metricId.startsWith('recovery') ? 'recovery' : 'cricket',
      title: `Baseline Shift · ${evo.label}`,
      description: evo.shiftSummary,
      sourceType: 'system_calculated',
      sourceRecordId: null,
      sourceTable: 'baselines',
      supportingEvidence: `${latest.sampleSize} observations in latest epoch.`,
      href: '/performance?view=cricket',
    });
  }

  for (const phase of params.phases) {
    if (phase.phaseType === 'increased_training' || phase.phaseType === 'reduced_training' || phase.phaseType === 'improving_performance' || phase.phaseType === 'declining_performance') {
      events.push({
        id: `tl-phase-${phase.id}`,
        athleteId,
        date: phase.endDate,
        category: phase.phaseType.includes('training') ? 'training' : 'cricket',
        title: `Development Period (${phase.label}) · ${phase.phaseType.replace(/_/g, ' ')}`,
        description: phase.summary + (phase.athleteContextNote ? ` Athlete note: "${phase.athleteContextNote}"` : ''),
        sourceType: phase.athleteContextNote ? 'athlete_confirmed' : 'analytically_inferred',
        sourceRecordId: phase.id,
        sourceTable: 'intelligence_jobs',
        supportingEvidence: phase.evidenceBasis,
      });
    }
  }

  if (params.roleEvolution.roleTransitionObserved && params.roleEvolution.roleTransitionNote) {
    const recentEnd = params.roleEvolution.periods[params.roleEvolution.periods.length - 1]?.endDate ?? scoped.effectiveAt;
    events.push({
      id: `tl-role-shift-${recentEnd}`,
      athleteId,
      date: recentEnd,
      category: 'cricket',
      title: 'Observed Role Participation Shift',
      description: params.roleEvolution.roleTransitionNote,
      sourceType: 'analytically_inferred',
      sourceRecordId: null,
      sourceTable: 'matches',
      supportingEvidence: 'Early vs recent participation split across active matches.',
      href: '/profile',
    });
  }

  for (const g of scoped.goals) {
    events.push({
      id: `tl-goal-start-${g.id}`,
      athleteId,
      date: g.startDate ?? g.date,
      category: 'goals',
      title: `Goal Created · ${g.title}`,
      description: `Category: ${g.category}${g.targetValue !== null ? ` · Target ${g.targetValue} ${g.unit ?? ''}` : ''}.`,
      sourceType: 'athlete_recorded',
      sourceRecordId: g.id,
      sourceTable: 'athlete_goals',
      supportingEvidence: 'Development goal specification.',
      href: `/goals/${g.id}`,
    });
    if (g.goalStatus === 'achieved' && g.achievedAt) {
      const achDate = g.achievedAt.slice(0, 10);
      if (achDate <= scoped.effectiveAt) {
        events.push({
          id: `tl-goal-done-${g.id}`,
          athleteId,
          date: achDate,
          category: 'goals',
          title: `Goal Achieved · ${g.title}`,
          description: `Confirmed achieved with current value ${g.currentValue ?? 'verified'}.`,
          sourceType: 'athlete_confirmed',
          sourceRecordId: g.id,
          sourceTable: 'athlete_goals',
          supportingEvidence: 'Verified post-start goal evaluation.',
          href: `/goals/${g.id}`,
        });
      }
    }
  }

  for (const ins of scoped.insights.filter((i) => i.confidence === 'high' || i.confidence === 'moderate').slice(0, 8)) {
    events.push({
      id: `tl-insight-${ins.id}`,
      athleteId,
      date: ins.date,
      category: 'intelligence',
      title: `Intelligence Finding · ${ins.title}`,
      description: ins.explanation ?? ins.title,
      sourceType: 'system_calculated',
      sourceRecordId: ins.id,
      sourceTable: 'insights',
      supportingEvidence: `${ins.confidence} confidence finding.`,
      href: `/insights?insight=${ins.id}`,
    });
  }

  for (const rec of scoped.recommendations.filter((r) => r.feedbackStatus === 'accepted' || r.feedbackStatus === 'in_progress' || r.feedbackStatus === 'completed').slice(0, 6)) {
    const outTracking = parseStoredOutcomeTracking(rec.sourceMetadata);
    const implStatus = outTracking?.implementation?.status;
    const outcomeCls = outTracking?.lastOutcomeClassification;
    const confirmedReview = outTracking?.confirmedReviewDecision?.decision;
    const extraParts = [
      implStatus ? `Implementation: ${implStatus.replace(/_/g, ' ')}` : null,
      outcomeCls ? `Observed outcome: ${outcomeCls.replace(/_/g, ' ')}` : null,
      confirmedReview ? `Review: ${confirmedReview.replace(/_/g, ' ')}` : null,
    ].filter(Boolean);
    events.push({
      id: `tl-rec-${rec.id}`,
      athleteId,
      date: outTracking?.confirmedReviewDecision?.confirmedAt.slice(0, 10) ?? rec.date,
      category: 'intelligence',
      title: `Recommendation ${rec.feedbackStatus === 'completed' ? 'Completed' : rec.feedbackStatus === 'in_progress' ? 'In Progress' : 'Accepted'} · ${rec.headline}`,
      description: extraParts.length > 0 ? `${rec.actionText} (${extraParts.join(' · ')} — observational only).` : rec.actionText,
      sourceType: 'athlete_confirmed',
      sourceRecordId: rec.id,
      sourceTable: 'recommendations',
      supportingEvidence: rec.monitorMetric ? `Monitoring metric: ${rec.monitorMetric}` : null,
      href: outTracking ? '/insights#outcomes-learning' : `/insights?rec=${rec.id}`,
    });
  }

  // Recovery & nutrition milestones (only when meaningful coverage >= 7 entries exists)
  if (scoped.sleep.length >= 7) {
    events.push({
      id: `tl-sleep-cov-${scoped.sleep[scoped.sleep.length - 1].date}`,
      athleteId,
      date: scoped.sleep[scoped.sleep.length - 1].date,
      category: 'recovery',
      title: `Recovery Tracking Milestone · ${scoped.sleep.length} Sleep Nights Logged`,
      description: `Cumulative sleep logging reached ${scoped.sleep.length} recorded nights up to ${scoped.effectiveAt}.`,
      sourceType: 'system_calculated',
      sourceRecordId: scoped.sleep[scoped.sleep.length - 1].id,
      sourceTable: 'sleep_records',
      supportingEvidence: 'Cumulative sleep tracking completeness.',
      href: '/performance?view=recovery',
    });
  }
  if (scoped.nutrition.length >= 7) {
    events.push({
      id: `tl-nut-cov-${scoped.nutrition[scoped.nutrition.length - 1].date}`,
      athleteId,
      date: scoped.nutrition[scoped.nutrition.length - 1].date,
      category: 'nutrition',
      title: `Nutrition Logging Milestone · ${scoped.nutrition.length} Entries Recorded`,
      description: `Cumulative nutrition logging reached ${scoped.nutrition.length} recorded entries up to ${scoped.effectiveAt}.`,
      sourceType: 'system_calculated',
      sourceRecordId: scoped.nutrition[scoped.nutrition.length - 1].id,
      sourceTable: 'nutrition_records',
      supportingEvidence: 'Cumulative nutrition logging frequency.',
      href: '/performance?view=nutrition',
    });
  }

  return events.sort((a, b) => b.date.localeCompare(a.date));
}

export function buildLongitudinalEvidence(params: {
  athleteId: string;
  scoped: ScopedLongitudinalRecords;
  baselineEvolution: ReturnType<typeof computeBaselineEvolution>;
  cricketMetrics: ReturnType<typeof buildCricketAndPhysicalMetricSnapshots>['cricketMetrics'];
  trainingProfile: ReturnType<typeof analyzeTrainingAndWellnessProfiles>['trainingProfile'];
  goalAlignment: GoalAlignmentEntry[];
  personalBests: ReturnType<typeof extractPersonalBests>;
}): LongitudinalEvidenceItem[] {
  const nowIso = new Date().toISOString();
  const items: LongitudinalEvidenceItem[] = [];

  for (const evo of params.baselineEvolution) {
    const first = evo.periods[0];
    const last = evo.periods[evo.periods.length - 1];
    const positive =
      evo.polarity === 'higher_is_better'
        ? (evo.absoluteChange ?? 0) > 0
        : (evo.absoluteChange ?? 0) < 0;
    items.push({
      id: `ev-base-${evo.metricId}`,
      athleteId: params.athleteId,
      findingType: !evo.meaningfulShift
        ? 'insufficient_evidence'
        : positive
          ? 'baseline_improvement'
          : 'baseline_decline',
      metric: evo.label,
      historicalPeriod: `${first.startDate} to ${first.endDate}`,
      currentPeriod: `${last.startDate} to ${last.endDate}`,
      historicalValue: first.mean !== null ? `${first.mean} ${evo.unit}` : null,
      currentValue: last.mean !== null ? `${last.mean} ${evo.unit}` : null,
      observedDifference:
        evo.absoluteChange !== null
          ? `${evo.absoluteChange >= 0 ? '+' : ''}${evo.absoluteChange} ${evo.unit}`
          : null,
      contextLabel: evo.contextLabel,
      observationCount: evo.periods.reduce((s, p) => s + p.sampleSize, 0),
      dataCoverageNote: `${evo.periods.length} chronological epochs evaluated.`,
      sourceRecordIds: [],
      analyticalMethod: evo.calculationMethod,
      confidence: evo.meaningfulShift ? 'moderate' : 'low',
      limitations: evo.limitations,
      generatedAt: nowIso,
    });
  }

  for (const m of params.cricketMetrics) {
    if (m.consistency.consistencyChange === 'more_consistent' || m.consistency.consistencyChange === 'less_consistent') {
      items.push({
        id: `ev-cons-${m.metricId}`,
        athleteId: params.athleteId,
        findingType:
          m.consistency.consistencyChange === 'more_consistent'
            ? 'increased_consistency'
            : 'decreased_consistency',
        metric: `${m.label} Variability`,
        historicalPeriod: m.dateRange.start ?? params.scoped.effectiveAt,
        currentPeriod: m.dateRange.end ?? params.scoped.effectiveAt,
        historicalValue: m.consistency.stdDev !== null ? `SD ${m.consistency.stdDev} ${m.unit}` : null,
        currentValue: m.consistency.mad !== null ? `MAD ${m.consistency.mad} ${m.unit}` : null,
        observedDifference: m.consistency.consistencyChange.replace('_', ' '),
        contextLabel: m.contextLabel,
        observationCount: m.observationCount,
        dataCoverageNote: `${m.dataCoveragePct}% of context matches contributed.`,
        sourceRecordIds: [],
        analyticalMethod: m.consistency.method,
        confidence: m.observationCount >= 8 ? 'moderate' : 'low',
        limitations: m.consistency.limitations,
        generatedAt: nowIso,
      });
    }
  }

  if (params.trainingProfile.recentVsPriorDurationDeltaPct !== null) {
    items.push({
      id: 'ev-train-pattern',
      athleteId: params.athleteId,
      findingType: 'training_pattern_change',
      metric: '30-Day Training Duration',
      historicalPeriod: 'Prior 30-day window',
      currentPeriod: params.trainingProfile.windowLabel,
      historicalValue: null,
      currentValue: `${params.trainingProfile.totalDurationMinutes} min`,
      observedDifference: `${params.trainingProfile.recentVsPriorDurationDeltaPct >= 0 ? '+' : ''}${params.trainingProfile.recentVsPriorDurationDeltaPct}%`,
      contextLabel: 'All active training sessions',
      observationCount: params.trainingProfile.sessionCount,
      dataCoverageNote: `${params.trainingProfile.ratedSessionsCount} rated / ${params.trainingProfile.unratedSessionsCount} unrated sessions.`,
      sourceRecordIds: [],
      analyticalMethod: 'Equal-period calendar duration comparison',
      confidence: params.trainingProfile.sessionCount >= 6 ? 'moderate' : 'low',
      limitations: params.trainingProfile.limitations,
      generatedAt: nowIso,
    });
  }

  for (const pb of params.personalBests.slice(0, 3)) {
    items.push({
      id: `ev-pb-${pb.id}`,
      athleteId: params.athleteId,
      findingType: 'personal_best',
      metric: pb.label,
      historicalPeriod: pb.previousBestDate ?? pb.date,
      currentPeriod: pb.date,
      historicalValue: pb.previousBestValue !== null ? `${pb.previousBestValue} ${pb.unit}` : null,
      currentValue: pb.formattedValue,
      observedDifference: 'Verified personal best',
      contextLabel: pb.contextLabel,
      observationCount: 1,
      dataCoverageNote: pb.eligibilityRule,
      sourceRecordIds: [pb.sourceRecordId],
      analyticalMethod: 'Context-qualified chronological maximum/minimum check',
      confidence: 'high',
      limitations: ['Single-event peak; use historical baseline for expected average output.'],
      generatedAt: nowIso,
    });
  }

  return items;
}

export function buildModelCoverageMatrix(
  scoped: ScopedLongitudinalRecords,
  mlBundle: LongitudinalSourceInput['mlBundle']
): DimensionCoverageReport[] {
  const mlRuns = mlBundle?.registryEntries.find((e) => e.targetId === 'batting_runs_next_innings');
  const mlEcon = mlBundle?.registryEntries.find((e) => e.targetId === 'bowling_economy_next_match');
  const validBats = scoped.batting.filter(isValidBattingRow);
  const validBowls = scoped.bowling.filter((b) => oversToBalls(b.overs) >= 6);
  const matchDateById = new Map(scoped.matches.map((m) => [m.id, m.date]));

  const spanOf = (dates: string[]) => {
    if (dates.length === 0) return { start: null, end: null };
    const sorted = [...dates].sort();
    return { start: sorted[0], end: sorted[sorted.length - 1] };
  };

  const classifyCapability = (
    count: number,
    mlStatus?: string
  ): CoverageCapabilityLevel => {
    if (count === 0) return 'no_data';
    if (mlStatus === 'VALIDATED_FOR_LIMITED_USE') return 'validated_model_available';
    if (mlStatus === 'EXPERIMENTAL_MODEL') return 'experimental_modelling_available';
    if (count < 3) return 'limited_observations';
    if (count < 6) return 'descriptive_available';
    if (count < 10) return 'trend_available';
    return 'contextual_comparison_available';
  };

  const batSpan = spanOf(validBats.map((b) => matchDateById.get(b.matchId) ?? b.date ?? '').filter(Boolean));
  const bowlSpan = spanOf(validBowls.map((b) => matchDateById.get(b.matchId) ?? b.date ?? '').filter(Boolean));
  const fieldSpan = spanOf(scoped.fielding.map((f) => matchDateById.get(f.matchId) ?? f.date ?? '').filter(Boolean));
  const skillSessions = scoped.sessions.filter((s) => s.trainingDomain === 'CRICKET_SKILL');
  const physSessions = scoped.sessions.filter((s) => s.trainingDomain === 'PHYSICAL');
  const skillSpan = spanOf(skillSessions.map((s) => s.date));
  const physSpan = spanOf(physSessions.map((s) => s.date));
  const sleepSpan = spanOf(scoped.sleep.map((s) => s.date));
  const nutSpan = spanOf(scoped.nutrition.map((n) => n.date));
  const goalSpan = spanOf(scoped.goals.map((g) => g.startDate ?? g.date).filter(Boolean));

  return [
    {
      dimension: 'batting',
      label: 'Cricket Batting',
      recordCount: validBats.length,
      dateStart: batSpan.start,
      dateEnd: batSpan.end,
      metricAvailabilityPct: scoped.matches.length > 0 ? Math.round((validBats.length / scoped.matches.length) * 100) : 0,
      missingFields: ['dot_ball_percentage (requires ball-by-ball logs)'],
      capabilityLevel: classifyCapability(validBats.length, mlRuns?.eligibilityStatus),
      eligibleMethods: validBats.length >= 3 ? ['Descriptive averages', 'Context-isolated baselines', 'Consistency SD/MAD/IQR'] : ['Descriptive counts only'],
      unsupportedMethods: validBats.length < 18 ? ['Validated next-innings ML forecasts'] : ['Ball-by-ball phase modeling'],
      nextStepGuidance: validBats.length < 12 ? `Log ${12 - validBats.length} more matched-context innings to unlock experimental modeling.` : 'Maintain consistent pre-match sleep & RPE logging.',
    },
    {
      dimension: 'bowling',
      label: 'Cricket Bowling',
      recordCount: validBowls.length,
      dateStart: bowlSpan.start,
      dateEnd: bowlSpan.end,
      metricAvailabilityPct: scoped.matches.length > 0 ? Math.round((validBowls.length / scoped.matches.length) * 100) : 0,
      missingFields: ['dot_ball_percentage (requires delivery-level logs)'],
      capabilityLevel: classifyCapability(validBowls.length, mlEcon?.eligibilityStatus),
      eligibleMethods: validBowls.length >= 3 ? ['Base-6 economy & workload', 'Spell consistency', 'PB tracking (>=2.0 ov)'] : ['Basic spell totals'],
      unsupportedMethods: validBowls.length < 18 ? ['Validated spell economy forecasts'] : ['Pitch/dew adjusted delivery modeling'],
      nextStepGuidance: validBowls.length < 12 ? `Log ${12 - validBowls.length} more >= 1.0 over spells inside your primary context.` : 'Continue tracking spell overs and runs conceded.',
    },
    {
      dimension: 'fielding',
      label: 'Cricket Fielding',
      recordCount: scoped.fielding.length,
      dateStart: fieldSpan.start,
      dateEnd: fieldSpan.end,
      metricAvailabilityPct: scoped.matches.length > 0 ? Math.round((scoped.fielding.length / scoped.matches.length) * 100) : 0,
      missingFields: ['fielding_chances_offered (opportunity-level efficiency unsupported)'],
      capabilityLevel: classifyCapability(scoped.fielding.length),
      eligibleMethods: scoped.fielding.length > 0 ? ['Catch/run-out/stumping counts', 'Clean fielding match rate'] : [],
      unsupportedMethods: ['Catching efficiency % without chance counts'],
      nextStepGuidance: 'Record catches, run-outs, stumpings, and fielding errors after matches.',
    },
    {
      dimension: 'cricket_skill',
      label: 'Cricket Skill Training',
      recordCount: skillSessions.length,
      dateStart: skillSpan.start,
      dateEnd: skillSpan.end,
      metricAvailabilityPct: skillSessions.length > 0 ? Math.round((skillSessions.filter((s) => s.rpe !== null).length / skillSessions.length) * 100) : 0,
      missingFields: skillSessions.some((s) => s.rpe === null) ? ['session_rpe on unrated sessions'] : [],
      capabilityLevel: classifyCapability(skillSessions.length),
      eligibleMethods: skillSessions.length > 0 ? ['Duration & modality distribution', 'Rated session AU load'] : [],
      unsupportedMethods: ['Ball-count load tracking where ball volume is unentered'],
      nextStepGuidance: 'Log Session RPE (1–10) on cricket skill sessions to enable AU load tracking.',
    },
    {
      dimension: 'athletic',
      label: 'Physical Development',
      recordCount: physSessions.length,
      dateStart: physSpan.start,
      dateEnd: physSpan.end,
      metricAvailabilityPct: physSessions.length > 0 ? Math.round((scoped.physical.length / physSessions.length) * 100) : 0,
      missingFields: ['multi_date_body_weight_series (profile weight is snapshot only)'],
      capabilityLevel: classifyCapability(physSessions.length),
      eligibleMethods: physSessions.length >= 3 ? ['Running pace progression', 'Strength tonnage/1RM PRs'] : ['Session counts'],
      unsupportedMethods: ['Longitudinal body-weight curve without dated weigh-in table'],
      nextStepGuidance: 'Log distance/duration on running sessions and sets/reps/weight on gym workouts.',
    },
    {
      dimension: 'recovery',
      label: 'Sleep & Recovery',
      recordCount: scoped.sleep.length + scoped.recovery.length,
      dateStart: sleepSpan.start,
      dateEnd: sleepSpan.end,
      metricAvailabilityPct: scoped.sleep.length > 0 ? 100 : 0,
      missingFields: scoped.sleep.length === 0 ? ['sleep_records', 'recovery_records'] : [],
      capabilityLevel: classifyCapability(scoped.sleep.length),
      eligibleMethods: scoped.sleep.length >= 3 ? ['Sleep duration & clock consistency', 'Independent 1-10 recovery trends'] : ['Missingness-safe tracking'],
      unsupportedMethods: ['Composite physiological readiness score (never fabricated)'],
      nextStepGuidance: scoped.sleep.length < 7 ? 'Log daily sleep hours and bedtime/wake times to unlock recovery baselines.' : 'Maintain consistent sleep logging prior to matches.',
    },
    {
      dimension: 'nutrition',
      label: 'Nutrition & Hydration',
      recordCount: scoped.nutrition.length,
      dateStart: nutSpan.start,
      dateEnd: nutSpan.end,
      metricAvailabilityPct: scoped.nutrition.length > 0 ? 100 : 0,
      missingFields: scoped.nutrition.length === 0 ? ['nutrition_records'] : [],
      capabilityLevel: classifyCapability(scoped.nutrition.length),
      eligibleMethods: scoped.nutrition.length > 0 ? ['Daily summed intake on logged days'] : [],
      unsupportedMethods: ['Metabolic deficiency diagnosis or unlogged day imputation'],
      nextStepGuidance: 'Log meals or unambiguous daily totals to track fueling consistency.',
    },
    {
      dimension: 'goals',
      label: 'Development Goals & Alignment',
      recordCount: scoped.goals.length,
      dateStart: goalSpan.start,
      dateEnd: goalSpan.end,
      metricAvailabilityPct: scoped.goals.length > 0 ? 100 : 0,
      missingFields: [],
      capabilityLevel: scoped.goals.length >= 1 ? 'descriptive_available' : 'no_data',
      eligibleMethods: scoped.goals.length > 0 ? ['Measurable target tracking', 'Priority & activity alignment audit'] : [],
      unsupportedMethods: ['Causal goal-outcome attribution'],
      nextStepGuidance: scoped.goals.length === 0 ? 'Create at least one measurable goal in Goals & Development Hub.' : 'Link training sessions and matches to active goals.',
    },
  ];
}

export function buildDimensionTrajectories(params: {
  cricketMetrics: ReturnType<typeof buildCricketAndPhysicalMetricSnapshots>['cricketMetrics'];
  physicalMetrics: ReturnType<typeof buildCricketAndPhysicalMetricSnapshots>['physicalMetrics'];
  baselineEvolution: ReturnType<typeof computeBaselineEvolution>;
  trainingProfile: ReturnType<typeof analyzeTrainingAndWellnessProfiles>['trainingProfile'];
  recoveryNutritionProfile: ReturnType<typeof analyzeTrainingAndWellnessProfiles>['recoveryNutritionProfile'];
  personalBests: ReturnType<typeof extractPersonalBests>;
  goalAlignment: GoalAlignmentEntry[];
  scoped: ScopedLongitudinalRecords;
}): DimensionTrajectorySummary[] {
  const runsMetric = params.cricketMetrics.find((m) => m.metricId === 'cricket:runs_per_innings');
  const econMetric = params.cricketMetrics.find((m) => m.metricId === 'cricket:bowling_economy');
  const fieldMetric = params.cricketMetrics.find((m) => m.metricId === 'cricket:fielding_contributions');
  const paceMetric = params.physicalMetrics.find((m) => m.metricId === 'athletic:running_pace');
  const runsEvo = params.baselineEvolution.find((e) => e.metricId === 'cricket:batting_runs');
  const econEvo = params.baselineEvolution.find((e) => e.metricId === 'cricket:bowling_economy');
  const batPb = params.personalBests.find((p) => p.metric === 'highest_batting_score');
  const bowlPb = params.personalBests.find((p) => p.metric === 'best_bowling_figures');
  const pacePb = params.personalBests.find((p) => p.metric === 'fastest_running_pace');

  return [
    {
      dimension: 'batting',
      label: 'Batting Trajectory',
      startingPoint: runsEvo?.earliestValue != null ? `Early epoch mean ${runsEvo.earliestValue} runs` : runsMetric ? `${runsMetric.observationCount} innings (${runsMetric.dateRange.start})` : 'No batting innings yet',
      currentState: runsMetric ? `Latest ${runsMetric.currentValue} runs; mean ${runsMetric.baselineValue ?? '—'}` : 'Pending innings',
      trend: runsMetric?.trend ?? 'insufficient_evidence',
      consistencyNote: runsMetric?.consistency.mad != null ? `MAD ${runsMetric.consistency.mad} runs (${runsMetric.consistency.consistencyChange.replace('_', ' ')})` : 'Insufficient spread sample',
      baselineShiftNote: runsEvo?.shiftSummary ?? 'Needs >= 6 matched innings for epoch baseline shift.',
      personalBestNote: batPb ? `${batPb.formattedValue} (${batPb.date})` : 'No batting PB yet',
      limitations: runsMetric?.limitations ?? ['Log comparable batting innings to build trajectory.'],
    },
    {
      dimension: 'bowling',
      label: 'Bowling Trajectory',
      startingPoint: econEvo?.earliestValue != null ? `Early epoch econ ${econEvo.earliestValue} rpo` : econMetric ? `${econMetric.observationCount} spells (${econMetric.dateRange.start})` : 'No bowling spells yet',
      currentState: econMetric ? `Latest ${econMetric.currentValue} rpo; mean ${econMetric.baselineValue ?? '—'}` : 'Pending spells',
      trend: econMetric?.trend ?? 'insufficient_evidence',
      consistencyNote: econMetric?.consistency.mad != null ? `MAD ${econMetric.consistency.mad} rpo (${econMetric.consistency.consistencyChange.replace('_', ' ')})` : 'Insufficient spread sample',
      baselineShiftNote: econEvo?.shiftSummary ?? 'Needs >= 6 spells (>= 1.0 ov) for epoch comparison.',
      personalBestNote: bowlPb ? `${bowlPb.formattedValue} (${bowlPb.date})` : 'No bowling PB yet',
      limitations: econMetric?.limitations ?? ['Log >= 1.0 over bowling spells to build trajectory.'],
    },
    {
      dimension: 'fielding',
      label: 'Fielding Trajectory',
      startingPoint: fieldMetric ? `${fieldMetric.observationCount} logged match(es)` : 'No fielding logs yet',
      currentState: fieldMetric ? `Mean ${fieldMetric.baselineValue ?? '—'} dismissal contributions/match` : 'Pending records',
      trend: fieldMetric?.trend ?? 'insufficient_evidence',
      consistencyNote: fieldMetric ? `SD ${fieldMetric.consistency.stdDev ?? '—'}` : 'No spread available',
      baselineShiftNote: 'Tracks catches, run-outs, and stumpings per match.',
      personalBestNote: fieldMetric?.personalBestValue != null ? `Max ${fieldMetric.personalBestValue} contributions (${fieldMetric.personalBestDate})` : 'None recorded',
      limitations: ['Opportunity-level catching efficiency is unavailable without chances-offered data.'],
    },
    {
      dimension: 'cricket_training',
      label: 'Cricket Training Trajectory',
      startingPoint: `${params.trainingProfile.windowLabel}`,
      currentState: `${params.trainingProfile.cricketSkillSessions} cricket skill session(s), ${params.trainingProfile.cricketDurationMinutes} min`,
      trend: 'relatively_stable',
      consistencyNote: params.trainingProfile.consistencyNote,
      baselineShiftNote: params.trainingProfile.priorityEvolutionNote,
      personalBestNote: 'Training volume is descriptive (not a PB competition metric).',
      limitations: params.trainingProfile.limitations,
    },
    {
      dimension: 'physical_development',
      label: 'Physical Development Trajectory',
      startingPoint: paceMetric ? `Early running records from ${paceMetric.dateRange.start}` : `${params.trainingProfile.physicalSessions} recent physical session(s)`,
      currentState: paceMetric ? `Latest running pace ${paceMetric.currentValue} min/km` : `${params.trainingProfile.physicalDurationMinutes} min physical training`,
      trend: paceMetric?.trend ?? 'insufficient_evidence',
      consistencyNote: paceMetric?.consistency.mad != null ? `Pace MAD ${paceMetric.consistency.mad} min/km` : 'Needs >= 3 compatible runs',
      baselineShiftNote: 'Compatible running & gym modalities evaluated separately.',
      personalBestNote: pacePb ? `${pacePb.formattedValue} (${pacePb.date})` : 'No qualifying athletic PB yet',
      limitations: ['Body weight longitudinal history unavailable beyond single profile snapshot.'],
    },
    {
      dimension: 'recovery',
      label: 'Recovery Behaviour Trajectory',
      startingPoint: `${params.recoveryNutritionProfile.sleep.loggedNights} sleep night(s) logged`,
      currentState:
        params.recoveryNutritionProfile.sleep.meanDurationHours !== null
          ? `Mean sleep ${params.recoveryNutritionProfile.sleep.meanDurationHours}h (${params.recoveryNutritionProfile.sleep.loggingCompletenessPct}% days logged)`
          : 'No sleep logs in recent window',
      trend: params.recoveryNutritionProfile.sleep.trend,
      consistencyNote:
        params.recoveryNutritionProfile.sleep.bedtimeConsistencySdMinutes !== null
          ? `Bedtime SD ${params.recoveryNutritionProfile.sleep.bedtimeConsistencySdMinutes} min`
          : 'Bedtime consistency pending',
      baselineShiftNote: 'Recovery check-ins kept independent of sleep hours.',
      personalBestNote: 'Consistency metric only (no fabricated recovery readiness score).',
      limitations: params.recoveryNutritionProfile.limitations,
    },
    {
      dimension: 'nutrition',
      label: 'Nutrition Behaviour Trajectory',
      startingPoint: `${params.recoveryNutritionProfile.nutrition.loggedDays} day(s) logged`,
      currentState:
        params.recoveryNutritionProfile.nutrition.meanProteinG !== null
          ? `Mean recorded protein ${params.recoveryNutritionProfile.nutrition.meanProteinG}g/logged day`
          : 'No unambiguous nutrition days logged',
      trend: 'insufficient_evidence',
      consistencyNote: `${params.recoveryNutritionProfile.nutrition.loggingCompletenessPct}% day coverage (${params.recoveryNutritionProfile.nutrition.ambiguousDaysExcluded} ambiguous day(s) excluded).`,
      baselineShiftNote: 'Intake computed strictly on logged days.',
      personalBestNote: 'Logging consistency metric only.',
      limitations: params.recoveryNutritionProfile.limitations,
    },
    {
      dimension: 'goals',
      label: 'Goals Progression Trajectory',
      startingPoint: `${params.scoped.goals.length} total goal(s) created`,
      currentState: `${params.goalAlignment.filter((g) => g.goalStatus === 'active').length} active, ${params.goalAlignment.filter((g) => g.goalStatus === 'achieved').length} achieved`,
      trend: 'relatively_stable',
      consistencyNote: params.goalAlignment.map((g) => `${g.title}: ${g.alignmentStatus.replace('_', ' ')}`).slice(0, 2).join('; ') || 'No goals yet',
      baselineShiftNote: 'Metric outcome progress strictly separated from training attendance.',
      personalBestNote: `${params.goalAlignment.filter((g) => g.goalStatus === 'achieved').length} achieved goal milestone(s)`,
      limitations: ['Goal targets remain under explicit athlete control.'],
    },
  ];
}

export function computeLongitudinalAthleteState(
  input: LongitudinalSourceInput,
  options?: {
    timescale?: LongitudinalTimescaleId;
    reconstructionMode?: 'as_known_snapshot' | 'retrospective';
  }
): LongitudinalAthleteState {
  const scoped = scopeRecordsToEffectiveDate(input);
  const activeTimescale = options?.timescale ?? '90d';
  const watermark = computeLongitudinalWatermark(
    input.athleteId,
    input.dataClass,
    scoped.effectiveAt,
    scoped,
    input.athlete?.updatedAt ?? null
  );

  const roleEvolution = analyzeRoleEvolution(input.athlete, scoped);
  const timescales = computeMultiTimescaleWindows(scoped);
  const baselineEvolution = computeBaselineEvolution(scoped);
  const personalBests = extractPersonalBests(scoped, input.goalEvaluations);
  const { cricketMetrics, physicalMetrics, dominantContextLabel, activeContextsCount } =
    buildCricketAndPhysicalMetricSnapshots(scoped, personalBests);
  const phases = identifyDevelopmentPhases(scoped, input.phaseNotesByPhaseId);
  const { trainingProfile, recoveryNutritionProfile } = analyzeTrainingAndWellnessProfiles(
    scoped,
    30,
    roleEvolution.declared.developmentPriorities
  );
  const goalAlign = computeGoalAlignment(
    scoped,
    input.goalEvaluations,
    roleEvolution.declared.developmentPriorities
  );
  const { strengths, opportunities } = deriveStrengthsAndOpportunities({
    cricketMetrics,
    physicalMetrics,
    baselineEvolution,
    personalBests,
    goalAlignment: goalAlign.entries,
    trainingProfile,
    declaredPriorities: roleEvolution.declared.developmentPriorities,
  });

  const timeline = buildDevelopmentTimeline({
    athleteId: input.athleteId,
    scoped,
    athleteCreatedAt: input.athlete?.createdAt ?? null,
    athleteUpdatedAt: input.athlete?.updatedAt ?? null,
    personalBests,
    baselineEvolution,
    phases,
    roleEvolution,
  });

  const longitudinalEvidence = buildLongitudinalEvidence({
    athleteId: input.athleteId,
    scoped,
    baselineEvolution,
    cricketMetrics,
    trainingProfile,
    goalAlignment: goalAlign.entries,
    personalBests,
  });

  const coverageMatrix = buildModelCoverageMatrix(scoped, input.mlBundle ?? null);
  const trajectories = buildDimensionTrajectories({
    cricketMetrics,
    physicalMetrics,
    baselineEvolution,
    trainingProfile,
    recoveryNutritionProfile,
    personalBests,
    goalAlignment: goalAlign.entries,
    scoped,
  });

  const validatedMlEstimates = (input.mlBundle?.predictions ?? []).filter(
    (p) => !p.suppressed && p.eligibilityStatus === 'VALIDATED_FOR_LIMITED_USE'
  );
  const suppressedMlTargetsCount = (input.mlBundle?.predictions ?? []).length - validatedMlEstimates.length;

  const limitations: string[] = [
    'All dimensions remain strictly independent — ELEVN never computes a composite athlete rating or ability score.',
    'All observations and trends are non-causal and strictly bounded to records dated <= effectiveAt.',
  ];
  if (roleEvolution.incompatibleContextWarnings.length > 0) {
    limitations.push(...roleEvolution.incompatibleContextWarnings);
  }
  if (validatedMlEstimates.length === 0) {
    limitations.push(
      'Layer 3 ML predictions are currently suppressed (deterministic longitudinal baselines and trend estimates remain active).'
    );
  }

  return {
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    effectiveAt: scoped.effectiveAt,
    reconstructionMode: options?.reconstructionMode ?? 'retrospective',
    datasetWatermark: watermark,
    modelVersion: LONGITUDINAL_MODEL_VERSION,
    generatedAt: new Date().toISOString(),
    identity: {
      athleteName: input.athlete?.name?.trim() || 'Athlete',
      primarySport: input.athlete?.primarySport || 'Cricket',
      declaredContext: roleEvolution.declared,
      inferredParticipationContext: roleEvolution.inferredParticipationSummary,
      activeContextsCount,
      dominantCricketContextLabel: dominantContextLabel,
    },
    timescales,
    activeTimescale,
    cricketMetrics,
    physicalMetrics,
    baselineEvolution,
    developmentPhases: phases,
    roleEvolution,
    skillAndTrainingProfile: trainingProfile,
    recoveryAndNutritionProfile: recoveryNutritionProfile,
    goalsSummary: {
      activeCount: input.goalEvaluations.filter((g) => g.goalStatus === 'active').length,
      achievedCount: input.goalEvaluations.filter((g) => g.goalStatus === 'achieved').length,
      pausedCount: input.goalEvaluations.filter((g) => g.goalStatus === 'paused').length,
      abandonedCount: input.goalEvaluations.filter((g) => g.goalStatus === 'abandoned').length,
      evaluations: input.goalEvaluations,
      alignment: goalAlign.entries,
      priorityAlignmentOverview: goalAlign.overview,
    },
    intelligenceSummary: {
      validatedMlEstimates,
      suppressedMlTargetsCount,
      adequateRelationshipsCount: 0,
      savedInsightsCount: scoped.insights.length,
      activeRecommendationsCount: scoped.recommendations.filter(
        (r) => r.feedbackStatus === 'new' || r.feedbackStatus === 'accepted' || r.feedbackStatus === 'in_progress'
      ).length,
      completedRecommendationsCount: scoped.recommendations.filter((r) => r.feedbackStatus === 'completed').length,
      mlNote:
        validatedMlEstimates.length > 0
          ? `${validatedMlEstimates.length} validated Layer 3 ML estimate(s) included separately from historical observations.`
          : 'No Layer 3 ML model is validated for limited use on current data; deterministic longitudinal analytics govern cleanly.',
    },
    personalBests,
    strengths,
    developmentOpportunities: opportunities,
    trajectories,
    timeline,
    longitudinalEvidence,
    coverageMatrix,
    evidenceReferences: longitudinalEvidence.map((e) => e.id),
    limitations,
  };
}
