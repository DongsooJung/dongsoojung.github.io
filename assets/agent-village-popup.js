/* 메인 팝업: USACO 카드뉴스 및 우주인 학생과 선생님 마을. ?popup=village 로 마을 바로 보기. */
(function () {
  'use strict';
  var KEY = 'stargate-agent-village-hide-until';
  var params = new URLSearchParams(location.search);
  var force = params.get('popup') === 'village';
  if (!force && (params.get('popup') === 'intro' || params.get('intro') === '1')) return;
  var VILLAGE_DELAY_MS = 15000;
  try {
    var until = Number(localStorage.getItem(KEY) || 0);
    if (!force && until && Date.now() < until) return;
  } catch (_) {}

  var CREW = [
    { name: '우주인1', role: '학생', desc: '수학 탐구', color: '#E0644A', st: '학습 중' },
    { name: '우주인2', role: '학생', desc: '코딩 탐구', color: '#4A8FCC', st: '학습 중' },
    { name: '우주인3', role: '학생', desc: '과학 탐구', color: '#2FA38C', st: '학습 중' },
    { name: '우주인4', role: '선생님', desc: '수학 지도', color: '#A26BCB', st: '수업 중' },
    { name: '우주인5', role: '선생님', desc: '정보·코딩 지도', color: '#E3A532', st: '수업 중' },
    { name: '우주인6', role: '선생님', desc: '과학 지도', color: '#7D8C9B', st: '수업 준비 중' }
  ];

  function astronaut(c) {
    var o = '#1F2433';
    return '<svg class="avp-astro" viewBox="0 0 80 100" aria-hidden="true" focusable="false">' +
      '<line x1="40" y1="3" x2="40" y2="9" stroke="' + o + '" stroke-width="2"/><circle cx="40" cy="3" r="3" fill="' + c + '"/>' +
      '<rect x="15" y="40" width="50" height="38" rx="10" fill="#D5DAE3" stroke="' + o + '" stroke-width="2"/>' +
      '<rect x="8" y="50" width="13" height="26" rx="6.5" fill="#fff" stroke="' + o + '" stroke-width="2"/>' +
      '<rect x="59" y="50" width="13" height="26" rx="6.5" fill="#fff" stroke="' + o + '" stroke-width="2"/>' +
      '<rect x="23" y="80" width="14" height="16" rx="5" fill="#fff" stroke="' + o + '" stroke-width="2"/>' +
      '<rect x="43" y="80" width="14" height="16" rx="5" fill="#fff" stroke="' + o + '" stroke-width="2"/>' +
      '<rect x="19" y="44" width="42" height="42" rx="15" fill="#fff" stroke="' + o + '" stroke-width="2"/>' +
      '<rect x="29" y="57" width="22" height="10" rx="3" fill="' + c + '"/>' +
      '<circle cx="40" cy="30" r="22" fill="#fff" stroke="' + o + '" stroke-width="2"/>' +
      '<rect x="24" y="20" width="32" height="21" rx="10.5" fill="#22304A"/>' +
      '<path d="M30 25 Q33 22 37 23" stroke="#fff" stroke-width="2.2" fill="none" stroke-linecap="round" opacity=".85"/>' +
      '</svg>';
  }

  function stars() {
    var s = '';
    var pts = [[6,18],[14,62],[22,30],[31,12],[38,48],[47,22],[55,70],[63,14],[71,40],[79,24],[86,58],[93,16],[11,40],[67,60],[50,8],[27,70],[83,8],[97,44]];
    for (var i = 0; i < pts.length; i++) {
      s += '<span class="avp-star" style="left:' + pts[i][0] + '%;top:' + pts[i][1] + '%;' + (i % 3 === 0 ? 'width:3px;height:3px' : '') + '"></span>';
    }
    return s;
  }

  function open() {
    if (document.querySelector('dialog[open]')) return;
    var previousFocus = document.activeElement;
    var dlg = document.createElement('dialog');
    dlg.className = 'avp';
    dlg.setAttribute('aria-labelledby', force ? 'avp-title' : 'avp-news-title');
    var transitionTimer;
    var crew = '';
    for (var i = 0; i < CREW.length; i++) {
      var c = CREW[i];
      crew += '<li class="avp-member">' + astronaut(c.color) +
        '<span class="avp-name">' + c.name + '</span>' +
        '<span class="avp-role" style="--avp-c:' + c.color + '">' + c.role + '</span>' +
        '<span class="avp-desc">' + c.desc + ' · ' + c.st + '</span></li>';
    }
    dlg.innerHTML =
      '<div class="avp-card">' +
        '<button type="button" class="avp-x" aria-label="팝업 닫기" data-analytics-count-ignore><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>' +
        '<section class="avp-news" aria-labelledby="avp-news-title"' + (force ? ' hidden' : '') + '>' +
          '<span class="avp-news-label">스타게이트에듀 카드뉴스</span>' +
          '<h2 id="avp-news-title" tabindex="-1">2026–2027 USACO<br>C++ 응시 안내</h2>' +
          '<p>첫 온라인 대회는 2027년 1월 8~11일(미국 동부시간)입니다. 한국에서 참가할 때 필요한 계정 등록과 C++ 제출 방법을 확인하세요.</p>' +
          '<div class="avp-news-actions">' +
            '<a href="/cardnews/#usaco-2026-2027-cpp">카드뉴스 읽기</a>' +
            '<button type="button" class="avp-next">우주인 마을 보기</button>' +
          '</div>' +
        '</section>' +
        '<div class="avp-scene"' + (force ? '' : ' hidden') + '>' + stars() +
          '<span class="avp-planet" aria-hidden="true"></span>' +
          '<div class="avp-head"><span class="avp-eyebrow">STARGATE 배움 마을</span>' +
          '<h2 id="avp-title" tabindex="-1">우주인 학생과 선생님 마을</h2>' +
          '<p>우주인 학생과 선생님이 함께 배우고 성장하는 작은 마을</p></div>' +
          '<ul class="avp-crew">' + crew + '</ul>' +
          '<span class="avp-ground" aria-hidden="true"></span>' +
        '</div>' +
        '<div class="avp-foot">' +
          '<button type="button" class="avp-today" data-analytics-count-ignore>오늘 하루 보지 않기</button>' +
          '<button type="button" class="avp-close" data-analytics-count-ignore>닫기</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(dlg);

    function stopTransition() {
      clearTimeout(transitionTimer);
    }

    function showVillage() {
      stopTransition();
      dlg.querySelector('.avp-news').hidden = true;
      dlg.querySelector('.avp-scene').hidden = false;
      dlg.setAttribute('aria-labelledby', 'avp-title');
      dlg.querySelector('#avp-title').focus({ preventScroll: true });
    }

    function close() {
      stopTransition();
      if (dlg.open && typeof dlg.close === 'function') dlg.close();
      dlg.remove();
      if (previousFocus && previousFocus !== document.body && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus({ preventScroll: true });
      }
    }
    dlg.querySelector('.avp-x').addEventListener('click', close);
    dlg.querySelector('.avp-close').addEventListener('click', close);
    dlg.querySelector('.avp-today').addEventListener('click', function () {
      try {
        var d = new Date();
        d.setHours(24, 0, 0, 0);
        localStorage.setItem(KEY, String(d.getTime()));
      } catch (_) {}
      close();
    });
    dlg.addEventListener('click', function (e) { if (e.target === dlg) close(); });
    dlg.addEventListener('cancel', function (e) { e.preventDefault(); close(); });

    if (typeof dlg.showModal === 'function') dlg.showModal();
    else {
      dlg.setAttribute('open', '');
      dlg.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
      });
    }
    if (force) {
      dlg.querySelector('.avp-close').focus();
      return;
    }
    dlg.querySelector('#avp-news-title').focus({ preventScroll: true });
    dlg.querySelector('.avp-next').addEventListener('click', showVillage);
    dlg.addEventListener('pointerdown', stopTransition);
    dlg.addEventListener('keydown', stopTransition);
    dlg.addEventListener('focusin', stopTransition);
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      transitionTimer = setTimeout(function () {
        if (!document.hidden) showVillage();
      }, VILLAGE_DELAY_MS);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(open, 400); });
  else setTimeout(open, 400);
})();
