'use server';

import { and, desc, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { getDb, schema } from '@/lib/db';
import type { AthleteGoal } from '@/lib/db/schema';
import { ValidationAppError } from '@/lib/errors/categories';
import { actionErrorResult } from '@/lib/errors/normalize';
import { getAthlete } from './profile';
import { getActiveScope } from '@/lib/environment';
import {
  archiveGoalForScope,
  createGoalForScope,
  evaluateAllGoalsProgress,
  getGoalDetailForScope,
  logGoalProgressEntryForScope,
  refreshGoalProgressForScope,
  toggleGoalLinkForScope,
  updateGoalDetailsForScope,
  verifyAndUpdateGoalStatus,
  type GoalDetailBundleDTO,
  type GoalEvaluationDTO,
} from '@/services/goals';
import type {
  ActionResult,
  GoalCategory,
  GoalDomain,
  GoalPriority,
  GoalStatus,
  ImprovementDirection,
} from '@/types';

export interface CreateGoalInput {
  date?: string;
  startDate?: string;
  title: string;
  description?: string;
  notes?: string;
  domain?: GoalDomain;
  category?: GoalCategory;
  priority?: GoalPriority;
  improvementDirection?: ImprovementDirection;
  isNumeric?: boolean;
  targetMetric?: string;
  unit?: string;
  relevantMetrics?: string[];
  baselineValue?: number | null;
  targetValue?: number | null;
  currentValue?: number | null;
  targetDate?: string;
  dateRangeStart?: string;
  dateRangeEnd?: string;
  dataSourceLabel?: string;
  ballType?: string;
  pitchType?: string;
  matchEnvironment?: string;
  format?: string;
  targetOvers?: number;
  measurementUnits?: string;
}

function revalidateGoalPaths(goalId?: string) {
  revalidatePath('/goals');
  revalidatePath('/profile');
  revalidatePath('/');
  revalidatePath('/insights');
  if (goalId) {
    revalidatePath(`/goals/${goalId}`);
  }
}

export async function createAthleteGoal(input: CreateGoalInput): Promise<ActionResult<AthleteGoal>> {
  try {
    const scope = await getActiveScope();
    const { row } = createGoalForScope(
      {
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        defaultAthleteName: scope.mode === 'demo' ? 'Demo Athlete' : '',
      },
      input
    );
    revalidateGoalPaths(row.id);
    return { success: true, data: row };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.createAthleteGoal',
      fallbackMessage: 'Failed to create athlete goal.',
    });
  }
}

export async function getAthleteGoals(): Promise<ActionResult<AthleteGoal[]>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    if (!athlete) return { success: true, data: [] };

    const goals = db
      .select()
      .from(schema.athleteGoals)
      .where(
        and(
          eq(schema.athleteGoals.athleteId, athlete.id),
          eq(schema.athleteGoals.dataClass, scope.dataClass),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.athleteGoals.date))
      .all();

    return { success: true, data: goals };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getAthleteGoals',
      fallbackMessage: 'Failed to load goals.',
    });
  }
}

export async function getGoalsWithProgress(options?: {
  category?: GoalCategory;
  status?: GoalStatus;
}): Promise<ActionResult<GoalEvaluationDTO[]>> {
  try {
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    if (!athlete) return { success: true, data: [] };

    const evals = evaluateAllGoalsProgress({
      athleteId: athlete.id,
      dataClass: scope.dataClass,
      category: options?.category,
      status: options?.status,
    });
    return { success: true, data: evals };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getGoalsWithProgress',
      fallbackMessage: 'Failed to evaluate goals progress.',
    });
  }
}

export async function getGoalDetail(goalId: string): Promise<ActionResult<GoalDetailBundleDTO | null>> {
  try {
    if (!goalId || !goalId.trim()) {
      throw new ValidationAppError('Goal ID is required.');
    }
    const scope = await getActiveScope();
    const detail = getGoalDetailForScope({
      goalId: goalId.trim(),
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    return { success: true, data: detail };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getGoalDetail',
      fallbackMessage: 'Failed to load goal details.',
    });
  }
}

export async function updateGoalStatus(
  goalId: string,
  goalStatus: GoalStatus,
  expectedUpdatedAt?: string
): Promise<ActionResult<GoalEvaluationDTO>> {
  try {
    if (!goalId || !goalId.trim()) {
      throw new ValidationAppError('Goal ID is required.');
    }
    const scope = await getActiveScope();

    const updated = verifyAndUpdateGoalStatus({
      goalId: goalId.trim(),
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      goalStatus,
      expectedUpdatedAt,
    });
    revalidateGoalPaths(updated.id);
    return { success: true, data: updated };
  } catch (error: unknown) {
    return actionErrorResult(error, {
      operation: 'actions.updateGoalStatus',
      fallbackMessage: 'Failed to update goal status.',
    });
  }
}

export async function updateGoalDetails(
  goalId: string,
  patch: Record<string, unknown>
): Promise<ActionResult<GoalEvaluationDTO>> {
  try {
    if (!goalId || !goalId.trim()) {
      throw new ValidationAppError('Goal ID is required.');
    }
    const scope = await getActiveScope();
    const updated = updateGoalDetailsForScope({
      goalId: goalId.trim(),
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      patch,
    });
    revalidateGoalPaths(updated.id);
    return { success: true, data: updated };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.updateGoalDetails',
      fallbackMessage: 'Failed to update goal details.',
    });
  }
}

export async function logGoalProgressEntry(input: {
  goalId: string;
  recordedDate: string;
  entryType?: 'manual' | 'milestone' | 'status_note';
  value?: number | null;
  unit?: string | null;
  note?: string | null;
  dataSourceLabel?: string | null;
}): Promise<ActionResult<GoalEvaluationDTO>> {
  try {
    const scope = await getActiveScope();
    const updated = logGoalProgressEntryForScope({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      payload: input,
    });
    revalidateGoalPaths(updated.id);
    return { success: true, data: updated };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.logGoalProgressEntry',
      fallbackMessage: 'Failed to log goal progress entry.',
    });
  }
}

export async function refreshGoalProgress(goalId: string): Promise<ActionResult<GoalEvaluationDTO>> {
  try {
    if (!goalId || !goalId.trim()) {
      throw new ValidationAppError('Goal ID is required.');
    }
    const scope = await getActiveScope();
    const updated = refreshGoalProgressForScope({
      goalId: goalId.trim(),
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateGoalPaths(updated.id);
    return { success: true, data: updated };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.refreshGoalProgress',
      fallbackMessage: 'Failed to refresh goal telemetry.',
    });
  }
}

export async function toggleGoalLink(input: {
  goalId: string;
  targetType: 'session' | 'match';
  targetId: string;
  action: 'link' | 'unlink';
  contributionNote?: string | null;
}): Promise<ActionResult<GoalEvaluationDTO>> {
  try {
    const scope = await getActiveScope();
    const updated = toggleGoalLinkForScope({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      payload: input,
    });
    revalidateGoalPaths(updated.id);
    return { success: true, data: updated };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.toggleGoalLink',
      fallbackMessage: 'Failed to update activity/match goal link.',
    });
  }
}

export async function archiveAthleteGoal(goalId: string): Promise<ActionResult<{ id: string }>> {
  try {
    if (!goalId || !goalId.trim()) {
      throw new ValidationAppError('Goal ID is required.');
    }
    const scope = await getActiveScope();
    archiveGoalForScope({
      goalId: goalId.trim(),
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    revalidateGoalPaths(goalId.trim());
    return { success: true, data: { id: goalId.trim() } };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.archiveAthleteGoal',
      fallbackMessage: 'Failed to archive goal.',
    });
  }
}
