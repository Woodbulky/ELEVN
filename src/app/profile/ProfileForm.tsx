'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { updateAthleteProfile } from '@/actions/profile';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import {
  BATTING_POSITIONS,
  BATTING_STYLES,
  BATTING_STYLE_LABELS,
  BOWLING_STYLES,
  DEVELOPMENT_PRIORITIES,
  EXPERIENCE_LEVELS,
  ONBOARDING_FORMATS,
  PLAYING_ROLES,
  PRIMARY_SPORTS,
  TRAINING_AVAILABILITIES,
  TRAINING_ENVIRONMENTS,
  WEEKDAYS,
} from '@/types';
import type { Athlete } from '@/lib/db/schema';
import { CheckIcon } from '@/components/ui/Icons';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

function parseArrayField(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function ProfileForm({ athlete }: { athlete: Athlete | null }) {
  const [name, setName] = useState(athlete?.name ?? '');
  const [dob, setDob] = useState(athlete?.dateOfBirth ?? '');
  const [country, setCountry] = useState(athlete?.country ?? '');
  const [city, setCity] = useState(athlete?.city ?? '');
  const [primarySport, setPrimarySport] = useState(athlete?.primarySport ?? 'Cricket');
  const [role, setRole] = useState(athlete?.playingRole ?? '');
  const [batStyle, setBatStyle] = useState(athlete?.battingStyle ?? '');
  const [bowlStyle, setBowlStyle] = useState(athlete?.bowlingStyle ?? '');
  const [batPosition, setBatPosition] = useState(athlete?.preferredBattingPosition ?? '');
  const [primaryFormats, setPrimaryFormats] = useState<string[]>(() =>
    parseArrayField(athlete?.primaryFormatsJson)
  );
  const [height, setHeight] = useState(athlete?.heightCm != null ? String(athlete.heightCm) : '');
  const [weight, setWeight] = useState(athlete?.weightKg != null ? String(athlete.weightKg) : '');
  const [exp, setExp] = useState(athlete?.experienceLevel ?? '');
  const [teamOrAcademy, setTeamOrAcademy] = useState(athlete?.teamOrAcademy ?? '');
  const [yearsExperience, setYearsExperience] = useState(
    athlete?.yearsExperience != null ? String(athlete.yearsExperience) : ''
  );
  const [trainingEnvironment, setTrainingEnvironment] = useState(athlete?.trainingEnvironment ?? '');
  const [developmentPriorities, setDevelopmentPriorities] = useState<string[]>(() =>
    parseArrayField(athlete?.developmentPrioritiesJson)
  );
  const [cricketSessionsPerWeek, setCricketSessionsPerWeek] = useState(
    athlete?.cricketSessionsPerWeek != null ? String(athlete.cricketSessionsPerWeek) : ''
  );
  const [physicalSessionsPerWeek, setPhysicalSessionsPerWeek] = useState(
    athlete?.physicalSessionsPerWeek != null ? String(athlete.physicalSessionsPerWeek) : ''
  );
  const [avgSleepHours, setAvgSleepHours] = useState(
    athlete?.avgSleepHours != null ? String(athlete.avgSleepHours) : ''
  );
  const [preferredTrainingDays, setPreferredTrainingDays] = useState<string[]>(() =>
    parseArrayField(athlete?.preferredTrainingDaysJson)
  );
  const [trainingAvailability, setTrainingAvailability] = useState(athlete?.trainingAvailability ?? '');
  const [trainingLimitationNote, setTrainingLimitationNote] = useState(
    athlete?.trainingLimitationNote ?? ''
  );

  const buildSnapshot = (vals: {
    name: string;
    dob: string;
    country: string;
    city: string;
    primarySport: string;
    role: string;
    batStyle: string;
    bowlStyle: string;
    batPosition: string;
    primaryFormats: string[];
    height: string;
    weight: string;
    exp: string;
    teamOrAcademy: string;
    yearsExperience: string;
    trainingEnvironment: string;
    developmentPriorities: string[];
    cricketSessionsPerWeek: string;
    physicalSessionsPerWeek: string;
    avgSleepHours: string;
    preferredTrainingDays: string[];
    trainingAvailability: string;
    trainingLimitationNote: string;
  }) => JSON.stringify(vals);

  const currentSnapshot = buildSnapshot({
    name,
    dob,
    country,
    city,
    primarySport,
    role,
    batStyle,
    bowlStyle,
    batPosition,
    primaryFormats,
    height,
    weight,
    exp,
    teamOrAcademy,
    yearsExperience,
    trainingEnvironment,
    developmentPriorities,
    cricketSessionsPerWeek,
    physicalSessionsPerWeek,
    avgSleepHours,
    preferredTrainingDays,
    trainingAvailability,
    trainingLimitationNote,
  });

  const [savedSnapshot, setSavedSnapshot] = useState(currentSnapshot);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string | undefined>(athlete?.updatedAt ?? undefined);
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const inFlightRef = useRef(false);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isOnline = useOnlineStatus();

  const isDirty = currentSnapshot !== savedSnapshot;
  const { markSavedAndBypass } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved athlete profile changes. Leaving now will discard them.',
  });

  useEffect(() => {
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    };
  }, []);

  function toggleValue(list: string[], val: string, setter: (next: string[]) => void) {
    setter(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
  }

  async function handleSave() {
    if (inFlightRef.current) return;
    setError('');
    if (checkBrowserOfflineNow()) {
      setError('You are offline — profile changes were NOT saved. Your entries remain intact; reconnect before saving.');
      return;
    }
    if (!name.trim()) {
      setError('Athlete name is required.');
      return;
    }
    const parsedHeight = height.trim() !== '' ? Number(height) : null;
    if (parsedHeight !== null && (!Number.isFinite(parsedHeight) || parsedHeight < 50 || parsedHeight > 260)) {
      setError('Height must be between 50 and 260 cm.');
      return;
    }
    const parsedWeight = weight.trim() !== '' ? Number(weight) : null;
    if (parsedWeight !== null && (!Number.isFinite(parsedWeight) || parsedWeight < 20 || parsedWeight > 250)) {
      setError('Weight must be between 20 and 250 kg.');
      return;
    }
    if (dob) {
      const todayIso = new Date().toISOString().split('T')[0];
      const birthYear = Number(dob.slice(0, 4));
      const curYear = new Date().getUTCFullYear();
      if (dob > todayIso || !Number.isFinite(birthYear) || curYear - birthYear < 5 || curYear - birthYear > 120) {
        setError('Date of birth cannot be in the future and must reflect a realistic age (5–120).');
        return;
      }
    }
    const parsedYears = yearsExperience.trim() !== '' ? Number(yearsExperience) : null;
    if (parsedYears !== null && (!Number.isFinite(parsedYears) || parsedYears < 0 || parsedYears > 80)) {
      setError('Years of experience must be between 0 and 80.');
      return;
    }
    const parsedCricketFreq = cricketSessionsPerWeek.trim() !== '' ? Number(cricketSessionsPerWeek) : null;
    if (parsedCricketFreq !== null && (!Number.isInteger(parsedCricketFreq) || parsedCricketFreq < 0 || parsedCricketFreq > 21)) {
      setError('Cricket training sessions per week must be between 0 and 21.');
      return;
    }
    const parsedPhysicalFreq = physicalSessionsPerWeek.trim() !== '' ? Number(physicalSessionsPerWeek) : null;
    if (parsedPhysicalFreq !== null && (!Number.isInteger(parsedPhysicalFreq) || parsedPhysicalFreq < 0 || parsedPhysicalFreq > 21)) {
      setError('Physical training sessions per week must be between 0 and 21.');
      return;
    }
    const parsedSleep = avgSleepHours.trim() !== '' ? Number(avgSleepHours) : null;
    if (parsedSleep !== null && (!Number.isFinite(parsedSleep) || parsedSleep < 1 || parsedSleep > 20)) {
      setError('Average sleep hours must be between 1 and 20.');
      return;
    }

    inFlightRef.current = true;
    setLoading(true);
    try {
      const res = await updateAthleteProfile({
        name: name.trim(),
        dateOfBirth: dob || null,
        country: country.trim() || null,
        city: city.trim() || null,
        primarySport: primarySport || 'Cricket',
        playingRole: role || null,
        battingStyle: batStyle || null,
        bowlingStyle: bowlStyle || null,
        preferredBattingPosition: batPosition || null,
        primaryFormats,
        heightCm: parsedHeight,
        weightKg: parsedWeight,
        experienceLevel: exp || null,
        teamOrAcademy: teamOrAcademy.trim() || null,
        yearsExperience: parsedYears,
        trainingEnvironment: trainingEnvironment || null,
        developmentPriorities,
        cricketSessionsPerWeek: parsedCricketFreq,
        physicalSessionsPerWeek: parsedPhysicalFreq,
        avgSleepHours: parsedSleep,
        preferredTrainingDays,
        trainingAvailability: trainingAvailability || null,
        trainingLimitationNote: trainingLimitationNote.trim() || null,
        expectedUpdatedAt,
      });
      if (res.success) {
        markSavedAndBypass();
        setSavedSnapshot(
          buildSnapshot({
            name: name.trim(),
            dob,
            country,
            city,
            primarySport,
            role,
            batStyle,
            bowlStyle,
            batPosition,
            primaryFormats,
            height,
            weight,
            exp,
            teamOrAcademy,
            yearsExperience,
            trainingEnvironment,
            developmentPriorities,
            cricketSessionsPerWeek,
            physicalSessionsPerWeek,
            avgSleepHours,
            preferredTrainingDays,
            trainingAvailability,
            trainingLimitationNote,
          })
        );
        setExpectedUpdatedAt(res.data?.updatedAt ?? undefined);
        setSaved(true);
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setSaved(false), 2000);
      } else {
        setError(formatActionFailure(res, 'Failed to update profile.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Unable to save profile right now. Your inputs are preserved.'));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  return (
    <>
      {athlete && athlete.onboardingStatus !== 'completed' && athlete.dataClass === 'REAL' && (
        <div
          className="card"
          style={{
            marginBottom: 'var(--space-5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-3)',
            flexWrap: 'wrap',
            borderColor: 'var(--border-default)',
          }}
        >
          <div>
            <div className="telemetry-label" style={{ marginBottom: '2px' }}>Guided Setup Available</div>
            <p className="text-sm text-secondary">
              Prefer step-by-step setup? Resume the guided athlete onboarding flow without losing existing entries.
            </p>
          </div>
          <Link href="/onboarding" className="btn btn-secondary btn-sm">
            Continue Setup Wizard →
          </Link>
        </div>
      )}

      {error && (
        <div style={{ marginBottom: 'var(--space-4)' }}>
          <StatusAlertBanner
            tone="danger"
            message={error}
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleSave()} disabled={loading}>
                Retry
              </button>
            }
          />
        </div>
      )}
      {saved && (
        <div
          role="status"
          aria-live="polite"
          className="toast"
          style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}
        >
          <span className="text-success" style={{ display: 'inline-flex' }}><CheckIcon size={16} /></span>
          <span className="text-success font-semibold">Profile updated.</span>
        </div>
      )}

      <section className="form-section" aria-labelledby="prof-personal-heading">
        <h2 id="prof-personal-heading" className="form-section-title">Personal info</h2>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="prof-name" className="form-label form-label-required">Name</label>
            <input
              id="prof-name"
              className="form-input"
              required
              aria-required="true"
              aria-invalid={Boolean(error && !name.trim()) || undefined}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label htmlFor="prof-dob" className="form-label">Date of birth</label>
            <input id="prof-dob" type="date" className="form-input" value={dob} onChange={(e) => setDob(e.target.value)} />
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="prof-country" className="form-label">Country</label>
            <input id="prof-country" className="form-input" placeholder="e.g. India" value={country} onChange={(e) => setCountry(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="prof-city" className="form-label">City</label>
            <input id="prof-city" className="form-input" placeholder="e.g. Pune" value={city} onChange={(e) => setCity(e.target.value)} />
          </div>
        </div>
        <div className="form-row" style={{ marginBottom: 0 }}>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="prof-height" className="form-label">Height (cm)</label>
            <input id="prof-height" type="number" min="50" max="260" className="form-input" placeholder="e.g. 175" value={height} onChange={(e) => setHeight(e.target.value)} />
            <div className="form-hint">Centimeters (50–260 cm)</div>
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label htmlFor="prof-weight" className="form-label">Weight (kg)</label>
            <input id="prof-weight" type="number" min="20" max="250" className="form-input" placeholder="e.g. 70" value={weight} onChange={(e) => setWeight(e.target.value)} />
            <div className="form-hint">Kilograms (20–250 kg)</div>
          </div>
        </div>
      </section>

      <section className="form-section" aria-labelledby="prof-playing-heading">
        <h2 id="prof-playing-heading" className="form-section-title">Sport &amp; playing details</h2>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="prof-sport" className="form-label">Primary sport</label>
            <select id="prof-sport" className="form-input" value={primarySport} onChange={(e) => setPrimarySport(e.target.value)}>
              {PRIMARY_SPORTS.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="prof-role" className="form-label">Playing role</label>
            <select id="prof-role" className="form-input" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">Select...</option>
              {PLAYING_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="prof-bat" className="form-label">Batting style</label>
            <select id="prof-bat" className="form-input" value={batStyle} onChange={(e) => setBatStyle(e.target.value)}>
              <option value="">Select...</option>
              {BATTING_STYLES.map((s) => <option key={s} value={s}>{BATTING_STYLE_LABELS[s]}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="prof-bowl" className="form-label">Bowling style</label>
            <select id="prof-bowl" className="form-input" value={bowlStyle} onChange={(e) => setBowlStyle(e.target.value)}>
              <option value="">Select...</option>
              {BOWLING_STYLES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="prof-bat-pos" className="form-label">Preferred batting position</label>
            <select id="prof-bat-pos" className="form-input" value={batPosition} onChange={(e) => setBatPosition(e.target.value)}>
              <option value="">Select...</option>
              {BATTING_POSITIONS.map((pos) => <option key={pos} value={pos}>{pos}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="prof-exp" className="form-label">Playing level (self-reported)</label>
            <select id="prof-exp" className="form-input" value={exp} onChange={(e) => setExp(e.target.value)}>
              <option value="">Select...</option>
              {EXPERIENCE_LEVELS.map((eLevel) => <option key={eLevel} value={eLevel}>{eLevel}</option>)}
            </select>
          </div>
        </div>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="prof-team" className="form-label">Team or academy</label>
            <input id="prof-team" className="form-input" value={teamOrAcademy} onChange={(e) => setTeamOrAcademy(e.target.value)} placeholder="Optional" />
          </div>
          <div className="form-group">
            <label htmlFor="prof-years" className="form-label">Years of experience</label>
            <input id="prof-years" type="number" step="0.5" min="0" max="80" className="form-input" value={yearsExperience} onChange={(e) => setYearsExperience(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="prof-env" className="form-label">Training environment</label>
            <select id="prof-env" className="form-input" value={trainingEnvironment} onChange={(e) => setTrainingEnvironment(e.target.value)}>
              <option value="">Select...</option>
              {TRAINING_ENVIRONMENTS.map((env) => <option key={env} value={env}>{env}</option>)}
            </select>
          </div>
        </div>
        <fieldset className="form-group" style={{ marginBottom: 0 }}>
          <legend className="form-label">Primary cricket formats</legend>
          <div className="choice-chip-grid">
            {ONBOARDING_FORMATS.map((fmt) => {
              const selected = primaryFormats.includes(fmt.value);
              return (
                <button
                  key={fmt.value}
                  type="button"
                  className={`choice-chip ${selected ? 'choice-chip-selected' : ''}`}
                  aria-pressed={selected}
                  onClick={() => toggleValue(primaryFormats, fmt.value, setPrimaryFormats)}
                >
                  {fmt.label}
                </button>
              );
            })}
          </div>
        </fieldset>
      </section>

      <section className="form-section" aria-labelledby="prof-context-heading">
        <h2 id="prof-context-heading" className="form-section-title">Objectives &amp; training context</h2>
        <fieldset className="form-group">
          <legend className="form-label">Development priorities</legend>
          <div className="choice-chip-grid">
            {DEVELOPMENT_PRIORITIES.map((priority) => {
              const selected = developmentPriorities.includes(priority.value);
              return (
                <button
                  key={priority.value}
                  type="button"
                  className={`choice-chip ${selected ? 'choice-chip-selected' : ''}`}
                  aria-pressed={selected}
                  onClick={() => toggleValue(developmentPriorities, priority.value, setDevelopmentPriorities)}
                >
                  {priority.label}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="form-row">
          <div className="form-group">
            <label htmlFor="prof-cricket-freq" className="form-label">Cricket sessions / week</label>
            <input id="prof-cricket-freq" type="number" min="0" max="21" className="form-input" value={cricketSessionsPerWeek} onChange={(e) => setCricketSessionsPerWeek(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="prof-phys-freq" className="form-label">Physical sessions / week</label>
            <input id="prof-phys-freq" type="number" min="0" max="21" className="form-input" value={physicalSessionsPerWeek} onChange={(e) => setPhysicalSessionsPerWeek(e.target.value)} />
          </div>
          <div className="form-group">
            <label htmlFor="prof-sleep-avg" className="form-label">Average sleep (hrs)</label>
            <input id="prof-sleep-avg" type="number" step="0.5" min="1" max="20" className="form-input" value={avgSleepHours} onChange={(e) => setAvgSleepHours(e.target.value)} />
          </div>
        </div>
        <div className="form-row">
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
                    onClick={() => toggleValue(preferredTrainingDays, day, setPreferredTrainingDays)}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div className="form-group">
            <label htmlFor="prof-avail" className="form-label">Training availability</label>
            <select id="prof-avail" className="form-input" value={trainingAvailability} onChange={(e) => setTrainingAvailability(e.target.value)}>
              <option value="">Select...</option>
              {TRAINING_AVAILABILITIES.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>
        </div>
        <div className="form-group" style={{ marginBottom: 0 }}>
          <label htmlFor="prof-limitation" className="form-label">Voluntary workload limitation note (optional)</label>
          <textarea
            id="prof-limitation"
            rows={2}
            className="form-input"
            maxLength={400}
            value={trainingLimitationNote}
            onChange={(e) => setTrainingLimitationNote(e.target.value)}
            placeholder="Optional non-medical workload notes..."
          />
        </div>
      </section>

      <OfflineFormNotice isOnline={isOnline} itemLabel="profile update" />

      <div className="form-actions">
        <button type="button" className="btn btn-primary btn-lg" onClick={handleSave} disabled={loading} aria-busy={loading}>
          {loading ? 'Saving...' : 'Save Profile'}
        </button>
      </div>
    </>
  );
}
