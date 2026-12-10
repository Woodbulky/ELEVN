'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createMatch, updateMatch } from '@/actions/matches';
import type { MatchDetail } from '@/actions/matches';
import { oversToBalls } from '@/engines/cricket-metrics';
import { formatActionFailure, getSafeUiErrorMessage } from '@/lib/errors/client-fetch';
import { getReturnLabel, sanitizeReturnPath, withReturnTo } from '@/lib/navigation/safe-return';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { Breadcrumbs } from '@/components/ui/Breadcrumbs';
import { MATCH_FORMATS, DISMISSAL_TYPES, BALL_TYPES, PITCH_TYPES, MATCH_RESULTS, CUSTOM_OVERS_FORMATS, MATCH_ENVIRONMENTS, getValidResultsForFormat, getNormalizedPitchType } from '@/types';
import type { MatchFormat, MatchResult } from '@/types';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { checkBrowserOfflineNow, useOnlineStatus } from '@/components/pwa/PwaProvider';
import { OfflineFormNotice } from '@/components/pwa/OfflineFormNotice';

interface Props {
  /** When provided, the form is in "edit" mode for this existing match */
  existing?: MatchDetail;
  returnTo?: string;
}

export default function MatchForm({ existing, returnTo }: Props) {
  const router = useRouter();
  const isEdit = Boolean(existing);
  const inFlightRef = useRef(false);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isOnline = useOnlineStatus();

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
    };
  }, []);

  const m = existing?.match;
  const b = existing?.batting;
  const bw = existing?.bowling;
  const f = existing?.fielding;

  const cancelHref = sanitizeReturnPath(returnTo, isEdit && m?.id ? `/matches/${m.id}` : '/matches');
  const returnLabel = getReturnLabel(cancelHref, isEdit ? 'Match' : 'Matches');

  const [defaultDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [activeTab, setActiveTab] = useState<'match' | 'batting' | 'bowling' | 'fielding' | 'experience'>('match');
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});

  // Match info — pre-filled from existing if editing
  const [date, setDate] = useState(m?.date ?? defaultDate);
  const [opponent, setOpponent] = useState(m?.opponent ?? '');
  const [format, setFormat] = useState(m?.format ?? 'T20');
  const [venue, setVenue] = useState(m?.venue ?? '');
  const [matchType] = useState(m?.matchType ?? '');
  const [result, setResult] = useState(m?.result ?? '');
  const [ownTeamName, setOwnTeamName] = useState(m?.ownTeamName ?? '');
  const [ballType, setBallType] = useState(m?.ballType ?? '');
  const [customBallType, setCustomBallType] = useState(m?.customBallType ?? '');
  const [pitchType, setPitchType] = useState(getNormalizedPitchType(m?.pitchType));
  const [matchEnvironment, setMatchEnvironment] = useState(m?.matchEnvironment ?? '');
  const [matchOvers, setMatchOvers] = useState<number | null>(m?.matchOvers ?? 20);
  const [notes, setNotes] = useState(m?.notes ?? '');

  // Batting — pre-filled
  const [runs, setRuns] = useState(b?.runs ?? 0);
  const [balls, setBalls] = useState(b?.balls ?? 0);
  const [fours, setFours] = useState(b?.fours ?? 0);
  const [sixes, setSixes] = useState(b?.sixes ?? 0);
  const [battingPosition, setBattingPosition] = useState<number>(b?.battingPosition ?? 0);
  const [dismissal, setDismissal] = useState(b?.dismissal ?? 'Not Out');

  // Bowling — pre-filled
  const [oversInput, setOversInput] = useState<string>(bw?.overs != null ? String(bw.overs) : '0');
  const [runsConceded, setRunsConceded] = useState(bw?.runsConceded ?? 0);
  const [wickets, setWickets] = useState(bw?.wickets ?? 0);
  const [maidens, setMaidens] = useState(bw?.maidens ?? 0);
  const [wides, setWides] = useState(bw?.wides ?? 0);
  const [noBalls, setNoBalls] = useState(bw?.noBalls ?? 0);

  // Fielding — pre-filled
  const [catches, setCatches] = useState(f?.catches ?? 0);
  const [runOuts, setRunOuts] = useState(f?.runOuts ?? 0);
  const [stumpings, setStumpings] = useState(f?.stumpings ?? 0);
  const [fieldingErrors, setFieldingErrors] = useState(f?.errors ?? 0);

  // Experience — optional self-ratings. Untouched ratings stay unrated (null)
  // rather than silently saving a mid-scale value (AUD-02).
  const [energy, setEnergy] = useState<number | null>(m?.energyRating ?? null);
  const [fatigue, setFatigue] = useState<number | null>(m?.fatigueRating ?? null);
  const [confidence, setConfidence] = useState<number | null>(m?.confidenceRating ?? null);
  const [matchIntensity, setMatchIntensity] = useState<number | null>(m?.matchIntensity ?? null);

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        date: m?.date ?? defaultDate,
        opponent: m?.opponent ?? '',
        format: m?.format ?? 'T20',
        venue: m?.venue ?? '',
        result: m?.result ?? '',
        ownTeamName: m?.ownTeamName ?? '',
        ballType: m?.ballType ?? '',
        customBallType: m?.customBallType ?? '',
        pitchType: getNormalizedPitchType(m?.pitchType),
        matchEnvironment: m?.matchEnvironment ?? '',
        matchOvers: m?.matchOvers ?? 20,
        notes: m?.notes ?? '',
        runs: b?.runs ?? 0,
        balls: b?.balls ?? 0,
        fours: b?.fours ?? 0,
        sixes: b?.sixes ?? 0,
        battingPosition: b?.battingPosition ?? 0,
        dismissal: b?.dismissal ?? 'Not Out',
        oversInput: bw?.overs != null ? String(bw.overs) : '0',
        runsConceded: bw?.runsConceded ?? 0,
        wickets: bw?.wickets ?? 0,
        maidens: bw?.maidens ?? 0,
        wides: bw?.wides ?? 0,
        noBalls: bw?.noBalls ?? 0,
        catches: f?.catches ?? 0,
        runOuts: f?.runOuts ?? 0,
        stumpings: f?.stumpings ?? 0,
        fieldingErrors: f?.errors ?? 0,
        energy: m?.energyRating ?? null,
        fatigue: m?.fatigueRating ?? null,
        confidence: m?.confidenceRating ?? null,
        matchIntensity: m?.matchIntensity ?? null,
      }),
    [m, b, bw, f, defaultDate]
  );

  const currentSnapshot = JSON.stringify({
    date,
    opponent,
    format,
    venue,
    result,
    ownTeamName,
    ballType,
    customBallType,
    pitchType,
    matchEnvironment,
    matchOvers,
    notes,
    runs,
    balls,
    fours,
    sixes,
    battingPosition,
    dismissal,
    oversInput,
    runsConceded,
    wickets,
    maidens,
    wides,
    noBalls,
    catches,
    runOuts,
    stumpings,
    fieldingErrors,
    energy,
    fatigue,
    confidence,
    matchIntensity,
  });

  const isDirty = !saved && currentSnapshot !== initialSnapshot;
  const { markSavedAndBypass, guardedNavigate } = useUnsavedChangesGuard({
    isDirty,
    message: 'You have unsaved match edits. Leaving now will discard your changes.',
  });

  const parsedOvers = oversInput.trim() === '' ? 0 : Number(oversInput);
  const oversBallsPreview = Number.isFinite(parsedOvers) && parsedOvers > 0 ? oversToBalls(parsedOvers) : 0;
  const strikeRate = balls > 0 ? ((runs / balls) * 100).toFixed(1) : '—';
  const economy = oversBallsPreview > 0 ? (runsConceded / (oversBallsPreview / 6)).toFixed(2) : '—';

  function isValidCricketOversString(raw: string): { valid: boolean; value: number } {
    const trimmed = raw.trim();
    if (!trimmed) return { valid: true, value: 0 };
    if (!/^\d+(\.\d)?$/.test(trimmed)) return { valid: false, value: 0 };
    const [, decStr] = trimmed.split('.');
    if (decStr && Number(decStr) > 5) return { valid: false, value: 0 };
    const num = Number(trimmed);
    return Number.isFinite(num) && num >= 0 && num <= 200
      ? { valid: true, value: num }
      : { valid: false, value: 0 };
  }

  async function handleSubmit() {
    const errors: Record<string, string> = {};
    if (!date) errors.date = 'Required';
    if (!venue.trim()) errors.venue = 'Required';
    if (!ownTeamName.trim()) errors.ownTeamName = 'Required';
    if (!opponent.trim()) errors.opponent = 'Required';
    if (!format) errors.format = 'Select a format';
    if (!ballType) errors.ballType = 'Select ball type';
    if (ballType === 'OTHER' && !customBallType.trim()) errors.customBallType = 'Required';
    if (!pitchType) errors.pitchType = 'Select pitch type';
    if (!matchEnvironment) errors.matchEnvironment = 'Select match environment';
    if (!result) errors.result = 'Select result';
    if (CUSTOM_OVERS_FORMATS.includes(format as MatchFormat)) {
      if (!matchOvers || matchOvers < 1) errors.matchOvers = 'Required';
      else if (matchOvers > 100) errors.matchOvers = 'Max 100 overs';
      else if (!Number.isInteger(matchOvers)) errors.matchOvers = 'Whole number required';
    }
    if (runs < 0) errors.runs = 'Cannot be negative';
    if (balls < 0) errors.balls = 'Cannot be negative';
    if (fours * 4 + sixes * 6 > runs) {
      errors.runs = 'Boundary runs exceed total runs';
    }
    if (balls === 0 && ['Bowled', 'Caught', 'LBW', 'Stumped', 'Hit Wicket'].includes(dismissal)) {
      errors.balls = `${dismissal} dismissal requires at least 1 ball faced`;
    }
    const oversCheck = isValidCricketOversString(oversInput);
    if (!oversCheck.valid) {
      errors.overs = 'Invalid cricket overs (balls must be .0 to .5)';
    }
    if (wickets < 0 || wickets > 10) errors.wickets = 'Must be 0–10';
    if (catches + runOuts + stumpings > 10) errors.fielding = 'Combined dismissals cannot exceed 10';

    setValidationErrors(errors);
    if (Object.keys(errors).length > 0) {
      if (errors.runs || errors.balls) setActiveTab('batting');
      else if (errors.overs || errors.wickets) setActiveTab('bowling');
      else if (errors.fielding) setActiveTab('fielding');
      else setActiveTab('match');
      return;
    }
    if (inFlightRef.current) return;
    if (checkBrowserOfflineNow()) {
      setError('You are offline — match record was NOT saved. Your entered data is preserved; reconnect before saving.');
      return;
    }

    inFlightRef.current = true;
    setLoading(true);
    setError('');
    try {
      const effectiveOvers = format === 'T20' ? 20 : format === 'ODI' ? 50 : format === 'TEST' ? null : matchOvers;
      const validOvers = oversCheck.value;
      const hasBattingData =
        runs > 0 ||
        balls > 0 ||
        fours > 0 ||
        sixes > 0 ||
        dismissal !== 'Not Out' ||
        Boolean(existing?.batting);
      const hasBowlingData = validOvers > 0 || Boolean(existing?.bowling);
      const hasFieldingData =
        catches > 0 || runOuts > 0 || stumpings > 0 || fieldingErrors > 0 || Boolean(existing?.fielding);

      const payload = {
        date,
        ownTeamName: ownTeamName.trim(),
        opponent: opponent.trim(),
        format,
        matchEnvironment: matchEnvironment || undefined,
        venue: venue.trim(),
        matchType: matchType || undefined,
        result: result || undefined,
        ballType: ballType || undefined,
        customBallType: ballType === 'OTHER' ? customBallType.trim() : undefined,
        pitchType: pitchType || undefined,
        matchOvers: effectiveOvers ?? undefined,
        notes: notes.trim() || undefined,
        energyRating: energy,
        fatigueRating: fatigue,
        confidenceRating: confidence,
        matchIntensity,
        expectedUpdatedAt: isEdit ? existing?.match.updatedAt ?? undefined : undefined,
        batting: hasBattingData ? {
          runs, balls, fours, sixes,
          battingPosition: battingPosition || undefined,
          dismissal,
        } : undefined,
        bowling: hasBowlingData ? {
          overs: validOvers, runsConceded, wickets, maidens, wides, noBalls,
        } : undefined,
        fielding: hasFieldingData ? {
          catches, runOuts, stumpings, errors: fieldingErrors,
        } : undefined,
      };

      const res = isEdit
        ? await updateMatch(existing!.match.id, payload)
        : await createMatch(payload);

      if (res.success) {
        markSavedAndBypass();
        const postSaveHref = isEdit
          ? cancelHref
          : withReturnTo(
              `/matches/${res.data.match.id}`,
              returnTo && returnTo !== '/matches' ? returnTo : undefined
            );
        if (isEdit) {
          setSaved(true);
          if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
          redirectTimerRef.current = setTimeout(() => {
            router.push(postSaveHref);
            router.refresh();
          }, 900);
        } else {
          router.push(postSaveHref);
        }
      } else {
        setError(formatActionFailure(res, 'Unable to save match record. Please check your entries.'));
      }
    } catch (err) {
      setError(getSafeUiErrorMessage(err, 'Network or server error while saving match. Your entered data was preserved.'));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }

  const tabs = [
    { id: 'match' as const, label: 'Match details' },
    { id: 'batting' as const, label: 'Batting' },
    { id: 'bowling' as const, label: 'Bowling' },
    { id: 'fielding' as const, label: 'Fielding' },
    { id: 'experience' as const, label: 'Experience' },
  ];

  function handleTabKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex === null) return;
    e.preventDefault();
    const targetTab = tabs[nextIndex];
    setActiveTab(targetTab.id);
    const el = document.getElementById(`match-tab-${targetTab.id}`);
    el?.focus();
  }

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <Breadcrumbs
            items={[
              { label: returnLabel, href: cancelHref },
              { label: isEdit ? `Edit vs ${m?.opponent || 'Match'}` : 'Log match' },
            ]}
          />
          <h1 className="page-title">{isEdit ? 'Edit match' : 'Log match'}</h1>
          <p className="page-subtitle mono-num">
            {isEdit
              ? `vs ${m?.opponent ?? 'Unknown'} · ${m?.date ?? ''}`
              : 'Record the conditions, your scorecard and how the match felt.'}
          </p>
        </div>
      </div>

      {/* Success toast (edit mode only) */}
      {saved && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner tone="success" message="Match changes saved." />
        </div>
      )}

      {error && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <StatusAlertBanner
            tone="danger"
            message={error}
            action={
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleSubmit()}
                disabled={loading}
              >
                Retry Save
              </button>
            }
          />
        </div>
      )}

      {/* Tabs */}
      <div className="tabs" role="tablist" aria-label="Match record sections">
        {tabs.map((tab, idx) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`match-tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`match-panel-${tab.id}`}
            className={`tab ${activeTab === tab.id ? 'tab-active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(e) => handleTabKeyDown(e, idx)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── MATCH INFO ── */}
      {activeTab === 'match' && (
        <div id="match-panel-match" role="tabpanel" aria-labelledby="match-tab-match" className="match-info animate-fade-in">

          {/* Section A: Match Details */}
          <div className="mi-group">
            <h2 className="mi-group-title">
              <span aria-hidden="true" style={{ fontSize: 'var(--text-xs)', fontWeight: 500, color: 'var(--text-tertiary)', marginRight: 'var(--space-2)' }}>A</span>
              Match Details
            </h2>

            <div className="form-row">
              <div className="form-group">
                <label htmlFor="match-date" className="form-label form-label-required">Match date</label>
                <input
                  id="match-date"
                  type="date"
                  required
                  aria-required="true"
                  aria-invalid={Boolean(validationErrors.date) || undefined}
                  aria-describedby={validationErrors.date ? 'err-match-date' : undefined}
                  className="form-input"
                  value={date}
                  onChange={e => setDate(e.target.value)}
                />
                {validationErrors.date && <div id="err-match-date" role="alert" className="form-error">{validationErrors.date}</div>}
              </div>
              <div className="form-group">
                <label htmlFor="match-venue" className="form-label form-label-required">Venue</label>
                <input
                  id="match-venue"
                  required
                  aria-required="true"
                  aria-invalid={Boolean(validationErrors.venue) || undefined}
                  aria-describedby={validationErrors.venue ? 'err-match-venue' : undefined}
                  className="form-input"
                  placeholder="e.g. Wankhede Stadium"
                  value={venue}
                  onChange={e => setVenue(e.target.value)}
                />
                {validationErrors.venue && <div id="err-match-venue" role="alert" className="form-error">{validationErrors.venue}</div>}
              </div>
            </div>

            <div className="form-row">
              <div className="form-group">
                <label htmlFor="match-own-team" className="form-label form-label-required">Your team</label>
                <input
                  id="match-own-team"
                  required
                  aria-required="true"
                  aria-invalid={Boolean(validationErrors.ownTeamName) || undefined}
                  aria-describedby={validationErrors.ownTeamName ? 'err-match-own-team' : undefined}
                  className="form-input"
                  placeholder="e.g. VIT Pune"
                  value={ownTeamName}
                  onChange={e => setOwnTeamName(e.target.value)}
                />
                {validationErrors.ownTeamName && <div id="err-match-own-team" role="alert" className="form-error">{validationErrors.ownTeamName}</div>}
              </div>
              <div className="form-group">
                <label htmlFor="match-opponent" className="form-label form-label-required">Opponent</label>
                <input
                  id="match-opponent"
                  required
                  aria-required="true"
                  aria-invalid={Boolean(validationErrors.opponent) || undefined}
                  aria-describedby={validationErrors.opponent ? 'err-match-opponent' : undefined}
                  className="form-input"
                  placeholder="e.g. Mumbai XI"
                  value={opponent}
                  onChange={e => setOpponent(e.target.value)}
                />
                {validationErrors.opponent && <div id="err-match-opponent" role="alert" className="form-error">{validationErrors.opponent}</div>}
              </div>
            </div>

            <fieldset className="form-group" aria-describedby={validationErrors.result ? 'err-match-result' : undefined}>
              <legend className="form-label form-label-required">Result</legend>
              <div className="mi-chip-group" role="group" aria-label="Match result">
                {MATCH_RESULTS
                  .filter(r => getValidResultsForFormat(format).includes(r.value))
                  .map(r => (
                    <button
                      key={r.value}
                      type="button"
                      aria-pressed={result === r.value}
                      className={`mi-chip${result === r.value ? ' mi-chip-active' : ''}`}
                      onClick={() => setResult(r.value)}
                    >
                      {r.label}
                    </button>
                  ))}
              </div>
              {validationErrors.result && <div id="err-match-result" role="alert" className="form-error">{validationErrors.result}</div>}
            </fieldset>
          </div>

          {/* Section B: Match Conditions */}
          <div className="mi-group">
            <h2 className="mi-group-title">
              <span aria-hidden="true" style={{ fontSize: 'var(--text-xs)', fontWeight: 500, color: 'var(--text-tertiary)', marginRight: 'var(--space-2)' }}>B</span>
              Match Conditions
            </h2>

            <fieldset className="form-group" aria-describedby={validationErrors.format ? 'err-match-format' : undefined}>
              <legend className="form-label form-label-required">Format</legend>
              <div className="mi-format-selector" role="group" aria-label="Match format">
                {MATCH_FORMATS.map(f => (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={format === f.value}
                    className={`mi-format-option${format === f.value ? ' mi-format-active' : ''}`}
                    onClick={() => {
                      setFormat(f.value);
                      setMatchOvers(f.overs);
                      if (result && !getValidResultsForFormat(f.value).includes(result as MatchResult)) {
                        setResult('');
                      }
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              {validationErrors.format && <div id="err-match-format" role="alert" className="form-error" style={{ marginTop: 'var(--space-2)' }}>{validationErrors.format}</div>}

              {format === 'T20' && <div className="form-hint" style={{ marginTop: 'var(--space-2)' }}>T20 — automatically set to 20 overs</div>}
              {format === 'ODI' && <div className="form-hint" style={{ marginTop: 'var(--space-2)' }}>ODI — automatically set to 50 overs</div>}
              {format === 'TEST' && <div className="form-hint" style={{ marginTop: 'var(--space-2)' }}>Test Match — no overs limit</div>}
              {CUSTOM_OVERS_FORMATS.includes(format as MatchFormat) && (
                <div className="form-group" style={{ marginTop: 'var(--space-4)', maxWidth: '220px' }}>
                  <label htmlFor="match-overs" className="form-label form-label-required">Number of overs</label>
                  <input
                    id="match-overs"
                    type="number"
                    required
                    aria-required="true"
                    aria-invalid={Boolean(validationErrors.matchOvers) || undefined}
                    aria-describedby={validationErrors.matchOvers ? 'err-match-overs' : undefined}
                    className="form-input"
                    placeholder="e.g. 15"
                    min="1"
                    max="100"
                    step="1"
                    value={matchOvers ?? ''}
                    onChange={e => setMatchOvers(e.target.value ? Math.round(Number(e.target.value)) : null)}
                  />
                  {validationErrors.matchOvers && <div id="err-match-overs" role="alert" className="form-error">{validationErrors.matchOvers}</div>}
                </div>
              )}
            </fieldset>

            <div className="form-row">
              <fieldset className="form-group" aria-describedby={validationErrors.ballType ? 'err-match-ball' : undefined}>
                <legend className="form-label form-label-required">Ball type</legend>
                <div className="mi-chip-group" role="group" aria-label="Ball type">
                  {BALL_TYPES.map(b => (
                    <button
                      key={b.value}
                      type="button"
                      aria-pressed={ballType === b.value}
                      className={`mi-chip${ballType === b.value ? ' mi-chip-active' : ''}`}
                      onClick={() => { setBallType(b.value); if (b.value !== 'OTHER') setCustomBallType(''); }}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>
                {validationErrors.ballType && <div id="err-match-ball" role="alert" className="form-error">{validationErrors.ballType}</div>}
                {ballType === 'OTHER' && (
                  <div style={{ marginTop: 'var(--space-3)' }}>
                    <label htmlFor="match-custom-ball" className="sr-only">Specify custom ball type</label>
                    <input
                      id="match-custom-ball"
                      required
                      aria-required="true"
                      aria-invalid={Boolean(validationErrors.customBallType) || undefined}
                      aria-describedby={validationErrors.customBallType ? 'err-custom-ball' : undefined}
                      className="form-input"
                      placeholder="Specify ball type (e.g. Cosco)"
                      value={customBallType}
                      onChange={e => setCustomBallType(e.target.value)}
                    />
                    {validationErrors.customBallType && <div id="err-custom-ball" role="alert" className="form-error">{validationErrors.customBallType}</div>}
                  </div>
                )}
              </fieldset>
              <fieldset className="form-group" aria-describedby={validationErrors.matchEnvironment ? 'err-match-env' : undefined}>
                <legend className="form-label form-label-required">Match environment</legend>
                <div className="mi-chip-group" role="group" aria-label="Match environment">
                  {MATCH_ENVIRONMENTS.map(e => (
                    <button
                      key={e.value}
                      type="button"
                      aria-pressed={matchEnvironment === e.value}
                      className={`mi-chip${matchEnvironment === e.value ? ' mi-chip-active' : ''}`}
                      onClick={() => setMatchEnvironment(e.value)}
                    >
                      {e.label}
                    </button>
                  ))}
                </div>
                {validationErrors.matchEnvironment && <div id="err-match-env" role="alert" className="form-error">{validationErrors.matchEnvironment}</div>}
              </fieldset>
            </div>

            <fieldset className="form-group" aria-describedby={validationErrors.pitchType ? 'err-match-pitch' : undefined}>
              <legend className="form-label form-label-required">Pitch type</legend>
              <div className="mi-chip-group" role="group" aria-label="Pitch type">
                {PITCH_TYPES.map(p => (
                  <button
                    key={p.value}
                    type="button"
                    aria-pressed={pitchType === p.value}
                    className={`mi-chip${pitchType === p.value ? ' mi-chip-active' : ''}`}
                    onClick={() => setPitchType(p.value)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {validationErrors.pitchType && <div id="err-match-pitch" role="alert" className="form-error">{validationErrors.pitchType}</div>}
            </fieldset>
          </div>
        </div>
      )}

      {/* ── BATTING ── */}
      {activeTab === 'batting' && (
        <div id="match-panel-batting" role="tabpanel" aria-labelledby="match-tab-batting" className="form-section animate-fade-in">
          <h2 className="form-section-title">Batting</h2>
          <div className="card-glass" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-5)', textAlign: 'center' }}>
            <div className="metric-label">Strike rate</div>
            <div className="metric-value mono-num">{strikeRate}</div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="bat-runs" className="form-label">Runs scored</label>
              <input
                id="bat-runs"
                type="number"
                className="form-input"
                min="0"
                aria-invalid={Boolean(validationErrors.runs) || undefined}
                aria-describedby={validationErrors.runs ? 'err-bat-runs' : undefined}
                value={runs}
                onChange={e => setRuns(Math.max(0, Number(e.target.value)))}
              />
              {validationErrors.runs && <div id="err-bat-runs" role="alert" className="form-error">{validationErrors.runs}</div>}
            </div>
            <div className="form-group">
              <label htmlFor="bat-balls" className="form-label">Balls faced</label>
              <input
                id="bat-balls"
                type="number"
                className="form-input"
                min="0"
                aria-invalid={Boolean(validationErrors.balls) || undefined}
                aria-describedby={validationErrors.balls ? 'err-bat-balls' : undefined}
                value={balls}
                onChange={e => setBalls(Math.max(0, Number(e.target.value)))}
              />
              {validationErrors.balls && <div id="err-bat-balls" role="alert" className="form-error">{validationErrors.balls}</div>}
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="bat-fours" className="form-label">Fours (4s)</label>
              <input id="bat-fours" type="number" className="form-input" min="0" value={fours} onChange={e => setFours(Math.max(0, Number(e.target.value)))} />
            </div>
            <div className="form-group">
              <label htmlFor="bat-sixes" className="form-label">Sixes (6s)</label>
              <input id="bat-sixes" type="number" className="form-input" min="0" value={sixes} onChange={e => setSixes(Math.max(0, Number(e.target.value)))} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="bat-pos" className="form-label">Batting position</label>
              <select id="bat-pos" className="form-input" value={battingPosition} onChange={e => setBattingPosition(Number(e.target.value))}>
                <option value={0}>Select...</option>
                {[1,2,3,4,5,6,7,8,9,10,11].map(n => <option key={n} value={n}>#{n}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="bat-dismissal" className="form-label">Dismissal</label>
              <select id="bat-dismissal" className="form-input" value={dismissal} onChange={e => setDismissal(e.target.value)}>
                {DISMISSAL_TYPES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
              </select>
            </div>
          </div>
        </div>
      )}

      {/* ── BOWLING ── */}
      {activeTab === 'bowling' && (
        <div id="match-panel-bowling" role="tabpanel" aria-labelledby="match-tab-bowling" className="form-section animate-fade-in">
          <h2 className="form-section-title">Bowling</h2>
          <div className="card-glass" style={{ padding: 'var(--space-4)', marginBottom: 'var(--space-5)', textAlign: 'center' }}>
            <div className="metric-label">Economy</div>
            <div className="metric-value mono-num">{economy}</div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="bowl-overs" className="form-label">Overs</label>
              <input
                id="bowl-overs"
                type="text"
                inputMode="decimal"
                aria-invalid={Boolean(validationErrors.overs) || undefined}
                aria-describedby={validationErrors.overs ? 'bowl-overs-hint err-bowl-overs' : 'bowl-overs-hint'}
                className="form-input"
                value={oversInput}
                onChange={e => setOversInput(e.target.value)}
              />
              {validationErrors.overs && <div id="err-bowl-overs" role="alert" className="form-error">{validationErrors.overs}</div>}
              <div id="bowl-overs-hint" className="form-hint">Valid cricket overs: 0.1 to 0.5 then 1.0 (not 0.6, 1.6)</div>
            </div>
            <div className="form-group">
              <label htmlFor="bowl-runs" className="form-label">Runs conceded</label>
              <input id="bowl-runs" type="number" className="form-input" min="0" value={runsConceded} onChange={e => setRunsConceded(Math.max(0, Number(e.target.value)))} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="bowl-wickets" className="form-label">Wickets</label>
              <input
                id="bowl-wickets"
                type="number"
                className="form-input"
                min="0"
                max="10"
                aria-invalid={Boolean(validationErrors.wickets) || undefined}
                aria-describedby={validationErrors.wickets ? 'err-bowl-wickets' : undefined}
                value={wickets}
                onChange={e => setWickets(Math.max(0, Number(e.target.value)))}
              />
              {validationErrors.wickets && <div id="err-bowl-wickets" role="alert" className="form-error">{validationErrors.wickets}</div>}
            </div>
            <div className="form-group">
              <label htmlFor="bowl-maidens" className="form-label">Maidens</label>
              <input id="bowl-maidens" type="number" className="form-input" min="0" value={maidens} onChange={e => setMaidens(Math.max(0, Number(e.target.value)))} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="bowl-wides" className="form-label">Wides</label>
              <input id="bowl-wides" type="number" className="form-input" min="0" value={wides} onChange={e => setWides(Math.max(0, Number(e.target.value)))} />
            </div>
            <div className="form-group">
              <label htmlFor="bowl-no-balls" className="form-label">No-balls</label>
              <input id="bowl-no-balls" type="number" className="form-input" min="0" value={noBalls} onChange={e => setNoBalls(Math.max(0, Number(e.target.value)))} />
            </div>
          </div>
        </div>
      )}

      {/* ── FIELDING ── */}
      {activeTab === 'fielding' && (
        <div id="match-panel-fielding" role="tabpanel" aria-labelledby="match-tab-fielding" className="form-section animate-fade-in">
          <h2 className="form-section-title">Fielding</h2>
          {validationErrors.fielding && <div id="err-fld-combined" role="alert" className="form-error" style={{ marginBottom: 'var(--space-3)' }}>{validationErrors.fielding}</div>}
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="fld-catches" className="form-label">Catches</label>
              <input id="fld-catches" type="number" className="form-input" min="0" value={catches} onChange={e => setCatches(Math.max(0, Number(e.target.value)))} />
            </div>
            <div className="form-group">
              <label htmlFor="fld-run-outs" className="form-label">Run-outs</label>
              <input id="fld-run-outs" type="number" className="form-input" min="0" value={runOuts} onChange={e => setRunOuts(Math.max(0, Number(e.target.value)))} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label htmlFor="fld-stumpings" className="form-label">Stumpings</label>
              <input id="fld-stumpings" type="number" className="form-input" min="0" value={stumpings} onChange={e => setStumpings(Math.max(0, Number(e.target.value)))} />
            </div>
            <div className="form-group">
              <label htmlFor="fld-errors" className="form-label">Errors</label>
              <input id="fld-errors" type="number" aria-describedby="fld-errors-hint" className="form-input" min="0" value={fieldingErrors} onChange={e => setFieldingErrors(Math.max(0, Number(e.target.value)))} />
              <div id="fld-errors-hint" className="form-hint">Dropped catches, misfields, etc.</div>
            </div>
          </div>
        </div>
      )}

      {/* ── EXPERIENCE ── */}
      {activeTab === 'experience' && (
        <div id="match-panel-experience" role="tabpanel" aria-labelledby="match-tab-experience" className="form-section animate-fade-in">
          <h2 className="form-section-title">How the match felt</h2>
          <p className="form-hint" id="exp-ratings-hint" style={{ marginBottom: 'var(--space-5)' }}>
            Optional. Each rating stays &ldquo;Not rated&rdquo; until you move its slider, so ELEVN never records a value you did not choose.
          </p>
          {[
            { id: 'exp-energy', label: 'Energy', value: energy, setter: setEnergy, low: 'Low', high: 'High' },
            { id: 'exp-fatigue', label: 'Fatigue', value: fatigue, setter: setFatigue, low: 'None', high: 'Extreme' },
            { id: 'exp-confidence', label: 'Confidence', value: confidence, setter: setConfidence, low: 'Low', high: 'High' },
            { id: 'exp-intensity', label: 'Match intensity', value: matchIntensity, setter: setMatchIntensity, low: 'Easy', high: 'Intense' },
          ].map(item => (
            <div className="form-group" key={item.id}>
              <div className="cluster" style={{ justifyContent: 'space-between' }}>
                <label htmlFor={item.id} className="form-label">{item.label}</label>
                {item.value != null && (
                  <button
                    type="button"
                    className="btn-link text-xs"
                    onClick={() => item.setter(null)}
                    aria-label={`Clear ${item.label.toLowerCase()} rating`}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="slider-input">
                <span className="text-xs text-tertiary">{item.low}</span>
                <input
                  id={item.id}
                  type="range"
                  min="1"
                  max="10"
                  aria-describedby="exp-ratings-hint"
                  aria-valuetext={item.value == null ? 'Not rated' : `${item.value} out of 10`}
                  data-unset={item.value == null ? 'true' : undefined}
                  value={item.value ?? 5}
                  onChange={e => item.setter(Number(e.target.value))}
                  onClick={e => { if (item.value == null) item.setter(Number((e.target as HTMLInputElement).value)); }}
                />
                <span className="slider-value tabular-nums">{item.value == null ? 'Not rated' : item.value}</span>
                <span className="text-xs text-tertiary">{item.high}</span>
              </div>
            </div>
          ))}
          <div className="form-group">
            <label htmlFor="exp-notes" className="form-label">Notes</label>
            <textarea id="exp-notes" className="form-input" placeholder="Match notes, observations..." value={notes} onChange={e => setNotes(e.target.value)} rows={3} />
          </div>
        </div>
      )}

      <OfflineFormNotice isOnline={isOnline} itemLabel="match record" />

      {/* Actions */}
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={() => guardedNavigate(cancelHref)}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary btn-lg" onClick={handleSubmit} disabled={loading} aria-busy={loading}>
          {loading ? 'Saving…' : isEdit ? 'Save changes' : 'Save match'}
        </button>
      </div>
    </div>
  );
}
