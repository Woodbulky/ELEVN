import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function getArg(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const BASE_URL = (getArg('--baseUrl=') || 'http://127.0.0.1:3011').replace(/\/$/, '');
const PORT = Number(getArg('--cdpPort=') || '9229');
const ROUTES_FILTER = getArg('--routes=')
  ? getArg('--routes=').split(',').map((s) => s.trim()).filter(Boolean)
  : null;
const VIEWPORTS_FILTER = getArg('--viewports=')
  ? new Set(getArg('--viewports=').split(',').map((s) => s.trim()).filter(Boolean))
  : null;
const NAV_TIMEOUT_MS = Number(getArg('--navTimeoutMs=') || '15000');
const OUT_DIR = getArg('--outDir=') || path.join(process.cwd(), '.next', 'responsive-audit');
const USER_DATA_DIR =
  getArg('--userDataDir=') || path.join(OUT_DIR, `chrome-profile-${Date.now()}`);
const CHROME_PATH =
  process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(USER_DATA_DIR, { recursive: true });

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval exception',
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function waitForCdpTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const pageTarget = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (pageTarget) return pageTarget.webSocketDebuggerUrl;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for headless Chrome CDP endpoint');
}

async function navigate(cdp, urlPath) {
  const start = Date.now();
  await cdp.send('Page.navigate', { url: `${BASE_URL}${urlPath}` });
  let ready = false;
  while (Date.now() - start < NAV_TIMEOUT_MS) {
    const state = await cdp.eval('document.readyState');
    if (state === 'complete') {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) {
    throw new Error(`Navigation timeout (${NAV_TIMEOUT_MS}ms) waiting for ${urlPath}`);
  }
  // Allow client hydration & sparklines/effects to settle
  await new Promise((r) => setTimeout(r, 450));
}

async function setViewport(cdp, width, height, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  });
  await new Promise((r) => setTimeout(r, 250));
}

async function capturePng(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const target = path.join(OUT_DIR, filename);
  fs.writeFileSync(target, Buffer.from(data, 'base64'));
  return target;
}

async function main() {
  if (!fs.existsSync(CHROME_PATH)) {
    throw new Error(`Chrome executable not found at ${CHROME_PATH}`);
  }

  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      `--remote-debugging-port=${PORT}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${USER_DATA_DIR}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp = null;
  const runtimeErrors = [];
  const consoleErrors = [];
  const results = [];

  try {
    const wsUrl = await waitForCdpTarget();
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    cdp.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.method === 'Runtime.exceptionThrown') {
        runtimeErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        consoleErrors.push(msg.params.entry.text);
      }
    });

    // Ensure clean unauthenticated state before checking /login and /register
    await navigate(cdp, '/login');
    await cdp.eval(`fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})`);
    await new Promise((r) => setTimeout(r, 200));
    await setViewport(cdp, 375, 812, true);
    if (!ROUTES_FILTER || ROUTES_FILTER.includes('/login')) {
      await navigate(cdp, '/login');
      const loginMetrics = await cdp.eval(`(() => ({
        path: window.location.pathname,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        h1: document.querySelector('h1')?.textContent?.trim(),
        overflowing: document.documentElement.scrollWidth > window.innerWidth,
        clippedCount: 0,
      }))()`);
      results.push({ route: '/login', viewport: '375x812', ...loginMetrics });
    }

    // 2. Register isolated synthetic user on /register so all authenticated UI routes open cleanly
    await navigate(cdp, '/register');
    const uniqueEmail = `browser-ui-${Date.now()}@example.com`;
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#auth-name', 'Responsive Verifier');
      setVal('#auth-email', ${JSON.stringify(uniqueEmail)});
      setVal('#auth-password', 'VerifyPass2026!');
      setVal('#auth-confirm-password', 'VerifyPass2026!');
      document.querySelector('button[type="submit"]').click();
    })()`);
    // Wait for redirect to /
    for (let i = 0; i < 40; i++) {
      const pathNow = await cdp.eval('window.location.pathname');
      if (pathNow === '/') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    await new Promise((r) => setTimeout(r, 600));

    // Switch dataset scope to DEMO using mobile header toggle + sidebar switcher
    const drawerCheck = await cdp.eval(`(() => {
      const toggle = document.querySelector('.mobile-nav-toggle');
      const rect = toggle.getBoundingClientRect();
      toggle.click();
      return {
        toggleWidth: Math.round(rect.width),
        toggleHeight: Math.round(rect.height),
      };
    })()`);
    await new Promise((r) => setTimeout(r, 350));
    drawerCheck.sidebarOpenClass = await cdp.eval(`document.querySelector('#elevn-sidebar')?.classList.contains('sidebar-open')`);
    await capturePng(cdp, 'mobile-drawer-375.png');

    await cdp.eval(`(() => {
      const demoBtn = Array.from(document.querySelectorAll('.env-btn')).find((b) => b.textContent?.trim() === 'Demo');
      if (demoBtn) demoBtn.click();
    })()`);
    await new Promise((r) => setTimeout(r, 1500));

    // Close mobile drawer if still open and verify Escape dismissal
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await new Promise((r) => setTimeout(r, 250));
    drawerCheck.closedAfterEscape = await cdp.eval(`!document.querySelector('#elevn-sidebar')?.classList.contains('sidebar-open')`);

    let sampleMatchHref = null;
    let sampleMatchDetail = null;
    if (!ROUTES_FILTER || ROUTES_FILTER.some((r) => r.startsWith('/matches/'))) {
      await navigate(cdp, '/matches');
      sampleMatchHref = await cdp.eval(`(() => {
        const a = document.querySelector('a[href^="/matches/"][href$="/edit"]');
        return a ? a.getAttribute('href') : null;
      })()`);
      sampleMatchDetail = sampleMatchHref ? sampleMatchHref.replace('/edit', '') : null;
    }

    const defaultRoutes = [
      '/',
      '/matches',
      '/matches/new',
      ...(sampleMatchDetail ? [sampleMatchDetail, sampleMatchHref] : []),
      '/training',
      '/training/new',
      '/wellness',
      '/wellness/new',
      '/timeline',
      '/report',
      '/insights',
      '/profile',
    ];
    const routesToAudit = ROUTES_FILTER
      ? ROUTES_FILTER.filter((r) => r !== '/login')
      : defaultRoutes;

    const allViewports = [
      { label: '320x640', width: 320, height: 640, mobile: true },
      { label: '375x812', width: 375, height: 812, mobile: true },
      { label: '430x932', width: 430, height: 932, mobile: true },
      { label: '768x1024', width: 768, height: 1024, mobile: true },
      { label: '1024x768', width: 1024, height: 768, mobile: false },
      { label: '1280x720', width: 1280, height: 720, mobile: false },
      { label: '1440x900', width: 1440, height: 900, mobile: false },
    ];
    const viewports = VIEWPORTS_FILTER
      ? allViewports.filter((v) => VIEWPORTS_FILTER.has(v.label))
      : allViewports;

    for (const vp of viewports) {
      await setViewport(cdp, vp.width, vp.height, vp.mobile);
      for (const route of routesToAudit) {
        await navigate(cdp, route);
        const audit = await cdp.eval(`(() => {
          const docW = document.documentElement.scrollWidth;
          const winW = window.innerWidth;
          const topbar = document.querySelector('.mobile-topbar');
          const topbarVisible = topbar ? getComputedStyle(topbar).display !== 'none' : false;
          const toggle = document.querySelector('.mobile-nav-toggle');
          const toggleRect = toggle ? toggle.getBoundingClientRect() : null;
          const h1Text = document.querySelector('h1')?.textContent?.trim() || '';
          const h1Clip = document.querySelector('h1')
            ? document.querySelector('h1').getBoundingClientRect().right > winW + 2
            : false;
          const mainContent = document.querySelector('.app-content') || document.body;
          const clippedElements = [];
          if (mainContent) {
            for (const el of mainContent.querySelectorAll('.card, .card-glass, .evidence-panel, .form-section, input, select, button, h1, h2')) {
              const r = el.getBoundingClientRect();
              if (r.width === 0 || r.height === 0) continue;
              if (el.closest('.tabs')) continue;
              if (r.right > winW + 2 || r.left < -2) {
                clippedElements.push({
                  tag: el.tagName.toLowerCase(),
                  cls: String(el.className || '').slice(0, 40),
                  left: Math.round(r.left),
                  right: Math.round(r.right),
                  winW,
                });
              }
            }
          }
          return {
            path: window.location.pathname,
            scrollWidth: docW,
            innerWidth: winW,
            overflowing: docW > winW,
            clippedCount: clippedElements.length,
            clippedElements: clippedElements.slice(0, 3),
            topbarVisible,
            toggleMinSizeOk: !topbarVisible || (toggleRect && toggleRect.width >= 44 && toggleRect.height >= 44),
            h1Text,
            h1Clip,
          };
        })()`);

        results.push({ route, viewport: vp.label, ...audit });

        // Capture key screenshots across mobile, tablet, desktop
        if (vp.label === '375x812' && route === '/') await capturePng(cdp, 'dashboard-375.png');
        if (vp.label === '1440x900' && route === '/') await capturePng(cdp, 'dashboard-1440.png');
        if (vp.label === '320x640' && route === '/matches') await capturePng(cdp, 'matches-320.png');
        if (vp.label === '375x812' && route === '/matches/new') await capturePng(cdp, 'match-form-375.png');
        if (vp.label === '375x812' && route === '/wellness/new') await capturePng(cdp, 'wellness-375.png');
        if (vp.label === '375x812' && route === '/report') await capturePng(cdp, 'report-375.png');
        if (vp.label === '375x812' && route === '/insights') await capturePng(cdp, 'intelligence-375.png');
        if (vp.label === '1280x720' && route === '/insights') await capturePng(cdp, 'intelligence-1280.png');
        if (vp.label === '768x1024' && route === '/profile') await capturePng(cdp, 'profile-768.png');
      }
    }

    // 3. Test interactive tabs & form validation unless targeted run skips them
    let matchTabInteraction = { skipped: true };
    let wellnessInteraction = { skipped: true };
    if (!ROUTES_FILTER) {
      await setViewport(cdp, 375, 812, true);
      await navigate(cdp, '/matches/new');
      await cdp.eval(`(() => {
        const saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Save Match'));
        saveBtn?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 200));
      const validationErrorCount = await cdp.eval(`document.querySelectorAll('.form-error').length`);
      await cdp.eval(`(() => {
        const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
        const battingTab = tabs.find((t) => t.textContent?.includes('Batting'));
        battingTab?.click();
      })()`);
      await new Promise((r) => setTimeout(r, 200));
      matchTabInteraction = {
        skipped: false,
        validationErrorCount,
        battingTabSelectedAfterClick: await cdp.eval(`document.querySelector('#match-tab-batting')?.getAttribute('aria-selected')`),
        overflowAfterValidation: await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`),
      };

      await navigate(cdp, '/wellness/new');
      await cdp.eval(`document.querySelector('#tab-recovery')?.click()`);
      await new Promise((r) => setTimeout(r, 150));
      const recoverySelected = await cdp.eval(`document.querySelector('#tab-recovery')?.getAttribute('aria-selected')`);
      await cdp.eval(`document.querySelector('#tab-nutrition')?.click()`);
      await new Promise((r) => setTimeout(r, 150));
      wellnessInteraction = {
        skipped: false,
        recoverySelected,
        nutSelected: await cdp.eval(`document.querySelector('#tab-nutrition')?.getAttribute('aria-selected')`),
        hasFiberInput: await cdp.eval(`Boolean(document.querySelector('#nut-fiber'))`),
        overflowAfterTabs: await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`),
      };
    }

    const overflows = results.filter((r) => r.overflowing);
    const clipped = results.filter((r) => (r.clippedCount || 0) > 0);
    const h1Clips = results.filter((r) => r.h1Clip);
    const badRedirects = results.filter((r) => r.path !== '/login' && r.route !== r.path && !r.route.startsWith(r.path));
    const tinyToggles = results.filter((r) => r.toggleMinSizeOk === false);

    console.log(
      JSON.stringify(
        {
          totalChecks: results.length,
          overflowCount: overflows.length,
          clippedCount: clipped.length,
          overflows,
          clipped,
          h1Clips,
          tinyToggles,
          badRedirects,
          drawerCheck,
          matchTabInteraction,
          wellnessInteraction,
          runtimeErrors,
          consoleErrors,
          outDir: OUT_DIR,
        },
        null,
        2,
      ),
    );

    if (
      overflows.length > 0 ||
      clipped.length > 0 ||
      h1Clips.length > 0 ||
      tinyToggles.length > 0 ||
      runtimeErrors.length > 0
    ) {
      process.exitCode = 1;
    }
  } finally {
    cdp?.close();
    chrome.kill();
    // Clean ephemeral Chrome profile dir if created dynamically
    if (!getArg('--userDataDir=')) {
      try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch {}
    }
  }
}

main().catch((err) => {
  console.error('BROWSER VERIFY ERROR:', err);
  process.exit(1);
});
