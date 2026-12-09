/**
 * Next.js Instrumentation Hook
 * Starts the persistent SQLite-backed intelligence scheduler once inside the
 * live Node.js server runtime (skipping build-time page collection & Edge runtimes).
 */
export async function register() {
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    const [{ validateRuntimeEnvironment }, { logger }] = await Promise.all([
      import('@/lib/env'),
      import('@/lib/errors/logger'),
    ]);

    const envReport = validateRuntimeEnvironment({ checkFilesystem: true });
    if (!envReport.ok) {
      logger.fatal(
        'startup.env.invalid',
        `Runtime environment validation failed: ${envReport.errors.join(' | ')}`,
        {
          category: 'INTERNAL_SERVER_ERROR',
          context: { strict: envReport.strict, errorCount: envReport.errors.length },
        }
      );
      if (envReport.strict) {
        throw new Error(`ELEVN startup aborted by strict env validation: ${envReport.errors.join('; ')}`);
      }
    } else if (envReport.warnings.length > 0) {
      logger.warn(
        'startup.env.warnings',
        `Runtime environment validated with ${envReport.warnings.length} advisory warning(s)`,
        {
          category: 'INTERNAL_SERVER_ERROR',
          context: { ...envReport.summary, warningCount: envReport.warnings.length },
        }
      );
    } else {
      logger.info('startup.env.validated', 'Runtime environment validated cleanly', {
        context: envReport.summary,
      });
    }

    // Claim the configured admin account (ELEVN_ADMIN_EMAIL) before any visitor can register that address.
    if (process.env.ELEVN_ADMIN_EMAIL?.trim()) {
      try {
        const { ensureBootstrapAdminAccount } = await import('@/lib/auth/service');
        const result = ensureBootstrapAdminAccount();
        if (result.status === 'invalid') {
          logger.error('startup.admin.invalid', `Admin bootstrap skipped: ${result.error}`, {
            category: 'INTERNAL_SERVER_ERROR',
          });
        } else {
          logger.info('startup.admin.ready', `Admin bootstrap: ${result.status}`, {
            context: { status: result.status },
          });
        }
      } catch (err) {
        logger.error('startup.admin.failed', 'Admin bootstrap failed', {
          category: 'INTERNAL_SERVER_ERROR',
          error: err,
        });
      }
    }

    const {
      startIntelligenceSchedulerDaemon,
      stopIntelligenceSchedulerDaemon,
    } = await import('@/services/intelligence/scheduler');
    startIntelligenceSchedulerDaemon();

    const g = globalThis as typeof globalThis & { __elevnSchedulerShutdownRegistered?: boolean };
    if (!g.__elevnSchedulerShutdownRegistered) {
      g.__elevnSchedulerShutdownRegistered = true;
      const handleShutdown = () => {
        void stopIntelligenceSchedulerDaemon(3_000);
      };
      process.once('SIGTERM', handleShutdown);
      process.once('SIGINT', handleShutdown);
    }
  }
}
