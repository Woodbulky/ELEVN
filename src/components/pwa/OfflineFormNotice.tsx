'use client';

export function OfflineFormNotice({
  isOnline,
  itemLabel = 'record',
}: {
  isOnline: boolean;
  itemLabel?: string;
}) {
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="alert alert-warning"
      style={{ marginTop: 'var(--space-4)', marginBottom: 'var(--space-2)' }}
    >
      <div>
        <strong>Unsaved Offline Draft:</strong> Connectivity is lost, so this {itemLabel} is{' '}
        <strong>not saved yet</strong>. Your entered values remain intact in this tab — reconnect before saving.
      </div>
    </div>
  );
}
