import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { calculateAggregatedBatting, calculateAggregatedBowling } from '@/engines/cricket-metrics';
import { calculateTrainingLoad } from '@/engines/training-load';
import { getDb, resolveSqliteClient, schema } from '@/lib/db';
import type { Athlete } from '@/lib/db/schema';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { createScopedDatasetCache, todayIsoDate, type AnalyticsDb, type ScopedDatasetCache } from '@/services/analytics';
import { buildCricketContextIdentity } from '@/services/analytics/cricket-performance';
import { extractExplicitAthleteConstraints, parseStoredRecommendationDecisionMetadata } from '@/services/decisions/context';
import type { DecisionSupportBundle } from '@/services/decisions/types';
import type { LongitudinalAthleteState } from '@/services/longitudinal/types';
import { getOutcomeIntelligenceBundle } from '@/services/outcomes/service';
import type { OutcomeIntelligenceBundle } from '@/services/outcomes/types';
import { parseJsonStringArray } from '@/services/onboarding/onboarding-service';
import type { DataClass } from '@/types';
import { buildDefaultExplicitPreferences, parseStoredPersonalizationState } from './storage';
import type {
  AthleteInferredPreferenceCandidate,
  AthleteIntelligenceProfile,
  AthleteKnowledgeItem,
  AthleteMemoryItem,
  AthletePerformanceCharacteristic,
  ExplainablePersonalizationDecision,
  KnowledgeConflictItem,
  PersonalizationMaturitySummary,
  RoleTimelineEntry,
} from './types';

function shiftDays(isoDate: string, deltaDays: number): string {
  const dt = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate.slice(0, 10);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().split('T')[0];
}

export function getAthleteRoleAtDate(
  roleHistory: RoleTimelineEntry[],
  fallbackRole: string | null,
  targetDate: string
): RoleTimelineEntry | null {
  const matching = roleHistory.find(
    r => r.effectiveFrom <= targetDate && (!r.effectiveUntil || targetDate <= r.effectiveUntil)
  );
  if (matching) return matching;
  if (roleHistory.length > 0) return roleHistory[0];
  if (!fallbackRole) return null;
  return {
    role: fallbackRole,
    bowlingStyle: null,
    effectiveFrom: targetDate,
    effectiveUntil: null,
    confirmedByAthlete: true,
    note: null,
  };
}

function evaluatePersonalizationMaturity(input: {
  hasIdentity: boolean;
  activeGoalsCount: number;
  matchesCount: number;
  sessionsCount: number;
  hasLongitudinal: boolean;
  hasOutcomeOrFeedback: boolean;
}): PersonalizationMaturitySummary {
  if (input.hasOutcomeOrFeedback && input.matchesCount >= 3) {
    return {
      level: 5,
      label: 'OUTCOME_INFORMED',
      title: 'Level 5 — Longitudinal & Outcome-Informed Personalization',
      rationale:
        'Connects athlete identity, active goals, historical performance records, longitudinal trends, and recommendation implementation/feedback history.',
      supportedCapabilities: [
        'Identity & target-role framing',
        'Goal & horizon alignment',
        'Context-isolated personal baselines',
        'Longitudinal trend & role-transition tracking',
        'Action implementation, barrier & outcome integration',
      ],
      missingForNextLevel: [],
    };
  }
  if (input.hasLongitudinal && (input.matchesCount >= 4 || input.sessionsCount >= 6)) {
    return {
      level: 4,
      label: 'LONGITUDINAL',
      title: 'Level 4 — Longitudinal Athlete Personalization',
      rationale:
        'Builds on profile, goals, and longitudinal trajectories across multi-week windows without claiming causal recommendation proof.',
      supportedCapabilities: [
        'Identity & goal framing',
        'Personal baseline comparison',
        'Longitudinal phase & role evolution',
      ],
      missingForNextLevel: ['Accept & record action implementation or usefulness feedback on recommendations.'],
    };
  }
  if (input.matchesCount >= 3 || input.sessionsCount >= 3) {
    return {
      level: 3,
      label: 'EVIDENCE_BASED',
      title: 'Level 3 — Evidence-Based Athlete Personalization',
      rationale:
        'Uses initial comparable matches and training records alongside declared identity and goals without inventing longitudinal conclusions.',
      supportedCapabilities: ['Identity & goal alignment', 'Early baseline & training summaries'],
      missingForNextLevel: ['Log 4+ comparable matches and 6+ sessions across weeks for longitudinal trajectories.'],
    };
  }
  if (input.activeGoalsCount > 0) {
    return {
      level: 2,
      label: 'GOAL_BASED',
      title: 'Level 2 — Goal-Based Athlete Personalization',
      rationale:
        'Tailors navigation, guidance, and tracking suggestions around athlete-confirmed identity and active development goals during cold start.',
      supportedCapabilities: ['Role-aware shortcuts & prompts', 'Goal-directed tracking guidance'],
      missingForNextLevel: ['Record >= 3 comparable matches or training sessions to unlock evidence-based personalization.'],
    };
  }
  return {
    level: 1,
    label: 'PROFILE_BASED',
    title: 'Level 1 — Profile-Based Cold-Start Personalization',
    rationale: input.hasIdentity
      ? 'Operates strictly from declared athlete identity and explicit preferences without fabricating performance characteristics.'
      : 'Cold-start defaults active; add your cricket role and goals to personalize priorities safely.',
    supportedCapabilities: ['Safe cold-start navigation & data-collection prompts'],
    missingForNextLevel: ['Set a cricket role or development goal to tailor recommendations cleanly.'],
  };
}

export function buildUnifiedAthleteIntelligenceProfile(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
  athleteRow?: Athlete | null;
  longitudinalState?: LongitudinalAthleteState | null;
  decisionBundle?: DecisionSupportBundle | null;
  outcomeBundle?: OutcomeIntelligenceBundle | null;
  recentConversationalClaimText?: string | null;
  skipJobHistoryLookup?: boolean;
}): AthleteIntelligenceProfile {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const effectiveAt = todayIsoDate(input.effectiveAt);
  const db = (input.db ?? getDb()) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, input.sqlite);
  const ds = input.datasetCache ?? createScopedDatasetCache(db, input.athleteId, dataClass);

  const athlete =
    input.athleteRow !== undefined
      ? input.athleteRow
      : db
          .select()
          .from(schema.athletes)
          .where(
            and(
              eq(schema.athletes.id, input.athleteId),
              eq(schema.athletes.dataClass, dataClass),
              eq(schema.athletes.recordStatus, 'active')
            )
          )
          .get() ?? null;

  const storedState = parseStoredPersonalizationState(athlete);
  const explicitPrefs = athlete ? storedState.explicitPreferences : buildDefaultExplicitPreferences(null);

  const scopedMatches = ds.matches().filter(m => m.date <= effectiveAt);
  const scopedBat = ds.battingPerformances().filter(b => scopedMatches.some(m => m.id === b.matchId));
  const scopedBowl = ds.bowlingPerformances().filter(b => scopedMatches.some(m => m.id === b.matchId));
  const scopedSessions = ds.activitySessions().filter(s => s.date <= effectiveAt);
  const scopedSleep = ds.sleepRecords().filter(s => s.date <= effectiveAt);
  const scopedRecovery = ds.recoveryRecords().filter(r => r.date <= effectiveAt);
  const scopedNutrition = ds.nutritionRecords().filter(n => n.date <= effectiveAt);
  const scopedGoals = ds.goals().filter(g => (g.date ?? effectiveAt) <= effectiveAt);
  const scopedRecs = ds.recommendations().filter(r => r.date <= effectiveAt);

  const outcomeBundle =
    input.outcomeBundle ??
    getOutcomeIntelligenceBundle({
      athleteId: input.athleteId,
      dataClass,
      effectiveAt,
      db,
      sqlite,
      datasetCache: ds,
      athleteRow: athlete,
      skipJobHistoryLookup: input.skipJobHistoryLookup ?? true,
    });

  // 1. Constraints & Expiration State
  const baseConstraints = extractExplicitAthleteConstraints(athlete);
  const facilityExpiry = explicitPrefs.development.facilityTemporaryUntil;
  const facilityExpired = Boolean(facilityExpiry && effectiveAt > facilityExpiry);
  const hasFacilityFromPref = Boolean(
    explicitPrefs.development.facilityAccessNote && !facilityExpired
  );
  const facilityConstraintStatus: 'current' | 'expired' | 'unknown' =
    explicitPrefs.development.facilityAccessNote
      ? facilityExpired
        ? 'expired'
        : 'current'
      : baseConstraints.hasFacilityConstraint
        ? 'current'
        : 'unknown';

  // Expire temporary memories transparently
  const normalizedMemories: AthleteMemoryItem[] = storedState.memories.map(m =>
    m.expiresAt && effectiveAt > m.expiresAt && m.confirmationStatus === 'confirmed'
      ? { ...m, confirmationStatus: 'expired' }
      : m
  );

  // 2. Context-isolated Performance Characteristics (no personality labels!)
  const characteristics: AthletePerformanceCharacteristic[] = [];
  const contextBuckets = new Map<string, { label: string; matchIds: Set<string>; dates: string[] }>();
  for (const m of scopedMatches) {
    const ctx = buildCricketContextIdentity(m);
    const cur = contextBuckets.get(ctx.contextSignature) ?? {
      label: ctx.contextLabel,
      matchIds: new Set<string>(),
      dates: [],
    };
    cur.matchIds.add(m.id);
    cur.dates.push(m.date);
    contextBuckets.set(ctx.contextSignature, cur);
  }
  const topContexts = [...contextBuckets.entries()]
    .sort((a, b) => b[1].matchIds.size - a[1].matchIds.size)
    .slice(0, 3);

  for (const [sig, bucket] of topContexts) {
    const batInCtx = scopedBat.filter(
      b => bucket.matchIds.has(b.matchId) && b.dismissal !== 'Did Not Bat' && (b.balls > 0 || b.runs > 0)
    );
    const bowlInCtx = scopedBowl.filter(b => bucket.matchIds.has(b.matchId) && b.overs > 0);
    const sortedDates = [...bucket.dates].sort();
    const span = sortedDates.length > 0 ? `${sortedDates[0]} to ${sortedDates[sortedDates.length - 1]}` : effectiveAt;

    if (batInCtx.length >= 2) {
      const agg = calculateAggregatedBatting(batInCtx);
      characteristics.push({
        id: `char-bat-${sig}`,
        metric: 'Batting Strike Rate & Average',
        context: bucket.label,
        observation: `Recorded SR ${agg.overallStrikeRate ?? '—'} and Avg ${agg.battingAverage ?? '—'} across ${batInCtx.length} comparable innings.`,
        historicalReference: agg.recentSR5 != null ? `Latest 5-innings SR ${agg.recentSR5}` : null,
        sampleSize: batInCtx.length,
        observationPeriod: span,
        evidenceReferences: batInCtx.slice(-5).map(b => b.matchId),
        confidence: batInCtx.length >= 6 ? 'high' : batInCtx.length >= 3 ? 'moderate' : 'low',
        limitations: ['Strictly scoped to compatible ball/format/environment matches; excludes personality judgments.'],
      });
    }
    if (bowlInCtx.length >= 2) {
      const agg = calculateAggregatedBowling(bowlInCtx);
      characteristics.push({
        id: `char-bowl-${sig}`,
        metric: 'Bowling Economy & Wickets',
        context: bucket.label,
        observation: `Recorded Economy ${agg.overallEconomy ?? '—'} (${agg.totalWickets} wkts) across ${bowlInCtx.length} comparable spells.`,
        historicalReference: agg.recentEconomy5 != null ? `Latest 5-spell Econ ${agg.recentEconomy5}` : null,
        sampleSize: bowlInCtx.length,
        observationPeriod: span,
        evidenceReferences: bowlInCtx.slice(-5).map(b => b.matchId),
        confidence: bowlInCtx.length >= 6 ? 'high' : bowlInCtx.length >= 3 ? 'moderate' : 'low',
        limitations: ['Strictly context-isolated without comparing incompatible bowling styles/formats.'],
      });
    }
  }

  // 3. Training & Wellness Patterns (explicitly noting recorded vs actual behavior!)
  const start28d = shiftDays(effectiveAt, -27);
  const sess28d = scopedSessions.filter(s => s.date >= start28d);
  const cricketSess28d = sess28d.filter(s => s.trainingDomain === 'CRICKET_SKILL').length;
  const physicalSess28d = sess28d.filter(s => s.trainingDomain === 'PHYSICAL').length;
  const loadSummary = calculateTrainingLoad(scopedSessions, effectiveAt);
  const unratedCount = sess28d.filter(s => s.rpe == null).length;

  const sleep28d = scopedSleep.filter(s => s.date >= start28d);
  const sleepAvg =
    sleep28d.length > 0
      ? Number((sleep28d.reduce((a, b) => a + b.durationHours, 0) / sleep28d.length).toFixed(2))
      : null;
  const nutDays28d = new Set(scopedNutrition.filter(n => n.date >= start28d).map(n => n.date)).size;

  // 4. Inferred Preferences (strictly labeled Unconfirmed unless explicitly confirmed/rejected!)
  const inferredCandidates: AthleteInferredPreferenceCandidate[] = [];
  if (!explicitPrefs.product.disableInferredPersonalization) {
    const detailedUsefulCount = outcomeBundle.activeEvaluations.filter(
      e => e.perceivedFeedback?.usefulness === 'useful'
    ).length;
    if (detailedUsefulCount >= 2) {
      const key = 'pref_detailed_evidence_review';
      const dec = storedState.inferredDecisions[key];
      inferredCandidates.push({
        id: `inf-${key}`,
        preferenceKey: key,
        label: 'Preference for Structured Outcome & Evidence Reviews',
        proposedValue: 'weekly detailed reviews',
        rationale: `${detailedUsefulCount} evaluated recommendation(s) were rated useful.`,
        observationCount: detailedUsefulCount,
        status: dec?.status ?? 'unconfirmed',
        detectedAt: effectiveAt,
        reviewedAt: dec?.reviewedAt ?? null,
      });
    }
    const batFav = topContexts[0]?.[0];
    if (batFav && scopedMatches.length >= 4 && !explicitPrefs.product.preferredMatchFormat) {
      const dominantMatch = scopedMatches.find(m => buildCricketContextIdentity(m).contextSignature === batFav);
      if (dominantMatch?.format) {
        const key = `pref_default_format_${dominantMatch.format}`;
        const dec = storedState.inferredDecisions[key];
        inferredCandidates.push({
          id: `inf-${key}`,
          preferenceKey: key,
          label: `Frequent Match Context: ${dominantMatch.format}`,
          proposedValue: dominantMatch.format,
          rationale: `Most recorded matches (${topContexts[0][1].matchIds.size}) occurred in ${dominantMatch.format}.`,
          observationCount: topContexts[0][1].matchIds.size,
          status: dec?.status ?? 'unconfirmed',
          detectedAt: effectiveAt,
          reviewedAt: dec?.reviewedAt ?? null,
        });
      }
    }
  }

  // 5. Provenance Knowledge Items (Category A–I classification) & Conflicts
  const knowledgeItems: AthleteKnowledgeItem[] = [];
  const conflicts: KnowledgeConflictItem[] = [];
  const unknownDimensions: string[] = [];

  if (athlete?.playingRole) {
    knowledgeItems.push({
      id: 'know-role-current',
      athleteId: input.athleteId,
      knowledgeKey: 'identity.playing_role',
      label: 'Current Competitive Role',
      value: athlete.playingRole,
      knowledgeType: 'declared_fact',
      sourceType: 'athlete_profile',
      sourceReference: `athletes/${athlete.id}`,
      effectiveFrom: storedState.roleHistory[storedState.roleHistory.length - 1]?.effectiveFrom ?? null,
      effectiveUntil: null,
      observedAt: athlete.updatedAt ?? effectiveAt,
      confidence: 'high',
      confirmationStatus: 'confirmed',
      lastReviewedAt: athlete.updatedAt ?? null,
      version: storedState.version,
      limitations: [],
    });
  } else {
    unknownDimensions.push('Primary competitive cricket role is unconfigured.');
  }

  if (explicitPrefs.development.targetRole && explicitPrefs.development.targetRole !== athlete?.playingRole) {
    knowledgeItems.push({
      id: 'know-role-target',
      athleteId: input.athleteId,
      knowledgeKey: 'identity.target_role',
      label: 'Declared Target Development Role',
      value: explicitPrefs.development.targetRole,
      knowledgeType: 'declared_fact',
      sourceType: 'athlete_confirmed_preference',
      sourceReference: `athletes/${athlete?.id ?? input.athleteId}#target_role`,
      effectiveFrom: explicitPrefs.updatedAt.slice(0, 10),
      effectiveUntil: null,
      observedAt: explicitPrefs.updatedAt,
      confidence: 'high',
      confirmationStatus: 'confirmed',
      lastReviewedAt: explicitPrefs.updatedAt,
      version: storedState.version,
      limitations: ['Target ambition is distinct from historical or current competitive role comparisons.'],
    });
  }

  if (storedState.roleHistory.length > 1) {
    const prevRole = storedState.roleHistory[storedState.roleHistory.length - 2];
    conflicts.push({
      conflictId: `conf-role-${storedState.roleHistory.length}`,
      conflictType: 'role_transition',
      severity: 'moderate',
      title: 'Historical Role Transition Preserved',
      authoritativeValue: `${athlete?.playingRole ?? 'Current role'} (${athlete?.bowlingStyle ?? 'n/a'})`,
      authoritativeSource: 'Current athlete profile',
      competingValue: `${prevRole.role} (${prevRole.bowlingStyle ?? 'n/a'})`,
      competingSource: `Historical role through ${prevRole.effectiveUntil ?? 'prior period'}`,
      resolutionRule: 'Prefer current athlete-confirmed role for active guidance while preserving historical comparisons safely.',
      requiresConfirmation: false,
      explanation: `Earlier period (${prevRole.effectiveFrom} → ${prevRole.effectiveUntil ?? 'prior'}) remains isolated from current ${athlete?.playingRole ?? ''} comparisons.`,
    });
  }

  // Conversation statement vs authoritative match record conflict check (Scenario G)
  if (input.recentConversationalClaimText && scopedMatches.length > 0) {
    const scoreClaim = input.recentConversationalClaimText.match(/\b(?:scored|made|hit|got)\s+(\d{1,3})\b/i);
    if (scoreClaim) {
      const claimedRuns = Number(scoreClaim[1]);
      const latestMatch = [...scopedMatches].sort((a, b) => b.date.localeCompare(a.date))[0];
      const latestBat = scopedBat.find(b => b.matchId === latestMatch.id);
      if (latestBat && Number.isFinite(claimedRuns) && claimedRuns !== latestBat.runs) {
        conflicts.push({
          conflictId: `conf-score-${latestMatch.id}`,
          conflictType: 'conversation_vs_record_discrepancy',
          severity: 'high',
          title: 'Conversational Score vs Recorded Match Discrepancy',
          authoritativeValue: `${latestBat.runs} runs (${latestMatch.date} vs ${latestMatch.opponent ?? 'Opponent'})`,
          authoritativeSource: `matches/${latestMatch.id}`,
          competingValue: `${claimedRuns} runs mentioned in conversation`,
          competingSource: 'Unconfirmed chat statement',
          resolutionRule: 'Authoritative SQLite match scorecard takes precedence; never silently overwrite recorded match.',
          requiresConfirmation: true,
          explanation: `You mentioned scoring ${claimedRuns}, whereas your recorded match on ${latestMatch.date} lists ${latestBat.runs} runs. Edit the Match Centre entry if it needs correction.`,
        });
      }
    }
  }

  // Trade-off check between stated category preference vs active development goals
  const activeGoals = scopedGoals.filter(g => g.goalStatus === 'active');
  if (
    explicitPrefs.recommendation.preferredCategories.includes('A') &&
    activeGoals.some(g => /bat|strike|runs/i.test(g.title)) &&
    explicitPrefs.product.preferredDashboardEmphasis === 'cricket_bowling'
  ) {
    conflicts.push({
      conflictId: 'conf-pref-vs-goal',
      conflictType: 'preference_vs_goal_tradeoff',
      severity: 'low',
      title: 'Bowling Dashboard Emphasis vs Active Batting Goal',
      authoritativeValue: activeGoals.find(g => /bat|strike|runs/i.test(g.title))!.title,
      authoritativeSource: 'Active Athlete Goal (Hierarchy Tier 4)',
      competingValue: 'Bowling Dashboard Emphasis',
      competingSource: 'Product Preference (Hierarchy Tier 6)',
      resolutionRule: 'Active batting goals retain priority rank while preserving your bowling metrics in view.',
      requiresConfirmation: false,
      explanation: 'Active goals rank above presentation preferences per the ELEVN Priority Hierarchy without hiding your bowling metrics.',
    });
  }

  // 6. Add provenance for observations, characteristics, feedback, inferred & missing
  for (const ch of characteristics) {
    knowledgeItems.push({
      id: `know-${ch.id}`,
      athleteId: input.athleteId,
      knowledgeKey: `performance.${ch.id}`,
      label: `${ch.metric} (${ch.context})`,
      value: ch.observation,
      knowledgeType: 'derived_finding',
      sourceType: 'validated_analytical_finding',
      sourceReference: `matches:${ch.evidenceReferences.join(',')}`,
      effectiveFrom: ch.observationPeriod.split(' to ')[0] ?? null,
      effectiveUntil: effectiveAt,
      observedAt: effectiveAt,
      confidence: ch.confidence,
      confirmationStatus: 'derived',
      lastReviewedAt: effectiveAt,
      version: 1,
      limitations: ch.limitations,
    });
  }

  for (const mem of normalizedMemories) {
    knowledgeItems.push({
      id: `know-${mem.id}`,
      athleteId: input.athleteId,
      knowledgeKey: `memory.${mem.category}`,
      label: `Memory Note (${mem.category.replace(/_/g, ' ')})`,
      value: mem.statement,
      knowledgeType:
        mem.confirmationStatus === 'confirmed'
          ? 'explicit_preference'
          : 'unconfirmed_inference',
      sourceType: mem.sourceType,
      sourceReference: `athletes/${input.athleteId}#memory/${mem.id}`,
      effectiveFrom: mem.effectiveFrom,
      effectiveUntil: mem.expiresAt,
      observedAt: mem.createdAt,
      confidence: mem.confirmationStatus === 'confirmed' ? 'moderate' : 'low',
      confirmationStatus:
        mem.confirmationStatus === 'pending_confirmation'
          ? 'unconfirmed'
          : mem.confirmationStatus === 'rejected'
            ? 'superseded'
            : mem.confirmationStatus,
      lastReviewedAt: mem.confirmedAt,
      version: mem.version,
      limitations: ['Conversational memory never overrides validated match/training database facts.'],
    });
  }

  for (const inf of inferredCandidates) {
    knowledgeItems.push({
      id: `know-${inf.id}`,
      athleteId: input.athleteId,
      knowledgeKey: `inferred.${inf.preferenceKey}`,
      label: inf.label,
      value: inf.proposedValue,
      knowledgeType: 'unconfirmed_inference',
      sourceType: 'system_inference',
      sourceReference: inf.preferenceKey,
      effectiveFrom: inf.detectedAt,
      effectiveUntil: null,
      observedAt: inf.detectedAt,
      confidence: 'low',
      confirmationStatus:
        inf.status === 'confirmed' ? 'confirmed' : inf.status === 'rejected' ? 'superseded' : 'inferred',
      lastReviewedAt: inf.reviewedAt,
      version: 1,
      limitations: ['Unconfirmed inference inferred from usage history; requires explicit athlete confirmation.'],
    });
  }

  if (sleep28d.length < 7) unknownDimensions.push(`Sleep logs sparse (${sleep28d.length}/28d).`);
  if (nutDays28d < 7) unknownDimensions.push(`Nutrition logs sparse (${nutDays28d}/28d).`);
  if (!explicitPrefs.development.facilityAccessNote && !baseConstraints.trainingAvailability) {
    unknownDimensions.push('Training schedule & facility availability constraints not explicitly specified.');
  }
  for (const unk of unknownDimensions) {
    knowledgeItems.push({
      id: `know-unk-${crypto.createHash('sha1').update(unk).digest('hex').slice(0, 6)}`,
      athleteId: input.athleteId,
      knowledgeKey: 'unknown.gap',
      label: 'Unknown / Unrecorded Dimension',
      value: unk,
      knowledgeType: 'unknown_information',
      sourceType: 'athlete_profile',
      sourceReference: 'completeness_audit',
      effectiveFrom: null,
      effectiveUntil: null,
      observedAt: effectiveAt,
      confidence: 'insufficient',
      confirmationStatus: 'unconfirmed',
      lastReviewedAt: null,
      version: 1,
      limitations: ['Missing data is never converted into negative performance assumptions.'],
    });
  }

  const declaredPriorities = parseJsonStringArray(athlete?.developmentPrioritiesJson);
  const primaryPriorities =
    explicitPrefs.development.primaryPriorities.length > 0
      ? explicitPrefs.development.primaryPriorities
      : declaredPriorities.slice(0, 2);
  const secondaryPriorities =
    explicitPrefs.development.secondaryPriorities.length > 0
      ? explicitPrefs.development.secondaryPriorities
      : declaredPriorities.slice(2);

  // Explainable personalization items across prioritized decisions if supplied
  const explainablePriorities: ExplainablePersonalizationDecision[] = [];
  if (input.decisionBundle) {
    for (const d of input.decisionBundle.prioritizedDecisions.slice(0, 5)) {
      const catMatch = primaryPriorities.some(p =>
        p.toLowerCase().includes(d.metadata.categoryLabel.split(' ')[0].toLowerCase())
      );
      const barrierHit = outcomeBundle.learningProfile.recurringPracticalBarriers[0] ?? null;
      const bonus =
        explicitPrefs.recommendation.preferredCategories.includes(d.metadata.categoryCode) &&
        d.metadata.eligibilityStatus === 'ELIGIBLE'
          ? 4
          : 0;
      const appliedConstraints = [
        ...d.metadata.constraintsApplied,
        ...(hasFacilityFromPref && explicitPrefs.development.facilityAccessNote
          ? [`Facility note honored: ${explicitPrefs.development.facilityAccessNote}`]
          : []),
      ];

      explainablePriorities.push({
        recommendationId: d.opportunity.id,
        topicKey: d.opportunity.topicKey,
        title: d.opportunity.title,
        analyticallySupportedReason: d.opportunity.observation,
        personallyRelevantReason: d.opportunity.relatedGoalTitle
          ? `Directly aligned with active goal "${d.opportunity.relatedGoalTitle}"${athlete?.playingRole ? ` and your ${athlete.playingRole} profile` : ''}.`
          : catMatch
            ? `Aligned with your primary development emphasis (${primaryPriorities.join(', ')}).`
            : `Supported for your current profile (${athlete?.playingRole ?? 'Athlete'}).`,
        currentPriorityReason: d.metadata.priorityBreakdown.rationale,
        constraintsApplied: appliedConstraints,
        hierarchyTierApplied:
          d.metadata.constraintsApplied.length > 0
            ? 'Tier 2/5: Safety & Practical Constraints'
            : d.opportunity.relatedGoalId
              ? 'Tier 4: Current Athlete-Confirmed Goals & Role'
              : bonus > 0
                ? 'Tier 6: Explicit Athlete Preferences'
                : 'Tier 10: Evidence Default Hierarchy',
        tradeOffNote:
          d.metadata.conflictNotes[0] ??
          (barrierHit ? `Alternative options surfaced due to past barrier: ${barrierHit}.` : null),
        adjustedPriorityTier: d.metadata.priorityTier,
        adjustedScore: Math.min(100, d.metadata.priorityBreakdown.totalScore + bonus),
        baseScore: d.metadata.priorityBreakdown.totalScore,
        personalizationDelta: bonus,
      });
    }
  }

  const maturity = evaluatePersonalizationMaturity({
    hasIdentity: Boolean(athlete?.playingRole || athlete?.name),
    activeGoalsCount: activeGoals.length,
    matchesCount: scopedMatches.length,
    sessionsCount: scopedSessions.length,
    hasLongitudinal: Boolean(input.longitudinalState) || scopedMatches.length >= 4,
    hasOutcomeOrFeedback:
      outcomeBundle.summaryCounts.implementedCount > 0 ||
      outcomeBundle.learningProfile.usefulRatedCount > 0,
  });

  const dismissedCount = scopedRecs.filter(r => {
    const m = parseStoredRecommendationDecisionMetadata(r.sourceMetadata);
    return (m?.effectiveStatus ?? r.feedbackStatus) === 'dismissed';
  }).length;

  const wm = crypto
    .createHash('sha256')
    .update(
      `PERS|${input.athleteId}|${dataClass}|${effectiveAt}|v${storedState.version}|m:${scopedMatches.length}|s:${scopedSessions.length}|g:${activeGoals.length}|r:${scopedRecs.length}`
    )
    .digest('hex')
    .slice(0, 16);

  return {
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    datasetWatermark: wm,
    generatedAt: new Date().toISOString(),
    maturity,
    identityContext: {
      name: athlete?.name ?? '',
      primarySport: athlete?.primarySport ?? 'Cricket',
      currentCompetitiveRole: athlete?.playingRole ?? null,
      declaredTargetRole: explicitPrefs.development.targetRole,
      battingStyle: athlete?.battingStyle ?? null,
      bowlingStyle: athlete?.bowlingStyle ?? null,
      preferredBattingPosition: athlete?.preferredBattingPosition ?? null,
      experienceLevel: athlete?.experienceLevel ?? null,
      preferredFormats: parseJsonStringArray(athlete?.primaryFormatsJson),
      longTermAmbition: explicitPrefs.development.longTermAmbition,
      roleHistory: storedState.roleHistory,
      roleMismatchOrTransitionDetected: storedState.roleHistory.length > 1,
    },
    developmentContext: {
      primaryPriorities,
      secondaryPriorities,
      shortTermPriorities: scopedRecs
        .filter(r => r.feedbackStatus === 'accepted' || r.feedbackStatus === 'in_progress')
        .slice(0, 3)
        .map(r => r.headline),
      mediumTermObjectives: activeGoals.slice(0, 4).map(g => g.title),
      longTermAmbitions: [
        ...(explicitPrefs.development.longTermAmbition ? [explicitPrefs.development.longTermAmbition] : []),
        ...(explicitPrefs.development.targetRole ? [`Develop toward ${explicitPrefs.development.targetRole}`] : []),
      ],
      developmentPhaseLabel: input.longitudinalState?.developmentPhases?.[0]?.label ?? null,
    },
    goalContext: {
      activeGoalsCount: activeGoals.length,
      achievedGoalsCount: scopedGoals.filter(g => g.goalStatus === 'achieved').length,
      activeGoals: activeGoals.slice(0, 6).map(g => ({
        id: g.id,
        title: g.title,
        category: g.category,
        targetMetric: g.targetMetric,
        progressStatus: g.progressStatus,
        priority: g.priority,
      })),
    },
    performanceCharacteristics: characteristics,
    trainingContext: {
      recordedSessions28d: sess28d.length,
      recordedCricketSessions28d: cricketSess28d,
      recordedPhysicalSessions28d: physicalSess28d,
      load7dAU: loadSummary.load7d,
      load28dAU: loadSummary.load28d,
      acwr: loadSummary.acwr,
      unratedSessionsCount: unratedCount,
      completenessCaveat:
        'Reflects recorded sessions only; unlogged practice cannot be assumed completed or skipped.',
    },
    recoveryAndNutritionContext: {
      sleepAvgHours28d: sleepAvg,
      sleepLoggedDays28d: sleep28d.length,
      nutritionLoggedDays28d: nutDays28d,
      nutritionCompletenessPct: Math.round((nutDays28d / 28) * 100),
    },
    preferenceContext: {
      explicit: explicitPrefs,
      inferredCandidates,
      optionalInferredEnabled: !explicitPrefs.product.disableInferredPersonalization,
      lastResetAt: storedState.lastResetAt,
    },
    practicalConstraints: {
      trainingAvailability: baseConstraints.trainingAvailability,
      trainingLimitationNote: baseConstraints.trainingLimitationNote,
      preferredTrainingDays: baseConstraints.preferredTrainingDays,
      hasClinicianOrActivityRestriction: baseConstraints.hasClinicianOrActivityRestriction,
      hasLimitedAvailability: baseConstraints.hasLimitedAvailability,
      hasFacilityConstraint: baseConstraints.hasFacilityConstraint || hasFacilityFromPref,
      facilityAccessNote: explicitPrefs.development.facilityAccessNote,
      facilityConstraintStatus,
      flags: baseConstraints.constraintFlags,
    },
    decisionAndOutcomeContext: {
      totalRecommendations: scopedRecs.length,
      acceptedCount: outcomeBundle.summaryCounts.acceptedCount,
      dismissedCount,
      implementedCount: outcomeBundle.summaryCounts.implementedCount,
      usefulCount: outcomeBundle.learningProfile.usefulRatedCount,
      recurringPracticalBarriers: outcomeBundle.learningProfile.recurringPracticalBarriers,
      outcomeFavourableObservedCount: outcomeBundle.summaryCounts.favourableObservedCount,
    },
    memoryItems: normalizedMemories,
    knowledgeItems,
    unknownDimensions,
    conflicts,
    explainablePriorities,
    dataCoverage: {
      matches: scopedMatches.length,
      sessions: scopedSessions.length,
      sleep: scopedSleep.length,
      recovery: scopedRecovery.length,
      nutrition: scopedNutrition.length,
      goals: scopedGoals.length,
      recommendations: scopedRecs.length,
    },
    confidence:
      scopedMatches.length >= 6 && sess28d.length >= 6
        ? 'high'
        : scopedMatches.length >= 3 || sess28d.length >= 3
          ? 'moderate'
          : 'insufficient',
    limitations: [
      'Personalization influences priority and relevance framing cleanly and NEVER alters deterministic metric calculations, confidence rubrics, or medical/safety constraints.',
      'Inferred preferences remain unconfirmed until explicitly approved by the athlete.',
      ...(conflicts.length > 0
        ? [`${conflicts.length} knowledge conflict(s) surfaced explicitly without silent overwriting.`]
        : []),
    ],
  };
}
