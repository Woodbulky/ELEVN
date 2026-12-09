import { REGISTRY_BY_ID } from './registry';
import type {
  AthleteDecisionContext,
  DevelopmentOpportunity,
  RecommendationMonitoringPlan,
} from './types';

function addDaysIso(dateStr: string, days: number): string {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dateStr;
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().split('T')[0];
}

function makeMonitoringPlan(
  defId: string,
  effectiveAt: string,
  baselineSnapshot: string | null,
  overridePrimary?: string
): RecommendationMonitoringPlan {
  const def = REGISTRY_BY_ID.get(defId);
  const tpl = def?.monitoringTemplate;
  const horizon = tpl?.reviewHorizonDays ?? 14;
  return {
    primaryMetric: overridePrimary ?? tpl?.primaryMetric ?? 'Tracked performance & consistency metric',
    processMetrics: tpl?.processMetrics ?? ['Consistent session & match logging'],
    outcomeMetrics: tpl?.outcomeMetrics ?? ['Personal baseline stability'],
    baselineSnapshot,
    reviewHorizonDays: horizon,
    reviewCriteria: tpl?.reviewCriteria ?? `Review after ${horizon} days.`,
    targetReviewDate: addDaysIso(effectiveAt, horizon),
  };
}

function findGoal(
  context: AthleteDecisionContext,
  keywords: string[],
  preferNeedsAttention = false
) {
  const candidates = context.activeGoals.filter(g => {
    const hay = `${g.title} ${g.category} ${g.targetMetric ?? ''}`.toLowerCase();
    return keywords.some(k => hay.includes(k));
  });
  if (candidates.length === 0) return null;
  if (preferNeedsAttention) {
    const flagged = candidates.find(c => c.progressStatus === 'needs_attention');
    if (flagged) return flagged;
  }
  return candidates[0];
}

export function detectDevelopmentOpportunities(
  context: AthleteDecisionContext
): DevelopmentOpportunity[] {
  const opportunities: DevelopmentOpportunity[] = [];
  const { athleteId, effectiveAt, recentPerformance, explicitConstraints } = context;

  // ── 1. Category H — Explicit Data Collection Opportunities ─────────────────
  if (recentPerformance.unratedSessionsCount >= 1) {
    const def = REGISTRY_BY_ID.get('H1_TRAINING_RPE_COMPLETENESS')!;
    opportunities.push({
      id: `opp|H1|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'H',
      categoryLabel: def.categoryLabel,
      topicKey: 'training_rpe_completeness',
      title: `Record RPE on ${recentPerformance.unratedSessionsCount} Unrated Training Session(s)`,
      metricId: 'training_rpe_coverage',
      contextLabel: 'Training Log Completeness',
      observation: `${recentPerformance.unratedSessionsCount} of ${recentPerformance.sessionCount} active training sessions have missing RPE (kept excluded rather than treated as 0 AU).`,
      interpretation:
        'Completing RPE unlocks accurate 7-day/28-day session load and workload-ratio comparisons without distorting intensity averages.',
      currentState: `${recentPerformance.unratedSessionsCount} unrated session(s)`,
      historicalReference: recentPerformance.load28dAU !== null ? `28d rated load: ${recentPerformance.load28dAU} AU` : null,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `${recentPerformance.sessionCount - recentPerformance.unratedSessionsCount}/${recentPerformance.sessionCount} sessions rated`
      ),
      relatedGoalId: null,
      relatedGoalTitle: null,
      evidenceItems: [
        {
          evidenceId: `ev|H1|${athleteId}`,
          method: 'Data quality completeness audit',
          summary: `${recentPerformance.unratedSessionsCount} sessions missing RPE out of ${recentPerformance.sessionCount}.`,
          provenance: 'data_quality_gap',
          sampleSize: recentPerformance.sessionCount,
          timeWindow: 'All active sessions',
          contextLabel: 'Training logs',
          confidence: 'high',
          sourceRecordIds: [],
        },
      ],
      confidence: 'high',
      confidenceScore: 92,
      provenance: 'data_quality_gap',
      isDataCollectionOpportunity: true,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  if (
    (recentPerformance.matchCount > 0 || recentPerformance.sessionCount > 0 || recentPerformance.sleepLoggedDays28d > 0) &&
    (recentPerformance.sleepLoggedDays28d < 7 || recentPerformance.sleepCompletenessPct < 50)
  ) {
    const def = REGISTRY_BY_ID.get('H2_RECOVERY_SLEEP_LOGGING')!;
    opportunities.push({
      id: `opp|H2|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'H',
      categoryLabel: def.categoryLabel,
      topicKey: 'sleep_logging_completeness',
      title: 'Expand Sleep Logging Coverage Before Evaluating Sleep Associations',
      metricId: 'sleep_completeness_pct',
      contextLabel: '28-Day Recovery Coverage',
      observation: `Only ${recentPerformance.sleepLoggedDays28d} sleep night(s) logged across the 28-day window (${recentPerformance.sleepCompletenessPct}% completeness).`,
      interpretation:
        'Missing sleep nights are never treated as zero sleep. Accumulating >= 7 consistent nights allows reliable personal sleep baselines and pre-match paired comparisons.',
      currentState: `${recentPerformance.sleepLoggedDays28d} nights logged (${recentPerformance.sleepCompletenessPct}%)`,
      historicalReference:
        recentPerformance.sleepAvgHours !== null ? `Logged mean: ${recentPerformance.sleepAvgHours}h` : null,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `${recentPerformance.sleepLoggedDays28d} sleep nights in 28d`
      ),
      relatedGoalId: findGoal(context, ['sleep', 'recovery'])?.id ?? null,
      relatedGoalTitle: findGoal(context, ['sleep', 'recovery'])?.title ?? null,
      evidenceItems: [
        {
          evidenceId: `ev|H2|${athleteId}`,
          method: 'Recovery domain coverage audit',
          summary: `${recentPerformance.sleepLoggedDays28d}/28 nights logged (${recentPerformance.sleepCompletenessPct}%).`,
          provenance: 'data_quality_gap',
          sampleSize: recentPerformance.sleepLoggedDays28d,
          timeWindow: '28 days',
          contextLabel: 'Sleep logs',
          confidence: 'high',
          sourceRecordIds: [],
        },
      ],
      confidence: 'high',
      confidenceScore: 88,
      provenance: 'data_quality_gap',
      isDataCollectionOpportunity: true,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  if (recentPerformance.matchesMissingContext >= 1) {
    const def = REGISTRY_BY_ID.get('H3_MATCH_CONTEXT_COMPLETENESS')!;
    opportunities.push({
      id: `opp|H3|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'H',
      categoryLabel: def.categoryLabel,
      topicKey: 'match_context_completeness',
      title: `Complete Match Context Metadata (${recentPerformance.matchesMissingContext} Match${recentPerformance.matchesMissingContext > 1 ? 'es' : ''})`,
      metricId: 'match_context_coverage',
      contextLabel: 'Match Context Metadata',
      observation: `${recentPerformance.matchesMissingContext} logged match(es) omit ball type, pitch surface, format, or ground/box setting.`,
      interpretation:
        'Separating leather ground cricket from turf or box formats prevents confounded batting and bowling comparisons.',
      currentState: `${recentPerformance.matchesMissingContext} match(es) missing context`,
      historicalReference: `${recentPerformance.matchCount} total active matches`,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `${recentPerformance.matchesMissingContext} unclassified match(es)`
      ),
      relatedGoalId: null,
      relatedGoalTitle: null,
      evidenceItems: [
        {
          evidenceId: `ev|H3|${athleteId}`,
          method: 'Match context metadata completeness audit',
          summary: `${recentPerformance.matchesMissingContext} match record(s) missing format/ball/pitch/environment.`,
          provenance: 'data_quality_gap',
          sampleSize: recentPerformance.matchCount,
          timeWindow: 'All active matches',
          contextLabel: 'Match Centre',
          confidence: 'high',
          sourceRecordIds: [],
        },
      ],
      confidence: 'high',
      confidenceScore: 85,
      provenance: 'data_quality_gap',
      isDataCollectionOpportunity: true,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  // ── 2. Category D — Constrained Return / Workload Distribution ───────────
  if (explicitConstraints.hasClinicianOrActivityRestriction || explicitConstraints.isReturningFromBreak) {
    const def = REGISTRY_BY_ID.get('D2_WORKLOAD_CONSTRAINED_RETURN')!;
    opportunities.push({
      id: `opp|D2|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'D',
      categoryLabel: def.categoryLabel,
      topicKey: 'constrained_activity_pacing',
      title: 'Align Activity Planning With Declared Restriction / Return Status',
      metricId: 'constraint_adherence_and_fatigue',
      contextLabel: explicitConstraints.trainingAvailability ?? 'Declared constraint active',
      observation: `Athlete profile currently flags "${explicitConstraints.trainingAvailability ?? 'activity limitation'}"${explicitConstraints.trainingLimitationNote ? ` (${explicitConstraints.trainingLimitationNote})` : ''}.`,
      interpretation:
        'Higher-load expansion targets are automatically held back so workload monitoring respects declared recovery/clinician boundaries.',
      currentState: explicitConstraints.trainingLimitationNote ?? explicitConstraints.trainingAvailability ?? 'Constrained phase',
      historicalReference: recentPerformance.load7dAU !== null ? `7d load: ${recentPerformance.load7dAU} AU` : null,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(def.id, effectiveAt, `7d load: ${recentPerformance.load7dAU ?? '—'} AU`),
      relatedGoalId: findGoal(context, ['recovery', 'fitness', 'consistency'])?.id ?? null,
      relatedGoalTitle: findGoal(context, ['recovery', 'fitness', 'consistency'])?.title ?? null,
      evidenceItems: [
        {
          evidenceId: `ev|D2|${athleteId}`,
          method: 'Athlete-declared constraint verification',
          summary: `Declared availability="${explicitConstraints.trainingAvailability ?? 'N/A'}" note="${explicitConstraints.trainingLimitationNote ?? 'None'}"`,
          provenance: 'athlete_declared',
          sampleSize: 1,
          timeWindow: 'Current profile',
          contextLabel: 'Profile constraints',
          confidence: 'high',
          sourceRecordIds: [`athletes:${athleteId}`],
        },
      ],
      confidence: 'high',
      confidenceScore: 90,
      provenance: 'athlete_declared',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  if (recentPerformance.acwr !== null && recentPerformance.acwr >= 1.3 && recentPerformance.sessionCount >= 4) {
    const def = REGISTRY_BY_ID.get('D1_WORKLOAD_DISTRIBUTION_REVIEW')!;
    opportunities.push({
      id: `opp|D1|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'D',
      categoryLabel: def.categoryLabel,
      topicKey: 'workload_distribution_spike',
      title: `Review Elevated 7d-to-28d Training Load Ratio (ACWR ${recentPerformance.acwr.toFixed(2)})`,
      metricId: 'training_load_acwr',
      contextLabel: 'Training Workload Balance',
      observation: `7-day load (${recentPerformance.load7dAU ?? '—'} AU) sits at ACWR ${recentPerformance.acwr.toFixed(2)} relative to your 28-day rolling baseline.`,
      interpretation:
        'A noticeable acute-to-chronic increase signals a shift in recent weekly workload; checking subjective fatigue and discussing spacing with a coach helps verify sustainability.',
      currentState: `ACWR ${recentPerformance.acwr.toFixed(2)} (${recentPerformance.load7dAU ?? '—'} AU in 7d)`,
      historicalReference: `28d total load: ${recentPerformance.load28dAU ?? '—'} AU`,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `ACWR ${recentPerformance.acwr.toFixed(2)}, 7d load ${recentPerformance.load7dAU ?? '—'} AU`
      ),
      relatedGoalId: findGoal(context, ['consistency', 'load', 'fitness', 'recovery'])?.id ?? null,
      relatedGoalTitle: findGoal(context, ['consistency', 'load', 'fitness', 'recovery'])?.title ?? null,
      evidenceItems: [
        {
          evidenceId: `ev|D1|${athleteId}`,
          method: 'EWMA / Rolling ACWR computation (unrated sessions excluded)',
          summary: `7d load ${recentPerformance.load7dAU} AU vs 28d total ${recentPerformance.load28dAU} AU (ACWR ${recentPerformance.acwr.toFixed(2)}).`,
          provenance: 'system_calculated',
          sampleSize: recentPerformance.sessionCount - recentPerformance.unratedSessionsCount,
          timeWindow: '7d vs 28d',
          contextLabel: 'Rated training sessions',
          confidence: recentPerformance.sessionCount >= 8 ? 'high' : 'moderate',
          sourceRecordIds: [],
        },
      ],
      confidence: recentPerformance.sessionCount >= 8 ? 'high' : 'moderate',
      confidenceScore: recentPerformance.sessionCount >= 8 ? 82 : 68,
      provenance: 'system_calculated',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  // ── 3. Category G — Active Goal Alignment & Stalled Progress ─────────────
  const flaggedGoals = context.activeGoals.filter(g => g.progressStatus === 'needs_attention');
  for (const goal of flaggedGoals.slice(0, 2)) {
    const def = REGISTRY_BY_ID.get('G1_GOAL_ALIGNMENT_REVIEW')!;
    opportunities.push({
      id: `opp|G1|${goal.id}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'G',
      categoryLabel: def.categoryLabel,
      topicKey: `goal_alignment_${goal.id.slice(0, 16)}`,
      title: `Review Goal Alignment: ${goal.title}`,
      metricId: goal.targetMetric ?? 'goal_progress',
      contextLabel: `Goal (${goal.category})`,
      observation: `Active goal "${goal.title}" currently evaluates as needs_attention (current: ${goal.currentValue ?? '—'}, target: ${goal.targetValue ?? '—'}).`,
      interpretation:
        'Recent logged evidence sits off-pace for this target or lacks supporting aligned sessions; reviewing the timeline or linked logs clarifies next steps without changing the goal automatically.',
      currentState: `Current ${goal.currentValue ?? '—'} vs Target ${goal.targetValue ?? '—'}`,
      historicalReference: goal.targetDate ? `Target date: ${goal.targetDate}` : null,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `Goal value: ${goal.currentValue ?? '—'} / target ${goal.targetValue ?? '—'}`,
        goal.targetMetric ?? undefined
      ),
      relatedGoalId: goal.id,
      relatedGoalTitle: goal.title,
      evidenceItems: [
        {
          evidenceId: `ev|G1|${goal.id}`,
          method: 'Goal evaluation monitor',
          summary: `Goal "${goal.title}" evaluated with progressStatus=${goal.progressStatus}.`,
          provenance: 'system_calculated',
          sampleSize: recentPerformance.matchCount + recentPerformance.sessionCount,
          timeWindow: 'Goal active window',
          contextLabel: goal.category,
          confidence: 'moderate',
          sourceRecordIds: [goal.id],
        },
      ],
      confidence: 'moderate',
      confidenceScore: 76,
      provenance: 'system_calculated',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  // ── 4. Category A — Batting & Bowling Performance & Supported Relationships
  const supportedBattingRel = context.supportedRelationships.find(
    r =>
      (r.eligibilityStatus === 'ROBUST_HISTORICAL_ASSOCIATION' ||
        r.eligibilityStatus === 'SUPPORTED_HISTORICAL_ASSOCIATION') &&
      /bat|runs|strike/i.test(`${r.hypothesisId} ${r.monitoringMetricId} ${r.observationSummary}`)
  );
  const battingOppText = context.longitudinalSummary.opportunityHighlights.find(h =>
    /bat|runs|strike/i.test(h)
  );
  const battingGoal = findGoal(context, ['bat', 'runs', 'strike', 'boundary'], true);

  if (
    recentPerformance.inningsCount >= 4 &&
    (supportedBattingRel || battingOppText || (battingGoal && battingGoal.progressStatus === 'needs_attention'))
  ) {
    const def = REGISTRY_BY_ID.get('A1_BATTING_CONTEXT_REVIEW')!;
    const obsText = supportedBattingRel
      ? supportedBattingRel.observationSummary
      : battingOppText ?? `Across ${recentPerformance.inningsCount} innings, batting avg is ${recentPerformance.battingAvg ?? '—'} at SR ${recentPerformance.battingStrikeRate ?? '—'}.`;
    opportunities.push({
      id: `opp|A1|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'A',
      categoryLabel: def.categoryLabel,
      topicKey: 'batting_context_performance',
      title: 'Review Comparable Batting Performance & Preparation Factors',
      metricId: 'batting_strike_rate_and_avg',
      contextLabel: supportedBattingRel?.contextLabel ?? context.primaryFormats[0] ?? 'Comparable innings',
      observation: obsText,
      interpretation: supportedBattingRel
        ? `${supportedBattingRel.nonCausationRequiredNote} Checking whether recent dismissals or tempo match your practice context helps guide structured review.`
        : 'Comparing recent batting outcomes within matching format/ball contexts avoids overreacting to natural cricket variance.',
      currentState: `Avg ${recentPerformance.battingAvg ?? '—'} · SR ${recentPerformance.battingStrikeRate ?? '—'} (${recentPerformance.inningsCount} inns)`,
      historicalReference: context.longitudinalSummary.battingTrendLabel
        ? `Longitudinal trend: ${context.longitudinalSummary.battingTrendLabel}`
        : null,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `Avg ${recentPerformance.battingAvg ?? '—'} · SR ${recentPerformance.battingStrikeRate ?? '—'}`
      ),
      relatedGoalId: supportedBattingRel?.alignedGoalId ?? battingGoal?.id ?? null,
      relatedGoalTitle: battingGoal?.title ?? null,
      evidenceItems: [
        {
          evidenceId: supportedBattingRel?.evidenceId ?? `ev|A1|${athleteId}`,
          method: supportedBattingRel ? 'Contextual performance relationship' : 'Longitudinal batting comparison',
          summary: obsText,
          provenance: supportedBattingRel ? 'statistical_association' : 'system_calculated',
          sampleSize: recentPerformance.inningsCount,
          timeWindow: 'Comparable historical innings',
          contextLabel: supportedBattingRel?.contextLabel ?? 'Batting context',
          confidence: supportedBattingRel?.evidenceConfidence === 'high' ? 'high' : 'moderate',
          sourceRecordIds: [],
        },
      ],
      confidence: supportedBattingRel?.evidenceConfidence === 'high' ? 'high' : 'moderate',
      confidenceScore: supportedBattingRel?.evidenceConfidence === 'high' ? 80 : 68,
      provenance: supportedBattingRel ? 'statistical_association' : 'system_calculated',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: [...def.limitations, ...(supportedBattingRel?.limitations ?? [])].slice(0, 3),
      detectedAt: effectiveAt,
    });
  }

  const bowlingOppText = context.longitudinalSummary.opportunityHighlights.find(h =>
    /bowl|economy|wicket/i.test(h)
  );
  const bowlingGoal = findGoal(context, ['bowl', 'economy', 'wicket'], true);
  if (
    recentPerformance.bowlingOvers >= 4 &&
    (bowlingOppText || bowlingGoal?.progressStatus === 'needs_attention' || context.roleTransitionDetected)
  ) {
    const def = REGISTRY_BY_ID.get('A2_BOWLING_CONSISTENCY_REVIEW')!;
    opportunities.push({
      id: `opp|A2|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'A',
      categoryLabel: def.categoryLabel,
      topicKey: 'bowling_consistency_review',
      title: 'Review Comparable Bowling Economy & Spell Consistency',
      metricId: 'bowling_economy',
      contextLabel: context.bowlingStyle ?? 'Bowling context',
      observation:
        bowlingOppText ??
        `Across ${recentPerformance.bowlingOvers} overs logged, economy sits at ${recentPerformance.bowlingEconomy ?? '—'} with ${recentPerformance.bowlingWickets} wickets.`,
      interpretation:
        'Evaluating spell consistency within the same bowling style and pitch context helps clarify whether economy shifts reflect conditions or rhythm.',
      currentState: `Econ ${recentPerformance.bowlingEconomy ?? '—'} across ${recentPerformance.bowlingOvers} ov`,
      historicalReference: context.longitudinalSummary.bowlingTrendLabel
        ? `Bowling trend: ${context.longitudinalSummary.bowlingTrendLabel}`
        : null,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `Economy ${recentPerformance.bowlingEconomy ?? '—'} (${recentPerformance.bowlingOvers} ov)`
      ),
      relatedGoalId: bowlingGoal?.id ?? null,
      relatedGoalTitle: bowlingGoal?.title ?? null,
      evidenceItems: [
        {
          evidenceId: `ev|A2|${athleteId}`,
          method: 'Context-isolated bowling spell audit',
          summary: `Economy ${recentPerformance.bowlingEconomy ?? '—'} across ${recentPerformance.bowlingOvers} overs.`,
          provenance: 'system_calculated',
          sampleSize: Math.max(1, Math.round(recentPerformance.bowlingOvers / 2)),
          timeWindow: 'Active comparable bowling spells',
          contextLabel: context.bowlingStyle ?? 'Bowling spells',
          confidence: 'moderate',
          sourceRecordIds: [],
        },
      ],
      confidence: 'moderate',
      confidenceScore: 67,
      provenance: 'system_calculated',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: context.roleTransitionDetected,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  // ── 5. Category A/ML — Strict Validated ML Only (+ Experimental Guardrail) ─
  for (const mlPred of context.validatedModelOutputs) {
    const def = REGISTRY_BY_ID.get('EXP1_VALIDATED_ML_HORIZON_NOTE')!;
    opportunities.push({
      id: `opp|ML|${mlPred.targetId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'A',
      categoryLabel: def.categoryLabel,
      topicKey: `ml_validated_${mlPred.targetId}`,
      title: `Validated Expectation Context: ${mlPred.targetLabel}`,
      metricId: mlPred.targetId,
      contextLabel: mlPred.contextLabel,
      observation: `Validated out-of-sample model (${mlPred.selectedAlgorithmLabel}) indicates expected next range ${mlPred.estimatedRangeLow ?? '—'}–${mlPred.estimatedRangeHigh ?? '—'} ${mlPred.unit} vs point estimate ${mlPred.estimatedValue ?? '—'} ${mlPred.unit}.`,
      interpretation:
        'Shown only because chronological evaluation beat personal baselines; use this historical range to frame realistic preparation expectations without treating it as a guarantee.',
      currentState: `Estimate ${mlPred.estimatedValue ?? '—'} ${mlPred.unit}`,
      historicalReference: mlPred.baselineReferenceValue !== null ? `Baseline ${mlPred.baselineReferenceValue} ${mlPred.unit}` : null,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `Estimate ${mlPred.estimatedValue ?? '—'} ${mlPred.unit}`,
        mlPred.targetLabel
      ),
      relatedGoalId: null,
      relatedGoalTitle: null,
      evidenceItems: [
        {
          evidenceId: `ev|ML|${mlPred.targetId}`,
          method: `${mlPred.selectedAlgorithmLabel} (${mlPred.eligibilityStatus})`,
          summary: mlPred.explainabilitySummary,
          provenance: 'validated_model_estimate',
          sampleSize: null,
          timeWindow: 'Chronological walk-forward validation',
          contextLabel: mlPred.contextLabel,
          confidence: 'moderate',
          sourceRecordIds: [],
        },
      ],
      confidence: 'moderate',
      confidenceScore: 74,
      provenance: 'validated_model_estimate',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: [...def.limitations, ...mlPred.limitations].slice(0, 3),
      detectedAt: effectiveAt,
    });
  }

  // Expose withheld experimental ML summary strictly as EXPERIMENTAL so tests/UI see gating explicitly
  if (
    context.validatedModelOutputs.length === 0 &&
    context.blockedExperimentalModels.some(m => m.eligibilityStatus === 'EXPERIMENTAL_MODEL')
  ) {
    const exp = context.blockedExperimentalModels.find(m => m.eligibilityStatus === 'EXPERIMENTAL_MODEL')!;
    const def = REGISTRY_BY_ID.get('EXP1_VALIDATED_ML_HORIZON_NOTE')!;
    opportunities.push({
      id: `opp|EXP_ML|${exp.targetId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'A',
      categoryLabel: def.categoryLabel,
      topicKey: `experimental_ml_${exp.targetId}`,
      title: `Experimental ML Model Withheld (${exp.targetId})`,
      metricId: exp.targetId,
      contextLabel: 'Experimental ML Gate',
      observation: `Candidate ML model for ${exp.targetId} is classified as EXPERIMENTAL_MODEL and has not outperformed baseline rules out-of-sample.`,
      interpretation:
        'Withheld from active athlete priority guidance until additional chronological observations establish validated improvement over simpler baselines.',
      currentState: exp.eligibilityStatus,
      historicalReference: null,
      suggestedAction: 'Continue using deterministic baselines until chronological evaluation approves the model.',
      alternativeActions: [],
      monitoringPlan: makeMonitoringPlan(def.id, effectiveAt, exp.eligibilityStatus),
      relatedGoalId: null,
      relatedGoalTitle: null,
      evidenceItems: [
        {
          evidenceId: `ev|EXP|${exp.targetId}`,
          method: 'Prompt 41 Eligibility Gate',
          summary: exp.reason,
          provenance: 'validated_model_estimate',
          sampleSize: null,
          timeWindow: 'Evaluation gate',
          contextLabel: 'Experimental only',
          confidence: 'low',
          sourceRecordIds: [],
        },
      ],
      confidence: 'low',
      confidenceScore: 30,
      provenance: 'validated_model_estimate',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: true,
      isExperimentalSource: true,
      limitations: ['Experimental models are never promoted as athlete-facing actionable guidance.'],
      detectedAt: effectiveAt,
    });
  }

  // ── 6. Category E — Sleep & Recovery Consistency ─────────────────────────
  const supportedSleepRel = context.supportedRelationships.find(
    r =>
      (r.eligibilityStatus === 'ROBUST_HISTORICAL_ASSOCIATION' ||
        r.eligibilityStatus === 'SUPPORTED_HISTORICAL_ASSOCIATION') &&
      /sleep|recovery|fatigue/i.test(`${r.hypothesisId} ${r.monitoringMetricId} ${r.observationSummary}`)
  );
  if (
    recentPerformance.sleepLoggedDays28d >= 5 &&
    ((recentPerformance.sleepAvgHours !== null && recentPerformance.sleepAvgHours < 6.8) ||
      (recentPerformance.sleepStdDevHours !== null && recentPerformance.sleepStdDevHours >= 1.1) ||
      Boolean(supportedSleepRel))
  ) {
    const def = REGISTRY_BY_ID.get('E1_SLEEP_CONSISTENCY_MONITORING')!;
    opportunities.push({
      id: `opp|E1|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'E',
      categoryLabel: def.categoryLabel,
      topicKey: 'sleep_consistency_monitoring',
      title: 'Monitor Sleep Duration & Pre-Match Schedule Consistency',
      metricId: 'sleep_duration_and_variability',
      contextLabel: 'Recovery Tracking',
      observation: supportedSleepRel
        ? supportedSleepRel.observationSummary
        : `28-day sleep average sits at ${recentPerformance.sleepAvgHours ?? '—'}h (SD ${recentPerformance.sleepStdDevHours ?? '—'}h across ${recentPerformance.sleepLoggedDays28d} logged nights).`,
      interpretation:
        'Tracking pre-match sleep timing and morning recovery check-ins clarifies observational patterns without implying medical causation.',
      currentState: `Avg ${recentPerformance.sleepAvgHours ?? '—'}h · SD ${recentPerformance.sleepStdDevHours ?? '—'}h`,
      historicalReference: `${recentPerformance.sleepLoggedDays28d} logged nights (28d)`,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `Avg ${recentPerformance.sleepAvgHours ?? '—'}h (SD ${recentPerformance.sleepStdDevHours ?? '—'}h)`
      ),
      relatedGoalId: findGoal(context, ['sleep', 'recovery'])?.id ?? null,
      relatedGoalTitle: findGoal(context, ['sleep', 'recovery'])?.title ?? null,
      evidenceItems: [
        {
          evidenceId: supportedSleepRel?.evidenceId ?? `ev|E1|${athleteId}`,
          method: supportedSleepRel ? 'Contextual sleep association' : 'Sleep longitudinal distribution',
          summary: supportedSleepRel?.observationSummary ?? `${recentPerformance.sleepLoggedDays28d} sleep nights averaged ${recentPerformance.sleepAvgHours}h.`,
          provenance: supportedSleepRel ? 'statistical_association' : 'directly_measured',
          sampleSize: recentPerformance.sleepLoggedDays28d,
          timeWindow: '28 days',
          contextLabel: 'Sleep logs',
          confidence: supportedSleepRel?.evidenceConfidence === 'high' ? 'high' : 'moderate',
          sourceRecordIds: [],
        },
      ],
      confidence: supportedSleepRel?.evidenceConfidence === 'high' ? 'high' : 'moderate',
      confidenceScore: supportedSleepRel ? 76 : 64,
      provenance: supportedSleepRel ? 'statistical_association' : 'directly_measured',
      isDataCollectionOpportunity: false,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  // ── 7. Category B — Skill Training Allocation vs Priority / Goal ─────────
  const skillGoal = findGoal(context, ['batting', 'bowling', 'fielding', 'skill', 'net']);
  const skillOppHighlight = context.longitudinalSummary.opportunityHighlights.find(h =>
    /allocation|frequency|session|priority|skill/i.test(h)
  );
  if ((skillGoal || context.developmentPriorities.length > 0) && (skillOppHighlight || recentPerformance.sessionCount >= 3)) {
    if (skillOppHighlight) {
      const def = REGISTRY_BY_ID.get('B1_SKILL_TRAINING_ALLOCATION')!;
      opportunities.push({
        id: `opp|B1|${athleteId}`,
        athleteId,
        definitionId: def.id,
        categoryCode: 'B',
        categoryLabel: def.categoryLabel,
        topicKey: 'skill_training_allocation',
        title: 'Review Skill Training Allocation Against Stated Priorities',
        metricId: 'cricket_skill_share_pct',
        contextLabel: context.developmentPriorities[0] ?? skillGoal?.category ?? 'Skill focus',
        observation: skillOppHighlight,
        interpretation:
          'Comparing recent cricket practice share with your active goals clarifies whether existing sessions match what you prioritized.',
        currentState: `${recentPerformance.sessionCount} active sessions tracked`,
        historicalReference: context.developmentPriorities.join(', ') || null,
        suggestedAction: def.defaultCandidateAction,
        alternativeActions: def.alternativeActions,
        monitoringPlan: makeMonitoringPlan(def.id, effectiveAt, `${recentPerformance.sessionCount} sessions tracked`),
        relatedGoalId: skillGoal?.id ?? null,
        relatedGoalTitle: skillGoal?.title ?? null,
        evidenceItems: [
          {
            evidenceId: `ev|B1|${athleteId}`,
            method: 'Training priority alignment audit',
            summary: skillOppHighlight,
            provenance: 'system_calculated',
            sampleSize: recentPerformance.sessionCount,
            timeWindow: '28 days',
            contextLabel: 'Skill distribution',
            confidence: 'moderate',
            sourceRecordIds: [],
          },
        ],
        confidence: 'moderate',
        confidenceScore: 66,
        provenance: 'system_calculated',
        isDataCollectionOpportunity: false,
        isExploratoryOnly: false,
        isExperimentalSource: false,
        limitations: def.limitations,
        detectedAt: effectiveAt,
      });
    }
  }

  // ── 8. Category F — Nutrition Logging Completeness ───────────────────────
  if (
    recentPerformance.nutritionLoggedDays28d >= 1 &&
    recentPerformance.nutritionCompletenessPct < 60
  ) {
    const def = REGISTRY_BY_ID.get('F1_NUTRITION_LOGGING_CONSISTENCY')!;
    opportunities.push({
      id: `opp|F1|${athleteId}`,
      athleteId,
      definitionId: def.id,
      categoryCode: 'F',
      categoryLabel: def.categoryLabel,
      topicKey: 'nutrition_logging_consistency',
      title: 'Clarify Nutrition Coverage Across Training & Match Days',
      metricId: 'nutrition_completeness_pct',
      contextLabel: 'Nutrition Log Completeness',
      observation: `Nutrition entries cover ${recentPerformance.nutritionCompletenessPct}% (${recentPerformance.nutritionLoggedDays28d} day(s) in 28d).`,
      interpretation:
        'Unlogged days reflect missing entries rather than confirmed low intake; targeting consistent entries on match and heavy training days stabilizes nutritional averages.',
      currentState: `${recentPerformance.nutritionCompletenessPct}% completeness`,
      historicalReference: `${recentPerformance.nutritionLoggedDays28d} logged day(s) in 28d`,
      suggestedAction: def.defaultCandidateAction,
      alternativeActions: def.alternativeActions,
      monitoringPlan: makeMonitoringPlan(
        def.id,
        effectiveAt,
        `${recentPerformance.nutritionCompletenessPct}% (${recentPerformance.nutritionLoggedDays28d}d)`
      ),
      relatedGoalId: findGoal(context, ['nutrition', 'protein', 'hydration', 'calorie'])?.id ?? null,
      relatedGoalTitle: findGoal(context, ['nutrition', 'protein', 'hydration', 'calorie'])?.title ?? null,
      evidenceItems: [
        {
          evidenceId: `ev|F1|${athleteId}`,
          method: 'Nutrition completeness & ambiguity check',
          summary: `${recentPerformance.nutritionLoggedDays28d}/28 days logged (${recentPerformance.nutritionCompletenessPct}%).`,
          provenance: 'data_quality_gap',
          sampleSize: recentPerformance.nutritionLoggedDays28d,
          timeWindow: '28 days',
          contextLabel: 'Nutrition logs',
          confidence: 'moderate',
          sourceRecordIds: [],
        },
      ],
      confidence: 'moderate',
      confidenceScore: 62,
      provenance: 'data_quality_gap',
      isDataCollectionOpportunity: true,
      isExploratoryOnly: false,
      isExperimentalSource: false,
      limitations: def.limitations,
      detectedAt: effectiveAt,
    });
  }

  return opportunities;
}
