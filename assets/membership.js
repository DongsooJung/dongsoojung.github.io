/*!
 * STARGATE 멤버십 화면 — 카카오 로그인 세션을 멤버십 Worker(stargate-members)에서 검증한다.
 *
 *  - 화면 잠금은 assets/kakao-auth.js가 맡고, 이 스크립트는 등급·엑셀 링크·신청만 다룬다.
 *  - 서버 검증 없이는 아무 등급도 신뢰하지 않는다(KV PRO_USERS 화이트리스트).
 */
(function () {
  'use strict';

  var API = 'https://stargate.stargate8225.workers.dev/api/members';
  var state = { member: null, files: null, config: null };

  function $(selector, root) { return (root || document).querySelector(selector); }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }

  function text(node, value) { if (node) node.textContent = value; }

  function currentSession() {
    try {
      return window.StargateAuth && typeof window.StargateAuth.readSession === 'function'
        ? window.StargateAuth.readSession()
        : null;
    } catch (_) { return null; }
  }

  function bearer() {
    var session = currentSession();
    return session && session.access_token ? session.access_token : '';
  }

  function api(path, options) {
    var headers = { 'Content-Type': 'application/json' };
    var token = bearer();
    var session = currentSession();
    if (token) headers.Authorization = 'Bearer ' + token;
    if (session && session.provider) headers['X-Auth-Provider'] = session.provider;
    return fetch(API + path, Object.assign({ headers: headers, cache: 'no-store' }, options || {}))
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (body) {
          return { ok: response.ok, status: response.status, body: body };
        });
      });
  }

  var STATE = $('[data-state]');
  var STATE_TEXT = $('[data-state-text]');
  var LOGIN_BTN = $('[data-kakao-login]');
  var NAVER_BTN = $('[data-naver-login]');
  var GOOGLE_SLOT = $('[data-google-login]');
  var EXCEL_LIST = $('[data-excel-list]');
  var TIER_TEXT = $('[data-tier-text]');
  var RESULT = $('[data-result]');
  var FORM = $('[data-apply-form]');
  var NICK = $('#ap-nick');
  var TIER_SELECT = $('#ap-tier');

  var TIER_LABEL = { free: 'Free', pro: 'Pro', b2b: 'B2B·팀', team: 'B2B·팀', owner: 'Owner' };

  function setState(message, showLogin) {
    if (STATE_TEXT) STATE_TEXT.textContent = message;
    if (LOGIN_BTN) LOGIN_BTN.hidden = !showLogin;
    var providers = (state.config && state.config.providers) || {};
    var naverOn = providers.naver !== undefined
      ? Boolean(providers.naver)
      : Boolean(window.STARGATE_KAKAO && window.STARGATE_KAKAO.naver && window.STARGATE_KAKAO.naver.clientId);
    if (NAVER_BTN) NAVER_BTN.hidden = !showLogin || !naverOn;
    if (GOOGLE_SLOT) GOOGLE_SLOT.hidden = !showLogin || providers.google === false;
  }

  function loginNaver() {
    if (window.StargateAuth && typeof window.StargateAuth.startNaver === 'function') {
      try {
        window.StargateAuth.startNaver(location.pathname + location.search);
        return;
      } catch (error) {
        setState(error.message, true);
        return;
      }
    }
  }

  function mountGoogle() {
    if (!GOOGLE_SLOT || GOOGLE_SLOT.dataset.ready === '1') return;
    if (!window.StargateAuth || typeof window.StargateAuth.renderGoogleButton !== 'function') return;
    var started = window.StargateAuth.renderGoogleButton(GOOGLE_SLOT, function () {
      location.reload();
    }, function () {
      setState('구글 로그인을 불러오지 못했습니다. 카카오·네이버로 로그인해 주세요.', true);
    });
    if (started) GOOGLE_SLOT.dataset.ready = '1';
  }

  function login() {
    if (window.StargateAuth && typeof window.StargateAuth.startLogin === 'function') {
      window.StargateAuth.startLogin(location.pathname + location.search);
      return;
    }
    location.href = 'https://kauth.kakao.com/oauth/authorize?client_id=' +
      encodeURIComponent((window.STARGATE_KAKAO && window.STARGATE_KAKAO.jsKey) || '') +
      '&redirect_uri=' + encodeURIComponent(location.origin + '/auth/kakao/') + '&response_type=code';
  }

  function renderFiles(files) {
    if (!EXCEL_LIST) return;
    if (!files || !files.length) return;
    EXCEL_LIST.innerHTML = files.map(function (file) {
      var note = file.note ? '<span class="note">' + file.note + '</span>' : '';
      var action = file.url
        ? '<a class="dl" href="' + file.url + '" download>받기 ↓</a>'
        : '<span class="lock">Pro</span>';
      return '<li><div>' + file.title + note + '</div>' + action + '</li>';
    }).join('');
  }

  function lockFiles() {
    $$('[data-excel-list] .lock').forEach(function (node) {
      if (!node.textContent.trim()) node.textContent = 'Pro';
    });
  }

  function loadConfig() {
    return api('/config').then(function (result) {
      if (!result.ok) return;
      var config = result.body || {};
      state.config = config;
      if (config.catalog) {
        text($('[data-stat-strategy]'), String(config.catalog.strategy || 44));
        text($('[data-stat-research]'), String(config.catalog.research || 69));
      }
      if (typeof config.excelCount === 'number') text($('[data-stat-excel]'), String(config.excelCount));
      if (!state.member && STATE_TEXT && !/확인하고 있습니다/.test(STATE_TEXT.textContent || '')) {
        setState(STATE_TEXT.textContent, true);
      }
    }).catch(function () {});
  }

  function loadMember() {
    var session = currentSession();
    if (!session || !session.access_token) {
      state.member = null;
      setState('로그인하면 지금 등급을 확인할 수 있습니다. 전략·연구 웹 카드는 로그인 없이 볼 수 있고, 엑셀·원자료는 Pro에서 열립니다.', true);
      if (TIER_TEXT) TIER_TEXT.textContent = 'Free · 로그인 전';
      return Promise.resolve();
    }
    setState('회원 등급을 확인하고 있습니다…', false);
    return api('/me').then(function (result) {
      if (!result.ok || !result.body || !result.body.signedIn) {
        state.member = null;
        setState((result.body && result.body.error) ? result.body.error + ' 다시 로그인해 주세요.' : '로그인을 다시 확인해 주세요.', true);
        if (TIER_TEXT) TIER_TEXT.textContent = 'Free · 다시 로그인 필요';
        return;
      }
      state.member = result.body;
      var label = TIER_LABEL[result.body.tier] || 'Free';
      var name = result.body.nickname || '카카오 회원';
      if (NICK) NICK.value = result.body.nickname || '';
      if (result.body.pro) {
        setState(name + '님 · ' + label + ' 등급입니다. 아래 엑셀 13종을 받을 수 있습니다.', false);
        if (TIER_TEXT) TIER_TEXT.textContent = label + ' · ' + name + ' (' + result.body.id + ')';
        return loadFiles();
      }
      setState(name + '님은 Free 등급입니다. 웹 카드는 그대로 보실 수 있고, Pro로 올리면 엑셀·원자료 13종을 받을 수 있습니다.', false);
      if (TIER_TEXT) TIER_TEXT.textContent = 'Free · ' + name + ' (' + result.body.id + ')';
      return Promise.resolve();
    }).catch(function () {
      setState('회원 정보를 불러오지 못했습니다. 새로고침해 주세요.', false);
    });
  }

  function loadFiles() {
    return api('/files').then(function (result) {
      if (!result.ok) return;
      var body = result.body || {};
      state.files = body.files || [];
      if (body.pro && state.files.length) {
        renderFiles(state.files);
      } else {
        lockFiles();
      }
    }).catch(function () {});
  }

  function showResult(kind, html) {
    if (!RESULT) return;
    RESULT.className = 'result ' + kind;
    RESULT.innerHTML = html;
  }

  function submitForm(event) {
    event.preventDefault();
    if (!FORM) return;
    var button = $('[data-submit]', FORM);
    var data = {
      email: ($('#ap-email') || {}).value || '',
      depositor: ($('#ap-depositor') || {}).value || '',
      tier: ($('#ap-tier') || {}).value || 'pro-personal',
      memo: ($('#ap-memo') || {}).value || '',
      nickname: (NICK && NICK.value) || '',
      kakaoId: state.member && state.member.id ? state.member.id : ''
    };
    if (!data.email || data.email.indexOf('@') < 0) { showResult('err', '이메일 주소를 확인해 주세요.'); return; }
    if (!data.depositor.trim()) { showResult('err', '입금자명을 적어 주세요.'); return; }
    if (button) { button.disabled = true; button.textContent = '보내는 중…'; }
    api('/apply', { method: 'POST', body: JSON.stringify(data) }).then(function (result) {
      if (!result.ok || !result.body || !result.body.ok) {
        showResult('err', (result.body && result.body.error) || '접수하지 못했습니다. 잠시 뒤 다시 시도하거나 이메일로 보내 주세요.');
        return;
      }
      var body = result.body;
      var lines = [
        'STARGATE 멤버십 입금 신청',
        '접수번호: ' + body.id,
        '등급: ' + (body.tier === 'b2b-team' ? 'B2B·팀' : 'Pro 개인'),
        '이름: ' + (data.nickname || '-'),
        '이메일: ' + data.email,
        '입금자명: ' + data.depositor,
        data.kakaoId ? '카카오 회원번호: ' + data.kakaoId : '',
        data.memo ? '메모: ' + data.memo : ''
      ].filter(Boolean).join('\n');
      showResult('ok',
        '<b>접수했습니다. 접수번호 ' + body.id + '</b><br><br>' + body.next +
        '<pre>' + lines.replace(/</g, '&lt;') + '</pre>' +
        '<p class="hint" style="margin-top:8px">위 내용을 복사해 <a href="mailto:ceo@stargateedu.co.kr?subject=' +
        encodeURIComponent('STARGATE 멤버십 입금 신청 ' + body.id) + '&body=' + encodeURIComponent(lines) +
        '">ceo@stargateedu.co.kr</a>로 보내도 같은 접수로 처리합니다.</p>');
      if (FORM.reset) {
        FORM.reset();
        if (NICK && state.member && state.member.nickname) NICK.value = state.member.nickname;
      }
    }).catch(function () {
      showResult('err', '네트워크 문제로 접수하지 못했습니다. 이메일로 보내 주세요.');
    }).then(function () {
      if (button) { button.disabled = false; button.textContent = '신청 보내기'; }
    });
  }

  function bindLogout() {
    /* 이 페이지의 사용자 칩은 HTML에 미리 있으므로, kakao-auth가 만든 칩과 달리
       로그아웃 핸들러가 자동으로 붙지 않는다. 여기서 직접 연결한다. */
    var chip = document.querySelector('[data-sg-user]');
    if (!chip || chip.dataset.logoutBound === '1') return;
    var button = chip.querySelector('[data-sg-logout]');
    if (!button) return;
    chip.dataset.logoutBound = '1';
    button.addEventListener('click', function () {
      var done = window.StargateAuth && window.StargateAuth.logout ? window.StargateAuth.logout() : Promise.resolve();
      Promise.resolve(done).then(function () { location.reload(); }, function () { location.reload(); });
    });
  }

  function adoptSessionFromHash() {
    /* 구글 로그인 리디렉트가 돌려준 세션 토큰(#sg=...)을 저장하고 주소에서 지운다. */
    var hash = location.hash || '';
    var match = /(?:^#|&)sg=(sg_[a-f0-9]+)/i.exec(hash);
    if (!match) return false;
    if (window.StargateAuth && typeof window.StargateAuth.acceptSession === 'function') {
      window.StargateAuth.acceptSession(match[1], 'google');
    }
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (_) {}
    return true;
  }

  function boot() {
    bindLogout();
    adoptSessionFromHash();
    if (LOGIN_BTN) LOGIN_BTN.addEventListener('click', login);
    if (NAVER_BTN) NAVER_BTN.addEventListener('click', loginNaver);
    mountGoogle();
    $$('[data-pick-tier]').forEach(function (node) {
      node.addEventListener('click', function () {
        if (TIER_SELECT) TIER_SELECT.value = node.getAttribute('data-pick-tier');
      });
    });
    if (FORM) FORM.addEventListener('submit', submitForm);
    loadConfig();
    loadMember();
  }

  document.addEventListener('stargate:auth', function () { loadMember(); });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
