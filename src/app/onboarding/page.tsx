import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getOnboardingState } from '@/actions/onboarding';
import { OnboardingWizard } from '@/components/onboarding/OnboardingWizard';
import { PageErrorCard } from '@/components/ui/PageErrorCard';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Athlete Setup — ELEVN',
  description: 'Configure your athlete profile, cricket role, playing level, and performance objectives.',
};

export default async function OnboardingPage() {
  const res = await getOnboardingState();
  if (!res.success) {
    return (
      <PageErrorCard
        title="Athlete Onboarding"
        message={res.error || 'Failed to load onboarding state.'}
        category={res.category}
        backHref="/"
        backLabel="Return to Dashboard"
      />
    );
  }

  if (res.data.isDemoMode) {
    return (
      <div className="onboarding-shell animate-fade-in">
        <div className="card" style={{ padding: 'var(--space-6)' }}>
          <div className="page-header-eyebrow">Demo Sandbox Active</div>
          <h1 className="page-title" style={{ marginTop: 'var(--space-2)' }}>
            Onboarding Applies to Your Real Athlete Profile
          </h1>
          <p className="page-subtitle" style={{ marginBottom: 'var(--space-5)' }}>
            You are currently exploring the isolated Demo Sandbox ({res.data.profile.name}). Switch back to Real Athlete mode from the sidebar before configuring or editing your personal athlete profile.
          </p>
          <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
            <Link href="/" className="btn btn-primary">
              Return to Dashboard
            </Link>
            <Link href="/profile" className="btn btn-secondary">
              View Athlete Profile
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Do not force athletes who already completed setup through onboarding again
  if (res.data.profile.onboardingStatus === 'completed') {
    redirect('/');
  }

  return <OnboardingWizard initialProfile={res.data.profile} />;
}
