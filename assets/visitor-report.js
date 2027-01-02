(() => {
  'use strict';
  const today = document.getElementById('report-today');
  const total = document.getElementById('report-total');
  const status = document.getElementById('report-status');
  const summary = document.getElementById('visitor-summary-link');
  if (!today || !total) return;

  const endpoint = (location.origin === 'https://stargate.stargate8225.workers.dev' ? '' : 'https://stargate.stargate8225.workers.dev') + '/api/analytics/get_site_visit_summary';
  const timeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' });
  let loading = false;
  let lastChecked = 0;

  function showStatus(message) {
    if (status) status.textContent = message;
    if (summary) summary.title = message;
  }

  async function load() {
    if (loading) return;
    loading = true;
    if (!lastChecked) showStatus('방문 통계를 확인하고 있습니다.');
    try {
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_days: 30 }),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error('VISIT_HTTP');
      const data = await response.json();
      if (data.source !== 'cloudflare' || !Number.isFinite(data.today) || !Number.isFinite(data.total)) throw new Error('VISIT_INVALID');
      today.textContent = data.today.toLocaleString('ko-KR');
      total.textContent = data.total.toLocaleString('ko-KR');
      lastChecked = Date.now();
      showStatus('공개 집계 · ' + timeFormat.format(lastChecked) + ' 한국시간 확인');
    } catch (_) {
      today.textContent = '—';
      total.textContent = '—';
      lastChecked = 0;
      showStatus('방문 통계 연결에 실패했습니다. 자동으로 다시 확인합니다.');
    } finally {
      loading = false;
    }
  }

  function refreshWhenVisible() {
    if (document.visibilityState === 'visible') load();
  }

  document.getElementById('refresh')?.addEventListener('click', load);
  document.addEventListener('visibilitychange', refreshWhenVisible);
  window.addEventListener('pageshow', refreshWhenVisible);
  window.setInterval(refreshWhenVisible, 60000);
  load();
})();
