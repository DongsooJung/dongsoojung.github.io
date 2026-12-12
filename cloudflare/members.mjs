/**
 * STARGATE 멤버십 게이트 (1단계 유료화) — 기존 `stargate` Worker 안에서 동작한다.
 *
 * 경로: /api/members/*
 *   GET  /api/members/health            공개 · 상태
 *   GET  /api/members/config            공개 · 등급·엑셀 수
 *   GET  /api/members/me                Bearer(카카오 액세스 토큰) · 등급 확인
 *   GET  /api/members/catalog?hub=all   Free는 전략 5 + 연구 5 샘플, Pro는 113개 전체
 *   GET  /api/members/files             Pro면 15분 서명 링크가 붙은 엑셀 13종
 *   GET  /api/members/file/<이름>?t=    서명 토큰으로 엑셀 내려받기
 *   POST /api/members/apply             입금 신청 접수(KV 180일 보관)
 *
 * 등급 근거는 KV `PRO_USERS` 조회 결과뿐이다. 브라우저가 보낸 등급은 쓰지 않는다.
 * 엑셀 파일은 이 모듈이 직접 import해 번들에 넣고(공개 URL 없음), 서명 토큰이 있어야만 내려준다.
 */
import manifest from './members/files/manifest.json';
import file01 from './members/files/01-strategy-catalog.xlsx';
import file02 from './members/files/02-research-catalog.xlsx';
import file03 from './members/files/03-ai-financials.xlsx';
import file04 from './members/files/04-bestseller-2026.xlsx';
import file05 from './members/files/05-startup-industries.xlsx';
import file06 from './members/files/06-crime-statistics.xlsx';
import file07 from './members/files/07-airport-congestion.xlsx';
import file08 from './members/files/08-monthly-marriages.xlsx';
import file09 from './members/files/09-household-finance.xlsx';
import file10 from './members/files/10-court-auction-house.xlsx';
import file11 from './members/files/11-court-auction-commercial.xlsx';
import file12 from './members/files/12-startup-sole-proprietors.xlsx';
import file13 from './members/files/13-startup-corporations.xlsx';

const EXCEL = new Map([
  ['01-strategy-catalog.xlsx', file01],
  ['02-research-catalog.xlsx', file02],
  ['03-ai-financials.xlsx', file03],
  ['04-bestseller-2026.xlsx', file04],
  ['05-startup-industries.xlsx', file05],
  ['06-crime-statistics.xlsx', file06],
  ['07-airport-congestion.xlsx', file07],
  ['08-monthly-marriages.xlsx', file08],
  ['09-household-finance.xlsx', file09],
  ['10-court-auction-house.xlsx', file10],
  ['11-court-auction-commercial.xlsx', file11],
  ['12-startup-sole-proprietors.xlsx', file12],
  ['13-startup-corporations.xlsx', file13]
]);

const SITE_ORIGINS = new Set([
  'https://stargateedu.co.kr',
  'https://www.stargateedu.co.kr',
  'https://stargate.stargate8225.workers.dev'
]);

// 무료 샘플로 내보내는 카드 (전략 5 + 연구 5)
const SAMPLE_IDS = {
  strategy: [
    'strategy-platform-financial-analysis',
    'strategy-ai-financials',
    'strategy-coupang-commerce',
    'strategy-musinsa-financial',
    'strategy-q4-45day'
  ],
  research: [
    'research-urban-atlas',
    'research-exchange-rate',
    'research-trade',
    'research-startup-industries',
    'research-airport-congestion'
  ]
};

const HUB_FILES = {
  strategy: '/assets/data/strategy-catalog.json',
  research: '/assets/data/research-catalog.json'
};

const PRO_TIERS = new Set(['pro', 'b2b', 'team', 'owner']);

function corsHeaders(origin) {
  const headers = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Auth-Provider',
    'Access-Control-Max-Age': '600'
  };
  if (origin && SITE_ORIGINS.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function json(value, status = 200, origin = null) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(origin)
    }
  });
}

function truncate(value, max = 120) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function safeParse(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return raw;
  }
}

function tierOf(raw) {
  if (!raw) return null;
  let tier = raw;
  if (typeof raw === 'object') {
    tier = raw.tier ?? raw.plan ?? raw.status ?? '';
  } else if (typeof raw === 'string') {
    const text = raw.trim();
    if (text.startsWith('{')) {
      const parsed = safeParse(text);
      tier = parsed && typeof parsed === 'object' ? (parsed.tier ?? parsed.plan ?? parsed.status ?? '') : text;
    } else {
      tier = text;
    }
  }
  const normalized = String(tier || '').trim().toLowerCase();
  return normalized || null;
}

async function readJson(request, limit = 8192) {
  const text = await request.text();
  if (text.length > limit) throw new Error('payload_too_large');
  try {
    return JSON.parse(text || '{}');
  } catch (_) {
    throw new Error('invalid_json');
  }
}

/* ---------------------------------------------------------------- 인증 */
/* 카카오·네이버·구글 3사를 한 흐름으로 묶는다.
 * 로그인 때만 각 사 토큰을 서버에서 검증하고, 이후 요청은 Worker가 발급한
 * 세션 토큰(sg_...)을 KV `sess:`에서 확인한다. 등급은 항상 PRO_USERS 키
 * `kakao:{id}` / `naver:{id}` / `google:{sub}`로 조회한다.
 */

const PROVIDERS = new Set(['kakao', 'naver', 'google']);
const SESSION_DAYS = 30;

function randomToken(bytes = 24) {
  const view = new Uint8Array(bytes);
  crypto.getRandomValues(view);
  return Array.prototype.map.call(view, b => b.toString(16).padStart(2, '0')).join('');
}

function providerEnabled(env, provider) {
  if (provider === 'kakao') return true;
  if (provider === 'naver') return Boolean(env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET);
  if (provider === 'google') return Boolean(env.GOOGLE_CLIENT_ID);
  return false;
}

/** 카카오 액세스 토큰을 카카오 서버에서 검증하고 회원번호를 돌려준다. */
async function verifyKakao(accessToken) {
  const response = await fetch('https://kapi.kakao.com/v2/user/me', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8'
    },
    body: new URLSearchParams({ property_keys: JSON.stringify(['kakao_account.profile.nickname']) }).toString()
  });
  if (response.status === 401) return { ok: false, status: 401, error: '카카오 토큰이 만료되었습니다. 다시 로그인해 주세요.' };
  if (!response.ok) return { ok: false, status: 502, error: '카카오 사용자 확인에 실패했습니다.' };
  const me = await response.json();
  const id = me && me.id ? String(me.id) : '';
  if (!id) return { ok: false, status: 502, error: '카카오 회원번호를 읽지 못했습니다.' };
  const profile = (me.kakao_account && me.kakao_account.profile) || {};
  return { ok: true, provider: 'kakao', id, nickname: profile.nickname || (me.properties && me.properties.nickname) || '', email: (me.kakao_account && me.kakao_account.email) || '' };
}

/** 네이버 액세스 토큰을 네이버 서버에서 검증한다. */
async function verifyNaver(accessToken) {
  const response = await fetch('https://openapi.naver.com/v1/nid/me', {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (response.status === 401) return { ok: false, status: 401, error: '네이버 토큰이 만료되었습니다. 다시 로그인해 주세요.' };
  if (!response.ok) return { ok: false, status: 502, error: '네이버 사용자 확인에 실패했습니다.' };
  const body = await response.json();
  const profile = (body && body.response) || {};
  const id = profile.id ? String(profile.id) : '';
  if (body.result !== '00' || !id) return { ok: false, status: 502, error: '네이버 회원번호를 읽지 못했습니다.' };
  return { ok: true, provider: 'naver', id, nickname: profile.nickname || profile.name || '', email: profile.email || '' };
}

/** 네이버 인가 코드를 토큰으로 교환한다(클라이언트 시크릿은 Worker Secret에만 있다). */
async function exchangeNaverCode(env, code, state) {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: env.NAVER_CLIENT_ID,
    client_secret: env.NAVER_CLIENT_SECRET,
    code,
    state: state || ''
  });
  const response = await fetch(`https://nid.naver.com/oauth2.0/token?${params.toString()}`, { method: 'GET' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error || !body.access_token) {
    return { ok: false, status: 401, error: body.error_description || body.error || '네이버 토큰 교환에 실패했습니다.' };
  }
  return { ok: true, access_token: body.access_token, expires_in: Number(body.expires_in) || 3600 };
}

/** 구글 ID 토큰(GIS credential)을 구글 토큰 정보 엔드포인트로 검증한다. */
async function verifyGoogleCredential(env, credential) {
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
  if (!response.ok) return { ok: false, status: 401, error: '구글 로그인 토큰을 확인하지 못했습니다.' };
  const info = await response.json();
  if (env.GOOGLE_CLIENT_ID && info.aud !== env.GOOGLE_CLIENT_ID) {
    return { ok: false, status: 401, error: '이 사이트에 등록되지 않은 구글 클라이언트입니다.' };
  }
  if (!info.sub) return { ok: false, status: 502, error: '구글 사용자 ID를 읽지 못했습니다.' };
  return { ok: true, provider: 'google', id: String(info.sub), nickname: info.name || '', email: info.email || '' };
}

async function mintSession(env, profile) {
  const token = `sg_${randomToken(24)}`;
  const exp = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  await env.PRO_USERS.put(`sess:${token}`, JSON.stringify({
    provider: profile.provider,
    id: profile.id,
    nickname: profile.nickname || '',
    email: profile.email || '',
    exp
  }), { expirationTtl: SESSION_DAYS * 24 * 60 * 60 });
  return { session_token: token, expires_at: exp };
}

/** PRO_USERS에서 등급을 찾는다. 새 키(`kakao:`, `naver:`, `google:`)를 먼저 보고,
 *  이전에 쓰던 접두사 없는 키는 카카오에 한해 한 번 더 확인한다. */
async function lookupTier(env, provider, id) {
  const prefixed = await env.PRO_USERS.get(`${provider}:${id}`);
  if (prefixed) return { raw: prefixed, key: `${provider}:${id}` };
  if (provider === 'kakao') {
    const legacy = await env.PRO_USERS.get(String(id));
    if (legacy) return { raw: legacy, key: String(id) };
  }
  return { raw: null, key: `${provider}:${id}` };
}

function memberFrom(env, provider, id, nickname, record) {
  const tier = tierOf(record);
  const pro = PRO_TIERS.has(tier);
  return {
    id,
    provider,
    nickname: nickname || (record && typeof record === 'object' ? record.nickname : '') || '',
    tier: pro ? tier : 'free',
    pro,
    record: record ? safeParse(record) : null
  };
}

async function resolveMember(request, env) {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return { member: null, anonymous: true };
  const token = match[1].trim();

  /* Worker가 발급한 세션 토큰 */
  if (token.startsWith('sg_')) {
    const raw = await env.PRO_USERS.get(`sess:${token}`);
    if (!raw) return { member: null, error: { ok: false, status: 401, error: '로그인이 만료되었습니다. 다시 로그인해 주세요.' } };
    const session = safeParse(raw) || {};
    if (Number(session.exp) && Number(session.exp) < Date.now()) {
      return { member: null, error: { ok: false, status: 401, error: '로그인이 만료되었습니다. 다시 로그인해 주세요.' } };
    }
    const provider = PROVIDERS.has(session.provider) ? session.provider : 'kakao';
    const { raw: record } = await lookupTier(env, provider, session.id);
    return { member: memberFrom(env, provider, String(session.id), session.nickname, record) };
  }

  /* 예전 세션이 보관한 각 사 액세스 토큰 */
  const declared = (request.headers.get('x-auth-provider') || '').toLowerCase();
  const order = declared && PROVIDERS.has(declared) ? [declared] : ['kakao', 'naver'];
  let lastError = null;
  for (const provider of order) {
    if (provider === 'naver' && !env.NAVER_CLIENT_ID) continue;
    const verified = provider === 'naver' ? await verifyNaver(token) : await verifyKakao(token);
    if (verified.ok) {
      const { raw: record } = await lookupTier(env, provider, verified.id);
      return { member: memberFrom(env, provider, verified.id, verified.nickname, record) };
    }
    lastError = verified;
  }
  return { member: null, error: lastError || { ok: false, status: 401, error: '로그인 정보를 확인하지 못했습니다.' } };
}

async function loadCatalog(env, hub) {
  const asset = await env.ASSETS.fetch(new Request(`https://assets.local${HUB_FILES[hub]}`));
  if (!asset.ok) throw new Error(`catalog_missing:${hub}`);
  return asset.json();
}

function sampleCards(catalog, hub) {
  const cards = catalog.cards || [];
  const wanted = SAMPLE_IDS[hub] || [];
  const picked = [];
  for (const id of wanted) {
    const found = cards.find(card => card.id === id);
    if (found) picked.push({ ...found, sample: true });
  }
  for (const card of cards) {
    if (picked.length >= 5) break;
    if (!picked.some(item => item.id === card.id)) picked.push({ ...card, sample: true });
  }
  return picked.slice(0, 5);
}

async function catalogResponse(env, hub, member, origin) {
  const catalogs = hub === 'all' ? ['strategy', 'research'] : [hub];
  const payload = { tier: member && member.pro ? member.tier : 'free', pro: Boolean(member && member.pro), hubs: {} };
  for (const name of catalogs) {
    const catalog = await loadCatalog(env, name);
    const cards = catalog.cards || [];
    const groups = catalog.groups || [];
    if (member && member.pro) {
      payload.hubs[name] = { title: catalog.title, count: catalog.count ?? cards.length, groups, cards, locked: false };
    } else {
      payload.hubs[name] = {
        title: catalog.title,
        count: catalog.count ?? cards.length,
        groups,
        cards: sampleCards(catalog, name),
        locked: true,
        sampleSize: 5,
        total: catalog.count ?? cards.length
      };
    }
  }
  if (hub === 'all') {
    payload.totals = {
      strategy: payload.hubs.strategy.count,
      research: payload.hubs.research.count,
      total: payload.hubs.strategy.count + payload.hubs.research.count
    };
  }
  return json(payload, 200, origin);
}

async function filesResponse(env, member, origin, url) {
  const files = manifest.files || [];
  if (!member || !member.pro) {
    return json({
      pro: false,
      label: manifest.label,
      count: files.length,
      files: [],
      hint: 'Pro 등급에서 엑셀 13종 다운로드 링크가 열립니다.'
    }, 200, origin);
  }
  const token = crypto.randomUUID().replaceAll('-', '') + Math.random().toString(36).slice(2, 10);
  const expiresAt = Date.now() + 15 * 60 * 1000;
  await env.PRO_USERS.put(`dl:${token}`, JSON.stringify({ id: member.id, exp: expiresAt }), { expirationTtl: 900 });
  const base = url.origin;
  return json({
    pro: true,
    label: manifest.label,
    version: manifest.version,
    count: files.length,
    expiresAt,
    files: files.map(file => ({
      ...file,
      url: `${base}/api/members/file/${encodeURIComponent(file.file)}?t=${token}`
    }))
  }, 200, origin);
}

function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

async function downloadResponse(env, url) {
  const token = url.searchParams.get('t') || '';
  if (!token || !/^[a-z0-9]{16,80}$/i.test(token)) {
    return new Response('다운로드 권한이 없습니다. Pro 로그인 후 다시 받아 주세요.', { status: 401, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const raw = await env.PRO_USERS.get(`dl:${token}`);
  if (!raw) {
    return new Response('다운로드 링크가 만료되었습니다. 멤버십 화면에서 다시 받아 주세요.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const grant = safeParse(raw);
  if (!grant || Number(grant.exp) < Date.now()) {
    return new Response('다운로드 링크가 만료되었습니다.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const name = decodeURIComponent(url.pathname.split('/').pop() || '');
  const entry = (manifest.files || []).find(file => file.file === name);
  const data = EXCEL.get(name);
  if (!entry || !data) return new Response('없는 파일입니다.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': contentDisposition(entry.title ? `${entry.title}.xlsx` : name),
      'Cache-Control': 'private, max-age=0, no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
}

async function applyResponse(request, env, origin) {
  let body;
  try {
    body = await readJson(request, 8192);
  } catch (error) {
    return json({ error: error.message === 'payload_too_large' ? '입력이 너무 깁니다.' : '요청 형식이 올바르지 않습니다.' }, 400, origin);
  }
  const email = truncate(body.email, 160).trim();
  const depositor = truncate(body.depositor, 60).trim();
  const tier = truncate(body.tier, 20).trim() || 'pro-personal';
  const memo = truncate(body.memo, 500).trim();
  const name = truncate(body.name, 60).trim();
  const kakaoId = /^\d{4,20}$/.test(String(body.kakaoId || '')) ? String(body.kakaoId) : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: '이메일 주소를 확인해 주세요.' }, 400, origin);
  if (depositor.length < 2) return json({ error: '입금자명을 2자 이상 적어 주세요.' }, 400, origin);
  if (!['pro-personal', 'b2b-team'].includes(tier)) return json({ error: '희망 등급을 골라 주세요.' }, 400, origin);
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const record = {
    id,
    tier,
    email,
    depositor,
    name,
    memo,
    kakaoId,
    nickname: truncate(body.nickname, 40),
    receivedAt: new Date().toISOString(),
    status: 'received'
  };
  await env.PRO_USERS.put(`apply:${record.receivedAt}:${id}`, JSON.stringify(record), { expirationTtl: 60 * 60 * 24 * 180 });
  return json({
    ok: true,
    id,
    tier,
    receivedAt: record.receivedAt,
    next: '입금 계좌와 금액을 담당자가 신청서의 이메일로 안내합니다. 입금 확인 후 Pro가 열립니다.'
  }, 200, origin);
}


/** 네이버 앱이 '네이버 로그인' API와 콜백을 실제로 받아 주는지 인가 화면에 한 번 물어본다.
 *  - 앱 설정 전: `error=invalid_request&error_description=client info invalid.`
 *  - 앱은 있으나 서비스/콜백 URL 오류: `/login/ext/error.inapp?disp_stat=207|208`(207 콜백, 208 서비스)
 *  위 두 경우는 '준비 안 됨'으로 본다. 준비된 경우는 1시간, 아직 안 된 경우는 5분만 캐시해
 *  네이버 쪽 설정을 고치면 곧바로 버튼이 열리게 한다. config 호출마다 네이버를 부르지는 않는다. */
async function naverReady(env) {
  if (!providerEnabled(env, 'naver')) return false;
  const cached = await env.PRO_USERS.get('flag:naver_login_ready');
  if (cached === '1') return true;
  if (cached === '0') return false;
  let ready = false;
  try {
    const probe = new URL('https://nid.naver.com/oauth2.0/authorize');
    probe.searchParams.set('response_type', 'code');
    probe.searchParams.set('client_id', env.NAVER_CLIENT_ID);
    probe.searchParams.set('redirect_uri', 'https://stargateedu.co.kr/auth/naver/');
    probe.searchParams.set('state', 'probe');
    const response = await fetch(probe.toString(), { headers: { 'User-Agent': 'stargate-members/1.0' } });
    const text = await response.text();
    ready = response.ok && !/client info invalid|error=invalid_request|error=invalid_client|error\.inapp|disp_stat=20[78]/i.test(text);
  } catch (_) {
    return false;
  }
  await env.PRO_USERS.put('flag:naver_login_ready', ready ? '1' : '0', { expirationTtl: ready ? 60 * 60 : 5 * 60 });
  return ready;
}

async function configResponse(env, origin) {
  return json({
    providers: {
      kakao: providerEnabled(env, 'kakao'),
      naver: await naverReady(env),
      google: providerEnabled(env, 'google')
    },
    naverClientId: env.NAVER_CLIENT_ID || '',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    tiers: [
      { id: 'free', name: 'Free', price: 0, period: '평생', summary: '전략·연구 샘플 10개', features: ['전략 인사이트 샘플 5개', '연구 대시보드 샘플 5개', '카카오 로그인'] },
      { id: 'pro-personal', name: 'Pro 개인', price: 19000, period: '월', summary: '113개 전체 + 엑셀 13종', features: ['전략 44 + 연구 69 전체 열람', '엑셀 13종 다운로드', '월 단위, 언제든 해지'] },
      { id: 'b2b-team', name: 'B2B·팀', price: 99000, period: '월~', summary: '팀 단위 열람 + 자료 제공', features: ['Pro 개인 전체 포함', '팀 인원 계정 등록', '요청 자료·엑셀 커스텀', '도입 상담'] }
    ],
    excelCount: (manifest.files || []).length,
    excelLabel: manifest.label,
    catalog: { strategy: 44, research: 69, total: 113 },
    site: 'https://stargateedu.co.kr'
  }, 200, origin);
}


/** GIS 리디렉트 모드: 구글이 로그인 결과를 이 엔드포인트로 POST한다.
 *  (credential = ID 토큰 · g_csrf_token = 이중 제출 쿠키 검증 값)
 *  세션을 만들어 `/membership/#sg=<토큰>`으로 돌려보낸다. */
export async function handleGoogleLoginPost(request, env) {
  const url = new URL(request.url);
  const fallback = `${url.origin}/membership/`;
  let form;
  try {
    form = await request.formData();
  } catch (_) {
    return Response.redirect(`${fallback}?google_error=form`, 303);
  }
  const credential = String(form.get('credential') || '');
  if (!credential) return Response.redirect(`${fallback}?google_error=credential`, 303);

  /* CSRF 이중 제출: 쿠키의 g_csrf_token과 폼 값이 같아야 한다. */
  const cookie = request.headers.get('cookie') || '';
  const match = /(?:^|;\s*)g_csrf_token=([^;]+)/.exec(cookie);
  const posted = String(form.get('g_csrf_token') || '');
  if (match && posted && decodeURIComponent(match[1]) !== posted) {
    return Response.redirect(`${fallback}?google_error=csrf`, 303);
  }

  const verified = await verifyGoogleCredential(env, credential);
  if (!verified.ok) return Response.redirect(`${fallback}?google_error=verify`, 303);
  const session = await mintSession(env, verified);
  return new Response(null, {
    status: 303,
    headers: { Location: `${fallback}#sg=${encodeURIComponent(session.session_token)}`, 'Cache-Control': 'no-store' }
  });
}

export async function handleMembers(request, env) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const path = url.pathname.replace(/^\/api\/members/, '') || '/';

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  try {
    if (path === '/' || path === '/health') {
      return json({ ok: true, worker: 'stargate-members', catalog: { strategy: 44, research: 69, total: 113 }, excel: (manifest.files || []).length }, 200, origin);
    }

    if (path === '/config' && request.method === 'GET') return configResponse(env, origin);

    if (path === '/me' && request.method === 'GET') {
      const { member, error } = await resolveMember(request, env);
      if (error) return json({ error: error.error }, error.status, origin);
      if (!member) return json({ signedIn: false, tier: 'free', pro: false }, 200, origin);
      return json({ signedIn: true, ...member }, 200, origin);
    }

    if (path === '/auth/kakao' && request.method === 'POST') {
      let body;
      try { body = await readJson(request, 4096); } catch (error) { return json({ error: '요청 형식이 올바르지 않습니다.' }, 400, origin); }
      const token = truncate(body.access_token, 2048).trim();
      if (!token) return json({ error: '카카오 액세스 토큰이 없습니다.' }, 400, origin);
      const verified = await verifyKakao(token);
      if (!verified.ok) return json({ error: verified.error }, verified.status, origin);
      const session = await mintSession(env, verified);
      const { raw: record } = await lookupTier(env, 'kakao', verified.id);
      return json({ ok: true, provider: 'kakao', ...session, member: memberFrom(env, 'kakao', verified.id, verified.nickname, record) }, 200, origin);
    }

    if (path === '/auth/naver' && request.method === 'POST') {
      if (!providerEnabled(env, 'naver')) return json({ error: '네이버 로그인이 아직 설정되지 않았습니다.', code: 'naver_not_configured' }, 503, origin);
      let body;
      try { body = await readJson(request, 4096); } catch (error) { return json({ error: '요청 형식이 올바르지 않습니다.' }, 400, origin); }
      const code = truncate(body.code, 512).trim();
      const state = truncate(body.state, 128).trim();
      if (!code) return json({ error: '네이버 인가 코드가 없습니다.' }, 400, origin);
      const exchanged = await exchangeNaverCode(env, code, state);
      if (!exchanged.ok) return json({ error: exchanged.error }, exchanged.status, origin);
      const verified = await verifyNaver(exchanged.access_token);
      if (!verified.ok) return json({ error: verified.error }, verified.status, origin);
      const session = await mintSession(env, verified);
      const { raw: record } = await lookupTier(env, 'naver', verified.id);
      return json({
        ok: true,
        provider: 'naver',
        naver_access_token: exchanged.access_token,
        naver_expires_in: exchanged.expires_in,
        ...session,
        member: memberFrom(env, 'naver', verified.id, verified.nickname, record)
      }, 200, origin);
    }

    if (path === '/auth/google' && request.method === 'POST') {
      if (!providerEnabled(env, 'google')) return json({ error: '구글 로그인이 아직 설정되지 않았습니다.', code: 'google_not_configured' }, 503, origin);
      let body;
      try { body = await readJson(request, 8192); } catch (error) { return json({ error: '요청 형식이 올바르지 않습니다.' }, 400, origin); }
      const credential = truncate(body.credential, 4096).trim();
      if (!credential) return json({ error: '구글 인증 정보가 없습니다.' }, 400, origin);
      const verified = await verifyGoogleCredential(env, credential);
      if (!verified.ok) return json({ error: verified.error }, verified.status, origin);
      const session = await mintSession(env, verified);
      const { raw: record } = await lookupTier(env, 'google', verified.id);
      return json({ ok: true, provider: 'google', ...session, member: memberFrom(env, 'google', verified.id, verified.nickname, record) }, 200, origin);
    }

    if (path === '/logout' && request.method === 'POST') {
      const header = request.headers.get('authorization') || '';
      const match = /^Bearer\s+(sg_[a-f0-9]+)$/i.exec(header.trim());
      if (match) await env.PRO_USERS.delete(`sess:${match[1]}`);
      return json({ ok: true }, 200, origin);
    }

    if (path === '/catalog' && request.method === 'GET') {
      const hub = (url.searchParams.get('hub') || 'all').toLowerCase();
      if (!['all', 'strategy', 'research'].includes(hub)) return json({ error: 'unknown hub' }, 400, origin);
      const { member, error } = await resolveMember(request, env);
      if (error) return json({ error: error.error, tier: 'free', pro: false }, 200, origin);
      return await catalogResponse(env, hub, member, origin);
    }

    if (path === '/files' && request.method === 'GET') {
      const { member, error } = await resolveMember(request, env);
      if (error) return json({ error: error.error }, error.status, origin);
      return await filesResponse(env, member, origin, url);
    }

    if (path === '/apply' && request.method === 'POST') return await applyResponse(request, env, origin);

    if (path.startsWith('/file/') && request.method === 'GET') return await downloadResponse(env, url);

    return json({ error: 'not_found' }, 404, origin);
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    return json({ error: 'server_error', detail: message.slice(0, 160) }, 500, origin);
  }
}
