/* STARGATE 전환 계측 훅 (경량)
 *
 * 목적: 상담 신청(/consult/)까지의 전환 단계를 세고, 유입 정보(UTM·주제)를 상담 폼까지 끌고 간다.
 * - 페이지에 붙은 [data-conversion-step] 링크 클릭 → conversion_step 이벤트
 * - /consult/ 로 가는 링크에는 현재 페이지의 utm_*·topic·from 을 자동으로 붙인다
 * - 이벤트는 window.gtag(GA4)와 window.dataLayer 양쪽에 쌓인다. GA4 측정 ID가 아직 없으면
 *   dataLayer에만 쌓이고, 상담 폼 제출 시 Supabase leads.source 에 유입 문자열이 남는다.
 *
 * 사용법:
 *   <script defer src="/assets/conversion-track.js"></script>
 *   <a href="/consult/?topic=spatial-report" data-conversion-step="research_to_consult" data-conversion-topic="spatial-report">상담 →</a>
 */
(function () {
  'use strict';

  var STORE_KEY = 'stgConv';
  var CONSULT_PATH = '/consult/';
  var CARRY_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'topic', 'from', 'course'];
  var TOPIC_LABELS = {
    'spatial-report': '입지·상권 리포트',
    'koi-camp': '겨울 집중반·KOI 코칭',
    'bidpilot': 'BidPilot·제안서·수주',
    'membership': '멤버십 Pro',
    'ebook': '전자책·교재',
    'jeonse-book': '『전세대란 종합 가이드』 출간 알림',
    'research': '데이터 리서치 상담',
    'admin-automation': '행정 자동화 진단'
  };
  var SECTION_LABELS = {
    'airport-congestion': '인천공항 혼잡도',
    'gimpo-airport-congestion': '김포공항 혼잡도',
    'koi-awards': 'KOI 수상 통계',
    'seoul-science-high-admission': '서울과고 3단계',
    'bidscout': 'BidScout 조달 레이더'
  };

  function pickParams() {
    var out = {};
    try {
      var q = new URLSearchParams(location.search);
      for (var i = 0; i < CARRY_KEYS.length; i++) {
        var k = CARRY_KEYS[i];
        var v = q.get(k);
        if (v) out[k] = String(v).replace(/[^\w.\-]/g, '').slice(0, 80);
      }
    } catch (e) {}
    return out;
  }

  function loadStored() {
    try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  function saveStored(ctx) {
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(ctx)); } catch (e) {}
  }

  var ctx = loadStored();
  var fresh = pickParams();
  var hasFresh = false;
  for (var key in fresh) { if (Object.prototype.hasOwnProperty.call(fresh, key)) { ctx[key] = fresh[key]; hasFresh = true; } }
  if (hasFresh) saveStored(ctx);

  function track(name, params) {
    var payload = { page_path: location.pathname, topic: ctx.topic || '', from: ctx.from || '' };
    for (var k in params) { if (Object.prototype.hasOwnProperty.call(params, k)) payload[k] = params[k]; }
    try { if (typeof window.gtag === 'function') window.gtag('event', name, payload); } catch (e) {}
    try {
      window.dataLayer = window.dataLayer || [];
      var pushed = { event: name };
      for (var p in payload) { if (Object.prototype.hasOwnProperty.call(payload, p)) pushed[p] = payload[p]; }
      window.dataLayer.push(pushed);
    } catch (e) {}
  }

  window.stgTrack = track;
  window.stgConversionContext = function () { return ctx; };
  window.stgTopicLabel = function (t) { return TOPIC_LABELS[t] || ''; };
  window.stgSectionLabel = function (p) { return SECTION_LABELS[p] || ''; };

  function decorate() {
    var links = document.querySelectorAll('a[data-conversion-step][href]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var href = a.getAttribute('href') || '';
      if (href.indexOf(CONSULT_PATH) !== 0) continue;
      var u;
      try { u = new URL(href, location.origin); } catch (e) { continue; }
      for (var k in ctx) {
        if (!Object.prototype.hasOwnProperty.call(ctx, k)) continue;
        if (k === 'course') continue; /* 희망 과정은 상담 페이지에서만 정한다 */
        if (!u.searchParams.get(k)) u.searchParams.set(k, ctx[k]);
      }
      a.setAttribute('href', u.pathname + (u.search ? u.search : ''));
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', decorate);
  else decorate();

  document.addEventListener('click', function (event) {
    var el = event.target && event.target.closest ? event.target.closest('[data-conversion-step]') : null;
    if (!el) return;
    track('conversion_step', {
      step: el.getAttribute('data-conversion-step') || '',
      step_topic: el.getAttribute('data-conversion-topic') || ctx.topic || '',
      link_url: el.getAttribute('href') || ''
    });
  }, true);
})();
