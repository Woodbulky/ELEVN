'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { SafeLink } from '@/components/navigation/SafeLink';
import { getActiveSection, isChildActive } from '@/lib/navigation/sections';

/**
 * Secondary tabs for sections that group several routes (Activity, Development).
 * Hidden on create/edit/detail routes, where breadcrumbs provide the way back.
 */
export function SectionNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const section = getActiveSection(pathname);
  if (!section?.children || !pathname) return null;

  const isTopLevel = section.children.some((child) => child.href.split('?')[0] === pathname);
  if (!isTopLevel) return null;

  return (
    <nav className="subnav" aria-label={`${section.label} sections`}>
      {section.children.map((child) => {
        const active = isChildActive(child, pathname, (key) => searchParams.get(key));
        return (
          <SafeLink key={child.href} href={child.href} aria-current={active ? 'page' : undefined}>
            {child.label}
          </SafeLink>
        );
      })}
    </nav>
  );
}
