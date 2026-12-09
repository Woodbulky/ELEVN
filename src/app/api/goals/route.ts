import { NextRequest, NextResponse } from 'next/server';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { getAuthenticatedUserFromRequest, unauthorizedApiResponse } from '@/lib/auth/session';
import { ValidationAppError } from '@/lib/errors/categories';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  createGoalForScope,
  evaluateAllGoalsProgress,
  getGoalCategoryDefinition,
  verifyAndUpdateGoalStatus,
} from '@/services/goals';
import type { GoalCategory, GoalGroup, GoalStatus } from '@/types';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/goals', request, () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const statusParam = sp.get('status')?.trim().toLowerCase();
    if (statusParam && !['active', 'achieved', 'paused', 'abandoned'].includes(statusParam)) {
      return NextResponse.json(
        {
          success: false,
          error: `Invalid status '${statusParam}'. Expected active, achieved, paused, or abandoned.`,
          category: 'VALIDATION_ERROR',
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const categoryParam = sp.get('category')?.trim().toLowerCase() as GoalCategory | undefined;
    const groupParam = sp.get('group')?.trim().toLowerCase() as GoalGroup | undefined;

    let goals = evaluateAllGoalsProgress({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: scope.referenceDate,
      category: categoryParam,
      status: statusParam ? (statusParam as GoalStatus) : undefined,
    });

    if (groupParam) {
      goals = goals.filter(g => getGoalCategoryDefinition(g.category).group === groupParam);
    }

    return NextResponse.json(
      {
        success: true,
        scope: {
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          env: scope.env,
        },
        goals,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/goals', request, async () => {
    if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.body;

    const scope = resolveAuthenticatedApiScope(request, body);
    if (!scope.ok) return scope.response;

    const { evaluation } = createGoalForScope(
      {
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        defaultAthleteName: scope.env === 'demo' ? 'Demo Athlete' : scope.user.name,
      },
      body
    );

    return NextResponse.json(
      { success: true, goal: evaluation },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function PATCH(request: NextRequest) {
  return withObservedApi('/api/goals', request, async () => {
    if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.body;

    const scope = resolveAuthenticatedApiScope(request, body);
    if (!scope.ok) return scope.response;

    const goalId = typeof body.goalId === 'string' ? body.goalId.trim() : '';
    const goalStatus = typeof body.goalStatus === 'string' ? body.goalStatus.trim().toLowerCase() : '';
    const expectedUpdatedAt =
      typeof body.expectedUpdatedAt === 'string' && body.expectedUpdatedAt.trim()
        ? body.expectedUpdatedAt.trim()
        : undefined;
    if (!goalId) {
      throw new ValidationAppError('goalId is required.');
    }
    if (!['active', 'achieved', 'paused', 'abandoned'].includes(goalStatus)) {
      throw new ValidationAppError(
        `Invalid goalStatus '${goalStatus}'. Expected active, achieved, paused, or abandoned.`
      );
    }

    const updated = verifyAndUpdateGoalStatus({
      goalId,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      goalStatus: goalStatus as GoalStatus,
      expectedUpdatedAt,
      referenceDate: scope.referenceDate,
    });

    return NextResponse.json(
      { success: true, goal: updated },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
