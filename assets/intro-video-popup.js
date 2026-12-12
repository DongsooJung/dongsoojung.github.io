/* 메인 인트로 영상 팝업: 첫 방문 시 10초 인트로 영상을 띄웁니다.
   - "오늘 하루 보지 않기"는 다음 날 0시까지 localStorage에 저장합니다.
   - ?popup=intro 로 강제 표시하고, 히어로의 '인트로 영상 다시 보기' 버튼([data-stargate-intro-open])으로 언제든 다시 엽니다.
   - 소리는 브라우저 자동재생 정책에 맞춰 muted로 시작하고 '소리 켜기' 버튼으로 켭니다.
   - 다른 팝업(배움 마을)이 열려 있으면 닫힌 뒤에 이어서 엽니다. */
(function () {
  'use strict';

  var KEY = 'stargate-intro-video-hide-until';
  var VIDEO_SRC = '/assets/video/stargate_intro_10s.mp4';
  var POSTER_SRC = '/assets/video/stargate_intro_10s_poster.jpg';

  var ICON_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M8 5.5v13l11-6.5z"/></svg>';
  var ICON_PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><rect x="7" y="5.5" width="3.6" height="13" rx="1"/><rect x="13.4" y="5.5" width="3.6" height="13" rx="1"/></svg>';
  var ICON_SOUND_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16.5 8.6a5 5 0 0 1 0 6.8"/><path d="M19.2 6a8.6 8.6 0 0 1 0 12"/></svg>';
  var ICON_SOUND_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';
  var ICON_FS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5"/></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var force = false;
  try {
    var params = new URLSearchParams(location.search);
    force = params.get('popup') === 'intro' || params.get('intro') === '1';
  } catch (_) {}

  var dlg = null;
  var el = {};
  var soundOn = false;
  var dragging = false;
  var previousFocus = null;

  function isHidden() {
    if (force) return false;
    try {
      var until = Number(localStorage.getItem(KEY) || 0);
      return !!(until && Date.now() < until);
    } catch (_) { return false; }
  }

  function saveHiddenUntilTomorrow() {
    try {
      var d = new Date();
      d.setHours(24, 0, 0, 0);
      localStorage.setItem(KEY, String(d.getTime()));
    } catch (_) {}
  }

  function formatTime(seconds) {
    if (!isFinite(seconds) || seconds < 0) seconds = 0;
    var m = Math.floor(seconds / 60);
    var s = Math.floor(seconds % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function reduceMotion() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
    catch (_) { return false; }
  }

  /* 본문에 zoom(라이트 테마 1.4배 확대)이 걸려 있으면 모달도 함께 확대되어 화면 밖으로 넘칩니다.
     그때만 모달 자체 배율을 되돌려(1/zoom) 화면 안에 들어오게 합니다. */
  function fitToViewport() {
    if (!dlg) return;
    var z = 1;
    try { z = parseFloat(getComputedStyle(document.body).zoom) || 1; } catch (_) {}
    dlg.style.zoom = z > 1 ? String(1 / z) : '';
  }

  function lockScroll(on) {
    var root = document.documentElement;
    if (!root) return;
    if (on) root.classList.add('stg-intro-lock');
    else root.classList.remove('stg-intro-lock');
  }

  function syncPlayButton() {
    var paused = el.video.paused;
    el.play.innerHTML = paused ? ICON_PLAY : ICON_PAUSE;
    el.play.setAttribute('aria-label', paused ? '영상 재생' : '영상 일시정지');
    el.play.setAttribute('aria-pressed', paused ? 'false' : 'true');
    el.bigPlay.hidden = !paused;
  }

  function syncProgress() {
    var duration = el.video.duration;
    if (!isFinite(duration) || duration <= 0) duration = 0;
    var current = el.video.currentTime || 0;
    var pct = duration ? Math.min(100, (current / duration) * 100) : 0;
    if (!dragging) el.seek.value = String(Math.round(pct * 10));
    el.seek.style.setProperty('--p', pct.toFixed(2) + '%');
    el.time.textContent = formatTime(current) + ' / ' + formatTime(duration);
  }

  function syncSound() {
    el.video.muted = !soundOn;
    el.sound.innerHTML = (soundOn ? ICON_SOUND_ON : ICON_SOUND_OFF) + '<span>' + (soundOn ? '소리 끄기' : '소리 켜기') + '</span>';
    el.sound.setAttribute('aria-pressed', soundOn ? 'true' : 'false');
    el.sound.setAttribute('aria-label', soundOn ? '영상 소리 끄기' : '영상 소리 켜기');
  }

  function playVideo() {
    var result = el.video.play();
    if (result && result.catch) result.catch(function () { syncPlayButton(); });
  }

  function togglePlay() {
    if (el.video.paused) playVideo();
    else el.video.pause();
    syncPlayButton();
  }

  function toggleSound() {
    soundOn = !soundOn;
    if (soundOn && el.video.paused) playVideo();
    syncSound();
  }

  function toggleFullscreen() {
    var stage = el.stage;
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      if (document.exitFullscreen) {
        var exit = document.exitFullscreen();
        if (exit && exit.catch) exit.catch(function () {});
      } else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      return;
    }
    if (stage.requestFullscreen) {
      var result = stage.requestFullscreen();
      if (result && result.catch) result.catch(function () {});
    } else if (el.video.webkitEnterFullscreen) {
      el.video.webkitEnterFullscreen();
    }
  }

  function build() {
    if (dlg) return dlg;

    dlg = document.createElement('dialog');
    dlg.className = 'stg-intro';
    dlg.setAttribute('tabindex', '-1');
    dlg.setAttribute('aria-labelledby', 'stg-intro-title');
    dlg.setAttribute('aria-describedby', 'stg-intro-desc');
    dlg.innerHTML =
      '<div class="stg-intro-card">' +
        '<button type="button" class="stg-intro-x" aria-label="인트로 영상 팝업 닫기">' + ICON_X + '</button>' +
        '<div class="stg-intro-head">' +
          '<span class="stg-intro-kicker">STARGATE EDU · INTRO</span>' +
          '<h2 id="stg-intro-title">스타게이트에듀를 소개합니다</h2>' +
          '<p id="stg-intro-desc">도시 데이터·AI·교육을 10초 영상으로 만나보세요.</p>' +
        '</div>' +
        '<div class="stg-intro-stage">' +
          '<video class="stg-intro-video" playsinline muted loop preload="none" poster="' + POSTER_SRC + '" aria-label="스타게이트에듀 소개 영상"></video>' +
          '<button type="button" class="stg-intro-bigplay" aria-label="영상 재생" hidden>' + ICON_PLAY + '</button>' +
          '<span class="stg-intro-badge">AI 생성 영상</span>' +
        '</div>' +
        '<div class="stg-intro-controls">' +
          '<button type="button" class="stg-intro-play" aria-label="영상 일시정지" aria-pressed="true">' + ICON_PAUSE + '</button>' +
          '<span class="stg-intro-time">0:00 / 0:00</span>' +
          '<input class="stg-intro-seek" type="range" min="0" max="1000" step="1" value="0" aria-label="영상 재생 위치">' +
          '<button type="button" class="stg-intro-sound" aria-label="영상 소리 켜기" aria-pressed="false">' + ICON_SOUND_OFF + '<span>소리 켜기</span></button>' +
          '<button type="button" class="stg-intro-fs" aria-label="영상 전체 화면으로 보기">' + ICON_FS + '</button>' +
        '</div>' +
        '<div class="stg-intro-foot">' +
          '<label class="stg-intro-hide"><input type="checkbox" class="stg-intro-hide-box"> <span>오늘 하루 보지 않기</span></label>' +
          '<button type="button" class="stg-intro-close">닫기</button>' +
        '</div>' +
      '</div>';

    el.video = dlg.querySelector('.stg-intro-video');
    el.stage = dlg.querySelector('.stg-intro-stage');
    el.bigPlay = dlg.querySelector('.stg-intro-bigplay');
    el.play = dlg.querySelector('.stg-intro-play');
    el.time = dlg.querySelector('.stg-intro-time');
    el.seek = dlg.querySelector('.stg-intro-seek');
    el.sound = dlg.querySelector('.stg-intro-sound');
    el.fs = dlg.querySelector('.stg-intro-fs');
    el.hideBox = dlg.querySelector('.stg-intro-hide-box');
    el.close = dlg.querySelector('.stg-intro-close');
    el.x = dlg.querySelector('.stg-intro-x');

    if (!el.stage.requestFullscreen && !el.video.webkitEnterFullscreen) el.fs.hidden = true;

    document.body.appendChild(dlg);

    el.x.addEventListener('click', close);
    el.close.addEventListener('click', close);
    el.play.addEventListener('click', togglePlay);
    el.bigPlay.addEventListener('click', function () { playVideo(); syncPlayButton(); });
    el.video.addEventListener('click', togglePlay);
    el.sound.addEventListener('click', toggleSound);
    el.fs.addEventListener('click', toggleFullscreen);

    el.seek.addEventListener('input', function () {
      var duration = el.video.duration;
      if (!isFinite(duration) || duration <= 0) return;
      el.video.currentTime = (Number(el.seek.value) / 1000) * duration;
      syncProgress();
    });
    el.seek.addEventListener('pointerdown', function () { dragging = true; });
    el.seek.addEventListener('pointerup', function () { dragging = false; });
    el.seek.addEventListener('change', function () { dragging = false; });
    el.seek.addEventListener('blur', function () { dragging = false; });

    el.video.addEventListener('loadedmetadata', syncProgress);
    el.video.addEventListener('durationchange', syncProgress);
    el.video.addEventListener('timeupdate', syncProgress);
    el.video.addEventListener('play', syncPlayButton);
    el.video.addEventListener('pause', syncPlayButton);

    dlg.addEventListener('cancel', function (event) {
      event.preventDefault();
      close();
    });
    dlg.addEventListener('click', function (event) {
      if (event.target === dlg) close();
    });

    syncPlayButton();
    syncSound();
    syncProgress();
    return dlg;
  }

  function open() {
    build();
    if (dlg.open) {
      dlg.focus({ preventScroll: true });
      return;
    }
    previousFocus = document.activeElement;
    fitToViewport();
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    lockScroll(true);

    if (!el.video.getAttribute('src')) {
      el.video.setAttribute('src', VIDEO_SRC);
      el.video.load();
    }
    if (reduceMotion()) {
      el.video.pause();
      syncPlayButton();
    } else {
      playVideo();
    }
    syncPlayButton();
    syncProgress();
    /* 포커스를 팝업 카드에 두어 제목·설명이 바로 읽히고, 키보드 Tab으로 컨트롤에 들어갑니다. */
    dlg.focus({ preventScroll: true });
  }

  function close() {
    if (!dlg || !dlg.open) return;
    try { el.video.pause(); el.video.currentTime = 0; } catch (_) {}
    if (el.hideBox && el.hideBox.checked) saveHiddenUntilTomorrow();
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
    lockScroll(false);
    syncPlayButton();
    syncProgress();
    if (previousFocus && previousFocus !== document.body && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
      previousFocus.focus({ preventScroll: true });
    }
  }

  /* 다른 팝업이 먼저 열려 있으면 닫힐 때까지 기다렸다가 이어서 엽니다. */
  function openAfterOtherDialogs() {
    if (!document.querySelector('dialog[open]')) {
      open();
      return;
    }
    var finished = false;
    var observer = new MutationObserver(function () {
      if (finished || document.querySelector('dialog[open]')) return;
      finished = true;
      observer.disconnect();
      setTimeout(function () { if (!isHidden()) open(); }, 320);
    });
    try {
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    } catch (_) { return; }
    setTimeout(function () { finished = true; observer.disconnect(); }, 120000);
  }

  function bindTriggers() {
    var triggers = document.querySelectorAll('[data-stargate-intro-open]');
    for (var i = 0; i < triggers.length; i++) {
      triggers[i].addEventListener('click', function (event) {
        event.preventDefault();
        open();
      });
    }
  }

  function start() {
    if (isHidden()) return;
    /* '배움 마을' 팝업(0.4초 뒤)보다 먼저 떠서 첫 방문 팝업 자리를 인트로가 갖습니다.
       인트로를 '오늘 하루 보지 않기'로 쉬는 날에는 배움 마을 팝업이 그대로 뜹니다. */
    setTimeout(function () {
      if (isHidden()) return;
      openAfterOtherDialogs();
    }, 250);
  }

  function init() {
    build();
    bindTriggers();
    window.addEventListener('resize', fitToViewport);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && el.video && !el.video.paused) el.video.pause();
    });
    start();
  }

  window.StargateIntroPopup = { open: open, close: close };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
