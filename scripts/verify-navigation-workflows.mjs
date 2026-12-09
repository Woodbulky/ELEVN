import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function getArg(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const BASE_URL = (getArg('--baseUrl=') || 'http://127.0.0.1:3011').replace(/\/$/, '');
const CDP_PORT = Number(getArg('--cdpPort=') || '9231');
const NAV_TIMEOUT_MS = Number(getArg('--navTimeoutMs=') || '25000');
const OUT_DIR = getArg('--outDir=') || path.join(process.cwd(), '.next', 'workflow-audit');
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

async function waitForCondition(cdp, expr, timeoutMs = 15000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await cdp.eval(expr);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`);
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

async function capturePng(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const target = path.join(OUT_DIR, filename);
  fs.writeFileSync(target, Buffer.from(data, 'base64'));
  return target;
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
  const checks = [];

  try {
    const wsUrl = await waitForCdp();
    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    cdp.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.method === 'Runtime.exceptionThrown') {
        runtimeErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
      }
    });

    // 1. Auth boundary redirect check
    await setViewport(cdp, 375, 812, true);
    await navigate(cdp, '/matches');
    const authUrl = await cdp.eval('window.location.pathname + window.location.search');
    assert(authUrl.startsWith('/login'), `Expected /matches unauthenticated to redirect to /login, got ${authUrl}`);
    checks.push({ step: 'auth_redirect', ok: true, authUrl });

    // 2. Register synthetic test account and switch to DEMO scope
    await navigate(cdp, '/register');
    const email = `nav-wf-${Date.now()}@example.com`;
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      setVal('#auth-name', 'Workflow Tester');
      setVal('#auth-email', ${JSON.stringify(email)});
      setVal('#auth-password', 'WorkflowPass2026!');
      setVal('#auth-confirm-password', 'WorkflowPass2026!');
      document.querySelector('button[type="submit"]').click();
    })()`);
    await waitForCondition(cdp, `window.location.pathname === '/onboarding'`, 20000, 'new athlete onboarding');
    await new Promise((r) => setTimeout(r, 400));

    // Open mobile drawer -> verify topbar + drawer Escape close + focus return
    await cdp.eval(`document.querySelector('.mobile-nav-toggle').click()`);
    await new Promise((r) => setTimeout(r, 200));
    const drawerOpened = await cdp.eval(`document.querySelector('#elevn-sidebar')?.classList.contains('sidebar-open')`);
    assert(drawerOpened, 'Mobile drawer should open on toggle click');
    await cdp.eval(`Array.from(document.querySelectorAll('.env-btn')).find(b => b.textContent.trim() === 'Demo')?.click()`);
    await new Promise((r) => setTimeout(r, 1200));
    await cdp.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await new Promise((r) => setTimeout(r, 200));
    const drawerClosed = await cdp.eval(`!document.querySelector('#elevn-sidebar')?.classList.contains('sidebar-open')`);
    assert(drawerClosed, 'Mobile drawer should close on Escape');
    checks.push({ step: 'register_demo_drawer', ok: true });

    await navigate(cdp, '/');
    await waitForCondition(cdp, `Boolean(document.querySelector('.cover-score a'))`, 10000, 'demo match scorecard');
    await cdp.eval("document.fonts.ready.then(() => true)");
    assert(await cdp.eval("Array.from(document.fonts).some(f => f.family.includes('Host Grotesk') && f.status === 'loaded')"), 'Host Grotesk should load locally');
    await capturePng(cdp, 'fieldbook-dashboard-375.png');

    // 3. Matches Filter Preservation -> View Detail -> Edit -> Unsaved Guard -> Cancel Back to Filtered Matches
    await navigate(cdp, '/matches');
    await cdp.eval(`Array.from(document.querySelectorAll('button.mi-chip')).find(b => b.textContent.trim() === 'Leather')?.click()`);
    await new Promise((r) => setTimeout(r, 200));
    const filteredUrl = await cdp.eval('window.location.pathname + window.location.search');
    assert(filteredUrl.includes('ball=LEATHER'), `Expected URL to sync ?ball=LEATHER, got ${filteredUrl}`);
    assert(await cdp.eval("document.querySelectorAll('.record-bars li').length > 0"), 'Filtered match archive should plot recorded innings');
    await capturePng(cdp, 'matches-filtered-375.png');

    await cdp.eval(`Array.from(document.querySelectorAll('a')).find(a => a.textContent?.trim() === 'View')?.click()`);
    await waitForCondition(cdp, `window.location.pathname.startsWith('/matches/') && window.location.pathname !== '/matches/new'`, 25000, 'match detail nav');
    await new Promise((r) => setTimeout(r, 300));
    const detailSearch = await cdp.eval('window.location.search');
    assert(detailSearch.includes('returnTo='), `Expected match detail link to carry returnTo, got ${detailSearch}`);

    await cdp.eval(`Array.from(document.querySelectorAll('a')).find(a => a.textContent?.includes('Edit Match'))?.click()`);
    await waitForCondition(cdp, `window.location.pathname.endsWith('/edit')`, 25000, 'match edit nav');
    await new Promise((r) => setTimeout(r, 300));

    // Type notes to make MatchForm dirty, click Cancel -> expect ConfirmDialog!
    await cdp.eval(`(() => {
      const opp = document.querySelector('#match-opponent');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(opp, opp.value + ' Edited');
      opp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.trim() === 'Cancel')?.click()`);
    await waitForCondition(cdp, `Boolean(document.querySelector('[role="dialog"]'))`, 5000, 'unsaved dialog open');
    await capturePng(cdp, 'unsaved-confirm-dialog-375.png');

    // Keep Editing preserves draft
    await cdp.eval(`Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent.includes('Keep Editing'))?.click()`);
    await new Promise((r) => setTimeout(r, 150));
    const stillOnEdit = await cdp.eval(`window.location.pathname.endsWith('/edit') && document.querySelector('#match-opponent').value.includes('Edited')`);
    assert(stillOnEdit, 'Keep Editing must remain on Edit Match with unsaved value preserved');

    // Cancel again -> Discard & Leave -> back to Match Detail -> click Matches Breadcrumb -> back to ?ball=LEATHER!
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.trim() === 'Cancel')?.click()`);
    await waitForCondition(cdp, `Boolean(document.querySelector('[role="dialog"]'))`, 5000, 'unsaved dialog reopen');
    await cdp.eval(`Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent.includes('Discard'))?.click()`);
    await waitForCondition(cdp, `!window.location.pathname.endsWith('/edit')`, 15000, 'return from edit to detail');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval(`document.querySelector('.breadcrumb-link')?.click()`);
    await waitForCondition(cdp, `window.location.pathname === '/matches'`, 15000, 'breadcrumb return to matches');
    await new Promise((r) => setTimeout(r, 300));
    const returnedMatchesUrl = await cdp.eval('window.location.pathname + window.location.search');
    assert(returnedMatchesUrl.includes('ball=LEATHER'), `Expected breadcrumb back to restore ball=LEATHER, got ${returnedMatchesUrl}`);
    checks.push({ step: 'filter_return_unsaved_guard_matches', ok: true, returnedMatchesUrl });

    // 4. Match Creation Validation + Input Preservation + Clean Redirect Without False Unsaved Prompt
    await navigate(cdp, '/matches/new');
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save Match'))?.click()`);
    await new Promise((r) => setTimeout(r, 200));
    const hasErr = await cdp.eval(`document.querySelectorAll('.form-error').length > 0`);
    assert(hasErr, 'Blank match submit must surface inline validation errors');
    await cdp.eval(`(() => {
      function setVal(sel, val) {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      function clickChipByLabel(groupLabel, optionText) {
        const groups = Array.from(document.querySelectorAll('.form-group'));
        const grp = groups.find(g => g.querySelector('legend')?.textContent?.includes(groupLabel));
        const btn = grp ? Array.from(grp.querySelectorAll('button')).find(b => b.textContent?.trim() === optionText || b.textContent?.includes(optionText)) : null;
        btn?.click();
      }
      setVal('#match-own-team', 'ELEVN Workflow XI');
      setVal('#match-opponent', ${JSON.stringify(`Workflow XI ${String(Date.now()).slice(-5)}`)});
      setVal('#match-venue', 'Workflow Oval');
      clickChipByLabel('Result', 'Won');
      clickChipByLabel('Ball Type', 'Leather');
      clickChipByLabel('Match Environment', 'Ground');
      const pitchGroup = Array.from(document.querySelectorAll('.form-group')).find(g => g.querySelector('legend')?.textContent?.includes('Pitch Type'));
      pitchGroup?.querySelector('button.mi-chip')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save Match'))?.click()`);
    await waitForCondition(cdp, `window.location.pathname.startsWith('/matches/') && window.location.pathname !== '/matches/new'`, 20000, 'save new match redirect');
    const dialogPresentOnSave = await cdp.eval(`Boolean(document.querySelector('[role="dialog"]'))`);
    assert(!dialogPresentOnSave, 'Saving must disarm dirty guard cleanly');
    checks.push({ step: 'match_create_disarms_guard', ok: true });

    // 5. Training domain filter + create + returnTo roundtrip + Timeline category filter + Wellness tab sync
    await navigate(cdp, '/training');
    await cdp.eval(`Array.from(document.querySelectorAll('button.mi-chip')).find(b => b.textContent.trim() === 'Cricket')?.click()`);
    await new Promise((r) => setTimeout(r, 200));
    assert((await cdp.eval('window.location.search')).includes('domain=cricket'), 'Training URL should include domain=cricket');
    await cdp.eval(`document.querySelector('.page-actions a[href^="/training/new"]')?.click()`);
    await waitForCondition(cdp, `window.location.pathname === '/training/new'`, 15000, 'training create page nav');
    await new Promise((r) => setTimeout(r, 250));
    await cdp.eval(`(() => {
      const startTimeEl = document.querySelector('#training-start-time');
      if (startTimeEl) {
        const mins = Math.floor((Date.now() / 1000) % 720) + 420;
        const hh = String(Math.floor(mins / 60)).padStart(2, '0');
        const mm = String(mins % 60).padStart(2, '0');
        const tSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        tSetter.call(startTimeEl, hh + ':' + mm);
        startTimeEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const notes = document.querySelector('#training-notes');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(notes, 'Workflow net block ' + Date.now());
      notes.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await cdp.eval(`Array.from(document.querySelectorAll('.form-actions button')).find(b => b.textContent.includes('Save Session'))?.click()`);
    await waitForCondition(cdp, `window.location.pathname === '/training'`, 20000, 'training create return to filtered list');
    assert((await cdp.eval('window.location.search')).includes('domain=cricket'), 'Training save must restore ?domain=cricket');

    await navigate(cdp, '/timeline?type=training');
    const timelineChipPressed = await cdp.eval(`Array.from(document.querySelectorAll('button.mi-chip')).find(b => b.textContent.includes('Training'))?.getAttribute('aria-pressed')`);
    assert(timelineChipPressed === 'true', 'Timeline initialType=training should activate Training chip');

    await navigate(cdp, '/wellness/new?tab=recovery');
    const recoveryTabSelected = await cdp.eval(`document.querySelector('#tab-recovery')?.getAttribute('aria-selected')`);
    assert(recoveryTabSelected === 'true', 'Wellness ?tab=recovery should activate Recovery tab');
    checks.push({ step: 'training_timeline_wellness_url_sync', ok: true });

    // 6. Profile quick section anchors & Goal Abandon confirm modal + Viewport responsiveness checks
    await setViewport(cdp, 1280, 720, false);
    await navigate(cdp, '/profile');
    const profileAnchors = await cdp.eval(`document.querySelectorAll('.section-jump-nav a').length`);
    assert(profileAnchors >= 3, `Expected profile quick-jump nav links, found ${profileAnchors}`);
    const hasAbandonBtn = await cdp.eval(`Boolean(Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Abandon'))`);
    if (hasAbandonBtn) {
      await cdp.eval(`Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Abandon')?.click()`);
      await waitForCondition(cdp, `Boolean(document.querySelector('[role="dialog"]'))`, 5000, 'goal abandon confirmation dialog');
      await cdp.eval(`Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent.includes('Keep Active'))?.click()`);
      await new Promise((r) => setTimeout(r, 150));
    }
    await capturePng(cdp, 'profile-1280.png');

    await setViewport(cdp, 768, 1024, true);
    await navigate(cdp, '/timeline');
    const tabletOverflow = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`);
    assert(!tabletOverflow, 'Timeline at 768x1024 must not horizontally overflow');
    await capturePng(cdp, 'timeline-768.png');

    await setViewport(cdp, 1440, 900, false);
    await navigate(cdp, '/insights');
    const desktopOverflow = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`);
    assert(!desktopOverflow, 'Insights at 1440x900 must not horizontally overflow');
    await capturePng(cdp, 'insights-1440.png');

    await setViewport(cdp, 430, 932, true);
    await navigate(cdp, '/matches');
    const phone430Overflow = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`);
    assert(!phone430Overflow, 'Matches at 430x932 must not horizontally overflow');

    // 7. Unknown route 404 NotFound recovery view
    await navigate(cdp, '/nonexistent-workflow-route-p27');
    const notFoundText = await cdp.eval(`document.querySelector('h1')?.textContent?.trim()`);
    assert(notFoundText === 'Record or Page Not Found', `Expected custom NotFound page, got ${notFoundText}`);
    checks.push({ step: 'profile_responsive_and_not_found', ok: true, profileAnchors });

    console.log(JSON.stringify({ ok: true, checks, runtimeErrors, outDir: OUT_DIR }, null, 2));
    if (runtimeErrors.length > 0) process.exitCode = 1;
  } finally {
    cdp?.close();
    try { chrome.kill('SIGKILL'); } catch {}
    try { fs.rmSync(USER_DATA_DIR, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('WORKFLOW VERIFY ERROR:', err);
  process.exit(1);
});
