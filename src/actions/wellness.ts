'use server';

import { actionErrorResult } from '@/lib/errors/normalize';
import {
  revalidateAppPaths,
  WELLNESS_MUTATION_REVALIDATE_PATHS,
} from '@/lib/navigation/revalidate';
import { getActiveScope } from '@/lib/environment';
import {
  createNutritionRecordForScope,
  createRecoveryRecordForScope,
  createSleepRecordForScope,
  deleteNutritionRecordForScope,
  deleteRecoveryRecordForScope,
  deleteSleepRecordForScope,
  getNutritionRecordForScope,
  getNutritionRecordsForScope,
  getRecoveryRecordForScope,
  getRecoveryRecordsForScope,
  getSleepRecordForScope,
  getSleepRecordsForScope,
  updateNutritionRecordForScope,
  updateRecoveryRecordForScope,
  updateSleepRecordForScope,
} from '@/services/data';
import type { ActionResult } from '@/types';
import type { NutritionRecord, RecoveryRecord, SleepRecord } from '@/lib/db/schema';

export interface SleepInput {
  date: string;
  durationHours: number;
  quality?: number;
  bedtime?: string;
  wakeTime?: string;
  notes?: string;
  deepSleepMinutes?: number;
  remSleepMinutes?: number;
  lightSleepMinutes?: number;
  sleepEfficiencyPct?: number;
  sleepScore?: number;
  expectedUpdatedAt?: string;
}

export async function createSleepRecord(input: SleepInput): Promise<ActionResult<SleepRecord>> {
  try {
    const scope = await getActiveScope();
    const res = await createSleepRecordForScope(input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.createSleepRecord',
      fallbackMessage: 'Failed to save sleep record.',
    });
  }
}

export async function updateSleepRecord(
  recordId: string,
  input: SleepInput
): Promise<ActionResult<SleepRecord>> {
  try {
    const scope = await getActiveScope();
    const res = await updateSleepRecordForScope(recordId, input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.updateSleepRecord',
      fallbackMessage: 'Failed to update sleep record.',
    });
  }
}

export async function deleteSleepRecord(recordId: string): Promise<ActionResult<void>> {
  try {
    const scope = await getActiveScope();
    const res = await deleteSleepRecordForScope(recordId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.deleteSleepRecord',
      fallbackMessage: 'Failed to delete sleep record.',
    });
  }
}

export async function getSleepRecord(recordId: string): Promise<ActionResult<SleepRecord>> {
  try {
    const scope = await getActiveScope();
    return await getSleepRecordForScope(recordId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getSleepRecord',
      fallbackMessage: 'Failed to load sleep record.',
    });
  }
}

export async function getSleepRecords(): Promise<ActionResult<SleepRecord[]>> {
  try {
    const scope = await getActiveScope();
    return await getSleepRecordsForScope({ athleteId: scope.athleteId, dataClass: scope.dataClass });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getSleepRecords',
      fallbackMessage: 'Failed to load sleep records.',
    });
  }
}

export interface RecoveryInput {
  date: string;
  energy: number;
  fatigue: number;
  soreness: number;
  stress: number;
  notes?: string;
  restingHrBpm?: number;
  hrvMs?: number;
  readinessScore?: number;
  spo2Pct?: number;
  expectedUpdatedAt?: string;
}

export async function createRecoveryRecord(
  input: RecoveryInput
): Promise<ActionResult<RecoveryRecord>> {
  try {
    const scope = await getActiveScope();
    const res = await createRecoveryRecordForScope(input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.createRecoveryRecord',
      fallbackMessage: 'Failed to save recovery record.',
    });
  }
}

export async function updateRecoveryRecord(
  recordId: string,
  input: RecoveryInput
): Promise<ActionResult<RecoveryRecord>> {
  try {
    const scope = await getActiveScope();
    const res = await updateRecoveryRecordForScope(recordId, input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.updateRecoveryRecord',
      fallbackMessage: 'Failed to update recovery record.',
    });
  }
}

export async function deleteRecoveryRecord(recordId: string): Promise<ActionResult<void>> {
  try {
    const scope = await getActiveScope();
    const res = await deleteRecoveryRecordForScope(recordId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.deleteRecoveryRecord',
      fallbackMessage: 'Failed to delete recovery record.',
    });
  }
}

export async function getRecoveryRecord(recordId: string): Promise<ActionResult<RecoveryRecord>> {
  try {
    const scope = await getActiveScope();
    return await getRecoveryRecordForScope(recordId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getRecoveryRecord',
      fallbackMessage: 'Failed to load recovery record.',
    });
  }
}

export async function getRecoveryRecords(): Promise<ActionResult<RecoveryRecord[]>> {
  try {
    const scope = await getActiveScope();
    return await getRecoveryRecordsForScope({ athleteId: scope.athleteId, dataClass: scope.dataClass });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getRecoveryRecords',
      fallbackMessage: 'Failed to load recovery records.',
    });
  }
}

export interface NutritionInput {
  date: string;
  mealType?: 'daily_total' | 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'pre_match' | 'post_match';
  calories?: number;
  proteinG?: number;
  carbohydratesG?: number;
  fatG?: number;
  fiberG?: number;
  waterMl?: number;
  notes?: string;
  measurementUnits?: string | Record<string, string>;
  expectedUpdatedAt?: string;
}

export async function createNutritionRecord(
  input: NutritionInput
): Promise<ActionResult<NutritionRecord>> {
  try {
    const scope = await getActiveScope();
    const res = await createNutritionRecordForScope(input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.createNutritionRecord',
      fallbackMessage: 'Failed to save nutrition record.',
    });
  }
}

export async function updateNutritionRecord(
  recordId: string,
  input: NutritionInput
): Promise<ActionResult<NutritionRecord>> {
  try {
    const scope = await getActiveScope();
    const res = await updateNutritionRecordForScope(recordId, input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.updateNutritionRecord',
      fallbackMessage: 'Failed to update nutrition record.',
    });
  }
}

export async function deleteNutritionRecord(recordId: string): Promise<ActionResult<void>> {
  try {
    const scope = await getActiveScope();
    const res = await deleteNutritionRecordForScope(recordId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(WELLNESS_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.deleteNutritionRecord',
      fallbackMessage: 'Failed to delete nutrition record.',
    });
  }
}

export async function getNutritionRecord(recordId: string): Promise<ActionResult<NutritionRecord>> {
  try {
    const scope = await getActiveScope();
    return await getNutritionRecordForScope(recordId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getNutritionRecord',
      fallbackMessage: 'Failed to load nutrition record.',
    });
  }
}

export async function getNutritionRecords(): Promise<ActionResult<NutritionRecord[]>> {
  try {
    const scope = await getActiveScope();
    return await getNutritionRecordsForScope({ athleteId: scope.athleteId, dataClass: scope.dataClass });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getNutritionRecords',
      fallbackMessage: 'Failed to load nutrition records.',
    });
  }
}
