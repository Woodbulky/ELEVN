'use client';

import { humanizeCodes } from '@/lib/display-labels';
import { useMemo, useState } from 'react';
import { ReturnActionLink } from '@/components/navigation/ReturnActionLink';
import { ArrowRightIcon, TimelineIcon } from '@/components/ui/Icons';
import { buildUrlWithParams, withReturnTo } from '@/lib/navigation/safe-return';

export interface TimelineItemView {
  key: string;
  date: string;
  time: string | null;
  type:
    | 'match'
    | 'training'
    | 'physical_development'
    | 'sleep'
    | 'recovery'
    | 'nutrition'
    | 'goals'
    | 'intelligence'
    | 'other';
  categoryLabel: string;
  title: string;
  summary: string;
  primaryStat?: string;
  secondaryStat?: string;
  link?: string;
  entryClassName: string;
}

const TYPE_FILTERS: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'All Entries' },
  { id: 'match', label: 'Cricket' },
  { id: 'training', label: 'Training' },
  { id: 'physical_development', label: 'Physical Dev' },
  { id: 'sleep', label: 'Sleep' },
  { id: 'recovery', label: 'Recovery' },
  { id: 'nutrition', label: 'Nutrition' },
  { id: 'goals', label: 'Goals' },
  { id: 'intelligence', label: 'Intelligence' },
];

function formatDayLabel(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr || 'Date unavailable';
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${days[d.getUTCDay()] ?? ''}, ${d.getUTCDate()} ${months[d.getUTCMonth()] ?? ''} ${d.getUTCFullYear()}`;
}

const PAGE_SIZE = 60;

export function TimelineClient({
  items,
  initialType = 'all',
}: {
  items: TimelineItemView[];
  initialType?: string;
}) {
  const [activeType, setActiveType] = useState<string>(initialType);
  const [displayLimit, setDisplayLimit] = useState(PAGE_SIZE);

  function selectType(nextType: string) {
    setActiveType(nextType);
    setDisplayLimit(PAGE_SIZE);
    if (typeof window !== 'undefined') {
      const url = buildUrlWithParams('/timeline', {
        type: nextType !== 'all' ? nextType : undefined,
      });
      window.history.replaceState(null, '', url);
    }
  }

  const currentTimelineHref = buildUrlWithParams('/timeline', {
    type: activeType !== 'all' ? activeType : undefined,
  });

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: items.length };
    for (const item of items) {
      map[item.type] = (map[item.type] ?? 0) + 1;
    }
    return map;
  }, [items]);

  const visibleItems = useMemo(() => {
    if (activeType === 'all') return items;
    return items.filter(item => item.type === activeType);
  }, [items, activeType]);

  const groupedDates = useMemo(() => {
    const grouped: Record<string, TimelineItemView[]> = {};
    for (const item of visibleItems.slice(0, displayLimit)) {
      if (!grouped[item.date]) grouped[item.date] = [];
      grouped[item.date].push(item);
    }
    return Object.keys(grouped)
      .sort((a, b) => b.localeCompare(a))
      .map(date => ({ date, entries: grouped[date] }));
  }, [visibleItems, displayLimit]);

  return (
    <div>
      {/* Filter Chips */}
      <div
        role="group"
        aria-label="Filter timeline entries by category"
        style={{
          display: 'flex',
          gap: 'var(--space-2)',
          flexWrap: 'wrap',
          marginBottom: 'var(--space-6)',
        }}
      >
        {TYPE_FILTERS.map(filter => {
          const count = counts[filter.id] ?? 0;
          if (filter.id !== 'all' && count === 0) return null;
          const isActive = activeType === filter.id;
          return (
            <button
              key={filter.id}
              type="button"
              aria-pressed={isActive}
              className={`mi-chip${isActive ? ' mi-chip-active' : ''}`}
              onClick={() => selectType(filter.id)}
            >
              <span>{filter.label}</span>
              <span className="mono-num" style={{ opacity: 0.72, fontSize: '10px' }}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {visibleItems.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TimelineIcon size={22} /></div>
          <div className="empty-state-title">No matching timeline entries</div>
          <div className="empty-state-description">
            Try switching categories or clearing the active filter.
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => selectType('all')}>
            Show All Entries
          </button>
        </div>
      ) : (
        <div className="timeline">
          {groupedDates.map(({ date, entries }) => (
            <div key={date} className="timeline-day">
              <div className="timeline-date mono-num">{formatDayLabel(date)}</div>
              {entries.map(item => {
                const body = (
                  <div className={`timeline-entry ${item.entryClassName}`}>
                    <div className="timeline-time mono-num">
                      {item.time || item.categoryLabel}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                        <span className="badge badge-gray" style={{ fontSize: '10px' }}>
                          {item.categoryLabel}
                        </span>
                        <span className="timeline-title">{item.title}</span>
                      </div>
                      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', marginTop: '3px' }}>
                        {humanizeCodes(item.summary)}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexShrink: 0 }}>
                      {item.primaryStat && (
                        <div style={{ textAlign: 'right' }}>
                          <div className="mono-num" style={{ fontSize: 'var(--text-base)', fontWeight: 700, color: 'var(--text-primary)' }}>
                            {item.primaryStat}
                          </div>
                          {item.secondaryStat && (
                            <div className="mono-num" style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>
                              {item.secondaryStat}
                            </div>
                          )}
                        </div>
                      )}
                      {item.link && (
                        <span style={{ color: 'var(--text-tertiary)', display: 'inline-flex', alignItems: 'center' }}>
                          <ArrowRightIcon size={14} />
                        </span>
                      )}
                    </div>
                  </div>
                );

                return item.link ? (
                  <ReturnActionLink
                    key={item.key}
                    href={activeType !== 'all' ? withReturnTo(item.link, currentTimelineHref) : item.link}
                    style={{ textDecoration: 'none', display: 'block' }}
                  >
                    {body}
                  </ReturnActionLink>
                ) : (
                  <div key={item.key}>{body}</div>
                );
              })}
            </div>
          ))}
          {visibleItems.length > displayLimit && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 'var(--space-4)' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDisplayLimit(prev => prev + PAGE_SIZE)}
              >
                Show Earlier Entries ({visibleItems.length - displayLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
