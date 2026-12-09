'use server';

import { getDb, resolveSqliteClient } from '@/lib/db';
import { getActiveScope } from '@/lib/environment';
import { RateLimitAppError, ValidationAppError } from '@/lib/errors/categories';
import { actionErrorResult } from '@/lib/errors/normalize';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
} from '@/lib/security/rate-limit';
import {
  actionImplementationSchema,
  learningPreferenceResetSchema,
  perceivedUsefulnessSchema,
  reviewDecisionConfirmationSchema,
} from '@/lib/validation/schemas';
import {
  confirmRecommendationReviewDecision,
  evaluateAndPersistOutcomeSnapshots,
  getOutcomeIntelligenceBundle,
  listHistoricalOutcomeSnapshots,
  recordActionImplementation,
  recordPerceivedUsefulnessFeedback,
  resetAthleteLearningPreferences,
  type HistoricalOutcomeSnapshotRecord,
  type OutcomeIntelligenceBundle,
  type RecommendationOutcomeEvidence,
} from '@/services/outcomes';
import type { ActionResult } from '@/types';
import { revalidateAppPaths } from '@/lib/navigation/revalidate';

export async function getOutcomeIntelligenceAction(): Promise<
  ActionResult<{
    bundle: OutcomeIntelligenceBundle;
    history: HistoricalOutcomeSnapshotRecord[];
  }>
> {
  try {
    const scope = await getActiveScope();
    const bundle = getOutcomeIntelligenceBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    const history = listHistoricalOutcomeSnapshots({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 40,
    });
    return { success: true, data: { bundle, history } };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.getOutcomeIntelligence',
      fallbackMessage: 'Unable to load recommendation outcome intelligence.',
    });
  }
}

export async function recordActionImplementationAction(
  rawInput: unknown
): Promise<ActionResult<{ outcome: RecommendationOutcomeEvidence; bundle: OutcomeIntelligenceBundle }>> {
  try {
    const scope = await getActiveScope();
    const rl = consumePersistentRateLimit({
      bucket: 'intelligence_outcomes',
      key: `${scope.userId}:${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        'Rate limit reached for action implementation tracking.'
      );
    }

    const parsed = actionImplementationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationAppError('Invalid action implementation input.', {
        fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
      });
    }

    const outcome = recordActionImplementation({
      ...parsed.data,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    const bundle = getOutcomeIntelligenceBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: { outcome, bundle } };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.recordActionImplementation',
      fallbackMessage: 'Unable to save action implementation record.',
    });
  }
}

export async function recordPerceivedUsefulnessAction(
  rawInput: unknown
): Promise<ActionResult<{ outcome: RecommendationOutcomeEvidence; bundle: OutcomeIntelligenceBundle }>> {
  try {
    const scope = await getActiveScope();
    const rl = consumePersistentRateLimit({
      bucket: 'intelligence_outcomes',
      key: `${scope.userId}:${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        'Rate limit reached for perceived usefulness feedback.'
      );
    }

    const parsed = perceivedUsefulnessSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationAppError('Invalid usefulness feedback input.', {
        fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
      });
    }

    const outcome = recordPerceivedUsefulnessFeedback({
      ...parsed.data,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    const bundle = getOutcomeIntelligenceBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: { outcome, bundle } };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.recordPerceivedUsefulness',
      fallbackMessage: 'Unable to save perceived usefulness feedback.',
    });
  }
}

export async function confirmRecommendationReviewAction(
  rawInput: unknown
): Promise<ActionResult<{ outcome: RecommendationOutcomeEvidence; bundle: OutcomeIntelligenceBundle }>> {
  try {
    const scope = await getActiveScope();
    const rl = consumePersistentRateLimit({
      bucket: 'intelligence_outcomes',
      key: `${scope.userId}:${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        'Rate limit reached for recommendation review confirmation.'
      );
    }

    const parsed = reviewDecisionConfirmationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationAppError('Invalid review decision input.', {
        fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
      });
    }

    const outcome = confirmRecommendationReviewDecision({
      ...parsed.data,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    const bundle = getOutcomeIntelligenceBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: { outcome, bundle } };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.confirmRecommendationReview',
      fallbackMessage: 'Unable to confirm recommendation review decision.',
    });
  }
}

export async function evaluateOutcomeSnapshotsAction(
  force = false
): Promise<
  ActionResult<{
    bundle: OutcomeIntelligenceBundle;
    history: HistoricalOutcomeSnapshotRecord[];
    persistedSnapshotsCount: number;
  }>
> {
  try {
    const scope = await getActiveScope();
    const rl = consumePersistentRateLimit({
      bucket: 'intelligence_outcomes',
      key: `${scope.userId}:${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.trigger,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        'Rate limit reached for outcome snapshot evaluation.'
      );
    }

    const res = evaluateAndPersistOutcomeSnapshots({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      force,
    });
    const history = listHistoricalOutcomeSnapshots({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 40,
    });
    revalidateAppPaths(['/', '/insights', '/goals', '/performance', '/report']);
    return {
      success: true,
      data: {
        bundle: res.bundle,
        history,
        persistedSnapshotsCount: res.persistedSnapshotsCount,
      },
    };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.evaluateOutcomeSnapshots',
      fallbackMessage: 'Unable to evaluate and store outcome snapshots.',
    });
  }
}

export async function resetAthleteLearningPreferencesAction(): Promise<
  ActionResult<{
    resetAt: string;
    bundle: OutcomeIntelligenceBundle;
  }>
> {
  try {
    const scope = await getActiveScope();
    const parsed = learningPreferenceResetSchema.safeParse({ confirmReset: true });
    if (!parsed.success) {
      throw new ValidationAppError('Reset confirmation failed.');
    }
    const db = getDb();
    const sqlite = resolveSqliteClient(db);
    const reset = resetAthleteLearningPreferences({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      db,
      sqlite,
    });
    const bundle = getOutcomeIntelligenceBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/insights', '/goals', '/performance', '/report']);
    return {
      success: true,
      data: {
        resetAt: reset.resetAt,
        bundle,
      },
    };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.resetAthleteLearningPreferences',
      fallbackMessage: 'Unable to reset learned recommendation preferences.',
    });
  }
}
