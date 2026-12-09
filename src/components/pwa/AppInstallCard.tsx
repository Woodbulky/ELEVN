'use client';

import { useState } from 'react';
import { usePwa } from './PwaProvider';
import { CheckIcon, DownloadIcon, ShieldIcon } from '@/components/ui/Icons';

export function AppInstallCard() {
  const {
    isOnline,
    canInstall,
    isStandalone,
    isIosSafari,
    swStatus,
    updateReady,
    promptInstall,
    applyUpdate,
  } = usePwa();
  const [installMessage, setInstallMessage] = useState('');

  async function handleInstall() {
    setInstallMessage('');
    const outcome = await promptInstall();
    if (outcome === 'accepted') {
      setInstallMessage('ELEVN was installed. You can launch it directly from your Home Screen or app launcher.');
    } else if (outcome === 'dismissed') {
      setInstallMessage('Installation dismissed. You can install ELEVN anytime from here or your browser menu.');
    } else {
      setInstallMessage('Direct browser prompt is unavailable right now — use your browser menu to install ELEVN.');
    }
  }

  return (
    <section
      id="pwa-section"
      aria-labelledby="pwa-heading"
      className="card"
      style={{ marginTop: 'var(--space-6)', scrollMarginTop: '84px' }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 'var(--space-3)',
          flexWrap: 'wrap',
          marginBottom: 'var(--space-4)',
        }}
      >
        <div>
          <h2 id="pwa-heading" className="card-title" style={{ marginBottom: '4px' }}>
            App Installation &amp; Offline Readiness
          </h2>
          <p className="text-xs text-muted">
            Install ELEVN as a standalone mobile or desktop app without altering SQLite data privacy boundaries.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <span className={`badge ${isStandalone ? 'badge-green' : 'badge-gray'}`}>
            {isStandalone ? 'Standalone App' : 'Browser View'}
          </span>
          <span className={`badge ${isOnline ? 'badge-green' : 'badge-yellow'}`}>
            {isOnline ? 'Online' : 'Offline'}
          </span>
          <span className={`badge ${swStatus === 'registered' ? 'badge-blue' : 'badge-gray'}`}>
            {swStatus === 'registered'
              ? 'SW Active'
              : swStatus === 'unsupported'
                ? 'SW Unsupported'
                : swStatus === 'error'
                  ? 'SW Inactive'
                  : 'SW Initializing'}
          </span>
        </div>
      </div>

      <div
        style={{
          padding: 'var(--space-4)',
          borderRadius: 'var(--radius-md)',
          background: 'var(--surface-overlay)',
          border: '1px solid var(--border-subtle)',
          display: 'flex',
          gap: 'var(--space-3)',
          alignItems: 'flex-start',
          marginBottom: 'var(--space-4)',
        }}
      >
        <ShieldIcon size={16} style={{ color: 'var(--text-secondary)', marginTop: '2px' }} />
        <div className="text-xs" style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          <strong style={{ color: 'var(--text-primary)', display: 'block', marginBottom: '2px' }}>
            Strict Cache &amp; Save Integrity
          </strong>
          Only public static assets and the offline notice shell are cached for fast repeat loads. Authenticated athlete telemetry, API responses, and backups are never stored in shared browser caches, and saves only confirm after server verification.
        </div>
      </div>

      {installMessage && (
        <div role="status" className="alert alert-info" style={{ marginBottom: 'var(--space-4)' }}>
          {installMessage}
        </div>
      )}

      {isStandalone ? (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 'var(--space-2)',
            fontSize: 'var(--text-xs)',
            color: 'var(--color-success)',
            fontWeight: 600,
          }}
        >
          <CheckIcon size={14} />
          <span>Running in installed standalone mode</span>
        </div>
      ) : canInstall ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-primary" onClick={() => void handleInstall()}>
            <DownloadIcon size={15} />
            <span>Install ELEVN App</span>
          </button>
          <span className="text-xs text-muted">
            Adds ELEVN to your Home Screen or desktop dock with standalone launch shortcuts.
          </span>
        </div>
      ) : isIosSafari ? (
        <div className="text-xs" style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          <strong style={{ color: 'var(--text-primary)' }}>iOS / iPadOS Installation:</strong> Tap the browser{' '}
          <strong>Share</strong> button, then select <strong>Add to Home Screen</strong> to launch ELEVN in standalone mode.
        </div>
      ) : (
        <div className="text-xs" style={{ color: 'var(--text-secondary)', lineHeight: 1.6 }}>
          <strong style={{ color: 'var(--text-primary)' }}>Desktop &amp; Android Installation:</strong> Open the install icon in your browser&apos;s address bar or browser menu (<em>Install ELEVN</em> / <em>Add to Home screen</em>) over HTTPS or <code>localhost</code>.
        </div>
      )}

      {updateReady && (
        <div style={{ marginTop: 'var(--space-4)', paddingTop: 'var(--space-4)', borderTop: '1px solid var(--border-subtle)' }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={applyUpdate}>
            Update &amp; Reload App
          </button>
        </div>
      )}
    </section>
  );
}
