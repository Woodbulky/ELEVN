import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

const before = process.argv.includes('--before');
const phase = before ? 'before' : 'after';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elevn-report-'));
const out = path.resolve(process.env.ELEVN_REPORT_SCREENSHOTS || 'docs/reporting/screenshots', phase);
fs.mkdirSync(out, { recursive: true });
const origin = 'http://127.0.0.1:3197';
const env = { ...process.env, ELEVN_DB_PATH: path.join(dir, 'test.db'), ELEVN_BACKUP_DIR: path.join(dir, 'backups'), ELEVN_RATE_LIMIT_STORE: path.join(dir, 'limits.json'), ELEVN_ALLOW_DEMO_MODE: 'true', GROQ_API_KEY: ' ', ELEVN_FORCE_HTTPS_COOKIES: 'false' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function ready(url) {
  for (let n=0;n<80;n++) { try {const r=await fetch(url); if(r.ok)return r;} catch {} await sleep(200); }
  throw Error('Unavailable: '+url);
}
const seed = path.join(dir,'seed.log');
const log = fs.openSync(seed,'w');
const opts = { windowsHide:true, env, stdio:['ignore',log,log] };
const node = process.execPath;
if (await fetch(origin).then(()=>true,()=>false)) throw Error('Reporting test port is already in use');
execFileSync(node,['--import','tsx','src/demo/seed.ts'],opts);
const server=spawn(node,['node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','3197'],opts);
let chrome;
try {
  await ready(origin+'/login');
  chrome=spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+path.join(dir,'chrome'),'about:blank'],opts);
  const portFile=path.join(dir,'chrome','DevToolsActivePort');
  for(let n=0;n<80&&!fs.existsSync(portFile);n++) await sleep(150);
  const port=fs.readFileSync(portFile,'utf8').split('\n')[0].trim();
  const tabs=await (await ready('http://127.0.0.1:'+port+'/json/list')).json();
  const ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
  await once(ws,'open');
  let seq=0;
  const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id)pending.get(m.id)?.(m);};
  function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,m=>{pending.delete(id);if(m.error)reject(Error(m.error.message));else resolve(m.result);});ws.send(JSON.stringify({id,method,params}));});}
  async function js(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
  async function go(route){await send('Page.navigate',{url:origin+route});for(let n=0;n<80;n++){if(await js('location.pathname + location.search === '+JSON.stringify(route)+' && document.readyState==="complete" && !!document.querySelector("h1")'))return;await sleep(100);}throw Error('Route did not load: '+route);}
  await go('/register');
  const signup=await js('fetch("/api/auth/register",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"Report Tester",email:"report@example.com",password:"ReportingTest123!"})}).then(r=>r.status)');
  assert.equal(signup,201);
  if(!before){await go('/performance');assert(await js('document.body.innerText.includes("Performance overview")'));}
  await send('Network.setCookie',{name:'elevn_env',value:'demo',url:origin});
  const views=['overview','cricket','training','athletic','recovery','nutrition','relationships','goals','reports'];
  const legacy=['/report','/matches','/training','/training?domain=physical','/wellness','/wellness','/insights','/goals','/report'];
  const screens=[['dashboard','/'],...views.map((v,i)=>[v,before?legacy[i]:'/performance?view='+v]),['mobile',before?'/report':'/performance?view=overview']];
  const timings=[];
  for(const [name,route] of screens){
    const width=name==='mobile'?390:1440;
    await send('Emulation.setDeviceMetricsOverride',{width,height:name==='mobile'?844:1000,deviceScaleFactor:1,mobile:false});
    const start=performance.now();await go(route);
    await js('document.fonts.ready.then(()=>true)');await sleep(250);
    timings.push({name,ms:Math.round(performance.now()-start)});
    assert.equal(await js('document.documentElement.scrollWidth>innerWidth'),false,name+' overflow');
    if(!before && name!=='dashboard')assert(await js('!!document.querySelector(".performance-workspace")'),name);
    if(!before && name!=='dashboard'){
      assert.equal(await js('document.querySelectorAll("h1").length'),1);
      assert(await js('Array.from(document.querySelectorAll(".performance-workspace select,.performance-workspace input:not([type=hidden])")).every(el=>el.labels?.length>0)'));
    }
    const png=await send('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(png.data,'base64'));
    if(!before && name!=='dashboard'){
      const offset=await js("Array.from(document.querySelectorAll('.report-section')).find(s=>s.querySelector('.report-chart svg'))?.getBoundingClientRect().top");
      if(typeof offset==='number'){
        await js('window.scrollTo({top:window.scrollY+'+offset+'-80,behavior:"instant"})');
        const detail=await send('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(out,name+'-detail.png'),Buffer.from(detail.data,'base64'));
      }
    }
  }
  if(!before){
    await go('/performance?view=reports');
    const csv=await js('fetch(document.querySelector("[data-report-csv]").href).then(async r=>({body:await r.text(),cache:r.headers.get("Cache-Control")}))');
    assert.match(csv.body,/Arjun Mehta/);assert.match(csv.body,/Development goals/);assert.match(csv.cache,/no-store/);assert(!csv.body.includes('demo-athlete-001'));
    const pdf=await send('Page.printToPDF',{printBackground:true});
    assert.equal(Buffer.from(pdf.data,'base64').subarray(0,5).toString(),'%PDF-');
    const db=new Database(env.ELEVN_DB_PATH,{readonly:true});
    try{
      await go('/performance?view=training&range=all&activity=batting');
      const load=db.prepare("SELECT SUM(duration_minutes*rpe) AS load FROM activity_sessions WHERE athlete_id='demo-athlete-001' AND data_class='DEMO' AND record_status='active' AND activity_type='batting'").get().load;
      const actual=await js('Number(Array.from(document.querySelectorAll("tbody tr")).find(r=>r.querySelector("th").firstChild.textContent==="Session load").querySelector("td").textContent.replaceAll(",",""))');
      assert.equal(actual,load);
      const example=db.prepare("SELECT format,ball_type,pitch_type,match_environment,date FROM matches WHERE athlete_id='demo-athlete-001' AND data_class='DEMO' AND record_status='active' ORDER BY date DESC LIMIT 1").get();
      const query=new URLSearchParams({view:'cricket',range:'custom',start:example.date,end:example.date,format:example.format,ballType:example.ball_type,pitchType:example.pitch_type,matchEnvironment:example.match_environment});
      await go('/performance?'+query);
      const expected=db.prepare("SELECT COUNT(*) AS n FROM matches WHERE athlete_id='demo-athlete-001' AND data_class='DEMO' AND record_status='active' AND date=? AND format=? AND ball_type=? AND pitch_type=? AND match_environment=?").get(example.date,example.format,example.ball_type,example.pitch_type,example.match_environment).n;
      assert.equal(await js('Number(document.querySelector(".report-section tbody td").textContent)'),expected);
      for(const range of ['7','month']){
        await go('/performance?view=reports&range='+range);
        assert(await js('document.querySelector(".report-context").innerText.includes("reporting days")'));
      }
      assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
    }finally{db.close();}
    const requestTimes=await js('Promise.all([]).then(async()=>{const out=[];for(let i=0;i<5;i++){const a=performance.now();const r=await fetch("/performance?view=reports");await r.text();out.push(Math.round(performance.now()-a));}return out})');
    console.log('Warm full report HTTP times (ms):',requestTimes);
    assert.equal((await fetch(origin+'/performance',{redirect:'manual'})).status,307);
    assert.equal((await fetch(origin+'/performance/export',{redirect:'manual'})).status,307);
    execFileSync(node,['scripts/verify-navigation-workflows.mjs','--baseUrl='+origin,'--cdpPort=9398','--outDir='+path.join(dir,'workflow')],{...opts,stdio:'inherit'});
  }
  console.log(JSON.stringify(timings));ws.close();
}finally{chrome?.kill();server.kill();fs.closeSync(log);}
