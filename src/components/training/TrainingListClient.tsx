'use client';

import Link from 'next/link';
import { RecordBars } from '@/components/charts/RecordBars';
import { useMemo, useState } from 'react';
import { ACTIVITY_TYPES } from '@/types';
import { EditIcon, TrainingIcon } from '@/components/ui/Icons';
import { buildUrlWithParams, withReturnTo } from '@/lib/navigation/safe-return';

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
  { id: 'all', label: 'All Sessions' },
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

  return (
    <div>
      <div
        role="group"
        aria-label="Filter training sessions by domain"
        style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginBottom: 'var(--space-5)' }}
      >
        {DOMAIN_FILTERS.map(f => {
          const isActive = domainFilter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={isActive}
              onClick={() => selectDomain(f.id)}
              className={`mi-chip${isActive ? ' mi-chip-active' : ''}`}
            >
              {f.label}
            </button>
          );
        })}
      </div>

      <RecordBars title="Load per session" unit="AU" records={visible.flatMap(s =>
        s.rpe === null ? [] : [{ date: s.date, value: s.durationMinutes * s.rpe, context: s.activityType }]
      )} />
      {visible.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TrainingIcon size={22} /></div>
          <div className="empty-state-title">No sessions in this category</div>
          <div className="empty-state-description">Adjust the domain filter above or log a new session.</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => selectDomain('all')}>
            Show All Sessions
          </button>
        </div>
      ) : (
        <div className="stagger-children" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          {visible.slice(0, displayLimit).map(session => {
            const load = session.rpe != null ? session.durationMinutes * session.rpe : null;
            const category = categoryByType[session.activityType] ?? 'other';
            return (
              <div key={session.id} className="card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginBottom: 'var(--space-1)', flexWrap: 'wrap' }}>
                      <span className="badge badge-purple" style={{ fontSize: '10px', textTransform: 'capitalize' }}>
                        {category}
                      </span>
                      <span style={{ fontWeight: 700, color: 'var(--text-primary)', textTransform: 'capitalize' }}>
                        {session.activityType.replace(/_/g, ' ')}
                      </span>
                      {session.intensity && <span className="badge badge-gray">{session.intensity}</span>}
                    </div>
                    <div className="text-xs text-tertiary mono-num">
                      {session.date}
                      {session.startTime ? ` · ${session.startTime}` : ''}
                      {` · ${session.durationMinutes} min`}
                    </div>
                    {session.notes && (
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: '4px' }}>
                        {session.notes}
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
                    <div style={{ textAlign: 'right' }}>
                      <div className="mono-num" style={{ fontWeight: 700, fontSize: 'var(--text-lg)' }}>
                        {load != null ? `${load} AU` : '—'}
                      </div>
                      <div className="text-xs text-tertiary mono-num">
                        {session.rpe != null ? `RPE ${session.rpe}/10` : 'RPE unrated'}
                      </div>
                    </div>
                    <Link
                      href={domainFilter !== 'all' ? withReturnTo(`/training/${session.id}/edit`, currentListHref) : `/training/${session.id}/edit`}
                      aria-label={`Edit ${session.activityType.replace(/_/g, ' ')} session on ${session.date}`}
                      className="btn btn-ghost btn-sm"
                    >
                      <EditIcon size={13} /> Edit
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}
          {visible.length > displayLimit && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 'var(--space-2)' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDisplayLimit(prev => prev + PAGE_SIZE)}
              >
                Show More Sessions ({visible.length - displayLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
