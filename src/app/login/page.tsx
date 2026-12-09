import { AuthCardForm } from '@/components/auth/AuthCardForm';

export const metadata = {
  title: 'Sign In — ELEVN',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const sp = await searchParams;
  return <AuthCardForm mode="login" nextPath={sp?.next} />;
}
