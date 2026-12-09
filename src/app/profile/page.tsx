import { getAthleteProfile } from '@/actions/profile';
import { getEnvironmentState } from '@/actions/environment';
import { getGoalsWithProgress } from '@/actions/goals';
import { getPersonalizationProfileAction } from '@/actions/personalization';
import { ProfileForm } from './ProfileForm';
import { PersonalizationProfilePanel } from '@/components/personalization/PersonalizationProfilePanel';
import { GoalsWorkspace } from '@/components/goals/GoalsWorkspace';
import { AccountSecurityPanel } from '@/components/auth/AccountSecurityPanel';
import { DataProtectionPanel } from '@/components/backup/DataProtectionPanel';
import { AppInstallCard } from '@/components/pwa/AppInstallCard';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { pickFirstSearchParam, type QueryParamValue } from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

const VALID_GOAL_GROUPS = new Set(['all', 'cricket', 'athletic', 'recovery_lifestyle', 'general_development']);

export default async function ProfilePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const rawGroup = pickFirstSearchParam(sp.group).toLowerCase();
  const initialGroup = (VALID_GOAL_GROUPS.has(rawGroup) ? rawGroup : 'all') as
    | 'all'
    | 'cricket'
    | 'athletic'
    | 'recovery_lifestyle'
    | 'general_development';

  const [result, goalsResult, envState, personalizationResult] = await Promise.all([
    getAthleteProfile(),
    getGoalsWithProgress(),
    getEnvironmentState(),
    getPersonalizationProfileAction(),
  ]);
  if (!result.success) {
    return (
      <PageErrorCard
        title="Athlete Profile & Goals"
        message={result.error || 'Failed to load profile.'}
        category={result.category}
        backHref="/"
        backLabel="Return to Dashboard"
      />
    );
  }

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Athlete Settings</div>
          <h1 className="page-title">Athlete Profile &amp; Goals</h1>
          <p className="page-subtitle">
            {result.data
              ? 'Your personal profile, playing details, and development goals'
              : 'Set up your profile to get started with ELEVN.'}
          </p>
        </div>
      </div>
      <nav className="section-jump-nav" aria-label="Profile sections">
        <a href="#profile-section" className="section-jump-link">Personal Profile</a>
        {personalizationResult.success && (
          <a href="#intelligence-profile" className="section-jump-link">Intelligence Profile</a>
        )}
        <a href="#goals-section" className="section-jump-link">Development Goals</a>
        {envState.authenticated && (
          <a href="#exports-section" className="section-jump-link">Exports &amp; Backups</a>
        )}
        {envState.authenticated && envState.userEmail && (
          <a href="#security-section" className="section-jump-link">Account Security</a>
        )}
        <a href="#pwa-section" className="section-jump-link">App &amp; Offline</a>
      </nav>
      <div id="profile-section" style={{ scrollMarginTop: '84px' }}>
        <ProfileForm athlete={result.data ?? null} />
      </div>
      {personalizationResult.success && (
        <PersonalizationProfilePanel initialProfile={personalizationResult.data} />
      )}
      {!goalsResult.success && (
        <div
          role="alert"
          style={{
            marginTop: 'var(--space-5)',
            padding: '12px 16px',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--color-danger)',
            background: 'var(--color-danger-soft)',
            color: 'var(--color-danger)',
            fontSize: 'var(--text-xs)',
          }}
        >
          Unable to evaluate existing development goals: {goalsResult.error}
        </div>
      )}
      <div id="goals-section" style={{ scrollMarginTop: '84px' }}>
        <GoalsWorkspace
          initialGoals={goalsResult.success ? goalsResult.data : []}
          initialGroup={initialGroup}
          baseRoute="/profile"
        />
      </div>
      {envState.authenticated && (
        <div id="exports-section" style={{ scrollMarginTop: '84px' }}>
          <DataProtectionPanel
            isAdmin={envState.userRole === 'admin'}
            dataClass={envState.dataClass}
          />
        </div>
      )}
      {envState.authenticated && envState.userEmail && (
        <div id="security-section" style={{ scrollMarginTop: '84px' }}>
          <AccountSecurityPanel
            userEmail={envState.userEmail}
            userName={envState.userName || 'Athlete'}
          />
        </div>
      )}
      <AppInstallCard />
    </div>
  );
}
