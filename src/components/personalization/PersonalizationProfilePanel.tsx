'use client';

import { humanizeCodes, labelForCode } from '@/lib/display-labels';
import { useState, useTransition } from 'react';
import type {
  AthleteIntelligenceProfile,
  DashboardEmphasisPreference,
  ExplanationDetailPreference,
  PreferredAnalyticsView,
  ReportRangePreference,
  ReviewFrequencyPreference,
} from '@/services/personalization/types';
import { PERSONALIZATION_PRIORITY_HIERARCHY } from '@/services/personalization/decision';
import {
  confirmRoleTransitionAction,
  manageAthleteMemoryAction,
  resetPersonalizationAction,
  reviewInferredPreferenceAction,
  updatePersonalizationPreferencesAction,
} from '@/actions/personalization';
import { getSafeUiErrorMessage } from '@/lib/errors/client-fetch';

type ProfileIntelTab = 'identity' | 'preferences' | 'memory' | 'knowledge';

export function PersonalizationProfilePanel(props: {
  initialProfile: AthleteIntelligenceProfile;
}) {
  const [profile, setProfile] = useState<AthleteIntelligenceProfile>(props.initialProfile);
  const [tab, setTab] = useState<ProfileIntelTab>('identity');
  const [banner, setBanner] = useState<{ tone: 'info' | 'warn'; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const prefs = profile.preferenceContext.explicit;

  // Preference state
  const [explanationDetail, setExplanationDetail] = useState<ExplanationDetailPreference>(
    prefs.intelligence.explanationDetail
  );
  const [reviewFrequency, setReviewFrequency] = useState<ReviewFrequencyPreference>(
    prefs.recommendation.preferredReviewFrequency
  );
  const [dashboardEmphasis, setDashboardEmphasis] = useState<DashboardEmphasisPreference>(
    prefs.product.preferredDashboardEmphasis
  );
  const [analyticsView, setAnalyticsView] = useState<PreferredAnalyticsView>(
    prefs.product.preferredAnalyticsView
  );
  const [reportRange, setReportRange] = useState<ReportRangePreference>(
    prefs.product.preferredReportRange
  );
  const [preferredFormat, setPreferredFormat] = useState<
    '' | 'T20' | 'ODI' | 'TEST' | 'LIMITED_OVERS'
  >(prefs.product.preferredMatchFormat);
  const [preferPractical, setPreferPractical] = useState<boolean>(
    prefs.recommendation.preferPracticalAlternatives
  );
  const [disableInferred, setDisableInferred] = useState<boolean>(
    prefs.product.disableInferredPersonalization
  );
  const [targetRole, setTargetRole] = useState<string>(prefs.development.targetRole ?? '');
  const [longTermAmbition, setLongTermAmbition] = useState<string>(
    prefs.development.longTermAmbition ?? ''
  );
  const [facilityNote, setFacilityNote] = useState<string>(
    prefs.development.facilityAccessNote ?? ''
  );
  const [facilityUntil, setFacilityUntil] = useState<string>(
    prefs.development.facilityTemporaryUntil ?? ''
  );

  // Role transition state
  const [newRoleInput, setNewRoleInput] = useState<string>(
    profile.identityContext.currentCompetitiveRole ?? ''
  );
  const [newBowlStyleInput, setNewBowlStyleInput] = useState<string>(
    profile.identityContext.bowlingStyle ?? ''
  );
  const [roleNoteInput, setRoleNoteInput] = useState<string>('');

  // Controlled Memory input
  const [memoryCategory, setMemoryCategory] = useState<
    'development_priority' | 'preference' | 'practical_constraint'
  >('development_priority');
  const [memoryStatement, setMemoryStatement] = useState<string>('');
  const [memoryExpires, setMemoryExpires] = useState<string>('');

  function syncFormFromProfile(next: AthleteIntelligenceProfile) {
    setProfile(next);
    const p = next.preferenceContext.explicit;
    setExplanationDetail(p.intelligence.explanationDetail);
    setReviewFrequency(p.recommendation.preferredReviewFrequency);
    setDashboardEmphasis(p.product.preferredDashboardEmphasis);
    setAnalyticsView(p.product.preferredAnalyticsView);
    setReportRange(p.product.preferredReportRange);
    setPreferredFormat(p.product.preferredMatchFormat);
    setPreferPractical(p.recommendation.preferPracticalAlternatives);
    setDisableInferred(p.product.disableInferredPersonalization);
    setTargetRole(p.development.targetRole ?? '');
    setLongTermAmbition(p.development.longTermAmbition ?? '');
    setFacilityNote(p.development.facilityAccessNote ?? '');
    setFacilityUntil(p.development.facilityTemporaryUntil ?? '');
  }

  function handleSavePreferences(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      try {
        const res = await updatePersonalizationPreferencesAction({
          explanationDetail,
          preferredReviewFrequency: reviewFrequency,
          preferredDashboardEmphasis: dashboardEmphasis,
          preferredAnalyticsView: analyticsView,
          preferredReportRange: reportRange,
          preferredMatchFormat: preferredFormat,
          preferPracticalAlternatives: preferPractical,
          disableInferredPersonalization: disableInferred,
          targetRole: targetRole || null,
          longTermAmbition: longTermAmbition || null,
          facilityAccessNote: facilityNote || null,
          facilityTemporaryUntil: facilityUntil || null,
        });
        if (res.success) {
          syncFormFromProfile(res.data);
          setBanner({ tone: 'info', text: 'Athlete intelligence preferences updated cleanly.' });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Could not save preferences.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Failed to save preferences.') });
      }
    });
  }

  function handleConfirmRole(e: React.FormEvent) {
    e.preventDefault();
    if (!newRoleInput.trim()) return;
    startTransition(async () => {
      try {
        const res = await confirmRoleTransitionAction({
          newPlayingRole: newRoleInput.trim(),
          newBowlingStyle: newBowlStyleInput.trim() || null,
          note: roleNoteInput.trim() || null,
        });
        if (res.success) {
          syncFormFromProfile(res.data);
          setRoleNoteInput('');
          setBanner({ tone: 'info', text: 'Role updated cleanly while preserving historical role timeline.' });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Could not confirm role.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Role confirmation failed.') });
      }
    });
  }

  function handleAddMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!memoryStatement.trim()) return;
    startTransition(async () => {
      try {
        const res = await manageAthleteMemoryAction({
          memoryAction: 'confirm',
          category: memoryCategory,
          statement: memoryStatement.trim(),
          expiresAt: memoryExpires || null,
        });
        if (res.success) {
          syncFormFromProfile(res.data);
          setMemoryStatement('');
          setMemoryExpires('');
          setBanner({ tone: 'info', text: 'Athlete-confirmed memory note saved.' });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Could not save memory note.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Failed to save memory note.') });
      }
    });
  }

  function handleRemoveMemory(memoryId: string) {
    startTransition(async () => {
      try {
        const res = await manageAthleteMemoryAction({ memoryAction: 'remove', memoryId });
        if (res.success) {
          syncFormFromProfile(res.data);
          setBanner({ tone: 'info', text: 'Optional memory note removed (underlying sports records remain intact).' });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Unable to remove memory note.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Failed to remove memory.') });
      }
    });
  }

  function handleInferredReview(preferenceKey: string, decision: 'confirm' | 'reject') {
    startTransition(async () => {
      try {
        const res = await reviewInferredPreferenceAction({ preferenceKey, decision });
        if (res.success) {
          syncFormFromProfile(res.data);
          setBanner({ tone: 'info', text: `Inferred preference marked "${decision}".` });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Unable to review inference.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Failed to review inferred preference.') });
      }
    });
  }

  function handleResetPreferences() {
    startTransition(async () => {
      try {
        const res = await resetPersonalizationAction(true);
        if (res.success) {
          syncFormFromProfile(res.data);
          setBanner({ tone: 'info', text: 'Presentation preferences & optional memory reset to defaults.' });
        } else {
          setBanner({ tone: 'warn', text: getSafeUiErrorMessage(res.error, 'Unable to reset preferences.') });
        }
      } catch (err) {
        setBanner({ tone: 'warn', text: getSafeUiErrorMessage(err, 'Reset failed.') });
      }
    });
  }

  return (
    <section
      id="intelligence-profile"
      className="card"
      aria-label="Athlete Intelligence Profile and Personalization"
      style={{ marginTop: 'var(--space-6)', scrollMarginTop: '84px' }}
    >
      <div className="card-header">
        <div>
          <div className="eyebrow">
            Personalization Maturity: Level {profile.maturity.level} / 5 ({profile.maturity.label})
          </div>
          <h2 className="card-title">Athlete Intelligence Profile, Preferences &amp; Memory</h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={isPending}
          onClick={handleResetPreferences}
        >
          Reset Personalization Defaults
        </button>
      </div>

      <p className="text-xs text-secondary" style={{ marginBottom: '12px', lineHeight: 1.5 }}>
        {humanizeCodes(profile.maturity.rationale)} Personalization adjusts relevance and formatting only — core calculations, confidence levels, and safety boundaries never change.
      </p>

      {/* Tabs */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '14px' }} role="tablist" aria-label="Athlete Intelligence Profile Views">
        <button type="button" role="tab" aria-selected={tab === 'identity'} onClick={() => setTab('identity')} className={`mi-chip${tab === 'identity' ? ' mi-chip-active' : ''}`}>
          Identity &amp; Role History
        </button>
        <button type="button" role="tab" aria-selected={tab === 'preferences'} onClick={() => setTab('preferences')} className={`mi-chip${tab === 'preferences' ? ' mi-chip-active' : ''}`}>
          Intelligence Preferences
        </button>
        <button type="button" role="tab" aria-selected={tab === 'memory'} onClick={() => setTab('memory')} className={`mi-chip${tab === 'memory' ? ' mi-chip-active' : ''}`}>
          Controlled Memory ({profile.memoryItems.length})
        </button>
        <button type="button" role="tab" aria-selected={tab === 'knowledge'} onClick={() => setTab('knowledge')} className={`mi-chip${tab === 'knowledge' ? ' mi-chip-active' : ''}`}>
          Knowledge Provenance ({profile.knowledgeItems.length})
        </button>
      </div>

      {banner && (
        <div
          role={banner.tone === 'warn' ? 'alert' : 'status'}
          style={{
            padding: '10px 12px',
            marginBottom: '12px',
            borderRadius: '6px',
            fontSize: '12px',
            background: banner.tone === 'warn' ? 'rgba(180,83,9,0.08)' : 'rgba(25,62,50,0.08)',
            border: `1px solid ${banner.tone === 'warn' ? 'var(--color-warning)' : 'var(--color-primary)'}`,
            color: 'var(--text-primary)',
          }}
        >
          {banner.text}
        </div>
      )}

      {/* TAB 1: Identity, Development Direction & Role History */}
      {tab === 'identity' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', fontSize: '12px' }}>
            <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
              <strong>Competitive Role:</strong> {profile.identityContext.currentCompetitiveRole ?? 'Unset'}<br />
              <strong>Target Role:</strong> {profile.identityContext.declaredTargetRole ?? 'Same as current'}<br />
              <strong>Long-Term Ambition:</strong> {profile.identityContext.longTermAmbition ?? 'Not configured'}
            </div>
            <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
              <strong>Primary Priorities:</strong> {profile.developmentContext.primaryPriorities.join(', ') || 'None set'}<br />
              <strong>Active Goals:</strong> {profile.goalContext.activeGoalsCount} ({profile.goalContext.achievedGoalsCount} achieved)<br />
              <strong>Constraints ({profile.practicalConstraints.facilityConstraintStatus}):</strong> {profile.practicalConstraints.facilityAccessNote ?? profile.practicalConstraints.trainingAvailability ?? 'None declared'}
            </div>
          </div>

          {profile.performanceCharacteristics.length > 0 && (
            <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
              <div style={{ fontWeight: 700, marginBottom: '6px' }}>Measurable Performance Characteristics</div>
              {profile.performanceCharacteristics.map(ch => (
                <div key={ch.id} style={{ marginBottom: '4px' }}>
                  <strong>{labelForCode(ch.metric)} [{humanizeCodes(ch.context)}]:</strong> {humanizeCodes(ch.observation)}
                </div>
              ))}
            </div>
          )}

          {profile.identityContext.roleHistory.length > 0 && (
            <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
              <div style={{ fontWeight: 700, marginBottom: '6px' }}>Confirmed Role Timeline</div>
              {profile.identityContext.roleHistory.map((rh, i) => (
                <div key={i}>
                  • <strong>{rh.role}</strong> ({rh.bowlingStyle ?? 'n/a'}): {rh.effectiveFrom} → {rh.effectiveUntil ?? 'Present'} {rh.note ? `— ${rh.note}` : ''}
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleConfirmRole} style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px', alignItems: 'end' }}>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Confirm Role Change
              <input className="form-input" value={newRoleInput} onChange={e => setNewRoleInput(e.target.value)} placeholder="e.g., Batting all-rounder" />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Bowling Style
              <input className="form-input" value={newBowlStyleInput} onChange={e => setNewBowlStyleInput(e.target.value)} placeholder="e.g., Right-arm leg spin" />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Transition Note
              <input className="form-input" value={roleNoteInput} onChange={e => setRoleNoteInput(e.target.value)} placeholder="Optional context" />
            </label>
            <button type="submit" className="btn btn-secondary btn-sm" disabled={isPending}>Confirm Role Update</button>
          </form>
        </div>
      )}

      {/* TAB 2: Explicit & Inferred Preferences */}
      {tab === 'preferences' && (
        <form onSubmit={handleSavePreferences} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px' }}>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Explanation Detail
              <select className="form-input" value={explanationDetail} onChange={e => setExplanationDetail(e.target.value as ExplanationDetailPreference)}>
                <option value="concise">Concise</option>
                <option value="practical">Practical Actions</option>
                <option value="detailed">Detailed Context</option>
                <option value="technical">Technical Statistical</option>
              </select>
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Dashboard Emphasis
              <select className="form-input" value={dashboardEmphasis} onChange={e => setDashboardEmphasis(e.target.value as DashboardEmphasisPreference)}>
                <option value="auto">Auto (Role &amp; Goals)</option>
                <option value="cricket_batting">Cricket Batting</option>
                <option value="cricket_bowling">Cricket Bowling</option>
                <option value="physical_load">Physical &amp; Load</option>
                <option value="recovery_goals">Recovery &amp; Goals</option>
              </select>
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Default Analytics Tab
              <select className="form-input" value={analyticsView} onChange={e => setAnalyticsView(e.target.value as PreferredAnalyticsView)}>
                <option value="auto">Auto (Overview)</option>
                <option value="cricket">Cricket</option>
                <option value="training">Training</option>
                <option value="athletic">Athletic</option>
                <option value="recovery">Recovery</option>
                <option value="relationships">Relationships</option>
                <option value="goals">Goals</option>
                <option value="reports">Reports</option>
              </select>
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Default Report Window
              <select className="form-input" value={reportRange} onChange={e => setReportRange(e.target.value as ReportRangePreference)}>
                <option value="7">7 Days</option>
                <option value="30">30 Days</option>
                <option value="90">90 Days</option>
                <option value="180">180 Days</option>
                <option value="365">365 Days</option>
              </select>
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Preferred Review Cadence
              <select className="form-input" value={reviewFrequency} onChange={e => setReviewFrequency(e.target.value as ReviewFrequencyPreference)}>
                <option value="weekly">Weekly Review</option>
                <option value="biweekly">Biweekly Review</option>
                <option value="daily_digest">Daily Digest</option>
              </select>
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Default Match Format
              <select className="form-input" value={preferredFormat} onChange={e => setPreferredFormat(e.target.value as typeof preferredFormat)}>
                <option value="">All Formats</option>
                <option value="T20">T20</option>
                <option value="ODI">ODI</option>
                <option value="TEST">Test</option>
                <option value="LIMITED_OVERS">Limited Overs</option>
              </select>
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Target Future Role (Optional)
              <input className="form-input" value={targetRole} onChange={e => setTargetRole(e.target.value)} placeholder="e.g., Middle-order batting all-rounder" />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Long-Term Ambition
              <input className="form-input" value={longTermAmbition} onChange={e => setLongTermAmbition(e.target.value)} placeholder="e.g., Compete at state club division" />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Facility / Resource Constraint
              <input className="form-input" value={facilityNote} onChange={e => setFacilityNote(e.target.value)} placeholder="e.g., No turf nets until Sunday" />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Temporary Constraint End Date
              <input type="date" className="form-input" value={facilityUntil} onChange={e => setFacilityUntil(e.target.value)} />
            </label>
          </div>

          <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '12px' }}>
            <label><input type="checkbox" checked={preferPractical} onChange={e => setPreferPractical(e.target.checked)} /> Highlight practical constraint alternatives</label>
            <label><input type="checkbox" checked={disableInferred} onChange={e => setDisableInferred(e.target.checked)} /> Disable optional inferred personalization (core analytics remain active)</label>
          </div>

          <div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={isPending}>
              Save Intelligence Preferences
            </button>
          </div>

          {profile.preferenceContext.inferredCandidates.length > 0 && (
            <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', fontSize: '12px' }}>
              <div style={{ fontWeight: 700, marginBottom: '6px' }}>Unconfirmed / Inferred Preferences (Requires Your Approval)</div>
              {profile.preferenceContext.inferredCandidates.map(inf => (
                <div key={inf.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '6px 0', borderTop: '1px solid var(--border-subtle)' }}>
                  <div>
                    <strong>{inf.label}:</strong> {inf.proposedValue} <span className="badge badge-yellow">{inf.status}</span>
                    <div className="text-xs text-tertiary">{humanizeCodes(inf.rationale)}</div>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button type="button" className="btn btn-secondary btn-sm" disabled={isPending} onClick={() => handleInferredReview(inf.preferenceKey, 'confirm')}>Confirm</button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={isPending} onClick={() => handleInferredReview(inf.preferenceKey, 'reject')}>Reject</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </form>
      )}

      {/* TAB 3: Controlled Athlete Memory */}
      {tab === 'memory' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <form onSubmit={handleAddMemory} style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px', alignItems: 'end' }}>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Memory Category
              <select className="form-input" value={memoryCategory} onChange={e => setMemoryCategory(e.target.value as typeof memoryCategory)}>
                <option value="development_priority">Development Priority</option>
                <option value="preference">Preference</option>
                <option value="practical_constraint">Temporary Constraint</option>
              </select>
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Confirmed Statement
              <input className="form-input" value={memoryStatement} onChange={e => setMemoryStatement(e.target.value)} placeholder="e.g., Emphasize spin bowling through winter" />
            </label>
            <label style={{ fontSize: '11px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              Optional Expiry Date
              <input type="date" className="form-input" value={memoryExpires} onChange={e => setMemoryExpires(e.target.value)} />
            </label>
            <button type="submit" className="btn btn-secondary btn-sm" disabled={isPending}>Save Confirmed Memory</button>
          </form>

          {profile.memoryItems.length === 0 ? (
            <div style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>No optional conversational memory notes stored. Conversational chats alone never overwrite persistent records without confirmation.</div>
          ) : (
            profile.memoryItems.map(m => (
              <div key={m.id} style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', fontSize: '12px' }}>
                <div>
                  <span className="badge badge-blue">{m.category.replace(/_/g, ' ')}</span>{' '}
                  <span className="badge badge-white">{m.confirmationStatus}</span>{' '}
                  <strong>{m.statement}</strong>
                  {m.expiresAt && <div className="text-xs text-tertiary">Expires: {m.expiresAt}</div>}
                </div>
                <button type="button" className="btn btn-ghost btn-sm" disabled={isPending} onClick={() => handleRemoveMemory(m.id)}>Remove</button>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 4: Knowledge Provenance, Conflicts & Unknowns */}
      {tab === 'knowledge' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '12px' }}>
          {profile.conflicts.length > 0 && (
            <div style={{ padding: '10px', borderRadius: '6px', background: 'rgba(180,83,9,0.08)', border: '1px solid var(--border-subtle)' }}>
              <strong>Detected Conflicts (Authoritative Sources Preserved):</strong>
              {profile.conflicts.map(c => (
                <div key={c.conflictId} style={{ marginTop: '4px' }}>
                  • <strong>{c.title}:</strong> {c.explanation} ({c.resolutionRule})
                </div>
              ))}
            </div>
          )}

          <div style={{ padding: '10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
            <strong>10-Tier Personalization Priority Hierarchy:</strong>
            <div className="text-xs text-secondary" style={{ marginTop: '4px', lineHeight: 1.5 }}>
              {PERSONALIZATION_PRIORITY_HIERARCHY.join(' · ')}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {profile.knowledgeItems.slice(0, 14).map(k => (
              <div key={k.id} style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--surface-base)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '2px' }}>
                  <span className="badge badge-white">{k.knowledgeType.replace(/_/g, ' ')}</span>
                  <span className="badge badge-blue">{k.confirmationStatus}</span>
                  <span className="badge badge-gray">{k.confidence}</span>
                </div>
                <strong>{k.label}:</strong> {k.value}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
