'use client';

import { Fragment } from 'react';
import { SafeLink } from '@/components/navigation/SafeLink';

export interface BreadcrumbSegment {
  label: string;
  href?: string;
}

export function Breadcrumbs({ items }: { items: BreadcrumbSegment[] }) {
  if (items.length === 0) return null;

  return (
    <nav className="breadcrumb-bar" aria-label="Breadcrumb">
      <ol className="breadcrumb-list">
        {items.map((item, idx) => {
          const isLast = idx === items.length - 1;
          return (
            <Fragment key={`${item.label}-${idx}`}>
              {idx > 0 && (
                <li className="breadcrumb-sep" aria-hidden="true">
                  /
                </li>
              )}
              <li className="breadcrumb-item">
                {!isLast && item.href ? (
                  <SafeLink href={item.href} className="breadcrumb-link">
                    {item.label}
                  </SafeLink>
                ) : (
                  <span
                    className="breadcrumb-current"
                    aria-current={isLast ? 'page' : undefined}
                  >
                    {item.label}
                  </span>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
