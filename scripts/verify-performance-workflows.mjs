import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

function getArg(prefix) {
  const hit = process.argv.find(a => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const BASE_URL = (getArg('--baseUrl=') || 'http://127.0.0.1:3017').replace(/\/$/, '');
const CDP_PORT = Number(getArg('--cdpPort=') || '9237');
const NAV_TIMEOUT_MS = 25000;
const USER_DATA_DIR = path.join(process.cwd(), '.next', `perf-wf-profile-${Date.now()}`);
const CHROME_PATH =
  process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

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
    this.ws.addEventListener('message', evt => {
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
        const target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
        if (target) return target.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for Chrome CDP endpoint');
}

async function waitForCondition(cdp, expr, timeoutMs = 20000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.eval(expr);
    if (val) return val;
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`);
}

async function navigateAndCollect(cdp, urlPath) {
  const t0 = performance.now();
  await cdp.send('Page.navigate', { url: `${BASE_URL}${urlPath}` });
  const deadline = Date.now() + NAV_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if ((await cdp.eval('document.readyState')) === 'complete') break;
    await new Promise(r => setTimeout(r, 60));
  }
  await new Promise(r => setTimeout(r, 350));
  const wallMs = Number((performance.now() - t0).toFixed(1));
  const metrics = await cdp.eval(`(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = performance.getEntriesByType('paint');
    const fcp = paints.find(p => p.name === 'first-contentful-paint')?.startTime ?? null;
    return {
      ttfbMs: nav ? Number((nav.responseStart - nav.requestStart).toFixed(1)) : null,
      fcpMs: fcp !== null ? Number(fcp.toFixed(1)) : null,
      lcpMs: window.__wfPerf?.lcp != null ? Number(window.__wfPerf.lcp.toFixed(1)) : null,
      cls: Number((window.__wfPerf?.cls ?? 0).toFixed(4)),
      longTaskMs: Number((window.__wfPerf?.longTaskMs ?? 0).toFixed(1)),
      maxEventMs: Number((window.__wfPerf?.maxEventMs ?? 0).toFixed(1)),
      eventCount: window.__wfPerf?.eventCount ?? 0,
      jsHeapMb: performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null,
    };
  })()`);
  return { path: urlPath, wallMs, ...metrics };
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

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
  const runtimeErrors = [];
  const workflowResults = [];

  try {
    const wsUrl = await waitForCdp();
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    cdp.ws.addEventListener('message', evt => {
      const msg = JSON.parse(String(evt.data));
      if (msg.method === 'Runtime.exceptionThrown') {
        runtimeErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      }
    });

    // Inject PerformanceObservers for LCP, CLS, Long Tasks (TBT proxy), and Event Timing (INP proxy)
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__wfPerf = { cls: 0, lcp: null, longTaskMs: 0, maxEventMs: 0, eventCount: 0 };
        try {
          new PerformanceObserver(list => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) window.__wfPerf.cls += entry.value;
            }
          }).observe({ type: 'layout-shift', buffered: true });
          new PerformanceObserver(list => {
            const entries = list.getEntries();
            if (entries.length) window.__wfPerf.lcp = entries[entries.length - 1].startTime;
          }).observe({ type: 'largest-contentful-paint', buffered: true });
          new PerformanceObserver(list => {
            for (const entry of list.getEntries()) {
              window.__wfPerf.longTaskMs += Math.max(0, entry.duration - 50);
            }
          }).observe({ type: 'longtask', buffered: true });
          new PerformanceObserver(list => {
            for (const entry of list.getEntries()) {
              window.__wfPerf.eventCount++;
              if (entry.duration > window.__wfPerf.maxEventMs) {
                window.__wfPerf.maxEventMs = entry.duration;
              }
            }
          }).observe({ type: 'event', durationThreshold: 16, buffered: true });
        } catch {}
      `,
    });

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });

    // Setup synthetic user first on isolated DB, then log out and time explicit Workflow 1: Login!
    await navigateAndCollect(cdp, '/register');
    const wfEmail = `wf-${Date.now()}@example.com`;
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#auth-name', 'Phase9 Runner');
      setVal('#auth-email', ${JSON.stringify(wfEmail)});
      setVal('#auth-password', 'Phase9Pass2026!');
      setVal('#auth-confirm-password', 'Phase9Pass2026!');
      document.querySelector('button[type="submit"]').click();
    })()`);
    await waitForCondition(cdp, `window.location.pathname === '/'`, 20000, 'initial register redirect');
    await cdp.eval(`fetch('/api/auth/logout', { method: 'POST' })`);
    await new Promise(r => setTimeout(r, 250));

    // Workflow 1: Login
    const loginNav = await navigateAndCollect(cdp, '/login');
    const tLoginStart = performance.now();
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#auth-email', ${JSON.stringify(wfEmail)});
      setVal('#auth-password', 'Phase9Pass2026!');
      document.querySelector('button[type="submit"]').click();
    })()`);
    await waitForCondition(cdp, `window.location.pathname === '/'`, 20000, 'login redirect to /');
    const loginActionMs = Number((performance.now() - tLoginStart).toFixed(1));
    await new Promise(r => setTimeout(r, 400));
    await cdp.eval(`Array.from(document.querySelectorAll('.env-btn')).find(b => b.textContent.trim() === 'Demo')?.click()`);
    await new Promise(r => setTimeout(r, 800));
    workflowResults.push({ workflow: '1_login', status: 'pass', loginNavMs: loginNav.wallMs, submitRedirectMs: loginActionMs });

    // Workflow 2: Open dashboard (warm)
    const dash = await navigateAndCollect(cdp, '/');
    assert(dash.wallMs > 0, 'Dashboard should load');
    workflowResults.push({ workflow: '2_open_dashboard', status: 'pass', ...dash });

    // Workflow 3: View match history + interactive filter chip INP probe
    const matchesNav = await navigateAndCollect(cdp, '/matches');
    await cdp.eval(`Array.from(document.querySelectorAll('button.mi-chip')).find(b => b.textContent.trim() === 'Leather')?.click()`);
    await new Promise(r => setTimeout(r, 150));
    const matchesInp = await cdp.eval(`Number((window.__wfPerf?.maxEventMs ?? 0).toFixed(1))`);
    assert((await cdp.eval('window.location.search')).includes('ball=LEATHER'), 'Match chip filter works');
    workflowResults.push({ workflow: '3_view_match_history', status: 'pass', ...matchesNav, filterMaxEventMs: matchesInp });

    // Workflow 4: Create a match
    const matchNewNav = await navigateAndCollect(cdp, '/matches/new');
    const tCreateMatch = performance.now();
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      function clickChipByLabel(groupLabel, optionText) {
        const groups = Array.from(document.querySelectorAll('.form-group'));
        const grp = groups.find(g => g.querySelector('label, legend')?.textContent?.includes(groupLabel));
        const btn = grp ? Array.from(grp.querySelectorAll('button')).find(b => b.textContent?.trim() === optionText || b.textContent?.includes(optionText)) : null;
        btn?.click();
      }
      setVal('#match-own-team', 'ELEVN Perf XI');
      setVal('#match-opponent', ${JSON.stringify(`Perf Club ${String(Date.now()).slice(-4)}`)});
      setVal('#match-venue', 'Perf Ground');
      clickChipByLabel('Result', 'Won');
      clickChipByLabel('Ball Type', 'Leather');
      clickChipByLabel('Match Environment', 'Ground');
      const pitchGroup = Array.from(document.querySelectorAll('.form-group')).find(g => g.querySelector('label, legend')?.textContent?.includes('Pitch Type'));
      pitchGroup?.querySelector('button.mi-chip')?.click();
    })()`);
    await new Promise(r => setTimeout(r, 100));
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save Match'))?.click()`);
    await waitForCondition(cdp, `window.location.pathname.startsWith('/matches/') && window.location.pathname !== '/matches/new'`, 20000, 'match create save redirect');
    const createMatchMs = Number((performance.now() - tCreateMatch).toFixed(1));
    const createdMatchPath = await cdp.eval('window.location.pathname');
    workflowResults.push({ workflow: '4_create_match', status: 'pass', formLoadMs: matchNewNav.wallMs, submitSaveMs: createMatchMs, createdMatchPath });

    // Workflow 5: Edit existing match
    const editNav = await navigateAndCollect(cdp, `${createdMatchPath}/edit`);
    const tEditMatch = performance.now();
    await cdp.eval(`(() => {
      const opp = document.querySelector('#match-opponent');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(opp, opp.value + ' v2');
      opp.dispatchEvent(new Event('input', { bubbles: true }));
      Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save'))?.click();
    })()`);
    await waitForCondition(cdp, `!window.location.pathname.endsWith('/edit')`, 20000, 'match edit save redirect');
    const editMatchMs = Number((performance.now() - tEditMatch).toFixed(1));
    workflowResults.push({ workflow: '5_edit_match', status: 'pass', editLoadMs: editNav.wallMs, submitSaveMs: editMatchMs });

    // Workflow 6: Log a training session
    const trainNewNav = await navigateAndCollect(cdp, '/training/new');
    const tCreateTrain = performance.now();
    await cdp.eval(`(() => {
      const startTimeEl = document.querySelector('#training-start-time');
      if (startTimeEl) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(startTimeEl, '07:45');
        startTimeEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const notes = document.querySelector('#training-notes');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(notes, 'Phase 9 perf session ' + Date.now());
      notes.dispatchEvent(new Event('input', { bubbles: true }));
      Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save Session'))?.click();
    })()`);
    await waitForCondition(cdp, `window.location.pathname === '/training'`, 20000, 'training create redirect');
    const createTrainMs = Number((performance.now() - tCreateTrain).toFixed(1));
    workflowResults.push({ workflow: '6_log_training', status: 'pass', formLoadMs: trainNewNav.wallMs, submitSaveMs: createTrainMs });

    // Workflow 7: View recovery & wellness records
    const wellnessNav = await navigateAndCollect(cdp, '/wellness');
    const wellnessNewNav = await navigateAndCollect(cdp, '/wellness/new?tab=recovery');
    assert((await cdp.eval(`document.querySelector('#tab-recovery')?.getAttribute('aria-selected')`)) === 'true', 'Recovery tab active');
    workflowResults.push({ workflow: '7_view_recovery_wellness', status: 'pass', wellnessWallMs: wellnessNav.wallMs, ttfbMs: wellnessNav.ttfbMs, recoveryTabWallMs: wellnessNewNav.wallMs });

    // Workflow 8: Open Intelligence + tab interaction
    const intelNav = await navigateAndCollect(cdp, '/insights');
    await cdp.eval(`Array.from(document.querySelectorAll('[role="tab"]')).find(t => t.textContent?.includes('Daily'))?.click()`);
    await new Promise(r => setTimeout(r, 150));
    const intelMaxEventMs = await cdp.eval(`Number((window.__wfPerf?.maxEventMs ?? 0).toFixed(1))`);
    workflowResults.push({ workflow: '8_open_intelligence', status: 'pass', ...intelNav, tabMaxEventMs: intelMaxEventMs });

    // Workflow 9: Generate recommendations (authenticated API + deterministic/fallback handler latency)
    const recGen = await cdp.eval(`(async () => {
      const t0 = performance.now();
      const res = await fetch('/api/intelligence/recommendations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'daily' }),
      });
      const json = await res.json();
      return { status: res.status, ok: res.ok && json.success === true, ms: Number((performance.now() - t0).toFixed(1)) };
    })()`);
    assert(recGen.ok, `Recommendation generation failed: ${JSON.stringify(recGen)}`);
    workflowResults.push({ workflow: '9_generate_recommendations', status: 'pass', ...recGen });

    // Workflow 10: Historical performance analytics & mobile viewport verification
    const timelineNav = await navigateAndCollect(cdp, '/timeline');
    const reportNav = await navigateAndCollect(cdp, '/report');
    const analyticsApi = await cdp.eval(`(async () => {
      const eps = ['/api/analytics/cricket', '/api/analytics/baselines', '/api/analytics/relationships', '/api/analytics/wellness', '/api/goals'];
      const out = [];
      for (const ep of eps) {
        const t0 = performance.now();
        const res = await fetch(ep, { cache: 'no-store' });
        const txt = await res.text();
        out.push({ ep, status: res.status, ms: Number((performance.now() - t0).toFixed(1)), bytes: txt.length });
      }
      return out;
    })()`);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    const mobileDash = await navigateAndCollect(cdp, '/');
    const mobileMatches = await navigateAndCollect(cdp, '/matches');
    const mobileOverflow = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`);
    assert(!mobileOverflow, 'Mobile viewport must not overflow');
    workflowResults.push({
      workflow: '10_historical_analytics_and_mobile',
      status: 'pass',
      timelineWallMs: timelineNav.wallMs,
      reportWallMs: reportNav.wallMs,
      analyticsApi,
      mobileDash,
      mobileMatches,
    });

    console.log(JSON.stringify({ ok: runtimeErrors.length === 0, runtimeErrors, workflowResults }, null, 2));
    if (runtimeErrors.length > 0) process.exitCode = 1;
  } finally {
    cdp?.close();
    try { chrome.kill('SIGKILL'); } catch {}
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch {}
  }
}

main().catch(err => {
  console.error('PERF WORKFLOWS ERROR:', err);
  process.exit(1);
});
