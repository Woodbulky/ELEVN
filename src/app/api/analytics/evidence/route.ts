import { NextRequest, NextResponse } from 'next/server';
import {
  generateAthleticFindingEvidence,
  generateMatchFindingEvidence,
  generateRecoveryFindingEvidence,
  type AthleticEvidenceMetric,
  type MatchEvidenceMetric,
  type RecoveryEvidenceMetric,
} from '@/services/analytics/evidence-confidence-engine';
import {
  BASELINE_WINDOWS,
  type BaselineWindow,
} from '@/services/analytics/personal-baseline-engine';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';

export const dynamic = 'force-dynamic';

const MATCH_METRICS = new Set<MatchEvidenceMetric>([
  'batting_strike_rate',
  'batting_runs',
  'bowling_economy',
]);
const ATHLETIC_METRICS = new Set<AthleticEvidenceMetric>([
  'physical_daily_load',
  'strength_volume_kg',
  'running_pace_min_per_km',
  'conditioning_duration_minutes',
  'mobility_duration_minutes',
]);
const RECOVERY_METRICS = new Set<RecoveryEvidenceMetric>([
  'sleep_duration_hours',
  'energy',
  'fatigue',
  'soreness',
  'stress',
]);

export async function GET(request: NextRequest) {
  return withObservedApi('/api/analytics/evidence', request, async () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const matchId = sp.get('matchId')?.trim();
    const rawDomain = sp.get('domain')?.toLowerCase() || (matchId ? 'cricket' : '');
    const rawMetric = sp.get('metric')?.trim();
    const rawWindow = sp.get('window')?.toLowerCase();

    if (rawWindow && !(BASELINE_WINDOWS as readonly string[]).includes(rawWindow)) {
      throw new ValidationAppError(
        `Invalid window '${rawWindow}'. Expected 7d, 14d, 28d, or all.`
      );
    }

    if (rawDomain === 'cricket' || matchId) {
      if (!matchId) {
        throw new ValidationAppError('matchId is required when domain is cricket.');
      }
      if (rawMetric && !MATCH_METRICS.has(rawMetric as MatchEvidenceMetric)) {
        throw new ValidationAppError(`Invalid cricket metric '${rawMetric}'.`);
      }
      const rawStrict = sp.get('strictContext')?.trim().toLowerCase();
      if (rawStrict && rawStrict !== 'true' && rawStrict !== 'false') {
        throw new ValidationAppError(`Invalid strictContext '${rawStrict}'. Expected 'true' or 'false'.`);
      }
      const strictContext = rawStrict !== 'false';
      const data = await generateMatchFindingEvidence({
        env: scope.env,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        matchId,
        metric: (rawMetric as MatchEvidenceMetric | undefined) || undefined,
        strictContext,
      });

      return NextResponse.json(
        {
          success: true,
          service: 'evidence_and_confidence_engine',
          athleteId: data.athleteId,
          dataClass: data.dataClass,
          data: data.finding,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (rawDomain === 'athletic') {
      if (rawMetric && !ATHLETIC_METRICS.has(rawMetric as AthleticEvidenceMetric)) {
        throw new ValidationAppError(`Invalid athletic metric '${rawMetric}'.`);
      }
      const data = await generateAthleticFindingEvidence({
        env: scope.env,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        metric: (rawMetric as AthleticEvidenceMetric | undefined) || undefined,
        window: rawWindow as BaselineWindow | undefined,
        referenceDate: scope.referenceDate,
      });

      return NextResponse.json(
        {
          success: true,
          service: 'evidence_and_confidence_engine',
          athleteId: data.athleteId,
          dataClass: data.dataClass,
          data: data.finding,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (rawDomain === 'recovery') {
      if (rawMetric && !RECOVERY_METRICS.has(rawMetric as RecoveryEvidenceMetric)) {
        throw new ValidationAppError(`Invalid recovery metric '${rawMetric}'.`);
      }
      const data = await generateRecoveryFindingEvidence({
        env: scope.env,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        metric: (rawMetric as RecoveryEvidenceMetric | undefined) || undefined,
        window: rawWindow as BaselineWindow | undefined,
        referenceDate: scope.referenceDate,
      });

      return NextResponse.json(
        {
          success: true,
          service: 'evidence_and_confidence_engine',
          athleteId: data.athleteId,
          dataClass: data.dataClass,
          data: data.finding,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    throw new ValidationAppError("Specify either 'matchId' or 'domain' ('athletic' | 'recovery').");
  });
}
