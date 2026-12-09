'use client';

import Link from 'next/link';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { useContext, type ComponentProps, type MouseEvent } from 'react';
import { withReturnTo } from '@/lib/navigation/safe-return';

/**
 * Header/page action link that snapshots the active pathname + search filters
 * at click time so server-rendered action buttons respect client-side filter changes.
 */
export function ReturnActionLink({
  href,
  onClick,
  children,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  const router = useContext(AppRouterContext);

  function handleClick(e: MouseEvent<HTMLAnchorElement>) {
    onClick?.(e);
    if (e.defaultPrevented) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (typeof window === 'undefined') return;

    const currentHere = `${window.location.pathname}${window.location.search}`;
    const targetHref = withReturnTo(href, currentHere);
    if (targetHref !== href) {
      e.preventDefault();
      if (router?.push) {
        router.push(targetHref);
      } else {
        window.location.assign(targetHref);
      }
    }
  }

  return (
    <Link href={href} onClick={handleClick} {...props}>
      {children}
    </Link>
  );
}
