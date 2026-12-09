/**
 * ELEVN Cricket Metrics Engine
 * 
 * All calculations are deterministic. No LLM involvement.
 * Every formula is documented inline.
 */

import type { BattingPerformance, BowlingPerformance, FieldingPerformance } from '@/lib/db/schema';

export function isNotOutDismissal(dismissal: string | null | undefined): boolean {
  if (!dismissal) return false;
  const cleaned = dismissal.trim().toLowerCase().replace(/[\s_-]+/g, '_');
  return cleaned === 'not_out' || cleaned === 'retired';
}

export function isDidNotBatDismissal(dismissal: string | null | undefined): boolean {
  if (!dismissal) return false;
  return dismissal.trim().toLowerCase().replace(/[\s_-]+/g, '_') === 'did_not_bat';
}

// ─── Batting Metrics ────────────────────────────────────────────────────────

export interface BattingMetrics {
  strikeRate: number | null;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  boundaryRuns: number;
  boundaryPercent: number | null;
  boundaryRate: number | null;
  ballsPerBoundary: number | null;
  isNotOut: boolean;
}

export interface AggregatedBattingMetrics {
  totalInnings: number;
  totalRuns: number;
  totalBalls: number;
  totalFours: number;
  totalSixes: number;
  dismissals: number;
  battingAverage: number | null;
  overallStrikeRate: number | null;
  recentAverage5: number | null;
  recentAverage10: number | null;
  recentSR5: number | null;
  recentSR10: number | null;
  highScore: number;
  fifties: number;
  hundreds: number;
}

/**
 * Calculate batting metrics for a single innings
 */
export function calculateBattingMetrics(perf: BattingPerformance): BattingMetrics {
  const { runs, balls, fours, sixes, dismissal } = perf;
  const boundaries = (fours || 0) + (sixes || 0);
  const boundaryRuns = ((fours || 0) * 4) + ((sixes || 0) * 6);

  return {
    // Strike Rate = (Runs / Balls) × 100
    strikeRate: balls > 0 ? Number(((runs / balls) * 100).toFixed(2)) : null,
    runs,
    balls,
    fours: fours || 0,
    sixes: sixes || 0,
    boundaryRuns,
    // Boundary % = Boundary Runs / Total Runs × 100
    boundaryPercent: runs > 0 ? Number(((boundaryRuns / runs) * 100).toFixed(1)) : null,
    // Boundary Rate = Boundaries / Balls × 100
    boundaryRate: balls > 0 ? Number(((boundaries / balls) * 100).toFixed(1)) : null,
    // Balls per Boundary = Balls / Boundaries
    ballsPerBoundary: boundaries > 0 ? Number((balls / boundaries).toFixed(1)) : null,
    isNotOut: isNotOutDismissal(dismissal),
  };
}

/**
 * Calculate aggregated batting metrics across multiple innings
 */
export function calculateAggregatedBatting(performances: BattingPerformance[]): AggregatedBattingMetrics {
  // Filter out "Did Not Bat"
  const validPerfs = performances.filter(p => !isDidNotBatDismissal(p.dismissal));
  
  if (validPerfs.length === 0) {
    return {
      totalInnings: 0, totalRuns: 0, totalBalls: 0, totalFours: 0, totalSixes: 0,
      dismissals: 0, battingAverage: null, overallStrikeRate: null,
      recentAverage5: null, recentAverage10: null, recentSR5: null, recentSR10: null,
      highScore: 0, fifties: 0, hundreds: 0,
    };
  }

  const totalRuns = validPerfs.reduce((s, p) => s + p.runs, 0);
  const totalBalls = validPerfs.reduce((s, p) => s + p.balls, 0);
  const totalFours = validPerfs.reduce((s, p) => s + (p.fours || 0), 0);
  const totalSixes = validPerfs.reduce((s, p) => s + (p.sixes || 0), 0);
  const knownOut = (p: BattingPerformance) => Boolean(p.dismissal && !isNotOutDismissal(p.dismissal));
  const dismissals = validPerfs.filter(knownOut).length;
  function recentRates(count: number) {
    const recent = validPerfs.slice(0, count);
    const runs = recent.reduce((sum, p) => sum + p.runs, 0);
    const balls = recent.reduce((sum, p) => sum + p.balls, 0);
    const outs = recent.filter(knownOut).length;
    return {
      average: outs && recent.every(p => p.dismissal) ? Number((runs / outs).toFixed(2)) : null,
      strikeRate: balls ? Number((runs / balls * 100).toFixed(2)) : null,
    };
  }
  const five = recentRates(5);
  const ten = recentRates(10);

  const runs = validPerfs.map(p => p.runs);


  return {
    totalInnings: validPerfs.length,
    totalRuns,
    totalBalls,
    totalFours,
    totalSixes,
    dismissals,
    // Batting Average = Total Runs / Dismissals
    battingAverage: dismissals > 0 && validPerfs.every(p => p.dismissal) ? Number((totalRuns / dismissals).toFixed(2)) : null,
    // Overall SR = (Total Runs / Total Balls) × 100
    overallStrikeRate: totalBalls > 0 ? Number(((totalRuns / totalBalls) * 100).toFixed(2)) : null,
    recentAverage5: five.average,
    recentAverage10: ten.average,
    recentSR5: five.strikeRate,
    recentSR10: ten.strikeRate,
    highScore: Math.max(...runs, 0),
    fifties: runs.filter(r => r >= 50 && r < 100).length,
    hundreds: runs.filter(r => r >= 100).length,
  };
}

// ─── Bowling Metrics ────────────────────────────────────────────────────────

export interface BowlingMetrics {
  economy: number | null;
  bowlingSR: number | null;
  overs: number;
  runsConceded: number;
  wickets: number;
  maidens: number;
  wides: number;
  noBalls: number;
  totalBallsBowled: number;
}

export interface AggregatedBowlingMetrics {
  totalInnings: number;
  totalOvers: number;
  totalRunsConceded: number;
  totalWickets: number;
  totalMaidens: number;
  overallEconomy: number | null;
  overallBowlingSR: number | null;
  wicketsPerMatch: number | null;
  recentEconomy5: number | null;
  recentWickets5: number | null;
  bestFigures: string;
}

/**
 * Convert overs notation (e.g., 4.3 = 4 overs, 3 balls) to total balls
 */
export function oversToBalls(overs: number): number {
  const completeOvers = Math.floor(overs);
  const extraBalls = Math.round((overs - completeOvers) * 10);
  return (completeOvers * 6) + extraBalls;
}

/**
 * Convert total balls to overs notation
 */
export function ballsToOvers(balls: number): number {
  const overs = Math.floor(balls / 6);
  const remaining = balls % 6;
  return overs + (remaining / 10);
}

export function calculateBowlingMetrics(perf: BowlingPerformance): BowlingMetrics {
  const totalBalls = oversToBalls(perf.overs);

  return {
    // Economy = Runs Conceded / True Overs (balls / 6)
    economy: totalBalls > 0 ? Number((perf.runsConceded / (totalBalls / 6)).toFixed(2)) : null,
    // Bowling SR = Total Balls / Wickets
    bowlingSR: (perf.wickets || 0) > 0 ? Number((totalBalls / (perf.wickets || 1)).toFixed(1)) : null,
    overs: perf.overs,
    runsConceded: perf.runsConceded,
    wickets: perf.wickets || 0,
    maidens: perf.maidens || 0,
    wides: perf.wides || 0,
    noBalls: perf.noBalls || 0,
    totalBallsBowled: totalBalls,
  };
}

export function calculateAggregatedBowling(performances: BowlingPerformance[]): AggregatedBowlingMetrics {
  if (performances.length === 0) {
    return {
      totalInnings: 0, totalOvers: 0, totalRunsConceded: 0, totalWickets: 0, totalMaidens: 0,
      overallEconomy: null, overallBowlingSR: null, wicketsPerMatch: null,
      recentEconomy5: null, recentWickets5: null, bestFigures: '-',
    };
  }

  const totalBalls = performances.reduce((s, p) => s + oversToBalls(p.overs), 0);
  const totalOvers = ballsToOvers(totalBalls);
  const totalRunsConceded = performances.reduce((s, p) => s + p.runsConceded, 0);
  const totalWickets = performances.reduce((s, p) => s + (p.wickets || 0), 0);
  const totalMaidens = performances.reduce((s, p) => s + (p.maidens || 0), 0);

  const recentSpells = performances.slice(0, 5);
  const recentBalls = recentSpells.reduce((sum, p) => sum + oversToBalls(p.overs), 0);
  const recentRuns = recentSpells.reduce((sum, p) => sum + p.runsConceded, 0);
  const wickets = performances.map(p => p.wickets || 0);

  // Best figures: most wickets, then fewest runs
  const sorted = [...performances].sort((a, b) => {
    const wDiff = (b.wickets || 0) - (a.wickets || 0);
    if (wDiff !== 0) return wDiff;
    return a.runsConceded - b.runsConceded;
  });
  const best = sorted[0];

  return {
    totalInnings: performances.length,
    totalOvers,
    totalRunsConceded,
    totalWickets,
    totalMaidens,
    overallEconomy: totalBalls > 0 ? Number((totalRunsConceded / (totalBalls / 6)).toFixed(2)) : null,
    overallBowlingSR: totalWickets > 0 ? Number((totalBalls / totalWickets).toFixed(1)) : null,
    wicketsPerMatch: performances.length > 0 ? Number((totalWickets / performances.length).toFixed(2)) : null,
    recentEconomy5: recentBalls ? Number((6 * recentRuns / recentBalls).toFixed(2)) : null,
    recentWickets5: rollingMean(wickets, 5),
    bestFigures: best ? `${best.wickets || 0}/${best.runsConceded}` : '-',
  };
}

// ─── Fielding Metrics ───────────────────────────────────────────────────────

export interface AggregatedFieldingMetrics {
  totalMatches: number;
  totalCatches: number;
  totalRunOuts: number;
  totalStumpings: number;
  totalErrors: number;
  catchesPerMatch: number | null;
  dismissalsPerMatch: number | null;
}

export function calculateAggregatedFielding(performances: FieldingPerformance[]): AggregatedFieldingMetrics {
  if (performances.length === 0) {
    return {
      totalMatches: 0, totalCatches: 0, totalRunOuts: 0, totalStumpings: 0, totalErrors: 0,
      catchesPerMatch: null, dismissalsPerMatch: null,
    };
  }

  const totalCatches = performances.reduce((s, p) => s + (p.catches || 0), 0);
  const totalRunOuts = performances.reduce((s, p) => s + (p.runOuts || 0), 0);
  const totalStumpings = performances.reduce((s, p) => s + (p.stumpings || 0), 0);
  const totalErrors = performances.reduce((s, p) => s + (p.errors || 0), 0);
  const totalDismissals = totalCatches + totalRunOuts + totalStumpings;

  return {
    totalMatches: performances.length,
    totalCatches,
    totalRunOuts,
    totalStumpings,
    totalErrors,
    catchesPerMatch: Number((totalCatches / performances.length).toFixed(2)),
    dismissalsPerMatch: Number((totalDismissals / performances.length).toFixed(2)),
  };
}

// ─── Utility ────────────────────────────────────────────────────────────────

function rollingMean(values: number[], window: number): number | null {
  if (values.length === 0) return null;
  const slice = values.slice(0, Math.min(window, values.length));
  return Number((slice.reduce((s, v) => s + v, 0) / slice.length).toFixed(2));
}
