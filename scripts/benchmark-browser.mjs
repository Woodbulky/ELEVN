import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

function getArg(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const BASE_URL = (getArg('--baseUrl=') || 'http://127.0.0.1:3014').replace(/\/$/, '');
const CDP_PORT = Number(getArg('--cdpPort=') || '9234');
const USER_DATA_DIR = path.join(process.cwd(), '.next', `perf-profile-${Date.now()}`);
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
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for Chrome CDP endpoint');
}

async function navigateAndMeasure(cdp, urlPath) {
  let encodedBytes = 0;
  let requestCount = 0;
  const onResp = (evt) => {
    const msg = JSON.parse(String(evt.data));
    if (msg.method === 'Network.loadingFinished') {
      encodedBytes += Number(msg.params?.encodedDataLength || 0);
      requestCount++;
    }
  };
  cdp.ws.addEventListener('message', onResp);
  const t0 = performance.now();
  await cdp.send('Page.navigate', { url: `${BASE_URL}${urlPath}` });
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const ready = await cdp.eval('document.readyState');
    if (ready === 'complete') break;
    await new Promise((r) => setTimeout(r, 60));
  }
  await new Promise((r) => setTimeout(r, 450));
  const wallMs = Number((performance.now() - t0).toFixed(1));
  cdp.ws.removeEventListener('message', onResp);

  const metrics = await cdp.eval(`(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = performance.getEntriesByType('paint');
    const fcp = paints.find(p => p.name === 'first-contentful-paint')?.startTime ?? null;
    const cls = window.__elevnPerf?.cls ?? 0;
    const lcp = window.__elevnPerf?.lcp ?? null;
    const longTaskMs = window.__elevnPerf?.longTaskMs ?? 0;
    return {
      ttfbMs: nav ? Number((nav.responseStart - nav.requestStart).toFixed(1)) : null,
      domInteractiveMs: nav ? Number(nav.domInteractive.toFixed(1)) : null,
      loadEventMs: nav ? Number(nav.loadEventEnd.toFixed(1)) : null,
      fcpMs: fcp !== null ? Number(fcp.toFixed(1)) : null,
      lcpMs: lcp !== null ? Number(lcp.toFixed(1)) : null,
      cls: Number(cls.toFixed(4)),
      longTaskMs: Number(longTaskMs.toFixed(1)),
      jsHeapMb: performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null,
    };
  })()`);

  return {
    path: urlPath,
    wallMs,
    requests: requestCount,
    transferKb: Number((encodedBytes / 1024).toFixed(1)),
    ...metrics,
  };
}

async function main() {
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
  try {
    const wsUrl = await waitForCdp();
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');

    // Inject lightweight PerformanceObserver hook for LCP, CLS, and Long Tasks before navigation
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__elevnPerf = { cls: 0, lcp: null, longTaskMs: 0 };
        try {
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) window.__elevnPerf.cls += entry.value;
            }
          }).observe({ type: 'layout-shift', buffered: true });
          new PerformanceObserver((list) => {
            const entries = list.getEntries();
            if (entries.length) window.__elevnPerf.lcp = entries[entries.length - 1].startTime;
          }).observe({ type: 'largest-contentful-paint', buffered: true });
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              window.__elevnPerf.longTaskMs += Math.max(0, entry.duration - 50);
            }
          }).observe({ type: 'longtask', buffered: true });
        } catch {}
      `,
    });

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await navigateAndMeasure(cdp, '/register');

    const regEmail = `perf-${Date.now()}@example.com`;
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#auth-name', 'Perf Runner');
      setVal('#auth-email', ${JSON.stringify(regEmail)});
      setVal('#auth-password', 'PerfPass2026!');
      setVal('#auth-confirm-password', 'PerfPass2026!');
      document.querySelector('button[type="submit"]').click();
    })()`);

    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if ((await cdp.eval(`window.location.pathname`)) === '/') break;
      await new Promise((r) => setTimeout(r, 120));
    }
    await new Promise((r) => setTimeout(r, 400));
    await cdp.eval(`Array.from(document.querySelectorAll('.env-btn')).find(b => b.textContent.trim() === 'Demo')?.click()`);
    await new Promise((r) => setTimeout(r, 1200));

    // Warmup each route once, then measure warm navigation metrics + API timing via cookie
    const routes = ['/', '/matches', '/training', '/wellness', '/timeline', '/report', '/insights', '/profile'];
    for (const r of routes) await navigateAndMeasure(cdp, r);

    const desktopResults = [];
    for (const r of routes) desktopResults.push(await navigateAndMeasure(cdp, r));

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
    const mobileResults = [];
    for (const r of ['/', '/matches', '/insights', '/profile']) mobileResults.push(await navigateAndMeasure(cdp, r));

    // Warmup REST API endpoints once before timing warm latency
    await cdp.eval(`(async () => {
      const eps = ['/api/analytics/cricket', '/api/analytics/baselines', '/api/analytics/relationships', '/api/analytics/wellness', '/api/goals', '/api/intelligence/recommendations'];
      for (const ep of eps) await fetch(ep, { cache: 'no-store' });
    })()`);

    // Measure authenticated REST API endpoint timings from in-browser fetch
    const apiTimings = await cdp.eval(`(async () => {
      const eps = ['/api/analytics/cricket', '/api/analytics/baselines', '/api/analytics/relationships', '/api/analytics/wellness', '/api/goals', '/api/intelligence/recommendations'];
      const out = [];
      for (const ep of eps) {
        const t0 = performance.now();
        const res = await fetch(ep, { cache: 'no-store' });
        const txt = await res.text();
        out.push({ endpoint: ep, status: res.status, ms: Number((performance.now() - t0).toFixed(1)), bytes: txt.length });
      }
      return out;
    })()`);

    console.log(JSON.stringify({ desktopResults, mobileResults, apiTimings }, null, 2));
  } finally {
    cdp?.close();
    try { chrome.kill('SIGKILL'); } catch {}
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('PERF BROWSER ERROR:', err);
  process.exit(1);
});
