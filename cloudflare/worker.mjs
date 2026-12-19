import { DurableObject } from 'cloudflare:workers';
import { AnalyticsStore, RequestError, prepareHistoryImport } from './analytics.mjs';
import { handleRequest } from './routes.mjs';
import { DashboardStore } from './dashboard-refresh.mjs';
import { SiteAlerts } from './site-alerts.mjs';
import { handleChatbot,channelOverlay} from '../server/sms/chatbot.mjs';
import {chatbotAdmin} from '../server/sms/chatbot-admin.mjs';
import { handleMembers, handleGoogleLoginPost } from './members.mjs';

export class VisitorAnalytics extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = new AnalyticsStore(ctx.storage);
    this.dashboards = new DashboardStore(ctx.storage);
    this.dashboardEnv = env;
    this.alerts = new SiteAlerts(ctx.storage,env);
  }
  async analytics(method, payload, notify=false, geo=null, origin=undefined) {
    const result = this.store.call(method, payload, Date.now(), geo);
    if(notify&&result===true&&['record_site_usage_event','record_site_visit'].includes(method)) {
      // A new daily visit record (sites without page_view events) counts as one page visit.
      const event=method==='record_site_visit'?{p_visitor_id:payload.p_visitor_id,p_event_type:'page_view',p_page_path:payload.p_path}:payload;
      try {await this.alerts.record(event,origin);} catch {console.error('Site alert enqueue failed');}
    }
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 86400000);
    return result;
  }
  async boardLimit() {
    return this.ctx.storage.transaction(async storage => {
      const previous=await storage.get('boardLastPost') || 0;
      if(Date.now()-previous<60000) return false;
      await storage.put('boardLastPost',Date.now());
      await storage.setAlarm(Date.now()+120000);
      return true;
    });
  }
  // 1:1 문의 게시판: 글 번호는 하나의 Durable Object에서만 증가시켜 겹치지 않게 한다.
  async inquirySequence() {
    return this.ctx.storage.transaction(async storage => {
      const next=(await storage.get('inquirySequence') || 0)+1;
      await storage.put('inquirySequence',next);
      return next;
    });
  }
  // 대표와의 전화상담: 신청 번호도 하나의 Durable Object에서만 증가시켜 겹치지 않게 한다.
  async phoneConsultSequence() {
    return this.ctx.storage.transaction(async storage => {
      const next=(await storage.get('phoneConsultSequence') || 0)+1;
      await storage.put('phoneConsultSequence',next);
      return next;
    });
  }
  // 1:1 문의 게시판·전화상담: 버킷별(windowMs 안에 max회) 요청 제한. 글 작성과 비밀번호 시도에 쓴다.
  async inquiryLimit(bucket,max,windowMs) {
    const now=Date.now();
    return this.ctx.storage.transaction(async storage => {
      const key='inquiryLimit:'+String(bucket).slice(0,160);
      const entry=await storage.get(key) || {count:0,reset:0};
      if(!entry.reset || entry.reset<=now) { entry.count=0; entry.reset=now+Number(windowMs); }
      if(entry.count>=Number(max)) return false;
      entry.count+=1;
      await storage.put(key,entry);
      return true;
    });
  }
  async importHistory(payload) {
    try { return { status: 200, result: this.store.importHistory(await prepareHistoryImport(payload)) }; }
    catch (error) {
      if (error instanceof RequestError) return { status: error.status, result: { error: error.message } };
      throw error;
    }
  }
  async refreshDashboards(trigger='scheduled') { return this.dashboards.refresh(this.dashboardEnv,{trigger}); }
  getDashboard(name) { return this.dashboards.get(name); }
  dashboardStatus() { return this.dashboards.status(); }
  siteAlertStatus() { return this.alerts.status(); }
  // Sites whose visits are counted elsewhere (the blog's Firebase counter) only enqueue the alert here.
  async siteVisitAlert(payload, origin) {
    try { return await this.alerts.record({p_visitor_id:payload.p_visitor_id,p_event_type:'page_view',p_page_path:payload.p_page_path},origin); }
    catch { console.error('Site alert enqueue failed'); return false; }
  }
  async alarm() {
    if(await this.ctx.storage.get('boardLastPost')) { await this.ctx.storage.deleteAll(); return; }
    await this.alerts.flush();
    this.store.prune();
    const next=await this.alerts.nextAlarm();
    const existing=await this.ctx.storage.getAlarm();
    await this.ctx.storage.setAlarm(existing!==null&&existing>Date.now()?Math.min(next,existing):next);
  }
}

export default {
  async fetch(request,env,ctx) {
    const path=new URL(request.url).pathname;
    if(path==='/admin/kakao/')return chatbotAdmin(request,env);
    if(path.startsWith('/api/kakao/'))return handleChatbot(request,env);
    if(path==='/api/members'||path.startsWith('/api/members/'))return handleMembers(request,env);
    // 구글 로그인(GIS 리디렉트 모드) 결과는 정적 페이지가 아니라 Worker가 받는다.
    if(path==='/auth/google/'&&request.method==='POST')return handleGoogleLoginPost(request,env);
    return channelOverlay(await handleRequest(request,env,ctx),path);
  },
  scheduled(controller,env,ctx) {
    const object=env.VISITOR_ANALYTICS.get(env.VISITOR_ANALYTICS.idFromName('stargate-visitors-v1'));
    ctx.waitUntil(object.refreshDashboards('scheduled'));
  },
};

export {SmsRequest} from '../server/sms/worker.mjs';

