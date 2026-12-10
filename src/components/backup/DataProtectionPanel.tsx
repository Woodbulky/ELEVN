'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { safeFetchBlobDownload, safeFetchJson } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow } from '@/components/pwa/PwaProvider';
import type {
  BackupMetadataEntry,
  MigrationHistoryEntry,
  RetentionPolicyConfig,
} from '@/services/backup/types';

interface AdminBackupPayload {
  backupDir: string;
  databaseId: string;
  retentionPolicy: RetentionPolicyConfig;
  activeRestoreBackupId: string | null;
  backups: BackupMetadataEntry[];
  migrationHistory: MigrationHistoryEntry[];
}

export function DataProtectionPanel({
  isAdmin,
  dataClass,
}: {
  isAdmin: boolean;
  dataClass: 'REAL' | 'DEMO';
}) {
  const router = useRouter();
  const [adminData, setAdminData] = useState<AdminBackupPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [exportBusy, setExportBusy] = useState<'json' | 'csv' | null>(null);
  const [downloadBusyId, setDownloadBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [notice, setNotice] = useState('');
  const [restoreTargetId, setRestoreTargetId] = useState<string | null>(null);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const inFlightRef = useRef(false);

  const loadBackups = useCallback(async (preserveNotice = false) => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    if (!preserveNotice) setNotice('');
    try {
      const res = await safeFetchJson<AdminBackupPayload>(
        '/api/admin/backups',
        { cache: 'no-store' },
        { timeoutMs: 15_000 }
      );
      if (!res.ok || !res.data) {
        setError(res.error || 'Failed to load backup inventory.');
      } else {
        setAdminData({
          backupDir: res.data.backupDir,
          databaseId: res.data.databaseId,
          retentionPolicy: res.data.retentionPolicy,
          activeRestoreBackupId: res.data.activeRestoreBackupId,
          backups: res.data.backups,
          migrationHistory: res.data.migrationHistory,
        });
      }
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  async function handleExportDownload(format: 'json' | 'csv') {
    if (exportBusy) return;
    if (checkBrowserOfflineNow()) {
      setExportError('You are offline — athlete exports require server connectivity. Reconnect and try again.');
      return;
    }
    setExportBusy(format);
    setExportError('');
    try {
      const url = `/api/export?format=${format}&env=${dataClass.toLowerCase()}`;
      const res = await safeFetchBlobDownload(
        url,
        `elevn-athlete-export-${dataClass.toLowerCase()}.${format}`,
        { timeoutMs: 30_000 }
      );
      if (!res.ok) {
        setExportError(res.error);
      }
    } finally {
      setExportBusy(null);
    }
  }

  async function handleAdminBackupDownload(backup: BackupMetadataEntry) {
    if (downloadBusyId || busyAction) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — backup downloads require server connectivity.');
      return;
    }
    setDownloadBusyId(backup.id);
    setError('');
    setNotice('');
    try {
      const res = await safeFetchBlobDownload(
        `/api/admin/backups/${backup.id}/download`,
        backup.filename,
        { timeoutMs: 30_000 }
      );
      if (!res.ok) {
        setError(res.error);
      }
    } finally {
      setDownloadBusyId(null);
    }
  }

  async function runAdminAction(action: string, payload?: Record<string, unknown>) {
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError(`You are offline — backup action '${action}' was NOT run.`);
      return;
    }
    inFlightRef.current = true;
    setBusyAction(action);
    setError('');
    setNotice('');
    try {
      const res = await safeFetchJson<{
        entry?: BackupMetadataEntry;
        report?: {
          keptCount?: number;
          deletedCount?: number;
          athleteCount?: number;
          matchCount?: number;
          preRestoreBackupId?: string;
          recoveryInstructions?: string;
        };
      }>(
        '/api/admin/backups',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, ...payload }),
        },
        { timeoutMs: action === 'restore' || action === 'create' ? 30_000 : 15_000 }
      );
      if (!res.ok) {
        setError(
          res.error ||
            res.data?.report?.recoveryInstructions ||
            `Backup operation '${action}' failed.`
        );
      } else {
        if (action === 'create') {
          setNotice(
            `Verified backup created: ${res.data?.entry?.filename} (${res.data?.entry?.integrityCheckResult})`
          );
        } else if (action === 'verify') {
          setNotice(`Backup integrity verified: ${res.data?.entry?.integrityCheckResult}`);
        } else if (action === 'run_retention') {
          setNotice(
            `Retention complete: kept ${res.data?.report?.keptCount}, pruned ${res.data?.report?.deletedCount}.`
          );
        } else if (action === 'restore') {
          setNotice(
            `Database restored cleanly (${res.data?.report?.athleteCount} athletes, ${res.data?.report?.matchCount} matches). Safety snapshot: ${res.data?.report?.preRestoreBackupId}`
          );
          setRestoreTargetId(null);
          setConfirmPhrase('');
          router.refresh();
        }
        await loadBackups(true);
      }
    } finally {
      inFlightRef.current = false;
      setBusyAction(null);
    }
  }

  return (
    <>
      <section className="form-section" aria-labelledby="export-section-heading" style={{ marginTop: 'var(--space-6)' }}>
        <h2 id="export-section-heading" className="form-section-title">Data export &amp; portability ({dataClass})</h2>
        <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginBottom: 'var(--space-4)' }}>
          Export your own active athlete records (profile, matches, batting/bowling/fielding, training, wellness, goals, insights, recommendations, and conversations) with dates, units, and IDs preserved. Note: CSV/JSON exports contain only your records and are not full multi-user database backups.
        </p>
        {exportError && (
          <div role="alert" aria-live="assertive" className="alert alert-danger" style={{ marginBottom: 'var(--space-3)' }}>
            {exportError}
          </div>
        )}
        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={exportBusy !== null}
            aria-busy={exportBusy === 'json'}
            onClick={() => void handleExportDownload('json')}
            className="btn btn-primary"
          >
            {exportBusy === 'json' ? 'Preparing JSON...' : 'Download JSON Export'}
          </button>
          <button
            type="button"
            disabled={exportBusy !== null}
            aria-busy={exportBusy === 'csv'}
            onClick={() => void handleExportDownload('csv')}
            className="btn btn-secondary"
          >
            {exportBusy === 'csv' ? 'Preparing CSV...' : 'Download CSV Export'}
          </button>
        </div>
      </section>

      {isAdmin && (
        <section className="form-section" aria-labelledby="backup-section-heading" style={{ marginTop: 'var(--space-6)' }}>
          <div
            className="form-section-title"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 'var(--space-2)',
            }}
          >
            <h2 id="backup-section-heading" style={{ fontSize: 'inherit', fontWeight: 'inherit', margin: 0 }}>
              Database Backups &amp; Disaster Recovery (Admin)
            </h2>
            <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={busyAction !== null}
                aria-busy={busyAction === 'create'}
                onClick={() => void runAdminAction('create')}
                className="btn btn-primary"
              >
                {busyAction === 'create' ? 'Backing up...' : 'Create Backup Now'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                aria-busy={busyAction === 'run_retention'}
                onClick={() => void runAdminAction('run_retention')}
                className="btn btn-secondary"
              >
                {busyAction === 'run_retention' ? 'Pruning...' : 'Apply Retention'}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              aria-live="assertive"
              style={{
                padding: 'var(--space-3)',
                marginBottom: 'var(--space-3)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-danger)',
                background: 'var(--color-danger-soft)',
                color: 'var(--color-danger)',
                fontSize: 'var(--text-sm)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 'var(--space-3)',
                flexWrap: 'wrap',
              }}
            >
              <span>{error}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={loading || busyAction !== null}
                onClick={() => void loadBackups(false)}
              >
                Reload Inventory
              </button>
            </div>
          )}

          {notice && (
            <div
              role="status"
              aria-live="polite"
              style={{
                padding: 'var(--space-3)',
                marginBottom: 'var(--space-3)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-success)',
                background: 'var(--color-success-soft)',
                color: 'var(--color-success)',
                fontSize: 'var(--text-sm)',
              }}
            >
              {notice}
            </div>
          )}

          {loading ? (
            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
              Loading backup inventory...
            </div>
          ) : adminData ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', lineHeight: 1.6, overflowWrap: 'anywhere' }}>
                <div>
                  <strong>External Storage:</strong> <code style={{ wordBreak: 'break-all' }}>{adminData.backupDir}</code> (DB ID:{' '}
                  <code style={{ wordBreak: 'break-all' }}>{adminData.databaseId}</code>)
                </div>
                <div>
                  <strong>Retention Policy:</strong> Daily {adminData.retentionPolicy.dailyDays}d · Weekly{' '}
                  {adminData.retentionPolicy.weeklyWeeks}w · Monthly{' '}
                  {adminData.retentionPolicy.monthlyMonths}m (always retains last valid backup)
                </div>
              </div>

              {adminData.backups.length === 0 ? (
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  No verified backups recorded yet. Click &ldquo;Create Backup Now&rdquo; to generate a WAL-safe snapshot.
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="data-table data-table-responsive">
                    <thead>
                      <tr>
                        <th scope="col">Timestamp (UTC)</th>
                        <th scope="col">Category</th>
                        <th scope="col">Status</th>
                        <th scope="col">Size</th>
                        <th scope="col">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adminData.backups.slice(0, 15).map((b) => (
                        <tr key={b.id}>
                          <td className="mono-num responsive-td-primary" data-label="Timestamp (UTC)">
                            <div>{b.createdAt.replace('T', ' ').slice(0, 19)}</div>
                            <div style={{ color: 'var(--text-tertiary)', fontSize: '11px', wordBreak: 'break-all' }}>{b.filename}</div>
                          </td>
                          <td data-label="Category">{b.category}</td>
                          <td data-label="Status">
                            <span className={`badge ${b.status === 'verified' ? 'badge-green' : 'badge-red'}`}>
                              {b.status} ({b.integrityCheckResult})
                            </span>
                          </td>
                          <td className="mono-num" data-label="Size">
                            {b.byteSize > 0 ? `${(b.byteSize / 1024).toFixed(1)} KB` : '0 KB'}
                          </td>
                          <td data-label="Actions">
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => void runAdminAction('verify', { backupId: b.id })}
                                className="btn btn-secondary btn-sm"
                              >
                                Verify
                              </button>
                              {b.status === 'verified' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyAction !== null || downloadBusyId !== null}
                                    onClick={() => void handleAdminBackupDownload(b)}
                                    className="btn btn-secondary btn-sm"
                                  >
                                    {downloadBusyId === b.id ? 'Downloading...' : 'Download'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyAction !== null}
                                    onClick={() => {
                                      setRestoreTargetId(b.id);
                                      setConfirmPhrase('');
                                    }}
                                    className="btn btn-secondary btn-sm"
                                  >
                                    Restore
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {restoreTargetId && (
                <div
                  role="region"
                  aria-label="Confirm Controlled Database Restoration"
                  style={{
                    padding: 'var(--space-4)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-danger)',
                    background: 'var(--color-danger-soft)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-3)',
                  }}
                >
                  <div style={{ fontSize: 'var(--text-sm)', fontWeight: 700, color: 'var(--color-danger)' }}>
                    Confirm Controlled Database Restoration
                  </div>
                  <label htmlFor="restore-confirm-phrase" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', overflowWrap: 'anywhere' }}>
                    A verified pre-restore safety snapshot of the active database will be saved before swapping backup{' '}
                    <code style={{ wordBreak: 'break-all' }}>{restoreTargetId}</code>. Type <code>RESTORE DATABASE</code> to proceed:
                  </label>
                  <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                    <input
                      id="restore-confirm-phrase"
                      type="text"
                      aria-required="true"
                      className="form-input"
                      style={{ width: '100%', maxWidth: '240px' }}
                      disabled={busyAction !== null}
                      value={confirmPhrase}
                      onChange={(e) => setConfirmPhrase(e.target.value)}
                      placeholder="RESTORE DATABASE"
                    />
                    <button
                      type="button"
                      disabled={busyAction !== null || confirmPhrase.trim() !== 'RESTORE DATABASE'}
                      onClick={() =>
                        void runAdminAction('restore', {
                          backupId: restoreTargetId,
                          confirmPhrase: confirmPhrase.trim(),
                        })
                      }
                      className="btn btn-primary"
                    >
                      {busyAction === 'restore' ? 'Restoring...' : 'Confirm Restore'}
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => {
                        setRestoreTargetId(null);
                        setConfirmPhrase('');
                      }}
                      className="btn btn-secondary"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {adminData.migrationHistory.length > 0 && (
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  <strong>Recent Protected Migrations:</strong>{' '}
                  {adminData.migrationHistory.slice(0, 3).map((m) => (
                    <span key={m.id} style={{ marginRight: '12px' }}>
                      <code>{m.version}</code> ({m.status}
                      {m.preMigrationBackupId ? `, pre-backup ${m.preMigrationBackupId.slice(0, 8)}` : ''})
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}
