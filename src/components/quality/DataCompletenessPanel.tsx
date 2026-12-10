import { humanizeCodes } from '@/lib/display-labels';
import type { DataQualityReport, DomainCompleteness } from '@/lib/data-quality/service';

function getStatusBadge(status: DomainCompleteness['status']): { label: string; className: string } {
  switch (status) {
    case 'complete':
      return { label: 'Complete', className: 'badge-green' };
    case 'good':
      return { label: 'Good', className: 'badge-purple' };
    case 'partial':
      return { label: 'Partial', className: 'badge-warning' };
    default:
      return { label: 'No Data', className: 'badge-gray' };
  }
}

export function DataCompletenessPanel({
  report,
  compact = false,
}: {
  report: DataQualityReport;
  compact?: boolean;
}) {
  const activeDomains = report.domainCompleteness.filter(d => d.recordCount > 0 || !compact);
  const totalIssues =
    report.duplicates.length + report.missingMeasurements.length + report.incompleteSessions.length;

  return (
    <section className="card" aria-labelledby="dq-heading" style={{ marginBottom: 'var(--space-6)' }}>
      <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
        <div>
          <h2 id="dq-heading" className="card-title">Data quality &amp; domain completeness</h2>
          <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', marginTop: '2px' }}>
            Scope: <strong>{report.dataClass}</strong> · Missing context lowers analytical certainty only — never treated as poor performance.
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
          <span className="badge badge-purple mono-num">
            {report.overallCompletenessPercent}% complete
          </span>
          {totalIssues > 0 && (
            <span className="badge badge-warning mono-num">
              {totalIssues} diagnostic{totalIssues !== 1 ? 's' : ''}
            </span>
          )}
        </div>
      </div>

      {/* Domain grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: compact ? 'repeat(auto-fill, minmax(180px, 1fr))' : 'repeat(auto-fill, minmax(220px, 1fr))',
          gap: 'var(--space-3)',
          marginBottom: totalIssues > 0 || !compact ? 'var(--space-4)' : 0,
        }}
      >
        {activeDomains.map(domain => {
          const badge = getStatusBadge(domain.status);
          return (
            <div
              key={domain.domain}
              className="card-glass"
              style={{ padding: 'var(--space-3)', borderRadius: '8px' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-2)' }}>
                <span style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-primary)' }}>
                  {domain.label}
                </span>
                <span className={`badge ${badge.className} mono-num`} style={{ fontSize: 'var(--text-xs)' }}>
                  {domain.status === 'no_data' ? '—' : `${domain.completenessPercent}%`}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label={`${domain.label} completeness`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={domain.recordCount === 0 ? 0 : domain.completenessPercent}
                aria-valuetext={
                  domain.recordCount === 0
                    ? 'No records yet'
                    : `${domain.completenessPercent}% complete (${domain.completeRecords} of ${domain.recordCount} records)`
                }
                style={{
                  height: '5px',
                  borderRadius: '999px',
                  background: 'var(--border-subtle)',
                  overflow: 'hidden',
                  marginBottom: 'var(--space-2)',
                }}
              >
                <div
                  style={{
                    width: `${domain.recordCount === 0 ? 0 : domain.completenessPercent}%`,
                    height: '100%',
                    background:
                      domain.status === 'complete'
                        ? 'var(--color-success)'
                        : domain.status === 'good'
                          ? 'var(--chart-series-1)'
                          : 'var(--color-warning)',
                  }}
                />
              </div>
              <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)' }}>
                {domain.recordCount === 0
                  ? 'No records yet'
                  : `${domain.completeRecords}/${domain.recordCount} complete`}
                {domain.missingFields.length > 0 && ` · Missing: ${domain.missingFields.slice(0, 2).join(', ')}`}
              </div>
            </div>
          );
        })}
      </div>

      {/* Compact or full diagnostics */}
      {!compact && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {report.duplicates.length > 0 && (
            <div style={{ padding: 'var(--space-3)', borderRadius: '8px', background: 'var(--color-warning-soft)' }}>
              <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--color-warning)', marginBottom: '4px' }}>
                Duplicate candidates preserved ({report.duplicates.length})
              </div>
              {report.duplicates.slice(0, 5).map((dup, idx) => (
                <div key={`${dup.table}-${dup.key}-${idx}`} style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  • {dup.description} ({dup.count} rows)
                </div>
              ))}
            </div>
          )}

          {report.incompleteSessions.length > 0 && (
            <div style={{ padding: 'var(--space-3)', borderRadius: '8px', background: 'var(--surface-elevated)' }}>
              <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                Incomplete sessions ({report.incompleteSessions.length})
              </div>
              {report.incompleteSessions.slice(0, 6).map((item, idx) => (
                <div key={`${item.recordId}-${idx}`} style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  • [{item.domain}] {item.date}: {humanizeCodes(item.reason)}
                </div>
              ))}
            </div>
          )}

          {report.missingMeasurements.length > 0 && (
            <div style={{ padding: 'var(--space-3)', borderRadius: '8px', background: 'var(--surface-elevated)' }}>
              <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                Records with unrecorded measurements ({report.missingMeasurements.length})
              </div>
              {report.missingMeasurements.slice(0, 6).map((item, idx) => (
                <div key={`${item.recordId}-${idx}`} style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  • [{item.domain}] {item.date}: missing {item.missingFields.join(', ')}
                </div>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap', fontSize: 'var(--text-xs)', color: 'var(--text-tertiary)', paddingTop: 'var(--space-2)', borderTop: '1px solid var(--border-subtle)' }}>
            <span>
              Sources:{' '}
              {Object.entries(report.sourceBreakdown)
                .map(([src, count]) => `${src} (${count})`)
                .join(' · ') || 'None'}
            </span>
            <span>
              Classifications:{' '}
              {Object.entries(report.classificationBreakdown)
                .filter(([, count]) => count > 0)
                .map(([cls, count]) => `${cls} (${count})`)
                .join(' · ') || 'None'}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
