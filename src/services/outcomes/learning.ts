import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { runWriteTransaction, schema } from '@/lib/db';
import type { AnalyticsDb } from '@/services/analytics';
import { CATEGORY_LABELS } from '@/services/decisions/registry';
import type { RecommendationCategoryCode } from '@/services/decisions/types';
import { parseStoredRecommendationDecisionMetadata } from '@/services/decisions/context';
import type { DataClass } from '@/types';
import { inferCategoryCodeFromRecommendation } from './evaluation-plans';
import { parseStoredOutcomeTracking } from './engine';
import type {
  AthleteLearningPreferenceProfile,
  RecommendationOutcomeEvidence,
} from './types';

export function computeAthleteLearningProfile(input: {
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  evaluations: RecommendationOutcomeEvidence[];
  rawRecommendations: Array<typeof schema.recommendations.$inferSelect>;
  overrideState?: {
    resetAt?: string | null;
    suppressedTopics?: string[];
  } | null;
}): AthleteLearningPreferenceProfile {
  const { athleteId, dataClass, evaluations, rawRecommendations, overrideState } = input;
  const resetAfter = overrideState?.resetAt ?? null;

  const eligibleRecs = resetAfter
    ? rawRecommendations.filter(r => (r.updatedAt ?? r.createdAt ?? r.date) >= resetAfter)
    : rawRecommendations;
  const eligibleEvals = resetAfter
    ? evaluations.filter(e => e.evaluatedAt >= resetAfter)
    : evaluations;

  const barrierCounts = new Map<string, number>();
  const catStats = new Map<
    RecommendationCategoryCode,
    {
      accepted: number;
      dismissed: number;
      useful: number;
      notPractical: number;
    }
  >();

  for (const code of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as RecommendationCategoryCode[]) {
    catStats.set(code, { accepted: 0, dismissed: 0, useful: 0, notPractical: 0 });
  }

  let acceptedCount = 0;
  let implementedCount = 0;
  let usefulRatedCount = 0;

  for (const r of eligibleRecs) {
    const code = inferCategoryCodeFromRecommendation(r);
    const stat = catStats.get(code)!;
    const decMeta = parseStoredRecommendationDecisionMetadata(r.sourceMetadata);
    const outMeta = parseStoredOutcomeTracking(r.sourceMetadata);
    const status = decMeta?.effectiveStatus ?? r.feedbackStatus;

    if (status === 'accepted' || status === 'in_progress' || status === 'completed') {
      acceptedCount += 1;
      stat.accepted += 1;
    }
    if (status === 'dismissed') {
      stat.dismissed += 1;
    }
    if (
      decMeta?.feedbackCategory === 'not_practical' ||
      outMeta?.perceivedFeedback?.usefulness === 'not_practical' ||
      outMeta?.perceivedFeedback?.usefulness === 'conflicting_priorities'
    ) {
      stat.notPractical += 1;
      const barrierLabel =
        outMeta?.implementation?.practicalConstraints ||
        decMeta?.feedbackCategory ||
        'Schedule or practicality barrier';
      barrierCounts.set(barrierLabel, (barrierCounts.get(barrierLabel) ?? 0) + 1);
    }
    if (
      outMeta?.perceivedFeedback?.usefulness === 'useful' ||
      outMeta?.perceivedFeedback?.usefulness === 'somewhat_useful'
    ) {
      usefulRatedCount += 1;
      stat.useful += 1;
    }
  }

  for (const ev of eligibleEvals) {
    if (
      ev.implementation.status === 'implemented' ||
      ev.implementation.status === 'partially_implemented' ||
      ev.implementation.status === 'modified'
    ) {
      implementedCount += 1;
    }
  }

  const categorySignals = (['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as RecommendationCategoryCode[])
    .map(code => {
      const s = catStats.get(code)!;
      // Conservative deterministic relevance nudge strictly bounded in [-10, +10].
      // Safeguard: Categories D (Workload/Safety) & H (Data Collection) never get negative suppression below -2!
      const rawScore = s.useful * 3 + Math.min(2, s.accepted) * 1 - s.notPractical * 3 - Math.min(2, s.dismissed);
      const bounded =
        code === 'D' || code === 'H'
          ? Math.max(-2, Math.min(8, rawScore))
          : Math.max(-10, Math.min(10, rawScore));

      let rationale = `Category ${code} (${CATEGORY_LABELS[code]}): ${s.accepted} accepted, ${s.useful} useful, ${s.notPractical} impractical/dismissed.`;
      if (code === 'D' || code === 'H') {
        rationale += ' Safety & data-quality topics are shielded from negative suppression.';
      }
      return {
        categoryCode: code,
        acceptedCount: s.accepted,
        dismissedCount: s.dismissed,
        usefulCount: s.useful,
        notPracticalCount: s.notPractical,
        relevanceAdjustment: bounded,
        rationale,
      };
    })
    .filter(c => c.acceptedCount + c.dismissedCount + c.usefulCount + c.notPracticalCount > 0);

  return {
    athleteId,
    dataClass,
    updatedAt: new Date().toISOString(),
    resettableNote: resetAfter
      ? `Learned preferences reflect feedback recorded since reset on ${resetAfter.slice(0, 10)}.`
      : 'Deterministic preference summary across recorded recommendation history (reviewable and resettable anytime).',
    totalRecommendationsEvaluated: eligibleEvals.length,
    acceptedCount,
    implementedCount,
    usefulRatedCount,
    recurringPracticalBarriers: [...barrierCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k, count]) => `${k} (${count}x)`),
    preferredMonitoringHorizons: ['fourteen_day_review', 'twenty_eight_day_review'],
    categorySignals,
    suppressedManualTopicOverrides: overrideState?.suppressedTopics ?? [],
    safeguardsApplied: [
      'Relevance nudges are capped at [-10, +10] advisory priority weight only.',
      'Historical acceptance or feedback never modifies statistical evidence, confidence, or ML eligibility.',
      'Workload management (Category D) and data-collection gaps (Category H) are shielded from suppression.',
      'Zero autonomous goal edits, training prescriptions, or reinforcement-learning bandits.',
    ],
  };
}

export function loadLearningPreferenceOverride(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO'
): { resetAt?: string | null; suppressedTopics?: string[] } | null {
  const row = db
    .select()
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, athleteId),
        eq(schema.intelligenceJobs.dataClass, dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'learning_preferences'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .orderBy(desc(schema.intelligenceJobs.updatedAt))
    .get();

  if (!row?.resultSummaryJson) return null;
  try {
    return JSON.parse(row.resultSummaryJson) as {
      resetAt?: string | null;
      suppressedTopics?: string[];
    };
  } catch {
    return null;
  }
}

export function resetAthleteLearningPreferences(input: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  db: AnalyticsDb;
  sqlite: Database.Database;
}): { resetAt: string } {
  const nowIso = new Date().toISOString();
  const dedupeKey = `LEARN_PREF_RESET|${input.athleteId}|${input.dataClass}`;

  runWriteTransaction(input.sqlite, () => {
    const existing = input.db
      .select()
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.athleteId, input.athleteId),
          eq(schema.intelligenceJobs.dataClass, input.dataClass),
          eq(schema.intelligenceJobs.dedupeKey, dedupeKey)
        )
      )
      .get();

    const payload = JSON.stringify({ resetAt: nowIso, suppressedTopics: [] });
    if (existing) {
      input.db
        .update(schema.intelligenceJobs)
        .set({
          resultSummaryJson: payload,
          completedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(schema.intelligenceJobs.id, existing.id))
        .run();
    } else {
      input.db
        .insert(schema.intelligenceJobs)
        .values({
          id: crypto.randomUUID(),
          athleteId: input.athleteId,
          dataClass: input.dataClass,
          triggerType: 'EVENT',
          eventName: 'outcomes.preferences_reset',
          targetDomain: 'learning_preferences',
          targetEntityId: input.athleteId,
          periodKey: nowIso.slice(0, 10),
          dedupeKey,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 1,
          payloadJson: JSON.stringify({ action: 'reset' }),
          resultSummaryJson: payload,
          scheduledFor: nowIso,
          startedAt: nowIso,
          completedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    }
  });

  return { resetAt: nowIso };
}
