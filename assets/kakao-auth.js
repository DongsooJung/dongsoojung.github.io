/*!
 * STARGATE 카카오 로그인 — 정적 호스팅(GitHub Pages)용 클라이언트 게이트
 *
 * 동작
 *  1. `Kakao.Auth.authorize()`로 카카오 인증(동의 화면)을 띄우고 인가 코드를
 *     `/auth/kakao/`로 받습니다.
 *  2. `/auth/kakao/`가 인가 코드를 카카오 토큰 엔드포인트에 교환하고(공개
 *     클라이언트 키 사용, 시크릿 없음), 사용자 닉네임을 조회해 세션을 저장합니다.
 *  3. 이 스크립트는 저장된 세션을 검증(필요하면 리프레시 토큰으로 갱신)하고
 *     통과한 경우에만 대시보드 본문을 보여 줍니다.
 *
 * 한계(중요)
 *  - 정적 파일이므로 게이트는 "화면 잠금"입니다. HTML·JSON 파일 자체는
 *    여전히 공개 URL로 내려받을 수 있어, 검색엔진·직접 URL 접근까지 막는
 *    서버 측 접근 제어는 아닙니다. 실제 차단은 Cloudflare Worker 같은
 *    서버 계층에서 세션을 검증해야 합니다.
 */
(function () {
  'use strict';

  var CFG = window.STARGATE_KAKAO;
  if (!CFG) return;

  var KAKAO_AUTH = 'https://kauth.kakao.com/oauth/authorize';
  var KAKAO_TOKEN = 'https://kauth.kakao.com/oauth/token';
  var KAKAO_API = 'https://kapi.kakao.com';

  /* ------------------------------------------------------------ storage */
  function readSession() {
    try {
      var raw = localStorage.getItem(CFG.storageKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.access_token) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function writeSession(session) {
    try {
      localStorage.setItem(CFG.storageKey, JSON.stringify(session));
    } catch (_) {}
  }

  function clearSession() {
    try {
      localStorage.removeItem(CFG.storageKey);
    } catch (_) {}
  }

  function now() {
    return Math.floor(Date.now() / 1000);
  }

  /* ---------------------------------------------------------------- sdk */
  var sdkPromise = null;
  function loadSdk() {
    if (window.Kakao && typeof window.Kakao.init === 'function') return Promise.resolve(window.Kakao);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = CFG.sdkUrl;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = function () {
        try {
          if (window.Kakao && !window.Kakao.isInitialized()) window.Kakao.init(CFG.jsKey);
        } catch (_) {}
        resolve(window.Kakao);
      };
      script.onerror = function () {
        sdkPromise = null;
        reject(new Error('카카오 SDK를 불러오지 못했습니다.'));
      };
      document.head.appendChild(script);
    });
    return sdkPromise;
  }

  /* ------------------------------------------------------------- oauth */
  function randomState() {
    try {
      var bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      return Array.prototype.map.call(bytes, function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    } catch (_) {
      return String(Math.random()).slice(2) + String(Date.now());
    }
  }

  function startLogin(returnTo) {
    var state = randomState();
    try {
      sessionStorage.setItem(CFG.stateKey, state);
      sessionStorage.setItem(CFG.returnKey, returnTo || location.pathname + location.search);
    } catch (_) {}

    var authorize = function () {
      if (window.Kakao && window.Kakao.Auth && typeof window.Kakao.Auth.authorize === 'function') {
        window.Kakao.Auth.authorize({
          redirectUri: CFG.redirectUri,
          state: state,
          scope: CFG.scope,
          throughTalk: true
        });
        return;
      }
      var url = KAKAO_AUTH + '?' + new URLSearchParams({
        client_id: CFG.jsKey,
        redirect_uri: CFG.redirectUri,
        response_type: 'code',
        scope: CFG.scope,
        state: state
      }).toString();
      location.href = url;
    };

    loadSdk().then(authorize).catch(authorize);
  }

  function tokenRequest(params) {
    return fetch(KAKAO_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: new URLSearchParams(params).toString()
    }).then(function (response) {
      return response.json().then(function (body) {
        if (!response.ok) {
          var error = new Error(body.error_description || body.error || '카카오 토큰 요청 실패');
          error.code = body.error_code || body.error;
          throw error;
        }
        return body;
      });
    });
  }

  function fetchProfile(accessToken) {
    return fetch(KAKAO_API + '/v2/user/me', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8'
      },
      body: new URLSearchParams({
        property_keys: JSON.stringify([
          'kakao_account.profile.nickname',
          'kakao_account.profile.thumbnail_image_url',
          'kakao_account.profile.profile_image_url'
        ])
      }).toString()
    }).then(function (response) {
      if (response.status === 401) {
        var unauthorized = new Error('unauthorized');
        unauthorized.code = 401;
        throw unauthorized;
      }
      if (!response.ok) throw new Error('카카오 사용자 정보를 읽지 못했습니다.');
      return response.json();
    });
  }

  function profileOf(me) {
    var account = (me && me.kakao_account) || {};
    var profile = account.profile || {};
    return {
      id: me && me.id ? String(me.id) : '',
      nickname: profile.nickname || (me && me.properties && me.properties.nickname) || '',
      thumbnail: profile.thumbnail_image_url || '',
      image: profile.profile_image_url || ''
    };
  }

  function sessionFromToken(body, me) {
    var lifetime = Number(body.expires_in) || 21600;
    var refreshLifetime = Number(body.refresh_token_expires_in) || 0;
    return {
      access_token: body.access_token,
      refresh_token: body.refresh_token || '',
      expires_at: now() + lifetime,
      refresh_expires_at: body.refresh_token ? now() + (refreshLifetime || 60 * 24 * 60 * 60) : 0,
      scope: body.scope || '',
      user: me ? profileOf(me) : null,
      saved_at: new Date().toISOString()
    };
  }

  /* 인가 코드 → 토큰 → 프로필 (콜백 페이지에서 사용) */
  function exchangeCode(code) {
    return tokenRequest({
      grant_type: 'authorization_code',
      client_id: CFG.jsKey,
      redirect_uri: CFG.redirectUri,
      code: code
    }).then(function (body) {
      return fetchProfile(body.access_token).then(function (me) {
        var session = sessionFromToken(body, me);
        writeSession(session);
        return session;
      });
    });
  }

  function refreshSession(session) {
    if (!session || !session.refresh_token) return Promise.reject(new Error('no refresh token'));
    if (session.refresh_expires_at && session.refresh_expires_at < now() + 60) {
      return Promise.reject(new Error('refresh token expired'));
    }
    return tokenRequest({
      grant_type: 'refresh_token',
      client_id: CFG.jsKey,
      refresh_token: session.refresh_token
    }).then(function (body) {
      var merged = sessionFromToken(body, session.user);
      merged.refresh_token = body.refresh_token || session.refresh_token;
      merged.user = session.user;
      writeSession(merged);
      return merged;
    });
  }

  /* 저장된 세션 검증 — 성공하면 유효한 세션, 실패하면 null */
  function resolve() {
    var session = readSession();
    if (!session) return Promise.resolve(null);

    var validated = session.expires_at > now() + 120
      ? fetchProfile(session.access_token).then(function (me) {
          session.user = profileOf(me);
          writeSession(session);
          return session;
        })
      : Promise.reject(new Error('expired'));

    return validated.catch(function () {
      return refreshSession(session).catch(function () {
        return null;
      });
    }).then(function (result) {
      if (!result) clearSession();
      return result;
    });
  }

  function logout() {
    var session = readSession();
    clearSession();
    var done = session
      ? fetch(KAKAO_API + '/v1/user/logout', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + session.access_token }
        }).catch(function () {})
      : Promise.resolve();
    return done;
  }

  /* -------------------------------------------------------------- gate */
  var GATE_HTML = [
    '<div class="sg-gate-card" role="dialog" aria-modal="true" aria-labelledby="sg-gate-title">',
    '  <div class="sg-gate-brand"><span class="sg-gate-logo" aria-hidden="true">S</span>',
    '    <span><b>STARGATE</b><small>INTELLIGENCE · MEMBERS</small></span></div>',
    '  <p class="sg-gate-eyebrow">KAKAO LOGIN REQUIRED</p>',
    '  <h1 class="sg-gate-title" id="sg-gate-title"><span data-gate-title>전략 인사이트</span>는<br>카카오 로그인 후 볼 수 있습니다</h1>',
    '  <p class="sg-gate-desc">기업 재무·산업 신호·연구 대시보드는 운영자 전용입니다. 카카오 계정으로 로그인하면 이 브라우저에서 계속 이용할 수 있습니다.</p>',
    '  <p class="sg-gate-state" data-gate-state role="status" aria-live="polite">잠금 해제 여부를 확인하고 있습니다…</p>',
    '  <button class="sg-kakao-btn" type="button" data-gate-login hidden>',
    '    <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20"><path fill="currentColor" d="M12 3.2c-5.2 0-9.4 3.3-9.4 7.4 0 2.6 1.7 4.9 4.3 6.2-.2.8-.8 2.9-.9 3.4 0 .3.2.4.4.3.3-.2 3.4-2.2 4.2-2.8.5.1 1 .1 1.4.1 5.2 0 9.4-3.3 9.4-7.4S17.2 3.2 12 3.2z"/></svg>',
    '    카카오 로그인',
    '  </button>',
    '  <p class="sg-gate-note">로그인은 닉네임 표시와 대시보드 접근 확인에만 사용합니다. 수집 항목은 닉네임(선택)뿐이며, <a href="/privacy.html">개인정보처리방침</a>에서 확인할 수 있습니다.</p>',
    '  <p class="sg-gate-limit">정적 사이트 보호 범위 안내: 이 잠금은 화면 게이트입니다. 파일 자체의 서버 측 차단은 별도 백엔드가 필요합니다.</p>',
    '</div>'
  ].join('');

  function buildGate(label) {
    var gate = document.createElement('div');
    gate.className = 'sg-gate';
    gate.id = 'sg-gate';
    gate.hidden = true;
    gate.innerHTML = GATE_HTML;
    var title = gate.querySelector('[data-gate-title]');
    if (title && label) title.textContent = label;
    document.body.appendChild(gate);
    return gate;
  }

  function setLocked(locked) {
    var root = document.documentElement;
    root.classList.toggle('sg-auth-pending', locked);
    root.classList.toggle('sg-auth-ready', !locked);
  }

  function mountUser(session) {
    if (!session || !session.user) return null;
    var nav = document.querySelector('.nav-end');
    if (!nav) return null;
    var chip = nav.querySelector('[data-sg-user]');
    if (!chip) {
      chip = document.createElement('span');
      chip.className = 'sg-user';
      chip.setAttribute('data-sg-user', '');
      chip.innerHTML = [
        '<img class="sg-user-avatar" alt="" data-sg-avatar hidden>',
        '<span class="sg-user-name" data-sg-name></span>',
        '<button class="sg-user-logout" type="button" data-sg-logout>로그아웃</button>'
      ].join('');
      var anchor = nav.querySelector('.back') || nav.lastElementChild;
      if (anchor && anchor.parentNode === nav) nav.insertBefore(chip, anchor);
      else nav.appendChild(chip);
      chip.querySelector('[data-sg-logout]').addEventListener('click', function () {
        logout().then(function () {
          location.reload();
        });
      });
    }
    var name = session.user.nickname || '카카오 회원';
    chip.querySelector('[data-sg-name]').textContent = name + '님';
    var avatar = chip.querySelector('[data-sg-avatar]');
    if (session.user.thumbnail) {
      avatar.src = session.user.thumbnail;
      avatar.hidden = false;
    } else {
      avatar.hidden = true;
      avatar.removeAttribute('src');
    }
    chip.hidden = false;
    chip.title = '카카오 로그인 · ' + name;
    return chip;
  }

  var gatePage = null;
  function guard(options) {
    var settings = options || {};
    var gate = buildGate(settings.label);
    var state = gate.querySelector('[data-gate-state]');
    var loginBtn = gate.querySelector('[data-gate-login]');
    gatePage = gate;

    var open = function (message) {
      gate.hidden = false;
      document.body.classList.add('sg-gate-open');
      if (message) state.textContent = message;
      loginBtn.hidden = false;
      setLocked(true);
      try {
        loginBtn.focus({ preventScroll: true });
      } catch (_) {}
    };

    loginBtn.addEventListener('click', function () {
      loginBtn.disabled = true;
      state.textContent = '카카오 로그인 화면으로 이동합니다…';
      startLogin(location.pathname + location.search);
    });

    /* 확인하는 동안에도 게이트를 먼저 띄워 흰 화면이 보이지 않게 한다. */
    gate.hidden = false;
    document.body.classList.add('sg-gate-open');
    state.textContent = '잠금 해제 여부를 확인하고 있습니다…';

    resolve().then(function (session) {
      if (session) {
        gate.hidden = true;
        gate.remove();
        gatePage = null;
        document.body.classList.remove('sg-gate-open');
        setLocked(false);
        mountUser(session);
        document.dispatchEvent(new CustomEvent('stargate:auth', { detail: { session: session } }));
        if (typeof settings.onReady === 'function') settings.onReady(session);
        return;
      }
      open('카카오 로그인이 필요합니다.');
    }).catch(function () {
      open('로그인 상태를 확인하지 못했습니다. 다시 시도해 주세요.');
    });

    /* 10초 안에 해결되지 않으면 안내 문구를 바꿔 준다(잠금은 유지). */
    setTimeout(function () {
      if (!gate.isConnected) return;
      if (document.documentElement.classList.contains('sg-auth-pending') && loginBtn.hidden) {
        open('확인이 지연되고 있습니다. 아래 버튼으로 로그인하거나 새로고침해 주세요.');
      }
    }, 10000);
  }

  window.StargateAuth = {
    exchangeCode: exchangeCode,
    startLogin: startLogin,
    resolve: resolve,
    logout: logout,
    readSession: readSession,
    clearSession: clearSession,
    mountUser: mountUser,
    guard: guard,
    config: CFG
  };

  function boot() {
    var page = document.body && document.body.dataset ? document.body.dataset.authGate : '';
    if (page) {
      guard({ label: document.body.dataset.authLabel || '' });
      return;
    }
    var session = readSession();
    if (session) mountUser(session);
    setLocked(false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
