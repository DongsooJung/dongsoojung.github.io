import { DurableObject } from 'cloudflare:workers';

export const recipient = 'ceo@stargateedu.co.kr';
const types = new Set(['meeting','materials','proposal']);
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const reply = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const ready = env => Boolean(env.IR_RECORDS && env.IR_MAIL_KEY && env.IR_MAIL_FROM && env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY);
export function expiresAt(time) {
  const date = new Date(time), day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth()+7,0);
  date.setUTCDate(Math.min(day,date.getUTCDate()));
  return date.getTime();
}
export class InvestorRecord extends DurableObject {
  async save(record,bytes) {
    const storage = this.ctx.storage;
    const expiry = expiresAt(Date.now());
    await storage.transaction(async tx => {
      if(await tx.get('record')) return;
      await tx.put('record',{...record,expiry});
      for(let i=0;i<bytes.length;i+=64000) await tx.put('file:'+String(i).padStart(9,'0'),bytes.slice(i,i+64000));
      await tx.setAlarm(Date.now()+1000);
    });
  }
  async read(file) {
    const record = await this.ctx.storage.get('record');
    if(!record || Date.now()>=record.expiry) return null;
    if(!file) return record;
    if(!record.hasPdf) return null;
    return new Blob([...((await this.ctx.storage.list({prefix:'file:'})).values())],{type:'application/pdf'});
  }
  async alarm() {
    const storage=this.ctx.storage, record=await storage.get('record');
    if(!record || Date.now()>=record.expiry) { await storage.deleteAll(); return; }
    // Keep deletion scheduled independently of notification delivery.
    await storage.setAlarm(Math.min(record.expiry,Date.now()+3600000));
    if(!await storage.get('notified')) {
      const result=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+this.env.IR_MAIL_KEY,'Content-Type':'application/json','Idempotency-Key':record.id},body:JSON.stringify({from:this.env.IR_MAIL_FROM,to:[recipient],subject:'STARGATE EDU 투자 문의 · '+record.kind,text:'접수번호 '+record.id+'\nhttps://stargate.stargate8225.workers.dev/api/admin/invest/'+record.id})});
      if(!result.ok) return;
      await storage.put('notified',true);
    }
    await storage.setAlarm(record.expiry);
  }
}
export async function handleInvestor(request,env,admin=false) {
  const url=new URL(request.url);
  if(admin) {
    const [, , , , id, part]=url.pathname.split('/');
    if(request.method!=='GET' || !idPattern.test(id) || (part && part!=='pdf')) return reply({},404);
    const record=await env.IR_RECORDS.get(env.IR_RECORDS.idFromName(id)).read(part==='pdf');
    if(!record) return reply({},404);
    if(part==='pdf') return new Response(record,{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="proposal.pdf"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    return reply({...record,pdf:record.hasPdf?url.pathname+'/pdf':null});
  }
  if(request.method==='GET') return reply({ready:ready(env),siteKey:env.TURNSTILE_SITE_KEY});
  if(!ready(env)) return reply({error:'접수 준비 중입니다.'},503);
  if(request.method!=='POST' || request.headers.get('origin')!==url.origin) return reply({},403);
  const size=Number(request.headers.get('content-length'));
  if(!size || size>10100000) return reply({error:'파일 용량을 확인해 주세요.'},413);
  const f=await request.formData(), val=k=>String(f.get(k)||'').trim();
  const id=val('id'), kind=val('kind'), email=val('email'), org=val('org'), name=val('name'), phone=val('phone'), message=val('message'), link=val('link');
  const file=f.get('pdf'), hasPdf=file instanceof File && file.size>0;
  if(!idPattern.test(id)||!types.has(kind)||!org||org.length>160||!name||name.length>100||!/^\S+@\S+\.\S+$/.test(email)||email.length>254||phone.length>64||message.length>4000||val('consent')!=='yes') return reply({error:'필수 항목과 입력 길이를 확인해 주세요.'},400);
  if(kind==='proposal' ? Boolean(link)===hasPdf : Boolean(link)||hasPdf) return reply({error:'제안서 제출 방식을 확인해 주세요.'},400);
  if(link && (!URL.canParse(link)||new URL(link).protocol!=='https:'||link.length>2048)) return reply({error:'HTTPS 문서 링크를 입력해 주세요.'},400);
  if(hasPdf && (file.size>10000000||!file.name.toLowerCase().endsWith('.pdf')||await file.slice(0,5).text()!=='%PDF-')) return reply({error:'10MB 이하 PDF를 선택해 주세요.'},400);
  const challenge=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:new URLSearchParams({secret:env.TURNSTILE_SECRET_KEY,response:val('cf-turnstile-response')})});
  const verification=await challenge.json();
  if(!verification.success||verification.hostname!==url.hostname||verification.action!=='invest') return reply({error:'스팸 방지 확인을 다시 진행해 주세요.'},400);
  await env.IR_RECORDS.get(env.IR_RECORDS.idFromName(id)).save({id,kind,email,org,name,phone,message,link,hasPdf,received:Date.now(),consent:'IR-6M-v1'},hasPdf?new Uint8Array(await file.arrayBuffer()):new Uint8Array());
  return reply({id},201);
}