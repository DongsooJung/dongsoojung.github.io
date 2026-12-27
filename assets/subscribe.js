// 홈페이지 이메일 뉴스레터 구독 양식.
// 구독 접수·구독자 수 API는 Cloudflare Worker(stargate.stargate8225.workers.dev)가 제공하고,
// 정적 페이지(stargateedu.co.kr)에서는 CORS로 호출한다. Worker 호스트에서 열면 같은 출처로 부른다.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var form = $('subscribe-form');
  if (!form) return;

  var API_BASE = location.hostname === 'stargate.stargate8225.workers.dev' ? '' : 'https://stargate.stargate8225.workers.dev';
  var emailInput = $('subscribe-email');
  var consentInput = $('subscribe-consent');
  var trap = $('subscribe-website');
  var statusEl = $('subscribe-status');
  var submitButton = $('subscribe-submit');
  var countEl = $('subscribe-count');
  var successBox = $('subscribe-success');
  var successTitle = $('subscribe-success-title');
  var successNote = $('subscribe-success-note');
  var againButton = $('subscribe-again');
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  var busy = false;

  function setStatus(text, isError) {
    if (!statusEl) return;
    statusEl.textContent = text == null ? '' : String(text);
    statusEl.className = isError ? 'subscribe-status error' : 'subscribe-status';
  }

  // 구독자 수는 백엔드 응답에 숫자가 있을 때만 보여 준다. 실패하면 기본 문구를 그대로 둔다.
  function showCount(total) {
    if (!countEl || typeof total !== 'number' || !isFinite(total) || total < 0) return;
    countEl.textContent = total > 0
      ? '현재 ' + Math.floor(total).toLocaleString('ko-KR') + '명 구독 중'
      : '첫 구독자가 되어 보세요';
    countEl.classList.add('is-live');
  }

  function loadCount() {
    fetch(API_BASE + '/api/subscribe/count').then(function (response) {
      if (!response.ok) throw new Error('count unavailable');
      return response.json();
    }).then(function (data) {
      if (data && typeof data.count === 'number') showCount(data.count);
    }).catch(function () {
      // 응답이 없으면 숫자 없이 '함께 받아보세요' 안내를 유지한다.
    });
  }

  function showSuccess(already) {
    form.hidden = true;
    if (!successBox) return;
    successBox.hidden = false;
    if (successTitle) successTitle.textContent = already ? '이미 구독 중인 이메일입니다.' : '구독 신청이 완료되었습니다.';
    if (successNote) {
      successNote.textContent = already
        ? '이 주소로는 이미 구독 소식을 받고 있어 새로 추가하지 않았습니다. 내용을 바꾸시려면 support@stargateedu.co.kr로 알려 주세요.'
        : '앞으로 새 글과 자료 소식을 이 메일로 보내드립니다. 수신을 원하지 않으시면 support@stargateedu.co.kr로 회신해 주세요.';
    }
    if (successBox.scrollIntoView) successBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (busy) return;
    var email = (emailInput && emailInput.value ? emailInput.value : '').trim();
    if (!email) { setStatus('이메일 주소를 입력해 주세요.', true); if (emailInput) emailInput.focus(); return; }
    if (email.length > 254 || !EMAIL_RE.test(email)) { setStatus('이메일 주소를 확인해 주세요.', true); if (emailInput) emailInput.focus(); return; }
    if (!consentInput || !consentInput.checked) { setStatus('개인정보 수집·이용에 동의해 주세요.', true); if (consentInput) consentInput.focus(); return; }

    busy = true;
    var label = submitButton ? submitButton.textContent : '';
    if (submitButton) { submitButton.disabled = true; submitButton.textContent = '구독 처리 중…'; }
    setStatus('구독 신청을 보내고 있습니다…', false);

    var payload = {
      email: email,
      source: (location.pathname || '/') + (location.search || '') + '#subscribe',
      consent: true,
      consent_at: new Date().toISOString(),
      website: trap ? trap.value : ''
    };

    fetch(API_BASE + '/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (result) {
        if (!response.ok) throw new Error((result && result.error) || '구독 신청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.');
        return result;
      });
    }).then(function (result) {
      setStatus('', false);
      if (result && typeof result.total === 'number') showCount(result.total);
      showSuccess(Boolean(result && result.already));
    }).catch(function (error) {
      var message = error && error.message ? error.message : '';
      if (!message || /Failed to fetch|NetworkError|Load failed/i.test(message)) {
        message = '네트워크 연결을 확인한 뒤 다시 시도해 주세요.';
      }
      setStatus(message, true);
    }).then(function () {
      busy = false;
      if (submitButton) { submitButton.disabled = false; submitButton.textContent = label; }
    });
  });

  if (againButton) {
    againButton.addEventListener('click', function () {
      form.reset();
      if (successBox) successBox.hidden = true;
      form.hidden = false;
      setStatus('', false);
      if (emailInput) emailInput.focus();
    });
  }

  loadCount();
})();
