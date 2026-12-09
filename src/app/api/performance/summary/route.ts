import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { withObservedApi } from '@/lib/errors/request-context';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { loadWorkspace } from '@/services/reporting/workspace';
import { generateGroundedReportNarrative } from '@/services/reporting/narrative';

export const dynamic = 'force-dynamic';

const summaryRequestSchema = z.object({
  query: z.record(z.string(), z.string()).optional(),
  allowAi: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  return withObservedApi('/api/performance/summary', req, async () => {
    const scope = resolveAuthenticatedApiScope(req);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'performance:summary',
      key: `${scope.user.id}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const parsed = await parseJsonRequestBody(req);
    if (!parsed.ok) return parsed.response;

    const checked = summaryRequestSchema.safeParse(parsed.body);
    if (!checked.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid report summary request payload.', category: 'VALIDATION_ERROR' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const q = { ...(checked.data.query ?? {}), view: 'reports' };
    const ws = await loadWorkspace(q, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      mode: scope.env,
      userId: scope.user.id,
      userName: scope.user.name,
      userEmail: scope.user.email,
    });

    if ('error' in ws) {
      return NextResponse.json(
        { success: false, error: ws.error, category: 'VALIDATION_ERROR' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const summary = await generateGroundedReportNarrative(ws, {
      allowAi: checked.data.allowAi !== false,
    });

    return NextResponse.json(
      { success: true, summary },
      { status: 200, headers: { 'Cache-Control': 'private, no-store' } }
    );
  });
}
