const origins = new Set(['https://stargateedu.co.kr','https://www.stargateedu.co.kr']);
const icons = new Map([['wave','👋'],['heart','💛'],['clap','👏'],['bulb','💡'],['rocket','🚀']]);
const active = env => env.CEO_EMOJI_ENABLED === 'true';
const configured = env => !!env.KAKAO_REST_API_KEY &&
  !!env.KAKAO_OWNER_REFRESH_TOKEN;

// KST is UTC+9, so the three-hour boundaries coincide with UTC.
const interval = 3 * 60 * 60 * 1000;
export function cheerCutoff(scheduledTime) {
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime <= 0 || scheduledTime % interval >= 60000) return null;
  return Math.floor(scheduledTime / interval) * interval;
}
const encoder = new TextEncoder();

export async function recordNetworkCheer(storage,kind,ip,now=Date.now()) {
  const sql = storage.sql;
  sql.exec('CREATE TABLE IF NOT EXISTS cheer_config (id INTEGER PRIMARY KEY, salt TEXT NOT NULL)');
  let secret = sql.exec('SELECT salt FROM cheer_config WHERE id=1').toArray()[0]?.salt;
  if (!secret) {
    secret = crypto.randomUUID()+crypto.randomUUID();
    sql.exec('INSERT INTO cheer_config VALUES(1,?)',secret);
  }
  const key = await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const bytes = await crypto.subtle.sign('HMAC',key,encoder.encode('cheer:'+ip));
  const tag = Array.from(new Uint8Array(bytes).slice(0,16),n=>n.toString(16).padStart(2,'0')).join('');
  return recordCheer(storage,kind,tag,now);
}

export async function handleCheer(req,env) {
  const origin = req.headers.get('Origin');
  const headers = new Headers({'Cache-Control':'no-store','Vary':'Origin'});
  const reply = (data,status=200) => Response.json(data,{status,headers});
  if (!origins.has(origin)) return reply({},403);
  headers.set('Access-Control-Allow-Origin',origin);
  if (req.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers','Content-Type');
    headers.set('Access-Control-Max-Age','600');
    return new Response(null,{status:204,headers});
  }
  if (req.method === 'GET') return reply({enabled:active(env)});
  if (req.method !== 'POST') return reply({},405);
  if (!active(env)) return reply({},503);
  if (req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return reply({},415);
  if (Number(req.headers.get('Content-Length')) > 96) return reply({},413);
  let body;
  try {
    const reader = req.body.getReader();
    let bytes = 0, raw = '';
    const decoder = new TextDecoder('utf-8',{fatal:true});
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 96) { await reader.cancel(); return reply({},413); }
      raw += decoder.decode(value,{stream:true});
    }
    body = JSON.parse(raw+decoder.decode());
    if (!icons.has(body?.emoji) || Object.keys(body).length !== 1) return reply({},400);
  } catch { return reply({},400); }
  const ip = req.headers.get('CF-Connecting-IP');
  if (!ip) return reply({},503);
  try {
    const ns = env.VISITOR_ANALYTICS;
    const obj = ns.get(ns.idFromName('stargate-visitors-v1'));
    const retry = await obj.recordCheer(body.emoji,ip);
    if (retry) {
      headers.set('Retry-After',String(retry));
      return reply({retry},429);
    }
    return reply({accepted:true},202);
  } catch { return reply({},503); }
}

function prepare(sql,now) {
  sql.exec('CREATE TABLE IF NOT EXISTS cheer_limits (tag TEXT PRIMARY KEY, until_ms INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS cheer_expiry ON cheer_limits(until_ms)');
  sql.exec('CREATE TABLE IF NOT EXISTS cheer_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, at_ms INTEGER NOT NULL, state TEXT NOT NULL DEFAULT \'waiting\')');
  sql.exec('CREATE TABLE IF NOT EXISTS cheer_totals (slot INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(slot,kind))');
  sql.exec('DELETE FROM cheer_totals WHERE slot<?',Math.floor(now/interval)*interval-86400000);
  sql.exec('DELETE FROM cheer_limits WHERE until_ms<=?',now);
  sql.exec('DELETE FROM cheer_queue WHERE at_ms<=?',now-86400000);
}

export function recordCheer(storage,kind,tag,now=Date.now()) {
  if (!icons.has(kind) || !/^[a-f0-9]{32}$/.test(tag)) throw new Error('Bad reaction');
  const sql = storage.sql;
  return storage.transactionSync(() => {
    prepare(sql,now);
    const limit = sql.exec('SELECT until_ms FROM cheer_limits WHERE tag=?',tag).toArray()[0];
    if (limit) return Math.ceil((limit.until_ms-now)/1000);
    if (sql.exec('SELECT count(*) AS n FROM cheer_limits').one().n >= 60 ||
        sql.exec('SELECT count(*) AS n FROM cheer_queue').one().n >= 2000) return 60;
    sql.exec('INSERT INTO cheer_limits VALUES(?,?)',tag,now+60000);
    sql.exec('INSERT INTO cheer_queue(kind,at_ms) VALUES(?,?)',kind,now);
    sql.exec('INSERT INTO cheer_totals VALUES(?,?,1) ON CONFLICT(slot,kind) DO UPDATE SET n=n+1',Math.floor(now/interval)*interval,kind);
    return 0;
  });
}

export function summary(rows) {
  const counts = [...icons].map(([key,icon])=>[icon,rows.filter(row=>row.kind===key).length])
    .filter(([,n])=>n).map(([icon,n])=>icon+' '+n).join('   ');
  const clock = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  return '스타게이트 에듀 · 대표님께 온 이모지 '+rows.length+'개\n'+counts+'\n마지막 접수 '+clock.format(rows.at(-1).at_ms)+' (한국시간)';
}

export function cheerInbox(storage,now=Date.now()) {
  const sql=storage.sql;
  prepare(sql,now);
  const end=Math.floor(now/interval)*interval;
  const rows=sql.exec('SELECT slot,kind,n FROM cheer_totals WHERE slot>=? AND slot<? ORDER BY slot DESC',end-86400000,end).toArray();
  return Array.from({length:8},(_,i)=>{
    const start=end-(i+1)*interval;
    const counts=Array.from(icons.keys(),code=>rows.find(row=>row.slot===start && row.kind===code)?.n || 0);
    return {start,counts,total:counts.reduce((a,b)=>a+b,0)};
  });
}

// Called only after the same owner-email and Cloudflare Access checks as the visitor dashboard.
export function cheerPage(periods,env) {
  const time = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const date = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'numeric',day:'numeric'});
  const missing = ['KAKAO_REST_API_KEY','KAKAO_OWNER_REFRESH_TOKEN'].filter(k=>!env[k]);
  const state = !active(env) ? '접수 중지' : missing.length ? '카카오톡 연결 대기 · 미설정 항목 '+missing.join(', ') : '카카오톡 발송 설정됨 · 실제 수신은 나와의 채팅에서 확인하세요.';
  const body=periods.map(p=>'<tr><th scope="row">'+date.format(p.start)+' '+time.format(p.start)+' – '+time.format(p.start+interval)+'</th>'+
    p.counts.map(n=>'<td>'+Number(n)+'</td>').join('')+'<td><b>'+Number(p.total)+'</b></td></tr>').join('');
  return new Response(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>대표 이모지 수신함 | STARGATE EDU</title>
  <style>body{font:16px/1.6 system-ui,sans-serif;margin:5vh auto;max-width:830px;padding:0 16px;color:#181818;word-break:keep-all;overflow-wrap:anywhere}h1{margin:.2em 0;font-size:28px}a{color:#164878}p{font-size:14px}div{overflow-x:auto}table{width:100%;border-collapse:collapse;white-space:nowrap;text-align:center;font-variant-numeric:tabular-nums}td,th{padding:12px 8px;border-bottom:1px solid #ddd}th:first-child{text-align:left;font-size:14px}thead{background:#f4f4f1}tbody tr:first-child{background:#fff7d7}small{color:#555}</style>
  <small>STARGATE EDU · 대표 전용</small><h1>이모지 수신함</h1>
  <p>한국시간 기준으로 집계가 끝난 최근 8개 구간입니다. 진행 중인 구간은 다음 3시간 정각에 표시됩니다.</p>
  <div><table><thead><tr><th>접수 시간</th>${[...icons.values()].map(icon=>'<th>'+icon+'</th>').join('')}<th>합계</th></tr></thead><tbody>${body}</tbody></table></div>
  <p>${state}</p><p><a href="?emoji=1">새로고침</a>　<a href="/admin/visitors/">방문 통계</a></p></html>`,{headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','Vary':'Cf-Access-Jwt-Assertion, Cookie',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    'X-Robots-Tag':'noindex, nofollow','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'
  }});
}

// Same Durable Object and OAuth storage as VisitMemos. No additional alarm.
export async function flushCheers(storage,env,memos,send=fetch,now=Date.now()) {
  const sql = storage.sql;
  const cutoff = cheerCutoff(now);
  if (cutoff === null) return 'skipped';
  prepare(sql,now);
  if (!active(env)) return 'disabled';
  if (!configured(env)) return 'inbox';
  const rows = sql.exec("SELECT id,kind,at_ms FROM cheer_queue WHERE state='waiting' AND at_ms<? ORDER BY id",cutoff).toArray();
  if (!rows.length) return 'empty';
  let token;
  try { token = await memos.accessToken(); }
  catch { console.warn('Cheer OAuth unavailable'); return 'retry'; }
  const end = rows.at(-1).id;
  const url = 'https://stargateedu.co.kr/';
  const template = {object_type:'text',text:summary(rows),link:{web_url:url,mobile_web_url:url},button_title:'홈페이지 열기'};
  const batch = 'reserved:'+end;
  const claimed = storage.transactionSync(()=>{
    if (sql.exec("SELECT count(*) AS n FROM cheer_queue WHERE state='waiting' AND id<=? AND at_ms<?",end,cutoff).one().n !== rows.length) return false;
    sql.exec("UPDATE cheer_queue SET state=? WHERE state='waiting' AND id<=? AND at_ms<?",batch,end,cutoff);
    return true;
  });
  if (!claimed) return 'busy';
  try {
    const res = await send('https://kapi.kakao.com/v2/api/talk/memo/default/send',{
      method:'POST',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000),
      body:new URLSearchParams({template_object:JSON.stringify(template)})});
    if (res.status===429 || res.status===401) {
      sql.exec("UPDATE cheer_queue SET state='waiting' WHERE state=?",batch);
      if (res.status===401) {
        const saved = await storage.get('kakaoOwnerOAuth');
        if (saved?.access===token) await storage.put('kakaoOwnerOAuth',{...saved,expires:0});
      }
      console.warn('Cheer memo deferred',res.status);
      return 'retry';
    }
    if (res.ok && (await res.json()).result_code===0) {
      sql.exec("DELETE FROM cheer_queue WHERE state=?",batch);
      return 'sent';
    }
  } catch { /* Do not repeat an ambiguous transmission. */ }
  console.warn('Cheer memo unconfirmed');
  return 'unconfirmed';
}
