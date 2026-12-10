import type { ReactNode } from 'react';

/**
 * Standard page header: optional context line, title, one-sentence purpose and
 * right-aligned actions. Keeps every route aligned to the same rhythm.
 */
export function PageHeader({
  title,
  context,
  description,
  actions,
  id,
}: {
  title: ReactNode;
  context?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  id?: string;
}) {
  return (
    <header className="page-header">
      <div style={{ minWidth: 0 }}>
        {context && <div className="page-header-eyebrow">{context}</div>}
        <h1 className="page-title" id={id}>{title}</h1>
        {description && <p className="page-subtitle">{description}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

/** Section heading with an optional description and trailing link/action. */
export function SectionHeader({
  title,
  description,
  action,
  id,
  as: Tag = 'h2',
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  id?: string;
  as?: 'h2' | 'h3';
}) {
  return (
    <div className="section-header">
      <div style={{ minWidth: 0 }}>
        <Tag className="section-title" id={id}>{title}</Tag>
        {description && <p className="section-description">{description}</p>}
      </div>
      {action}
    </div>
  );
}
