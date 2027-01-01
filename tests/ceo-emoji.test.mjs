import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {handleCheer,recordCheer,flushCheers,recordNetworkCheer,cheerCutoff,cheerPage,cheerInbox} from '../cloudflare/ceo-emoji.mjs';

const now = Date.UTC(2027,0,1,1,0);
const noon = Date.UTC(2027,0,1,3,0);
const tag = i=>i.toString(16).padStart(32,'0');
const mock = {accessToken:async()=>'mock'};
const ok = async()=>Response.json({result_code:0});
function setup(){
  const db=new DatabaseSync(':memory:');
  const storage={
    sql:{exec(query,...args){
      const rows=db.prepare(query).all(...args);
      return {toArray:()=>rows,one:()=>{assert.equal(rows.length,1);return rows[0]}};
    }},
    transactionSync(fn){
      db.exec('BEGIN');
      try { const v=fn(); db.exec('COMMIT'); return v; }
      catch(e){db.exec('ROLLBACK');throw e}
    },
    saved:{access:'mock',expires:99},
    async get(){return this.saved},async put(k,v){this.saved=v}
  };
  const env={CEO_EMOJI_ENABLED:'true',KAKAO_REST_API_KEY:'fake',KAKAO_OWNER_REFRESH_TOKEN:'fake',
    VISITOR_ANALYTICS:{idFromName:x=>x,get:()=>({recordCheer:(k,t)=>recordNetworkCheer(storage,k,t,now)})}};
  const request=(body='{"emoji":"heart"}',method='POST',origin='https://stargateedu.co.kr',type='application/json')=>
    handleCheer(new Request('https://local.invalid/api/ceo-emoji',{method,headers:{Origin:origin,'Content-Type':type,'CF-Connecting-IP':'192.0.2.1'},body:method==='POST'?body:undefined}),env);
  const flush=(send=ok,time=noon,memos=mock)=>flushCheers(storage,env,memos,send,time);
  return {storage,env,request,flush,db};
}
test('gated config, CORS, method and content type',async()=>{
  const {request,env}=setup();
  assert.equal((await request('', 'OPTIONS','https://www.stargateedu.co.kr')).status,204);
  assert.equal((await request('', 'GET','https://elsewhere.invalid')).status,403);
  assert.equal((await request('', 'PUT')).status,405);
  assert.equal((await request('', 'POST',undefined,'text/plain')).status,415);
  assert.deepEqual(await (await request('', 'GET')).json(),{enabled:true});
  env.CEO_EMOJI_ENABLED='false';
  assert.deepEqual(await (await request('', 'GET')).json(),{enabled:false});
  assert.equal((await request()).status,503);
});
test('strict payload and IP cooldown without storing raw IP',async()=>{
  const {request,db}=setup();
  for(const body of ['null','{}','bad','{"emoji":"heart","name":"n"}','{"emoji":"other"}','{"emoji":"constructor"}'])
    assert.equal((await request(body)).status,400);
  assert.equal((await request('x'.repeat(97))).status,413);
  assert.equal((await request()).status,202);
  const again=await request();
  assert.equal(again.status,429);
  assert.equal(again.headers.get('Retry-After'),'60');
  assert.match(db.prepare('SELECT tag FROM cheer_limits').get().tag,/^[a-f0-9]{32}$/);
  assert.equal(db.prepare('SELECT count(*) n FROM cheer_queue').get().n,1);
});
test('per network and global limits expire',()=>{
  const {storage}=setup();
  for(let i=0;i<60;i++)assert.equal(recordCheer(storage,'wave',tag(i),now),0);
  assert.equal(recordCheer(storage,'rocket',tag(1),now+59000),1);
  assert.equal(recordCheer(storage,'rocket',tag(70),now+1),60);
  assert.equal(recordCheer(storage,'rocket',tag(1),now+60000),0);
});
test('five categories, Korean time, single nonempty digest',async()=>{
  const {storage,flush}=setup();
  assert.equal(await flush(),'empty');
  ['wave','clap','heart','bulb','rocket','wave'].forEach((k,i)=>recordCheer(storage,k,tag(i),now));
  assert.equal(await flush(async(url,opts)=>{
    const template=JSON.parse(opts.body.get('template_object'));
    assert.match(template.text,/6개.*\n👋 2   💛 1   👏 1   💡 1   🚀 1.*\n.*10:00/);
    return ok();
  }),'sent');
  assert.equal(await flush(),'empty');
});
test('credentials, 401 and 429 retry, unknown outcomes never repeat',async()=>{
  const {storage,flush}=setup();
  recordCheer(storage,'bulb',tag(3),now);
  assert.equal(await flush(ok,noon,{accessToken:async()=>{throw Error()}}),'retry');
  for(const status of [401,429])assert.equal(await flush(async()=>new Response(null,{status})),'retry');
  assert.equal(storage.saved.expires,0);
  assert.equal(await flush(async()=>{throw Error()}),'unconfirmed');
  assert.equal(await flush(),'empty');
});
test('new rows arriving during token refresh stay for next interval',async()=>{
  const {storage,flush}=setup();
  recordCheer(storage,'wave',tag(0),now);
  const during={accessToken:async()=>{recordCheer(storage,'rocket',tag(1),noon+1);return 'mock'}};
  assert.equal(await flush(ok,noon,during),'sent');
  assert.equal(await flush(async(url,opts)=>{
    assert.match(JSON.parse(opts.body.get('template_object')).text,/🚀 1/);
    return ok();
  },noon+10800000),'sent');
});
test('overlapping runs do not send twice',async()=>{
  const {storage,flush}=setup();
  recordCheer(storage,'wave',tag(0),now);
  let sent=0;const send=async()=>{sent++;return ok()};
  await Promise.all([flush(send),flush(send)]);
  assert.equal(sent,1);
});
test('retention cleanup also runs when disabled',async()=>{
  const {storage,env,flush,db}=setup();
  recordCheer(storage,'clap',tag(1),now);
  env.CEO_EMOJI_ENABLED='false';
  assert.equal(await flush(ok,noon+86400000),'disabled');
  for (const table of ['cheer_limits','cheer_queue'])assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
});
test('only the 8 KST boundaries run, not the other dashboard refreshes',()=>{
  const start=Date.UTC(2026,11,31,15,0);
  const times=[];
  for(let m=0;m<1440;m+=15){
    const at=start+m*60000;
    if(cheerCutoff(at+1234)!==null){
      assert.equal(cheerCutoff(at+1234),at);
      times.push(m/60);
    }
  }
  assert.deepEqual(times,[0,3,6,9,12,15,18,21]);
  assert.equal(cheerCutoff(undefined),null);
});
test('noon excludes exactly 12:00 and 12:15 does not flush; 15:00 delivers remainder once',async()=>{
  const {storage,flush}=setup();
  recordCheer(storage,'heart',tag(1),noon-1);
  recordCheer(storage,'wave',tag(2),noon);
  const messages=[];
  const send=async(url,opts)=>{messages.push(JSON.parse(opts.body.get('template_object')).text);return ok()};
  assert.equal(await flush(send,noon),'sent');
  assert.equal(await flush(send,noon),'empty');
  assert.equal(await flush(send,noon+900000),'skipped');
  assert.equal(await flush(send,noon+10800000),'sent');
  assert.equal(messages.length,2);
  assert.match(messages[0],/💛 1/);
  assert.doesNotMatch(messages[0],/👋/);
  assert.match(messages[1],/👋 1/);
});
test('KST midnight sends the previous evening, not the new day',async()=>{
  const {storage,flush}=setup();
  const midnight=Date.UTC(2027,0,1,15);
  recordCheer(storage,'rocket',tag(1),midnight-10);
  recordCheer(storage,'heart',tag(2),midnight+1);
  assert.equal(await flush(async(url,opts)=>{
    const text=JSON.parse(opts.body.get('template_object')).text;
    assert.match(text,/🚀 1/);
    assert.match(text,/23:59/);
    assert.doesNotMatch(text,/💛/);
    return ok();
  },midnight),'sent');
  assert.equal(await flush(ok,midnight+10800000),'sent');
});
test('owner inbox aggregates closed slots without Kakao credentials and never exposes a secret',async()=>{
  const {request,env,storage,flush}=setup();
  delete env.KAKAO_OWNER_REFRESH_TOKEN;
  env.KAKAO_REST_API_KEY='not-for-output';
  assert.equal((await request()).status,202);
  assert.equal(await flush(()=>{throw Error('no send')}),'inbox');
  assert.equal(cheerInbox(storage,noon-1)[0].total,0);
  const report=cheerInbox(storage,noon);
  assert.equal(report.length,8);
  assert.equal(report[0].total,1);
  assert.deepEqual(report[0].counts,[0,1,0,0,0]);
  const page=cheerPage(report,env);
  assert.equal(page.headers.get('cache-control'),'private, no-store');
  const markup=await page.text();
  assert.match(markup,/KAKAO_OWNER_REFRESH_TOKEN/);
  assert.doesNotMatch(markup,/not-for-output/);
  assert.equal(cheerInbox(storage,noon+86400000).reduce((n,r)=>n+r.total,0),0);
});
test('successful sends keep totals without repeating a message',async()=>{
  const {storage,flush}=setup();
  recordCheer(storage,'rocket',tag(1),now);
  recordCheer(storage,'rocket',tag(2),now+1);
  assert.equal(await flush(),'sent');
  assert.equal(cheerInbox(storage,noon)[0].total,2);
  assert.equal(await flush(),'empty');
});
