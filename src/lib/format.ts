/**
 * Display formatting helpers shared across the UI.
 *
 * These only change how already-computed values are written on screen.
 * They never compute analytics, and a missing value is always rendered as an
 * explicit placeholder rather than as zero.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const dayMonthYear = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

const dayMonth = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

const weekdayDayMonthYear = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Date-only strings are calendar dates: pin them to UTC so they never shift a day.
  const parsed = new Date(DATE_ONLY.test(trimmed) ? `${trimmed}T00:00:00Z` : trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** `2026-12-08` → `8 Dec 2026`. Returns the original text when it is not a date. */
export function formatDate(value: string | Date | null | undefined, fallback = '—'): string {
  const date = toDate(value);
  if (!date) return typeof value === 'string' && value.trim() ? value : fallback;
  return dayMonthYear.format(date);
}

/** `2026-12-08` → `8 Dec` (for dense lists where the year is implied). */
export function formatShortDate(value: string | Date | null | undefined, fallback = '—'): string {
  const date = toDate(value);
  if (!date) return typeof value === 'string' && value.trim() ? value : fallback;
  return dayMonth.format(date);
}

/** `2026-12-08` → `Tuesday, 8 Dec 2026` (timeline day headers). */
export function formatLongDate(value: string | Date | null | undefined, fallback = '—'): string {
  const date = toDate(value);
  if (!date) return typeof value === 'string' && value.trim() ? value : fallback;
  return weekdayDayMonthYear.format(date);
}

/** Formats a finite number with fixed decimals; `null`/`NaN` become the placeholder. */
export function formatNumber(
  value: number | null | undefined,
  decimals = 0,
  fallback = '—'
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  return value.toLocaleString('en-GB', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Signed change for display (`+4.2`, `−1.0`), using a true minus sign. */
export function formatSigned(value: number | null | undefined, decimals = 1, suffix = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value).toFixed(decimals);
  if (Number(abs) === 0) return `0${suffix}`;
  return `${value > 0 ? '+' : '−'}${abs}${suffix}`;
}

/** Initials for the account button (`Arjun Mehta` → `AM`). */
export function initialsFor(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'A';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/**
 * Neutral description of the acute:chronic workload ratio. The ratio only
 * compares recent load with the longer-term average; it is shown as a band,
 * never as a safety or readiness verdict.
 */
export function describeWorkloadRatio(acwr: number | null | undefined): {
  value: string;
  band: string;
  note: string;
} {
  const note =
    'Compares the last 7 days of rated load with your 28-day average. It describes how quickly load is changing — it is not an injury or readiness prediction.';
  if (acwr === null || acwr === undefined || !Number.isFinite(acwr)) {
    return { value: '—', band: 'Not enough rated sessions yet', note };
  }
  const band =
    acwr < 0.8
      ? 'Below 0.8 · lighter than usual'
      : acwr <= 1.3
        ? 'Within 0.8–1.3 · similar to usual'
        : acwr <= 1.5
          ? '1.3–1.5 · heavier than usual'
          : 'Above 1.5 · much heavier than usual';
  return { value: acwr.toFixed(2), band, note };
}

/** "WON" → "Won", "high" → "High", "batting" → "Batting"; mixed-case strings are left alone. */
export function toSentenceCase(value: string | null | undefined): string {
  if (!value) return '';
  const raw = value.replace(/_+/g, ' ').trim();
  if (!raw) return '';
  const lower = raw === raw.toUpperCase() || raw === raw.toLowerCase() ? raw.toLowerCase() : raw;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
