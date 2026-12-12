/*!
 * STARGATE 로그인 게이트 — 카카오 · 네이버 · 구글
 *
 * 동작
 *  1. 로그인 버튼 → 각 사 인증 화면(카카오 SDK / 네이버 OAuth / 구글 GIS)으로 이동
 *  2. 콜백 페이지(`/auth/kakao/`, `/auth/naver/`) 또는 GIS 콜백이 토큰·인증 정보를 받아
 *     멤버십 Worker(`/api/members/auth/*`)에서 **서버 검증** 후 세션 토큰(sg_...)을 받는다.
 *  3. 이 스크립트는 저장된 세션을 Worker `/api/members/me`로 확인하고, 통과하면 본문을 보여 준다.
 *
 * 한계(중요)
 *  - 정적 파일 게이트라 "화면 잠금"이다. 실제 접근 제어는 Worker(카탈로그·엑셀 API)가 맡는다.
 */
(function () {
  'use strict';

  var CFG = window.STARGATE_KAKAO || {};
  var WORKER = 'https://stargate.stargate8225.workers.dev/api/members';
  var KAKAO_AUTH = 'https://kauth.kakao.com/oauth/authorize';
  var KAKAO_TOKEN = 'https://kauth.kakao.com/oauth/token';
  var KAKAO_API = 'https://kapi.kakao.com';
  var NAVER_AUTH = 'https://nid.naver.com/oauth2.0/authorize';
  var GIS_URL = 'https://accounts.google.com/gsi/client';

  var PROVIDER_LABEL = { kakao: '카카오', naver: '네이버', google: '구글' };

  /* ------------------------------------------------------------ storage */
  function readSession() {
    try {
      var raw = localStorage.getItem(CFG.storageKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.access_token) return null;
      if (!parsed.provider) parsed.provider = 'kakao';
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

  function loadGoogle() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve(window.google);
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-gsi]');
      var script = existing || document.createElement('script');
      script.setAttribute('data-gsi', '1');
      script.src = GIS_URL;
      script.async = true;
      script.defer = true;
      script.onload = function () { resolve(window.google); };
      script.onerror = function () { reject(new Error('구글 로그인 스크립트를 불러오지 못했습니다.')); };
      if (!existing) document.head.appendChild(script);
    });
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

  function rememberReturn(state, returnTo) {
    try {
      sessionStorage.setItem(CFG.stateKey, state);
      sessionStorage.setItem(CFG.returnKey, returnTo || location.pathname + location.search);
    } catch (_) {}
  }

  function startLogin(returnTo) {
    var state = randomState();
    rememberReturn(state, returnTo);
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

  function startNaver(returnTo) {
    var naver = CFG.naver || {};
    if (!naver.clientId) throw new Error('네이버 로그인이 아직 설정되지 않았습니다.');
    var state = randomState();
    rememberReturn(state, returnTo);
    var url = NAVER_AUTH + '?' + new URLSearchParams({
      response_type: 'code',
      client_id: naver.clientId,
      redirect_uri: naver.redirectUri,
      state: state
    }).toString();
    location.href = url;
  }

  /** 로그인 응답을 세션으로 저장한다(카카오 닉네임 조회 포함). */
  function storeProviderSession(provider, accessToken, extra) {
    var session = {
      provider: provider,
      access_token: accessToken,
      session_token: (extra && extra.session_token) || '',
      expires_at: now() + Number((extra && extra.expires_in) || 3600),
      user: {
        id: (extra && extra.member && extra.member.id) || '',
        nickname: (extra && extra.member && extra.member.nickname) || ''
      },
      saved_at: new Date().toISOString()
    };
    writeSession(session);
    return session;
  }

  function postJson(path, body) {
    return fetch(WORKER + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) {
          var error = new Error(data.error || '로그인 처리에 실패했습니다.');
          error.code = data.code || response.status;
          throw error;
        }
        return data;
      });
    });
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

  /* 인가 코드 → 토큰 → 프로필 → Worker 세션 (카카오 콜백 페이지에서 사용) */
  function exchangeCode(code) {
    return tokenRequest({
      grant_type: 'authorization_code',
      client_id: CFG.jsKey,
      redirect_uri: CFG.redirectUri,
      code: code
    }).then(function (body) {
      return fetchProfile(body.access_token).then(function (me) {
        var session = {
          provider: 'kakao',
          access_token: body.access_token,
          session_token: '',
          refresh_token: body.refresh_token || '',
          expires_at: now() + (Number(body.expires_in) || 21600),
          refresh_expires_at: body.refresh_token ? now() + (Number(body.refresh_token_expires_in) || 60 * 24 * 60 * 60) : 0,
          scope: body.scope || '',
          user: profileOf(me),
          saved_at: new Date().toISOString()
        };
        /* Worker에 세션 토큰을 요청한다(실패해도 카카오 토큰 세션으로 계속 쓸 수 있다). */
        return postJson('/auth/kakao', { access_token: body.access_token }).then(function (data) {
          if (data.session_token) session.session_token = data.session_token;
          writeSession(session);
          return session;
        }).catch(function () {
          writeSession(session);
          return session;
        });
      });
    });
  }

  /* 네이버 콜백: 인가 코드를 Worker로 보내 토큰 교환·검증·세션 발급을 한 번에 처리한다. */
  function completeNaver(code, state) {
    return postJson('/auth/naver', { code: code, state: state }).then(function (data) {
      var session = {
        provider: 'naver',
        access_token: data.session_token || data.naver_access_token,
        session_token: data.session_token || '',
        expires_at: now() + 30 * 24 * 60 * 60,
        user: {
          id: (data.member && data.member.id) || '',
          nickname: (data.member && data.member.nickname) || ''
        },
        saved_at: new Date().toISOString()
      };
      writeSession(session);
      return session;
    });
  }

  /* 구글 GIS 콜백: ID 토큰(credential)을 Worker가 검증하고 세션을 발급한다. */
  function completeGoogle(credential) {
    return postJson('/auth/google', { credential: credential }).then(function (data) {
      var session = {
        provider: 'google',
        access_token: data.session_token,
        session_token: data.session_token,
        expires_at: now() + 30 * 24 * 60 * 60,
        user: {
          id: (data.member && data.member.id) || '',
          nickname: (data.member && data.member.nickname) || ''
        },
        saved_at: new Date().toISOString()
      };
      writeSession(session);
      return session;
    });
  }

  /** 세션을 Worker로 검증한다. 통과하면 세션(닉네임·등급 갱신)을, 아니면 null을 준다. */
  function resolve() {
    var session = readSession();
    if (!session) return Promise.resolve(null);

    var verify = function () {
      var headers = { Authorization: 'Bearer ' + session.access_token };
      if (session.provider) headers['X-Auth-Provider'] = session.provider;
      return fetch(WORKER + '/me', { headers: headers, cache: 'no-store' })
        .then(function (response) { return response.json().catch(function () { return {}; }); })
        .then(function (data) {
          if (!data || data.signedIn !== true) return null;
          session.user = {
            id: data.id,
            nickname: data.nickname || session.user && session.user.nickname || '',
            thumbnail: session.user && session.user.thumbnail || ''
          };
          session.tier = data.tier;
          session.pro = Boolean(data.pro);
          writeSession(session);
          return session;
        });
    };

    return verify().catch(function () { return null; }).then(function (result) {
      if (!result) clearSession();
      return result;
    });
  }

  /** 리디렉트로 돌아온 일회성 세션 토큰(`#sg=...`)을 저장한다. */
  function acceptSession(token, provider) {
    if (!token) return null;
    var session = {
      provider: provider || 'google',
      access_token: token,
      session_token: token.startsWith('sg_') ? token : '',
      expires_at: now() + 30 * 24 * 60 * 60,
      user: { id: '', nickname: '' },
      saved_at: new Date().toISOString()
    };
    writeSession(session);
    return session;
  }

  function logout() {
    var session = readSession();
    clearSession();
    var done = Promise.resolve();
    if (session && session.provider === 'kakao' && session.access_token && !session.session_token) {
      done = fetch(KAKAO_API + '/v1/user/logout', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + session.access_token }
      }).catch(function () {});
    }
    if (session && session.session_token) {
      done = done.then(function () {
        return fetch(WORKER + '/logout', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + session.session_token }
        }).catch(function () {});
      });
    }
    return done;
  }

  /* -------------------------------------------------------------- gate */
  var GATE_HTML = [
    '<div class="sg-gate-card" role="dialog" aria-modal="true" aria-labelledby="sg-gate-title">',
    '  <div class="sg-gate-brand"><span class="sg-gate-logo" aria-hidden="true">S</span>',
    '    <span><b>STARGATE</b><small>INTELLIGENCE · MEMBERS</small></span></div>',
    '  <p class="sg-gate-eyebrow">MEMBER LOGIN REQUIRED</p>',
    '  <h1 class="sg-gate-title" id="sg-gate-title"><span data-gate-title>전략 인사이트</span>는<br>로그인 후 볼 수 있습니다</h1>',
    '  <p class="sg-gate-desc">기업 재무·산업 신호·연구 대시보드는 회원 전용입니다. 카카오·네이버·구글 중 쓰는 계정으로 로그인하면 이 브라우저에서 계속 이용할 수 있습니다.</p>',
    '  <p class="sg-gate-state" data-gate-state role="status" aria-live="polite">잠금 해제 여부를 확인하고 있습니다…</p>',
    '  <div class="sg-login-buttons" data-login-buttons hidden>',
    '    <button class="sg-kakao-btn" type="button" data-login-kakao data-analytics-ignore>',
    '      <svg viewBox="0 0 24 24" aria-hidden="true" width="20" height="20"><path fill="currentColor" d="M12 3.2c-5.2 0-9.4 3.3-9.4 7.4 0 2.6 1.7 4.9 4.3 6.2-.2.8-.8 2.9-.9 3.4 0 .3.2.4.4.3.3-.2 3.4-2.2 4.2-2.8.5.1 1 .1 1.4.1 5.2 0 9.4-3.3 9.4-7.4S17.2 3.2 12 3.2z"/></svg>',
    '      카카오 로그인',
    '    </button>',
    '    <button class="sg-naver-btn" type="button" data-login-naver data-analytics-ignore>',
    '      <span class="sg-naver-n" aria-hidden="true">N</span>',
    '      네이버 로그인',
    '    </button>',
    '    <div class="sg-google-slot" data-login-google></div>',
    '    <p class="sg-login-note" data-login-note hidden></p>',
    '  </div>',
    '  <p class="sg-gate-note">로그인은 닉네임 표시와 회원 등급 확인에만 사용합니다. 수집 항목은 닉네임(선택)과 이메일(제공에 동의한 경우)이며, <a href="/privacy.html">개인정보처리방침</a>에서 확인할 수 있습니다.</p>',
    '  <p class="sg-gate-limit">정적 사이트 보호 범위 안내: 이 잠금은 화면 게이트입니다. 파일 자체의 차단은 Worker가 맡습니다.</p>',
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
    var name = session.user.nickname || '회원';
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
    chip.title = (PROVIDER_LABEL[session.provider] || '') + ' 로그인 · ' + name;
    return chip;
  }

  var gatePage = null;
  function guard(options) {
    var settings = options || {};
    var gate = buildGate(settings.label);
    var stateEl = gate.querySelector('[data-gate-state]');
    var buttons = gate.querySelector('[data-login-buttons]');
    var note = gate.querySelector('[data-login-note]');
    var naverBtn = gate.querySelector('[data-login-naver]');
    var googleSlot = gate.querySelector('[data-login-google]');
    gatePage = gate;

    var providers = { kakao: true, naver: Boolean(CFG.naver && CFG.naver.clientId), google: Boolean(CFG.google && CFG.google.clientId) };

    var showButtons = function () {
      buttons.hidden = false;
      if (naverBtn) naverBtn.hidden = !providers.naver;
      if (googleSlot) googleSlot.hidden = !providers.google;
    };

    /* Worker가 실제 설정 상태를 알려 준다(네이버 앱에 로그인 API가 없으면 false). */
    fetch(WORKER + '/config', { cache: 'no-store' })
      .then(function (response) { return response.json(); })
      .then(function (config) {
        if (config && config.providers) {
          providers = {
            kakao: config.providers.kakao !== false,
            naver: Boolean(config.providers.naver),
            google: Boolean(config.providers.google)
          };
          if (naverBtn) naverBtn.hidden = !providers.naver;
          if (googleSlot) googleSlot.hidden = !providers.google;
        }
      })
      .catch(function () {});

    var open = function (message) {
      gate.hidden = false;
      document.body.classList.add('sg-gate-open');
      if (message) stateEl.textContent = message;
      showButtons();
      setLocked(true);
      var first = gate.querySelector('[data-login-kakao]');
      try { first.focus({ preventScroll: true }); } catch (_) {}
    };

    var busy = function (button, message) {
      if (button) button.disabled = true;
      stateEl.textContent = message || '이동 중입니다…';
    };

    gate.querySelector('[data-login-kakao]').addEventListener('click', function (event) {
      busy(event.currentTarget, '카카오 로그인 화면으로 이동합니다…');
      startLogin(location.pathname + location.search);
    });

    if (naverBtn) {
      naverBtn.addEventListener('click', function (event) {
        busy(event.currentTarget, '네이버 로그인 화면으로 이동합니다…');
        try {
          startNaver(location.pathname + location.search);
        } catch (error) {
          stateEl.textContent = error.message;
          event.currentTarget.disabled = false;
        }
      });
    }

    /* 구글은 GIS 공식 버튼을 그려 넣는다(스타일 규정). */
    if (CFG.google && CFG.google.clientId) {
      loadGoogle().then(function (google) {
        google.accounts.id.initialize({
          client_id: CFG.google.clientId,
          /* 리디렉트 모드: 구글이 ID 토큰을 Worker(POST /auth/google/)로 보내고,
             Worker가 세션을 만든 뒤 /membership/#sg=... 로 돌려보낸다. */
          ux_mode: 'redirect',
          login_uri: 'https://stargateedu.co.kr/auth/google/',
          auto_select: false,
          cancel_on_tap_outside: true
        });
        google.accounts.id.renderButton(googleSlot, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'signin_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          locale: 'ko',
          width: 320
        });
      }).catch(function () {
        if (note) {
          note.hidden = false;
          note.textContent = '구글 로그인을 불러오지 못했습니다. 새로고침하거나 카카오·네이버로 로그인해 주세요.';
        }
      });
    } else if (googleSlot) {
      googleSlot.hidden = true;
    }

    /* 확인하는 동안에도 게이트를 먼저 띄워 흰 화면이 보이지 않게 한다. */
    gate.hidden = false;
    document.body.classList.add('sg-gate-open');
    stateEl.textContent = '잠금 해제 여부를 확인하고 있습니다…';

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
      open('로그인이 필요합니다.');
    }).catch(function () {
      open('로그인 상태를 확인하지 못했습니다. 다시 시도해 주세요.');
    });

    /* 10초 안에 해결되지 않으면 안내 문구를 바꿔 준다(잠금은 유지). */
    setTimeout(function () {
      if (!gate.isConnected) return;
      if (document.documentElement.classList.contains('sg-auth-pending') && buttons.hidden) {
        open('확인이 지연되고 있습니다. 아래 버튼으로 로그인하거나 새로고침해 주세요.');
      }
    }, 10000);
  }

  /** 구글 GIS 공식 버튼을 지정한 요소에 그린다. */
  function renderGoogleButton(element, onDone, onError) {
    if (!CFG.google || !CFG.google.clientId) return false;
    loadGoogle().then(function (google) {
      google.accounts.id.initialize({
        client_id: CFG.google.clientId,
        ux_mode: 'redirect',
        login_uri: 'https://stargateedu.co.kr/auth/google/',
        auto_select: false,
        cancel_on_tap_outside: true
      });
      google.accounts.id.renderButton(element, {
        type: 'standard', theme: 'outline', size: 'large', text: 'signin_with',
        shape: 'rectangular', logo_alignment: 'left', locale: 'ko', width: 320
      });
    }).catch(function (error) {
      if (typeof onError === 'function') onError(error);
    });
    return true;
  }

  window.StargateAuth = {
    exchangeCode: exchangeCode,
    completeNaver: completeNaver,
    completeGoogle: completeGoogle,
    acceptSession: acceptSession,
    startLogin: startLogin,
    startNaver: startNaver,
    resolve: resolve,
    logout: logout,
    readSession: readSession,
    clearSession: clearSession,
    writeSession: writeSession,
    mountUser: mountUser,
    guard: guard,
    renderGoogleButton: renderGoogleButton,
    providerLabel: PROVIDER_LABEL,
    worker: WORKER,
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
