"use strict";
const COLORS={gallup:"#38a3ff",realmeter:"#e79735",nbs:"#38b98a"};
const DAY=86400000;
const el=id=>document.getElementById(id);
const dateMs=date=>Date.parse(date+"T00:00:00Z");
const formatDate=ms=>new Date(ms).toISOString().slice(0,10);
const fmt=(x,unit="")=>x==null?"—":Number(x.toFixed(1))+unit;
const delta=x=>x==null?"—":(x>0?"+":"")+fmt(x,"%p");
const esc=value=>String(value??"—").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const link=(url,label)=>{try{const u=new URL(url);if(u.protocol!=="https:")return esc(label);return '<a href="'+esc(u.href)+'" target="_blank" rel="noopener noreferrer">'+esc(label)+'</a>';}catch{return esc(label)}};
const verified={official:"원문 확인",commissioner:"의뢰기관 보도",secondary:"보도 확인·원문 미확인"};
function recentAverage(rows,end){const window=rows.filter(row=>dateMs(end)-dateMs(row.end)>=0&&dateMs(end)-dateMs(row.end)<28*DAY);return window.length>=2?window.reduce((sum,row)=>sum+row.positive,0)/window.length:null}
function render(data){
const agencies=Object.entries(data.agencies);
const series=Object.fromEntries(agencies.map(([id])=>[id,data.polls.filter(p=>p.agency===id&&p.status==="published"&&Number.isFinite(p.positive)).sort((a,b)=>a.end.localeCompare(b.end))]));
el("checked").textContent="최종 자료 확인 "+data.lastChecked+" · 수록 "+data.polls.length+"건 · 금요일 18시 정기 확인";
el("coverage").textContent=data.coverage;
el("cards").innerHTML=agencies.map(([id,a])=>{const list=series[id],last=list.at(-1),prev=list.at(-2);if(!last)return '<article class="approval-panel">'+esc(a.name)+' · 미확인</article>';
const diff=prev&&dateMs(last.end)-dateMs(prev.end)<=14*DAY?last.positive-prev.positive:last.previousChange??null;
return '<article class="approval-panel"><div class="approval-label">'+esc(a.name)+' · '+esc(a.cadence)+'</div><div class="approval-value" style="color:'+COLORS[id]+'">'+fmt(last.positive,"%")+'</div><div>부정 '+fmt(last.negative,"%")+' · 직전 조사 대비 '+delta(diff)+'</div><p class="muted">최근 4주 관측 평균 '+fmt(recentAverage(list,last.end),"%")+'<br>조사 종료 '+esc(last.end)+' · '+link(last.source,verified[last.verification]??"출처")+'</p></article>'}).join("");
const latest=agencies.map(([id,a])=>({name:a.name,last:series[id].at(-1),rows:series[id]})).filter(x=>x.last);
el("analysis").innerHTML=latest.map(({name,last,rows})=>{const prev=rows.at(-2);const d=prev&&dateMs(last.end)-dateMs(prev.end)<=14*DAY?last.positive-prev.positive:last.previousChange??null;return '<p><strong>'+esc(name)+'</strong> '+fmt(last.positive,"%")+' ('+esc(last.end)+') · 직전 공표 대비 '+delta(d)+' · '+(d==null?'비교 자료 미확인':d<0?'수치 하락':d>0?'수치 상승':'수치 동일')+'</p>'}).join("")+(latest.length>1?'<p>최신 각 기관 긍정률의 최대–최소 차이 '+fmt(Math.max(...latest.map(x=>x.last.positive))-Math.min(...latest.map(x=>x.last.positive)),"%p")+' (조사일 상이)</p>':'');
const datasets=agencies.flatMap(([id,a])=>{const rows=series[id];return [{label:a.name,data:rows.map(p=>({x:dateMs(p.end),y:p.positive})),color:COLORS[id],borderColor:COLORS[id],backgroundColor:COLORS[id],pointRadius:3,spanGaps:(id==="nbs"?21:9)*DAY,tension:0},{label:a.name+" 4주 평균",data:rows.map(p=>({x:dateMs(p.end),y:recentAverage(rows,p.end)})),borderColor:COLORS[id],backgroundColor:COLORS[id],borderDash:[5,4],pointRadius:0,spanGaps:false,tension:0}]});
let chart;
function redraw(months){if(!window.Chart)return;const end=Math.max(...data.polls.map(p=>dateMs(p.end))),d=new Date(end);d.setUTCMonth(d.getUTCMonth()-months);const min=months?Math.max(dateMs(data.termStart),d.getTime()):dateMs(data.termStart);if(chart)chart.destroy();
chart=new Chart(el("chart"),{type:"line",data:{datasets:datasets.map(ds=>({...ds,data:ds.data.filter((p,i,arr)=>p.x>=min).flatMap((p,i,arr)=>i&&p.x-arr[i-1].x> (ds.label.includes("NBS")?21:9)*DAY?[{x:(p.x+arr[i-1].x)/2,y:null},p]:[p]),spanGaps:false}))},options:{responsive:true,maintainAspectRatio:false,parsing:false,interaction:{mode:"nearest",intersect:false},scales:{x:{type:"linear",min,max:end,ticks:{callback:v=>formatDate(v).slice(5),maxTicksLimit:8},grid:{color:"#64748b26"}},y:{min:0,max:100,ticks:{callback:v=>v+"%"},grid:{color:"#64748b26"}}},plugins:{legend:{labels:{color:getComputedStyle(document.body).color}},tooltip:{callbacks:{title:items=>formatDate(items[0].parsed.x),label:item=>item.dataset.label+" "+fmt(item.parsed.y,"%")}}}}});}
document.querySelectorAll("[data-months]").forEach(button=>button.addEventListener("click",()=>{document.querySelectorAll("[data-months]").forEach(b=>b.setAttribute("aria-pressed",String(b===button)));redraw(Number(button.dataset.months))}));redraw(3);
if(!window.Chart)el("chart").parentElement.insertAdjacentHTML("afterend","<p>차트 라이브러리를 불러오지 못했습니다. 아래 원자료 표를 확인하세요.</p>");
const titles={age:"연령",region:"지역",ideology:"이념성향"};
el("groups").innerHTML=agencies.map(([id,a])=>{const rows=series[id].filter(p=>p.subgroups),last=rows.at(-1),prev=rows.at(-2);if(!last)return '<p>'+esc(a.name)+' 교차집계표 미확인</p>';return '<h3>'+esc(a.name)+' ('+esc(last.end)+')</h3>'+Object.entries(last.subgroups).map(([type,values])=>'<h4>'+esc(titles[type]??type)+'</h4><table><thead><tr><th>집단</th><th>표본</th><th>긍정</th><th>부정</th><th>직전 변화</th></tr></thead><tbody>'+values.map(([label,n,p,m])=>{const old=prev?.subgroups?.[type]?.find(r=>r[0]===label);return '<tr><td>'+esc(label)+'</td><td>'+fmt(n)+'</td><td>'+fmt(p,"%")+'</td><td>'+fmt(m,"%")+'</td><td>'+delta(p!=null&&old?.[2]!=null?p-old[2]:null)+'</td></tr>'}).join("")+'</tbody></table>').join("")}).join("");
el("events").innerHTML=data.events.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(e=>'<p><time>'+esc(e.date)+'</time> · '+esc(e.name)+' '+link(e.source,"자료")+'</p>').join("");
el("gaps").innerHTML=data.nonPublication.map(e=>'<p class="muted">'+esc(data.agencies[e.agency].name)+' '+esc(e.start)+'~'+esc(e.end)+' · '+esc(e.reason)+' '+link(e.source,"근거")+'</p>').join("")+'<p class="muted">기록 없는 기간은 수집·원문 검증 여부 미확인입니다. — 는 해당 항목의 미확인 또는 미공개입니다.</p>';
el("rows").innerHTML=data.polls.slice().sort((a,b)=>b.end.localeCompare(a.end)).map(p=>'<tr><td>'+esc(data.agencies[p.agency].name)+'</td><td>'+esc(p.start)+' ~ '+esc(p.end)+'</td><td>'+esc(p.published)+'</td><td>'+fmt(p.positive,"%")+'</td><td>'+fmt(p.negative,"%")+'</td><td>'+fmt(p.sample)+'</td><td>'+fmt(p.margin,"%p")+'</td><td>'+esc(p.method)+'</td><td>'+link(p.source,verified[p.verification]??"출처")+'</td></tr>').join("");
}
fetch("./data.json",{cache:"no-store"}).then(r=>{if(!r.ok)throw new Error("HTTP "+r.status);return r.json()}).then(render).catch(e=>{el("checked").textContent="자료 로드 실패: "+e.message});
