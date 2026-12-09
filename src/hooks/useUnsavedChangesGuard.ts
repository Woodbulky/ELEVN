'use client';

import { useCallback, useContext, useEffect, useId, useRef } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { useOptionalUnsavedChanges } from '@/components/navigation/UnsavedChangesContext';

interface UseUnsavedChangesGuardOptions {
  isDirty: boolean;
  message?: string;
}

/**
 * Registers dirty form state with the global UnsavedChangesProvider (and local `beforeunload` fallback)
 * while cleanly disarming on save via `markSavedAndBypass()`.
 */
export function useUnsavedChangesGuard({
  isDirty,
  message = 'You have unsaved changes on this form. Leaving now will discard them.',
}: UseUnsavedChangesGuardOptions) {
  const id = useId();
  const router = useContext(AppRouterContext);
  const ctx = useOptionalUnsavedChanges();
  const bypassedRef = useRef(false);

  // If the user resumes editing after a bypass, restore protection automatically only when dirty toggles cleanly
  useEffect(() => {
    if (!isDirty) {
      bypassedRef.current = false;
    }
  }, [isDirty]);

  useEffect(() => {
    const activeDirty = isDirty && !bypassedRef.current;
    if (ctx) {
      ctx.setDirtyEntry(id, activeDirty, message);
      return () => {
        ctx.clearDirtyEntry(id);
      };
    }

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!activeDirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [ctx, id, isDirty, message]);

  const markSavedAndBypass = useCallback(() => {
    bypassedRef.current = true;
    ctx?.clearDirtyEntry(id);
  }, [ctx, id]);

  const guardedNavigate = useCallback(
    (href: string) => {
      const navigateNow = () => {
        if (router?.push) {
          router.push(href);
        } else if (typeof window !== 'undefined') {
          window.location.assign(href);
        }
      };
      if (!isDirty || bypassedRef.current) {
        navigateNow();
        return;
      }
      if (ctx) {
        ctx.requestNavigate(href);
        return;
      }
      navigateNow();
    },
    [ctx, isDirty, router]
  );

  return {
    markSavedAndBypass,
    guardedNavigate,
  };
}
