import { NewWellnessClient, type WellnessTabId } from '@/components/wellness/NewWellnessClient';
import { pickFirstSearchParam, sanitizeReturnPath, type QueryParamValue } from '@/lib/navigation/safe-return';

export const metadata = {
  title: 'Log Wellness — ELEVN',
  description: 'Log sleep, recovery, and nutrition records',
};

export default async function NewWellnessPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, QueryParamValue>>;
}) {
  const sp = searchParams ? await searchParams : {};
  const rawTab = pickFirstSearchParam(sp.tab).toLowerCase();
  const initialTab: WellnessTabId =
    rawTab === 'recovery' || rawTab === 'nutrition' ? rawTab : 'sleep';
  const returnTo = sanitizeReturnPath(pickFirstSearchParam(sp.returnTo), '/wellness');

  return <NewWellnessClient initialTab={initialTab} returnTo={returnTo} />;
}
