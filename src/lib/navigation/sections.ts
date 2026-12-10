/**
 * ELEVN information architecture.
 *
 * Five athlete-facing sections replace the previous nine flat links. Every
 * existing route is preserved; sections only group them:
 *
 *   Overview      → /                         What matters today
 *   Activity      → /matches /training /wellness /timeline   Record and review
 *   Performance   → /performance              Understand trends
 *   Development   → /goals (+ ?view=development)            Goals and trajectory
 *   Intelligence  → /insights                 Priorities, evidence, conversation
 *
 * Profile and data settings live in the account menu.
 */

export interface NavChild {
  href: string;
  label: string;
  /** Match on a query parameter as well as the pathname (e.g. `/goals?view=development`). */
  query?: { key: string; value: string | null };
}

export interface NavSection {
  key: 'overview' | 'activity' | 'performance' | 'development' | 'intelligence';
  label: string;
  href: string;
  description: string;
  /** Path prefixes that belong to the section. */
  match: string[];
  children?: NavChild[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    key: 'overview',
    label: 'Overview',
    href: '/',
    description: 'Today’s focus and recent changes',
    match: ['/'],
  },
  {
    key: 'activity',
    label: 'Activity',
    href: '/matches',
    description: 'Matches, training, wellness and history',
    match: ['/matches', '/training', '/wellness', '/timeline'],
    children: [
      { href: '/matches', label: 'Matches' },
      { href: '/training', label: 'Training' },
      { href: '/wellness', label: 'Wellness' },
      { href: '/timeline', label: 'Timeline' },
    ],
  },
  {
    key: 'performance',
    label: 'Performance',
    href: '/performance',
    description: 'Trends across every dimension',
    match: ['/performance', '/report'],
  },
  {
    key: 'development',
    label: 'Development',
    href: '/goals',
    description: 'Goals and development over time',
    match: ['/goals'],
    children: [
      { href: '/goals', label: 'Goals', query: { key: 'view', value: null } },
      { href: '/goals?view=development', label: 'Athlete development', query: { key: 'view', value: 'development' } },
    ],
  },
  {
    key: 'intelligence',
    label: 'Intelligence',
    href: '/insights',
    description: 'Priorities, evidence and conversation',
    match: ['/insights'],
  },
];

export const LOG_ACTIONS = [
  { href: '/matches/new', label: 'Log match', description: 'Scorecard, context and conditions' },
  { href: '/training/new', label: 'Log training', description: 'Skill or physical session' },
  { href: '/wellness/new', label: 'Log wellness', description: 'Sleep, recovery check-in or food' },
] as const;

export const ACCOUNT_LINKS = [
  { href: '/profile', label: 'Profile' },
  { href: '/profile?tab=intelligence', label: 'Intelligence preferences' },
  { href: '/profile?tab=data', label: 'Data & backups' },
  { href: '/profile?tab=account', label: 'Account & security' },
] as const;

function pathMatches(pathname: string, prefix: string): boolean {
  if (prefix === '/') return pathname === '/';
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function getActiveSection(pathname: string | null | undefined): NavSection | null {
  if (!pathname) return null;
  return NAV_SECTIONS.find((section) => section.match.some((prefix) => pathMatches(pathname, prefix))) ?? null;
}

/** Whether a child tab is the current one for this pathname + query. */
export function isChildActive(
  child: NavChild,
  pathname: string | null | undefined,
  getParam: (key: string) => string | null
): boolean {
  if (!pathname) return false;
  const childPath = child.href.split('?')[0];
  if (child.query) {
    if (pathname !== childPath) return false;
    const current = getParam(child.query.key);
    return child.query.value === null ? !current : current === child.query.value;
  }
  return pathMatches(pathname, childPath);
}
