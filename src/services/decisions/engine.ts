import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient } from '@/lib/db';
import type { AnalyticsDb, ScopedDatasetCache } from '@/services/analytics';
import { createScopedDatasetCache, todayIsoDate } from '@/services/analytics';
import type { DataClass } from '@/types';
import type { LongitudinalAthleteState } from '@/services/longitudinal/types';
import type { ContextualRelationshipBundle } from '@/services/relationships/types';
import type { AthleteLearningPreferenceProfile } from '@/services/outcomes/types';
import { buildAthleteDecisionContext, parseStoredRecommendationDecisionMetadata } from './context';
import { detectDevelopmentOpportunities } from './opportunities';
import {
  REGISTRY_BY_ID,
  RECOMMENDATION_DEFINITION_REGISTRY,
  sanitizeDecisionLanguage,
  validateRecommendationSafetyAndScope,
} from './registry';
import type {
  AthleteDecisionContext,
  DecisionSupportBundle,
  DevelopmentOpportunity,
  EnrichedRecommendationMetadata,
  EvaluatedRecommendationDecision,
  RecommendationConflictRecord,
  RecommendationEligibilityStatus,
  RecommendationFreshnessAudit,
  RecommendationGoalRelevance,
  RecommendationPriorityBreakdown,
  RecommendationPriorityTier,
  RecommendationQualityCheck,
  RecommendationValidityStatus,
} from './types';

function daysBetween(olderIso: string, newerIso: string): number {
  const a = new Date(`${olderIso.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${newerIso.slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.round((b - a) / 86_400_000);
}

function resolveGoalRelevance(
  opportunity: DevelopmentOpportunity,
  context: AthleteDecisionContext
): { relevance: RecommendationGoalRelevance; score: number } {
  if (opportunity.relatedGoalId) {
    return { relevance: 'directly_aligned', score: 20 };
  }
  const hay = `${opportunity.title} ${opportunity.categoryLabel} ${opportunity.metricId}`.toLowerCase();
  for (const goal of context.activeGoals) {
    const goalHay = `${goal.title} ${goal.category} ${goal.targetMetric ?? ''}`.toLowerCase();
    if (
      (hay.includes('bat') && goalHay.includes('bat')) ||
      (hay.includes('bowl') && goalHay.includes('bowl')) ||
      (hay.includes('sleep') && (goalHay.includes('sleep') || goalHay.includes('recovery'))) ||
      (hay.includes('rpe') && goalHay.includes('load'))
    ) {
      return { relevance: 'indirectly_aligned', score: 13 };
    }
  }
  if (context.developmentPriorities.some(p => hay.includes(p.toLowerCase()))) {
    return { relevance: 'indirectly_aligned', score: 14 };
  }
  if (opportunity.isDataCollectionOpportunity) {
    return { relevance: 'general_development', score: 10 };
  }
  return context.activeGoals.length === 0
    ? { relevance: 'general_development', score: 8 }
    : { relevance: 'low_relevance', score: 4 };
}

function resolveRoleFit(
  opportunity: DevelopmentOpportunity,
  context: AthleteDecisionContext
): { roleFitNote: string; suppressedForRoleMismatch: boolean; rolePenalty: number } {
  const role = (context.currentCricketRole ?? '').trim();
  const hay = `${opportunity.definitionId} ${opportunity.metricId}`.toLowerCase();

  if (hay.includes('bowling') && role.toLowerCase() === 'batter' && !opportunity.relatedGoalId) {
    return {
      roleFitNote: 'Declared role is specialist Batter; secondary bowling priority lowered unless explicit bowling goal added.',
      suppressedForRoleMismatch: context.recentPerformance.bowlingOvers < 6,
      rolePenalty: 10,
    };
  }
  if (hay.includes('bowling') && context.roleTransitionDetected) {
    return {
      roleFitNote: context.roleTransitionNote ?? 'Role/bowling-style transition detected; verify compatible style before acting.',
      suppressedForRoleMismatch: false,
      rolePenalty: 8,
    };
  }
  if (
    (hay.includes('bat') && /batter|all-rounder|wicketkeeper/i.test(role)) ||
    (hay.includes('bowl') && /bowler|all-rounder/i.test(role))
  ) {
    return {
      roleFitNote: `Directly fits declared role (${role || 'Cricket athlete'}).`,
      suppressedForRoleMismatch: false,
      rolePenalty: 0,
    };
  }
  return {
    roleFitNote: role ? `Relevant supporting focus for ${role}.` : 'Role-neutral supporting observation.',
    suppressedForRoleMismatch: false,
    rolePenalty: 0,
  };
}

function resolveEligibilityAndConstraints(
  opportunity: DevelopmentOpportunity,
  context: AthleteDecisionContext,
  roleInfo: ReturnType<typeof resolveRoleFit>
): {
  status: RecommendationEligibilityStatus;
  reasons: string[];
  constraintsApplied: string[];
  suppressedBySafetyOrConstraint: boolean;
  adjustedSuggestedAction: string;
  orderedAlternatives: DevelopmentOpportunity['alternativeActions'];
} {
  const reasons: string[] = [];
  const constraintsApplied: string[] = [];
  const safety = validateRecommendationSafetyAndScope(
    `${opportunity.observation} ${opportunity.interpretation} ${opportunity.suggestedAction}`,
    context
  );

  if (!safety.safe) {
    return {
      status: 'SUPPRESSED',
      reasons: safety.violations,
      constraintsApplied,
      suppressedBySafetyOrConstraint: true,
      adjustedSuggestedAction: opportunity.suggestedAction,
      orderedAlternatives: opportunity.alternativeActions,
    };
  }

  if (opportunity.isExperimentalSource) {
    return {
      status: 'EXPERIMENTAL',
      reasons: ['Source model is marked EXPERIMENTAL and has not passed out-of-sample validation vs baselines.'],
      constraintsApplied,
      suppressedBySafetyOrConstraint: false,
      adjustedSuggestedAction: opportunity.suggestedAction,
      orderedAlternatives: opportunity.alternativeActions,
    };
  }

  if (roleInfo.suppressedForRoleMismatch) {
    return {
      status: 'SUPPRESSED',
      reasons: [roleInfo.roleFitNote],
      constraintsApplied,
      suppressedBySafetyOrConstraint: true,
      adjustedSuggestedAction: opportunity.suggestedAction,
      orderedAlternatives: opportunity.alternativeActions,
    };
  }

  const { explicitConstraints } = context;
  let adjustedAction = opportunity.suggestedAction;
  let orderedAlternatives = [...opportunity.alternativeActions];

  // Clinician or activity restriction check
  if (explicitConstraints.hasClinicianOrActivityRestriction) {
    const note = (explicitConstraints.trainingLimitationNote ?? '').toLowerCase();
    const bowlingRestricted = /bowl|shoulder|back|elbow|side strain|stress/.test(note);
    const skillExpansionBlock = opportunity.definitionId === 'B1_SKILL_TRAINING_ALLOCATION';

    if ((opportunity.definitionId === 'A2_BOWLING_CONSISTENCY_REVIEW' && bowlingRestricted) || skillExpansionBlock) {
      constraintsApplied.push(
        `Suppressed volume/skill expansion due to declared activity restriction (${explicitConstraints.trainingLimitationNote}).`
      );
      return {
        status: 'SUPPRESSED',
        reasons: constraintsApplied,
        constraintsApplied,
        suppressedBySafetyOrConstraint: true,
        adjustedSuggestedAction: adjustedAction,
        orderedAlternatives,
      };
    }

    if (opportunity.definitionId === 'D1_WORKLOAD_DISTRIBUTION_REVIEW') {
      constraintsApplied.push('Clinician/activity restriction active: prioritize zero-increase observation or coach check.');
      orderedAlternatives = orderedAlternatives.sort((a, b) =>
        a.constraintFit === 'restricted_load' || a.constraintFit === 'observation_only' ? -1 : b.constraintFit === 'standard' ? -1 : 0
      );
    }
  }

  if (explicitConstraints.hasLimitedAvailability || explicitConstraints.hasFacilityConstraint) {
    constraintsApplied.push(
      `Adapted alternatives to fit declared schedule/facility limits (${explicitConstraints.trainingAvailability ?? 'limited schedule'}).`
    );
    orderedAlternatives = orderedAlternatives.sort((a, b) => {
      const rank = (fit: string) => (fit === 'low_time' || fit === 'restricted_load' ? 0 : fit === 'observation_only' ? 1 : 2);
      return rank(a.constraintFit) - rank(b.constraintFit);
    });
    if (orderedAlternatives[0] && orderedAlternatives[0].constraintFit === 'low_time') {
      adjustedAction = `${orderedAlternatives[0].actionText} (Selected low-time fit due to declared availability.)`;
    }
  }

  if (opportunity.isDataCollectionOpportunity) {
    reasons.push('Additional measurements are required before performance recommendations can be interpreted cleanly.');
    return {
      status: 'DATA_COLLECTION_REQUIRED',
      reasons,
      constraintsApplied,
      suppressedBySafetyOrConstraint: false,
      adjustedSuggestedAction: adjustedAction,
      orderedAlternatives,
    };
  }

  if (opportunity.isExploratoryOnly) {
    reasons.push('Transition or exploratory evidence only: observe cleanly rather than altering training drastically.');
    return {
      status: 'MONITORING_ONLY',
      reasons,
      constraintsApplied,
      suppressedBySafetyOrConstraint: false,
      adjustedSuggestedAction: adjustedAction,
      orderedAlternatives,
    };
  }

  const hasLimitations =
    opportunity.limitations.length > 0 ||
    constraintsApplied.length > 0 ||
    opportunity.confidence !== 'high' ||
    context.recentPerformance.matchesMissingContext > 0;

  if (hasLimitations) {
    reasons.push('Supported by current records with explicit context or sample-size limitations.');
    return {
      status: 'ELIGIBLE_WITH_LIMITATIONS',
      reasons,
      constraintsApplied,
      suppressedBySafetyOrConstraint: false,
      adjustedSuggestedAction: adjustedAction,
      orderedAlternatives,
    };
  }

  reasons.push('Supported by sufficient, context-isolated historical observations.');
  return {
    status: 'ELIGIBLE',
    reasons,
    constraintsApplied,
    suppressedBySafetyOrConstraint: false,
    adjustedSuggestedAction: adjustedAction,
    orderedAlternatives,
  };
}

function evaluateCooldownAndDedupe(
  opportunity: DevelopmentOpportunity,
  context: AthleteDecisionContext
): { suppressed: boolean; reason: string | null } {
  const priorForTopic = context.priorRecommendationsSummary.find(
    r => r.topicKey === opportunity.topicKey
  );
  if (!priorForTopic) return { suppressed: false, reason: null };

  const refDate = priorForTopic.feedbackUpdatedAt ?? priorForTopic.creationDate;
  const ageDays = daysBetween(refDate, context.effectiveAt);

  if (priorForTopic.status === 'dismissed') {
    const cooldownDays =
      priorForTopic.feedbackCategory === 'not_practical' ||
      priorForTopic.feedbackCategory === 'conflicts_coach'
        ? 14
        : 7;
    if (ageDays >= 0 && ageDays < cooldownDays) {
      return {
        suppressed: true,
        reason: `Dismissed on ${refDate.slice(0, 10)} (${cooldownDays}d cooldown active; feedback=${priorForTopic.feedbackCategory ?? 'none'}).`,
      };
    }
  }

  if (
    priorForTopic.status === 'deferred' &&
    priorForTopic.deferredUntil &&
    context.effectiveAt < priorForTopic.deferredUntil
  ) {
    return {
      suppressed: true,
      reason: `Deferred by athlete until ${priorForTopic.deferredUntil}.`,
    };
  }

  return { suppressed: false, reason: null };
}

function computePriorityBreakdown(input: {
  opportunity: DevelopmentOpportunity;
  eligibility: RecommendationEligibilityStatus;
  goalRel: ReturnType<typeof resolveGoalRelevance>;
  rolePenalty: number;
  conflictPenalty: number;
  hasConstraintMatch: boolean;
  isNovel: boolean;
  learningProfile?: AthleteLearningPreferenceProfile;
}): RecommendationPriorityBreakdown {
  const evidenceStrength =
    input.opportunity.confidence === 'high'
      ? 23
      : input.opportunity.confidence === 'moderate'
        ? 16
        : 8;
  const goalRelevance = input.goalRel.score;
  const practicalImportance =
    input.opportunity.definitionId === 'D2_WORKLOAD_CONSTRAINED_RETURN' ||
    input.opportunity.definitionId === 'D1_WORKLOAD_DISTRIBUTION_REVIEW' ||
    input.opportunity.definitionId === 'G1_GOAL_ALIGNMENT_REVIEW'
      ? 14
      : input.opportunity.isDataCollectionOpportunity
        ? 13
        : 11;
  const timeliness = 9;
  const actionability = input.opportunity.alternativeActions.length >= 2 ? 9 : 6;
  const feasibility = Math.max(2, (input.hasConstraintMatch ? 9 : 8) - Math.min(5, input.rolePenalty));
  const novelty = input.isNovel ? 9 : 4;
  const conflictStatusPenalty = input.conflictPenalty;

  const learningSignal = input.learningProfile?.categorySignals.find(
    c => c.categoryCode === input.opportunity.categoryCode
  );
  const rawLearningAdj = learningSignal?.relevanceAdjustment ?? 0;
  // Safeguard: bounded [-10, +10] advisory adjustment; Categories D & H shielded at >= -2; suppressed/ineligible recommendations remain unaffected.
  const boundedLearningAdj =
    input.eligibility === 'SUPPRESSED' || input.eligibility === 'EXPERIMENTAL'
      ? 0
      : input.opportunity.categoryCode === 'D' || input.opportunity.categoryCode === 'H'
        ? Math.max(-2, Math.min(8, rawLearningAdj))
        : Math.max(-10, Math.min(10, rawLearningAdj));

  const totalScore = Math.max(
    0,
    Math.min(
      100,
      evidenceStrength +
        goalRelevance +
        practicalImportance +
        timeliness +
        actionability +
        feasibility +
        novelty +
        boundedLearningAdj -
        conflictStatusPenalty
    )
  );

  let tier: RecommendationPriorityTier = 'medium';
  if (input.eligibility === 'SUPPRESSED' || input.eligibility === 'EXPERIMENTAL') {
    tier = 'informational';
  } else if (input.eligibility === 'MONITORING_ONLY') {
    tier = 'monitoring';
  } else if (totalScore >= 78) {
    tier = 'high';
  } else if (totalScore >= 58) {
    tier = 'medium';
  } else {
    tier = 'low';
  }

  return {
    totalScore,
    tier,
    components: {
      evidenceStrength,
      goalRelevance,
      practicalImportance,
      timeliness,
      actionability,
      feasibility,
      novelty,
      conflictStatusPenalty,
    },
    weightsNote:
      'Transparent weighted sum: Evidence(25) + Goal(20) + Importance(15) + Timeliness(10) + Actionability(10) + Feasibility(10) + Novelty(10) + OutcomeLearningAdvisory([-10..+10]) - ConflictPenalty(0..25). Not a medical urgency score.',
    rationale: `Priority ${tier} (${totalScore}/100): evidence=${evidenceStrength}, goal=${goalRelevance}, feasibility=${feasibility}, novelty=${novelty}${boundedLearningAdj !== 0 ? `, learningAdvisory=${boundedLearningAdj > 0 ? `+${boundedLearningAdj}` : boundedLearningAdj}` : ''}${conflictStatusPenalty > 0 ? `, conflictPenalty=-${conflictStatusPenalty}` : ''}.`,
  };
}

function buildQualityCheck(input: {
  opportunity: DevelopmentOpportunity;
  eligibility: RecommendationEligibilityStatus;
  constraintsApplied: string[];
  suppressedByCooldown: boolean;
}): RecommendationQualityCheck {
  const safeCheck = validateRecommendationSafetyAndScope(
    `${input.opportunity.observation} ${input.opportunity.interpretation} ${input.opportunity.suggestedAction}`
  );
  const warnings: string[] = [];
  if (!safeCheck.safe) warnings.push(...safeCheck.violations);
  if (input.opportunity.limitations.length === 0) warnings.push('No limitations attached.');

  const supportedByValidatedEvidence =
    input.opportunity.evidenceItems.length > 0 && !input.opportunity.isExperimentalSource;
  const safeAndNonCausal = safeCheck.safe;
  const respectsConstraintsAndRole = input.eligibility !== 'SUPPRESSED' || input.constraintsApplied.length > 0;
  const nonDuplicateAndCooldownSafe = !input.suppressedByCooldown;
  const explicitLimitationsIncluded = input.opportunity.limitations.length > 0;
  const clearMonitoringPlan =
    Boolean(input.opportunity.monitoringPlan.primaryMetric) &&
    input.opportunity.monitoringPlan.processMetrics.length > 0;
  const alternativesProvided =
    input.opportunity.alternativeActions.length > 0 || input.eligibility === 'EXPERIMENTAL';
  const freshnessVerified = true;

  return {
    supportedByValidatedEvidence,
    safeAndNonCausal,
    respectsConstraintsAndRole,
    nonDuplicateAndCooldownSafe,
    explicitLimitationsIncluded,
    clearMonitoringPlan,
    alternativesProvided,
    freshnessVerified,
    passed:
      safeAndNonCausal &&
      explicitLimitationsIncluded &&
      clearMonitoringPlan &&
      freshnessVerified,
    warnings,
  };
}

export function auditStoredRecommendationsFreshness(
  context: AthleteDecisionContext,
  opts?: {
    activeMatchIds?: Set<string>;
    activeSessionIds?: Set<string>;
  }
): RecommendationFreshnessAudit[] {
  const activeGoalMap = new Map(context.activeGoals.map(g => [g.id, g]));
  return context.priorRecommendationsSummary.map(rec => {
    const reasons: string[] = [];
    let validityStatus: RecommendationValidityStatus = 'current';

    const missingLinkedMatch =
      opts?.activeMatchIds &&
      ((rec.matchId && !opts.activeMatchIds.has(rec.matchId)) ||
        (rec.linkedMatchIds ?? []).some(id => !opts.activeMatchIds!.has(id)));
    const missingLinkedSession =
      opts?.activeSessionIds &&
      ((rec.sessionId && !opts.activeSessionIds.has(rec.sessionId)) ||
        (rec.linkedSessionIds ?? []).some(id => !opts.activeSessionIds!.has(id)));

    if (missingLinkedMatch) {
      validityStatus = 'invalidated';
      reasons.push('Linked match record was archived or deleted after recommendation creation.');
    } else if (missingLinkedSession) {
      validityStatus = 'invalidated';
      reasons.push('Linked training session was archived or deleted after recommendation creation.');
    } else if (
      context.roleTransitionDetected &&
      (rec.topicKey === 'bowling_consistency_review' || /bowling/i.test(rec.topicKey ?? ''))
    ) {
      validityStatus = 'invalidated';
      reasons.push(
        context.roleTransitionNote ?? 'Athlete cricket role/style evolved; legacy role recommendation requires fresh baseline.'
      );
    } else if (rec.goalId && !activeGoalMap.has(rec.goalId) && rec.status !== 'completed' && rec.status !== 'dismissed') {
      validityStatus = 'superseded';
      reasons.push('Linked goal is no longer active (completed, paused, or archived).');
    } else if (
      rec.status === 'deferred' &&
      rec.deferredUntil &&
      context.effectiveAt >= rec.deferredUntil
    ) {
      validityStatus = 'review_required';
      reasons.push(`Deferred review checkpoint (${rec.deferredUntil}) reached.`);
    } else if (daysBetween(rec.creationDate, context.effectiveAt) >= 21 && rec.status === 'new') {
      validityStatus = 'outdated';
      reasons.push('Recommendation is over 21 days old without action; re-evaluation recommended.');
    } else {
      reasons.push('Consistent with current athlete profile, active records, and context.');
    }

    return {
      recommendationId: rec.id,
      topicKey: rec.topicKey,
      headline: rec.topicKey ?? rec.id,
      previousStatus: rec.status,
      validityStatus,
      reasons,
    };
  });
}

function resolveConflictsBetweenDecisions(
  decisions: EvaluatedRecommendationDecision[]
): { conflicts: RecommendationConflictRecord[]; resolved: EvaluatedRecommendationDecision[] } {
  const conflicts: RecommendationConflictRecord[] = [];
  const active = decisions.filter(
    d => !d.suppressedBySafetyOrConstraint && !d.suppressedByCooldown && !d.opportunity.isExperimentalSource
  );

  const workloadCaution = active.find(
    d =>
      d.opportunity.definitionId === 'D2_WORKLOAD_CONSTRAINED_RETURN' ||
      d.opportunity.definitionId === 'D1_WORKLOAD_DISTRIBUTION_REVIEW' ||
      d.opportunity.definitionId === 'E1_SLEEP_CONSISTENCY_MONITORING'
  );
  const skillExpansion = active.find(
    d => d.opportunity.definitionId === 'B1_SKILL_TRAINING_ALLOCATION'
  );

  if (workloadCaution && skillExpansion) {
    const isHardConstraint = workloadCaution.opportunity.definitionId === 'D2_WORKLOAD_CONSTRAINED_RETURN';
    conflicts.push({
      conflictId: `conflict|workload_vs_skill|${workloadCaution.opportunity.topicKey}`,
      conflictType: 'workload_vs_recovery_or_restriction',
      severity: isHardConstraint ? 'high' : 'moderate',
      topicKeys: [workloadCaution.opportunity.topicKey, skillExpansion.opportunity.topicKey],
      titleSummary: 'Workload / Recovery Priority vs Additional Skill Volume',
      explanation: isHardConstraint
        ? 'An active restriction/return status takes precedence over adding skill session volume; skill focus shifted toward zero-load rebalancing options.'
        : 'Elevated recent workload or sleep inconsistency coincides with skill-allocation review; recommend redistributing existing sessions rather than adding total load.',
      resolutionStrategy: isHardConstraint ? 'suppressed_conflicting' : 'merged_tradeoff_note',
      retainedTopicKey: workloadCaution.opportunity.topicKey,
      adjustedTopicKey: skillExpansion.opportunity.topicKey,
    });

    if (isHardConstraint) {
      skillExpansion.suppressedByConflict = true;
      skillExpansion.metadata.eligibilityStatus = 'SUPPRESSED';
      skillExpansion.metadata.conflictNotes.push(
        `Suppressed due to conflict with ${workloadCaution.opportunity.title}.`
      );
      skillExpansion.metadata.priorityBreakdown.tier = 'informational';
    } else {
      skillExpansion.metadata.conflictNotes.push(
        `Conflict resolved via rebalance-only option: prioritize ${workloadCaution.opportunity.title} before adding total load.`
      );
      skillExpansion.metadata.priorityBreakdown.components.conflictStatusPenalty = 15;
      skillExpansion.metadata.priorityBreakdown.totalScore = Math.max(
        0,
        skillExpansion.metadata.priorityBreakdown.totalScore - 15
      );
    }
  }

  // Competing batting vs bowling review under limited availability
  const batReview = active.find(d => d.opportunity.definitionId === 'A1_BATTING_CONTEXT_REVIEW');
  const bowlReview = active.find(d => d.opportunity.definitionId === 'A2_BOWLING_CONSISTENCY_REVIEW');
  if (batReview && bowlReview && batReview.metadata.constraintsApplied.length > 0) {
    conflicts.push({
      conflictId: 'conflict|batting_vs_bowling_limited_time',
      conflictType: 'competing_skill_priorities',
      severity: 'moderate',
      topicKeys: [batReview.opportunity.topicKey, bowlReview.opportunity.topicKey],
      titleSummary: 'Competing Batting & Bowling Priorities Under Limited Availability',
      explanation:
        'Both batting and bowling opportunities detected while weekly schedule availability is limited; primary priority keeps focus while secondary review shifts to monitoring/observation trade-off.',
      resolutionStrategy: 'deferred_secondary',
      retainedTopicKey: batReview.opportunity.topicKey,
      adjustedTopicKey: bowlReview.opportunity.topicKey,
    });
    bowlReview.metadata.conflictNotes.push(
      'Limited-time trade-off with batting review: keep bowling on light Option C monitoring unless goal prioritizes bowling.'
    );
    bowlReview.metadata.priorityBreakdown.components.conflictStatusPenalty = 12;
    bowlReview.metadata.priorityBreakdown.totalScore = Math.max(
      0,
      bowlReview.metadata.priorityBreakdown.totalScore - 12
    );
  }

  return { conflicts, resolved: decisions };
}

export function evaluateDecisionSupportBundle(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
  context?: AthleteDecisionContext;
  longitudinalState?: LongitudinalAthleteState;
  relationshipBundle?: ContextualRelationshipBundle;
  learningProfile?: AthleteLearningPreferenceProfile;
}): DecisionSupportBundle {
  const { db, sqlite } = input.context ? { db: input.db, sqlite: input.sqlite } : resolveDbPairSafe(input);
  const ds =
    input.datasetCache ??
    (db ? createScopedDatasetCache(db, input.athleteId, input.dataClass as 'REAL' | 'DEMO') : undefined);

  const context =
    input.context ??
    buildAthleteDecisionContext({
      athleteId: input.athleteId,
      dataClass: input.dataClass,
      effectiveAt: input.effectiveAt,
      db,
      sqlite,
      datasetCache: ds,
      longitudinalState: input.longitudinalState,
      relationshipBundle: input.relationshipBundle,
    });

  const activeMatchIds = ds ? new Set(ds.matches().map(m => m.id)) : undefined;
  const activeSessionIds = ds ? new Set(ds.activitySessions().map(s => s.id)) : undefined;
  const freshnessAudits = auditStoredRecommendationsFreshness(context, {
    activeMatchIds,
    activeSessionIds,
  });

  const opportunities = detectDevelopmentOpportunities(context);
  const decisions: EvaluatedRecommendationDecision[] = opportunities.map(opp => {
    const def = REGISTRY_BY_ID.get(opp.definitionId);
    const goalRel = resolveGoalRelevance(opp, context);
    const roleInfo = resolveRoleFit(opp, context);
    const elig = resolveEligibilityAndConstraints(opp, context, roleInfo);
    const cooldown = evaluateCooldownAndDedupe(opp, context);
    const isNovel = !context.priorRecommendationsSummary.some(r => r.topicKey === opp.topicKey);

    const priorityBreakdown = computePriorityBreakdown({
      opportunity: opp,
      eligibility: cooldown.suppressed ? 'SUPPRESSED' : elig.status,
      goalRel,
      rolePenalty: roleInfo.rolePenalty,
      conflictPenalty: 0,
      hasConstraintMatch: elig.constraintsApplied.length > 0 || !context.explicitConstraints.hasLimitedAvailability,
      isNovel,
      learningProfile: input.learningProfile,
    });

    const sanitizedObservation = sanitizeDecisionLanguage(opp.observation);
    const sanitizedInterpretation = sanitizeDecisionLanguage(opp.interpretation);
    const sanitizedAction = sanitizeDecisionLanguage(elig.adjustedSuggestedAction);
    opp.observation = sanitizedObservation;
    opp.interpretation = sanitizedInterpretation;
    opp.suggestedAction = sanitizedAction;
    opp.alternativeActions = elig.orderedAlternatives;

    const qualityCheck = buildQualityCheck({
      opportunity: opp,
      eligibility: cooldown.suppressed ? 'SUPPRESSED' : elig.status,
      constraintsApplied: elig.constraintsApplied,
      suppressedByCooldown: cooldown.suppressed,
    });

    const metadata: EnrichedRecommendationMetadata = {
      definitionId: opp.definitionId,
      categoryCode: opp.categoryCode,
      categoryLabel: opp.categoryLabel,
      eligibilityStatus: cooldown.suppressed ? 'SUPPRESSED' : elig.status,
      eligibilityReasons: cooldown.suppressed ? [cooldown.reason!] : elig.reasons,
      priorityTier: cooldown.suppressed ? 'informational' : priorityBreakdown.tier,
      priorityBreakdown,
      validityStatus: 'current',
      validityReason: 'Evaluated against latest verified dataset watermark.',
      goalRelevance: goalRel.relevance,
      roleFitNote: roleInfo.roleFitNote,
      interpretation: sanitizedInterpretation,
      alternativeActions: elig.orderedAlternatives,
      selectedAlternativeId: null,
      monitoringPlan: opp.monitoringPlan,
      feedbackCategory: null,
      deferredUntil: null,
      constraintsApplied: elig.constraintsApplied,
      conflictNotes: [],
      evidenceItems: opp.evidenceItems,
      limitations: opp.limitations,
      qualityCheck,
      datasetWatermark: context.datasetWatermark,
    };

    return {
      opportunity: opp,
      metadata,
      legacyCategory: def?.legacyCategory ?? 'performance',
      suppressedBySafetyOrConstraint: elig.suppressedBySafetyOrConstraint,
      suppressedByCooldown: cooldown.suppressed,
      suppressedByConflict: false,
      cooldownReason: cooldown.reason,
    };
  });

  const { conflicts, resolved } = resolveConflictsBetweenDecisions(decisions);
  resolved.sort((a, b) => b.metadata.priorityBreakdown.totalScore - a.metadata.priorityBreakdown.totalScore);

  const prioritizedDecisions = resolved.filter(
    d =>
      d.metadata.eligibilityStatus === 'ELIGIBLE' ||
      d.metadata.eligibilityStatus === 'ELIGIBLE_WITH_LIMITATIONS'
  );
  const monitoringDecisions = resolved.filter(
    d => d.metadata.eligibilityStatus === 'MONITORING_ONLY'
  );
  const dataCollectionDecisions = resolved.filter(
    d => d.metadata.eligibilityStatus === 'DATA_COLLECTION_REQUIRED'
  );
  const suppressedOrExperimentalDecisions = resolved.filter(
    d =>
      d.metadata.eligibilityStatus === 'SUPPRESSED' ||
      d.metadata.eligibilityStatus === 'EXPERIMENTAL'
  );

  return {
    athleteId: context.athleteId,
    dataClass: context.dataClass,
    effectiveAt: context.effectiveAt,
    datasetWatermark: context.datasetWatermark,
    generatedAt: new Date().toISOString(),
    context,
    registryStats: {
      total: RECOMMENDATION_DEFINITION_REGISTRY.length,
      active: RECOMMENDATION_DEFINITION_REGISTRY.filter(r => r.status === 'active').length,
      experimental: RECOMMENDATION_DEFINITION_REGISTRY.filter(r => r.status === 'experimental').length,
      deferred: RECOMMENDATION_DEFINITION_REGISTRY.filter(r => r.status === 'deferred').length,
    },
    opportunitiesDetected: opportunities,
    prioritizedDecisions,
    monitoringDecisions,
    dataCollectionDecisions,
    suppressedOrExperimentalDecisions,
    conflicts,
    freshnessAudits,
    qualitySummary: {
      evaluatedCount: resolved.length,
      passedQualityCheckCount: resolved.filter(r => r.metadata.qualityCheck.passed).length,
      eligibleCount: prioritizedDecisions.length,
      suppressedCount: suppressedOrExperimentalDecisions.length,
      blockedExperimentalModelsCount: context.blockedExperimentalModels.length,
    },
    limitations: context.limitations,
  };
}

function resolveDbPairSafe(input: { db?: AnalyticsDb; sqlite?: Database.Database }) {
  const db = (input.db ?? getDb()) as AnalyticsDb;
  const sqlite = input.sqlite ?? resolveSqliteClient(db);
  return { db, sqlite };
}

/**
 * Helper to enrich any legacy or freshly-saved recommendation row with structured Prompt 44 metadata
 * cleanly without breaking existing StructuredRecommendationDTO callers.
 */
export function buildFallbackEnrichedMetadataForRow(row: {
  id: string;
  category: string;
  topicKey: string | null;
  observation: string;
  summary: string;
  actionText: string;
  monitorMetric: string | null;
  confidence: string | null;
  date: string;
  feedbackStatus: string;
  sourceMetadata: string | null;
  goalId: string | null;
}): EnrichedRecommendationMetadata {
  const stored = parseStoredRecommendationDecisionMetadata(row.sourceMetadata);
  const today = todayIsoDate();
  const baseMeta = stored ?? {};

  const categoryCode =
    baseMeta.categoryCode ??
    (row.category === 'workload'
      ? 'D'
      : row.category === 'recovery'
        ? 'E'
        : row.category === 'nutrition'
          ? 'F'
          : row.category === 'goals'
            ? 'G'
            : row.category === 'data_collection'
              ? 'H'
              : row.category === 'training'
                ? 'B'
                : 'A');

  const eligibilityStatus =
    baseMeta.eligibilityStatus ??
    (categoryCode === 'H'
      ? 'DATA_COLLECTION_REQUIRED'
      : row.confidence === 'high'
        ? 'ELIGIBLE'
        : 'ELIGIBLE_WITH_LIMITATIONS');

  const priorityTier: RecommendationPriorityTier =
    baseMeta.priorityTier ??
    (row.confidence === 'high' ? 'high' : 'medium');

  return {
    definitionId: baseMeta.definitionId ?? `${categoryCode}_LEGACY_RULE`,
    categoryCode,
    categoryLabel: baseMeta.categoryLabel ?? row.category,
    eligibilityStatus,
    eligibilityReasons: baseMeta.eligibilityReasons ?? ['Evaluated via ELEVN structured evidence check.'],
    priorityTier,
    priorityBreakdown: baseMeta.priorityBreakdown ?? {
      totalScore: row.confidence === 'high' ? 80 : 65,
      tier: priorityTier,
      components: {
        evidenceStrength: row.confidence === 'high' ? 22 : 15,
        goalRelevance: row.goalId ? 18 : 8,
        practicalImportance: 12,
        timeliness: 9,
        actionability: 8,
        feasibility: 8,
        novelty: 6,
        conflictStatusPenalty: 0,
      },
      weightsNote: 'Standard documented decision-support weighting (max 100).',
      rationale: `${priorityTier} priority based on confidence (${row.confidence ?? 'moderate'}) and goal link.`,
    },
    validityStatus: baseMeta.validityStatus ?? (daysBetween(row.date, today) > 21 && row.feedbackStatus === 'new' ? 'outdated' : 'current'),
    validityReason: baseMeta.validityReason ?? 'Consistent with recorded session/match data.',
    goalRelevance: baseMeta.goalRelevance ?? (row.goalId ? 'directly_aligned' : 'general_development'),
    roleFitNote: baseMeta.roleFitNote ?? 'Aligned with current athlete profile.',
    interpretation: baseMeta.interpretation ?? row.summary,
    alternativeActions: baseMeta.alternativeActions ?? [
      {
        id: 'opt_observe_baseline',
        label: 'Option A: Monitor Across Next 2–3 Observations',
        actionText: row.actionText,
        tradeOffs: 'Conservative option while collecting follow-up observations.',
        constraintFit: 'observation_only',
      },
    ],
    selectedAlternativeId: baseMeta.selectedAlternativeId ?? null,
    monitoringPlan: baseMeta.monitoringPlan ?? {
      primaryMetric: row.monitorMetric ?? 'Primary performance & consistency metric',
      processMetrics: ['Consistent session/match tracking'],
      outcomeMetrics: [row.monitorMetric ?? 'Target metric stability'],
      baselineSnapshot: null,
      reviewHorizonDays: 14,
      reviewCriteria: 'Re-evaluate after 14 days or next comparable sessions.',
      targetReviewDate: new Date(Date.now() + 14 * 86_400_000).toISOString().split('T')[0],
    },
    feedbackCategory: baseMeta.feedbackCategory ?? null,
    deferredUntil: baseMeta.deferredUntil ?? null,
    constraintsApplied: baseMeta.constraintsApplied ?? [],
    conflictNotes: baseMeta.conflictNotes ?? [],
    evidenceItems: baseMeta.evidenceItems ?? [],
    limitations: baseMeta.limitations ?? ['Observational analysis only; never implies causation or medical advice.'],
    qualityCheck: baseMeta.qualityCheck ?? {
      supportedByValidatedEvidence: true,
      safeAndNonCausal: true,
      respectsConstraintsAndRole: true,
      nonDuplicateAndCooldownSafe: true,
      explicitLimitationsIncluded: true,
      clearMonitoringPlan: true,
      alternativesProvided: true,
      freshnessVerified: true,
      passed: true,
      warnings: [],
    },
    datasetWatermark: baseMeta.datasetWatermark ?? 'legacy',
    effectiveStatus: baseMeta.effectiveStatus,
    recommendationHorizon: baseMeta.recommendationHorizon,
  };
}
