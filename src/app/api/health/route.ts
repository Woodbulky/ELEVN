import { NextRequest, NextResponse } from 'next/server';
import { getSqlite } from '@/lib/db';
import { validateRuntimeEnvironment } from '@/lib/env';
import { CORE_ELEVN_TABLES } from '@/services/backup/config';
import { getDefaultAIProvider } from '@/lib/ai-provider';
import { logger, redactSensitiveText } from '@/lib/errors/logger';
import { withObservedApi } from '@/lib/errors/request-context';

export const dynamic = 'force-dynamic';

/**
 * Public service health & readiness endpoint (`GET /api/health`).
 * Exposes safe operational status & latency metrics without database file paths,
 * schema secrets, credentials, or personal athlete records.
 */
export async function GET(request: NextRequest) {
  return withObservedApi('/api/health', request, async (correlationId) => {
    const dbStart = performance.now();
    let dbStatus: 'up' | 'down' = 'down';
    let dbLatencyMs = 0;
    let schemaReady = false;
    const envReport = validateRuntimeEnvironment({ checkFilesystem: false });

    try {
      const sqlite = getSqlite();
      const ping = sqlite.prepare('SELECT 1 as ok').get() as { ok: number } | undefined;
      const tbl = sqlite
        .prepare("SELECT COUNT(*) as cnt FROM sqlite_master WHERE type = 'table'")
        .get() as { cnt: number } | undefined;

      dbLatencyMs = Number((performance.now() - dbStart).toFixed(2));
      dbStatus = ping?.ok === 1 ? 'up' : 'down';
      schemaReady = Number(tbl?.cnt ?? 0) >= CORE_ELEVN_TABLES.length;
    } catch (err) {
      dbLatencyMs = Number((performance.now() - dbStart).toFixed(2));
      logger.error(
        'health.check.db_failed',
        err instanceof Error ? redactSensitiveText(err.message) : 'Database health check failed',
        {
          category: 'DATABASE_ERROR',
          correlationId,
          durationMs: dbLatencyMs,
          error: err,
        }
      );
    }

    const aiHealth = getDefaultAIProvider().healthStatus();
    const healthy = dbStatus === 'up' && schemaReady && envReport.ok;
    const statusCode = healthy ? 200 : 503;

    return NextResponse.json(
      {
        ok: healthy,
        status: healthy ? 'healthy' : 'unhealthy',
        service: 'elevn',
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.floor(process.uptime()),
        correlationId,
        checks: {
          database: {
            status: dbStatus,
            latencyMs: dbLatencyMs,
          },
          readiness: {
            status: schemaReady ? 'ready' : 'not_ready',
          },
          configuration: {
            status: envReport.ok ? 'valid' : 'invalid',
            authSecretSource: envReport.summary.authSecretSource,
            demoModeEnabled: envReport.summary.demoModeEnabled,
          },
          aiNarrative: {
            configured: aiHealth.configured,
            providerId: aiHealth.providerId,
            model: aiHealth.defaultModel,
          },
        },
      },
      {
        status: statusCode,
        headers: {
          'Cache-Control': 'no-store',
          'X-Correlation-Id': correlationId,
        },
      }
    );
  });
}
