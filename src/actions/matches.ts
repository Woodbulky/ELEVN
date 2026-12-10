'use server';

import { schema } from '@/lib/db';
import { actionErrorResult } from '@/lib/errors/normalize';
import {
  MATCH_MUTATION_REVALIDATE_PATHS,
  revalidateAppPaths,
} from '@/lib/navigation/revalidate';
import { propagateEntityMutationToRecommendations } from '@/services/data/intelligence-propagation';
import { getActiveScope } from '@/lib/environment';
import {
  createMatchForScope,
  deleteMatchForScope,
  getMatchesForScope,
  getMatchForScope,
  updateMatchForScope,
} from '@/services/data';
import type { ActionResult } from '@/types';

export interface MatchInput {
  date: string;
  ownTeamName?: string;
  opponent?: string;
  format: string;
  matchEnvironment?: string;
  venue?: string;
  matchType?: string;
  result?: string;
  ballType?: string;
  customBallType?: string;
  pitchType?: string;
  matchOvers?: number | null;
  notes?: string;
  energyRating?: number | null;
  fatigueRating?: number | null;
  confidenceRating?: number | null;
  matchIntensity?: number | null;
  batting?: {
    runs: number;
    balls: number;
    fours?: number;
    sixes?: number;
    battingPosition?: number;
    dismissal?: string;
  };
  bowling?: {
    overs: number;
    runsConceded: number;
    wickets?: number;
    maidens?: number;
    wides?: number;
    noBalls?: number;
  };
  fielding?: {
    catches?: number;
    runOuts?: number;
    stumpings?: number;
    errors?: number;
  };
  expectedUpdatedAt?: string;
}

export interface MatchDetail {
  match: typeof schema.matches.$inferSelect;
  batting: typeof schema.battingPerformances.$inferSelect | null;
  bowling: typeof schema.bowlingPerformances.$inferSelect | null;
  fielding: typeof schema.fieldingPerformances.$inferSelect | null;
}

export async function createMatch(input: MatchInput): Promise<ActionResult<MatchDetail>> {
  try {
    const scope = await getActiveScope();
    const res = await createMatchForScope(input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) revalidateAppPaths(MATCH_MUTATION_REVALIDATE_PATHS);
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.createMatch',
      fallbackMessage: 'Failed to create match.',
    });
  }
}

export async function updateMatch(matchId: string, input: MatchInput): Promise<ActionResult<MatchDetail>> {
  try {
    const scope = await getActiveScope();
    const res = await updateMatchForScope(matchId, input, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) {
      revalidateAppPaths([...MATCH_MUTATION_REVALIDATE_PATHS, `/matches/${matchId}`]);
    }
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.updateMatch',
      fallbackMessage: 'Failed to update match.',
    });
  }
}

export async function getMatches(): Promise<ActionResult<MatchDetail[]>> {
  try {
    const scope = await getActiveScope();
    return await getMatchesForScope({ athleteId: scope.athleteId, dataClass: scope.dataClass });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getMatches',
      fallbackMessage: 'Failed to load matches.',
    });
  }
}

export async function getMatch(matchId: string): Promise<ActionResult<MatchDetail>> {
  try {
    const scope = await getActiveScope();
    return await getMatchForScope(matchId, { athleteId: scope.athleteId, dataClass: scope.dataClass });
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getMatch',
      fallbackMessage: 'Failed to load match.',
    });
  }
}

export async function deleteMatch(matchId: string): Promise<ActionResult<void>> {
  try {
    const scope = await getActiveScope();
    const res = await deleteMatchForScope(matchId, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      asyncBackground: true,
    });
    if (res.success) {
      if (scope.dataClass === 'REAL' || scope.dataClass === 'DEMO') {
        propagateEntityMutationToRecommendations({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          entityKind: 'match',
          entityId: matchId,
          changeType: 'deleted',
        });
      }
      revalidateAppPaths([...MATCH_MUTATION_REVALIDATE_PATHS, `/matches/${matchId}`]);
    }
    return res;
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.deleteMatch',
      fallbackMessage: 'Failed to delete match.',
    });
  }
}
