'use server';

import { revalidatePath } from 'next/cache';
import { getActiveScope } from '@/lib/environment';
import { actionErrorResult } from '@/lib/errors/normalize';
import {
  completeOnboardingForScope,
  dismissGuidanceForScope,
  getOnboardingStateForScope,
  saveOnboardingStepForScope,
  type OnboardingStateDTO,
} from '@/services/onboarding/onboarding-service';
import type { ActionResult } from '@/types';

export async function getOnboardingState(): Promise<ActionResult<OnboardingStateDTO>> {
  try {
    const scope = await getActiveScope();
    const state = getOnboardingStateForScope({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      userId: scope.userId,
    });
    return { success: true, data: state };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getOnboardingState',
      fallbackMessage: 'Failed to load athlete onboarding status.',
    });
  }
}

export async function saveOnboardingStep(input: {
  step: number;
  currentStep?: number;
  data: Record<string, unknown>;
}): Promise<ActionResult<OnboardingStateDTO>> {
  try {
    const scope = await getActiveScope();
    const state = saveOnboardingStepForScope(
      {
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        userId: scope.userId,
      },
      input
    );
    revalidatePath('/');
    revalidatePath('/onboarding');
    revalidatePath('/profile');
    return { success: true, data: state };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.saveOnboardingStep',
      fallbackMessage: 'Failed to save onboarding progress.',
    });
  }
}

export async function completeOnboarding(input: Record<string, unknown>): Promise<ActionResult<OnboardingStateDTO>> {
  try {
    const scope = await getActiveScope();
    const state = completeOnboardingForScope(
      {
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        userId: scope.userId,
      },
      input
    );
    revalidatePath('/');
    revalidatePath('/onboarding');
    revalidatePath('/profile');
    revalidatePath('/insights');
    return { success: true, data: state };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.completeOnboarding',
      fallbackMessage: 'Failed to complete onboarding.',
    });
  }
}

export async function dismissFirstTimeGuidance(): Promise<ActionResult<OnboardingStateDTO>> {
  try {
    const scope = await getActiveScope();
    const state = dismissGuidanceForScope({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      userId: scope.userId,
    });
    revalidatePath('/');
    return { success: true, data: state };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.dismissFirstTimeGuidance',
      fallbackMessage: 'Failed to dismiss guide.',
    });
  }
}
