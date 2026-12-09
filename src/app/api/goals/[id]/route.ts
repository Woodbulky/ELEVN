import { NextRequest, NextResponse } from 'next/server';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { getAuthenticatedUserFromRequest, unauthorizedApiResponse } from '@/lib/auth/session';
import { NotFoundAppError, ValidationAppError } from '@/lib/errors/categories';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  archiveGoalForScope,
  getGoalDetailForScope,
  logGoalProgressEntryForScope,
  refreshGoalProgressForScope,
  toggleGoalLinkForScope,
  updateGoalDetailsForScope,
  verifyAndUpdateGoalStatus,
} from '@/services/goals';
import type { GoalStatus } from '@/types';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withObservedApi('/api/goals/[id]', request, async () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const { id } = await context.params;
    const detail = getGoalDetailForScope({
      goalId: id,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: scope.referenceDate,
    });
    if (!detail) {
      throw new NotFoundAppError(`Goal '${id}' not found in active environment.`);
    }

    return NextResponse.json(
      { success: true, ...detail },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withObservedApi('/api/goals/[id]', request, async () => {
    if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.body;

    const scope = resolveAuthenticatedApiScope(request, body);
    if (!scope.ok) return scope.response;

    const { id } = await context.params;
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'log_progress';

    if (action === 'refresh') {
      const goal = refreshGoalProgressForScope({
        goalId: id,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
      });
      return NextResponse.json({ success: true, goal }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    }

    if (action === 'link' || action === 'unlink' || body.targetType) {
      const goal = toggleGoalLinkForScope({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        payload: {
          goalId: id,
          targetType: body.targetType,
          targetId: body.targetId,
          action: action === 'unlink' ? 'unlink' : 'link',
          contributionNote: body.contributionNote ?? null,
        },
        referenceDate: scope.referenceDate,
      });
      return NextResponse.json({ success: true, goal }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    }

    const goal = logGoalProgressEntryForScope({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      payload: {
        ...body,
        goalId: id,
      },
      referenceDate: scope.referenceDate,
    });
    return NextResponse.json({ success: true, goal }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withObservedApi('/api/goals/[id]', request, async () => {
    if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.body;

    const scope = resolveAuthenticatedApiScope(request, body);
    if (!scope.ok) return scope.response;

    const { id } = await context.params;
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';

    if (action === 'refresh') {
      const goal = refreshGoalProgressForScope({
        goalId: id,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
      });
      return NextResponse.json({ success: true, goal }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    }

    if (typeof body.goalStatus === 'string') {
      const gs = body.goalStatus.trim().toLowerCase();
      if (!['active', 'achieved', 'paused', 'abandoned'].includes(gs)) {
        throw new ValidationAppError(
          `Invalid goalStatus '${gs}'. Expected active, achieved, paused, or abandoned.`
        );
      }
      const goal = verifyAndUpdateGoalStatus({
        goalId: id,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        goalStatus: gs as GoalStatus,
        expectedUpdatedAt:
          typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt.trim() : undefined,
        referenceDate: scope.referenceDate,
      });
      return NextResponse.json({ success: true, goal }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    }

    const goal = updateGoalDetailsForScope({
      goalId: id,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      patch: body,
      referenceDate: scope.referenceDate,
    });
    return NextResponse.json({ success: true, goal }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  });
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withObservedApi('/api/goals/[id]', request, async () => {
    if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const { id } = await context.params;
    archiveGoalForScope({
      goalId: id,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });

    return NextResponse.json(
      { success: true, archivedId: id },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
