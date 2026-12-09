import {
  ballsToOvers,
  isDidNotBatDismissal,
  isNotOutDismissal,
  oversToBalls,
} from '@/engines/cricket-metrics';
import { AuthorizationAppError, ValidationAppError } from '@/lib/errors/categories';
import type { DataClass, DataSource } from '@/types';
import type { CanonicalRecordProvenance } from './contracts';

export { isDidNotBatDismissal, isNotOutDismissal };

export function normalizeDismissalLabel(dismissal: string | null | undefined): string | null {
  if (!dismissal) return null;
  const trimmed = dismissal.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase().replace(/[\s_-]+/g, '_');
  if (lower === 'not_out') return 'Not Out';
  if (lower === 'did_not_bat') return 'Did Not Bat';
  if (lower === 'retired') return 'Retired';
  return trimmed;
}

export function isPlaceholderZeroInnings(row: {
  runs: number;
  balls: number;
  dismissal: string | null | undefined;
}): boolean {
  return row.runs === 0 && row.balls === 0 && isNotOutDismissal(row.dismissal);
}

/**
 * Validates and converts cricket base-6 overs notation (e.g., `6.5` = `41` legal deliveries).
 * Rejects impossible `.6-.9` fractions cleanly so external/future adapters never compute decimal overs.
 */
export function normalizeCricketOversNotation(overs: number): {
  oversNotation: number;
  legalDeliveries: number;
} {
  if (!Number.isFinite(overs) || overs < 0) {
    throw new ValidationAppError(`Invalid negative or non-finite cricket overs value: ${overs}.`);
  }
  const completeOvers = Math.floor(overs);
  const tenths = Math.round((overs - completeOvers) * 10);
  if (tenths < 0 || tenths > 5 || Math.abs(overs - (completeOvers + tenths / 10)) > 1e-6) {
    throw new ValidationAppError(
      `Invalid base-6 cricket overs notation (${overs}); valid fractional deliveries are .0 through .5.`
    );
  }
  const legalDeliveries = oversToBalls(overs);
  return {
    oversNotation: ballsToOvers(legalDeliveries),
    legalDeliveries,
  };
}

/**
 * Distinguishes missing numeric observations cleanly from true measured zero values,
 * preventing future adapters or normalization layers from converting `null`/`undefined` -> `0`.
 */
export function normalizeOptionalNumericMeasurement(
  value: number | null | undefined,
  options?: { min?: number; max?: number; fieldName?: string }
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationAppError(
      `Invalid numeric observation for ${options?.fieldName ?? 'metric'}.`
    );
  }
  if (options?.min != null && value < options.min) {
    throw new ValidationAppError(
      `Measurement for ${options?.fieldName ?? 'metric'} cannot be below ${options.min}.`
    );
  }
  if (options?.max != null && value > options.max) {
    throw new ValidationAppError(
      `Measurement for ${options?.fieldName ?? 'metric'} cannot exceed ${options.max}.`
    );
  }
  return value;
}

export function buildCanonicalRecordProvenance(input: {
  athleteId: string;
  dataClass: DataClass;
  source?: DataSource;
  sourceReference?: string | null;
  observedAt: string;
  importedAt?: string | null;
  units: Record<string, string>;
  limitations?: string[];
}): CanonicalRecordProvenance {
  if (input.dataClass !== 'REAL' && input.dataClass !== 'DEMO') {
    throw new AuthorizationAppError(
      `Analytics & canonical records cannot ingest isolated classification '${input.dataClass}'.`
    );
  }
  return {
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    source: input.source ?? 'manual',
    sourceReference: input.sourceReference ?? null,
    observedAt: input.observedAt,
    importedAt: input.importedAt ?? null,
    measurementUnitsJson: JSON.stringify(input.units),
    limitations: input.limitations ?? [],
  };
}
