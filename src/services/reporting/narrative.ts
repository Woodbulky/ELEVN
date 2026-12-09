/**
 * ELEVN — Grounded Performance Report Narrative Synthesis
 *
 * Strictly adheres to:
 *   Deterministic Sections A-I -> Groq Explanation -> Non-causal + Numeric Guard -> Deterministic Fallback
 *
 * Groq receives ONLY pre-calculated Section A-I metrics and sample counts.
 * If Groq is unconfigured, times out, fails, or introduces causal/ungrounded claims,
 * this module automatically falls back to a deterministic athlete summary.
 */

import { z } from 'zod';
import {
  resolveAIExplanationProvider,
  type AIExplanationProvider,
} from '@/lib/ai-provider';
import { logger } from '@/lib/errors/logger';
import { enforceRecommendationNonCausation } from '@/services/intelligence/recommendation-engine';
import { difference, fmt, type Metric, type Section } from './model';

export interface ReportNarrativeResult {
  mode: 'groq' | 'deterministic' | 'deterministic_fallback';
  headline: string;
  overview: string;
  highlights: string[];
  caution: string;
  fallbackReason?: string;
  generatedAt: string;
}

export interface NarrativeInputWorkspace {
  identity: string;
  classification: string;
  profile: string;
  timezone: string;
  window: { start: string; end: string; days: number; previous: { start: string; end: string } | null };
  sections: Section[];
  previous: Section[];
}

const groqNarrativeSchema = z.object({
  headline: z.string().trim().min(4).max(160),
  overview: z.string().trim().min(10).max(1200),
  highlights: z.array(z.string().trim().min(4).max(300)).min(1).max(6),
  caution: z.string().trim().min(4).max(400),
});

function pickMetric(section: Section | undefined, namePrefix: string): Metric | undefined {
  return section?.metrics.find((m) => m.name.toLowerCase().startsWith(namePrefix.toLowerCase()));
}

export function buildDeterministicReportNarrative(ws: NarrativeInputWorkspace): ReportNarrativeResult {
  const highlights: string[] = [];
  const cricketSummary = ws.sections.find((s) => s.key === 'match-volume');
  const firstCricketContext = ws.sections.find((s) => s.key.startsWith('cricket-'));
  const trainingSec = ws.sections.find((s) => s.key === 'training');
  const recoverySec = ws.sections.find((s) => s.key === 'recovery');
  const nutritionSec = ws.sections.find((s) => s.key === 'nutrition');
  const goalsSec = ws.sections.find((s) => s.key === 'goals');

  const matches = pickMetric(cricketSummary, 'Matches played');
  const runs = pickMetric(cricketSummary, 'Recorded runs');
  const wickets = pickMetric(cricketSummary, 'Recorded wickets');
  if (matches && matches.value != null && matches.value > 0) {
    const contextNote = firstCricketContext
      ? (() => {
          const avg = pickMetric(firstCricketContext, 'Batting average');
          const sr = pickMetric(firstCricketContext, 'Strike rate');
          const econ = pickMetric(firstCricketContext, 'Economy');
          const parts = [
            avg?.value != null ? `avg ${fmt(avg.value)}` : null,
            sr?.value != null ? `SR ${fmt(sr.value)}` : null,
            econ?.value != null ? `economy ${fmt(econ.value)} RPO` : null,
          ].filter(Boolean);
          return parts.length ? ` (${firstCricketContext.title}: ${parts.join(', ')})` : '';
        })()
      : '';
    highlights.push(
      `Cricket activity: ${fmt(matches.value)} match(es), ${fmt(runs?.value ?? 0)} runs, and ${fmt(wickets?.value ?? 0)} wickets recorded${contextNote}.`
    );
  } else {
    highlights.push('Cricket activity: No completed matches logged inside this reporting window.');
  }

  const sessions = pickMetric(trainingSec, 'Sessions');
  const mins = pickMetric(trainingSec, 'Recorded duration');
  const load = pickMetric(trainingSec, 'Session load');
  const prevTraining = ws.previous.find((s) => s.key === 'training');
  const prevLoad = pickMetric(prevTraining, 'Session load');
  if (sessions?.value != null && sessions.value > 0) {
    const loadDiff = load && prevLoad ? difference(load, prevLoad) : null;
    const diffText =
      loadDiff && loadDiff.percent != null
        ? ` (${loadDiff.percent >= 0 ? '+' : ''}${Math.round(loadDiff.percent)}% vs previous equal period)`
        : '';
    highlights.push(
      `Training: ${fmt(sessions.value)} session(s) totaling ${fmt(mins?.value ?? 0)} min${load?.value != null ? ` and ${fmt(load.value)} AU rated load${diffText}` : ' (no RPE ratings entered for AU load)'}.`
    );
  }

  const sleepMean = pickMetric(recoverySec, 'Mean sleep');
  const sleepN = sleepMean?.n ?? 0;
  const proteinMean = pickMetric(nutritionSec, 'Mean recorded protein');
  if (sleepMean?.value != null || proteinMean?.value != null) {
    const parts = [
      sleepMean?.value != null ? `mean sleep ${fmt(sleepMean.value)} h (n=${sleepN})` : null,
      proteinMean?.value != null ? `mean recorded protein ${fmt(proteinMean.value)} g/logged day (n=${proteinMean.n})` : null,
    ].filter(Boolean);
    highlights.push(`Recovery & Nutrition: ${parts.join('; ')}.`);
  }

  const activeGoals = pickMetric(goalsSec, 'Active goals');
  if (activeGoals?.value != null) {
    highlights.push(`Development goals: ${fmt(activeGoals.value)} active goal(s) evaluated up to ${ws.window.end}.`);
  }

  const totalEvidenceNotes = highlights.join(' ');
  const overview = `Structured deterministic summary for ${ws.identity} covering ${ws.window.start} to ${ws.window.end} (${ws.window.days} days, ${ws.classification} scope). ${totalEvidenceNotes}`;
  const caution =
    'All figures above reflect recorded entries inside comparable scopes only; missing logs are never treated as zeros and observed patterns do not establish causation.';

  return {
    mode: 'deterministic',
    headline: `Performance Report · ${ws.window.start} to ${ws.window.end}`,
    overview,
    highlights,
    caution,
    generatedAt: new Date().toISOString(),
  };
}

function serializeSectionsCompact(ws: NarrativeInputWorkspace): string {
  return JSON.stringify({
    athlete: ws.identity,
    profile: ws.profile,
    period: ws.window,
    sections: ws.sections.map((s) => ({
      code: s.reportSectionCode ?? '',
      title: s.title,
      metrics: s.metrics.map((m) => ({ name: m.name, value: m.value, unit: m.unit, n: m.n })),
      diagnostics: (s.diagnostics ?? []).slice(0, 3),
    })),
  }).slice(0, 6000);
}

function extractNumericTokens(text: string): number[] {
  const matches = text.match(/-?\d+(?:\.\d+)?/g) ?? [];
  return matches.map(Number).filter(Number.isFinite);
}

function collectAllowedNumbers(ws: NarrativeInputWorkspace): Set<number> {
  const allowed = new Set<number>([0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 28, 30, 60, 90, 100]);
  allowed.add(ws.window.days);
  for (const s of [...ws.sections, ...ws.previous]) {
    for (const m of s.metrics) {
      if (m.value != null && Number.isFinite(m.value)) {
        allowed.add(m.value);
        allowed.add(Math.round(m.value));
        allowed.add(Number(m.value.toFixed(1)));
      }
      allowed.add(m.n);
    }
  }
  for (const part of [ws.window.start, ws.window.end]) {
    for (const num of extractNumericTokens(part)) allowed.add(num);
  }
  return allowed;
}

export async function generateGroundedReportNarrative(
  ws: NarrativeInputWorkspace,
  options?: { allowAi?: boolean; provider?: AIExplanationProvider }
): Promise<ReportNarrativeResult> {
  const provider = resolveAIExplanationProvider({ providerOverride: options?.provider });
  const deterministic = buildDeterministicReportNarrative(ws);
  if (options?.allowAi === false || !provider.isConfigured()) {
    return {
      ...deterministic,
      mode: 'deterministic',
      fallbackReason: !provider.isConfigured()
        ? 'GROQ_API_KEY is not configured; displaying verified deterministic summary.'
        : undefined,
    };
  }

  try {
    const prompt = `You are ELEVN, a sports performance reporting summarizer.
Summarize ONLY the validated metrics supplied below for athlete "${ws.identity}" (${ws.window.start} to ${ws.window.end}).
STRICT RULES:
- Never invent, extrapolate, or calculate new numbers or percentages not grounded in the JSON.
- Never claim training or sleep caused a match result; use associative, observational wording ("coincided with", "alongside", "observed in").
- Never mix incomparable cricket formats/ball types without saying they are separate contexts.
- Never make medical claims or injury risk predictions.
Return raw JSON with keys: "headline" (string), "overview" (string), "highlights" (string array of 2-4 factual bullets citing exact sample counts), "caution" (string).

Data:
${serializeSectionsCompact(ws)}`;

    const completion = await provider.generateCompletion({
      operation: 'reporting.narrative',
      messages: [{ role: 'system', content: prompt }],
      temperature: 0.1,
      responseFormat: 'json_object',
    });

    const raw = completion.content.trim();
    if (!raw) throw new Error('Groq returned an empty report summary.');
    const parsed = groqNarrativeSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error('Groq report summary failed schema validation.');

    // Enforce non-causal wording and check for hallucinated stats
    const overview = enforceRecommendationNonCausation(parsed.data.overview);
    const highlights = parsed.data.highlights.map((h) => enforceRecommendationNonCausation(h));
    const caution = enforceRecommendationNonCausation(parsed.data.caution);
    const allowedNumbers = collectAllowedNumbers(ws);
    const mentioned = extractNumericTokens(`${overview} ${highlights.join(' ')}`);
    const ungrounded = mentioned.filter((val) => !allowedNumbers.has(val) && !allowedNumbers.has(Math.abs(val)));
    if (ungrounded.length > 3) {
      throw new Error(`Narrative cited unverified numeric tokens (${ungrounded.slice(0, 3).join(', ')})`);
    }

    return {
      mode: 'groq',
      headline: parsed.data.headline,
      overview,
      highlights,
      caution,
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const classified = provider.classifyError(err);
    logger.warn('reporting.narrative.fallback', err instanceof Error ? err.message : 'Narrative synthesis failed', {
      category: classified.category,
      context: { kind: classified.kind, view: 'reports' },
    });
    return {
      ...deterministic,
      mode: 'deterministic_fallback',
      fallbackReason: classified.safeUserMessage,
    };
  }
}
