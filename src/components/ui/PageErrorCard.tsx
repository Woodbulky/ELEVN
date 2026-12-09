'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import type { ErrorCategory } from '@/lib/errors/categories';

export function PageErrorCard({
  title,
  message,
  category,
  backHref = '/',
  backLabel = 'Return to Dashboard',
}: {
  title: string;
  message: string;
  category?: ErrorCategory;
  backHref?: string;
  backLabel?: string;
}) {
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const safeMessage = getSafeUiErrorMessage(
    message,
    'Unable to load this view right now. Please try again.'
  );
  const isAuthError = category === 'AUTHENTICATION_ERROR';

  return (
    <div className="animate-fade-in" role="alert">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Error Recovery</div>
          <h1 className="page-title">{title}</h1>
          <p className="page-subtitle">Unable to complete data request cleanly</p>
        </div>
      </div>
      <div className="alert alert-danger" style={{ flexDirection: 'column', alignItems: 'flex-start' }}>
        <div className="alert-body">{safeMessage}</div>
        <div className="alert-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={retrying}
            onClick={() => {
              setRetrying(true);
              router.refresh();
              if (timerRef.current) clearTimeout(timerRef.current);
              timerRef.current = setTimeout(() => setRetrying(false), 1200);
            }}
          >
            {retrying ? 'Retrying...' : 'Retry'}
          </button>
          {isAuthError && (
            <Link href="/login" className="btn btn-secondary">
              Sign In Again
            </Link>
          )}
          <Link href={backHref} className="btn btn-secondary">
            {backLabel}
          </Link>
        </div>
      </div>
    </div>
  );
}
