'use client';

import Link from 'next/link';
import type { ComponentProps, MouseEvent } from 'react';
import { useOptionalUnsavedChanges } from '@/components/navigation/UnsavedChangesContext';

type SafeLinkProps = ComponentProps<typeof Link> & {
  onBeforeNavigate?: () => void;
};

/**
 * Drop-in Next Link wrapper that respects modifier clicks/new tabs,
 * and prompts before discarding unsaved form changes when left-clicked.
 */
export function SafeLink({ href, onClick, onBeforeNavigate, ...props }: SafeLinkProps) {
  const unsaved = useOptionalUnsavedChanges();

  function handleClick(e: MouseEvent<HTMLAnchorElement>) {
    onClick?.(e);
    if (e.defaultPrevented) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (props.target && props.target !== '_self') return;

    const targetHref = typeof href === 'string' ? href : '';
    if (!targetHref || targetHref.startsWith('#')) {
      onBeforeNavigate?.();
      return;
    }

    if (unsaved && unsaved.hasDirtyEntries()) {
      e.preventDefault();
      unsaved.requestNavigate(targetHref, onBeforeNavigate);
      return;
    }

    onBeforeNavigate?.();
  }

  return <Link href={href} onClick={handleClick} {...props} />;
}
