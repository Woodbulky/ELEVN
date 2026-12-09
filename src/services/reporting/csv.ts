import type { Section } from './model';
export function reportCsv(meta:Record<string,string>,sections:Section[],previous:Section[]) {
  const rows:(string|number|null)[][]=[];
  for(const [key,value] of Object.entries(meta))rows.push([key,value]);
  rows.push([],['Section','Metric or observation','Date or label','Current value','Unit','Current sample','Previous value','Previous sample','X value','Evidence / limitations']);
  for(const s of sections){
    rows.push([s.title,'Scope',null,null,null,null,null,null,null,s.note]);
    const old=previous.find(o=>o.key===s.key);
    for(const m of s.metrics){const prior=old?.metrics.find(x=>x.name===m.name);rows.push([s.title,m.name,null,m.value,m.unit,m.n,prior?.value??null,prior?.n??null]);}
    for(const series of s.plots)for(const pt of series.points)rows.push([s.title,series.title,pt.label,pt.value,series.unit,null,null,null,pt.x??null,pt.note??'']);
    for(const link of s.links??[])rows.push([s.title,'Supporting information',null,null,null,null,null,null,null,link.label]);
  }
  return '\uFEFF'+rows.map(row=>row.map(cell=>{
    if(cell==null)return '';
    if(typeof cell==='number')return String(cell);
    const safe=/^[\s]*[=+@-]|^[\t\r\n]/.test(cell)?"'"+cell:cell;
    return '"'+safe.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n');
}
