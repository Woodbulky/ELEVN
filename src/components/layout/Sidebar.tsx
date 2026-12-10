'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { switchEnvironment, type EnvironmentStateSummary } from '@/actions/environment';
import { SafeLink } from '@/components/navigation/SafeLink';
import { useOptionalUnsavedChanges } from '@/components/navigation/UnsavedChangesContext';
import { getRouteSectionLabel } from '@/lib/navigation/safe-return';
import {
  ACCOUNT_LINKS,
  LOG_ACTIONS,
  NAV_SECTIONS,
  getActiveSection,
} from '@/lib/navigation/sections';
import { CloseIcon, MenuIcon, PlusIcon } from '@/components/ui/Icons';
import { getSafeUiErrorMessage, safeFetchJson } from '@/lib/errors/client-fetch';
import { checkBrowserOfflineNow, notifyServiceWorkerLogout } from '@/components/pwa/PwaProvider';
import { initialsFor } from '@/lib/format';
import type { EnvironmentMode } from '@/types';

/** Closes an open <details> popover on outside click, Escape, or route change. */
function useDismissableMenu(pathname: string | null) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onPointer = (e: PointerEvent) => {
      if (el.open && !el.contains(e.target as Node)) el.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && el.open) {
        el.open = false;
        el.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, []);
  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);
  return ref;
}

/**
 * Application shell: header with five primary sections, a global "Log" menu,
 * a data-scope indicator, an account menu (profile, Real/Demo switch, sign out)
 * and an accessible drawer for tablet and mobile widths.
 *
 * File and export name are kept for backward compatibility.
 */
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
  const logMenuRef = useDismissableMenu(pathname);
  const accountMenuRef = useDismissableMenu(pathname);
  const scopeMenuRef = useDismissableMenu(pathname);

  const activeSection = getActiveSection(pathname);
  const currentSectionLabel = getRouteSectionLabel(pathname);
  const isDemo = envState.mode === 'demo';
  const displayName = envState.userName || envState.athleteName || 'Athlete';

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

  function closeMenus() {
    setIsOpen(false);
    for (const ref of [logMenuRef, accountMenuRef, scopeMenuRef]) {
      if (ref.current) ref.current.open = false;
    }
  }

  function executeSwitch(target: EnvironmentMode) {
    if (checkBrowserOfflineNow()) {
      setNavError('You are offline. Reconnect before switching between real and demo data.');
      return;
    }
    setNavError('');
    startTransition(async () => {
      try {
        const res = await switchEnvironment(target);
        if (res.success) {
          closeMenus();
          router.refresh();
        } else {
          setNavError(getSafeUiErrorMessage(res.error, 'Could not switch data set.'));
        }
      } catch (err) {
        setNavError(getSafeUiErrorMessage(err, 'Unable to switch data set right now.'));
      }
    });
  }

  function handleSwitch(target: EnvironmentMode) {
    if (target === envState.mode || isPending) return;
    if (unsaved) {
      unsaved.confirmIfDirty(
        () => executeSwitch(target),
        'Switching between real and demo data reloads this page and discards unsaved form edits.'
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
      closeMenus();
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

  const envSwitcher = (
    <div className="env-switcher">
      <div className="env-switcher-label">
        <span>Data set</span>
        <span className={`badge ${isDemo ? 'badge-gold' : 'badge-green'}`}>{isDemo ? 'Demo' : 'Real'}</span>
      </div>
      <div className="env-switcher-buttons" role="group" aria-label="Switch between real and demo data">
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
            aria-pressed={isDemo}
            onClick={() => handleSwitch('demo')}
            className={`env-btn ${isDemo ? 'env-btn-active' : ''}`}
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
          Kept out of analysis: {envState.matchCountsByClass.TEST} test · {envState.matchCountsByClass.UNKNOWN} unclassified
        </div>
      )}
      {navError && (
        <div role="alert" className="text-xs text-danger">
          {navError}
        </div>
      )}
    </div>
  );

  return (
    <>
      <header className="mobile-topbar">
        <SafeLink href="/" className="mobile-topbar-brand" aria-label="ELEVN overview" onBeforeNavigate={closeMenus}>
          ELEVN
        </SafeLink>
        <span className="mobile-topbar-section">{currentSectionLabel}</span>

        <nav className="topnav" aria-label="Primary">
          {NAV_SECTIONS.map((section) => (
            <SafeLink
              key={section.key}
              href={section.href}
              aria-current={activeSection?.key === section.key ? 'page' : undefined}
            >
              {section.label}
            </SafeLink>
          ))}
        </nav>

        <div className="header-actions">
          <details className="menu" ref={scopeMenuRef}>
            <summary
              className={`scope-indicator ${isDemo ? 'scope-indicator-demo' : ''}`}
              aria-label={isDemo ? 'Viewing demo data. Show details' : 'Viewing real data. Show details'}
            >
              {isDemo ? 'Demo data' : 'Real data'}
            </summary>
            <div className="menu-panel" style={{ width: 300 }}>
              <div className="menu-label">{isDemo ? 'You are viewing demo data' : 'You are viewing your own data'}</div>
              <p className="menu-hint">
                {isDemo
                  ? `Every page shows the separate demo athlete (${envState.athleteName}). Demo records never mix with your real records, and test or unclassified records are always left out of analysis.`
                  : 'Every page shows only your real records. Demo, test and unclassified records are kept separate and never enter your analysis.'}
              </p>
              <div className="menu-divider" />
              {envSwitcher}
            </div>
          </details>

          <details className="menu" ref={logMenuRef}>
            <summary className="btn btn-primary btn-sm" aria-label="Log activity">
              <PlusIcon size={14} />
              <span className="log-menu-label">Log</span>
            </summary>
            <div className="menu-panel">
              {LOG_ACTIONS.map((action) => (
                <SafeLink key={action.href} href={action.href} onBeforeNavigate={closeMenus}>
                  <span>
                    <span style={{ display: 'block' }}>{action.label}</span>
                    <span className="text-xs text-secondary" style={{ fontWeight: 400 }}>{action.description}</span>
                  </span>
                </SafeLink>
              ))}
            </div>
          </details>

          <details className="menu menu-account" ref={accountMenuRef}>
            <summary className="avatar-button" aria-label={`Account menu for ${displayName}`}>
              {initialsFor(displayName)}
            </summary>
            <div className="menu-panel" style={{ width: 280 }}>
              <div className="menu-label" style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: 'var(--text-base)' }}>
                {displayName}
              </div>
              {envState.userEmail && <div className="menu-hint" style={{ paddingTop: 0 }}>{envState.userEmail}</div>}
              <div className="menu-divider" />
              {ACCOUNT_LINKS.map((link) => (
                <SafeLink
                  key={link.href}
                  href={link.href}
                  onBeforeNavigate={closeMenus}
                  aria-current={pathname === '/profile' && link.href === '/profile' ? 'page' : undefined}
                >
                  {link.label}
                </SafeLink>
              ))}
              <div className="menu-divider" />
              {envSwitcher}
              <div className="menu-divider" />
              {envState.userEmail && (
                <button type="button" className="menu-item" disabled={isPending} onClick={handleSignOut}>
                  Sign out
                </button>
              )}
            </div>
          </details>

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
        </div>
      </header>

      <aside
        ref={sidebarRef}
        id="elevn-sidebar"
        className={`sidebar ${isOpen ? 'sidebar-open' : ''}`}
        aria-label="Navigation menu"
      >
        <div className="sidebar-brand">
          <div>
            <div className="sidebar-logo">ELEVN</div>
            <div className="sidebar-tagline">{displayName}</div>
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
          {NAV_SECTIONS.map((section) => {
            const links = section.children ?? [{ href: section.href, label: section.label }];
            return (
              <div key={section.key} className="nav-section">
                {section.children && <div className="nav-section-title">{section.label}</div>}
                {links.map((item) => {
                  const itemPath = item.href.split('?')[0];
                  const active =
                    item.href.includes('?')
                      ? false
                      : itemPath === '/'
                        ? pathname === '/'
                        : pathname === itemPath || (pathname?.startsWith(`${itemPath}/`) ?? false);
                  return (
                    <SafeLink
                      key={item.href}
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={`nav-link ${active ? 'nav-link-active' : ''}`}
                      onBeforeNavigate={() => setIsOpen(false)}
                    >
                      <span>{item.label}</span>
                    </SafeLink>
                  );
                })}
              </div>
            );
          })}
          <div className="nav-section">
            <div className="nav-section-title">Log</div>
            {LOG_ACTIONS.map((action) => (
              <SafeLink key={action.href} href={action.href} className="nav-link" onBeforeNavigate={() => setIsOpen(false)}>
                <PlusIcon size={14} />
                <span>{action.label}</span>
              </SafeLink>
            ))}
          </div>
          <div className="nav-section">
            <div className="nav-section-title">Account</div>
            {ACCOUNT_LINKS.map((link) => (
              <SafeLink key={link.href} href={link.href} className="nav-link" onBeforeNavigate={() => setIsOpen(false)}>
                <span>{link.label}</span>
              </SafeLink>
            ))}
          </div>
        </nav>

        <div style={{ borderTop: '1px solid var(--border-subtle)', padding: 'var(--space-2) 0' }}>
          {envSwitcher}
          {envState.userEmail && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)', padding: 'var(--space-2) var(--space-3)' }}>
              <span className="text-xs text-secondary" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {envState.userEmail}
              </span>
              <button type="button" disabled={isPending} onClick={handleSignOut} className="btn btn-secondary btn-sm">
                Sign out
              </button>
            </div>
          )}
        </div>
      </aside>

      <div
        className={`sidebar-overlay ${isOpen ? 'sidebar-open' : ''}`}
        aria-hidden={!isOpen}
        onClick={() => setIsOpen(false)}
      />
    </>
  );
}
