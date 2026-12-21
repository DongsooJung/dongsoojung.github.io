(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var admin = location.pathname.indexOf('/admin/') === 0;
  var api = admin ? '/api/admin/inquiries' : '/api/inquiries';
  var WORKER_HOSTS = ['stargateedu.co.kr', 'www.stargateedu.co.kr'];

  // 대표/www 도메인의 정적 화면은 API·관리자 인증이 있는 기존 Worker 호스트의 같은 경로로 이동한다.
  if (WORKER_HOSTS.indexOf(location.hostname) !== -1) {
    location.replace('https://stargate.stargate8225.workers.dev' + (admin ? '/admin/inquiry/' : '/inquiry/') + location.hash);
    return;
  }

  var config = null;
  var member = null;
  var turnstileWidget;
  var turnstileReady = false;
  var busy = false;
  var nextCursor = null;
  var current = null;

  function setText(id, value) {
    var el = $(id);
    if (el) el.textContent = value == null ? '' : String(value);
  }
  function setSummary(text) { setText('list-summary', text); }
  function setFormStatus(text) { setText('form-status', text); }
  function setUnlockStatus(text) { setText('unlock-status', text); }
  function setAnswerStatus(text) { setText('answer-status', text); }

  function request(path, options) {
    var opts = options || {};
    var headers = new Headers(opts.headers || {});
    if (opts.body) headers.set('Content-Type', 'application/json');
    if (member && member.token) headers.set('Authorization', 'Bearer ' + member.token);
    return fetch(api + path, { method: opts.method || 'GET', headers: headers, body: opts.body, cache: 'no-store' })
      .then(function (response) {
        return response.json().catch(function () { return null; }).then(function (data) {
          if (!response.ok) throw new Error((data && data.error) || '요청을 처리하지 못했습니다.');
          return data || {};
        });
      });
  }

  function formatDate(value, withTime) {
    var date = new Date(value);
    if (!value || isNaN(date.getTime())) return '';
    var day = date.toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\s/g, '');
    if (!withTime) return day;
    return day + ' ' + date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function badge(status) {
    var el = document.createElement('span');
    el.className = 'badge ' + (status === 'answered' ? 'answered' : 'pending');
    el.textContent = status === 'answered' ? '답변완료' : '답변대기';
    return el;
  }

  function lockIcon() {
    var span = document.createElement('span');
    span.className = 'lock';
    span.setAttribute('aria-label', '비밀글');
    span.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M17 10h-1V7a4 4 0 0 0-8 0v3H7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2Zm-7-3a2 2 0 0 1 4 0v3h-4V7Zm2 10a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z"/></svg>';
    return span;
  }

  function rowFor(item) {
    var row = document.createElement('button');
    row.type = 'button';
    row.className = 'row';
    row.dataset.id = item.id;

    var num = document.createElement('span');
    num.className = 'col num';
    num.textContent = item.number ? String(item.number) : '-';

    var status = document.createElement('span');
    status.className = 'col status';
    status.appendChild(badge(item.status));

    var type = document.createElement('span');
    type.className = 'col type';
    type.textContent = item.type;

    var title = document.createElement('span');
    title.className = 'col title';
    if (item.secret && admin) {
      title.appendChild(lockIcon());
      title.appendChild(document.createTextNode(' ' + item.title));
    } else if (item.secret && !item.mine) {
      title.appendChild(lockIcon());
      title.appendChild(document.createTextNode(' 비밀글입니다.'));
    } else {
      title.textContent = item.title;
    }
    if (item.mine && !admin) {
      var mine = document.createElement('span');
      mine.className = 'tag-mine';
      mine.textContent = '내 문의';
      title.appendChild(mine);
    }

    var author = document.createElement('span');
    author.className = 'col author';
    author.textContent = item.authorName;

    var date = document.createElement('span');
    date.className = 'col date';
    date.textContent = formatDate(item.createdAt);

    row.appendChild(num);
    row.appendChild(status);
    row.appendChild(type);
    row.appendChild(title);
    row.appendChild(author);
    if (admin) {
      var contact = document.createElement('span');
      contact.className = 'col contact';
      contact.textContent = item.contact || '-';
      row.appendChild(contact);
    }
    row.appendChild(date);
    row.addEventListener('click', function () { openDetail(item.id); });
    return row;
  }

  function load(append) {
    var params = new URLSearchParams();
    var q = $('q') ? $('q').value.trim() : '';
    var type = $('type') ? $('type').value : '';
    var status = $('status-filter') ? $('status-filter').value : '';
    if (q) params.set('q', q);
    if (type) params.set('type', type);
    if (status) params.set('status', status);
    if (append && nextCursor) params.set('cursor', nextCursor);
    var query = params.toString();
    if (!append) setSummary('문의 목록을 불러오고 있습니다.');
    $('more').disabled = true;
    return request(query ? '?' + query : '').then(function (data) {
      if (!append) $('list').replaceChildren();
      var items = data.inquiries || [];
      for (var i = 0; i < items.length; i += 1) $('list').appendChild(rowFor(items[i]));
      nextCursor = data.nextCursor || null;
      $('more').hidden = !nextCursor;
      var shown = $('list').children.length;
      $('empty').hidden = shown > 0;
      setSummary(data.total ? '전체 ' + data.total + '건 · ' + shown + '건 표시 중' : '등록된 문의가 없습니다.');
    }).catch(function (error) {
      setSummary(error.message || '문의 목록을 불러오지 못했습니다.');
      $('empty').hidden = true;
    }).then(function () {
      $('more').disabled = false;
    });
  }

  function showDetail(inquiry, locked) {
    current = inquiry;
    $('detail-status-badge').replaceChildren(badge(inquiry.status));
    setText('detail-number', inquiry.number ? '#' + inquiry.number : '');
    setText('detail-type', inquiry.type);
    if (locked) {
      $('detail-title').replaceChildren(lockIcon(), document.createTextNode(' 비밀글입니다.'));
      setText('detail-meta', inquiry.authorName + ' · ' + formatDate(inquiry.createdAt));
      $('detail-body').hidden = true;
      $('answer-box').hidden = true;
      $('unlock-form').hidden = false;
      $('unlock-password').value = '';
      setUnlockStatus('');
    } else {
      setText('detail-title', inquiry.title);
      var meta = inquiry.authorName + ' · ' + formatDate(inquiry.createdAt, true);
      if (inquiry.mine && !admin) meta += ' · 내 문의';
      setText('detail-meta', meta);
      $('detail-body').hidden = false;
      setText('detail-body', inquiry.body);
      var answered = inquiry.status === 'answered';
      $('answer-box').hidden = !answered;
      setText('detail-answer', inquiry.answer || '');
      setText('detail-answered', answered && inquiry.answeredAt ? '답변일 ' + formatDate(inquiry.answeredAt, true) : '');
      if (!admin) $('unlock-form').hidden = true;
    }
    if (admin) {
      $('answer-form').hidden = false;
      $('answer-text').value = inquiry.answer || '';
      setAnswerStatus('');
      var contact = $('admin-contact');
      contact.hidden = !inquiry.contact;
      contact.textContent = inquiry.contact ? '연락처: ' + inquiry.contact : '';
    }
    if (!$('detail').open) $('detail').showModal();
  }

  function openDetail(id) {
    request('/' + encodeURIComponent(id)).then(function (data) {
      showDetail(data.inquiry, Boolean(data.locked));
    }).catch(function (error) {
      setSummary(error.message || '문의를 열지 못했습니다.');
    });
  }

  function updateWriteButton() {
    var button = $('write');
    if (!button || admin) return;
    button.disabled = !config || !config.ready || !turnstileReady || busy;
  }

  function fillTypes(selectId) {
    var select = $(selectId);
    if (!select) return;
    var types = ['수업/과외', '기업/B2B', '결제/환불', '기술/기타'];
    for (var i = 0; i < types.length; i += 1) {
      var option = document.createElement('option');
      option.value = types[i];
      option.textContent = types[i];
      select.appendChild(option);
    }
  }

  function togglePasswordRow() {
    var secret = $('f-secret').checked;
    $('password-row').hidden = !secret;
    $('f-password').required = secret;
    if (!secret) $('f-password').value = '';
  }

  function ensureTurnstile() {
    if (turnstileWidget !== undefined || !window.turnstile || !config) return;
    turnstileWidget = window.turnstile.render('#challenge', {
      sitekey: config.turnstileSiteKey,
      action: 'inquiry_write',
      'error-callback': function () { setFormStatus('스팸 방지 확인을 다시 시도해 주세요.'); },
      'expired-callback': function () { setFormStatus('스팸 방지 확인이 만료되었습니다. 다시 확인해 주세요.'); }
    });
  }

  function openEditor() {
    var form = $('inquiry-form');
    form.reset();
    if (member && member.nickname) $('f-author').value = member.nickname;
    $('f-secret').checked = true;
    togglePasswordRow();
    setFormStatus('');
    if (!$('editor').open) $('editor').showModal();
    ensureTurnstile();
  }

  function bindCommon() {
    var closers = document.querySelectorAll('[data-close]');
    for (var i = 0; i < closers.length; i += 1) {
      closers[i].addEventListener('click', function (event) {
        var target = $(event.currentTarget.getAttribute('data-close'));
        if (target) target.close();
      });
    }
    if ($('filters')) {
      $('filters').addEventListener('submit', function (event) {
        event.preventDefault();
        nextCursor = null;
        load(false);
      });
    }
    if ($('type')) $('type').addEventListener('change', function () { nextCursor = null; load(false); });
    if ($('status-filter')) $('status-filter').addEventListener('change', function () { nextCursor = null; load(false); });
    if ($('more')) $('more').addEventListener('click', function () { load(true); });
  }

  function bindPublic() {
    $('write').addEventListener('click', openEditor);
    $('f-secret').addEventListener('change', togglePasswordRow);

    $('inquiry-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (busy) return;
      var secret = $('f-secret').checked;
      var data = {
        type: $('f-type').value,
        title: $('f-title').value.trim(),
        authorName: $('f-author').value.trim(),
        contact: $('f-contact').value.trim(),
        body: $('f-body').value.trim(),
        secret: secret,
        password: secret ? $('f-password').value : ''
      };
      if (!data.type) { setFormStatus('문의 유형을 선택해 주세요.'); return; }
      if (data.title.length < 2) { setFormStatus('제목을 2자 이상 입력해 주세요.'); return; }
      if (data.authorName.length < 2) { setFormStatus('작성자를 2자 이상 입력해 주세요.'); return; }
      if (data.body.length < 5) { setFormStatus('문의 내용을 5자 이상 입력해 주세요.'); return; }
      if (secret && data.password.length < 4) { setFormStatus('비밀번호를 4자 이상 입력해 주세요.'); return; }
      if (!$('f-consent').checked) { setFormStatus('개인정보 수집·이용에 동의해 주세요.'); return; }
      if (turnstileWidget === undefined || !window.turnstile) { setFormStatus('스팸 방지 확인을 불러오는 중입니다. 잠시 후 다시 시도해 주세요.'); return; }
      var token = window.turnstile.getResponse(turnstileWidget);
      if (!token) { setFormStatus('스팸 방지 확인을 완료해 주세요.'); return; }
      data.turnstileToken = token;
      busy = true;
      $('submit').disabled = true;
      request('', { method: 'POST', body: JSON.stringify(data) }).then(function (result) {
        $('editor').close();
        $('inquiry-form').reset();
        showDetail(result.inquiry, false);
        return load(false).then(function () {
          setSummary('문의 #' + result.inquiry.number + '이 접수되었습니다. 비밀번호로 다시 확인할 수 있습니다.');
        });
      }).catch(function (error) {
        setFormStatus(error.message || '문의를 등록하지 못했습니다.');
      }).then(function () {
        busy = false;
        $('submit').disabled = false;
        if (turnstileWidget !== undefined && window.turnstile) window.turnstile.reset(turnstileWidget);
        updateWriteButton();
      });
    });

    $('unlock-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (!current || busy) return;
      var password = $('unlock-password').value;
      if (!password) { setUnlockStatus('비밀번호를 입력해 주세요.'); return; }
      busy = true;
      request('/' + encodeURIComponent(current.id) + '/view', { method: 'POST', body: JSON.stringify({ password: password }) }).then(function (data) {
        showDetail(data.inquiry, false);
        setUnlockStatus('');
      }).catch(function (error) {
        setUnlockStatus(error.message || '비밀번호를 확인하지 못했습니다.');
      }).then(function () { busy = false; });
    });
  }

  function bindAdmin() {
    $('answer-form').addEventListener('submit', function (event) {
      event.preventDefault();
      if (!current || busy) return;
      busy = true;
      request('/' + encodeURIComponent(current.id), { method: 'PATCH', body: JSON.stringify({ answer: $('answer-text').value }) }).then(function (data) {
        showDetail(data.inquiry, false);
        setAnswerStatus(data.inquiry.status === 'answered' ? '답변을 저장했습니다.' : '답변을 비워 답변대기로 되돌렸습니다.');
        return load(false);
      }).catch(function (error) {
        setAnswerStatus(error.message || '답변을 저장하지 못했습니다.');
      }).then(function () { busy = false; });
    });
    $('delete').addEventListener('click', function () {
      if (!current || busy) return;
      if (!window.confirm('이 문의를 삭제할까요? 삭제 후 복구할 수 없습니다.')) return;
      busy = true;
      request('/' + encodeURIComponent(current.id), { method: 'DELETE' }).then(function () {
        $('detail').close();
        current = null;
        return load(false).then(function () { setSummary('문의를 삭제했습니다.'); });
      }).catch(function (error) {
        setAnswerStatus(error.message || '문의를 삭제하지 못했습니다.');
      }).then(function () { busy = false; });
    });
  }

  function resolveMember() {
    if (!window.StargateAuth || typeof window.StargateAuth.resolve !== 'function') return Promise.resolve(null);
    return window.StargateAuth.resolve().then(function (session) {
      if (!session || !session.session_token) return null;
      member = {
        token: session.session_token,
        provider: session.provider,
        nickname: (session.user && session.user.nickname) || ''
      };
      return member;
    }).catch(function () { return null; });
  }

  function initPublic() {
    bindPublic();
    resolveMember().then(function (found) {
      if (!found) return;
      var note = $('member-note');
      note.hidden = false;
      note.textContent = (found.nickname ? found.nickname + '님, ' : '') + '사이트에 로그인된 상태입니다. 이 계정으로 작성한 문의는 비밀번호 없이 다시 볼 수 있습니다.';
      if (!$('f-author').value) $('f-author').value = found.nickname || '';
    });
    fetch('/api/inquiries/config', { cache: 'no-store' }).then(function (response) {
      if (!response.ok) throw new Error('문의 게시판 설정을 불러오지 못했습니다.');
      return response.json();
    }).then(function (value) {
      config = value;
      if (!config.ready) {
        setSummary('문의 게시판 연결을 준비하고 있습니다. 잠시 후 다시 방문해 주세요.');
        return;
      }
      window.inquiryTurnstileReady = function () {
        turnstileReady = true;
        if ($('editor').open) ensureTurnstile();
        updateWriteButton();
      };
      var script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=inquiryTurnstileReady&render=explicit';
      script.async = true;
      script.onerror = function () { setFormStatus('스팸 방지 기능을 불러오지 못했습니다. 새로고침해 주세요.'); };
      document.head.appendChild(script);
      return load(false);
    }).catch(function (error) {
      setSummary(error.message || '문의 게시판을 불러오지 못했습니다.');
    });
  }

  function initAdmin() {
    setSummary('문의 목록을 불러오고 있습니다.');
    bindAdmin();
    load(false);
  }

  bindCommon();
  if (admin) initAdmin(); else initPublic();
})();
