'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { presets } from '@/services/reporting/model';
export function PeriodFields({range,start,end,today,timezone}:{range:string;start:string;end:string;today:string;timezone:string}){
  const [choice,setChoice]=useState(range);
  const router=useRouter();
  useEffect(()=>{
    const url=new URL(window.location.href);
    const local=Intl.DateTimeFormat().resolvedOptions().timeZone;
    if(!url.searchParams.has('tz')&&local&&local!==timezone){url.searchParams.set('tz',local);router.replace(url.pathname+url.search,{scroll:false});}
  },[router,timezone]);
  return <>
    <input name="tz" value={timezone} type="hidden"/>
    <label>Period<select name="range" value={choice} onChange={e=>setChoice(e.target.value)}>{Object.entries(presets).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
    {choice==='custom'&&<label>Custom start<input type="date" name="start" defaultValue={start} max={today} required/></label>}
    <label>Ending on<input type="date" name="end" defaultValue={end} max={today} required/></label>
  </>;
}
