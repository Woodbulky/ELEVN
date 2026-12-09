'use client';

import Link from 'next/link';
import { useContext, useEffect } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { getSafeUiErrorMessage } from '@/lib/errors/client-fetch';

export default function GlobalRouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useContext(AppRouterContext);

  useEffect(() => {
    console.error('ELEVN route error boundary:', error?.digest || error?.name || 'Error');
  }, [error]);

  const prodFallback = error.digest
    ? `An unexpected error occurred while loading athlete data (Reference: ${error.digest}).`
    : 'An unexpected error occurred while loading athlete data.';

  const safeMessage =
    process.env.NODE_ENV === 'production'
      ? prodFallback
      : getSafeUiErrorMessage(error?.message, prodFallback);

  return (
    <div className="animate-fade-in" role="alert">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Error Recovery</div>
          <h1 className="page-title">System Error</h1>
          <p className="page-subtitle">Unable to render this analytical view</p>
        </div>
      </div>
      <div className="alert alert-danger" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
        <div className="alert-body">{safeMessage}</div>
        <div className="alert-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              router?.refresh?.();
              reset();
            }}
          >
            Retry View
          </button>
          <Link href="/" className="btn btn-secondary">
            Return to Dashboard
          </Link>
        </div>
      </div>
    </div>
  );
}
