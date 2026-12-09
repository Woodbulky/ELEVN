'use client';

import { useEffect, useState } from 'react';
import type { ReportNarrativeResult } from '@/services/reporting/narrative';

export function ExportControls({
  csvHref,
  showNarrativeGenerator = false,
  summaryQuery = {},
}: {
  csvHref: string;
  showNarrativeGenerator?: boolean;
  summaryQuery?: Record<string, string>;
}) {
  const [loadingAi, setLoadingAi] = useState(false);
  const [aiError, setAiError] = useState('');
  const [narrative, setNarrative] = useState<ReportNarrativeResult | null>(null);

  useEffect(() => {
    const expand = () => document.querySelectorAll('.report-page details').forEach((d) => d.setAttribute('open', ''));
    window.addEventListener('beforeprint', expand);
    return () => window.removeEventListener('beforeprint', expand);
  }, []);

  async function handleGenerateNarrative() {
    setLoadingAi(true);
    setAiError('');
    try {
      const res = await fetch('/api/performance/summary', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: summaryQuery, allowAi: true }),
      });
      const json = (await res.json()) as {
        success?: boolean;
        error?: string;
        summary?: ReportNarrativeResult;
      };
      if (!res.ok || !json.success || !json.summary) {
        setAiError(json.error || 'Could not generate report summary.');
      } else {
        setNarrative(json.summary);
      }
    } catch {
      setAiError('Network issue while requesting report summary.');
    } finally {
      setLoadingAi(false);
    }
  }

  return (
    <div className="report-export-wrap">
      <div className="report-export">
        {showNarrativeGenerator && (
          <button
            type="button"
            className="report-ghost"
            onClick={handleGenerateNarrative}
            disabled={loadingAi}
          >
            {loadingAi ? 'Summarizing…' : 'Generate AI summary'}
          </button>
        )}
        <button type="button" className="report-ghost" onClick={() => window.print()}>
          Print / Save PDF
        </button>
        <a className="report-primary" href={csvHref} download>
          Download CSV
        </a>
      </div>

      {aiError && (
        <div className="report-narrative-card report-narrative-warn" role="status">
          <strong>Summary unavailable:</strong> {aiError}
        </div>
      )}

      {narrative && (
        <article className="report-narrative-card" aria-label="Performance report narrative summary">
          <div className="report-narrative-head">
            <h3>{narrative.headline}</h3>
            <span className="report-narrative-badge">
              {narrative.mode === 'groq'
                ? 'Groq Verified Explanation'
                : narrative.mode === 'deterministic_fallback'
                  ? 'Deterministic Fallback'
                  : 'Verified Deterministic Summary'}
            </span>
          </div>
          <p className="report-narrative-body">{narrative.overview}</p>
          <ul className="report-narrative-list">
            {narrative.highlights.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
          <p className="report-narrative-caution">
            <strong>Method &amp; Caution:</strong> {narrative.caution}
            {narrative.fallbackReason ? ` (${narrative.fallbackReason})` : ''}
          </p>
        </article>
      )}
    </div>
  );
}
