import { NextResponse } from 'next/server';
import { isValidCalendarDate } from '@/lib/validation/schemas';
import type { EnvironmentMode } from '@/types';

export type ParsedCommonAnalyticsQuery =
  | {
      ok: true;
      env?: EnvironmentMode;
      referenceDate?: string;
      windowDays?: number;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export function parseCommonAnalyticsQuery(searchParams: URLSearchParams): ParsedCommonAnalyticsQuery {
  // Block any attempt to query TEST or UNKNOWN classifications via analytics API (HTTP 403)
  const rawDataClass = searchParams.get('dataClass')?.trim();
  if (rawDataClass) {
    const upper = rawDataClass.toUpperCase();
    if (upper === 'TEST' || upper === 'UNKNOWN') {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Analytics isolation violation: data_class '${rawDataClass}' is excluded from analytics.`,
            category: 'AUTHORIZATION_ERROR',
          },
          { status: 403, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
    if (upper !== 'REAL' && upper !== 'DEMO') {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Invalid dataClass '${rawDataClass}'. Expected 'REAL' or 'DEMO'.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
  }

  const rawEnv = searchParams.get('env')?.trim();
  let env: EnvironmentMode | undefined;
  if (rawEnv) {
    const lower = rawEnv.toLowerCase();
    if (lower !== 'real' && lower !== 'demo') {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Invalid env parameter '${rawEnv}'. Expected 'real' or 'demo'.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
    env = lower;
  }

  if (rawDataClass && env) {
    const expectedEnv = rawDataClass.toUpperCase() === 'DEMO' ? 'demo' : 'real';
    if (env !== expectedEnv) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Conflicting scope parameters: env='${env}' conflicts with dataClass='${rawDataClass}'.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
  } else if (rawDataClass) {
    env = rawDataClass.toUpperCase() === 'DEMO' ? 'demo' : 'real';
  }

  const rawDate = searchParams.get('referenceDate')?.trim();
  let referenceDate: string | undefined;
  if (rawDate) {
    if (!isValidCalendarDate(rawDate)) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Invalid referenceDate '${rawDate}'. Expected YYYY-MM-DD.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
    referenceDate = rawDate;
  }

  const rawWindow = searchParams.get('windowDays');
  let windowDays: number | undefined;
  if (rawWindow !== null && rawWindow !== '') {
    const n = Number(rawWindow);
    if (!Number.isInteger(n) || n < 1 || n > 3650) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Invalid windowDays '${rawWindow}'. Expected integer between 1 and 3650.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
    windowDays = n;
  }

  return { ok: true, env, referenceDate, windowDays };
}
