'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { toggleGoalLink } from '@/actions/goals';
import { withReturnTo } from '@/lib/navigation/safe-return';
import { formatActionFailure } from '@/lib/errors/client-fetch';
import type { GoalEvaluationDTO } from '@/services/goals';

export function MatchGoalLinkBar({
  matchId,
  initialGoals,
  returnPath,
}: {
  matchId: string;
  initialGoals: GoalEvaluationDTO[];
  returnPath: string;
}) {
  const [goals, setGoals] = useState<GoalEvaluationDTO[]>(initialGoals);
  const [selectedGoalId, setSelectedGoalId] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [isPending, startTransition] = useTransition();

  const linkedGoals = goals.filter(g =>
    (g.relatedMatches?.recentMatches ?? []).some(m => m.id === matchId && m.explicitlyLinked)
  );
  const contextMatchedGoals = goals.filter(
    g =>
      !linkedGoals.some(lg => lg.id === g.id) &&
      (g.relatedMatches?.recentMatches ?? []).some(m => m.id === matchId)
  );
  const selectableGoals = goals.filter(
    g => g.goalStatus === 'active' && !linkedGoals.some(lg => lg.id === g.id)
  );

  function handleLink(goalId: string, action: 'link' | 'unlink') {
    if (!goalId) return;
    setStatusMsg('');
    startTransition(async () => {
      const res = await toggleGoalLink({
        goalId,
        targetType: 'match',
        targetId: matchId,
        action,
      });
      if (res.success) {
        setGoals(prev => prev.map(g => (g.id === goalId ? res.data : g)));
        setSelectedGoalId('');
        setStatusMsg(action === 'link' ? 'Match linked to goal.' : 'Match unlinked from goal.');
      } else {
        setStatusMsg(formatActionFailure(res, 'Could not update match goal link.'));
      }
    });
  }

  if (goals.length === 0) return null;

  return (
    <div className="card" style={{ marginBottom: 'var(--space-6)' }}>
      <div className="card-header">
        <h2 className="card-title">Connected Development Goals</h2>
        <Link href="/goals" className="btn btn-ghost btn-sm">
          Open Goals Hub →
        </Link>
      </div>

      {linkedGoals.length > 0 && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
          {linkedGoals.map(g => (
            <div
              key={g.id}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '4px 10px',
                borderRadius: '6px',
                background: 'var(--surface-overlay)',
                border: '1px solid var(--border-subtle)',
                fontSize: '12px',
              }}
            >
              <Link
                href={withReturnTo(`/goals/${g.id}`, returnPath)}
                style={{ color: 'var(--text-primary)', fontWeight: 600 }}
              >
                {g.title}
              </Link>
              <button
                type="button"
                disabled={isPending}
                className="btn btn-ghost btn-sm"
                style={{ padding: '2px 6px', fontSize: '11px' }}
                onClick={() => handleLink(g.id, 'unlink')}
              >
                Unlink
              </button>
            </div>
          ))}
        </div>
      )}

      {contextMatchedGoals.length > 0 && (
        <div className="text-xs text-tertiary" style={{ marginBottom: '10px' }}>
          Auto-monitored in context:{' '}
          {contextMatchedGoals.map((g, idx) => (
            <span key={g.id}>
              {idx > 0 ? ', ' : ''}
              <Link href={withReturnTo(`/goals/${g.id}`, returnPath)} style={{ color: 'var(--accent-primary)' }}>
                {g.title}
              </Link>
            </span>
          ))}
        </div>
      )}

      {selectableGoals.length > 0 && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <select
            aria-label="Link match to development goal"
            className="form-input"
            style={{ flex: '1 1 220px' }}
            value={selectedGoalId}
            onChange={e => setSelectedGoalId(e.target.value)}
          >
            <option value="">Link this match to an active goal...</option>
            {selectableGoals.map(g => (
              <option key={g.id} value={g.id}>
                [{g.categoryLabel}] {g.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!selectedGoalId || isPending}
            className="btn btn-secondary btn-sm"
            onClick={() => handleLink(selectedGoalId, 'link')}
          >
            Link to Goal
          </button>
        </div>
      )}

      {statusMsg && (
        <div className="text-xs text-secondary" style={{ marginTop: '8px' }}>
          {statusMsg}
        </div>
      )}
    </div>
  );
}
