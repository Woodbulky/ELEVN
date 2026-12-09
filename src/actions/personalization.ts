'use server';

import { getActiveScope } from '@/lib/environment';
import { RateLimitAppError, ValidationAppError } from '@/lib/errors/categories';
import { actionErrorResult } from '@/lib/errors/normalize';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
} from '@/lib/security/rate-limit';
import {
  athleteMemoryActionSchema,
  inferredPreferenceDecisionSchema,
  personalizationPreferencesPatchSchema,
  personalizationResetSchema,
  roleTransitionConfirmationSchema,
} from '@/lib/validation/schemas';
import {
  buildUnifiedAthleteIntelligenceProfile,
  confirmAthleteRoleTransition,
  manageAthleteMemoryItem,
  manageInferredPreferenceDecision,
  resetAthletePersonalizationPreferences,
  saveAthleteExplicitPreferences,
  type AthleteIntelligenceProfile,
} from '@/services/personalization';
import type { ActionResult } from '@/types';
import { revalidateAppPaths } from '@/lib/navigation/revalidate';

export async function getPersonalizationProfileAction(): Promise<
  ActionResult<AthleteIntelligenceProfile>
> {
  try {
    const scope = await getActiveScope();
    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    return { success: true, data: profile };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.getPersonalizationProfile',
      fallbackMessage: 'Unable to load athlete intelligence profile.',
    });
  }
}

export async function updatePersonalizationPreferencesAction(
  rawInput: unknown
): Promise<ActionResult<AthleteIntelligenceProfile>> {
  try {
    const scope = await getActiveScope();
    const rl = consumePersistentRateLimit({
      bucket: 'personalization_profile',
      key: `${scope.userId}:${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.onboarding,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(rl.retryAfterSeconds, 'Rate limit exceeded for preference updates.');
    }
    const parsed = personalizationPreferencesPatchSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationAppError('Invalid personalization preferences input.', {
        fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
      });
    }
    saveAthleteExplicitPreferences({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      patch: parsed.data,
    });
    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/profile', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: profile };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.updatePersonalizationPreferences',
      fallbackMessage: 'Unable to update athlete intelligence preferences.',
    });
  }
}

export async function confirmRoleTransitionAction(
  rawInput: unknown
): Promise<ActionResult<AthleteIntelligenceProfile>> {
  try {
    const scope = await getActiveScope();
    const parsed = roleTransitionConfirmationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationAppError('Invalid role transition payload.', {
        fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
      });
    }
    confirmAthleteRoleTransition({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      ...parsed.data,
    });
    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/profile', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: profile };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.confirmRoleTransition',
      fallbackMessage: 'Unable to confirm competitive role transition.',
    });
  }
}

export async function manageAthleteMemoryAction(
  rawInput: unknown
): Promise<ActionResult<AthleteIntelligenceProfile>> {
  try {
    const scope = await getActiveScope();
    const parsed = athleteMemoryActionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationAppError('Invalid athlete memory operation.', {
        fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
      });
    }
    manageAthleteMemoryItem({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      action: parsed.data.memoryAction,
      memoryId: parsed.data.memoryId,
      category: parsed.data.category,
      statement: parsed.data.statement,
      expiresAt: parsed.data.expiresAt,
    });
    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/profile', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: profile };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.manageAthleteMemory',
      fallbackMessage: 'Unable to update athlete memory note.',
    });
  }
}

export async function reviewInferredPreferenceAction(
  rawInput: unknown
): Promise<ActionResult<AthleteIntelligenceProfile>> {
  try {
    const scope = await getActiveScope();
    const parsed = inferredPreferenceDecisionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ValidationAppError('Invalid inferred preference review payload.', {
        fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
      });
    }
    manageInferredPreferenceDecision({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      ...parsed.data,
    });
    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/profile', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: profile };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.reviewInferredPreference',
      fallbackMessage: 'Unable to review inferred preference.',
    });
  }
}

export async function resetPersonalizationAction(
  clearOptionalMemories = true
): Promise<ActionResult<AthleteIntelligenceProfile>> {
  try {
    const scope = await getActiveScope();
    const parsed = personalizationResetSchema.safeParse({
      confirmReset: true,
      clearOptionalMemories,
    });
    if (!parsed.success) {
      throw new ValidationAppError('Reset confirmation failed.');
    }
    resetAthletePersonalizationPreferences({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      clearOptionalMemories,
    });
    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateAppPaths(['/', '/profile', '/insights', '/goals', '/performance', '/report']);
    return { success: true, data: profile };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'actions.resetPersonalization',
      fallbackMessage: 'Unable to reset athlete personalization preferences.',
    });
  }
}
