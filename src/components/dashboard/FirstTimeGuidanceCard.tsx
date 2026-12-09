'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { AthleteProfileView } from '@/services/onboarding/onboarding-service';
import { safeFetchJson } from '@/lib/errors/client-fetch';
import { CheckIcon } from '@/components/ui/Icons';

export function FirstTimeGuidanceCard({
  profile,
  counts,
  isDemoMode,
}: {
  profile: AthleteProfileView | null;
  counts: {
    matches: number;
    sessions: number;
    sleep: number;
    recovery: number;
    nutrition: number;
    insights: number;
  };
  isDemoMode: boolean;
}) {
  const [dismissed, setDismissed] = useState(Boolean(profile?.guidanceDismissed));
  const [dismissing, setDismissing] = useState(false);

  if (isDemoMode || dismissed) {
    return null;
  }

  const profileCompleted = profile?.onboardingStatus === 'completed';
  const hasTraining = counts.sessions > 0;
  const hasMatch = counts.matches > 0;
  const hasWellness = counts.sleep > 0 || counts.recovery > 0;
  const hasAnalyticsReady = hasMatch || hasTraining;
  const hasSufficientIntelligence = counts.matches >= 3 || counts.sessions >= 3 || counts.sleep >= 3;

  // Once an athlete has completed onboarding and logged initial records across domains,
  // avoid showing beginner setup instructions unnecessarily.
  if (profileCompleted && hasTraining && hasMatch && hasWellness && hasSufficientIntelligence) {
    return null;
  }

  const items = [
    {
      id: 'profile',
      title:
        profile?.onboardingStatus === 'in_progress'
          ? `Resume Athlete Profile Setup (Step ${profile.onboardingStep} of 6)`
          : 'Complete your athlete profile',
      detail: profileCompleted
        ? `${profile?.playingRole || 'Cricket'} · ${profile?.experienceLevel || 'Configured'}`
        : 'Configure your cricket role, formats, level, and primary objective.',
      done: profileCompleted,
      href: profileCompleted ? '/profile' : '/onboarding',
      cta: profileCompleted ? 'Edit Profile' : profile?.onboardingStatus === 'in_progress' ? 'Resume Setup' : 'Start Setup',
    },
    {
      id: 'training',
      title: 'Record your first training session',
      detail: hasTraining
        ? `${counts.sessions} training session(s) logged cleanly.`
        : 'Log cricket skill drills or physical conditioning with duration and RPE load.',
      done: hasTraining,
      href: '/training/new',
      cta: 'Log Training',
    },
    {
      id: 'match',
      title: 'Add your first cricket match',
      detail: hasMatch
        ? `${counts.matches} match(es) recorded cleanly.`
        : 'Enter batting, bowling, fielding, and ball/pitch context for match baselines.',
      done: hasMatch,
      href: '/matches/new',
      cta: 'Log Match',
    },
    {
      id: 'wellness',
      title: 'Record sleep and recovery information',
      detail: hasWellness
        ? `${counts.sleep} sleep · ${counts.recovery} recovery log(s) recorded.`
        : 'Log sleep hours and readiness scores to detect fatigue and workload strain.',
      done: hasWellness,
      href: '/wellness/new',
      cta: 'Log Wellness',
    },
    {
      id: 'analytics',
      title: 'Explore your performance analytics',
      detail: hasAnalyticsReady
        ? 'View cross-domain timeline, load trends, and weekly readiness breakdown.'
        : 'Unlocks automatically as soon as your first training session or match is saved.',
      done: hasAnalyticsReady && (counts.matches > 0 || counts.sessions >= 2),
      href: hasMatch ? '/matches' : '/performance?view=reports&range=7',
      cta: hasMatch ? 'View Matches' : 'Weekly Report',
    },
    {
      id: 'intelligence',
      title: 'Review Intelligence insights when data thresholds are met',
      detail: hasSufficientIntelligence
        ? `${counts.matches} matches · ${counts.sessions} sessions · ${counts.sleep} sleep logs — ready for evidence-backed Q&A.`
        : `Need at least 3 matches, sessions, or sleep logs before ELEVN generates personal baselines and insights (${counts.matches}/3 matches, ${counts.sessions}/3 sessions, ${counts.sleep}/3 sleep).`,
      done: counts.insights > 0,
      href: '/insights',
      cta: 'Open Intelligence',
    },
  ];

  async function handleDismiss() {
    if (dismissing) return;
    setDismissing(true);
    try {
      await safeFetchJson(
        '/api/onboarding',
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'dismiss_guidance' }),
        },
        { timeoutMs: 8000 }
      );
      setDismissed(true);
    } finally {
      setDismissing(false);
    }
  }

  return (
    <section
      className="card"
      aria-labelledby="ftue-checklist-heading"
      style={{ marginBottom: 'var(--space-6)' }}
    >
      <div className="card-header">
        <div>
          <div className="telemetry-label" style={{ marginBottom: '2px' }}>Getting Started</div>
          <h2 id="ftue-checklist-heading" className="card-title">
            Recommended Next Actions
          </h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void handleDismiss()}
          disabled={dismissing}
        >
          {dismissing ? 'Dismissing...' : 'Dismiss guide'}
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
        {items.map((item) => (
          <div
            key={item.id}
            className={`checklist-row ${item.done ? 'checklist-row-done' : ''}`}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-3)', minWidth: 0 }}>
              <span
                className={`badge ${item.done ? 'badge-green' : 'badge-gray'}`}
                style={{ flexShrink: 0, marginTop: '2px' }}
              >
                {item.done ? <CheckIcon size={12} /> : 'Next'}
              </span>
              <div style={{ minWidth: 0 }}>
                <div className="text-sm font-semibold text-primary">{item.title}</div>
                <div className="text-xs text-secondary">{item.detail}</div>
              </div>
            </div>
            <Link
              href={item.href}
              className={`btn btn-sm ${item.done ? 'btn-ghost' : 'btn-secondary'}`}
              style={{ flexShrink: 0 }}
            >
              {item.cta}
            </Link>
          </div>
        ))}
      </div>
    </section>
  );
}
