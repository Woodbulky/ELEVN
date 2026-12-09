import type { Metadata } from 'next';
import { AlertIcon, ShieldIcon } from '@/components/ui/Icons';
import { OfflineActions } from './OfflineActions';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Offline — ELEVN',
  description: 'ELEVN connectivity notice when offline.',
};

export default function OfflinePage() {
  return (
    <div
      className="animate-fade-in"
      style={{
        minHeight: 'calc(100dvh - 64px)',
        display: 'grid',
        placeItems: 'center',
        padding: 'var(--space-6) var(--space-4)',
      }}
    >
      <section
        aria-labelledby="offline-heading"
        className="card"
        style={{
          maxWidth: '540px',
          width: '100%',
          padding: 'var(--space-7)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', marginBottom: 'var(--space-3)' }}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '36px',
              height: '36px',
              borderRadius: 'var(--radius-md)',
              background: 'var(--color-warning-soft)',
              color: 'var(--color-warning)',
            }}
          >
            <AlertIcon size={18} />
          </span>
          <div>
            <div className="page-header-eyebrow" style={{ marginBottom: '2px' }}>
              ELEVN Connectivity
            </div>
            <h1 id="offline-heading" className="page-title" style={{ margin: 0, fontSize: 'var(--text-xl)' }}>
              You Are Currently Offline
            </h1>
          </div>
        </div>

        <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)', lineHeight: 1.65, marginBottom: 'var(--space-4)' }}>
          ELEVN cannot reach the server right now. Analytics, records, backups, and AI Intelligence responses remain server-backed so no fabricated figures or stale athlete records are displayed.
        </p>

        <div
          style={{
            padding: 'var(--space-4)',
            borderRadius: 'var(--radius-md)',
            background: 'var(--surface-overlay)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            gap: 'var(--space-3)',
            alignItems: 'flex-start',
          }}
        >
          <ShieldIcon size={16} style={{ color: 'var(--text-secondary)', marginTop: '2px' }} />
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
            <strong style={{ color: 'var(--text-primary)', display: 'block', marginBottom: '4px' }}>
              Data Integrity Protection Active
            </strong>
            Records are only marked saved after server SQLite confirmation. If you have an open form tab with unsaved entries, stay on that tab or navigate back using browser Back until connectivity returns.
          </div>
        </div>

        <OfflineActions />
      </section>
    </div>
  );
}
