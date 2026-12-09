/**
 * ELEVN Contextual Baseline Engine
 *
 * Implements 5-level hierarchical match-context comparison.
 * Cricket performance is NEVER treated as one homogeneous dataset.
 *
 * Pipeline:
 *   RAW MATCH DATA → MATCH CONTEXT NORMALIZATION
 *   → HIERARCHICAL COMPARABLE MATCH SELECTION
 *   → CONTEXTUAL BASELINE CALCULATION
 *   → DEVIATION WITHIN CONTEXT
 *
 * Context levels (most-specific first):
 *   L1: ball + environment + format + pitch   (exact)
 *   L2: ball + environment + format
 *   L3: ball + format
 *   L4: ball type only
 *   L5: overall personal baseline
 */

import { getDb, schema } from '@/lib/db';
import { and, eq } from 'drizzle-orm';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { oversToBalls } from './cricket-metrics';
import { computeBaseline, computeDeviation, type BaselineResult, type DeviationResult } from './personal-baseline';
import { getPitchTypeLabel, type DataClass } from '@/types';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface MatchContext {
  format: string;
  ballType: string | null;
  environment: string | null;
  pitchType: string | null;
  overs: number | null;
}

export type ComparisonLevel =
  | 'L1_exact'
  | 'L2_ball_env_format'
  | 'L3_ball_format'
  | 'L4_ball'
  | 'L5_overall';

export interface ContextualComparison {
  values: number[];
  sampleCount: number;
  level: ComparisonLevel;
  levelLabel: string;
  baseline: BaselineResult;
  deviation: DeviationResult | null;
  sufficiency: 'none' | 'limited' | 'early' | 'established';
  sufficiencyLabel: string;
  contextDescription: string;
}

export interface ContextualBattingComparison extends ContextualComparison {
  metric: 'batting_strike_rate';
  currentSR: number | null;
}

export interface ContextualBowlingComparison extends ContextualComparison {
  metric: 'bowling_economy';
  currentEcon: number | null;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function getSufficiency(count: number): { sufficiency: ContextualComparison['sufficiency']; label: string } {
  if (count === 0) return { sufficiency: 'none', label: 'No comparable historical matches' };
  if (count <= 4) return { sufficiency: 'limited', label: `Limited comparison data (${count} match${count > 1 ? 'es' : ''})` };
  if (count <= 9) return { sufficiency: 'early', label: `Early comparison pattern (${count} matches)` };
  return { sufficiency: 'established', label: `Established personal comparison set (${count} matches)` };
}

function formatBallType(v: string | null): string {
  if (!v) return 'Unknown ball';
  const map: Record<string, string> = { LEATHER: 'Leather', TENNIS: 'Tennis', OTHER: 'Other ball' };
  return map[v] ?? v;
}
function formatEnvironment(v: string | null): string {
  if (!v) return 'Unknown env';
  const map: Record<string, string> = { GROUND: 'Ground', BOX_TURF: 'Box/Turf' };
  return map[v] ?? v;
}
function formatFormat(v: string): string {
  const map: Record<string, string> = { T20: 'T20', ODI: 'ODI', TEST: 'Test', LIMITED_OVERS: 'Limited Overs' };
  return map[v] ?? v;
}
function formatPitch(v: string | null): string {
  return getPitchTypeLabel(v) ?? '';
}

function ctxDesc(level: ComparisonLevel, ctx: MatchContext): string {
  const b = formatBallType(ctx.ballType);
  const e = formatEnvironment(ctx.environment);
  const f = formatFormat(ctx.format);
  const p = formatPitch(ctx.pitchType);
  switch (level) {
    case 'L1_exact': return `${b} · ${e} · ${f}${p ? ` · ${p}` : ''}`;
    case 'L2_ball_env_format': return `${b} · ${e} · ${f}`;
    case 'L3_ball_format': return `${b} · ${f}`;
    case 'L4_ball': return `${b} only`;
    case 'L5_overall': return 'All matches (overall)';
  }
}

// ─── Extract context from a DB match row ─────────────────────────────────────

export function extractMatchContext(match: typeof schema.matches.$inferSelect): MatchContext {
  return {
    format: match.format,
    ballType: match.ballType ?? null,
    environment: (match as Record<string, unknown>)['matchEnvironment'] as string | null ?? null,
    pitchType: match.pitchType ?? null,
    overs: match.matchOvers ?? null,
  };
}

// ─── Level-based filtering ───────────────────────────────────────────────────

type MatchRow = typeof schema.matches.$inferSelect;

function matchesLevel(match: MatchRow, level: ComparisonLevel, ctx: MatchContext): boolean {
  const mc = extractMatchContext(match);
  switch (level) {
    case 'L1_exact':
      return mc.format === ctx.format && mc.ballType === ctx.ballType &&
             mc.environment === ctx.environment && mc.pitchType === ctx.pitchType;
    case 'L2_ball_env_format':
      return mc.format === ctx.format && mc.ballType === ctx.ballType && mc.environment === ctx.environment;
    case 'L3_ball_format':
      return mc.format === ctx.format && mc.ballType === ctx.ballType;
    case 'L4_ball':
      return mc.ballType === ctx.ballType;
    case 'L5_overall':
      return true;
  }
}

// ─── Contextual batting comparison ───────────────────────────────────────────

export function getContextualBattingComparison(
  athleteId: string,
  currentMatchId: string,
  currentContext: MatchContext,
  currentSR: number | null,
  dataClass: DataClass = 'REAL'
): ContextualBattingComparison {
  assertAnalyticsDataClass(dataClass);
  const db = getDb();

  const allBatting = db.select().from(schema.battingPerformances)
    .where(and(
      eq(schema.battingPerformances.athleteId, athleteId),
      eq(schema.battingPerformances.dataClass, dataClass),
      eq(schema.battingPerformances.recordStatus, 'active')
    )).all();
  const allMatches = db.select().from(schema.matches)
    .where(and(
      eq(schema.matches.athleteId, athleteId),
      eq(schema.matches.dataClass, dataClass),
      eq(schema.matches.recordStatus, 'active')
    )).all();
  const matchMap = new Map(allMatches.map(m => [m.id, m]));

  const candidates = allBatting.filter(
    b => b.matchId !== currentMatchId && b.balls > 0 && b.dismissal !== 'Did Not Bat'
  );

  const LEVELS: ComparisonLevel[] = ['L1_exact', 'L2_ball_env_format', 'L3_ball_format', 'L4_ball', 'L5_overall'];
  let selectedLevel: ComparisonLevel = 'L5_overall';
  let selectedValues: number[] = [];

  for (const level of LEVELS) {
    const filtered = candidates.filter(b => {
      const m = matchMap.get(b.matchId);
      return m ? matchesLevel(m, level, currentContext) : false;
    });
    if (filtered.length > 0) {
      selectedLevel = level;
      selectedValues = filtered.map(b => (b.runs / b.balls) * 100);
      break;
    }
  }

  const baseline = computeBaseline(selectedValues, 'contextual_batting_sr', '90d');
  const deviation = currentSR !== null && baseline.sampleCount > 0
    ? computeDeviation(currentSR, baseline) : null;
  const suf = getSufficiency(selectedValues.length);

  return {
    metric: 'batting_strike_rate',
    currentSR,
    values: selectedValues,
    sampleCount: selectedValues.length,
    level: selectedLevel,
    levelLabel: selectedLevel,
    baseline,
    deviation,
    sufficiency: suf.sufficiency,
    sufficiencyLabel: suf.label,
    contextDescription: ctxDesc(selectedLevel, currentContext),
  };
}

// ─── Contextual bowling comparison ───────────────────────────────────────────

export function getContextualBowlingComparison(
  athleteId: string,
  currentMatchId: string,
  currentContext: MatchContext,
  currentEcon: number | null,
  dataClass: DataClass = 'REAL'
): ContextualBowlingComparison {
  assertAnalyticsDataClass(dataClass);
  const db = getDb();

  const allBowling = db.select().from(schema.bowlingPerformances)
    .where(and(
      eq(schema.bowlingPerformances.athleteId, athleteId),
      eq(schema.bowlingPerformances.dataClass, dataClass),
      eq(schema.bowlingPerformances.recordStatus, 'active')
    )).all();
  const allMatches = db.select().from(schema.matches)
    .where(and(
      eq(schema.matches.athleteId, athleteId),
      eq(schema.matches.dataClass, dataClass),
      eq(schema.matches.recordStatus, 'active')
    )).all();
  const matchMap = new Map(allMatches.map(m => [m.id, m]));

  const candidates = allBowling.filter(b => b.matchId !== currentMatchId && oversToBalls(b.overs) > 0);

  const LEVELS: ComparisonLevel[] = ['L1_exact', 'L2_ball_env_format', 'L3_ball_format', 'L4_ball', 'L5_overall'];
  let selectedLevel: ComparisonLevel = 'L5_overall';
  let selectedValues: number[] = [];

  for (const level of LEVELS) {
    const filtered = candidates.filter(b => {
      const m = matchMap.get(b.matchId);
      return m ? matchesLevel(m, level, currentContext) : false;
    });
    if (filtered.length > 0) {
      selectedLevel = level;
      selectedValues = filtered.map(b => b.runsConceded / (oversToBalls(b.overs) / 6));
      break;
    }
  }

  const baseline = computeBaseline(selectedValues, 'contextual_bowling_econ', '90d');
  const deviation = currentEcon !== null && baseline.sampleCount > 0
    ? computeDeviation(currentEcon, baseline) : null;
  const suf = getSufficiency(selectedValues.length);

  return {
    metric: 'bowling_economy',
    currentEcon,
    values: selectedValues,
    sampleCount: selectedValues.length,
    level: selectedLevel,
    levelLabel: selectedLevel,
    baseline,
    deviation,
    sufficiency: suf.sufficiency,
    sufficiencyLabel: suf.label,
    contextDescription: ctxDesc(selectedLevel, currentContext),
  };
}

// ─── Context label (for UI) ──────────────────────────────────────────────────

export function buildContextLabel(ctx: MatchContext): string {
  const parts: string[] = [];
  if (ctx.ballType) parts.push(formatBallType(ctx.ballType));
  if (ctx.environment) parts.push(formatEnvironment(ctx.environment));
  parts.push(formatFormat(ctx.format));
  if (ctx.pitchType) parts.push(formatPitch(ctx.pitchType));
  return parts.join(' · ');
}

// ─── Context group stats (for Intelligence) ──────────────────────────────────

export interface ContextGroupStats {
  contextLabel: string;
  context: MatchContext;
  matchCount: number;
  batting: { innings: number; avgSR: number | null; avgRuns: number | null };
  bowling: { innings: number; avgEcon: number | null; totalWickets: number };
}

export function getContextGroupStats(athleteId: string, dataClass: DataClass = 'REAL'): ContextGroupStats[] {
  assertAnalyticsDataClass(dataClass);
  const db = getDb();

  const allMatches = db.select().from(schema.matches)
    .where(and(
      eq(schema.matches.athleteId, athleteId),
      eq(schema.matches.dataClass, dataClass),
      eq(schema.matches.recordStatus, 'active')
    )).all();
  const allBatting = db.select().from(schema.battingPerformances)
    .where(and(
      eq(schema.battingPerformances.athleteId, athleteId),
      eq(schema.battingPerformances.dataClass, dataClass),
      eq(schema.battingPerformances.recordStatus, 'active')
    )).all();
  const allBowling = db.select().from(schema.bowlingPerformances)
    .where(and(
      eq(schema.bowlingPerformances.athleteId, athleteId),
      eq(schema.bowlingPerformances.dataClass, dataClass),
      eq(schema.bowlingPerformances.recordStatus, 'active')
    )).all();

  const battingMap = new Map(allBatting.map(b => [b.matchId, b]));
  const bowlingMap = new Map(allBowling.map(b => [b.matchId, b]));

  // Group by L2 context key
  const groups = new Map<string, MatchRow[]>();
  for (const m of allMatches) {
    const ball = m.ballType ?? 'UNKNOWN';
    const env = ((m as Record<string, unknown>)['matchEnvironment'] as string | null) ?? 'UNKNOWN';
    const key = `${ball}|${env}|${m.format}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(m);
  }

  const result: ContextGroupStats[] = [];

  for (const [, matches] of groups) {
    const ctx = extractMatchContext(matches[0]);

    type BatRow = typeof schema.battingPerformances.$inferSelect;
    type BowlRow = typeof schema.bowlingPerformances.$inferSelect;

    const battingInn = matches
      .map(m => battingMap.get(m.id))
      .filter((b): b is BatRow => !!b && b.balls > 0 && b.dismissal !== 'Did Not Bat');
    const bowlingInn = matches
      .map(m => bowlingMap.get(m.id))
      .filter((b): b is BowlRow => !!b && oversToBalls(b.overs) > 0);

    const srs = battingInn.map(b => (b.runs / b.balls) * 100);
    const econs = bowlingInn.map(b => b.runsConceded / (oversToBalls(b.overs) / 6));

    result.push({
      context: ctx,
      contextLabel: buildContextLabel(ctx),
      matchCount: matches.length,
      batting: {
        innings: battingInn.length,
        avgSR: srs.length > 0 ? srs.reduce((a, b) => a + b, 0) / srs.length : null,
        avgRuns: battingInn.length > 0
          ? battingInn.reduce((s, b) => s + b.runs, 0) / battingInn.length : null,
      },
      bowling: {
        innings: bowlingInn.length,
        avgEcon: econs.length > 0 ? econs.reduce((a, b) => a + b, 0) / econs.length : null,
        totalWickets: bowlingInn.reduce((s, b) => s + (b.wickets ?? 0), 0),
      },
    });
  }

  return result.sort((a, b) => b.matchCount - a.matchCount);
}
