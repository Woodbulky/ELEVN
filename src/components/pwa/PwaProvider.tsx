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
import { useOptionalUnsavedChanges } from '@/components/navigation/UnsavedChangesContext';
import { AlertIcon, CheckIcon } from '@/components/ui/Icons';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type ServiceWorkerStatus = 'pending' | 'registered' | 'unsupported' | 'error';

export interface PwaContextValue {
  isOnline: boolean;
  justReconnected: boolean;
  canInstall: boolean;
  isStandalone: boolean;
  isIosSafari: boolean;
  swStatus: ServiceWorkerStatus;
  updateReady: boolean;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
  applyUpdate: () => void;
  dismissReconnect: () => void;
}

const DEFAULT_CONTEXT: PwaContextValue = {
  isOnline: true,
  justReconnected: false,
  canInstall: false,
  isStandalone: false,
  isIosSafari: false,
  swStatus: 'pending',
  updateReady: false,
  promptInstall: async () => 'unavailable',
  applyUpdate: () => {},
  dismissReconnect: () => {},
};

const PwaContext = createContext<PwaContextValue>(DEFAULT_CONTEXT);

export function usePwa(): PwaContextValue {
  return useContext(PwaContext);
}

export function useOnlineStatus(): boolean {
  return useContext(PwaContext).isOnline;
}

export function checkBrowserOfflineNow(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function notifyServiceWorkerLogout(): void {
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.controller?.postMessage({ type: 'ELEVN_CLEAR_CACHES' });
    }
  } catch {
    // Never allow SW cache notice failures to block sign-out
  }
}

export function PwaProvider({ children }: { children: ReactNode }) {
  const unsaved = useOptionalUnsavedChanges();
  const [isOnline, setIsOnline] = useState(true);
  const [justReconnected, setJustReconnected] = useState(false);
  const [canInstall, setCanInstall] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);
  const [swStatus, setSwStatus] = useState<ServiceWorkerStatus>('pending');
  const [updateReady, setUpdateReady] = useState(false);

  const deferredPromptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const waitingWorkerRef = useRef<ServiceWorker | null>(null);
  const wasOfflineRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);

  useEffect(() => {
    const syncOnline = () => {
      const onlineNow = navigator.onLine !== false;
      setIsOnline(onlineNow);
      if (!onlineNow) {
        wasOfflineRef.current = true;
        setJustReconnected(false);
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      } else if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        setJustReconnected(true);
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = setTimeout(() => setJustReconnected(false), 8000);
        swRegRef.current?.update().catch(() => {});
      }
    };

    const standaloneQuery = window.matchMedia?.('(display-mode: standalone)');
    const checkStandalone = () => {
      const navStandalone = Boolean((window.navigator as { standalone?: boolean }).standalone);
      setIsStandalone(Boolean(standaloneQuery?.matches || navStandalone));
    };

    const ua = window.navigator.userAgent || '';
    const iosDevice = /iPad|iPhone|iPod/i.test(ua) || (ua.includes('Mac') && navigator.maxTouchPoints > 1);
    const safariEngine = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|Chrome|Android/i.test(ua);
    setIsIosSafari(Boolean(iosDevice && safariEngine));

    syncOnline();
    checkStandalone();

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      deferredPromptRef.current = e as BeforeInstallPromptEvent;
      setCanInstall(true);
    };

    const handleAppInstalled = () => {
      deferredPromptRef.current = null;
      setCanInstall(false);
      setIsStandalone(true);
    };

    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    standaloneQuery?.addEventListener?.('change', checkStandalone);

    return () => {
      window.removeEventListener('online', syncOnline);
      window.removeEventListener('offline', syncOnline);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneQuery?.removeEventListener?.('change', checkStandalone);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      setSwStatus('unsupported');
      return;
    }

    let cancelled = false;
    const registerSw = async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        if (cancelled) return;
        swRegRef.current = reg;
        setSwStatus('registered');

        if (reg.waiting && navigator.serviceWorker.controller) {
          waitingWorkerRef.current = reg.waiting;
          setUpdateReady(true);
        }

        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              waitingWorkerRef.current = reg.waiting || installing;
              setUpdateReady(true);
            }
          });
        });
      } catch {
        if (!cancelled) setSwStatus('error');
      }
    };

    registerSw();
    return () => {
      cancelled = true;
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    const promptEvt = deferredPromptRef.current;
    if (!promptEvt) return 'unavailable';
    try {
      await promptEvt.prompt();
      const choice = await promptEvt.userChoice;
      deferredPromptRef.current = null;
      setCanInstall(false);
      if (choice.outcome === 'accepted') {
        setIsStandalone(true);
      }
      return choice.outcome;
    } catch {
      return 'unavailable';
    }
  }, []);

  const applyUpdate = useCallback(() => {
    const activateAndReload = () => {
      const targetWorker = waitingWorkerRef.current || swRegRef.current?.waiting;
      if (!targetWorker || !('serviceWorker' in navigator)) {
        window.location.reload();
        return;
      }
      let reloading = false;
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          if (reloading) return;
          reloading = true;
          window.location.reload();
        },
        { once: true }
      );
      targetWorker.postMessage({ type: 'ELEVN_SKIP_WAITING' });
    };

    if (unsaved) {
      unsaved.confirmIfDirty(
        activateAndReload,
        'Updating ELEVN will reload this tab and discard your unsaved edits. Save or export first if needed.'
      );
      return;
    }
    activateAndReload();
  }, [unsaved]);

  const dismissReconnect = useCallback(() => {
    setJustReconnected(false);
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
  }, []);

  return (
    <PwaContext.Provider
      value={{
        isOnline,
        justReconnected,
        canInstall,
        isStandalone,
        isIosSafari,
        swStatus,
        updateReady,
        promptInstall,
        applyUpdate,
        dismissReconnect,
      }}
    >
      {(!isOnline || justReconnected || updateReady) && (
        <div className="pwa-banner-stack" aria-live="polite" aria-atomic="true">
          {!isOnline && (
            <div role="status" className="pwa-banner pwa-banner-warning">
              <div className="pwa-banner-content">
                <AlertIcon size={15} />
                <span>
                  <strong>Offline mode</strong> — Viewing loaded data only. Unsaved form edits stay in this tab, and new changes cannot be saved until connectivity returns.
                </span>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => window.location.reload()}
              >
                Retry
              </button>
            </div>
          )}

          {isOnline && justReconnected && (
            <div role="status" className="pwa-banner pwa-banner-success">
              <div className="pwa-banner-content">
                <CheckIcon size={15} />
                <span>
                  <strong>Connection restored</strong> — You can now save pending entries or refresh analytics safely.
                </span>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={dismissReconnect}
                aria-label="Dismiss reconnection notice"
              >
                Dismiss
              </button>
            </div>
          )}

          {updateReady && (
            <div role="status" className="pwa-banner pwa-banner-info">
              <div className="pwa-banner-content">
                <span>
                  <strong>Update ready</strong> — A newer ELEVN build is available. Existing forms stay untouched until you reload.
                </span>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={applyUpdate}>
                Update &amp; Reload
              </button>
            </div>
          )}
        </div>
      )}
      {children}
    </PwaContext.Provider>
  );
}
