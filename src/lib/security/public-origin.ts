/**
 * Optional public "front door" URL (for example a Vercel domain that proxies every request to the
 * Render server). Set `ELEVN_PUBLIC_URL=https://<project>.vercel.app` on the server so that:
 * - same-origin checks on API mutations accept requests whose Origin is the public URL,
 * - Server Actions accept that Origin (see `serverActions.allowedOrigins` in next.config.ts),
 * - middleware redirects (for example to /login) keep the browser on the public URL.
 *
 * Edge-runtime safe: no Node.js imports. Returns null when unset or invalid.
 */
export function getConfiguredPublicOrigin(): string | null {
  const raw = process.env.ELEVN_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}
