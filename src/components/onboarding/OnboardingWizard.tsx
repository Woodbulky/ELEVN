'use client';

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  BATTING_POSITIONS,
  BATTING_STYLES,
  BATTING_STYLE_LABELS,
  BOWLING_STYLES,
  DEVELOPMENT_PRIORITIES,
  EXPERIENCE_LEVELS,
  ONBOARDING_FORMATS,
  ONBOARDING_PLAYING_ROLES,
  PRIMARY_SPORTS,
  TRAINING_AVAILABILITIES,
  TRAINING_ENVIRONMENTS,
  WEEKDAYS,
} from '@/types';
import type { AthleteProfileView } from '@/services/onboarding/onboarding-service';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { safeFetchJson } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { ArrowRightIcon, CheckIcon, DashboardIcon, ProfileIcon } from '@/components/ui/Icons';

const STEP_META = [
  { step: 1, short: 'Basics', title: 'Basic Athlete Profile' },
  { step: 2, short: 'Cricket', title: 'Sport & Cricket Profile' },
  { step: 3, short: 'Level', title: 'Current Athletic Level' },
  { step: 4, short: 'Objectives', title: 'Performance Objectives' },
  { step: 5, short: 'Context', title: 'Training & Recovery Context' },
  { step: 6, short: 'Review', title: 'Review & Complete' },
] as const;

function computeClientAge(dob: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const now = new Date();
  let age = now.getUTCFullYear() - y;
  const curMonth = now.getUTCMonth() + 1;
  const curDay = now.getUTCDate();
  if (curMonth < m || (curMonth === m && curDay < d)) age -= 1;
  return age >= 5 && age <= 120 ? age : null;
}

function formatPriorityLabel(val: string): string {
  return DEVELOPMENT_PRIORITIES.find((p) => p.value === val)?.label ?? val;
}

function formatMatchFormatLabel(val: string): string {
  return ONBOARDING_FORMATS.find((f) => f.value === val)?.label ?? val;
}

export function OnboardingWizard({
  initialProfile,
}: {
  initialProfile: AthleteProfileView;
}) {
  const router = useRouter();
  const isOnline = useOnlineStatus();
  const inFlightRef = useRef(false);

  const isResuming = initialProfile.onboardingStatus === 'in_progress';
  const [showWelcome, setShowWelcome] = useState(initialProfile.onboardingStatus === 'not_started');
  const [currentStep, setCurrentStep] = useState<number>(
    initialProfile.onboardingStep >= 1 && initialProfile.onboardingStep <= 6
      ? initialProfile.onboardingStep
      : 1
  );
  const [maxVisitedStep, setMaxVisitedStep] = useState<number>(
    Math.max(1, initialProfile.onboardingStep || 1)
  );

  // Step 1
  const [name, setName] = useState(initialProfile.name || '');
  const [dateOfBirth, setDateOfBirth] = useState(initialProfile.dateOfBirth || '');
  const [heightCm, setHeightCm] = useState(
    initialProfile.heightCm != null ? String(initialProfile.heightCm) : ''
  );
  const [weightKg, setWeightKg] = useState(
    initialProfile.weightKg != null ? String(initialProfile.weightKg) : ''
  );
  const [country, setCountry] = useState(initialProfile.country || '');
  const [city, setCity] = useState(initialProfile.city || '');

  // Step 2
  const [primarySport, setPrimarySport] = useState(initialProfile.primarySport || 'Cricket');
  const [playingRole, setPlayingRole] = useState(
    initialProfile.playingRole === 'All-rounder'
      ? 'Batting all-rounder'
      : initialProfile.playingRole === 'Wicket-keeper'
        ? 'Wicketkeeper-batter'
        : initialProfile.playingRole || ''
  );
  const [battingStyle, setBattingStyle] = useState(initialProfile.battingStyle || '');
  const [bowlingStyle, setBowlingStyle] = useState(initialProfile.bowlingStyle || '');
  const [preferredBattingPosition, setPreferredBattingPosition] = useState(
    initialProfile.preferredBattingPosition || ''
  );
  const [primaryFormats, setPrimaryFormats] = useState<string[]>(initialProfile.primaryFormats);

  // Step 3
  const [experienceLevel, setExperienceLevel] = useState(initialProfile.experienceLevel || '');
  const [teamOrAcademy, setTeamOrAcademy] = useState(initialProfile.teamOrAcademy || '');
  const [yearsExperience, setYearsExperience] = useState(
    initialProfile.yearsExperience != null ? String(initialProfile.yearsExperience) : ''
  );
  const [trainingEnvironment, setTrainingEnvironment] = useState(
    initialProfile.trainingEnvironment || ''
  );

  // Step 4
  const [developmentPriorities, setDevelopmentPriorities] = useState<string[]>(
    initialProfile.developmentPriorities
  );
  const [primaryGoalTitle, setPrimaryGoalTitle] = useState(initialProfile.primaryGoalTitle || '');
  const [primaryGoalTargetDate, setPrimaryGoalTargetDate] = useState(
    initialProfile.primaryGoalTargetDate || ''
  );
  const [primaryGoalSummary, setPrimaryGoalSummary] = useState(
    initialProfile.primaryGoalSummary || ''
  );

  // Step 5 (optional context)
  const [cricketSessionsPerWeek, setCricketSessionsPerWeek] = useState(
    initialProfile.cricketSessionsPerWeek != null ? String(initialProfile.cricketSessionsPerWeek) : ''
  );
  const [physicalSessionsPerWeek, setPhysicalSessionsPerWeek] = useState(
    initialProfile.physicalSessionsPerWeek != null
      ? String(initialProfile.physicalSessionsPerWeek)
      : ''
  );
  const [avgSleepHours, setAvgSleepHours] = useState(
    initialProfile.avgSleepHours != null ? String(initialProfile.avgSleepHours) : ''
  );
  const [preferredTrainingDays, setPreferredTrainingDays] = useState<string[]>(
    initialProfile.preferredTrainingDays
  );
  const [trainingAvailability, setTrainingAvailability] = useState(
    initialProfile.trainingAvailability || ''
  );
  const [trainingLimitationNote, setTrainingLimitationNote] = useState(
    initialProfile.trainingLimitationNote || ''
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);

  const serializeDraft = () =>
    JSON.stringify({
      name,
      dateOfBirth,
      heightCm,
      weightKg,
      country,
      city,
      primarySport,
      playingRole,
      battingStyle,
      bowlingStyle,
      preferredBattingPosition,
      primaryFormats,
      experienceLevel,
      teamOrAcademy,
      yearsExperience,
      trainingEnvironment,
      developmentPriorities,
      primaryGoalTitle,
      primaryGoalTargetDate,
      primaryGoalSummary,
      cricketSessionsPerWeek,
      physicalSessionsPerWeek,
      avgSleepHours,
      preferredTrainingDays,
      trainingAvailability,
      trainingLimitationNote,
    });

  const [savedSnapshot, setSavedSnapshot] = useState(serializeDraft);
  const isDirty = serializeDraft() !== savedSnapshot;
  const { markSavedAndBypass } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved changes on the current onboarding step. Leave without saving this step?',
  });

  const derivedAge = useMemo(() => computeClientAge(dateOfBirth), [dateOfBirth]);
  const requiresBowlingStyle =
    playingRole === 'Bowler' || playingRole === 'Bowling all-rounder';
  const showOptionalBowlingHint =
    playingRole === 'Batter' || playingRole === 'Wicketkeeper-batter';

  function toggleArrayValue(list: string[], value: string, setter: (next: string[]) => void) {
    if (list.includes(value)) {
      setter(list.filter((item) => item !== value));
    } else {
      setter([...list, value]);
    }
  }

  function buildFullPayload() {
    return {
      name: name.trim(),
      dateOfBirth: dateOfBirth || null,
      heightCm: heightCm.trim() !== '' ? Number(heightCm) : null,
      weightKg: weightKg.trim() !== '' ? Number(weightKg) : null,
      country: country.trim() || null,
      city: city.trim() || null,
      primarySport,
      playingRole: playingRole || null,
      battingStyle: battingStyle || null,
      bowlingStyle:
        showOptionalBowlingHint && !bowlingStyle ? 'None' : bowlingStyle || null,
      preferredBattingPosition: preferredBattingPosition || null,
      primaryFormats,
      experienceLevel: experienceLevel || null,
      teamOrAcademy: teamOrAcademy.trim() || null,
      yearsExperience: yearsExperience.trim() !== '' ? Number(yearsExperience) : null,
      trainingEnvironment: trainingEnvironment || null,
      developmentPriorities,
      primaryGoalTitle: primaryGoalTitle.trim() || null,
      primaryGoalTargetDate: primaryGoalTargetDate || null,
      primaryGoalSummary: primaryGoalSummary.trim() || null,
      cricketSessionsPerWeek:
        cricketSessionsPerWeek.trim() !== '' ? Number(cricketSessionsPerWeek) : null,
      physicalSessionsPerWeek:
        physicalSessionsPerWeek.trim() !== '' ? Number(physicalSessionsPerWeek) : null,
      avgSleepHours: avgSleepHours.trim() !== '' ? Number(avgSleepHours) : null,
      preferredTrainingDays,
      trainingAvailability: trainingAvailability || null,
      trainingLimitationNote: trainingLimitationNote.trim() || null,
    };
  }

  function validateStep(step: number): string | null {
    if (step === 1) {
      if (!name.trim()) {
        setFieldError('name');
        return 'Full name is required.';
      }
      if (!dateOfBirth) {
        setFieldError('dateOfBirth');
        return 'Date of birth is required.';
      }
      if (derivedAge === null) {
        setFieldError('dateOfBirth');
        return 'Enter a valid past date of birth reflecting age 5–120.';
      }
      if (heightCm.trim() !== '') {
        const h = Number(heightCm);
        if (!Number.isFinite(h) || h < 50 || h > 260) {
          setFieldError('heightCm');
          return 'Height must be between 50 and 260 cm.';
        }
      }
      if (weightKg.trim() !== '') {
        const w = Number(weightKg);
        if (!Number.isFinite(w) || w < 20 || w > 250) {
          setFieldError('weightKg');
          return 'Weight must be between 20 and 250 kg.';
        }
      }
      if (!country.trim()) {
        setFieldError('country');
        return 'Country is required.';
      }
    }

    if (step === 2) {
      if (!playingRole) {
        setFieldError('playingRole');
        return 'Select your primary cricket role.';
      }
      if (!battingStyle) {
        setFieldError('battingStyle');
        return 'Select your batting hand.';
      }
      if (requiresBowlingStyle && (!bowlingStyle || bowlingStyle === 'None')) {
        setFieldError('bowlingStyle');
        return 'Select your bowling style for a Bowler or Bowling all-rounder profile.';
      }
      if (primaryFormats.length === 0) {
        setFieldError('primaryFormats');
        return 'Select at least one primary cricket format.';
      }
    }

    if (step === 3) {
      if (!experienceLevel) {
        setFieldError('experienceLevel');
        return 'Select your current playing level.';
      }
      if (yearsExperience.trim() !== '') {
        const y = Number(yearsExperience);
        if (!Number.isFinite(y) || y < 0 || y > 80) {
          setFieldError('yearsExperience');
          return 'Years of experience must be between 0 and 80.';
        }
      }
      if (!trainingEnvironment) {
        setFieldError('trainingEnvironment');
        return 'Select your primary training environment.';
      }
    }

    if (step === 4) {
      if (developmentPriorities.length === 0) {
        setFieldError('developmentPriorities');
        return 'Select at least one development priority.';
      }
      if (!primaryGoalTitle.trim()) {
        setFieldError('primaryGoalTitle');
        return 'Enter your primary development goal headline.';
      }
      if (primaryGoalTargetDate && !/^\d{4}-\d{2}-\d{2}$/.test(primaryGoalTargetDate)) {
        setFieldError('primaryGoalTargetDate');
        return 'Enter a valid target date.';
      }
    }

    if (step === 5) {
      if (cricketSessionsPerWeek.trim() !== '') {
        const c = Number(cricketSessionsPerWeek);
        if (!Number.isInteger(c) || c < 0 || c > 21) {
          setFieldError('cricketSessionsPerWeek');
          return 'Cricket sessions per week must be a whole number between 0 and 21.';
        }
      }
      if (physicalSessionsPerWeek.trim() !== '') {
        const p = Number(physicalSessionsPerWeek);
        if (!Number.isInteger(p) || p < 0 || p > 21) {
          setFieldError('physicalSessionsPerWeek');
          return 'Physical sessions per week must be a whole number between 0 and 21.';
        }
      }
      if (avgSleepHours.trim() !== '') {
        const s = Number(avgSleepHours);
        if (!Number.isFinite(s) || s < 1 || s > 20) {
          setFieldError('avgSleepHours');
          return 'Average sleep duration must be between 1 and 20 hours.';
        }
      }
    }

    setFieldError(null);
    return null;
  }

  async function persistStepAndAdvance(targetStep: number) {
    if (inFlightRef.current) return;
    setError('');

    const validationMsg = validateStep(currentStep);
    if (validationMsg) {
      setError(validationMsg);
      return;
    }

    if (checkBrowserOfflineNow()) {
      setError('You are offline — reconnect before saving your onboarding progress.');
      return;
    }

    inFlightRef.current = true;
    setSaving(true);
    try {
      const payload = buildFullPayload();
      const res = await safeFetchJson<{ data?: unknown }>(
        '/api/onboarding',
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            step: currentStep,
            currentStep: targetStep,
            data: payload,
          }),
        },
        { timeoutMs: 15_000 }
      );
      if (!res.ok) {
        setError(res.error || 'Unable to save onboarding step.');
        return;
      }
      setSavedSnapshot(serializeDraft());
      setCurrentStep(targetStep);
      setMaxVisitedStep((prev) => Math.max(prev, targetStep));
      window.scrollTo({ top: 0, behavior: 'auto' });
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleSaveAndExit() {
    if (inFlightRef.current) return;
    setError('');
    if (checkBrowserOfflineNow()) {
      markSavedAndBypass();
      router.push('/');
      return;
    }

    inFlightRef.current = true;
    setSaving(true);
    try {
      const payload = buildFullPayload();
      await safeFetchJson(
        '/api/onboarding',
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            step: currentStep,
            currentStep,
            data: payload,
          }),
        },
        { timeoutMs: 10_000 }
      );
      markSavedAndBypass();
      router.push('/');
      router.refresh();
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleComplete() {
    if (inFlightRef.current) return;
    setError('');

    for (const stepNum of [1, 2, 3, 4, 5]) {
      const errMsg = validateStep(stepNum);
      if (errMsg) {
        setCurrentStep(stepNum);
        setError(errMsg);
        return;
      }
    }

    if (checkBrowserOfflineNow()) {
      setError('You are offline — reconnect before finalizing your ELEVN setup.');
      return;
    }

    inFlightRef.current = true;
    setSaving(true);
    try {
      const payload = buildFullPayload();
      const res = await safeFetchJson<{ data?: unknown }>(
        '/api/onboarding',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        },
        { timeoutMs: 15_000 }
      );
      if (!res.ok) {
        setError(res.error || 'Unable to complete athlete onboarding.');
        return;
      }
      setSavedSnapshot(serializeDraft());
      markSavedAndBypass();
      router.push('/');
      router.refresh();
    } finally {
      inFlightRef.current = false;
      setSaving(false);
    }
  }

  if (showWelcome) {
    return (
      <div className="onboarding-shell animate-fade-in">
        <div className="card" style={{ padding: 'clamp(24px, 4vw, 36px)' }}>
          <div className="page-header-eyebrow">Welcome to ELEVN</div>
          <h1 className="page-title" style={{ marginTop: 'var(--space-2)' }}>
            Configure Your Athlete Intelligence Workspace
          </h1>
          <p className="page-subtitle" style={{ marginBottom: 'var(--space-5)', maxWidth: '58ch' }}>
            ELEVN connects match output, skill drills, physical conditioning, sleep, recovery, and nutrition into one evidence-based loop. Completing these six focused steps tailors your dashboard, goal tracking, and performance insights to how you actually train and play.
          </p>

          <div className="grid-3" style={{ marginBottom: 'var(--space-5)' }}>
            <div className="card" style={{ background: 'var(--surface-input)', padding: 'var(--space-4)' }}>
              <div className="telemetry-label" style={{ marginBottom: 'var(--space-2)' }}>01 · Role &amp; Context</div>
              <p className="text-sm text-secondary">
                Calibrates dashboard actions, match context defaults, and workload focus around your role and formats.
              </p>
            </div>
            <div className="card" style={{ background: 'var(--surface-input)', padding: 'var(--space-4)' }}>
              <div className="telemetry-label" style={{ marginBottom: 'var(--space-2)' }}>02 · Priorities &amp; Goal</div>
              <p className="text-sm text-secondary">
                Links your stated development objectives to active tracking without fabricating arbitrary targets.
              </p>
            </div>
            <div className="card" style={{ background: 'var(--surface-input)', padding: 'var(--space-4)' }}>
              <div className="telemetry-label" style={{ marginBottom: 'var(--space-2)' }}>03 · Real Ownership</div>
              <p className="text-sm text-secondary">
                Stored strictly inside your private Real Athlete profile — isolated from the Demo Sandbox.
              </p>
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-3)',
              flexWrap: 'wrap',
              paddingTop: 'var(--space-4)',
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div className="text-xs text-tertiary">
              Estimated time: ~2 minutes · Progress saves automatically between steps
            </div>
            <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
              <Link href="/" className="btn btn-ghost">
                Explore Dashboard First
              </Link>
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={() => setShowWelcome(false)}
              >
                Begin Athlete Setup <ArrowRightIcon size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const progressPct = Math.round((currentStep / 6) * 100);
  const activeStepMeta = STEP_META[currentStep - 1];

  return (
    <div className="onboarding-shell animate-fade-in">
      <div className="page-header" style={{ marginBottom: 0 }}>
        <div>
          <div className="page-header-eyebrow">
            {isResuming ? 'Resume Athlete Setup' : 'Athlete Onboarding'} · Step {currentStep} of 6
          </div>
          <h1 className="page-title">{activeStepMeta.title}</h1>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={handleSaveAndExit}
          disabled={saving}
        >
          Save Draft &amp; Exit
        </button>
      </div>

      {/* Progress Bar + Step Navigation */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
        <div
          className="onboarding-progress-track"
          role="progressbar"
          aria-valuenow={currentStep}
          aria-valuemin={1}
          aria-valuemax={6}
          aria-valuetext={`Step ${currentStep} of 6: ${activeStepMeta.title}`}
        >
          <div className="onboarding-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <nav className="onboarding-stepper" aria-label="Onboarding steps">
          {STEP_META.map((item) => {
            const isCurrent = item.step === currentStep;
            const isDone = item.step < currentStep;
            const isClickable = item.step <= maxVisitedStep && !saving;
            return (
              <button
                key={item.step}
                type="button"
                className={`onboarding-step-pill ${
                  isCurrent
                    ? 'onboarding-step-pill-active'
                    : isDone
                      ? 'onboarding-step-pill-done'
                      : ''
                }`}
                disabled={!isClickable}
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() => {
                  if (isClickable) {
                    setError('');
                    setFieldError(null);
                    setCurrentStep(item.step);
                  }
                }}
              >
                <span className="mono-num" style={{ fontSize: '10px', opacity: 0.8 }}>
                  0{item.step}
                </span>
                <span style={{ fontWeight: isCurrent ? 700 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>
                  {item.short}
                </span>
              </button>
            );
          })}
        </nav>
      </div>

      {error && (
        <StatusAlertBanner tone="danger" message={error} />
      )}

      {/* Step Content */}
      {currentStep === 1 && (
        <section className="form-section" aria-label="Step 1 Basic Athlete Profile">
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="ob-name" className="form-label form-label-required">Full name</label>
              <input
                id="ob-name"
                className="form-input"
                required
                aria-required="true"
                aria-invalid={fieldError === 'name' || undefined}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Aarav Sharma"
              />
            </div>
            <div className="form-group">
              <label htmlFor="ob-dob" className="form-label form-label-required">Date of birth</label>
              <input
                id="ob-dob"
                type="date"
                className="form-input"
                required
                aria-required="true"
                aria-invalid={fieldError === 'dateOfBirth' || undefined}
                value={dateOfBirth}
                onChange={(e) => setDateOfBirth(e.target.value)}
              />
              <div className="form-hint">
                {derivedAge !== null
                  ? `Derived age: ${derivedAge} years`
                  : 'Used consistently for age-appropriate load and profile context'}
              </div>
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="ob-country" className="form-label form-label-required">Country</label>
              <input
                id="ob-country"
                className="form-input"
                required
                aria-required="true"
                aria-invalid={fieldError === 'country' || undefined}
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                placeholder="e.g. India"
              />
            </div>
            <div className="form-group">
              <label htmlFor="ob-city" className="form-label">City</label>
              <input
                id="ob-city"
                className="form-input"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="e.g. Pune"
              />
            </div>
          </div>

          <div className="form-row" style={{ marginBottom: 0 }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor="ob-height" className="form-label">Height (cm)</label>
              <input
                id="ob-height"
                type="number"
                min="50"
                max="260"
                className="form-input"
                aria-invalid={fieldError === 'heightCm' || undefined}
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
                placeholder="Optional · 50–260"
              />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor="ob-weight" className="form-label">Weight (kg)</label>
              <input
                id="ob-weight"
                type="number"
                min="20"
                max="250"
                className="form-input"
                aria-invalid={fieldError === 'weightKg' || undefined}
                value={weightKg}
                onChange={(e) => setWeightKg(e.target.value)}
                placeholder="Optional · 20–250"
              />
            </div>
          </div>
        </section>
      )}

      {currentStep === 2 && (
        <section className="form-section" aria-label="Step 2 Sport and Cricket Profile">
          <div className="form-group">
            <label htmlFor="ob-sport" className="form-label form-label-required">Primary sport</label>
            <select
              id="ob-sport"
              className="form-input"
              value={primarySport}
              onChange={(e) => setPrimarySport(e.target.value)}
            >
              {PRIMARY_SPORTS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <div className="form-hint">
              ELEVN starts with Cricket intelligence while keeping multi-sport metrics extensible.
            </div>
          </div>

          <fieldset className="form-group">
            <legend className="form-label form-label-required">Primary cricket role</legend>
            <div className="choice-chip-grid">
              {ONBOARDING_PLAYING_ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`choice-chip ${playingRole === r ? 'choice-chip-selected' : ''}`}
                  aria-pressed={playingRole === r}
                  onClick={() => {
                    setPlayingRole(r);
                    if ((r === 'Batter' || r === 'Wicketkeeper-batter') && !bowlingStyle) {
                      setBowlingStyle('None');
                    }
                  }}
                >
                  {r}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="form-row">
            <fieldset className="form-group">
              <legend className="form-label form-label-required">Batting hand</legend>
              <div className="choice-chip-grid">
                {BATTING_STYLES.map((style) => (
                  <button
                    key={style}
                    type="button"
                    className={`choice-chip ${battingStyle === style ? 'choice-chip-selected' : ''}`}
                    aria-pressed={battingStyle === style}
                    onClick={() => setBattingStyle(style)}
                  >
                    {BATTING_STYLE_LABELS[style]}
                  </button>
                ))}
              </div>
            </fieldset>

            <div className="form-group">
              <label
                htmlFor="ob-bowling-style"
                className={`form-label ${requiresBowlingStyle ? 'form-label-required' : ''}`}
              >
                Bowling Style
              </label>
              <select
                id="ob-bowling-style"
                className="form-input"
                aria-invalid={fieldError === 'bowlingStyle' || undefined}
                value={bowlingStyle}
                onChange={(e) => setBowlingStyle(e.target.value)}
              >
                <option value="">
                  {showOptionalBowlingHint ? 'Optional / Not applicable' : 'Select bowling style...'}
                </option>
                {BOWLING_STYLES.map((style) => (
                  <option key={style} value={style}>
                    {style}
                  </option>
                ))}
              </select>
              <div className="form-hint">
                {showOptionalBowlingHint
                  ? 'Optional — leave blank or None if you do not bowl regularly.'
                  : requiresBowlingStyle
                    ? 'Required for Bowler and Bowling all-rounder roles.'
                    : 'Optional for Batting all-rounder if you only bowl occasionally.'}
              </div>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="ob-bat-pos" className="form-label">Primary batting position</label>
            <select
              id="ob-bat-pos"
              className="form-input"
              value={preferredBattingPosition}
              onChange={(e) => setPreferredBattingPosition(e.target.value)}
            >
              <option value="">Select preferred order...</option>
              {BATTING_POSITIONS.map((pos) => (
                <option key={pos} value={pos}>{pos}</option>
              ))}
            </select>
          </div>

          <fieldset className="form-group" style={{ marginBottom: 0 }}>
            <legend className="form-label form-label-required">Primary cricket formats (select one or more)</legend>
            <div className="choice-chip-grid">
              {ONBOARDING_FORMATS.map((fmt) => {
                const selected = primaryFormats.includes(fmt.value);
                return (
                  <button
                    key={fmt.value}
                    type="button"
                    className={`choice-chip ${selected ? 'choice-chip-selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() => toggleArrayValue(primaryFormats, fmt.value, setPrimaryFormats)}
                  >
                    {fmt.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </section>
      )}

      {currentStep === 3 && (
        <section className="form-section" aria-label="Step 3 Current Athletic Level">
          <fieldset className="form-group">
            <legend className="form-label form-label-required">Current playing level</legend>
            <div className="choice-chip-grid">
              {EXPERIENCE_LEVELS.map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  className={`choice-chip ${experienceLevel === lvl ? 'choice-chip-selected' : ''}`}
                  aria-pressed={experienceLevel === lvl}
                  onClick={() => setExperienceLevel(lvl)}
                >
                  {lvl}
                </button>
              ))}
            </div>
            <div className="form-hint">
              Self-reported playing tier used solely to contextualize workload and analytics benchmarks.
            </div>
          </fieldset>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="ob-team" className="form-label">Current team or academy</label>
              <input
                id="ob-team"
                className="form-input"
                value={teamOrAcademy}
                onChange={(e) => setTeamOrAcademy(e.target.value)}
                placeholder="Optional · e.g. Pune District U23"
              />
            </div>
            <div className="form-group">
              <label htmlFor="ob-years" className="form-label">Years of cricket experience</label>
              <input
                id="ob-years"
                type="number"
                step="0.5"
                min="0"
                max="80"
                className="form-input"
                aria-invalid={fieldError === 'yearsExperience' || undefined}
                value={yearsExperience}
                onChange={(e) => setYearsExperience(e.target.value)}
                placeholder="e.g. 4"
              />
            </div>
          </div>

          <fieldset className="form-group" style={{ marginBottom: 0 }}>
            <legend className="form-label form-label-required">Primary training environment</legend>
            <div className="choice-chip-grid">
              {TRAINING_ENVIRONMENTS.map((env) => (
                <button
                  key={env}
                  type="button"
                  className={`choice-chip ${trainingEnvironment === env ? 'choice-chip-selected' : ''}`}
                  aria-pressed={trainingEnvironment === env}
                  onClick={() => setTrainingEnvironment(env)}
                >
                  {env}
                </button>
              ))}
            </div>
          </fieldset>
        </section>
      )}

      {currentStep === 4 && (
        <section className="form-section" aria-label="Step 4 Performance Objectives">
          <fieldset className="form-group">
            <legend className="form-label form-label-required">Main development priorities (select all that apply)</legend>
            <div className="choice-chip-grid">
              {DEVELOPMENT_PRIORITIES.map((priority) => {
                const selected = developmentPriorities.includes(priority.value);
                return (
                  <button
                    key={priority.value}
                    type="button"
                    className={`choice-chip ${selected ? 'choice-chip-selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() =>
                      toggleArrayValue(
                        developmentPriorities,
                        priority.value,
                        setDevelopmentPriorities
                      )
                    }
                  >
                    {priority.label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="ob-goal-title" className="form-label form-label-required">
                Primary development goal
              </label>
              <input
                id="ob-goal-title"
                className="form-input"
                required
                aria-required="true"
                aria-invalid={fieldError === 'primaryGoalTitle' || undefined}
                value={primaryGoalTitle}
                onChange={(e) => setPrimaryGoalTitle(e.target.value)}
                placeholder="e.g. Build pace bowling stamina and strike rotation"
              />
              <div className="form-hint">
                Saved as your active goal — you can set exact numerical targets later once baselines stabilize.
              </div>
            </div>
            <div className="form-group">
              <label htmlFor="ob-goal-date" className="form-label">Target date (optional)</label>
              <input
                id="ob-goal-date"
                type="date"
                className="form-input"
                aria-invalid={fieldError === 'primaryGoalTargetDate' || undefined}
                value={primaryGoalTargetDate}
                onChange={(e) => setPrimaryGoalTargetDate(e.target.value)}
              />
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="ob-goal-summary" className="form-label">What you want to achieve</label>
            <textarea
              id="ob-goal-summary"
              rows={3}
              className="form-input"
              value={primaryGoalSummary}
              onChange={(e) => setPrimaryGoalSummary(e.target.value)}
              placeholder="Optional · Briefly describe your season focus or key match milestone..."
            />
          </div>
        </section>
      )}

      {currentStep === 5 && (
        <section className="form-section" aria-label="Step 5 Training and Recovery Context">
          <p className="text-xs text-tertiary" style={{ marginBottom: 'var(--space-4)' }}>
            All fields in this step are optional context used to interpret workload and recovery schedules.
          </p>

          <div className="form-row">
            <div className="form-group">
              <label htmlFor="ob-cricket-freq" className="form-label">Cricket sessions / week</label>
              <input
                id="ob-cricket-freq"
                type="number"
                min="0"
                max="21"
                className="form-input"
                aria-invalid={fieldError === 'cricketSessionsPerWeek' || undefined}
                value={cricketSessionsPerWeek}
                onChange={(e) => setCricketSessionsPerWeek(e.target.value)}
                placeholder="e.g. 4"
              />
            </div>
            <div className="form-group">
              <label htmlFor="ob-phys-freq" className="form-label">Physical sessions / week</label>
              <input
                id="ob-phys-freq"
                type="number"
                min="0"
                max="21"
                className="form-input"
                aria-invalid={fieldError === 'physicalSessionsPerWeek' || undefined}
                value={physicalSessionsPerWeek}
                onChange={(e) => setPhysicalSessionsPerWeek(e.target.value)}
                placeholder="e.g. 3"
              />
            </div>
            <div className="form-group">
              <label htmlFor="ob-sleep-avg" className="form-label">Average sleep (hrs)</label>
              <input
                id="ob-sleep-avg"
                type="number"
                step="0.5"
                min="1"
                max="20"
                className="form-input"
                aria-invalid={fieldError === 'avgSleepHours' || undefined}
                value={avgSleepHours}
                onChange={(e) => setAvgSleepHours(e.target.value)}
                placeholder="e.g. 7.5"
              />
            </div>
          </div>

          <fieldset className="form-group">
            <legend className="form-label">Preferred training days</legend>
            <div className="choice-chip-grid">
              {WEEKDAYS.map((day) => {
                const selected = preferredTrainingDays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    className={`choice-chip ${selected ? 'choice-chip-selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() =>
                      toggleArrayValue(preferredTrainingDays, day, setPreferredTrainingDays)
                    }
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <fieldset className="form-group">
            <legend className="form-label">Current training availability</legend>
            <div className="choice-chip-grid">
              {TRAINING_AVAILABILITIES.map((avail) => (
                <button
                  key={avail}
                  type="button"
                  className={`choice-chip ${trainingAvailability === avail ? 'choice-chip-selected' : ''}`}
                  aria-pressed={trainingAvailability === avail}
                  onClick={() =>
                    setTrainingAvailability(trainingAvailability === avail ? '' : avail)
                  }
                >
                  {avail}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="ob-limitation" className="form-label">
              Voluntary workload limitation note (Optional)
            </label>
            <textarea
              id="ob-limitation"
              rows={2}
              className="form-input"
              maxLength={400}
              value={trainingLimitationNote}
              onChange={(e) => setTrainingLimitationNote(e.target.value)}
              placeholder="Optional · Note practical session adjustments only (no medical history needed)."
            />
            <div className="form-hint">
              Stored privately in your profile. ELEVN does not collect medical histories or generate medical advice.
            </div>
          </div>
        </section>
      )}

      {currentStep === 6 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <section className="card" aria-label="Review Basic Athlete Profile">
            <div className="card-header">
              <h2 className="card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <ProfileIcon size={14} /> 1. Basic Athlete Profile
              </h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCurrentStep(1)}>
                Edit
              </button>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Name</span>
              <span className="onboarding-review-value">{name}</span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Date of Birth / Age</span>
              <span className="onboarding-review-value">
                {dateOfBirth} {derivedAge !== null ? `(${derivedAge} yrs)` : ''}
              </span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Location</span>
              <span className="onboarding-review-value">
                {[city, country].filter(Boolean).join(', ') || '—'}
              </span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Height / Weight</span>
              <span className="onboarding-review-value">
                {heightCm ? `${heightCm} cm` : '—'} · {weightKg ? `${weightKg} kg` : '—'}
              </span>
            </div>
          </section>

          <section className="card" aria-label="Review Sport and Cricket Profile">
            <div className="card-header">
              <h2 className="card-title">2. Sport &amp; Cricket Profile</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCurrentStep(2)}>
                Edit
              </button>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Primary Sport &amp; Role</span>
              <span className="onboarding-review-value">{primarySport} · {playingRole}</span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Batting / Bowling</span>
              <span className="onboarding-review-value">
                {BATTING_STYLE_LABELS[battingStyle as keyof typeof BATTING_STYLE_LABELS] ?? battingStyle}
                {bowlingStyle ? ` · ${bowlingStyle}` : ' · No primary bowling'}
              </span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Batting Order</span>
              <span className="onboarding-review-value">{preferredBattingPosition || 'Flexible / Not set'}</span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Primary Formats</span>
              <span className="onboarding-review-value">
                {primaryFormats.map(formatMatchFormatLabel).join(', ')}
              </span>
            </div>
          </section>

          <section className="card" aria-label="Review Athletic Level and Objectives">
            <div className="card-header">
              <h2 className="card-title">3 &amp; 4. Athletic Level &amp; Objectives</h2>
              <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCurrentStep(3)}>
                  Edit Level
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCurrentStep(4)}>
                  Edit Goals
                </button>
              </div>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Playing Level (Self-reported)</span>
              <span className="onboarding-review-value">
                {experienceLevel}
                {yearsExperience ? ` · ${yearsExperience} yrs` : ''}
                {teamOrAcademy ? ` · ${teamOrAcademy}` : ''}
              </span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Training Environment</span>
              <span className="onboarding-review-value">{trainingEnvironment}</span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Development Priorities</span>
              <span className="onboarding-review-value">
                {developmentPriorities.map(formatPriorityLabel).join(', ')}
              </span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Primary Goal</span>
              <span className="onboarding-review-value">
                {primaryGoalTitle}
                {primaryGoalTargetDate ? ` (Target: ${primaryGoalTargetDate})` : ''}
              </span>
            </div>
            {primaryGoalSummary && (
              <div className="onboarding-review-row">
                <span className="onboarding-review-label">Goal Notes</span>
                <span className="onboarding-review-value">{primaryGoalSummary}</span>
              </div>
            )}
          </section>

          <section className="card" aria-label="Review Training and Recovery Context">
            <div className="card-header">
              <h2 className="card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                <DashboardIcon size={14} /> 5. Training &amp; Recovery Context
              </h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCurrentStep(5)}>
                Edit
              </button>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Weekly Training Frequency</span>
              <span className="onboarding-review-value">
                Cricket: {cricketSessionsPerWeek || '—'} / wk · Physical: {physicalSessionsPerWeek || '—'} / wk
              </span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Sleep &amp; Availability</span>
              <span className="onboarding-review-value">
                {avgSleepHours ? `${avgSleepHours} hrs sleep` : 'Sleep not specified'}
                {trainingAvailability ? ` · ${trainingAvailability}` : ''}
              </span>
            </div>
            <div className="onboarding-review-row">
              <span className="onboarding-review-label">Preferred Training Days</span>
              <span className="onboarding-review-value">
                {preferredTrainingDays.length > 0 ? preferredTrainingDays.join(', ') : 'Not specified'}
              </span>
            </div>
            {trainingLimitationNote && (
              <div className="onboarding-review-row">
                <span className="onboarding-review-label">Workload Note</span>
                <span className="onboarding-review-value">{trainingLimitationNote}</span>
              </div>
            )}
          </section>
        </div>
      )}

      <OfflineFormNotice isOnline={isOnline} itemLabel="onboarding progress" />

      {/* Navigation Footer */}
      <div className="form-actions" style={{ justifyContent: 'space-between' }}>
        <div>
          {currentStep > 1 && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={saving}
              onClick={() => {
                setError('');
                setFieldError(null);
                setCurrentStep((s) => Math.max(1, s - 1));
              }}
            >
              Back
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
          {currentStep < 6 ? (
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={saving}
              aria-busy={saving}
              onClick={() => void persistStepAndAdvance(currentStep + 1)}
            >
              {saving ? 'Saving...' : currentStep === 5 ? 'Save & Review Summary' : 'Save & Continue'}{' '}
              <ArrowRightIcon size={15} />
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={saving}
              aria-busy={saving}
              onClick={() => void handleComplete()}
            >
              <CheckIcon size={15} />{' '}
              {saving ? 'Completing Setup...' : 'Complete Setup & Open Dashboard'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
