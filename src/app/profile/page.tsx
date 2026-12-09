import { getAthleteProfile } from '@/actions/profile';
import { getEnvironmentState } from '@/actions/environment';
import { getPersonalizationProfileAction } from '@/actions/personalization';
import { ProfileForm } from './ProfileForm';
import { PersonalizationProfilePanel } from '@/components/personalization/PersonalizationProfilePanel';
import { AccountSecurityPanel } from '@/components/auth/AccountSecurityPanel';
import { DataProtectionPanel } from '@/components/backup/DataProtectionPanel';
import { AppInstallCard } from '@/components/pwa/AppInstallCard';
import { PageErrorCard } from '@/components/ui/PageErrorCard';
import { StatusAlertBanner } from '@/components/ui/StateBanners';
import { SafeLink } from '@/components/navigation/SafeLink';
import { pickFirstSearchParam, type QueryParamValue } from '@/lib/navigation/safe-return';

export const dynamic = 'force-dynamic';

type ProfileTab = 'profile' | 'intelligence' | 'data' | 'account';

const TAB_LABELS: Record<ProfileTab, string> = {
  profile: 'Personal Profile',
  intelligence: 'Intelligence Profile',
  data: 'Exports & Backups',
  account: 'Account & App',
};

function isProfileTab(value: string): value is ProfileTab {
  return value in TAB_LABELS;
}

export default async function ProfilePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const rawTab = pickFirstSearchParam(sp.tab).toLowerCase();
  const requestedTab: ProfileTab = isProfileTab(rawTab) ? rawTab : 'profile';

  const [result, envState] = await Promise.all([getAthleteProfile(), getEnvironmentState()]);
  if (!result.success) {
    return (
      <PageErrorCard
        title="Athlete Profile"
        message={result.error || 'Failed to load profile.'}
        category={result.category}
        backHref="/"
        backLabel="Return to Dashboard"
      />
    );
  }

  const tabs: ProfileTab[] = ['profile', 'intelligence'];
  if (envState.authenticated) tabs.push('data');
  tabs.push('account');
  const tab: ProfileTab = tabs.includes(requestedTab) ? requestedTab : 'profile';

  const personalizationResult = tab === 'intelligence' ? await getPersonalizationProfileAction() : null;

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <div className="page-header-eyebrow">Athlete Settings</div>
          <h1 className="page-title">Athlete Profile</h1>
          <p className="page-subtitle">
            {result.data
              ? 'Your personal profile, playing details, data and account settings. Development goals live on the Goals page.'
              : 'Set up your profile to get started with ELEVN.'}
          </p>
        </div>
      </div>

      <nav className="section-jump-nav profile-tabs" aria-label="Profile sections">
        {tabs.map((key) => (
          <SafeLink
            key={key}
            href={key === 'profile' ? '/profile' : `/profile?tab=${key}`}
            className="section-jump-link"
            aria-current={tab === key ? 'page' : undefined}
            scroll={false}
          >
            {TAB_LABELS[key]}
          </SafeLink>
        ))}
        <SafeLink href="/goals" className="section-jump-link">
          Development Goals →
        </SafeLink>
      </nav>

      {tab === 'profile' && (
        <div id="profile-section">
          <ProfileForm athlete={result.data ?? null} />
        </div>
      )}

      {tab === 'intelligence' &&
        (personalizationResult?.success ? (
          <PersonalizationProfilePanel initialProfile={personalizationResult.data} />
        ) : (
          <StatusAlertBanner
            tone="warning"
            message={`Intelligence profile is temporarily unavailable: ${
              personalizationResult?.error || 'unknown error'
            }`}
          />
        ))}

      {tab === 'data' && envState.authenticated && (
        <div id="exports-section">
          <DataProtectionPanel isAdmin={envState.userRole === 'admin'} dataClass={envState.dataClass} />
        </div>
      )}

      {tab === 'account' && (
        <>
          {envState.authenticated && envState.userEmail && (
            <div id="security-section">
              <AccountSecurityPanel userEmail={envState.userEmail} userName={envState.userName || 'Athlete'} />
            </div>
          )}
          <AppInstallCard />
        </>
      )}
    </div>
  );
}
