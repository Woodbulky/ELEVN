import { humanizeCodes, labelForCode, labelForUnit } from '@/lib/display-labels';
import Link from 'next/link';
import { formatDate } from '@/lib/format';
import { difference, evaluateDeltaTone, fmt, one, views, type Query } from '@/services/reporting/model';
import { loadWorkspace } from '@/services/reporting/workspace';
import { ReportChart } from '@/components/reports/ReportChart';
import { ExportControls } from '@/components/reports/ExportControls';
import { PeriodFields } from '@/components/reports/PeriodFields';
import { AutoSubmitFilters } from '@/components/reports/AutoSubmitFilters';
import './reporting.css';

export const dynamic = 'force-dynamic';
import { RelationshipExplorerClient } from '@/components/relationships/RelationshipExplorerClient';

const intros: Record<keyof typeof views, string> = {
  overview: 'How each area — cricket, training, recovery, nutrition and goals — is trending. Areas are shown side by side, never combined into one score.',
  cricket: 'How your batting and bowling change within comparable playing conditions.',
  training: 'Where your training time goes and how hard it felt.',
  athletic: 'How your measured runs and strength sessions are changing.',
  recovery: 'How consistent your sleep and self-reported check-ins are.',
  nutrition: 'What your food and hydration records cover.',
  relationships: 'Which measures tend to move together in your own records. These are patterns to explore, not causes.',
  goals: 'How close your measured results are to your targets, kept separate from training completed.',
  reports: 'A structured report for the chosen period, compared with the previous period, ready to print or export as CSV.',
};

export default async function PerformancePage({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const data = await loadWorkspace(q);
  const href = (extra: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...q, ...extra })) if (typeof v === 'string' && v) p.set(k, v);
    return `/performance?${p}`;
  };

  if ('error' in data) {
    return (
      <main className="report-page">
        <div className="report-error">
          <h1>Reporting window</h1>
          <p>{data.error}</p>
          <Link href="/performance">Reset period</Link>
        </div>
      </main>
    );
  }

  const pick = (key: string, name: string) =>
    data.sections.find((s) => s.key === key)?.metrics.find((m) => m.name === name);
  const queryString = Object.fromEntries(
    Object.entries(q).filter((pair): pair is [string, string] => typeof pair[1] === 'string' && pair[1].length > 0)
  );
  const csvHref = `/performance/export?${new URLSearchParams(queryString)}`;

  return (
    <main className="report-page">
      <header className="report-hero">
        <div>
          <p className="report-kicker">Performance</p>
          <h1>{views[data.view]}</h1>
          <p className="report-subtitle">{intros[data.view]}</p>
        </div>
        <ExportControls
          csvHref={csvHref}
          showNarrativeGenerator={data.view === 'reports'}
          summaryQuery={queryString}
        />
      </header>

      <nav className="report-tabs" aria-label="Analytics sections">
        {Object.entries(views).map(([key, label]) => {
          const tabLabels: Record<string, string> = {
            overview: 'Overview',
            cricket: 'Cricket',
            training: 'Training',
            athletic: 'Athletic development',
            recovery: 'Recovery',
            nutrition: 'Nutrition',
            relationships: 'Relationships',
            goals: 'Goal progress',
            reports: 'Reports',
          };
          return (
            <Link
              key={key}
              href={`/performance?${new URLSearchParams({
                view: key,
                range: data.window.range,
                end: data.window.end,
                ...(data.window.range === 'custom' ? { start: data.window.start } : {}),
                tz: data.timezone,
              })}`}
              className={data.view === key ? 'active' : ''}
            >
              {tabLabels[key] ?? label}
            </Link>
          );
        })}
      </nav>

      {data.view === 'reports' && (
        <div className="report-links">
          <Link href={href({ view: 'reports', range: '7', end: data.today })}>Weekly report (7d)</Link>
          <Link href={href({ view: 'reports', range: '30', end: data.today })}>Monthly report (30d)</Link>
          <Link href={href({ view: 'reports', range: '90', end: data.today })}>Quarterly report (90d)</Link>
          <Link href={href({ view: 'reports', range: '6m', end: data.today })}>Six-month report (6m)</Link>
          <Link href={href({ view: 'reports', range: '12m', end: data.today })}>Annual report (12m)</Link>
          <Link href={href({ view: 'reports', range: 'month', end: data.today })}>Month to date</Link>
          <Link href="/goals?view=development">Athlete development</Link>
        </div>
      )}

      <form className="report-controls" method="get" action="/performance">
        <input type="hidden" name="view" value={data.view} />
        <PeriodFields
          range={data.window.range}
          start={data.window.start}
          end={data.window.end}
          today={data.today}
          timezone={data.timezone}
        />
        {data.view !== 'relationships' && data.view !== 'goals' && (
          <label>
            Compare with
            <select name="compare" defaultValue={one(q, 'compare') || 'prev'}>
              <option value="prev">Previous equal period</option>
              <option value="off">No comparison</option>
            </select>
          </label>
        )}
        {data.filters.map((f) => (
          <label key={f.key}>
            {f.label}
            <select name={f.key} defaultValue={one(q, f.key)}>
              <option value="">All</option>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button type="submit" className="report-primary report-apply">
          Apply filters
        </button>
        <Link href={`/performance?view=${data.view}`} className="report-ghost">
          Reset filters
        </Link>
        <AutoSubmitFilters />
      </form>

      <section className="report-band" aria-label="Report metadata">
        <div>
          <p className="report-kicker">
            {data.classification === 'DEMO' ? 'Demo data' : data.classification === 'REAL' ? 'Your data' : data.classification} · {data.source}
          </p>
          <strong>{data.identity}</strong>
          {data.profile && <p>{data.profile}</p>}
        </div>
        <div className="report-band-dates">
          <b>
            {formatDate(data.window.start)} — {formatDate(data.window.end)}
          </b>
          <span>
            {data.window.days} reporting days · {data.timezone}
          </span>
          {data.window.previous && (
            <div>
              Compared with {formatDate(data.window.previous.start)} — {formatDate(data.window.previous.end)}
            </div>
          )}
        </div>
      </section>

      {data.view === 'overview' && (
        <section className="report-summary" aria-label="Domain summary">
          {(
            [
              ['Matches played', pick('match-volume', 'Matches played')],
              ['Recorded duration', pick('training', 'Recorded duration')],
              ['Mean sleep', pick('recovery', 'Mean sleep')],
              ['Mean recorded protein', pick('nutrition', 'Mean recorded protein')],
              ['Active goals', pick('goals', 'Active goals')],
            ] as const
          ).map(([label, m]) => (
            <div key={String(label)}>
              <small>{label}</small>
              <strong>
                {fmt(m?.value)} <span>{labelForUnit(m?.unit)}</span>
              </strong>
              <p className="report-note">{m ? `${m.n} contributing records` : 'No data in window'}</p>
            </div>
          ))}
        </section>
      )}

      {data.view === 'reports' && data.sections.length > 2 && (
        <nav className="report-contents" aria-label="Report contents">
          <strong>Contents</strong>
          <ol>
            {data.sections.map((section) => (
              <li key={section.key}>
                <a href={`#section-${section.key}`}>
                  {section.reportSectionCode ? `${section.reportSectionCode}. ` : ''}
                  {section.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      )}

      {data.view === 'relationships' && data.contextualRelationships && (
        <RelationshipExplorerClient initialBundle={data.contextualRelationships} />
      )}

      {data.sections.map((section) => {
        const previous = data.previous.find((p) => p.key === section.key);
        return (
          <section key={section.key} id={`section-${section.key}`} className="report-section">
            <div className="report-section-head">
              <div>
                {data.view === 'reports' && section.reportSectionCode && (
                  <span className="report-section-badge">Section {section.reportSectionCode}</span>
                )}
                <h2>{section.title}</h2>
                {section.question && <p className="report-question">{section.question}</p>}
              </div>
              {section.links && section.links.length > 0 && section.links.length <= 2 && (
                <div className="report-links">
                  {section.links.map((l) => (
                    <Link key={l.href + l.label} href={l.href}>
                      {humanizeCodes(l.label)} →
                    </Link>
                  ))}
                </div>
              )}
            </div>

            <p className="report-note">{section.note}</p>

            {section.diagnostics && section.diagnostics.length > 0 && (
              <div className="report-diagnostics">
                {section.diagnostics.map((d) => (
                  <p key={d}>{humanizeCodes(d)}</p>
                ))}
              </div>
            )}

            <ReportChart plots={section.plots} />

            {section.metrics.length > 0 && (
              <div className="report-table-wrap">
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Measurement</th>
                      <th>Current</th>
                      {data.window.previous && <th>Prior</th>}
                      {data.window.previous && <th>Change</th>}
                      <th>Sample</th>
                    </tr>
                  </thead>
                  <tbody>
                    {section.metrics.map((m) => {
                      const prior = previous?.metrics.find((x) => x.name === m.name);
                      const delta = difference(m, prior);
                      const tone = delta ? evaluateDeltaTone(m.name, delta.delta) : 'neutral';
                      const toneClass =
                        tone === 'favorable' ? 'tone-good' : tone === 'unfavorable' ? 'tone-bad' : 'tone-neutral';

                      return (
                        <tr key={m.name}>
                          <td>
                            {m.name}
                            <small>{labelForUnit(m.unit)}</small>
                          </td>
                          <td>{fmt(m.value)}</td>
                          {data.window.previous && <td>{fmt(prior?.value)}</td>}
                          {data.window.previous && (
                            <td className={toneClass}>
                              {delta
                                ? `${delta.delta > 0 ? '+' : ''}${fmt(delta.delta)}${delta.percent == null ? '' : ` (${delta.percent > 0 ? '+' : ''}${Math.round(delta.percent)}%)`}`
                                : '—'}
                            </td>
                          )}
                          <td>{m.n}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {section.tableHeaders && section.tableRows && section.tableRows.length > 0 && (
              <details open={data.view === 'relationships' || data.view === 'goals' || section.key === 'athlete-context' || data.view === 'reports'}>
                <summary className="report-note" style={{ cursor: 'pointer', fontWeight: 600 }}>
                  Records behind these figures ({section.tableRows.length})
                </summary>
                <div className="report-table-wrap" style={{ marginTop: '10px' }}>
                  <table className="report-table report-detail-table">
                    <thead>
                      <tr>
                        {section.tableHeaders.map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {section.tableRows.map((row, idx) => (
                        <tr key={`${row.label}-${idx}`}>
                          <td>
                            {row.href ? (
                              <Link href={row.href} className="report-inspect-link">
                                {humanizeCodes(row.label)}
                              </Link>
                            ) : (
                              humanizeCodes(row.label)
                            )}
                            {row.badge && (
                              <div style={{ marginTop: '4px' }}>
                                <span
                                  className={`status-chip ${
                                    row.tone === 'good'
                                      ? 'status-chip-good'
                                      : row.tone === 'warn'
                                        ? 'status-chip-warn'
                                        : ''
                                  }`}
                                >
                                  {typeof row.badge === 'string' ? labelForCode(row.badge) : row.badge}
                                </span>
                              </div>
                            )}
                          </td>
                          {row.cells.map((cell, cIdx) => (
                            <td key={cIdx}>{typeof cell === 'string' ? humanizeCodes(cell) : cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}

            {section.links && section.links.length > 2 && (
              <div className="report-links">
                {section.links.map((l) => (
                  <Link key={l.href + l.label} href={l.href}>
                    {humanizeCodes(l.label)} →
                  </Link>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </main>
  );
}
