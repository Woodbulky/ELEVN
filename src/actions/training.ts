'use server';

import { actionErrorResult } from '@/lib/errors/normalize';
import {
  revalidateAppPaths,
  TRAINING_MUTATION_REVALIDATE_PATHS,
} from '@/lib/navigation/revalidate';
import { propagateEntityMutationToRecommendations } from '@/services/data/intelligence-propagation';
import { getActiveScope } from '@/lib/environment';
import {
  createTrainingSessionForScope,
  deleteTrainingSessionForScope,
  getTrainingSessionForScope,
  getTrainingSessionsForScope,
  updateTrainingSessionForScope,
} from '@/services/data';
import type { ActionResult } from '@/types';
import type { ActivitySession } from '@/lib/db/schema';

export interface TrainingInput {
  date: string;
  startTime?: string;
  durationMinutes: number;
  activityType: string;
  intensity?: string;
  rpe: number | null;
  notes?: string;
  goalId?: string;
  ballsFaced?: number;
  oversBowled?: number;
  distanceMeters?: number;
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  activeCaloriesKcal?: number;
  expectedUpdatedAt?: string;
}

export async function createTrainingSession(input: TrainingInput): Promise<ActionResult<ActivitySession>> {
  try {
    const scope = await getActiveScope();
    const res = await createTrainingSessionForScope(input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(TRAINING_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.createTrainingSession',
      fallbackMessage: 'Failed to create training session.',
    });
  }
}

export async function updateTrainingSession(
  sessionId: string,
  input: TrainingInput
): Promise<ActionResult<ActivitySession>> {
  try {
    const scope = await getActiveScope();
    const res = await updateTrainingSessionForScope(sessionId, input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) {
      revalidateAppPaths([...TRAINING_MUTATION_REVALIDATE_PATHS, `/training/${sessionId}`]);
    }
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.updateTrainingSession',
      fallbackMessage: 'Failed to update training session.',
    });
  }
}

export async function getTrainingSessions(): Promise<ActionResult<ActivitySession[]>> {
  try {
    const scope = await getActiveScope();
    return await getTrainingSessionsForScope({ athleteId: scope.athleteId, dataClass: scope.dataClass });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getTrainingSessions',
      fallbackMessage: 'Failed to load training sessions.',
    });
  }
}

export async function getTrainingSession(
  sessionId: string
): Promise<ActionResult<ActivitySession & { goalId?: string | null }>> {
  try {
    const scope = await getActiveScope();
    return await getTrainingSessionForScope(sessionId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getTrainingSession',
      fallbackMessage: 'Failed to load training session.',
    });
  }
}

export async function deleteTrainingSession(id: string): Promise<ActionResult<void>> {
  try {
    const scope = await getActiveScope();
    const res = await deleteTrainingSessionForScope(id, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) {
      if (scope.dataClass === 'REAL' || scope.dataClass === 'DEMO') {
        propagateEntityMutationToRecommendations({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          entityKind: 'session',
          entityId: id,
          changeType: 'deleted',
        });
      }
      revalidateAppPaths([...TRAINING_MUTATION_REVALIDATE_PATHS, `/training/${id}`]);
    }
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.deleteTrainingSession',
      fallbackMessage: 'Failed to delete training session.',
    });
  }
}
