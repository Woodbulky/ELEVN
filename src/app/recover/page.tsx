import { AuthCardForm } from '@/components/auth/AuthCardForm';

export const metadata = {
  title: 'Recover Account — ELEVN',
};

export default async function RecoverPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const sp = await searchParams;
  return <AuthCardForm mode="recover" initialToken={sp?.token} />;
}
