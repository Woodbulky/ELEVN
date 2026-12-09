'use server';

import {
  getAthleticDevelopmentAnalytics,
  type AthleticDevelopmentFilter,
  type AthleticDevelopmentReport,
} from '@/services/analytics/athletic-development';
import {
  getCricketPerformanceAnalytics,
  type CricketContextFilter,
  type CricketPerformanceReport,
} from '@/services/analytics/cricket-performance';
import {
  getSharedWellnessAnalytics,
  type SharedWellnessReport,
} from '@/services/analytics/shared-wellness';
import {
  getPersonalBaselines,
  recalculateAffectedBaselines,
  type BaselineDomain,
  type PersonalBaselinesReport,
} from '@/services/analytics/personal-baseline-engine';
import {
  getComparableSessionsForMatch,
  type ComparableMatchesResult,
} from '@/services/analytics/comparable-sessions';
import {
  getPerformanceRelationships,
  type PerformanceRelationshipsReport,
} from '@/services/analytics/performance-relationships';
import {
  generateAthleticFindingEvidence,
  generateMatchFindingEvidence,
  generateRecoveryFindingEvidence,
  type AthleticEvidenceMetric,
  type MatchEvidenceMetric,
  type RecoveryEvidenceMetric,
} from '@/services/analytics/evidence-confidence-engine';
import type { DeterministicFindingPackage } from '@/services/analytics/confidence-rubric';
import type { BaselineWindow } from '@/services/analytics/personal-baseline-engine';
import { getDb, getSqlite } from '@/lib/db';
import { actionErrorResult } from '@/lib/errors/normalize';
import { getActiveScope } from '@/lib/environment';
import type { ActionResult, DataClass } from '@/types';

export async function fetchCricketPerformanceAnalytics(options?: {
  referenceDate?: string;
  windowDays?: number;
  filter?: CricketContextFilter;
}): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; report: CricketPerformanceReport }>> {
  try {
    const data = await getCricketPerformanceAnalytics(options);
    return { success: true, data };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchCricketPerformanceAnalytics',
      fallbackMessage: 'Failed to compute cricket performance analytics.',
    });
  }
}

export async function fetchAthleticDevelopmentAnalytics(options?: {
  referenceDate?: string;
  windowDays?: number;
  filter?: AthleticDevelopmentFilter;
}): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; report: AthleticDevelopmentReport }>> {
  try {
    const data = await getAthleticDevelopmentAnalytics(options);
    return { success: true, data };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchAthleticDevelopmentAnalytics',
      fallbackMessage: 'Failed to compute athletic development analytics.',
    });
  }
}

export async function fetchSharedWellnessAnalytics(options?: {
  referenceDate?: string;
  windowDays?: number;
}): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; report: SharedWellnessReport }>> {
  try {
    const data = await getSharedWellnessAnalytics(options);
    return { success: true, data };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchSharedWellnessAnalytics',
      fallbackMessage: 'Failed to compute shared wellness analytics.',
    });
  }
}

export async function fetchPersonalBaselines(options?: {
  referenceDate?: string;
  domain?: BaselineDomain | 'all';
  minSamplesRequired?: number;
  cricketFilter?: CricketContextFilter;
}): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; report: PersonalBaselinesReport }>> {
  try {
    const data = await getPersonalBaselines(options);
    return { success: true, data };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchPersonalBaselines',
      fallbackMessage: 'Failed to compute personal baselines.',
    });
  }
}

export async function recalculateDomainBaselines(
  domains: BaselineDomain[] = ['cricket', 'athletic', 'recovery'],
  referenceDate?: string
): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; recalculatedDomains: BaselineDomain[]; rowsPersisted: number }>> {
  try {
    const scope = await getActiveScope();
    const res = await recalculateAffectedBaselines({
      domains,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate,
      db: getDb(),
      sqlite: getSqlite(),
    });
    return { success: true, data: res };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.recalculateDomainBaselines',
      fallbackMessage: 'Failed to recalculate baselines.',
    });
  }
}

export async function fetchComparableSessionsForMatch(options: {
  matchId: string;
  k?: number;
  strictContext?: boolean;
  historicalOnly?: boolean;
  enableKNN?: boolean;
}): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; result: ComparableMatchesResult }>> {
  try {
    const data = await getComparableSessionsForMatch(options);
    return { success: true, data };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchComparableSessionsForMatch',
      fallbackMessage: 'Failed to retrieve comparable sessions.',
    });
  }
}

export async function fetchPerformanceRelationships(options?: {
  referenceDate?: string;
  windowDays?: number;
  minRequiredSampleSize?: number;
  cricketFilter?: CricketContextFilter;
}): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; report: PerformanceRelationshipsReport }>> {
  try {
    const data = await getPerformanceRelationships(options);
    return { success: true, data };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchPerformanceRelationships',
      fallbackMessage: 'Failed to evaluate performance relationships.',
    });
  }
}

export async function fetchFindingEvidenceAndConfidence(
  options:
    | { domain: 'cricket'; matchId: string; metric?: MatchEvidenceMetric; strictContext?: boolean }
    | { domain: 'athletic'; metric?: AthleticEvidenceMetric; window?: BaselineWindow; referenceDate?: string }
    | { domain: 'recovery'; metric?: RecoveryEvidenceMetric; window?: BaselineWindow; referenceDate?: string }
): Promise<ActionResult<{ athleteId: string; dataClass: DataClass; finding: DeterministicFindingPackage }>> {
  try {
    if (options.domain === 'cricket') {
      const data = await generateMatchFindingEvidence({
        matchId: options.matchId,
        metric: options.metric,
        strictContext: options.strictContext,
      });
      return { success: true, data };
    }
    if (options.domain === 'athletic') {
      const data = await generateAthleticFindingEvidence({
        metric: options.metric,
        window: options.window,
        referenceDate: options.referenceDate,
      });
      return { success: true, data };
    }
    const data = await generateRecoveryFindingEvidence({
      metric: options.metric,
      window: options.window,
      referenceDate: options.referenceDate,
    });
    return { success: true, data };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchFindingEvidenceAndConfidence',
      fallbackMessage: 'Failed to generate evidence and confidence assessment.',
    });
  }
}
