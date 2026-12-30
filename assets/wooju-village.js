/* 홈페이지 '우주인 마을' 소식 팝업.
   누적 방문객 2,000명 돌파와 격언 대시보드 업데이트 소식을 매 방문마다 보여 줍니다.
   닫아도 다음 방문에 다시 열리고, 플로팅 버튼(우주인 마을 → 우주인 마을 열기)으로 언제든 다시 열 수 있습니다. */
(function () {
  'use strict';

  var dialog = document.getElementById('wooju-village');
  if (!dialog || typeof dialog.showModal !== 'function') return;

  var VISIT_SUMMARY_URL = 'https://stargate.stargate8225.workers.dev/api/analytics/get_site_visit_summary';

  function open() {
    if (dialog.open) return;
    dialog.showModal();
    var title = document.getElementById('wooju-village-title');
    if (title) title.focus({ preventScroll: true });
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) close();
  });
  dialog.querySelectorAll('[data-village-close]').forEach(function (button) {
    button.addEventListener('click', close);
  });

  function loadVisitorTotal() {
    if (typeof fetch !== 'function') return;
    var target = dialog.querySelector('[data-village-visitors]');
    if (!target) return;
    fetch(VISIT_SUMMARY_URL, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_days: 30 })
    }).then(function (response) {
      if (!response.ok) throw new Error('VISIT_HTTP');
      return response.json();
    }).then(function (data) {
      if (!data || data.source !== 'cloudflare' || !Number.isFinite(data.total)) return;
      target.textContent = data.total.toLocaleString('ko-KR') + '명';
    }).catch(function () { /* 조회에 실패하면 화면에 적힌 실측값을 그대로 둡니다. */ });
  }

  window.StargateVillage = { open: open, close: close };

  loadVisitorTotal();
  open();
})();
