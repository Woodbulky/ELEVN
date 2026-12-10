import { z } from 'zod';
import {
  ACTIVITY_TYPES,
  BALL_TYPES,
  BATTING_POSITIONS,
  BATTING_STYLES,
  BOWLING_STYLES,
  DATA_CLASSES,
  DEVELOPMENT_PRIORITIES,
  DISMISSAL_TYPES,
  EXPERIENCE_LEVELS,
  INTENSITY_LEVELS,
  MATCH_ENVIRONMENTS,
  MATCH_FORMATS,
  MATCH_TYPES,
  ONBOARDING_FORMATS,
  PITCH_TYPES,
  PLAYING_ROLES,
  PRIMARY_SPORTS,
  RECORD_STATUSES,
  TRAINING_AVAILABILITIES,
  TRAINING_ENVIRONMENTS,
  WEEKDAYS,
  getValidResultsForFormat,
  type DataClass,
  type DataSource,
  type MatchFormat,
  type MatchResult,
  type RecordStatus,
} from '@/types';

// ─── Helper & Result Types ───────────────────────────────────────────────────

export type ValidationOutcome<T> =
  | { success: true; data: T }
  | { success: false; error: string; fieldErrors: Record<string, string[]> };

const VALID_SOURCES = [
  'manual',
  'cricheroes',
  'strava',
  'apple_health',
  'health_connect',
  'garmin',
  'whoop',
  'system',
  'groq',
] as const satisfies readonly DataSource[];

const VALID_ACTIVITY_VALUES = ACTIVITY_TYPES.map(a => a.value) as [string, ...string[]];
const VALID_FORMAT_VALUES = MATCH_FORMATS.map(f => f.value) as [MatchFormat, ...MatchFormat[]];
const VALID_ENV_VALUES = MATCH_ENVIRONMENTS.map(e => e.value) as [string, ...string[]];
const VALID_BALL_VALUES = BALL_TYPES.map(b => b.value) as [string, ...string[]];
const VALID_PITCH_VALUES = PITCH_TYPES.map(p => p.value) as [string, ...string[]];
const VALID_MATCH_TYPES = MATCH_TYPES.map(m => m.value) as [string, ...string[]];
const VALID_DISMISSALS = DISMISSAL_TYPES.map(d => d.value) as [string, ...string[]];

// ─── Date, Time, Units & Overs Primitives ────────────────────────────────────

export function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  if (y < 1900 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isPlausibleDateOfBirth(dateStr: string): boolean {
  if (!isValidCalendarDate(dateStr)) return false;
  const todayIso = new Date().toISOString().slice(0, 10);
  if (dateStr > todayIso) return false;
  const birthYear = Number(dateStr.slice(0, 4));
  const currentYear = Number(todayIso.slice(0, 4));
  const ageYears = currentYear - birthYear;
  return ageYears >= 5 && ageYears <= 120;
}

function parseMinutes24h(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

export const isoDateSchema = z
  .string()
  .trim()
  .refine(isValidCalendarDate, { message: 'Must be a valid calendar date (YYYY-MM-DD)' });

export const time24hSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must be in HH:MM 24-hour format');

/**
 * Validates cricket overs using exact integer ball counts.
 * Valid examples: 0, 0.1..0.5, 4, 4.3 (= 27 balls).
 * Invalid examples: -1, 0.6, 1.8, 2.25, NaN.
 */
export function validateOversWithBalls(
  overs: number
): { valid: true; balls: number; normalizedOvers: number } | { valid: false; error: string } {
  if (typeof overs !== 'number' || !Number.isFinite(overs)) {
    return { valid: false, error: 'Overs must be a finite number' };
  }
  if (overs < 0) {
    return { valid: false, error: 'Overs cannot be negative' };
  }
  const scaled = Math.round(overs * 10);
  if (Math.abs(overs * 10 - scaled) > 1e-6) {
    return { valid: false, error: 'Overs can only have one decimal digit representing balls (.0 to .5)' };
  }
  const completeOvers = Math.floor(scaled / 10);
  const ballsPart = scaled % 10;
  if (ballsPart > 5) {
    return { valid: false, error: `Invalid ball count .${ballsPart} in overs (must be .0 to .5)` };
  }
  if (completeOvers > 450) {
    return { valid: false, error: 'Overs value exceeds realistic match bounds' };
  }
  const balls = completeOvers * 6 + ballsPart;
  const normalizedOvers = Number(`${completeOvers}.${ballsPart}`);
  return { valid: true, balls, normalizedOvers };
}

const ALLOWED_MEASUREMENT_UNITS = new Set([
  'cm',
  'kg',
  'count',
  'overs_base6',
  'runs',
  'runs_per_100_balls',
  'runs_per_over',
  'scale_1_10',
  'scale_1_5',
  'minutes',
  'rpe_x_minutes',
  'meters',
  'bpm',
  'kcal',
  'g',
  'ml',
  'hours',
  'percent_0_100',
  'ms',
  'domain_specific',
  'strike_rate',
  'ratio',
  'tokens',
  'iso_timestamp',
  'metric_specific',
  'percent',
  'min_per_km',
  'km',
  'sessions_per_week',
  'catches',
  'wickets',
  'errors',
  'balls_per_wicket',
  'percent_win',
  'minutes_per_week',
  'qualitative',
  'rpo',
  'hours_per_night',
  'balls',
]);

export function validateMeasurementUnits(
  raw: string | Record<string, string> | undefined
): { valid: true; serialized?: string } | { valid: false; error: string } {
  if (raw === undefined) return { valid: true };
  let obj: Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { valid: false, error: 'measurement_units must be a JSON object mapping fields to units' };
      }
      obj = parsed as Record<string, unknown>;
    } catch {
      return { valid: false, error: 'measurement_units must be valid JSON' };
    }
  } else {
    obj = raw;
  }

  for (const [key, unit] of Object.entries(obj)) {
    if (!key.trim() || typeof unit !== 'string' || !ALLOWED_MEASUREMENT_UNITS.has(unit)) {
      return { valid: false, error: `Unsupported measurement unit '${String(unit)}' for '${key}'` };
    }
  }
  return { valid: true, serialized: JSON.stringify(obj) };
}

export const dataSourceSchema = z.enum(VALID_SOURCES);
export const dataClassSchema = z.enum(DATA_CLASSES as [DataClass, ...DataClass[]]);
export const recordStatusSchema = z.enum(RECORD_STATUSES as [RecordStatus, ...RecordStatus[]]);

function zodToOutcome<T>(parsed: z.SafeParseReturnType<unknown, T>): ValidationOutcome<T> {
  if (parsed.success) return { success: true, data: parsed.data };
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_root';
    if (!fieldErrors[key]) fieldErrors[key] = [];
    fieldErrors[key].push(issue.message);
  }
  const firstMsg = parsed.error.issues[0]?.message || 'Validation failed';
  return { success: false, error: firstMsg, fieldErrors };
}

// ─── 1. Cricket Match + Batting + Bowling + Fielding Validation ──────────────

const BATTING_ZERO_BALL_IMPOSSIBLE_DISMISSALS = new Set([
  'Bowled',
  'Caught',
  'LBW',
  'Stumped',
  'Hit Wicket',
]);

const battingInputSchema = z
  .object({
    runs: z.number().int('Runs must be an integer').min(0, 'Runs cannot be negative').max(1000),
    balls: z.number().int('Balls must be an integer').min(0, 'Balls cannot be negative').max(2000),
    fours: z.number().int('Fours must be an integer').min(0, 'Fours cannot be negative').max(250).optional(),
    sixes: z.number().int('Sixes must be an integer').min(0, 'Sixes cannot be negative').max(200).optional(),
    battingPosition: z.number().int().min(1, 'Batting position must be 1–11').max(11, 'Batting position must be 1–11').optional(),
    dismissal: z.enum(VALID_DISMISSALS).optional(),
  })
  .superRefine((b, ctx) => {
    const fours = b.fours ?? 0;
    const sixes = b.sixes ?? 0;
    const boundaryRuns = fours * 4 + sixes * 6;
    if (boundaryRuns > b.runs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['runs'],
        message: `Boundary runs (${boundaryRuns}) cannot exceed total runs (${b.runs})`,
      });
    }
    if (fours + sixes > b.balls) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['balls'],
        message: `Total boundaries (${fours + sixes}) cannot exceed balls faced (${b.balls})`,
      });
    }
    if (b.runs > 0 && b.balls === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['balls'],
        message: 'Cannot score runs with 0 balls faced',
      });
    }
    if (b.balls === 0 && b.dismissal && BATTING_ZERO_BALL_IMPOSSIBLE_DISMISSALS.has(b.dismissal)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dismissal'],
        message: `Dismissal '${b.dismissal}' cannot occur with 0 balls faced`,
      });
    }
    if (b.dismissal === 'Did Not Bat' && (b.runs > 0 || b.balls > 0 || fours > 0 || sixes > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dismissal'],
        message: 'Did Not Bat cannot have runs, balls, or boundaries recorded',
      });
    }
  });

const bowlingInputSchema = z
  .object({
    overs: z.number().finite('Overs must be a finite number'),
    runsConceded: z.number().int('Runs conceded must be an integer').min(0, 'Runs conceded cannot be negative').max(1000),
    wickets: z.number().int('Wickets must be an integer').min(0, 'Wickets cannot be negative').max(10, 'Wickets cannot exceed 10').optional(),
    maidens: z.number().int('Maidens must be an integer').min(0, 'Maidens cannot be negative').max(100).optional(),
    wides: z.number().int('Wides must be an integer').min(0, 'Wides cannot be negative').max(200).optional(),
    noBalls: z.number().int('No balls must be an integer').min(0, 'No balls cannot be negative').max(200).optional(),
  })
  .superRefine((bw, ctx) => {
    const oversCheck = validateOversWithBalls(bw.overs);
    if (!oversCheck.valid) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['overs'], message: oversCheck.error });
      return;
    }
    const completedOvers = Math.floor(oversCheck.balls / 6);
    const maidens = bw.maidens ?? 0;
    const wides = bw.wides ?? 0;
    const noBalls = bw.noBalls ?? 0;
    const wickets = bw.wickets ?? 0;

    if (maidens > completedOvers) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maidens'],
        message: `Maidens (${maidens}) cannot exceed completed overs (${completedOvers})`,
      });
    }
    if (bw.runsConceded < wides + noBalls) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['runsConceded'],
        message: `Runs conceded (${bw.runsConceded}) cannot be less than wides + no balls (${wides + noBalls})`,
      });
    }
    if (oversCheck.balls === 0 && (wickets > 0 || maidens > 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['overs'],
        message: 'Cannot record wickets or maidens with 0.0 overs bowled',
      });
    }
    if (oversCheck.balls === 0 && bw.runsConceded > wides + noBalls) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['overs'],
        message: 'Runs conceded off legal deliveries require overs > 0',
      });
    }
  });

const fieldingInputSchema = z.object({
  catches: z.number().int().min(0, 'Catches cannot be negative').max(20).optional(),
  runOuts: z.number().int().min(0, 'Run outs cannot be negative').max(20).optional(),
  stumpings: z.number().int().min(0, 'Stumpings cannot be negative').max(20).optional(),
  errors: z.number().int().min(0, 'Errors cannot be negative').max(100).optional(),
});

const upperEnumPreprocess = (v: unknown) =>
  typeof v === 'string' ? v.trim().toUpperCase() : v;

export const matchInputSchema = z
  .object({
    date: isoDateSchema,
    ownTeamName: z.string().trim().min(1, 'Your team name is required').max(120),
    opponent: z.string().trim().min(1, 'Opponent team name is required').max(120),
    format: z.preprocess(upperEnumPreprocess, z.enum(VALID_FORMAT_VALUES)),
    matchEnvironment: z.preprocess(
      upperEnumPreprocess,
      z.enum(VALID_ENV_VALUES, { message: 'Valid match environment is required' })
    ),
    venue: z.string().trim().min(1, 'Venue is required').max(150),
    matchType: z.enum(VALID_MATCH_TYPES).optional(),
    result: z.string().trim().min(1, 'Match result is required'),
    ballType: z.preprocess(
      upperEnumPreprocess,
      z.enum(VALID_BALL_VALUES, { message: 'Valid ball type is required' })
    ),
    customBallType: z.string().trim().max(80).optional(),
    pitchType: z.preprocess(
      upperEnumPreprocess,
      z.enum(VALID_PITCH_VALUES, { message: 'Valid pitch type is required' })
    ),
    matchOvers: z.number().int('Match overs must be an integer').min(1).max(100).nullable().optional(),
    notes: z.string().trim().max(4000).optional(),
    energyRating: z.number().int().min(1).max(10).nullable().optional(),
    fatigueRating: z.number().int().min(1).max(10).nullable().optional(),
    confidenceRating: z.number().int().min(1).max(10).nullable().optional(),
    matchIntensity: z.number().int().min(1).max(10).nullable().optional(),
    batting: battingInputSchema.optional(),
    bowling: bowlingInputSchema.optional(),
    fielding: fieldingInputSchema.optional(),
    expectedUpdatedAt: z.string().trim().max(64).optional(),
  })
  .superRefine((m, ctx) => {
    if (m.ballType === 'OTHER' && (!m.customBallType || !m.customBallType.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['customBallType'],
        message: 'Specify custom ball type when Ball Type is OTHER',
      });
    }
    const validResults = getValidResultsForFormat(m.format);
    if (!validResults.includes(m.result.toUpperCase() as MatchResult)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['result'],
        message: `Result '${m.result}' is invalid for format ${m.format}`,
      });
    }
    if (m.format === 'LIMITED_OVERS' && (!m.matchOvers || m.matchOvers < 1 || m.matchOvers > 100)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['matchOvers'],
        message: 'Limited Overs format requires match overs between 1 and 100',
      });
    }
    if (m.format === 'T20' && m.matchOvers != null && m.matchOvers !== 20) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['matchOvers'],
        message: 'T20 format must use 20 overs',
      });
    }
    if (m.format === 'ODI' && m.matchOvers != null && m.matchOvers !== 50) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['matchOvers'],
        message: 'ODI format must use 50 overs',
      });
    }

    const effectiveMaxOvers =
      m.format === 'T20' ? 20 : m.format === 'ODI' ? 50 : m.format === 'LIMITED_OVERS' ? (m.matchOvers ?? null) : null;

    if (m.bowling && effectiveMaxOvers !== null) {
      const check = validateOversWithBalls(m.bowling.overs);
      if (check.valid && check.balls > effectiveMaxOvers * 6) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bowling', 'overs'],
          message: `Bowled overs (${m.bowling.overs}) cannot exceed match overs (${effectiveMaxOvers})`,
        });
      }
    }

    if (m.fielding) {
      const totalDismissals =
        (m.fielding.catches ?? 0) + (m.fielding.runOuts ?? 0) + (m.fielding.stumpings ?? 0);
      const maxTotal = m.format === 'TEST' ? 20 : 10;
      if (totalDismissals > maxTotal) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fielding', 'catches'],
          message: `Combined fielding dismissals (${totalDismissals}) cannot exceed ${maxTotal} in ${m.format}`,
        });
      }
    }
  });

export type ValidatedMatchInput = z.infer<typeof matchInputSchema>;

export function validateMatchInput(input: unknown): ValidationOutcome<ValidatedMatchInput> {
  const parsed = zodToOutcome(matchInputSchema.safeParse(input));
  if (!parsed.success) return parsed;
  const data = parsed.data;
  const normalizedOvers =
    data.format === 'T20' ? 20 : data.format === 'ODI' ? 50 : data.format === 'TEST' ? null : data.matchOvers ?? null;
  const normalizedBowling = data.bowling
    ? {
        ...data.bowling,
        overs: (() => {
          const r = validateOversWithBalls(data.bowling!.overs);
          return r.valid ? r.normalizedOvers : data.bowling!.overs;
        })(),
      }
    : undefined;
  return {
    success: true,
    data: {
      ...data,
      customBallType: data.ballType === 'OTHER' ? data.customBallType : undefined,
      result: data.result.toUpperCase(),
      matchOvers: normalizedOvers,
      bowling: normalizedBowling,
    },
  };
}

// ─── 2. Training Validation ──────────────────────────────────────────────────

export const trainingInputSchema = z
  .object({
    date: isoDateSchema,
    startTime: time24hSchema.optional(),
    durationMinutes: z
      .number()
      .int('Duration must be a whole number of minutes')
      .min(1, 'Duration must be at least 1 minute')
      .max(600, 'Duration cannot exceed 600 minutes (10 hours)'),
    activityType: z.enum(VALID_ACTIVITY_VALUES, { message: 'Invalid activity type' }),
    intensity: z.enum(INTENSITY_LEVELS).optional(),
    rpe: z
      .number()
      .int('RPE must be an integer between 1 and 10')
      .min(1, 'RPE must be at least 1')
      .max(10, 'RPE cannot exceed 10')
      // null = session deliberately left unrated (AUD-04). Unrated sessions
      // count toward duration and Missing RPE, never as 0 AU.
      .nullable(),
    notes: z.string().trim().max(4000).optional(),
    ballsFaced: z.number().int().min(0).max(2000).optional(),
    oversBowled: z.number().finite().optional(),
    distanceMeters: z.number().finite().min(0).max(200000).optional(),
    avgHeartRateBpm: z.number().int().min(30).max(240).optional(),
    maxHeartRateBpm: z.number().int().min(30).max(240).optional(),
    activeCaloriesKcal: z.number().int().min(0).max(10000).optional(),
    goalId: z.string().trim().max(80).optional(),
    expectedUpdatedAt: z.string().trim().max(64).optional(),
  })
  .superRefine((t, ctx) => {
    const load = t.rpe == null ? null : t.durationMinutes * t.rpe;
    if (load != null && (!Number.isFinite(load) || load < 1 || load > 6000)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['durationMinutes'],
        message: `Invalid computed training load (${load})`,
      });
    }
    if (t.oversBowled !== undefined) {
      const check = validateOversWithBalls(t.oversBowled);
      if (!check.valid) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['oversBowled'], message: check.error });
      }
    }
    if (t.avgHeartRateBpm !== undefined && t.maxHeartRateBpm !== undefined && t.maxHeartRateBpm < t.avgHeartRateBpm) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxHeartRateBpm'],
        message: 'Max heart rate cannot be lower than average heart rate',
      });
    }
  });

export type ValidatedTrainingInput = z.infer<typeof trainingInputSchema>;

export function validateTrainingInput(input: unknown): ValidationOutcome<ValidatedTrainingInput> {
  const parsed = zodToOutcome(trainingInputSchema.safeParse(input));
  if (!parsed.success) return parsed;
  if (parsed.data.oversBowled !== undefined) {
    const check = validateOversWithBalls(parsed.data.oversBowled);
    if (check.valid) {
      return {
        success: true,
        data: { ...parsed.data, oversBowled: check.normalizedOvers },
      };
    }
  }
  return parsed;
}

// ─── 3. Sleep & Recovery Validation ──────────────────────────────────────────

export const sleepInputSchema = z
  .object({
    date: isoDateSchema,
    durationHours: z
      .number()
      .finite('Sleep duration must be a finite number')
      .min(0.25, 'Sleep duration must be at least 0.25 hours (15 min)')
      .max(24, 'Sleep duration cannot exceed 24 hours'),
    quality: z
      .number()
      .int('Sleep quality must be an integer 1–5')
      .min(1, 'Sleep quality must be 1–5')
      .max(5, 'Sleep quality must be 1–5')
      .optional(),
    bedtime: time24hSchema.optional(),
    wakeTime: time24hSchema.optional(),
    notes: z.string().trim().max(4000).optional(),
    deepSleepMinutes: z.number().int().min(0).max(1440).optional(),
    remSleepMinutes: z.number().int().min(0).max(1440).optional(),
    lightSleepMinutes: z.number().int().min(0).max(1440).optional(),
    sleepEfficiencyPct: z.number().finite().min(0).max(100).optional(),
    sleepScore: z.number().finite().min(0).max(100).optional(),
    expectedUpdatedAt: z.string().trim().max(64).optional(),
  })
  .superRefine((s, ctx) => {
    const stageTotal = (s.deepSleepMinutes ?? 0) + (s.remSleepMinutes ?? 0) + (s.lightSleepMinutes ?? 0);
    if (stageTotal > s.durationHours * 60 + 15) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['durationHours'],
        message: `Sleep stage minutes (${stageTotal}m) exceed total sleep duration (${Math.round(s.durationHours * 60)}m)`,
      });
    }
    if (s.bedtime && s.wakeTime && s.bedtime !== s.wakeTime) {
      const bedMin = parseMinutes24h(s.bedtime);
      const wakeMin = parseMinutes24h(s.wakeTime);
      const elapsedMin = wakeMin > bedMin ? wakeMin - bedMin : 1440 - bedMin + wakeMin;
      if (s.durationHours * 60 > elapsedMin + 90 || elapsedMin - s.durationHours * 60 > 180) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['durationHours'],
          message: `Sleep duration (${s.durationHours}h) does not match bedtime/wake window (${s.bedtime} → ${s.wakeTime})`,
        });
      }
    }
  });

export type ValidatedSleepInput = z.infer<typeof sleepInputSchema>;

export function validateSleepInput(input: unknown): ValidationOutcome<ValidatedSleepInput> {
  return zodToOutcome(sleepInputSchema.safeParse(input));
}

export const recoveryInputSchema = z.object({
  date: isoDateSchema,
  energy: z.number().int('Energy must be integer 1–10').min(1, 'Energy must be 1–10').max(10, 'Energy must be 1–10'),
  fatigue: z.number().int('Fatigue must be integer 1–10').min(1, 'Fatigue must be 1–10').max(10, 'Fatigue must be 1–10'),
  soreness: z.number().int('Soreness must be integer 1–10').min(1, 'Soreness must be 1–10').max(10, 'Soreness must be 1–10'),
  stress: z.number().int('Stress must be integer 1–10').min(1, 'Stress must be 1–10').max(10, 'Stress must be 1–10'),
  notes: z.string().trim().max(4000).optional(),
  restingHrBpm: z.number().int().min(25).max(200).optional(),
  hrvMs: z.number().finite().min(1).max(300).optional(),
  readinessScore: z.number().finite().min(0).max(100).optional(),
  spo2Pct: z.number().finite().min(50).max(100).optional(),
  expectedUpdatedAt: z.string().trim().max(64).optional(),
});

export type ValidatedRecoveryInput = z.infer<typeof recoveryInputSchema>;

export function validateRecoveryInput(input: unknown): ValidationOutcome<ValidatedRecoveryInput> {
  return zodToOutcome(recoveryInputSchema.safeParse(input));
}

// ─── 4. Nutrition Validation ─────────────────────────────────────────────────

export const nutritionInputSchema = z
  .object({
    date: isoDateSchema,
    mealType: z
      .enum(['daily_total', 'breakfast', 'lunch', 'dinner', 'snack', 'pre_match', 'post_match'])
      .optional(),
    calories: z.number().int('Calories must be an integer').min(0, 'Calories cannot be negative').max(15000, 'Calories exceed realistic daily limit').optional(),
    proteinG: z.number().finite().min(0, 'Protein cannot be negative').max(1000).optional(),
    carbohydratesG: z.number().finite().min(0, 'Carbohydrates cannot be negative').max(2000).optional(),
    fatG: z.number().finite().min(0, 'Fat cannot be negative').max(1000).optional(),
    fiberG: z.number().finite().min(0, 'Fiber cannot be negative').max(300).optional(),
    waterMl: z.number().int('Water must be an integer (ml)').min(0, 'Water cannot be negative').max(20000, 'Water exceeds realistic daily limit').optional(),
    notes: z.string().trim().max(4000).optional(),
    measurementUnits: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
    expectedUpdatedAt: z.string().trim().max(64).optional(),
  })
  .superRefine((n, ctx) => {
    const hasAnyMeasurement =
      n.calories !== undefined ||
      n.proteinG !== undefined ||
      n.carbohydratesG !== undefined ||
      n.fatG !== undefined ||
      n.fiberG !== undefined ||
      n.waterMl !== undefined;

    if (!hasAnyMeasurement) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['calories'],
        message: 'Provide at least one nutrition measurement (calories, macros, or water)',
      });
    }

    if (n.calories !== undefined) {
      const macroKcal = (n.proteinG ?? 0) * 4 + (n.carbohydratesG ?? 0) * 4 + (n.fatG ?? 0) * 9;
      if (n.calories === 0 && macroKcal > 50) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['calories'],
          message: `Calories cannot be 0 when macros provide ~${Math.round(macroKcal)} kcal`,
        });
      } else if (macroKcal > 100 && n.calories < macroKcal * 0.5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['calories'],
          message: `Calories (${n.calories} kcal) are implausibly lower than entered macros (~${Math.round(macroKcal)} kcal)`,
        });
      }
    }

    const unitCheck = validateMeasurementUnits(n.measurementUnits);
    if (!unitCheck.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['measurementUnits'],
        message: unitCheck.error,
      });
    }
  });

export type ValidatedNutritionInput = z.infer<typeof nutritionInputSchema>;

export function validateNutritionInput(input: unknown): ValidationOutcome<ValidatedNutritionInput> {
  return zodToOutcome(nutritionInputSchema.safeParse(input));
}

// ─── 5. Athlete Profile, Onboarding & Goals Validation ───────────────────────

const VALID_ONBOARDING_FORMAT_VALUES = ONBOARDING_FORMATS.map((f) => f.value) as [string, ...string[]];
const VALID_PRIORITY_VALUES = DEVELOPMENT_PRIORITIES.map((p) => p.value) as [string, ...string[]];

function normalizeBattingHandPreprocess(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const clean = v.trim();
  if (!clean) return null;
  if (/^right-?handed$/i.test(clean) || /^right-?hand$/i.test(clean)) return 'Right-hand';
  if (/^left-?handed$/i.test(clean) || /^left-?hand$/i.test(clean)) return 'Left-hand';
  return clean;
}

const optionalTrimmedText = (maxLen: number, label: string) =>
  z
    .string()
    .trim()
    .max(maxLen, `${label} must be ${maxLen} characters or fewer`)
    .transform((s) => (s.length > 0 ? s : null))
    .nullable()
    .optional();

export const profileInputSchema = z.object({
  name: z.string().trim().min(1, 'Athlete name is required').max(120),
  dateOfBirth: isoDateSchema
    .refine(isPlausibleDateOfBirth, {
      message: 'Date of birth cannot be in the future and must represent a valid athlete age (5–120)',
    })
    .nullable()
    .optional(),
  country: optionalTrimmedText(80, 'Country'),
  city: optionalTrimmedText(80, 'City'),
  primarySport: z.enum(PRIMARY_SPORTS).nullable().optional(),
  playingRole: z.enum(PLAYING_ROLES).nullable().optional(),
  battingStyle: z.preprocess(normalizeBattingHandPreprocess, z.enum(BATTING_STYLES).nullable().optional()),
  bowlingStyle: z.enum(BOWLING_STYLES).nullable().optional(),
  preferredBattingPosition: z.enum(BATTING_POSITIONS).nullable().optional(),
  primaryFormats: z.array(z.enum(VALID_ONBOARDING_FORMAT_VALUES)).max(5).optional(),
  heightCm: z.number().finite().min(50, 'Height must be 50–260 cm').max(260, 'Height must be 50–260 cm').nullable().optional(),
  weightKg: z.number().finite().min(20, 'Weight must be 20–250 kg').max(250, 'Weight must be 20–250 kg').nullable().optional(),
  experienceLevel: z.enum(EXPERIENCE_LEVELS).nullable().optional(),
  teamOrAcademy: optionalTrimmedText(120, 'Team or academy'),
  yearsExperience: z.number().finite().min(0, 'Years of experience cannot be negative').max(80, 'Years of experience must be 80 or less').nullable().optional(),
  trainingEnvironment: z.enum(TRAINING_ENVIRONMENTS).nullable().optional(),
  developmentPriorities: z.array(z.enum(VALID_PRIORITY_VALUES)).max(10).optional(),
  primaryGoalTitle: optionalTrimmedText(160, 'Primary development goal'),
  primaryGoalTargetDate: isoDateSchema.nullable().optional(),
  primaryGoalSummary: optionalTrimmedText(500, 'Goal summary'),
  cricketSessionsPerWeek: z.number().int().min(0, 'Sessions per week must be 0–21').max(21, 'Sessions per week must be 0–21').nullable().optional(),
  physicalSessionsPerWeek: z.number().int().min(0, 'Sessions per week must be 0–21').max(21, 'Sessions per week must be 0–21').nullable().optional(),
  avgSleepHours: z.number().finite().min(1, 'Average sleep must be 1–20 hours').max(20, 'Average sleep must be 1–20 hours').nullable().optional(),
  preferredTrainingDays: z.array(z.enum(WEEKDAYS)).max(7).optional(),
  trainingAvailability: z.enum(TRAINING_AVAILABILITIES).nullable().optional(),
  trainingLimitationNote: optionalTrimmedText(400, 'Training limitation note'),
  expectedUpdatedAt: z.string().trim().max(64).optional(),
});

export type ValidatedProfileInput = z.infer<typeof profileInputSchema>;

export function validateProfileInput(input: unknown): ValidationOutcome<ValidatedProfileInput> {
  return zodToOutcome(profileInputSchema.safeParse(input));
}

export const onboardingStepSaveSchema = z.object({
  step: z.number().int().min(1).max(6),
  currentStep: z.number().int().min(1).max(6).optional(),
  data: profileInputSchema.partial().extend({
    name: z.string().trim().max(120).optional(),
  }),
});

export type ValidatedOnboardingStepInput = z.infer<typeof onboardingStepSaveSchema>;

export function validateOnboardingStepInput(input: unknown): ValidationOutcome<ValidatedOnboardingStepInput> {
  return zodToOutcome(onboardingStepSaveSchema.safeParse(input));
}

export function isBowlingRoleRequiringStyle(role: string | null | undefined): boolean {
  return role === 'Bowler' || role === 'Bowling all-rounder';
}

export const onboardingCompletionSchema = profileInputSchema.superRefine((d, ctx) => {
  if (!d.dateOfBirth) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dateOfBirth'],
      message: 'Date of birth is required to personalize age-appropriate training context.',
    });
  }
  if (!d.country) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['country'],
      message: 'Country is required.',
    });
  }
  if (!d.playingRole) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['playingRole'],
      message: 'Primary cricket role is required.',
    });
  }
  if (!d.battingStyle) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['battingStyle'],
      message: 'Batting hand is required.',
    });
  }
  if (isBowlingRoleRequiringStyle(d.playingRole) && (!d.bowlingStyle || d.bowlingStyle === 'None')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['bowlingStyle'],
      message: 'Bowling style is required for Bowler and Bowling all-rounder roles.',
    });
  }
  if (!d.primaryFormats || d.primaryFormats.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['primaryFormats'],
      message: 'Select at least one primary cricket format.',
    });
  }
  if (!d.experienceLevel) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['experienceLevel'],
      message: 'Current playing level is required.',
    });
  }
  if (!d.trainingEnvironment) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['trainingEnvironment'],
      message: 'Primary training environment is required.',
    });
  }
  if (!d.developmentPriorities || d.developmentPriorities.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['developmentPriorities'],
      message: 'Select at least one development priority.',
    });
  }
  if (!d.primaryGoalTitle) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['primaryGoalTitle'],
      message: 'Primary development goal is required.',
    });
  }
});

export type ValidatedCompleteOnboardingInput = z.infer<typeof onboardingCompletionSchema>;

export function validateCompleteOnboardingInput(
  input: unknown
): ValidationOutcome<ValidatedCompleteOnboardingInput> {
  return zodToOutcome(onboardingCompletionSchema.safeParse(input));
}

const ALL_GOAL_CATEGORIES = [
  'batting',
  'bowling',
  'fielding',
  'match_performance',
  'cricket_skill',
  'strength',
  'speed',
  'endurance',
  'conditioning',
  'mobility',
  'overall_fitness',
  'physical',
  'sleep_consistency',
  'recovery_habits',
  'nutrition_targets',
  'hydration_habits',
  'sleep',
  'recovery',
  'nutrition',
  'playing_level_progression',
  'competition_preparation',
  'long_term_development',
  'overall',
] as const;

const GOAL_PRIORITIES_ZOD = ['low', 'medium', 'high'] as const;
const IMPROVEMENT_DIRECTIONS_ZOD = ['higher_is_better', 'lower_is_better', 'qualitative'] as const;

const QUALITATIVE_ONLY_CATEGORIES = new Set<string>([
  'playing_level_progression',
  'competition_preparation',
  'long_term_development',
  'overall',
]);

export const goalInputSchema = z.object({
  date: isoDateSchema.optional(),
  startDate: isoDateSchema.optional(),
  title: z.string().trim().min(1, 'Goal title is required').max(200),
  description: z.string().trim().max(2000).optional(),
  notes: z.string().trim().max(2000).optional(),
  domain: z.enum(ALL_GOAL_CATEGORIES).optional(),
  category: z.enum(ALL_GOAL_CATEGORIES).optional(),
  priority: z.enum(GOAL_PRIORITIES_ZOD).optional(),
  improvementDirection: z.enum(IMPROVEMENT_DIRECTIONS_ZOD).optional(),
  isNumeric: z.boolean().optional(),
  targetMetric: z.string().trim().max(100).optional(),
  unit: z.string().trim().max(60).optional(),
  relevantMetrics: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
  baselineValue: z.number().finite().min(0, 'Baseline value cannot be negative').max(100000).nullable().optional(),
  targetValue: z.number().finite().min(0, 'Target value cannot be negative').max(100000).nullable().optional(),
  currentValue: z.number().finite().min(0, 'Current value cannot be negative').max(100000).nullable().optional(),
  targetDate: isoDateSchema.optional(),
  dateRangeStart: isoDateSchema.optional(),
  dateRangeEnd: isoDateSchema.optional(),
  dataSourceLabel: z.string().trim().max(120).optional(),
  ballType: z.preprocess(upperEnumPreprocess, z.enum(VALID_BALL_VALUES)).optional(),
  pitchType: z.preprocess(upperEnumPreprocess, z.enum(VALID_PITCH_VALUES)).optional(),
  matchEnvironment: z.preprocess(upperEnumPreprocess, z.enum(VALID_ENV_VALUES)).optional(),
  format: z.preprocess(upperEnumPreprocess, z.enum(VALID_FORMAT_VALUES)).optional(),
  targetOvers: z.number().int().min(1).max(100).optional(),
  measurementUnits: z.string().optional(),
});

export type ValidatedGoalInput = z.infer<typeof goalInputSchema> & {
  resolvedStartDate: string;
  resolvedCategory: typeof ALL_GOAL_CATEGORIES[number];
  resolvedPriority: typeof GOAL_PRIORITIES_ZOD[number];
  resolvedIsNumeric: boolean;
};

export function validateGoalInput(input: unknown): ValidationOutcome<ValidatedGoalInput> {
  const parsed = zodToOutcome(goalInputSchema.safeParse(input));
  if (!parsed.success) return parsed;
  const d = parsed.data;
  const resolvedStartDate = d.startDate || d.date;
  if (!resolvedStartDate) {
    return {
      success: false,
      error: 'Start date (or date) is required',
      fieldErrors: { startDate: ['Start date is required'] },
    };
  }
  const resolvedCategory = d.category || d.domain;
  if (!resolvedCategory) {
    return {
      success: false,
      error: 'Goal category is required',
      fieldErrors: { category: ['Goal category is required'] },
    };
  }
  if (d.targetDate && d.targetDate < resolvedStartDate) {
    return {
      success: false,
      error: 'Target date cannot be earlier than start date',
      fieldErrors: { targetDate: ['Target date must be on or after start date'] },
    };
  }
  if (d.dateRangeStart && d.dateRangeEnd && d.dateRangeEnd < d.dateRangeStart) {
    return {
      success: false,
      error: 'Evaluation range end date cannot be earlier than range start date',
      fieldErrors: { dateRangeEnd: ['Range end date must be on or after range start date'] },
    };
  }
  const resolvedIsNumeric =
    d.isNumeric !== undefined
      ? d.isNumeric
      : d.improvementDirection === 'qualitative'
        ? false
        : d.targetValue != null && !QUALITATIVE_ONLY_CATEGORIES.has(resolvedCategory);

  if (d.isNumeric === true && (d.targetValue === null || d.targetValue === undefined)) {
    return {
      success: false,
      error: 'Target value is required for numeric metric goals',
      fieldErrors: { targetValue: ['Enter a measurable target value or switch to qualitative goal mode'] },
    };
  }
  if (d.unit && !ALLOWED_MEASUREMENT_UNITS.has(d.unit)) {
    return {
      success: false,
      error: `Unsupported goal unit '${d.unit}'`,
      fieldErrors: { unit: [`Unsupported measurement unit '${d.unit}'`] },
    };
  }
  if (d.measurementUnits) {
    const unitCheck = validateMeasurementUnits(d.measurementUnits);
    if (!unitCheck.valid) {
      return { success: false, error: unitCheck.error, fieldErrors: { measurementUnits: [unitCheck.error] } };
    }
  }
  return {
    success: true,
    data: {
      ...d,
      date: resolvedStartDate,
      startDate: resolvedStartDate,
      category: resolvedCategory,
      domain: resolvedCategory,
      resolvedStartDate,
      resolvedCategory,
      resolvedPriority: d.priority ?? 'medium',
      resolvedIsNumeric,
    },
  };
}

export const goalUpdateSchema = z.object({
  title: z.string().trim().min(1, 'Goal title cannot be empty').max(200).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  category: z.enum(ALL_GOAL_CATEGORIES).optional(),
  priority: z.enum(GOAL_PRIORITIES_ZOD).optional(),
  improvementDirection: z.enum(IMPROVEMENT_DIRECTIONS_ZOD).optional(),
  isNumeric: z.boolean().optional(),
  targetMetric: z.string().trim().max(100).nullable().optional(),
  unit: z.string().trim().max(60).nullable().optional(),
  relevantMetrics: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
  baselineValue: z.number().finite().min(0).max(100000).nullable().optional(),
  targetValue: z.number().finite().min(0).max(100000).nullable().optional(),
  startDate: isoDateSchema.optional(),
  targetDate: isoDateSchema.nullable().optional(),
  dateRangeStart: isoDateSchema.nullable().optional(),
  dateRangeEnd: isoDateSchema.nullable().optional(),
  dataSourceLabel: z.string().trim().max(120).nullable().optional(),
  ballType: z.preprocess(upperEnumPreprocess, z.enum(VALID_BALL_VALUES)).nullable().optional(),
  pitchType: z.preprocess(upperEnumPreprocess, z.enum(VALID_PITCH_VALUES)).nullable().optional(),
  matchEnvironment: z.preprocess(upperEnumPreprocess, z.enum(VALID_ENV_VALUES)).nullable().optional(),
  format: z.preprocess(upperEnumPreprocess, z.enum(VALID_FORMAT_VALUES)).nullable().optional(),
  targetOvers: z.number().int().min(1).max(100).nullable().optional(),
});

export type ValidatedGoalUpdate = z.infer<typeof goalUpdateSchema>;

export function validateGoalUpdateInput(input: unknown): ValidationOutcome<ValidatedGoalUpdate> {
  const parsed = zodToOutcome(goalUpdateSchema.safeParse(input));
  if (!parsed.success) return parsed;
  const d = parsed.data;
  if (d.startDate && d.targetDate && d.targetDate < d.startDate) {
    return {
      success: false,
      error: 'Target date cannot be earlier than start date',
      fieldErrors: { targetDate: ['Target date must be on or after start date'] },
    };
  }
  if (d.dateRangeStart && d.dateRangeEnd && d.dateRangeEnd < d.dateRangeStart) {
    return {
      success: false,
      error: 'Evaluation range end date cannot be earlier than range start date',
      fieldErrors: { dateRangeEnd: ['Range end date must be on or after range start date'] },
    };
  }
  if (d.unit && !ALLOWED_MEASUREMENT_UNITS.has(d.unit)) {
    return {
      success: false,
      error: `Unsupported goal unit '${d.unit}'`,
      fieldErrors: { unit: [`Unsupported measurement unit '${d.unit}'`] },
    };
  }
  return { success: true, data: d };
}

export const goalProgressEntrySchema = z.object({
  goalId: z.string().trim().min(1, 'Goal ID is required').max(80),
  recordedDate: isoDateSchema,
  entryType: z.enum(['manual', 'milestone', 'status_note']).default('manual'),
  value: z.number().finite().min(0, 'Progress value cannot be negative').max(100000).nullable().optional(),
  unit: z.string().trim().max(60).nullable().optional(),
  note: z.string().trim().max(1500).nullable().optional(),
  dataSourceLabel: z.string().trim().max(120).nullable().optional(),
});

export type ValidatedGoalProgressEntry = z.infer<typeof goalProgressEntrySchema>;

export function validateGoalProgressEntryInput(
  input: unknown
): ValidationOutcome<ValidatedGoalProgressEntry> {
  const parsed = zodToOutcome(goalProgressEntrySchema.safeParse(input));
  if (!parsed.success) return parsed;
  const d = parsed.data;
  if (d.value == null && (!d.note || d.note.trim().length === 0)) {
    return {
      success: false,
      error: 'Provide either a measured numeric value or a milestone/progress note.',
      fieldErrors: { note: ['Enter a value or progress note'] },
    };
  }
  if (d.unit && !ALLOWED_MEASUREMENT_UNITS.has(d.unit)) {
    return {
      success: false,
      error: `Unsupported unit '${d.unit}'`,
      fieldErrors: { unit: [`Unsupported unit '${d.unit}'`] },
    };
  }
  return { success: true, data: d };
}

export const goalLinkSchema = z.object({
  goalId: z.string().trim().min(1).max(80),
  targetType: z.enum(['session', 'match']),
  targetId: z.string().trim().min(1).max(80),
  action: z.enum(['link', 'unlink']).default('link'),
  contributionNote: z.string().trim().max(500).nullable().optional(),
});

export type ValidatedGoalLinkInput = z.infer<typeof goalLinkSchema>;

export function validateGoalLinkInput(input: unknown): ValidationOutcome<ValidatedGoalLinkInput> {
  return zodToOutcome(goalLinkSchema.safeParse(input));
}

export const RECOMMENDATION_FEEDBACK_CATEGORIES = [
  'relevant',
  'not_relevant',
  'already_doing',
  'not_practical',
  'insufficient_evidence',
  'conflicts_goals',
  'conflicts_coach',
  'prefer_alternative',
  'reconsider_later',
  'other',
] as const;

export const recommendationFeedbackSchema = z.object({
  recommendationId: z.string().trim().min(1, 'Recommendation ID is required').max(80),
  status: z.enum(['new', 'accepted', 'dismissed', 'in_progress', 'completed', 'deferred']),
  userFeedbackNote: z.string().trim().max(1000, 'Feedback note cannot exceed 1000 characters').nullable().optional(),
  expectedUpdatedAt: z.string().trim().max(64).optional(),
  feedbackCategory: z.enum(RECOMMENDATION_FEEDBACK_CATEGORIES).nullable().optional(),
  selectedAlternativeId: z.string().trim().max(80).nullable().optional(),
  deferredUntil: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Defer date must use YYYY-MM-DD format')
    .nullable()
    .optional(),
});

export const actionImplementationSchema = z.object({
  recommendationId: z.string().trim().min(1, 'Recommendation ID is required').max(80),
  status: z.enum([
    'not_started',
    'in_progress',
    'partially_implemented',
    'implemented',
    'modified',
    'paused',
    'abandoned',
    'unknown',
  ]),
  actionStartDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Action start date must use YYYY-MM-DD format')
    .nullable()
    .optional(),
  actionCompletionDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Action completion date must use YYYY-MM-DD format')
    .nullable()
    .optional(),
  athleteNotes: z.string().trim().max(1000).nullable().optional(),
  modifications: z.string().trim().max(1000).nullable().optional(),
  practicalConstraints: z.string().trim().max(1000).nullable().optional(),
  incompleteReason: z.string().trim().max(1000).nullable().optional(),
  linkedSessionIds: z.array(z.string().trim().min(1).max(80)).max(25).optional(),
  linkedMatchIds: z.array(z.string().trim().min(1).max(80)).max(25).optional(),
});

export const perceivedUsefulnessSchema = z.object({
  recommendationId: z.string().trim().min(1, 'Recommendation ID is required').max(80),
  usefulness: z
    .enum([
      'useful',
      'somewhat_useful',
      'not_useful',
      'not_applicable',
      'too_early_to_evaluate',
      'already_implementing',
      'not_practical',
      'conflicting_priorities',
    ])
    .nullable(),
  wasRelevant: z.boolean().nullable().optional(),
  wasPractical: z.boolean().nullable().optional(),
  didImplement: z.boolean().nullable().optional(),
  didModify: z.boolean().nullable().optional(),
  wouldConsiderAgain: z.boolean().nullable().optional(),
  conflictedWithCoach: z.boolean().nullable().optional(),
  neededMoreContext: z.boolean().nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

export const reviewDecisionConfirmationSchema = z.object({
  recommendationId: z.string().trim().min(1, 'Recommendation ID is required').max(80),
  decision: z.enum([
    'continue_monitoring',
    'continue_current_action',
    'review_action',
    'modify_action',
    'complete_review',
    'supersede_recommendation',
    'archive_recommendation',
  ]),
  note: z.string().trim().max(1000).nullable().optional(),
});

export const learningPreferenceResetSchema = z.object({
  confirmReset: z.literal(true),
});

export const personalizationPreferencesPatchSchema = z.object({
  explanationDetail: z.enum(['concise', 'detailed', 'technical', 'practical']).optional(),
  preferredReviewFrequency: z.enum(['weekly', 'biweekly', 'daily_digest']).optional(),
  preferredCategories: z.array(z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'])).max(8).optional(),
  preferPracticalAlternatives: z.boolean().optional(),
  preferredDashboardEmphasis: z
    .enum(['auto', 'cricket_batting', 'cricket_bowling', 'physical_load', 'recovery_goals'])
    .optional(),
  preferredAnalyticsView: z
    .enum([
      'auto',
      'overview',
      'cricket',
      'training',
      'athletic',
      'recovery',
      'nutrition',
      'relationships',
      'goals',
      'reports',
    ])
    .optional(),
  preferredReportRange: z.enum(['7', '30', '90', '180', '365']).optional(),
  preferredMatchFormat: z.enum(['', 'T20', 'ODI', 'TEST', 'LIMITED_OVERS']).optional(),
  disableInferredPersonalization: z.boolean().optional(),
  primaryPriorities: z.array(z.string().trim().min(1).max(60)).max(5).optional(),
  secondaryPriorities: z.array(z.string().trim().min(1).max(60)).max(6).optional(),
  longTermAmbition: z.string().trim().max(240).nullable().optional(),
  targetRole: z.string().trim().max(120).nullable().optional(),
  facilityAccessNote: z.string().trim().max(300).nullable().optional(),
  facilityTemporaryUntil: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Facility constraint date must use YYYY-MM-DD')
    .nullable()
    .optional(),
});

export const roleTransitionConfirmationSchema = z.object({
  newPlayingRole: z.string().trim().min(2).max(80),
  newBowlingStyle: z.string().trim().max(80).nullable().optional(),
  effectiveFrom: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  note: z.string().trim().max(240).nullable().optional(),
});

export const athleteMemoryActionSchema = z.object({
  memoryAction: z.enum(['propose', 'confirm', 'correct', 'reject', 'remove']),
  memoryId: z.string().trim().min(1).max(80).optional(),
  category: z
    .enum([
      'development_priority',
      'preference',
      'practical_constraint',
      'development_decision',
      'role_context',
    ])
    .optional(),
  statement: z.string().trim().max(360).optional(),
  expiresAt: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

export const inferredPreferenceDecisionSchema = z.object({
  preferenceKey: z.string().trim().min(1).max(80),
  decision: z.enum(['confirm', 'reject']),
});

export const personalizationResetSchema = z.object({
  confirmReset: z.literal(true),
  clearOptionalMemories: z.boolean().optional(),
});
