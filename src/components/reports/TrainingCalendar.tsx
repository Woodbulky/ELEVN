'use client';
import { useState } from 'react';
import type { Point } from '@/services/reporting/model';
export function TrainingCalendar({points}:{points:Point[]}){
  const months=[...new Set(points.map(p=>p.label.slice(0,7)))].sort();
  const [chosen,setChosen]=useState('');
  const month=months.includes(chosen)?chosen:months[months.length-1];
  if(!month)return null;
  const first=new Date(month+'-01T12:00:00Z');
  const days=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  const offset=(first.getUTCDay()+6)%7;
  const byDay=new Map(points.map(p=>[p.label,p.value]));
  return <div className="report-calendar"><label>Training calendar<select value={month} onChange={e=>setChosen(e.target.value)}>{months.map(m=><option key={m}>{m}</option>)}</select></label>
    <div className="calendar-days">{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=><b key={d}>{d}</b>)}
      {Array.from({length:offset},(_,i)=><span key={'blank'+i}/>)}
      {Array.from({length:days},(_,i)=>{const date=month+'-'+String(i+1).padStart(2,'0'),n=byDay.get(date);return <span key={date} className={n?'logged-day':''} title={date+' · '+(n?n+' sessions':'No matching entry')} aria-label={date+' · '+(n?n+' sessions':'No matching entry')}>{i+1}{n&&<small>{n}×</small>}</span>;})}
    </div><p className="report-note">Shaded days have matching sessions. Unshaded dates have no entry in this selection.</p></div>;
}
