'use client';

import Link from 'next/link';
import { RecordBars } from '@/components/charts/RecordBars';
import { useMemo, useState } from 'react';
import { ACTIVITY_TYPES } from '@/types';
import { EditIcon, TrainingIcon } from '@/components/ui/Icons';
import { buildUrlWithParams, withReturnTo } from '@/lib/navigation/safe-return';
import { formatDate, toSentenceCase } from '@/lib/format';

export interface TrainingSessionView {
  id: string;
  date: string;
  startTime: string | null;
  durationMinutes: number;
  activityType: string;
  intensity: string | null;
  rpe: number | null;
  notes: string | null;
}

const DOMAIN_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'cricket', label: 'Cricket' },
  { id: 'physical', label: 'Physical' },
  { id: 'recovery', label: 'Recovery' },
  { id: 'other', label: 'Other' },
];

const PAGE_SIZE = 40;

export function TrainingListClient({
  sessions,
  initialDomain = 'all',
}: {
  sessions: TrainingSessionView[];
  initialDomain?: string;
}) {
  const [domainFilter, setDomainFilter] = useState(initialDomain);
  const [displayLimit, setDisplayLimit] = useState(PAGE_SIZE);

  function selectDomain(nextDomain: string) {
    setDomainFilter(nextDomain);
    setDisplayLimit(PAGE_SIZE);
    if (typeof window !== 'undefined') {
      const url = buildUrlWithParams('/training', {
        domain: nextDomain !== 'all' ? nextDomain : undefined,
      });
      window.history.replaceState(null, '', url);
    }
  }

  const currentListHref = buildUrlWithParams('/training', {
    domain: domainFilter !== 'all' ? domainFilter : undefined,
  });

  const categoryByType = useMemo(() => {
    const map: Record<string, string> = {};
    for (const t of ACTIVITY_TYPES) {
      map[t.value] = t.category.toLowerCase();
    }
    return map;
  }, []);

  const visible = useMemo(() => {
    if (domainFilter === 'all') return sessions;
    return sessions.filter(s => {
      const cat = categoryByType[s.activityType] ?? 'other';
      return cat === domainFilter;
    });
  }, [sessions, domainFilter, categoryByType]);

  const labelByType = useMemo(() => {
    const map: Record<string, string> = {};
    for (const t of ACTIVITY_TYPES) map[t.value] = t.label;
    return map;
  }, []);
  const activityLabel = (type: string) => labelByType[type] ?? toSentenceCase(type);

  const countFor = (id: string) =>
    id === 'all' ? sessions.length : sessions.filter((s) => (categoryByType[s.activityType] ?? 'other') === id).length;

  return (
    <div className="stack-5">
      <div className="toolbar">
        <div className="segmented" role="group" aria-label="Filter training sessions by domain">
          {DOMAIN_FILTERS.map((f) => {
            const isActive = domainFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => selectDomain(f.id)}
                className={isActive ? 'active' : undefined}
              >
                {f.label} <span className="count">{countFor(f.id)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <RecordBars title="Load per session" unit="AU" records={visible.flatMap(s =>
        s.rpe === null ? [] : [{ date: s.date, value: s.durationMinutes * s.rpe, context: s.activityType }]
      )} />
      {visible.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TrainingIcon size={22} /></div>
          <div className="empty-state-title">No sessions in this category</div>
          <div className="empty-state-description">Choose another category or log a new session.</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => selectDomain('all')}>
            Show all sessions
          </button>
        </div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          <div className="table-scroll">
            <table className="data-table data-table-responsive data-table-compact">
              <caption className="sr-only">Training sessions, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Session</th>
                  <th scope="col" className="num">Duration</th>
                  <th scope="col" className="num">RPE</th>
                  <th scope="col" className="num">Load</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {visible.slice(0, displayLimit).map((session) => {
                  const load = session.rpe != null ? session.durationMinutes * session.rpe : null;
                  const category = categoryByType[session.activityType] ?? 'other';
                  return (
                    <tr key={session.id}>
                      <td data-label="Date" className="muted" style={{ whiteSpace: 'nowrap' }}>
                        {formatDate(session.date)}
                        {session.startTime ? <span className="text-xs" style={{ display: 'block' }}>{session.startTime}</span> : null}
                      </td>
                      <td data-label="Session" className="cell-primary">
                        <div className="stack-1" style={{ alignItems: 'inherit' }}>
                          <span className="responsive-td-primary">{activityLabel(session.activityType)}</span>
                          <span className="text-xs text-secondary">
                            {[toSentenceCase(category), session.intensity ? `${toSentenceCase(session.intensity)} intensity` : null].filter(Boolean).join(' · ')}
                          </span>
                          {session.notes && <span className="text-xs text-secondary">{session.notes}</span>}
                        </div>
                      </td>
                      <td data-label="Duration" className="num">{session.durationMinutes} min</td>
                      <td data-label="RPE" className="num">
                        {session.rpe != null ? `${session.rpe}/10` : <span className="muted">Not rated</span>}
                      </td>
                      <td data-label="Load" className="num">
                        {load != null ? <strong>{load} AU</strong> : <span className="muted" title="Load needs an RPE rating">—</span>}
                      </td>
                      <td data-label="Actions" className="num cell-actions">
                        <Link
                          href={domainFilter !== 'all' ? withReturnTo(`/training/${session.id}/edit`, currentListHref) : `/training/${session.id}/edit`}
                          aria-label={`Edit ${session.activityType.replace(/_/g, ' ')} session on ${session.date}`}
                          className="btn btn-ghost btn-sm"
                        >
                          <EditIcon size={13} /> Edit
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {visible.length > displayLimit && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 'var(--space-3)', borderTop: '1px solid var(--border-subtle)' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDisplayLimit(prev => prev + PAGE_SIZE)}
              >
                Show more sessions ({visible.length - displayLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
