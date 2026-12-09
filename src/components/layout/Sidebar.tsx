'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { switchEnvironment, type EnvironmentStateSummary } from '@/actions/environment';
import { SafeLink } from '@/components/navigation/SafeLink';
import { useOptionalUnsavedChanges } from '@/components/navigation/UnsavedChangesContext';
import {
  getRouteSectionLabel,
  isSidebarRouteActive,
} from '@/lib/navigation/safe-return';
import {
  CloseIcon,
  DashboardIcon,
  IntelligenceIcon,
  MatchIcon,
  MenuIcon,
  ProfileIcon,
  ReportIcon,
  TargetIcon,
  TimelineIcon,
  TrainingIcon,
  WellnessIcon,
} from '@/components/ui/Icons';
import { getSafeUiErrorMessage, safeFetchJson } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow, notifyServiceWorkerLogout } from '@/components/pwa/PwaProvider';
import type { EnvironmentMode } from '@/types';

const navSections = [
  {
    section: 'Overview',
    items: [
      { href: '/', label: 'Dashboard', icon: DashboardIcon },
      { href: '/goals', label: 'Goals', icon: TargetIcon },
      { href: '/timeline', label: 'Timeline', icon: TimelineIcon },
    ],
  },
  {
    section: 'Tracker & Match Play',
    items: [
      { href: '/matches', label: 'Matches', icon: MatchIcon },
      { href: '/training', label: 'Training', icon: TrainingIcon },
      { href: '/wellness', label: 'Wellness', icon: WellnessIcon },
    ],
  },
  {
    section: 'Intelligence',
    items: [
      { href: '/insights', label: 'Workspace', icon: IntelligenceIcon },
      { href: '/performance', label: 'Performance', icon: ReportIcon },
    ],
  },
  {
    section: 'Account',
    items: [
      { href: '/profile', label: 'Profile & Goals', icon: ProfileIcon },
    ],
  },
];

export function Sidebar({ envState }: { envState: EnvironmentStateSummary }) {
  const pathname = usePathname();
  const router = useRouter();
  const unsaved = useOptionalUnsavedChanges();
  const [isOpen, setIsOpen] = useState(false);
  const [navError, setNavError] = useState('');
  const [isPending, startTransition] = useTransition();
  const sidebarRef = useRef<HTMLElement>(null);
  const toggleBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);

  const currentSectionLabel = getRouteSectionLabel(pathname);

  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      const previousOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      const timer = setTimeout(() => {
        closeBtnRef.current?.focus();
      }, 40);
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setIsOpen(false);
          return;
        }
        if (e.key === 'Tab' && sidebarRef.current) {
          const focusables = Array.from(
            sidebarRef.current.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          ).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.getClientRects().length > 0;
          });
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => {
        clearTimeout(timer);
        document.body.style.overflow = previousOverflow;
        window.removeEventListener('keydown', onKeyDown);
      };
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      toggleBtnRef.current?.focus();
    }
    return undefined;
  }, [isOpen]);

  const isActive = (href: string) => isSidebarRouteActive(pathname, href);

  function executeSwitch(target: EnvironmentMode) {
    if (checkBrowserOfflineNow()) {
      setNavError('Offline: reconnect before switching dataset scope.');
      return;
    }
    setNavError('');
    startTransition(async () => {
      try {
        const res = await switchEnvironment(target);
        if (res.success) {
          setIsOpen(false);
          router.refresh();
        } else {
          setNavError(getSafeUiErrorMessage(res.error, 'Could not switch environment.'));
        }
      } catch (err) {
        setNavError(getSafeUiErrorMessage(err, 'Unable to switch environment right now.'));
      }
    });
  }

  function handleSwitch(target: EnvironmentMode) {
    if (target === envState.mode || isPending) return;
    if (unsaved) {
      unsaved.confirmIfDirty(
        () => executeSwitch(target),
        'Switching dataset scope will reload the active view and discard unsaved form edits.'
      );
      return;
    }
    executeSwitch(target);
  }

  function executeSignOut() {
    setNavError('');
    startTransition(async () => {
      const res = await safeFetchJson('/api/auth/logout', { method: 'POST' }, { timeoutMs: 10_000 });
      if (!res.ok) {
        setNavError(res.error || 'Could not complete sign out cleanly. Try again.');
        return;
      }
      notifyServiceWorkerLogout();
      setIsOpen(false);
      router.push('/login');
      router.refresh();
    });
  }

  function handleSignOut() {
    if (isPending) return;
    if (unsaved) {
      unsaved.confirmIfDirty(
        () => executeSignOut(),
        'Signing out now will discard your unsaved changes.'
      );
      return;
    }
    executeSignOut();
  }

  return (
    <>
      {/* Compact Sticky Mobile & Tablet Header */}
      <header className="mobile-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0, flex: 1 }}>
          <SafeLink href="/" className="mobile-topbar-brand" onBeforeNavigate={() => setIsOpen(false)}>
            ELEVN
          </SafeLink>
          <span style={{ color: 'var(--border-strong)', fontSize: 'var(--text-xs)' }} aria-hidden="true">/</span>
          <span className="mobile-topbar-section">{currentSectionLabel}</span>
          <span className={`badge ${envState.mode === 'demo' ? 'badge-yellow' : 'badge-green'}`}>
            {envState.dataClass}
          </span>
        </div>
        <nav className="fieldbook-nav" aria-label="Fieldbook sections">
          {navSections.flatMap(group => group.items).map(({ href, label }) => (
            <SafeLink key={href} href={href} aria-current={isActive(href) ? "page" : undefined}>
              {href === "/profile" ? "Profile" : href === "/" ? "Overview" : label}
            </SafeLink>
          ))}
        </nav>
        <button
          ref={toggleBtnRef}
          type="button"
          className="mobile-nav-toggle"
          onClick={() => setIsOpen(!isOpen)}
          aria-label={isOpen ? 'Close navigation' : 'Open navigation'}
          aria-expanded={isOpen}
          aria-controls="elevn-sidebar"
        >
          {isOpen ? <CloseIcon size={18} /> : <MenuIcon size={18} />}
        </button>
      </header>

      <aside
        ref={sidebarRef}
        id="elevn-sidebar"
        className={`sidebar ${isOpen ? 'sidebar-open' : ''}`}
        aria-label="Application navigation drawer"
      >
        <div className="sidebar-brand">
          <div>
            <div className="sidebar-logo">ELEVN</div>
            <div className="sidebar-tagline">Athlete fieldbook</div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="sidebar-close-btn"
            aria-label="Close navigation menu"
            onClick={() => setIsOpen(false)}
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Primary navigation">
          {navSections.map((group) => (
            <div key={group.section} className="nav-section">
              <div className="nav-section-title">{group.section}</div>
              {group.items.map((item) => {
                const active = isActive(item.href);
                const Icon = item.icon;
                return (
                  <SafeLink
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`nav-link ${active ? 'nav-link-active' : ''}`}
                    onBeforeNavigate={() => setIsOpen(false)}
                  >
                    <Icon size={15} />
                    <span>{item.label}</span>
                  </SafeLink>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="env-switcher">
          <div className="env-switcher-label">
            <span>Dataset Scope</span>
            <span className={`badge ${envState.mode === 'demo' ? 'badge-yellow' : 'badge-green'}`}>
              {envState.dataClass}
            </span>
          </div>
          <div className="env-switcher-buttons" role="group" aria-label="Dataset environment switcher">
            <button
              type="button"
              disabled={isPending}
              aria-pressed={envState.mode === 'real'}
              onClick={() => handleSwitch('real')}
              className={`env-btn ${envState.mode === 'real' ? 'env-btn-active' : ''}`}
            >
              Real
            </button>
            {envState.demoModeEnabled && (
              <button
                type="button"
                disabled={isPending}
                aria-pressed={envState.mode === 'demo'}
                onClick={() => handleSwitch('demo')}
                className={`env-btn ${envState.mode === 'demo' ? 'env-btn-active' : ''}`}
              >
                Demo
              </button>
            )}
          </div>
          <div className="env-switcher-meta" title={envState.athleteName}>
            {envState.athleteName}
          </div>
          {(envState.matchCountsByClass.TEST > 0 || envState.matchCountsByClass.UNKNOWN > 0) && (
            <div className="env-switcher-isolated">
              Isolated: {envState.matchCountsByClass.TEST} TEST · {envState.matchCountsByClass.UNKNOWN} UNKNOWN
            </div>
          )}
          {navError && (
            <div role="alert" className="text-xs text-danger" style={{ marginTop: 'var(--space-1)' }}>
              {navError}
            </div>
          )}
        </div>

        <div style={{ padding: 'var(--space-4) var(--space-5)', borderTop: '1px solid var(--border-subtle)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
          {envState.userEmail && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)' }}>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {envState.userEmail}
              </span>
              <button
                type="button"
                disabled={isPending}
                onClick={handleSignOut}
                className="btn btn-secondary btn-sm"
              >
                Sign out
              </button>
            </div>
          )}
          <div style={{ fontSize: '10px', color: 'var(--text-tertiary)', letterSpacing: '0.04em' }}>
            ELEVN Performance System
          </div>
        </div>
      </aside>

      {/* Mobile overlay */}
      <div
        className={`sidebar-overlay ${isOpen ? 'sidebar-open' : ''}`}
        aria-hidden={!isOpen}
        onClick={() => setIsOpen(false)}
      />
    </>
  );
}
