import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

/**
 * Security Headers & CSP Policy (Phase A — Priority 1):
 * - Next.js 15 App Router emits inline RSC hydration scripts (`self.__next_f.push`) without nonces,
 *   and React / Recharts / globals.css use inline styles plus Google Fonts (`fonts.googleapis.com`,
 *   `fonts.gstatic.com`). Therefore `'unsafe-inline'` remains documented for `script-src` and
 *   `style-src`, while `'unsafe-eval'` is strictly stripped in production builds.
 * - All Groq LLM requests run server-side; `connect-src` stays restricted to `'self'`.
 */
const cspDirectives = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

/**
 * Optional public front-door host (ELEVN_PUBLIC_URL, e.g. a Vercel domain proxying to Render).
 * Server Actions reject requests whose Origin differs from the server's host unless it is allow-listed here.
 */
function resolvePublicHost(): string | null {
  const raw = process.env.ELEVN_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}
const publicHost = resolvePublicHost();

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["better-sqlite3"],
  ...(publicHost ? { experimental: { serverActions: { allowedOrigins: [publicHost] } } } : {}),
  async redirects() {
    // Legacy weekly report now lives in the Performance Hub (real HTTP redirect; the page-level
    // redirect() would only stream a client-side redirect because of the root loading.tsx).
    return [{ source: "/report", destination: "/performance?view=reports&range=7", permanent: false }];
  },
  async headers() {
    const forceHttps = process.env.ELEVN_FORCE_HTTPS_COOKIES?.trim().toLowerCase() === "true";
    const baseSecurityHeaders = [
      { key: "Content-Security-Policy", value: cspDirectives },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=(), payment=()",
      },
      ...(forceHttps
        ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
        : []),
    ];

    return [
      {
        source: "/:path*",
        headers: baseSecurityHeaders,
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [
          { key: "Content-Type", value: "application/manifest+json; charset=utf-8" },
          { key: "Cache-Control", value: "public, max-age=3600, must-revalidate" },
        ],
      },
      {
        source: "/icons/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" },
        ],
      },
    ];
  },
};

export default nextConfig;
