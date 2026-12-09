import { revalidatePath } from 'next/cache';

/**
 * Safely invalidate Next.js App Router & Data Cache paths after mutations.
 * No-ops gracefully when invoked directly inside Node test harnesses outside a request store.
 */
export function revalidateAppPaths(paths: readonly string[]): void {
  const uniquePaths = new Set(paths);
  for (const path of uniquePaths) {
    try {
      revalidatePath(path);
    } catch {
      // Outside Next.js request context (e.g., node:test); safe to ignore.
    }
  }
}

export const MATCH_MUTATION_REVALIDATE_PATHS = [
  '/',
  '/matches',
  '/timeline',
  '/performance',
  '/report',
  '/insights',
  '/goals',
] as const;

export const TRAINING_MUTATION_REVALIDATE_PATHS = [
  '/',
  '/training',
  '/timeline',
  '/performance',
  '/report',
  '/insights',
  '/goals',
] as const;

export const WELLNESS_MUTATION_REVALIDATE_PATHS = [
  '/',
  '/wellness',
  '/timeline',
  '/performance',
  '/report',
  '/insights',
  '/goals',
] as const;
