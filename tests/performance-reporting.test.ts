import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cricket, training } from '@/services/reporting/performance';
import { difference, period } from '@/services/reporting/model';
import type { ScopedDatasetCache } from '@/services/analytics/shared-dataset';

const p={start:'2026-06-01',end:'2026-06-30'};
const common={date:'2026-06-05',format:'T20',pitchType:'TURF',matchEnvironment:'GROUND',ballType:'LEATHER',source:'manual'};
const ds={
  matches:()=>[{...common,id:'a'},{...common,id:'b'},{...common,id:'c',ballType:'TENNIS'},{...common,id:'d',date:'2026-05-31'}],
  battingPerformances:()=>[{matchId:'a',runs:40,balls:20,dismissal:'Not Out'},{matchId:'b',runs:10,balls:20,dismissal:'Caught'}],
  bowlingPerformances:()=>[{matchId:'a',overs:6.5,wickets:0,runsConceded:41}],
  fieldingPerformances:()=>[],
  activitySessions:()=>[{...common,id:'one',rpe:null,durationMinutes:45,activityType:'batting'},{...common,id:'two',rpe:4,durationMinutes:30,activityType:'gym'}]
} as unknown as ScopedDatasetCache;
test('cricket uses dismissals, pooled balls, legal deliveries, and matched record contexts',()=>{
 const sections=cricket(ds,p,{ballType:'LEATHER',pitchType:'TURF',format:'T20'},true);
 const table=Object.fromEntries(sections[1].metrics.map(m=>[m.name,m.value]));
 assert.equal(table['Batting average'],50);assert.equal(table['Strike rate'],125);assert.equal(table['Bowling workload'],41);assert.equal(table.Economy,6);assert.equal(table['Bowling average'],null);assert.equal(table['Bowling strike rate'],null);assert.equal(table.Matches,2);
 assert.equal(cricket(ds,p,{format:'TEST'},true).length,1);
 assert.equal(cricket(ds,p,{},true).length,3);
});
test('duration retains unrated sessions, load excludes them, and activity filters change both',()=>{
 const table=Object.fromEntries(training(ds,p,{},true).metrics.map(m=>[m.name,m]));
 assert.equal(table['Recorded duration'].value,75);assert.equal(table['Session load'].value,120);assert.equal(table['Session load'].n,1);
 assert.equal(training(ds,p,{activity:'batting'},true).metrics.find(m=>m.name==='Session load')?.value,null);
});
test('inclusive period boundaries and comparable windows handle leap day and invalid input',()=>{
 assert.deepEqual(period({range:'7',end:'2024-03-01'},'2026-12-01','2020-01-01').previous,{start:'2024-02-17',end:'2024-02-23'});
 assert.throws(()=>period({range:'custom',start:'2026-02-30'},'2026-12-01','2020-01-01'));
 assert.equal(period({range:'all'},'2026-12-01','2020-01-01').previous,null);
 assert.equal(difference({name:'runs',unit:'runs',value:25,n:1},{name:'runs',unit:'runs',value:0,n:1})?.percent,null);
});
import { wellness } from '@/services/reporting/development';
import { reportCsv } from '@/services/reporting/csv';
import { computeBattingAnalytics } from '@/services/analytics/cricket-performance';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import { createScopedDatasetCache } from '@/services/analytics/shared-dataset';

test('daily nutrition preserves missing macros and excludes ambiguous daily totals',()=>{
 const input=[
  {date:'2026-06-01',mealType:'breakfast',proteinG:20,calories:null},
  {date:'2026-06-01',mealType:'lunch',proteinG:30,calories:400},
  {date:'2026-06-02',mealType:'lunch',proteinG:null,calories:200},
  {date:'2026-06-03',mealType:'daily_total',proteinG:200,calories:1000},
  {date:'2026-06-03',mealType:'lunch',proteinG:30,calories:200},
 ];
 const db={nutritionRecords:()=>input} as unknown as ScopedDatasetCache;
 const s=wellness(db,p,{},'nutrition',true);
 const m=Object.fromEntries(s.metrics.map(x=>[x.name,x]));
 assert.equal(m['Mean recorded protein'].value,50);assert.equal(m['Mean recorded protein'].n,1);
 assert.equal(m['Mean recorded calories'].value,300);assert.equal(m['Mean recorded water'].value,null);
 assert.match(s.note,/1 days with overlapping/);
});
test('missing recovery stays missing and late bedtimes straddling midnight have a small spread',()=>{
 const db={sleepRecords:()=>[{date:'2026-06-01',durationHours:7,bedtime:'23:50'},{date:'2026-06-02',durationHours:8,bedtime:'00:10'}],recoveryRecords:()=>[],activitySessions:()=>[]} as unknown as ScopedDatasetCache;
 const ms=Object.fromEntries(wellness(db,p,{},'recovery',true).metrics.map(m=>[m.name,m.value]));
 assert.equal(ms['Bedtime variability'],10);assert.equal(ms['Mean energy'],null);assert.equal(ms['Mean sleep'],7.5);
});
test('recent rate denominators stay pooled, and unknown dismissal cannot yield a batting average',()=>{
 const b=computeBattingAnalytics(ds.battingPerformances());assert.equal(b.recent5Average,50);assert.equal(b.recent5StrikeRate,125);
 assert.equal(computeBattingAnalytics([...ds.battingPerformances(),{...ds.battingPerformances()[0],dismissal:null}]).battingAverage,null);
});
test('CSV exports numeric observations and limitations and omits routes and formula execution',()=>{
 const text=reportCsv({Athlete:'=SUM(1)'},[{key:'secret-key',title:'Batting',note:'Measured innings',metrics:[{name:'Runs',value:22,n:1,unit:'runs'}],plots:[{title:'Scores',unit:'runs',points:[{label:'2026-06-01',value:22,href:'/matches/private-id'}]}]}],[]);
 assert.ok(text.includes('"\'=SUM(1)"'));assert.ok(text.includes('22,"runs",1'));assert.ok(text.includes('Measured innings'));assert.ok(!text.includes('private-id'));assert.ok(!text.includes('secret-key'));
});
test('fresh scoped SQLite reports reflect edits and exclude archived, other-athlete and non-real entries',()=>{
 const sqlite=new Database(':memory:');try{
  initializeDatabase(sqlite);
  const db=drizzle(sqlite,{schema});
  for(const id of ['owner','other'])db.insert(schema.athletes).values({id,name:id,dataClass:'REAL'}).run();
  const insert=(id:string,athleteId:string,dataClass:'REAL'|'DEMO'|'TEST'|'UNKNOWN')=>db.insert(schema.activitySessions).values({id,athleteId,dataClass,date:'2026-06-01',activityType:'gym',durationMinutes:30,rpe:4}).run();
  for(const c of ['REAL','DEMO','TEST','UNKNOWN'] as const)insert(c,'owner',c);
  insert('other-row','other','REAL');
  const read=()=>training(createScopedDatasetCache(db,'owner','REAL'),p,{},false).metrics.find(m=>m.name==='Session load')!.value;
  assert.equal(read(),120);sqlite.prepare('UPDATE activity_sessions SET duration_minutes=45 WHERE id=?').run('REAL');assert.equal(read(),180);
  sqlite.prepare('UPDATE activity_sessions SET record_status=? WHERE id=?').run('archived','REAL');assert.equal(read(),null);
  assert.equal(sqlite.pragma('integrity_check',{simple:true}),'ok');
 }finally{sqlite.close();}
});
test('large histories keep every eligible session and include lookback observations in trailing load',()=>{
 const long={activitySessions:()=>Array.from({length:5000},(_,i)=>({id:String(i),date:i<100?'2026-05-31':'2026-06-01',durationMinutes:10,rpe:i%2===0?null:5,activityType:'batting',source:'manual'}))} as unknown as ScopedDatasetCache;
 const result=training(long,p,{},true);
 assert.equal(result.metrics.find(m=>m.name==='Recorded duration')?.value,49000);
 assert.equal(result.metrics.find(m=>m.name==='Session load')?.value,122500);
 assert.equal(result.plots.find(s=>s.title==='Trailing 7-day load on training days')?.points[0].value,125000);
 assert.equal(result.plots.find(s=>s.title==='Duration for each recorded session')?.points.length,4900);
});

import { NextRequest } from 'next/server';
import { GET as performanceExportGet } from '@/app/performance/export/route';
import { POST as performanceSummaryPost } from '@/app/api/performance/summary/route';
import { athletic } from '@/services/reporting/development';
import { evaluateDeltaTone } from '@/services/reporting/model';
import { generateGroundedReportNarrative } from '@/services/reporting/narrative';

test('athlete with zero performance records yields null denominators and empty plots without fabricating values', () => {
  const emptyDs = {
    matches: () => [],
    battingPerformances: () => [],
    bowlingPerformances: () => [],
    fieldingPerformances: () => [],
    activitySessions: () => [],
    physicalTraining: () => [],
    cricketSkillTraining: () => [],
    sleepRecords: () => [],
    recoveryRecords: () => [],
    nutritionRecords: () => [],
  } as unknown as ScopedDatasetCache;

  const c = cricket(emptyDs, p, {}, true);
  assert.equal(c[0].metrics.find((m) => m.name === 'Matches played')?.value, 0);
  assert.equal(c[0].metrics.find((m) => m.name === 'Recorded runs')?.value, null);
  assert.equal(c.length, 1);

  const t = training(emptyDs, p, {}, true);
  assert.equal(t.metrics.find((m) => m.name === 'Sessions')?.value, 0);
  assert.equal(t.metrics.find((m) => m.name === 'Session load')?.value, null);

  const a = athletic(emptyDs, p, {}, true, { weightKg: null });
  assert.equal(a.metrics.find((m) => m.name === 'Running distance')?.value, null);
  assert.equal(a.plots.every((pl) => pl.points.length === 0), true);
});

test('evaluateDeltaTone handles metric improvement polarity without assuming higher is always better', () => {
  assert.equal(evaluateDeltaTone('Economy', -0.6), 'favorable');
  assert.equal(evaluateDeltaTone('Economy', 0.8), 'unfavorable');
  assert.equal(evaluateDeltaTone('Bowling average', -3.2), 'favorable');
  assert.equal(evaluateDeltaTone('Distance-weighted pace', -0.25), 'favorable');
  assert.equal(evaluateDeltaTone('Batting average', 4.5), 'favorable');
  assert.equal(evaluateDeltaTone('Session load', 220), 'neutral');
});

test('athletic development computes distance-weighted pace, preserves profile weight, and exposes stacked training plot', () => {
  const athDs = {
    activitySessions: () => [
      { id: 'r1', date: '2026-06-05', durationMinutes: 30, activityType: 'running', source: 'manual', rpe: 7 },
      { id: 'r2', date: '2026-06-12', durationMinutes: 30, activityType: 'running', source: 'manual', rpe: 8 },
      { id: 'b1', date: '2026-06-14', durationMinutes: 60, activityType: 'batting', source: 'manual', rpe: 6 },
    ],
    physicalTraining: () => [
      { id: 'p1', sessionId: 'r1', date: '2026-06-05', modality: 'running', durationMinutes: 30, distanceMeters: 5000, rpe: 7, source: 'manual' },
      { id: 'p2', sessionId: 'r2', date: '2026-06-12', modality: 'running', durationMinutes: 30, distanceMeters: 7000, rpe: 8, source: 'manual' },
    ],
  } as unknown as ScopedDatasetCache;

  const athSec = athletic(athDs, p, {}, true, { weightKg: 74.5 });
  assert.equal(athSec.metrics.find((m) => m.name === 'Running distance')?.value, 12);
  assert.equal(athSec.metrics.find((m) => m.name === 'Distance-weighted pace')?.value, 5);
  assert.equal(athSec.metrics.find((m) => m.name === 'Profile body weight')?.value, 74.5);

  const trSec = training(athDs, p, {}, true, { allowedSessionIds: new Set(['r1', 'b1']) });
  assert.equal(trSec.metrics.find((m) => m.name === 'Sessions')?.value, 2);
  const stacked = trSec.plots.find((pl) => pl.kind === 'stacked');
  assert.ok(stacked);
  assert.ok(stacked.points.some((pt) => pt.stack?.some((seg) => seg.name === 'Cricket Skill' && seg.value === 60)));
});

test('deterministic narrative generator produces grounded non-causal summary when AI is disabled or unavailable', async () => {
  const cricketSections = cricket(ds, p, {}, true);
  const trainSection = training(ds, p, {}, true);
  const summary = await generateGroundedReportNarrative(
    {
      identity: 'Rohan Sharma',
      classification: 'REAL',
      profile: 'Bowling all-rounder',
      timezone: 'Asia/Calcutta',
      window: { start: p.start, end: p.end, days: 30, previous: null },
      sections: [...cricketSections, trainSection],
      previous: [],
    },
    { allowAi: false }
  );

  assert.equal(summary.mode, 'deterministic');
  assert.ok(summary.highlights.length >= 2);
  assert.match(summary.caution, /do not establish causation/i);
  assert.match(summary.overview, /2026-06-01 to 2026-06-30/);
});

test('unauthenticated requests to performance export and narrative summary endpoints return 401', async () => {
  const exportRes = await performanceExportGet(new NextRequest('http://127.0.0.1:3000/performance/export?view=overview'));
  assert.equal(exportRes.status, 401);

  const summaryRes = await performanceSummaryPost(
    new NextRequest('http://127.0.0.1:3000/api/performance/summary', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: { range: '30' } }),
    })
  );
  assert.equal(summaryRes.status, 401);
});
