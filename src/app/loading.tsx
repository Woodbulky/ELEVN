export default function Loading() {
  return (
    <div className="animate-fade-in" role="status" aria-live="polite" aria-label="Loading ELEVN view">
      <div className="page-header">
        <div>
          <div
            className="skeleton"
            style={{
              height: '28px',
              width: '220px',
              marginBottom: 'var(--space-2)',
            }}
          />
          <div
            className="skeleton"
            style={{
              height: '14px',
              width: '300px',
            }}
          />
        </div>
      </div>
      <div className="stat-grid" style={{ marginBottom: 'var(--space-6)' }}>
        {[1, 2, 3, 4].map(i => (
          <div key={i} className="card" style={{ minHeight: '116px' }}>
            <div className="skeleton" style={{ height: '10px', width: '90px', marginBottom: 'var(--space-3)' }} />
            <div className="skeleton" style={{ height: '30px', width: '110px', marginBottom: 'var(--space-2)' }} />
            <div className="skeleton" style={{ height: '10px', width: '140px' }} />
          </div>
        ))}
      </div>
      <div className="card" style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
        Loading isolated athlete records and analytical baselines...
      </div>
    </div>
  );
}
