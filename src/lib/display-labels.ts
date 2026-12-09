/**
 * Plain-language labels for internal codes (enum values, metric keys, units) that would
 * otherwise leak into the UI as `LIMITED_OVERS`, `runs_per_100_balls`, `needs_attention`, etc.
 *
 * Pure and dependency-light so it can run in server components, client components and services.
 */
import {
  BALL_TYPES,
  GOAL_PROGRESS_STATUS_LABELS,
  MATCH_ENVIRONMENTS,
  MATCH_FORMATS,
  PITCH_TYPES,
} from '@/types';

const EXPLICIT_LABELS: Record<string, string> = {
  // Units
  runs_per_100_balls: 'runs per 100 balls',
  runs_per_over: 'runs per over',
  runs_per_wicket: 'runs per wicket',
  minutes_per_week: 'min/week',
  minutes_per_session: 'min/session',
  sessions_per_week: 'sessions/week',
  scale_1_10: '(1–10 scale)',
  scale_1_5: '(1–5 scale)',
  // Metric keys
  batting_strike_rate: 'Batting strike rate',
  batting_average: 'Batting average',
  bowling_economy: 'Bowling economy',
  bowling_average: 'Bowling average',
  sleep_duration_hours: 'Sleep (hours)',
  conditioning_weekly_minutes: 'Weekly conditioning minutes',
  cricket_skill_training: 'Cricket skill training',
  // Recommendation eligibility
  ELIGIBLE: 'Eligible',
  ELIGIBLE_WITH_LIMITATIONS: 'Eligible (with limitations)',
  MONITORING_ONLY: 'Monitoring only',
  DATA_COLLECTION_REQUIRED: 'More data needed',
  EXPERIMENTAL: 'Experimental',
  SUPPRESSED: 'Suppressed',
  // Correlation strength
  very_strong: 'very strong',
  very_weak: 'very weak',
};

for (const list of [MATCH_FORMATS, MATCH_ENVIRONMENTS, BALL_TYPES, PITCH_TYPES]) {
  for (const { value, label } of list) {
    if (!(value in EXPLICIT_LABELS)) EXPLICIT_LABELS[value] = label;
  }
}
for (const [value, label] of Object.entries(GOAL_PROGRESS_STATUS_LABELS)) {
  if (!(value in EXPLICIT_LABELS)) EXPLICIT_LABELS[value] = label;
}

/** Turns `some_code` / `SOME_CODE` into `Some code` when no explicit label exists. */
function fallbackLabel(code: string): string {
  const words = code.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

/** Display label for a single code value; empty/nullish input returns ''. */
export function labelForCode(code: string | null | undefined): string {
  if (code == null) return '';
  const raw = String(code).trim();
  if (!raw) return '';
  if (raw in EXPLICIT_LABELS) return EXPLICIT_LABELS[raw];
  // Codes without separators (e.g. "T20", "League") are already readable.
  if (!/[_]/.test(raw)) return raw;
  return fallbackLabel(raw);
}

/** Display label for a unit; unit labels stay lower-case so they read naturally after a number. */
export function labelForUnit(unit: string | null | undefined): string {
  if (unit == null) return '';
  const raw = String(unit).trim();
  if (!raw) return '';
  if (raw in EXPLICIT_LABELS) return EXPLICIT_LABELS[raw];
  return raw.includes('_') ? raw.replace(/_+/g, ' ') : raw;
}

const SNAKE_TOKEN = /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g;
const KNOWN_PLAIN_CODES = /\b(LIMITED_OVERS|BOX_TURF|TENNIS|LEATHER|ASTROTURF|MATTING|GROUND|TEST)\b/g;

/**
 * Replaces code-like tokens inside free text (server summaries, chat answers, rationales).
 * Only snake_case tokens are rewritten generically; a short list of known upper-case
 * single-word enum values used in match context strings is mapped explicitly.
 */
export function humanizeCodes(text: string): string;
export function humanizeCodes(text: string | null | undefined): string | null | undefined;
export function humanizeCodes(text: string | null | undefined): string | null | undefined {
  if (!text) return text;
  return text
    .replace(SNAKE_TOKEN, (token) => {
      if (token in EXPLICIT_LABELS) {
        const label = EXPLICIT_LABELS[token];
        // Keep sentence flow: metric/status codes in running text read better lower-cased.
        return /^[A-Z]/.test(token) ? label : label.toLowerCase();
      }
      return token.replace(/_+/g, ' ').toLowerCase();
    })
    .replace(KNOWN_PLAIN_CODES, (token, _m, offset: number, whole: string) => {
      // Only rewrite when used as a bracketed/dotted context value, not inside prose like "TEST match".
      const before = whole.slice(Math.max(0, offset - 3), offset);
      const after = whole.slice(offset + token.length, offset + token.length + 3);
      const inContext = /[\[·(]\s*$/.test(before) || /^\s*[\]·)]/.test(after);
      return inContext && token in EXPLICIT_LABELS ? EXPLICIT_LABELS[token] : token;
    });
}
