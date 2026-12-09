import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Route Unavailable</div>
          <h1 className="page-title">Record or Page Not Found</h1>
          <p className="page-subtitle">
            The requested resource could not be found in your active environment.
          </p>
        </div>
      </div>
      <div className="empty-state">
        <div className="empty-state-title">Nothing found at this location</div>
        <div className="empty-state-description">
          If you switched between Real and Demo environments or removed a record, it may no longer exist in the current view.
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          <Link href="/" className="btn btn-primary">
            Return to Dashboard
          </Link>
          <Link href="/matches" className="btn btn-secondary">
            View Matches
          </Link>
        </div>
      </div>
    </div>
  );
}
