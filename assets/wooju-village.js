/* 홈페이지 '우주인 마을' 팝업. ?popup=village 로 바로 열 수 있습니다.
   닫으면 이번 브라우저 세션에는 다시 뜨지 않고, '오늘 하루 보지 않기'는 다음 날 0시까지 숨깁니다. */
(function () {
  'use strict';

  var dialog = document.getElementById('wooju-village');
  if (!dialog || typeof dialog.showModal !== 'function') return;

  var SESSION_KEY = 'stargate-wooju-village-seen-v1';
  var TODAY_KEY = 'stargate-wooju-village-hide-until';
  var params = new URLSearchParams(location.search);
  var force = params.get('popup') === 'village' || params.get('village') === '1';

  function read(storageName, key) {
    try { return window[storageName].getItem(key); } catch (error) { return null; }
  }
  function write(storageName, key, value) {
    try { window[storageName].setItem(key, value); } catch (error) { /* 저장소를 막은 브라우저는 그냥 넘어갑니다. */ }
  }
  function hiddenToday() {
    return Number(read('localStorage', TODAY_KEY) || 0) > Date.now();
  }

  function open() {
    if (dialog.open) return;
    dialog.showModal();
    var title = document.getElementById('wooju-village-title');
    if (title) title.focus({ preventScroll: true });
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  dialog.addEventListener('close', function () {
    write('sessionStorage', SESSION_KEY, '1');
  });
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) close();
  });
  dialog.querySelectorAll('[data-village-close]').forEach(function (button) {
    button.addEventListener('click', close);
  });
  dialog.querySelectorAll('[data-village-today]').forEach(function (button) {
    button.addEventListener('click', function () {
      var next = new Date();
      next.setHours(24, 0, 0, 0);
      write('localStorage', TODAY_KEY, String(next.getTime()));
      close();
    });
  });

  window.StargateVillage = { open: open, close: close };

  if (!force && (hiddenToday() || read('sessionStorage', SESSION_KEY))) return;
  open();
})();
