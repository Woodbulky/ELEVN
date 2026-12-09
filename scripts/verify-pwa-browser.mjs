import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function getArg(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const BASE_URL = (getArg('--baseUrl=') || 'http://127.0.0.1:3012').replace(/\/$/, '');
const CDP_PORT = Number(getArg('--cdpPort=') || '9233');
const NAV_TIMEOUT_MS = Number(getArg('--navTimeoutMs=') || '30000');
const OUT_DIR = getArg('--outDir=') || path.join(process.cwd(), '.next', 'pwa-audit');
const USER_DATA_DIR = path.join(OUT_DIR, `chrome-profile-${Date.now()}`);
const CHROME_PATH =
  process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(USER_DATA_DIR, { recursive: true });

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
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
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval error');
    }
    return res.result?.value;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

async function waitForServiceWorkerTarget(baseUrl) {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const sw = list.find(
          (t) => t.type === 'service_worker' && String(t.url || '').startsWith(baseUrl) && t.webSocketDebuggerUrl
        );
        if (sw) return sw.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

async function waitForCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (target) return target.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for Chrome CDP endpoint');
}

async function navigate(cdp, urlPath) {
  const start = Date.now();
  await cdp.send('Page.navigate', { url: `${BASE_URL}${urlPath}` });
  while (Date.now() - start < NAV_TIMEOUT_MS) {
    const state = await cdp.eval('document.readyState');
    if (state === 'complete') {
      await new Promise((r) => setTimeout(r, 450));
      return;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Navigation timeout for ${urlPath}`);
}

async function waitForCondition(cdp, expr, timeoutMs = 20000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.eval(expr);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`);
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  if (!fs.existsSync(CHROME_PATH)) throw new Error(`Chrome not found at ${CHROME_PATH}`);

  // 1. Public HTTP header & endpoint audit (unauthenticated)
  const manifestRes = await fetch(`${BASE_URL}/manifest.webmanifest`);
  assert(manifestRes.status === 200, `Expected manifest HTTP 200, got ${manifestRes.status}`);
  const manifestJson = await manifestRes.json();
  assert(manifestJson.name === 'ELEVN' && manifestJson.short_name === 'ELEVN', 'Manifest name/short_name must be ELEVN');
  assert(manifestJson.display === 'standalone', 'Manifest display must be standalone');

  for (const icon of manifestJson.icons || []) {
    const ir = await fetch(`${BASE_URL}${icon.src}`);
    assert(ir.status === 200, `Manifest icon ${icon.src} must return 200`);
  }
  const appleRes = await fetch(`${BASE_URL}/apple-touch-icon.png`);
  assert(appleRes.status === 200, 'apple-touch-icon.png must return 200');
  const favRes = await fetch(`${BASE_URL}/favicon.ico`);
  assert(favRes.status === 200, 'favicon.ico must return 200');

  const swRes = await fetch(`${BASE_URL}/sw.js`);
  assert(swRes.status === 200, 'sw.js must return 200');
  assert(swRes.headers.get('service-worker-allowed') === '/', 'Service-Worker-Allowed header must be /');
  assert((swRes.headers.get('cache-control') || '').includes('no-store'), 'sw.js Cache-Control must include no-store');

  const apiUnauth = await fetch(`${BASE_URL}/api/analytics/cricket`);
  assert(apiUnauth.status === 401, `Protected analytics API must stay 401 unauthenticated, got ${apiUnauth.status}`);

  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      `--remote-debugging-port=${CDP_PORT}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${USER_DATA_DIR}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let cdp = null;
  let swCdp = null;
  const runtimeErrors = [];

  try {
    const wsUrl = await waitForCdp();
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    cdp.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.method === 'Runtime.exceptionThrown') {
        runtimeErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      }
    });

    // 2. Register synthetic athlete on isolated test DB & switch to Demo scope
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await navigate(cdp, '/register');
    const regEmail = `pwa-test-${Date.now()}@example.com`;
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#auth-name', 'PWA Tester');
      setVal('#auth-email', ${JSON.stringify(regEmail)});
      setVal('#auth-password', 'PwaTest2026!');
      setVal('#auth-confirm-password', 'PwaTest2026!');
      document.querySelector('button[type="submit"]').click();
    })()`);
    await waitForCondition(cdp, `window.location.pathname === '/'`, 20000, 'auth redirect');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval(`Array.from(document.querySelectorAll('.env-btn')).find(b => b.textContent.trim() === 'Demo')?.click()`);
    await new Promise((r) => setTimeout(r, 1200));

    // 3. Wait for Service Worker activation & verify Cache Storage isolation (no authenticated pages or API responses cached)
    const swState = await waitForCondition(
      cdp,
      `(async () => {
        if (!('serviceWorker' in navigator)) return null;
        const reg = await navigator.serviceWorker.getRegistration('/');
        const ready = reg && (reg.active?.state === 'activated' || navigator.serviceWorker.controller);
        return ready ? { scope: reg.scope, activeState: reg.active?.state || null } : null;
      })()`,
      20000,
      'service worker activation'
    );

    // Reload once so SW takes full controller ownership of client tab
    await navigate(cdp, '/matches/new');
    const swWsUrl = await waitForServiceWorkerTarget(BASE_URL);
    if (swWsUrl) {
      swCdp = new CdpClient(swWsUrl);
      await swCdp.connect();
      await swCdp.send('Network.enable');
    }
    const cacheAudit = await cdp.eval(`(async () => {
      const names = await caches.keys();
      const entries = [];
      let offlineText = '';
      for (const n of names) {
        const c = await caches.open(n);
        const reqs = await c.keys();
        for (const r of reqs) {
          const p = new URL(r.url).pathname;
          entries.push({ cache: n, path: p });
          if (p === '/offline') {
            const resp = await c.match(r);
            if (resp) offlineText = await resp.text();
          }
        }
      }
      return {
        hasController: Boolean(navigator.serviceWorker.controller),
        cacheNames: names,
        cachedPaths: entries.map(e => e.path),
        offlineContainsUserEmail: offlineText.includes(${JSON.stringify(regEmail)}),
        offlineContainsDemoBanner: offlineText.includes('DEMO SANDBOX'),
      };
    })()`);

    assert(cacheAudit.hasController, 'Service Worker must control the active page after reload');
    assert(cacheAudit.cachedPaths.includes('/offline'), 'SW must precache /offline shell');
    assert(!cacheAudit.offlineContainsUserEmail, 'Cached /offline shell MUST NOT contain user email');
    assert(!cacheAudit.offlineContainsDemoBanner, 'Cached /offline shell MUST NOT contain authenticated session banners');
    for (const p of cacheAudit.cachedPaths) {
      assert(!p.startsWith('/api/'), `SW must NEVER cache API path: ${p}`);
      assert(p !== '/' && p !== '/matches' && p !== '/profile', `SW must NEVER cache authenticated document HTML: ${p}`);
    }

    // 4. Native Chromium Installability check
    const installResult = await cdp.send('Page.getInstallabilityErrors');
    const installErrors = installResult?.installabilityErrors || [];

    // 5. Real Network Offline Test: unsaved form preservation + offline block + offline fallback page + online recovery
    await cdp.eval(`(() => {
      const opp = document.querySelector('#match-opponent');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(opp, 'Offline Guard XI');
      opp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    if (swCdp) {
      await swCdp.send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      });
    }
    await cdp.eval(`window.dispatchEvent(new Event('offline'))`);
    await new Promise((r) => setTimeout(r, 250));

    const offlineBannerVisible = await cdp.eval(`document.body.innerText.includes('Offline mode') && document.body.innerText.includes('Unsaved Offline Draft')`);
    assert(offlineBannerVisible, 'Offline connectivity banner and form draft notice must render when offline');

    // Fill required fields and attempt save while offline -> must NOT submit or erase input
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#match-own-team', 'ELEVN XI');
      setVal('#match-venue', 'Central Ground');
      Array.from(document.querySelectorAll('.mi-chip')).find(b => b.textContent.trim() === 'Leather')?.click();
      Array.from(document.querySelectorAll('.mi-chip')).find(b => b.textContent.trim() === 'Ground')?.click();
      Array.from(document.querySelectorAll('.mi-chip')).find(b => b.textContent.trim() === 'Turf')?.click();
      Array.from(document.querySelectorAll('.mi-chip')).find(b => b.textContent.trim() === 'Won')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 120));
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save Match'))?.click()`);
    await new Promise((r) => setTimeout(r, 250));

    const postOfflineSubmit = await cdp.eval(`({
      opponentStillPreserved: document.querySelector('#match-opponent')?.value === 'Offline Guard XI',
      showsOfflineError: document.body.innerText.includes('match record was NOT saved'),
      stayedOnPage: window.location.pathname === '/matches/new',
    })`);
    assert(postOfflineSubmit.opponentStillPreserved, 'Form input must remain preserved after offline submit block');
    assert(postOfflineSubmit.showsOfflineError, 'Offline submit must explain record was NOT saved');
    assert(postOfflineSubmit.stayedOnPage, 'Failed offline submit must remain on current form tab');

    // Navigate while genuinely offline -> must receive cached ELEVN /offline fallback page
    await navigate(cdp, '/training');
    const offlineFallbackCheck = await cdp.eval(`({
      heading: document.querySelector('h1')?.textContent?.trim() || '',
      hasIntegrityNote: document.body.innerText.includes('Data Integrity Protection Active'),
    })`);
    assert(offlineFallbackCheck.heading === 'You Are Currently Offline', `Expected ELEVN offline fallback, got ${offlineFallbackCheck.heading}`);
    assert(offlineFallbackCheck.hasIntegrityNote, 'Offline fallback must display data integrity protection notice');

    // Reconnect network -> check reconnection status + /profile App Readiness card
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    if (swCdp) {
      await swCdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    }
    await navigate(cdp, '/profile');
    await waitForCondition(
      cdp,
      `document.querySelector('#pwa-section')?.textContent?.includes('SW Active')`,
      10000,
      'SW Active badge in #pwa-section'
    );

    // Emulate real offline -> online recovery on /profile
    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await waitForCondition(cdp, `document.body.textContent?.includes('Offline mode')`, 5000, 'Offline mode banner on /profile');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await waitForCondition(cdp, `document.body.textContent?.includes('Connection restored')`, 5000, 'Connection restored banner');

    const profilePwaCheck = await cdp.eval(`({
      hasInstallCard: Boolean(document.querySelector('#pwa-section')),
      hasSwActiveBadge: Boolean(document.querySelector('#pwa-section')?.textContent?.includes('SW Active')),
      hasReconnectedBanner: Boolean(document.body.textContent?.includes('Connection restored')),
      desktopOverflow: document.documentElement.scrollWidth > window.innerWidth,
    })`);
    assert(profilePwaCheck.hasInstallCard && profilePwaCheck.hasSwActiveBadge, 'Profile must display PWA App Readiness card with SW Active status');
    assert(profilePwaCheck.hasReconnectedBanner, 'Transitioning offline -> online must display Connection restored banner');
    assert(!profilePwaCheck.desktopOverflow, 'Profile PWA card must not overflow desktop viewport');

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 200));
    const mobileOverflow = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`);
    assert(!mobileOverflow, 'Profile PWA card must not overflow 375px mobile viewport');

    console.log(
      JSON.stringify(
        {
          ok: true,
          manifest: { name: manifestJson.name, display: manifestJson.display, iconsCount: manifestJson.icons.length },
          swState,
          cacheAudit,
          installabilityErrors: installErrors,
          offlineBannerVisible,
          postOfflineSubmit,
          offlineFallbackCheck,
          profilePwaCheck,
          swTargetAttached: Boolean(swCdp),
          mobileOverflow,
          runtimeErrors,
        },
        null,
        2
      )
    );
    if (runtimeErrors.length > 0) process.exitCode = 1;
  } finally {
    swCdp?.close();
    cdp?.close();
    try { chrome.kill('SIGKILL'); } catch {}
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('PWA BROWSER VERIFY ERROR:', err);
  process.exit(1);
});
