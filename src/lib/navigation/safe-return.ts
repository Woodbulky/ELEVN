export type QueryParamValue = string | string[] | undefined;

const AUTH_LOOP_PREFIXES = ['/login', '/register', '/recover'];

/**
 * Normalizes Next.js App Router `searchParams` entries (string or string[]) to a single trimmed string.
 */
export function pickFirstSearchParam(value: QueryParamValue): string {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
  return typeof value === 'string' ? value : '';
}

/**
 * Validates and normalizes an internal navigation return path.
 * Blocks open redirects (`//`, protocol prefixes, backslashes, control chars),
 * `/api/*` endpoints, and auth loop routes; preserves relative path, query, and hash.
 */
export function sanitizeReturnPath(
  raw: string | null | undefined,
  fallback = '/'
): string {
  const safeFallback =
    fallback === '' ? '' : fallback.startsWith('/') && !fallback.startsWith('//') ? fallback : '/';
  if (typeof raw !== 'string') return safeFallback;

  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return safeFallback;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return safeFallback;
  if (/[\r\n\0\\]/.test(trimmed)) return safeFallback;

  try {
    const parsed = new URL(trimmed, 'https://elevn.local');
    if (parsed.origin !== 'https://elevn.local') return safeFallback;
    if (parsed.pathname.startsWith('/api/')) return safeFallback;
    if (AUTH_LOOP_PREFIXES.some(prefix => parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`))) {
      return safeFallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return safeFallback;
  }
}

/**
 * Builds an internal URL preserving non-empty query parameters in canonical order.
 */
export function buildUrlWithParams(
  basePath: string,
  params: Record<string, string | null | undefined>,
  hash?: string
): string {
  const cleanBase = sanitizeReturnPath(basePath, '/');
  const sp = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (typeof val === 'string' && val.length > 0) {
      sp.set(key, val);
    }
  }
  const query = sp.toString();
  const suffix = hash ? `#${hash.replace(/^#/, '')}` : '';
  return query ? `${cleanBase}?${query}${suffix}` : `${cleanBase}${suffix}`;
}

/**
 * Appends a validated `returnTo` query parameter to an internal target href.
 */
export function withReturnTo(targetHref: string, returnTo: string | null | undefined): string {
  if (!returnTo) return targetHref;
  const safeReturn = sanitizeReturnPath(returnTo, '');
  if (!safeReturn) return targetHref;
  const sep = targetHref.includes('?') ? '&' : '?';
  return `${targetHref}${sep}returnTo=${encodeURIComponent(safeReturn)}`;
}

/**
 * Maps a validated internal return path to a concise back-link label.
 */
export function getReturnLabel(returnPath: string, defaultLabel = 'Back'): string {
  const clean = sanitizeReturnPath(returnPath, '/');
  const pathname = clean.split(/[?#]/)[0] || '/';
  if (pathname === '/') return 'Dashboard';
  if (pathname === '/timeline') return 'Timeline';
  if (pathname === '/matches') return 'Matches';
  if (pathname.startsWith('/matches/')) return 'Match Detail';
  if (pathname === '/training') return 'Training';
  if (pathname === '/wellness') return 'Wellness';
  if (pathname === '/insights') return 'Intelligence Workspace';
  if (pathname === '/goals') return 'Goals';
  if (pathname.startsWith('/goals/')) return 'Goal Detail';
  if (pathname === '/performance') return 'Performance';
  if (pathname === '/report') return 'Weekly Report';
  if (pathname === '/profile') return 'Profile & Goals';
  if (pathname === '/onboarding') return 'Athlete Setup';
  return defaultLabel;
}

/**
 * Segment-safe sidebar active route matching (`/matches` does not match `/matches-other`).
 */
export function isSidebarRouteActive(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) return false;
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Maps any ELEVN route pathname to a human-readable section label for mobile/compact headers.
 */
export function getRouteSectionLabel(pathname: string | null | undefined): string {
  if (!pathname || pathname === '/') return 'Dashboard';
  if (pathname === '/timeline' || pathname.startsWith('/timeline/')) return 'Timeline';
  if (pathname === '/matches/new') return 'Log Match';
  if (/^\/matches\/[^/]+\/edit(?:\/|$)/.test(pathname)) return 'Edit Match';
  if (pathname.startsWith('/matches/')) return 'Match Detail';
  if (pathname === '/matches') return 'Matches';
  if (pathname === '/training/new') return 'Log Training';
  if (/^\/training\/[^/]+\/edit(?:\/|$)/.test(pathname)) return 'Edit Session';
  if (pathname.startsWith('/training')) return 'Training';
  if (pathname === '/wellness/new') return 'Log Wellness';
  if (/^\/wellness\/[^/]+\/[^/]+\/edit(?:\/|$)/.test(pathname)) return 'Edit Wellness';
  if (pathname.startsWith('/wellness')) return 'Wellness';
  if (pathname.startsWith('/insights')) return 'Workspace';
  if (pathname.startsWith('/goals/')) return 'Goal Detail';
  if (pathname.startsWith('/goals')) return 'Goals';
  if (pathname.startsWith('/performance')) return 'Performance';
  if (pathname.startsWith('/report')) return 'Weekly Report';
  if (pathname.startsWith('/profile')) return 'Profile & Goals';
  if (pathname.startsWith('/onboarding')) return 'Athlete Setup';
  return 'ELEVN';
}
