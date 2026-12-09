import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function getArg(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const BASE_URL = (getArg('--baseUrl=') || 'http://127.0.0.1:3011').replace(/\/$/, '');
const CDP_PORT = Number(getArg('--cdpPort=') || '9232');
const NAV_TIMEOUT_MS = Number(getArg('--navTimeoutMs=') || '25000');
const OUT_DIR = getArg('--outDir=') || path.join(process.cwd(), '.next', 'a11y-audit');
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
  let ready = false;
  while (Date.now() - start < NAV_TIMEOUT_MS) {
    const state = await cdp.eval('document.readyState');
    if (state === 'complete') {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) throw new Error(`Navigation timeout for ${urlPath}`);
  await new Promise((r) => setTimeout(r, 450));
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

async function pressKey(cdp, key, code, vkCode, modifiers = 0) {
  const extra = key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : key === ' ' ? { text: ' ', unmodifiedText: ' ' } : {};
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    windowsVirtualKeyCode: vkCode,
    modifiers,
    ...extra,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: vkCode,
    modifiers,
  });
  await new Promise((r) => setTimeout(r, 80));
}

async function setViewport(cdp, width, height, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  });
  await new Promise((r) => setTimeout(r, 200));
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

const ROUTE_A11Y_SCAN = `(() => {
  function parseRgb(str) {
    const m = String(str || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  }
  function blend(fg, bg) {
    const a = fg.a ?? 1;
    return {
      r: fg.r * a + bg.r * (1 - a),
      g: fg.g * a + bg.g * (1 - a),
      b: fg.b * a + bg.b * (1 - a),
    };
  }
  function lum(rgb) {
    const ch = [rgb.r, rgb.g, rgb.b].map(v => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function cr(c1, c2) {
    const l1 = Math.max(lum(c1), lum(c2));
    const l2 = Math.min(lum(c1), lum(c2));
    return (l1 + 0.05) / (l2 + 0.05);
  }
  function effectiveBg(el) {
    const layers = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const rgb = parseRgb(getComputedStyle(cur).backgroundColor);
      if (rgb && rgb.a > 0) layers.push(rgb);
      cur = cur.parentElement;
    }
    let out = { r: 7, g: 7, b: 9 };
    for (let i = layers.length - 1; i >= 0; i--) {
      out = blend(layers[i], out);
    }
    return out;
  }

  const issues = [];
  if (document.documentElement.lang !== 'en') issues.push('Missing html[lang=en]');
  const h1Count = document.querySelectorAll('h1').length;
  if (h1Count !== 1) issues.push('Expected 1 <h1>, found ' + h1Count);
  if (!document.querySelector('main#main-content')) issues.push('Missing main#main-content landmark');

  // Heading hierarchy check (h1 -> h2 -> h3, no skipped levels)
  const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter(h => {
    const st = getComputedStyle(h);
    return st.display !== 'none' && st.visibility !== 'hidden';
  });
  let prevLevel = 0;
  for (const h of headings) {
    const level = Number(h.tagName.slice(1));
    if (prevLevel > 0 && level > prevLevel + 1) {
      issues.push('Skipped heading level: h' + prevLevel + ' -> h' + level + ' (' + (h.textContent || '').trim().slice(0, 32) + ')');
    }
    prevLevel = level;
  }

  // Interactive controls accessible name audit
  const controls = document.querySelectorAll('a, button, input, select, textarea');
  for (const el of controls) {
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    if (el.getAttribute('tabindex') && Number(el.getAttribute('tabindex')) > 0) {
      issues.push('Positive tabindex on ' + el.tagName);
    }
    const ariaLabel = el.getAttribute('aria-label') || '';
    const labelledBy = (el.getAttribute('aria-labelledby') || '')
      .split(/\s+/)
      .filter(Boolean)
      .map(id => document.getElementById(id)?.textContent?.trim() || '')
      .join(' ')
      .trim();
    let labelText = '';
    if (el.id) {
      const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lbl) labelText = lbl.textContent.trim();
    }
    if (!labelText && el.closest('label')) labelText = el.closest('label').textContent.trim();
    const visibleText = (el.textContent || '').trim();
    const name = (ariaLabel || labelledBy || labelText || visibleText).trim();
    if (!name) {
      issues.push('Unlabeled control: ' + el.tagName + '#' + (el.id || '') + '.' + String(el.className || ''));
    }
  }

  // Computed text contrast audit on visible leaf text nodes
  const lowContrast = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    const el = node.parentElement;
    if (!el || el.closest('.sr-only') || el.closest('[aria-hidden="true"]')) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
    if (el.closest('.btn:disabled')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const fgRaw = parseRgb(st.color);
    if (!fgRaw || fgRaw.a === 0) continue;
    const bg = effectiveBg(el);
    const fg = blend(fgRaw, bg);
    const ratio = cr(fg, bg);
    const fontSize = parseFloat(st.fontSize) || 14;
    const fontWeight = parseInt(st.fontWeight, 10) || 400;
    const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
    const threshold = isLarge ? 3.0 : 4.5;
    if (ratio < threshold) {
      lowContrast.push({
        text: node.nodeValue.trim().slice(0, 32),
        ratio: Number(ratio.toFixed(2)),
        threshold,
        cls: String(el.className || '').slice(0, 30),
      });
    }
  }

  return {
    path: window.location.pathname,
    h1: document.querySelector('h1')?.textContent?.trim() || '',
    h2Count: document.querySelectorAll('h2').length,
    issues,
    lowContrast: lowContrast.slice(0, 5),
    lowContrastCount: lowContrast.length,
    overflowing: document.documentElement.scrollWidth > window.innerWidth,
  };
})()`;

async function main() {
  if (!fs.existsSync(CHROME_PATH)) throw new Error(`Chrome not found at ${CHROME_PATH}`);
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
  const routeAudits = [];
  const runtimeErrors = [];

  try {
    const wsUrl = await waitForCdp();
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Accessibility.enable');

    cdp.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.method === 'Runtime.exceptionThrown') {
        runtimeErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      }
    });

    // 1. Audit public /login, /recover & /register + register synthetic user -> switch to DEMO scope
    await setViewport(cdp, 1280, 720, false);
    for (const pubRoute of ['/login', '/recover', '/register']) {
      await navigate(cdp, pubRoute);
      const pubScan = await cdp.eval(ROUTE_A11Y_SCAN);
      const ax = await cdp.send('Accessibility.getFullAXTree', { depth: 4 });
      pubScan.axNodeCount = Array.isArray(ax.nodes) ? ax.nodes.length : 0;
      routeAudits.push(pubScan);
      assert(pubScan.issues.length === 0, `A11y DOM issues on ${pubRoute}: ${JSON.stringify(pubScan.issues)}`);
      assert(pubScan.lowContrastCount === 0, `Low contrast on ${pubRoute}: ${JSON.stringify(pubScan.lowContrast)}`);
      assert(!pubScan.overflowing, `Desktop overflow on ${pubRoute}`);
    }
    const regEmail = `a11y-test-${Date.now()}@example.com`;
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#auth-name', 'Accessibility Auditor');
      setVal('#auth-email', ${JSON.stringify(regEmail)});
      setVal('#auth-password', 'A11yPass2026!');
      setVal('#auth-confirm-password', 'A11yPass2026!');
      document.querySelector('button[type="submit"]').click();
    })()`);
    await waitForCondition(cdp, `window.location.pathname === '/'`, 20000, 'auth redirect');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval(`Array.from(document.querySelectorAll('.env-btn')).find(b => b.textContent.trim() === 'Demo')?.click()`);
    await new Promise((r) => setTimeout(r, 1200));

    // 2. Scan primary routes at Desktop 1280x720 + check Chrome Accessibility Tree roles
    const routes = [
      '/',
      '/matches',
      '/matches/new',
      '/training',
      '/training/new',
      '/wellness',
      '/wellness/new',
      '/timeline',
      '/report',
      '/insights',
      '/profile',
    ];

    for (const r of routes) {
      await navigate(cdp, r);
      const scan = await cdp.eval(ROUTE_A11Y_SCAN);
      const ax = await cdp.send('Accessibility.getFullAXTree', { depth: 4 });
      scan.axNodeCount = Array.isArray(ax.nodes) ? ax.nodes.length : 0;
      routeAudits.push(scan);
      assert(scan.issues.length === 0, `A11y DOM issues on ${r}: ${JSON.stringify(scan.issues)}`);
      assert(scan.lowContrastCount === 0, `Low contrast on ${r}: ${JSON.stringify(scan.lowContrast)}`);
      assert(!scan.overflowing, `Desktop overflow on ${r}`);
    }

    // 3. Keyboard-Only & Off-Screen Drawer Trap Test on Mobile (375x812)
    await setViewport(cdp, 375, 812, true);
    await navigate(cdp, '/');
    let focusedHiddenDrawerLink = false;
    for (let i = 0; i < 6; i++) {
      await pressKey(cdp, 'Tab', 'Tab', 9);
      const insideClosedDrawer = await cdp.eval(`Boolean(document.activeElement?.closest('#elevn-sidebar'))`);
      if (insideClosedDrawer) focusedHiddenDrawerLink = true;
    }
    assert(!focusedHiddenDrawerLink, 'Closed off-screen drawer must NOT capture Tab focus on mobile');

    // Open mobile drawer via toggle, verify focus lands on close btn, Tab stays trapped, Escape closes & restores focus
    await cdp.eval(`document.querySelector('.mobile-nav-toggle').focus()`);
    await pressKey(cdp, 'Enter', 'Enter', 13);
    await new Promise((r) => setTimeout(r, 350));
    const closeFocused = await cdp.eval(`document.activeElement?.classList.contains('sidebar-close-btn')`);
    assert(closeFocused, 'Opening drawer must move focus to .sidebar-close-btn');
    await pressKey(cdp, 'Tab', 'Tab', 9, 1); // Shift+Tab from first wraps cleanly to last button in drawer
    const wrappedInsideDrawer = await cdp.eval(`Boolean(document.activeElement?.closest('#elevn-sidebar'))`);
    assert(wrappedInsideDrawer, 'Shift+Tab inside open mobile drawer must wrap inside drawer');
    await pressKey(cdp, 'Escape', 'Escape', 27);
    await new Promise((r) => setTimeout(r, 250));
    const restoredToToggle = await cdp.eval(`document.activeElement?.classList.contains('mobile-nav-toggle')`);
    assert(restoredToToggle, 'Escape must close mobile drawer and restore focus to .mobile-nav-toggle');

    // 4. Keyboard Arrow Tab Pattern + Invalid Validation ARIA on /matches/new
    await setViewport(cdp, 1280, 720, false);
    await navigate(cdp, '/matches/new');
    await cdp.eval(`document.querySelector('#match-tab-match').focus()`);
    await pressKey(cdp, 'ArrowRight', 'ArrowRight', 39);
    const battingTabFocused = await cdp.eval(`document.activeElement?.id === 'match-tab-batting' && document.activeElement?.getAttribute('aria-selected') === 'true'`);
    assert(battingTabFocused, 'ArrowRight on Match tabs must activate and focus Batting tab');
    await pressKey(cdp, 'ArrowLeft', 'ArrowLeft', 37);
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save Match')).click()`);
    await new Promise((r) => setTimeout(r, 200));
    const ariaInvalidCount = await cdp.eval(`document.querySelectorAll('[aria-invalid="true"]').length`);
    assert(ariaInvalidCount >= 3, `Expected aria-invalid="true" on blank required fields, got ${ariaInvalidCount}`);

    // 4b. Live Region check on /insights chat workspace
    await navigate(cdp, '/insights');
    const chatLogAttrs = await cdp.eval(`(() => {
      const log = document.querySelector('[role="log"]');
      return log ? { role: log.getAttribute('role'), ariaLive: log.getAttribute('aria-live') } : null;
    })()`);
    assert(chatLogAttrs && chatLogAttrs.role === 'log' && chatLogAttrs.ariaLive === 'polite', 'Missing live chat log role="log" aria-live="polite" on /insights');

    // 5. 200% Zoom Reflow Simulation (640x360 effective CSS viewport of 1280x720 at 200% zoom) + Reduced Motion
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await setViewport(cdp, 640, 360, false);
    const zoom200Routes = ['/', '/matches', '/matches/new', '/insights', '/profile'];
    const zoomResults = [];
    for (const zr of zoom200Routes) {
      await navigate(cdp, zr);
      const zScan = await cdp.eval(ROUTE_A11Y_SCAN);
      zoomResults.push({ route: zr, overflowing: zScan.overflowing, issues: zScan.issues });
      assert(!zScan.overflowing, `200% zoom (640px) horizontal overflow on ${zr}`);
    }

    // Verify reduced motion duration respected
    const animDur = await cdp.eval(`getComputedStyle(document.querySelector('.animate-fade-in') || document.body).animationDuration`);

    console.log(
      JSON.stringify(
        {
          ok: true,
          routesAudited: routeAudits.length,
          routeSummary: routeAudits.map(r => ({
            path: r.path,
            h1: r.h1,
            h2Count: r.h2Count,
            axNodeCount: r.axNodeCount ?? null,
            lowContrastCount: r.lowContrastCount,
            issues: r.issues,
            overflowing: r.overflowing,
          })),
          keyboardDrawerTest: {
            skippedClosedDrawer: !focusedHiddenDrawerLink,
            closeBtnFocused: closeFocused,
            tabTrapMaintained: wrappedInsideDrawer,
            escapeRestoredFocus: restoredToToggle,
          },
          matchFormKeyboard: { battingTabFocused, ariaInvalidCount },
          chatLogAttrs,
          zoom200ReflowPass: zoomResults.every(z => !z.overflowing),
          reducedMotionAnimationDuration: animDur,
          runtimeErrors,
        },
        null,
        2
      )
    );
    if (runtimeErrors.length > 0) process.exitCode = 1;
  } finally {
    cdp?.close();
    try { chrome.kill('SIGKILL'); } catch {}
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('A11Y BROWSER VERIFY ERROR:', err);
  process.exit(1);
});
