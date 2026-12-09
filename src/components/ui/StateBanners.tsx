import type { ReactNode } from 'react';
import { AlertIcon, CheckIcon } from './Icons';

export function StatusAlertBanner({
  tone = 'danger',
  message,
  action,
  className = '',
}: {
  tone?: 'danger' | 'warning' | 'success' | 'info';
  message: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const isAssertive = tone === 'danger' || tone === 'warning';
  const Icon = tone === 'success' ? CheckIcon : AlertIcon;

  return (
    <div
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
      className={`alert alert-${tone} ${className}`.trim()}
    >
      <div className="alert-body">
        <Icon size={16} />
        <span>{message}</span>
      </div>
      {action ? <div className="alert-actions">{action}</div> : null}
    </div>
  );
}
