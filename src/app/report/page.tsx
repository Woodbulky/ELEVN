import { redirect } from 'next/navigation';

/**
 * The legacy weekly report was folded into the Performance Hub reports view.
 * Keep this route so old links and bookmarks still land on the weekly report.
 */
export const dynamic = 'force-dynamic';

export default function LegacyWeeklyReportRedirect(): never {
  redirect('/performance?view=reports&range=7');
}
