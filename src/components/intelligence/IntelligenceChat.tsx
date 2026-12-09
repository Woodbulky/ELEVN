'use client';

import { humanizeCodes } from '@/lib/display-labels';
import { useState, useRef, useEffect } from 'react';
import { chatWithElevn } from '@/actions/intelligence';
import type { IntelligenceContext } from '@/actions/intelligence';
import { getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow } from '@/components/pwa/PwaProvider';

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

const SUGGESTED_QUESTIONS = [
  'Why do you think my performance changed?',
  'Show me patterns from my best matches',
  'Compare this with my worst performances',
  'What should I focus on this week?',
  'Is my training load too high?',
  'How does my sleep relate to performance?',
  'What was different before my best innings?',
  'Give me a recommendation for my next session',
];

export function IntelligenceChat({ context }: { context: IntelligenceContext }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    endRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
  }, [messages]);

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || loading || inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — your question is kept here. Reconnect before asking ELEVN Intelligence.');
      return;
    }

    const userMsg: Message = { role: 'user', content: trimmed };
    const updatedMessages = [...messages, userMsg];
    inFlightRef.current = true;
    setLoading(true);
    setError('');

    try {
      const result = await chatWithElevn(updatedMessages, sessionId);

      if (result.success) {
        if (result.data.sessionId) setSessionId(result.data.sessionId);
        setInput('');
        setMessages([...updatedMessages, { role: 'assistant', content: result.data.reply }]);
      } else {
        setError(getSafeUiErrorMessage(result.error, 'Unable to reach ELEVN Intelligence. Your message was kept.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Communication failure with ELEVN Intelligence. Retry when ready.'));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  }

  const s = context.currentState;

  return (
    <div>
      {/* ── Current State Summary ── */}
      <section style={{ marginBottom: '48px' }}>
        <h2 style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-tertiary)', marginBottom: '24px' }}>
          Current State
        </h2>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1px', background: 'var(--border-subtle)', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--border-subtle)' }}>
          {/* Batting */}
          <div style={{ background: 'var(--surface-card)', padding: '20px' }}>
            <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)', marginBottom: '8px' }}>Batting SR</div>
            <div style={{ fontSize: '28px', fontWeight: 800, fontFamily: 'var(--font-mono)', letterSpacing: '-0.03em' }}>
              {s.battingSR !== null ? s.battingSR.toFixed(1) : '—'}
            </div>
            {s.battingBaseline !== null && (
              <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                Baseline: {s.battingBaseline.toFixed(1)}
                {s.battingDeviation !== null && (
                  <span style={{ marginLeft: '8px', color: s.battingDeviation >= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 600 }}>
                    {s.battingDeviation >= 0 ? '↑ +' : '↓ '}{s.battingDeviation.toFixed(1)}%
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Bowling */}
          <div style={{ background: 'var(--surface-card)', padding: '20px' }}>
            <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)', marginBottom: '8px' }}>Bowling Econ</div>
            <div style={{ fontSize: '28px', fontWeight: 800, fontFamily: 'var(--font-mono)', letterSpacing: '-0.03em' }}>
              {s.bowlingEcon !== null ? s.bowlingEcon.toFixed(2) : '—'}
            </div>
            {s.bowlingBaseline !== null && (
              <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
                Baseline: {s.bowlingBaseline.toFixed(2)}
                {s.bowlingDeviation !== null && (
                  <span style={{ marginLeft: '8px', color: s.bowlingDeviation <= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 600 }}>
                    {s.bowlingDeviation <= 0 ? '↓ ' : '↑ +'}{s.bowlingDeviation.toFixed(1)}%
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Training Load */}
          <div style={{ background: 'var(--surface-card)', padding: '20px' }}>
            <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)', marginBottom: '8px' }}>7-Day Load</div>
            <div style={{ fontSize: '28px', fontWeight: 800, fontFamily: 'var(--font-mono)', letterSpacing: '-0.03em' }}>
              {s.load7d}
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
              ACWR: {s.acwr !== null ? s.acwr.toFixed(2) : '—'} · {s.acwrClass}
            </div>
          </div>

          {/* Recovery */}
          <div style={{ background: 'var(--surface-card)', padding: '20px' }}>
            <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-tertiary)', marginBottom: '8px' }}>Recovery</div>
            <div style={{ fontSize: '28px', fontWeight: 800, fontFamily: 'var(--font-mono)', letterSpacing: '-0.03em' }}>
              {s.latestSleep !== null ? `${s.latestSleep.toFixed(1)}h` : '—'}
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-tertiary)', marginTop: '4px' }}>
              Sleep{s.sleepBaseline !== null ? ` · Baseline: ${s.sleepBaseline.toFixed(1)}h` : ''}
              {s.sleepDeviation !== null && (
                <span style={{ marginLeft: '8px', color: s.sleepDeviation >= 0 ? 'var(--color-success)' : 'var(--color-danger)', fontWeight: 600 }}>
                  {s.sleepDeviation >= 0 ? '↑ +' : '↓ '}{s.sleepDeviation.toFixed(1)}%
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ── ELEVN Noticed ── */}
      {context.recentInsights.length > 0 && (
        <section style={{ marginBottom: '48px' }}>
          <h2 style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-tertiary)', marginBottom: '16px' }}>
            ELEVN Noticed
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {context.recentInsights.map((insight, i) => (
              <div key={i} style={{ padding: '16px 20px', borderLeft: '3px solid var(--border-strong)', background: 'var(--surface-card)', borderRadius: '0 6px 6px 0' }}>
                <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>
                  {insight.title}
                </div>
                {insight.explanation && (
                  <div style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
                    {humanizeCodes(insight.explanation)}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                  <span style={{ fontSize: '10px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', padding: '2px 6px', borderRadius: '3px', background: 'rgba(107,107,123,0.15)', color: 'var(--text-tertiary)' }}>{insight.category}</span>
                  <span style={{ fontSize: '10px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', padding: '2px 6px', borderRadius: '3px', background: insight.confidence === 'high' ? 'var(--color-success-soft)' : insight.confidence === 'moderate' ? 'var(--color-warning-soft)' : 'rgba(107,107,123,0.15)', color: insight.confidence === 'high' ? 'var(--color-success)' : insight.confidence === 'moderate' ? 'var(--color-warning)' : 'var(--text-tertiary)' }}>{insight.confidence}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ── Conversation ── */}
      <section>
        <h2 style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-tertiary)', marginBottom: '16px' }}>
          Ask ELEVN
        </h2>

        {/* Conversation thread */}
        {messages.length > 0 && (
          <div
            role="log"
            aria-live="polite"
            aria-relevant="additions text"
            aria-label="ELEVN Intelligence conversation"
            style={{ marginBottom: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}
          >
            {messages.map((msg, i) => (
              <div key={i} style={{ display: 'flex', flexDirection: 'column' }}>
                <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: msg.role === 'user' ? 'var(--text-secondary)' : 'var(--text-tertiary)', marginBottom: '6px' }}>
                  {msg.role === 'user' ? context.athlete.name : 'ELEVN'}
                </div>
                <div style={{
                  fontSize: '14px',
                  lineHeight: 1.7,
                  color: msg.role === 'user' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  paddingLeft: msg.role === 'assistant' ? '16px' : '0',
                  borderLeft: msg.role === 'assistant' ? '2px solid var(--border-default)' : 'none',
                  whiteSpace: 'pre-wrap',
                }}>
                  {humanizeCodes(msg.content)}
                </div>
              </div>
            ))}
            {loading && (
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--text-tertiary)', marginBottom: '6px' }}>
                  ELEVN
                </div>
                <div style={{ fontSize: '14px', color: 'var(--text-tertiary)', paddingLeft: '16px', borderLeft: '2px solid var(--border-default)', fontStyle: 'italic' }}>
                  Analyzing...
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}

        {error && (
          <div role="alert" className="alert alert-danger" style={{ marginBottom: '16px' }}>
            {error}
          </div>
        )}

        {/* Suggested questions (show when no conversation yet) */}
        {messages.length === 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '20px' }}>
            {SUGGESTED_QUESTIONS.map((q, i) => (
              <button
                key={i}
                type="button"
                className="mi-chip"
                onClick={() => sendMessage(q)}
                disabled={loading}
              >
                {q}
              </button>
            ))}
          </div>
        )}

        {/* Input */}
        <div style={{ display: 'flex', gap: '8px' }}>
          <input
            type="text"
            aria-label="Ask ELEVN a performance question"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask ELEVN anything about your performance..."
            disabled={loading}
            className="form-input"
            style={{ flex: 1, fontSize: '14px' }}
          />
          <button
            type="button"
            onClick={() => sendMessage(input)}
            disabled={loading || !input.trim()}
            aria-busy={loading}
            className="btn btn-primary"
            style={{ flexShrink: 0 }}
          >
            {loading ? 'Analyzing...' : 'Ask'}
          </button>
        </div>

        <div style={{ marginTop: '12px', fontSize: '11px', color: 'var(--text-tertiary)', lineHeight: 1.5 }}>
          ELEVN uses your validated performance data to answer questions. It does not invent statistics or claim causation.
        </div>
      </section>
    </div>
  );
}
