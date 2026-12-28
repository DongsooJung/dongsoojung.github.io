// 메인 페이지의 빠른 문의 양식과 플로팅 '우주인 마을' 버튼.
// 문의 접수·설정 API는 Cloudflare Worker(stargate.stargate8225.workers.dev)가 제공하고,
// 정적 페이지(stargateedu.co.kr)에서는 CORS로 호출한다. Worker 호스트에서 열면 같은 출처로 부른다.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var form = $('quick-inquiry-form');
  var fab = $('quick-fab');

  /* ---------------------------------------------------- 플로팅 우주인 마을 버튼 */
  if (fab) {
    var fabButton = $('quick-fab-button');
    var fabMenu = $('quick-fab-menu');

    var closeMenu = function (returnFocus) {
      if (!fabMenu || fabMenu.hidden) return;
      fabMenu.hidden = true;
      if (fabButton) {
        fabButton.setAttribute('aria-expanded', 'false');
        if (returnFocus) fabButton.focus();
      }
    };

    var openMenu = function () {
      if (!fabMenu) return;
      fabMenu.hidden = false;
      if (fabButton) fabButton.setAttribute('aria-expanded', 'true');
    };

    if (fabButton && fabMenu) {
      fabButton.addEventListener('click', function (event) {
        event.stopPropagation();
        if (fabMenu.hidden) openMenu(); else closeMenu(false);
      });
      fabMenu.addEventListener('click', function (event) {
        var link = event.target && event.target.closest ? event.target.closest('a') : null;
        if (!link) { closeMenu(false); return; }
        if (link.getAttribute('data-fab-action') === 'village') {
          event.preventDefault();
          closeMenu(false);
          if (window.StargateVillage && typeof window.StargateVillage.open === 'function') window.StargateVillage.open();
          return;
        }
        if (link.getAttribute('data-fab-action') !== 'form') { closeMenu(false); return; }
        event.preventDefault();
        closeMenu(false);
        if (window.startQuickInquiry) window.startQuickInquiry();
        var section = $('customer-care');
        if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        var details = $('quick-inquiry');
        if (details) {
          details.setAttribute('tabindex', '-1');
          window.setTimeout(function () { try { details.focus({ preventScroll: true }); } catch (error) { details.focus(); } }, 420);
        }
      });
      document.addEventListener('click', function (event) {
        if (!fabMenu.hidden && !fab.contains(event.target)) closeMenu(false);
      });
      document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') closeMenu(true);
      });
    }
  }

  /* ---------------------------------------------------- 인라인 빠른 문의 양식 */
  if (!form) return;

  var API_BASE = location.hostname === 'stargate.stargate8225.workers.dev' ? '' : 'https://stargate.stargate8225.workers.dev';
  var config = null;
  var turnstileWidget;
  var turnstileReady = false;
  var busy = false;
  var started = false;

  function setStatus(text, isError) {
    var el = $('qi-status');
    if (!el) return;
    el.textContent = text == null ? '' : String(text);
    el.className = isError ? 'qi-status error' : 'qi-status';
  }

  function updateSubmit() {
    var button = $('qi-submit');
    if (!button) return;
    button.disabled = busy || !config || !config.ready || !turnstileReady;
  }

  function togglePassword() {
    var secret = $('qi-secret').checked;
    var row = $('qi-password-row');
    var input = $('qi-password');
    if (row) row.hidden = !secret;
    if (input) {
      input.required = secret;
      if (!secret) input.value = '';
    }
  }

  function ensureTurnstile() {
    if (turnstileWidget !== undefined || !window.turnstile || !config) return;
    try {
      turnstileWidget = window.turnstile.render('#qi-challenge', {
        sitekey: config.turnstileSiteKey,
        action: 'inquiry_write',
        'error-callback': function () { setStatus('스팸 방지 확인을 다시 시도해 주세요.', true); },
        'expired-callback': function () { setStatus('스팸 방지 확인이 만료되었습니다. 다시 확인해 주세요.', true); }
      });
    } catch (error) {
      setStatus('스팸 방지 기능을 불러오지 못했습니다. 새로고침해 주세요.', true);
    }
  }

  function start() {
    if (started) return;
    started = true;
    setStatus('');
    fetch(API_BASE + '/api/inquiries/config', { cache: 'no-store' }).then(function (response) {
      if (!response.ok) throw new Error('문의 게시판 설정을 불러오지 못했습니다.');
      return response.json();
    }).then(function (value) {
      config = value || {};
      if (!config.ready) {
        setStatus('문의 게시판 연결을 준비하고 있습니다. 잠시 후 다시 방문해 주세요.', true);
        updateSubmit();
        return;
      }
      window.quickInquiryTurnstileReady = function () {
        turnstileReady = true;
        ensureTurnstile();
        updateSubmit();
      };
      var script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=quickInquiryTurnstileReady&render=explicit';
      script.async = true;
      script.onerror = function () { setStatus('스팸 방지 기능을 불러오지 못했습니다. 새로고침해 주세요.', true); };
      document.head.appendChild(script);
      ensureTurnstile();
      updateSubmit();
    }).catch(function (error) {
      started = false;
      setStatus(error && error.message ? error.message : '문의 게시판을 불러오지 못했습니다.', true);
    });
  }
  window.startQuickInquiry = start;

  function showSuccess(inquiry) {
    var secret = $('qi-secret').checked;
    var number = inquiry && inquiry.number ? '#' + inquiry.number : '';
    var title = $('qi-success-title');
    var note = $('qi-success-note');
    form.hidden = true;
    var box = $('qi-success');
    if (box) box.hidden = false;
    if (title) title.textContent = number ? '문의 ' + number + '이 접수되었습니다.' : '문의가 접수되었습니다.';
    if (note) {
      note.textContent = secret
        ? '비밀글로 접수되었습니다. 1:1 문의 게시판에서 문의 번호 ' + (number || '') + '과 설정한 비밀번호로 내용과 답변을 확인할 수 있습니다. 비밀번호를 잊으면 다시 볼 수 없으니 기억해 주세요.'
        : '공개 문의로 접수되었습니다. 1:1 문의 게시판에서 답변 상태와 답변 내용을 확인할 수 있습니다.';
    }
    var target = $('quick-inquiry');
    if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (busy) return;
    var secret = $('qi-secret').checked;
    var data = {
      type: $('qi-type').value,
      title: $('qi-title').value.trim(),
      authorName: $('qi-author').value.trim(),
      contact: $('qi-contact').value.trim(),
      body: $('qi-body').value.trim(),
      secret: secret,
      password: secret ? $('qi-password').value : ''
    };
    if (!data.type) { setStatus('문의 유형을 선택해 주세요.', true); return; }
    if (data.title.length < 2) { setStatus('제목을 2자 이상 입력해 주세요.', true); return; }
    if (data.authorName.length < 2) { setStatus('작성자를 2자 이상 입력해 주세요.', true); return; }
    if (data.body.length < 5) { setStatus('문의 내용을 5자 이상 입력해 주세요.', true); return; }
    if (secret && data.password.length < 4) { setStatus('비밀번호를 4자 이상 입력해 주세요.', true); return; }
    if (data.contact && !(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.contact) || /^\+?[0-9()\-\s]{9,20}$/.test(data.contact))) {
      setStatus('연락처는 이메일 또는 전화번호 형식으로 입력해 주세요.', true);
      return;
    }
    if (!$('qi-consent').checked) { setStatus('개인정보 수집·이용에 동의해 주세요.', true); return; }
    if (!config || !config.ready) { start(); setStatus('문의 게시판 연결을 준비하고 있습니다. 잠시 후 다시 시도해 주세요.', true); return; }
    if (turnstileWidget === undefined || !window.turnstile) { setStatus('스팸 방지 확인을 불러오는 중입니다. 잠시 후 다시 시도해 주세요.', true); return; }
    var token = window.turnstile.getResponse(turnstileWidget);
    if (!token) { setStatus('스팸 방지 확인을 완료해 주세요.', true); return; }
    data.turnstileToken = token;

    busy = true;
    updateSubmit();
    setStatus('접수 중입니다…', false);
    fetch(API_BASE + '/api/inquiries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(data)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (result) {
        if (!response.ok) throw new Error((result && result.error) || '문의를 접수하지 못했습니다.');
        return result;
      });
    }).then(function (result) {
      setStatus('', false);
      showSuccess(result && result.inquiry);
    }).catch(function (error) {
      setStatus((error && error.message) || '문의를 접수하지 못했습니다. 잠시 후 다시 시도해 주세요.', true);
    }).then(function () {
      busy = false;
      if (turnstileWidget !== undefined && window.turnstile) {
        try { window.turnstile.reset(turnstileWidget); } catch (error) {}
      }
      updateSubmit();
    });
  });

  $('qi-secret').addEventListener('change', togglePassword);

  var again = $('qi-again');
  if (again) {
    again.addEventListener('click', function () {
      form.reset();
      togglePassword();
      form.hidden = false;
      var box = $('qi-success');
      if (box) box.hidden = true;
      setStatus('', false);
      busy = false;
      if (turnstileWidget !== undefined && window.turnstile) {
        try { window.turnstile.reset(turnstileWidget); } catch (error) {}
      }
      updateSubmit();
      var first = $('qi-type');
      if (first) first.focus();
    });
  }

  togglePassword();
  updateSubmit();

  // 양식이 화면 가까이에 올 때만 설정과 Turnstile 스크립트를 불러온다.
  var anchor = $('quick-inquiry');
  if (anchor && 'IntersectionObserver' in window) {
    var observer = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i += 1) {
        if (entries[i].isIntersecting) { observer.disconnect(); start(); break; }
      }
    }, { rootMargin: '400px 0px' });
    observer.observe(anchor);
  } else {
    start();
  }
})();
