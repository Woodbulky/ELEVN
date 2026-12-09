'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowLeftIcon } from '@/components/ui/Icons';

export function OfflineActions() {
  const [checking, setChecking] = useState(false);
  const [statusNote, setStatusNote] = useState('');

  async function handleRetry() {
    if (checking) return;
    setChecking(true);
    setStatusNote('');

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setChecking(false);
      setStatusNote('Still offline. Reconnect to Wi-Fi or cellular data and try again.');
      return;
    }

    try {
      const res = await fetch('/manifest.webmanifest', { cache: 'no-store' });
      if (res.ok) {
        window.location.reload();
        return;
      }
      setStatusNote('Server connection is not reachable yet. Please try again in a moment.');
    } catch {
      setStatusNote('Unable to reach ELEVN server right now. Check your network and retry.');
    } finally {
      setChecking(false);
    }
  }

  return (
    <div style={{ marginTop: 'var(--space-5)' }}>
      {statusNote && (
        <div role="status" aria-live="polite" className="alert alert-warning" style={{ marginBottom: 'var(--space-4)' }}>
          {statusNote}
        </div>
      )}
      <div className="alert-actions">
        <button
          type="button"
          onClick={() => void handleRetry()}
          disabled={checking}
          aria-busy={checking}
          className="btn btn-primary"
        >
          {checking ? 'Checking Connection...' : 'Try Reconnecting'}
        </button>
        <Link href="/" className="btn btn-secondary">
          <ArrowLeftIcon size={15} />
          <span>Return to Dashboard</span>
        </Link>
      </div>
    </div>
  );
}
