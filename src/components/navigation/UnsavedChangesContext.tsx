'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

interface PendingAction {
  message: string;
  proceed: () => void;
}

interface UnsavedChangesContextValue {
  setDirtyEntry: (id: string, isDirty: boolean, message?: string) => void;
  clearDirtyEntry: (id: string) => void;
  hasDirtyEntries: () => boolean;
  confirmIfDirty: (onProceed: () => void, customMessage?: string) => void;
  requestNavigate: (href: string, beforeNavigate?: () => void) => void;
}

const DEFAULT_MESSAGE =
  'You have unsaved changes on this page. Leaving now will discard your edits.';

const UnsavedChangesContext = createContext<UnsavedChangesContextValue | null>(null);

export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const router = useContext(AppRouterContext);
  const dirtyEntriesRef = useRef<Map<string, string>>(new Map());
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);

  const hasDirtyEntries = useCallback(() => dirtyEntriesRef.current.size > 0, []);

  const setDirtyEntry = useCallback((id: string, isDirty: boolean, message?: string) => {
    if (isDirty) {
      dirtyEntriesRef.current.set(id, message || DEFAULT_MESSAGE);
    } else {
      dirtyEntriesRef.current.delete(id);
    }
  }, []);

  const clearDirtyEntry = useCallback((id: string) => {
    dirtyEntriesRef.current.delete(id);
  }, []);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyEntriesRef.current.size === 0) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  const confirmIfDirty = useCallback((onProceed: () => void, customMessage?: string) => {
    if (dirtyEntriesRef.current.size === 0) {
      onProceed();
      return;
    }
    const firstMsg = dirtyEntriesRef.current.values().next().value as string | undefined;
    setPendingAction({
      message: customMessage || firstMsg || DEFAULT_MESSAGE,
      proceed: onProceed,
    });
  }, []);

  const requestNavigate = useCallback(
    (href: string, beforeNavigate?: () => void) => {
      confirmIfDirty(() => {
        dirtyEntriesRef.current.clear();
        beforeNavigate?.();
        if (router?.push) {
          router.push(href);
        } else if (typeof window !== 'undefined') {
          window.location.assign(href);
        }
      });
    },
    [confirmIfDirty, router]
  );

  return (
    <UnsavedChangesContext.Provider
      value={{
        setDirtyEntry,
        clearDirtyEntry,
        hasDirtyEntries,
        confirmIfDirty,
        requestNavigate,
      }}
    >
      {children}
      <ConfirmDialog
        open={Boolean(pendingAction)}
        title="Discard unsaved changes?"
        description={pendingAction?.message || DEFAULT_MESSAGE}
        confirmLabel="Discard & Leave"
        cancelLabel="Keep Editing"
        confirmTone="danger"
        onCancel={() => setPendingAction(null)}
        onConfirm={() => {
          const action = pendingAction;
          dirtyEntriesRef.current.clear();
          setPendingAction(null);
          action?.proceed();
        }}
      />
    </UnsavedChangesContext.Provider>
  );
}

export function useOptionalUnsavedChanges() {
  return useContext(UnsavedChangesContext);
}
