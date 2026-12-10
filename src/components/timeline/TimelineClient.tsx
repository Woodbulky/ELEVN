'use client';

import { humanizeCodes } from '@/lib/display-labels';
import { useMemo, useState } from 'react';
import { ReturnActionLink } from '@/components/navigation/ReturnActionLink';
import { ArrowRightIcon, TimelineIcon } from '@/components/ui/Icons';
import { buildUrlWithParams, withReturnTo } from '@/lib/navigation/safe-return';
import { formatLongDate } from '@/lib/format';
import type { TimelineItemView } from './timeline-items';

export type { TimelineItemView } from './timeline-items';

const TYPE_FILTERS: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'All activity' },
  { id: 'match', label: 'Matches' },
  { id: 'training', label: 'Training' },
  { id: 'physical_development', label: 'Physical development' },
  { id: 'sleep', label: 'Sleep' },
  { id: 'recovery', label: 'Recovery' },
  { id: 'nutrition', label: 'Nutrition' },
  { id: 'goals', label: 'Goals' },
  { id: 'intelligence', label: 'Observations' },
];

const PAGE_SIZE = 60;

function RowBody({ item }: { item: TimelineItemView }) {
  return (
    <>
      <div className="timeline-time">{item.time ?? ''}</div>
      <div style={{ minWidth: 0 }}>
        <div className="timeline-title">{item.title}</div>
        <div className="row-meta" style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', alignItems: 'center' }}>
          <span>{item.categoryLabel}</span>
          <span aria-hidden="true">·</span>
          <span className={`source-tag source-${item.source ?? 'athlete'}`}>{item.sourceLabel ?? 'You recorded'}</span>
          {item.summary && (
            <>
              <span aria-hidden="true">·</span>
              <span style={{ minWidth: 0 }}>{humanizeCodes(item.summary)}</span>
            </>
          )}
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
        {(item.primaryStat || item.secondaryStat) && (
          <div className="row-figure">
            {item.primaryStat && <strong>{item.primaryStat}</strong>}
            {item.secondaryStat && <small>{item.secondaryStat}</small>}
          </div>
        )}
        {item.link && !item.evidence && (
          <span style={{ color: 'var(--text-tertiary)', display: 'inline-flex' }} aria-hidden="true">
            <ArrowRightIcon size={14} />
          </span>
        )}
      </div>
    </>
  );
}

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
      <div className="toolbar" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div role="group" aria-label="Filter timeline by category" className="segmented">
          {TYPE_FILTERS.map(filter => {
            const count = counts[filter.id] ?? 0;
            if (filter.id !== 'all' && count === 0) return null;
            const isActive = activeType === filter.id;
            return (
              <button key={filter.id} type="button" aria-pressed={isActive} onClick={() => selectType(filter.id)}>
                {filter.label} <span className="count">{count}</span>
              </button>
            );
          })}
        </div>
        <div className="cluster text-xs text-secondary" aria-label="Source key">
          <span className="source-tag source-athlete">You recorded</span>
          <span className="source-tag source-system">Calculated by ELEVN</span>
          <span className="source-tag source-milestone">Goal milestone</span>
        </div>
      </div>

      {visibleItems.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><TimelineIcon size={20} /></div>
          <div className="empty-state-title">Nothing in this category yet</div>
          <div className="empty-state-description">Choose another category or show all activity.</div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => selectType('all')}>
            Show all activity
          </button>
        </div>
      ) : (
        <div className="timeline">
          {groupedDates.map(({ date, entries }) => (
            <section key={date} className="timeline-day" aria-label={formatLongDate(date)}>
              <h2 className="timeline-date">{formatLongDate(date)}</h2>
              <div className="row-list">
                {entries.map(item => {
                  const href = item.link
                    ? activeType !== 'all' ? withReturnTo(item.link, currentTimelineHref) : item.link
                    : null;

                  if (item.evidence) {
                    return (
                      <details key={item.key} className={item.entryClassName}>
                        <summary className="timeline-entry" style={{ cursor: 'pointer', listStyle: 'none' }}>
                          <RowBody item={item} />
                        </summary>
                        <div style={{ padding: '0 var(--space-4) var(--space-3) calc(56px + var(--space-3) + var(--space-4))' }}>
                          <div className="evidence-section-title" style={{ marginBottom: 4 }}>Supporting evidence</div>
                          <p className="text-sm text-secondary" style={{ marginBottom: 'var(--space-2)' }}>{humanizeCodes(item.evidence)}</p>
                          {href && (
                            <ReturnActionLink href={href} className="section-link">
                              Open related record →
                            </ReturnActionLink>
                          )}
                        </div>
                      </details>
                    );
                  }

                  return href ? (
                    <ReturnActionLink key={item.key} href={href} className={`timeline-entry ${item.entryClassName}`}>
                      <RowBody item={item} />
                    </ReturnActionLink>
                  ) : (
                    <div key={item.key} className={`timeline-entry ${item.entryClassName}`}>
                      <RowBody item={item} />
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
          {visibleItems.length > displayLimit && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 'var(--space-4)' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setDisplayLimit(prev => prev + PAGE_SIZE)}
              >
                Show earlier activity ({visibleItems.length - displayLimit} more)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
