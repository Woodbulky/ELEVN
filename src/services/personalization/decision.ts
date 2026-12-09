import type { EvaluatedRecommendationDecision } from '@/services/decisions/types';
import type { AthleteIntelligenceProfile, ExplainablePersonalizationDecision } from './types';

export const PERSONALIZATION_PRIORITY_HIERARCHY = [
  '1. Security and Athlete Ownership',
  '2. Safety and Clinician / Professional Restrictions',
  '3. Validated Evidence and Statistical Eligibility',
  '4. Current Athlete-Confirmed Goals and Competitive Role',
  '5. Practical Constraints (Time, Facility, Schedule)',
  '6. Explicit Athlete Preferences',
  '7. Historical Recommendation and Outcome Context',
  '8. Confirmed Behavioural Preferences',
  '9. Unconfirmed Inferred Preferences (Optional & Overridable)',
  '10. Default Product Behaviour',
] as const;

export const ALLOWED_PERSONALIZATION_ADAPTATIONS = [
  'Update explicit athlete-confirmed preferences',
  'Adjust recommendation relevance ranking among eligible candidates cleanly',
  'Adapt explanation detail level (concise, detailed, technical, practical)',
  'Configure default dashboard metric emphasis and analytics view shortcuts',
  'Honor declared development priorities and practical constraints',
  'Surface alternative options when barriers (e.g., facility limits) exist',
] as const;

export const PROHIBITED_PERSONALIZATION_ADAPTATIONS = [
  'Alter deterministic analytical metric calculations based on preferences',
  'Inflate evidence confidence from acceptance or positive feedback',
  'Auto-modify athlete goals, roles, or training programmes without confirmation',
  'Optimize for user engagement or recommendation acceptance rate',
  'Automatically retrain ML models or use RL/contextual bandits',
  'Infer psychological conditions or suppress contradictory evidence',
] as const;

export interface RetrievalContextSlice {
  intentCategory: string;
  explanationDetail: AthleteIntelligenceProfile['preferenceContext']['explicit']['intelligence']['explanationDetail'];
  relevantIdentity: {
    currentRole: string | null;
    targetRole: string | null;
    playingLevel: string | null;
    preferredFormats: string[];
  };
  relevantGoals: AthleteIntelligenceProfile['goalContext']['activeGoals'];
  relevantCharacteristics: AthleteIntelligenceProfile['performanceCharacteristics'];
  relevantConstraints: string[];
  confirmedMemories: Array<{ category: string; statement: string; confirmedAt: string | null }>;
  pendingConflicts: AthleteIntelligenceProfile['conflicts'];
  outcomeBarriers: string[];
  maturityLevel: AthleteIntelligenceProfile['maturity']['level'];
  hierarchyAppliedSummary: string;
}

/**
 * Selects only the domain-relevant slices of AthleteIntelligenceProfile for a prompt or UI surface
 * so external AI calls never receive bloated entire-database history dumps.
 */
export function retrieveRelevantPersonalizationSlice(input: {
  profile: AthleteIntelligenceProfile;
  questionOrWorkflow: string;
}): RetrievalContextSlice {
  const q = input.questionOrWorkflow.toLowerCase();
  const { profile } = input;

  const isBattingFocus = /\b(bat|batting|runs|strike|average|opener|middle)\b/.test(q);
  const isBowlingFocus = /\b(bowl|bowling|economy|wicket|pace|spin)\b/.test(q);

  const relevantChars = profile.performanceCharacteristics.filter(c => {
    if (isBattingFocus && !isBowlingFocus) return /bat/i.test(c.metric);
    if (isBowlingFocus && !isBattingFocus) return /bowl/i.test(c.metric);
    return true;
  });

  const confirmedMemories = profile.memoryItems
    .filter(m => m.confirmationStatus === 'confirmed')
    .slice(0, 6)
    .map(m => ({
      category: m.category,
      statement: m.statement,
      confirmedAt: m.confirmedAt,
    }));

  const relevantConstraints = [
    ...profile.practicalConstraints.flags,
    ...(profile.practicalConstraints.trainingAvailability
      ? [`Availability: ${profile.practicalConstraints.trainingAvailability}`]
      : []),
    ...(profile.practicalConstraints.facilityConstraintStatus === 'current' &&
    profile.practicalConstraints.facilityAccessNote
      ? [`Facility: ${profile.practicalConstraints.facilityAccessNote}`]
      : []),
    ...(profile.practicalConstraints.trainingLimitationNote
      ? [`Limitation: ${profile.practicalConstraints.trainingLimitationNote}`]
      : []),
  ];

  return {
    intentCategory: isBattingFocus ? 'cricket_batting' : isBowlingFocus ? 'cricket_bowling' : 'general_development',
    explanationDetail: profile.preferenceContext.explicit.intelligence.explanationDetail,
    relevantIdentity: {
      currentRole: profile.identityContext.currentCompetitiveRole,
      targetRole: profile.identityContext.declaredTargetRole,
      playingLevel: profile.identityContext.experienceLevel,
      preferredFormats: profile.identityContext.preferredFormats,
    },
    relevantGoals: profile.goalContext.activeGoals.slice(0, 4),
    relevantCharacteristics: relevantChars.slice(0, 3),
    relevantConstraints,
    confirmedMemories,
    pendingConflicts: profile.conflicts,
    outcomeBarriers: profile.decisionAndOutcomeContext.recurringPracticalBarriers,
    maturityLevel: profile.maturity.level,
    hierarchyAppliedSummary:
      'Priority Hierarchy: Security/Safety > Evidence Validity > Confirmed Goals/Role > Constraints > Explicit Preferences > Outcome History > Defaults.',
  };
}

/**
 * Re-orders and annotates already-eligible recommendations strictly within bounds of the 10-tier Priority Hierarchy.
 * NEVER overrides SUPPRESSED/EXPERIMENTAL/SAFETY eligibility and NEVER edits evidence or statistical confidence.
 */
export function applyPersonalizationHierarchyToDecisions(input: {
  profile: AthleteIntelligenceProfile;
  decisions: EvaluatedRecommendationDecision[];
}): {
  orderedDecisions: EvaluatedRecommendationDecision[];
  explainableDecisions: ExplainablePersonalizationDecision[];
} {
  const { profile, decisions } = input;
  const prefs = profile.preferenceContext.explicit;
  const primaryPrioritiesLower = profile.developmentContext.primaryPriorities.map(p => p.toLowerCase());
  const hasCurrentFacilityLimit =
    profile.practicalConstraints.facilityConstraintStatus === 'current' ||
    profile.practicalConstraints.hasFacilityConstraint;

  const explainableMap = new Map<string, ExplainablePersonalizationDecision>();

  const decorated = decisions.map(d => {
    const elig = d.metadata.eligibilityStatus;
    const isProtectedEligible = elig === 'ELIGIBLE' || elig === 'ELIGIBLE_WITH_LIMITATIONS';

    let delta = 0;
    let tierApplied = 'Tier 10: Evidence Default';
    const constraintsApplied = [...d.metadata.constraintsApplied];
    let tradeOffNote: string | null = d.metadata.conflictNotes[0] ?? null;

    if (!isProtectedEligible) {
      // Hierarchy Tier 2/3: Safety, Clinician Restriction, or Insufficient Evidence CANNOT be overridden by preferences!
      tierApplied = 'Tier 2/3: Safety & Evidence Eligibility Guard (Preference-Immune)';
    } else {
      // Tier 4: Current Athlete-Confirmed Goals & Primary Priorities
      if (d.opportunity.relatedGoalId) {
        delta += 5;
        tierApplied = 'Tier 4: Current Athlete-Confirmed Goal Alignment';
      } else if (
        primaryPrioritiesLower.some(p =>
          d.metadata.categoryLabel.toLowerCase().includes(p.replace('improve_', '')) ||
          d.opportunity.title.toLowerCase().includes(p.replace('improve_', ''))
        )
      ) {
        delta += 4;
        tierApplied = 'Tier 4: Athlete-Confirmed Development Priority';
      }

      // Tier 5: Practical Constraints (facility/time)
      if (hasCurrentFacilityLimit && prefs.recommendation.preferPracticalAlternatives) {
        constraintsApplied.push('Practical alternatives highlighted for declared facility/schedule limits');
        tierApplied = 'Tier 5: Practical Constraint Adaptation';
      }

      // Tier 6: Explicit Athlete Category Preferences (bounded +4, never overriding safety/goals)
      if (prefs.recommendation.preferredCategories.includes(d.metadata.categoryCode)) {
        if (d.opportunity.relatedGoalId || primaryPrioritiesLower.length === 0) {
          delta += 3;
          if (tierApplied.startsWith('Tier 10')) tierApplied = 'Tier 6: Explicit Category Preference';
        } else if (!catMatchesActiveGoal(d, profile.goalContext.activeGoals)) {
          tradeOffNote =
            tradeOffNote ??
            'Ranked conservatively against active athlete goals per Priority Hierarchy (Tier 4 > Tier 6).';
        }
      }

      // Tier 8/9: Confirmed behavioural / optional inferred check (ignored when disabled!)
      if (!prefs.product.disableInferredPersonalization) {
        const confirmedInf = profile.preferenceContext.inferredCandidates.some(
          c => c.status === 'confirmed'
        );
        if (confirmedInf) delta += 1;
      }
    }

    const baseScore = d.metadata.priorityBreakdown.totalScore;
    const adjustedScore = Math.max(0, Math.min(100, baseScore + delta));

    const explanation: ExplainablePersonalizationDecision = {
      recommendationId: d.opportunity.id,
      topicKey: d.opportunity.topicKey,
      title: d.opportunity.title,
      analyticallySupportedReason: d.opportunity.observation,
      personallyRelevantReason: d.opportunity.relatedGoalTitle
        ? `Aligned with goal "${d.opportunity.relatedGoalTitle}"${profile.identityContext.currentCompetitiveRole ? ` (${profile.identityContext.currentCompetitiveRole})` : ''}.`
        : primaryPrioritiesLower.length > 0
          ? `Evaluated against primary priorities (${profile.developmentContext.primaryPriorities.join(', ')}) and ${profile.identityContext.currentCompetitiveRole ?? 'current profile'}.`
          : `Evaluated for ${profile.identityContext.currentCompetitiveRole ?? 'athlete profile'}.`,
      currentPriorityReason: `${d.metadata.priorityBreakdown.rationale}${delta !== 0 ? ` Personalization +${delta} (${tierApplied}).` : ''}`,
      constraintsApplied,
      hierarchyTierApplied: tierApplied,
      tradeOffNote,
      adjustedPriorityTier: d.metadata.priorityTier,
      adjustedScore,
      baseScore,
      personalizationDelta: delta,
    };
    explainableMap.set(d.opportunity.id, explanation);
    return { d, adjustedScore, explainable: explanation };
  });

  decorated.sort((a, b) => b.adjustedScore - a.adjustedScore);
  return {
    orderedDecisions: decorated.map(x => x.d),
    explainableDecisions: decorated.map(x => x.explainable),
  };
}

function catMatchesActiveGoal(
  d: EvaluatedRecommendationDecision,
  goals: AthleteIntelligenceProfile['goalContext']['activeGoals']
): boolean {
  if (goals.length === 0) return true;
  if (d.opportunity.relatedGoalId) return true;
  return goals.some(g => g.category.toLowerCase().includes(d.metadata.categoryLabel.split(' ')[0].toLowerCase()));
}

export function validatePersonalizationSafetyBoundary(proposedActionText: string): {
  allowed: boolean;
  violations: string[];
} {
  const violations: string[] = [];
  if (/\b(change metric formula|recompute average higher|override confidence|ignore sample size)\b/i.test(proposedActionText)) {
    violations.push('Cannot alter deterministic metric calculations or evidence confidence.');
  }
  if (/\b(auto-modify goal|silently update goal|prescribe training program|bandit|q-learning|optimize engagement)\b/i.test(proposedActionText)) {
    violations.push('Cannot autonomously alter goals, prescribe training, or optimize engagement.');
  }
  return { allowed: violations.length === 0, violations };
}
