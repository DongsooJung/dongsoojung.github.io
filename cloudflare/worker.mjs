import { handleCheer, recordNetworkCheer, flushCheers, cheerCutoff, cheerInbox } from './ceo-emoji.mjs';
import { DurableObject } from 'cloudflare:workers';
import { AnalyticsStore, RequestError, prepareHistoryImport } from './analytics.mjs';
import { handleRequest } from './routes.mjs';
import { DashboardStore } from './dashboard-refresh.mjs';
import { SiteAlerts } from './site-alerts.mjs';
import { handleChatbot,channelOverlay} from '../server/sms/chatbot.mjs';
import {chatbotAdmin} from '../server/sms/chatbot-admin.mjs';
import { handleMembers, handleGoogleLoginPost } from './members.mjs';


const memoOrigins = new Set(['https://stargateedu.co.kr', 'https://www.stargateedu.co.kr']);
const memoClock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'long', timeStyle: 'medium',
});

class VisitMemos {
  constructor(storage, env) {
    this.storage = storage;
    this.env = env;
    this.sql = storage.sql;
  }

  get enabled() {
    return Boolean(this.env.KAKAO_REST_API_KEY && this.env.KAKAO_OWNER_REFRESH_TOKEN);
  }

  prepare() {
    this.sql.exec("CREATE TABLE IF NOT EXISTS kakao_visit_memos (session TEXT PRIMARY KEY, visited INTEGER NOT NULL, due INTEGER, attempts INTEGER DEFAULT 0)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS kakao_visit_due ON kakao_visit_memos(due)");
  }

  async record(payload, origin) {
    if (!this.enabled || !memoOrigins.has(origin) || payload.p_event_type !== 'page_view') return;
    const session = payload.p_session_id;
    if (typeof session !== 'string' || !session.length || session.length > 128) return;
    this.prepare();
    const now = Date.now();
    const insert = this.sql.exec("INSERT OR IGNORE INTO kakao_visit_memos(session,visited,due) VALUES (?,?,?)", session, now, now);
    if (!insert.rowsWritten) return;
    const alarm = await this.storage.getAlarm();
    if (alarm === null || alarm > now + 1000) await this.storage.setAlarm(now + 1000);
  }

  async accessToken() {
    const saved = await this.storage.get('kakaoOwnerOAuth') || {};
    if (saved.access && saved.expires > Date.now() + 60000) return saved.access;
    const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: this.env.KAKAO_REST_API_KEY,
      refresh_token: saved.refresh || this.env.KAKAO_OWNER_REFRESH_TOKEN });
    if (this.env.KAKAO_CLIENT_SECRET) body.set('client_secret', this.env.KAKAO_CLIENT_SECRET);
    const response = await fetch('https://kauth.kakao.com/oauth/token', {method:'POST', body, signal:AbortSignal.timeout(10000)});
    if (!response.ok) {
      if (saved.refresh && response.status === 400) await this.storage.delete('kakaoOwnerOAuth');
      throw new Error('token refresh ' + response.status);
    }
    const token = await response.json();
    if (!token.access_token) throw new Error('token missing');
    await this.storage.put('kakaoOwnerOAuth', {access:token.access_token, refresh:token.refresh_token || body.get('refresh_token'),
      expires:Date.now() + Number(token.expires_in) * 1000});
    return token.access_token;
  }

  async flush() {
    if (!this.enabled) return Infinity;
    this.prepare();
    const now = Date.now();
    this.sql.exec("DELETE FROM kakao_visit_memos WHERE due IS NULL AND visited < ?", now - 7 * 86400000);
    const rows = this.sql.exec("SELECT * FROM kakao_visit_memos WHERE due <= ? ORDER BY due LIMIT 5", now).toArray();
    for (const row of rows) {
      let retry = false;
      try {
        const access = await this.accessToken();
        const url = 'https://stargateedu.co.kr/';
        const template = {object_type:'text', text:'스타게이트 EDU 홈페이지 방문\n방문 시각 · ' + memoClock.format(row.visited) + ' (한국시간)',
          link:{web_url:url,mobile_web_url:url}, button_title:'홈페이지 열기'};
        // Reserve before transmission. An ambiguous network result must not duplicate a memo.
        this.sql.exec("UPDATE kakao_visit_memos SET due=NULL WHERE session=?", row.session);
        const response = await fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
          method:'POST', headers:{Authorization:'Bearer ' + access},
          body:new URLSearchParams({template_object:JSON.stringify(template)}), signal:AbortSignal.timeout(10000),
        });
        const result = await response.json();
        if (response.ok && result.result_code === 0) continue;
        retry = response.status === 429 || response.status === 401;
        if (response.status === 401) {
          const saved = await this.storage.get('kakaoOwnerOAuth');
          if (saved) await this.storage.put('kakaoOwnerOAuth', {...saved, expires:0});
        }
        console.error('Visit memo rejected', response.status, result.code);
      } catch {
        retry = this.sql.exec("SELECT due FROM kakao_visit_memos WHERE session=?", row.session).one().due !== null;
        console.error('Visit memo authentication or transport failed');
      }
      const due = retry && row.attempts < 8 ? now + Math.min(3600000, 60000 * 2 ** row.attempts) : null;
      this.sql.exec("UPDATE kakao_visit_memos SET due=?, attempts=attempts+1 WHERE session=?", due, row.session);
      if (retry) break;
    }
    return this.sql.exec("SELECT MIN(due) AS next FROM kakao_visit_memos").one().next ?? Infinity;
  }
}

export class VisitorAnalytics extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = new AnalyticsStore(ctx.storage);
    this.dashboards = new DashboardStore(ctx.storage);
    this.dashboardEnv = env;
    this.memos = new VisitMemos(ctx.storage, env);
    this.alerts = new SiteAlerts(ctx.storage,env);
  }
  async analytics(method, payload, notify=false, geo=null, origin=undefined) {
    const result = this.store.call(method, payload, Date.now(), geo);
    if(notify&&result===true&&['record_site_usage_event','record_site_visit'].includes(method)) {
      // A new daily visit record (sites without page_view events) counts as one page visit.
      const event=method==='record_site_visit'?{p_visitor_id:payload.p_visitor_id,p_event_type:'page_view',p_page_path:payload.p_path}:payload;
      try { await this.memos.record(event, origin); } catch { console.error('Visit memo enqueue failed'); }
      try {await this.alerts.record(event,origin);} catch {console.error('Site alert enqueue failed');}
    }
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 86400000);
    return result;
  }
  cheerInbox() { return cheerInbox(this.ctx.storage); }
  recordCheer(kind,ip) { return recordNetworkCheer(this.ctx.storage,kind,ip); }
  flushCheers(cutoff) { return flushCheers(this.ctx.storage,this.dashboardEnv,this.memos,fetch,cutoff); }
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
    const next=Math.min(await this.alerts.nextAlarm(), await this.memos.flush());
    const existing=await this.ctx.storage.getAlarm();
    await this.ctx.storage.setAlarm(existing!==null&&existing>Date.now()?Math.min(next,existing):next);
  }
}

export default {
  async fetch(request,env,ctx) {
    const path=new URL(request.url).pathname;
    if(path==='/api/ceo-emoji')return handleCheer(request,env);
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
    const cutoff = cheerCutoff(controller.scheduledTime);
    if (cutoff !== null) ctx.waitUntil(object.flushCheers(cutoff));
  },
};

export {SmsRequest} from '../server/sms/worker.mjs';

