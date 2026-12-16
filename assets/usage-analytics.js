(() => {
  'use strict';

  /* 클릭 수 배지(버튼 우상단 숫자)는 개발자 모드에서만 보입니다.
     ?debug=1 · ?debug=counts · ?debug=all 로 들어왔을 때만 배지를 붙이고,
     일반 방문자에게는 배지 없이 라벨만 기록합니다. */
  const SHOW_CLICK_COUNTS = (() => {
    try {
      const d = (new URLSearchParams(location.search).get('debug') || '').toLowerCase();
      return d === '1' || d === 'counts' || d === 'count' || d === 'all' || d === 'true';
    } catch (_) { return false; }
  })();

  const supabaseUrl = 'https://inftexpcnfinglwlrvsj.supabase.co';
  const publishableKey = 'sb_publishable_-D0A-aWNMTMTHXeL0oqBXg_9Tz0bdvs';
  const cloudflareOrigin = 'https://stargate.stargate8225.workers.dev';
  const cloudflareHosts = new Set(['stargateedu.co.kr', 'www.stargateedu.co.kr', 'www.stargatekorea.net', 'stargate.stargate8225.workers.dev']);
  const cloudflareAnalytics = cloudflareHosts.has(window.location.hostname);
  const rpcBase = cloudflareAnalytics ? `${window.location.origin === cloudflareOrigin ? '' : cloudflareOrigin}/api/analytics/` : `${supabaseUrl}/rest/v1/rpc/`;
  const rpcHeaders = cloudflareAnalytics ? {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  } : {
    apikey: publishableKey,
    Authorization: `Bearer ${publishableKey}`,
    'Content-Type': 'application/json',
  };
  const visitorKey = cloudflareAnalytics ? 'stargateCloudflareVisitorV1:visitorId' : 'stargateVisitorV3:visitorId';
  const sessionKey = cloudflareAnalytics ? 'stargateCloudflareUsageV1:sessionId' : 'stargateUsageV1:sessionId';
  const displaySelector = [
    'button',
    'a.btn',
    'a.button',
    'a.compact-button',
    'a.text-link',
    'a.back',
    'a.chip',
    'a.hub-card',
    'a.proj',
    'a.project',
    'a.company',
    'a.topic',
    'a.switch-link',
    'a.home',
    '.card-actions a',
    '.newsletter a',
  ].join(',');
  const inlineBadgeSelector = [
    'a.chip',
    'a.btn',
    'a.button',
    'a.compact-button',
    'a.text-link',
    'a.back',
    'a.switch-link',
    'a.home',
    'button:not(.proj):not(.hub-card)',
  ].join(',');
  const memory = {};
  const clickCounts = new Map();
  const pageViews = new Map();
  const recent7PageViews = new Map();
  const previous7PageViews = new Map();
  const pageViewRows = [];
  const clicksByPath = new Map();
  const listeners = new Set();
  let lastClick = { key: '', at: 0 };
  let usageReadyResolve;
  const usageReady = new Promise((resolve) => { usageReadyResolve = resolve; });
  const loadState = { views: 'loading', clicks: 'loading' };

  function uuid() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
      const value = Math.floor(Math.random() * 16);
      return (char === 'x' ? value : (value & 3) | 8).toString(16);
    });
  }

  function storedId(storage, key, fallbackKey) {
    try {
      let value = storage.getItem(key);
      if (!value) {
        value = uuid();
        storage.setItem(key, value);
      }
      return value;
    } catch (_) {
      memory[fallbackKey] ||= uuid();
      return memory[fallbackKey];
    }
  }

  function compact(value, limit) {
    return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit) || null;
  }

  function pagePath() {
    return compact(window.location.pathname || '/', 512) || '/';
  }

  function normalizeTarget(value) {
    const target = compact(value, 1024);
    if (!cloudflareAnalytics || !target) return target;
    try {
      const url = new URL(target, window.location.href);
      if (['http:', 'https:'].includes(url.protocol) && !url.port && cloudflareHosts.has(url.hostname)) return url.pathname.slice(0, 1024);
    } catch (_) {}
    return target;
  }

  function targetUrl(element) {
    if (!(element instanceof HTMLAnchorElement)) return null;
    try {
      const url = new URL(element.href, window.location.href);
      if (cloudflareAnalytics && !['http:', 'https:'].includes(url.protocol)) return null;
      const path = url.pathname.slice(0, 1024);
      return normalizeTarget(url.origin === window.location.origin ? path : `${url.origin}${path}`.slice(0, 1024));
    } catch (_) {
      return compact(element.getAttribute('href'), 1024);
    }
  }

  function elementLabel(element) {
    const explicit = element.dataset.analyticsLabel || element.getAttribute('aria-label') || element.title;
    if (explicit) return compact(explicit, 160);

    const heading = element.querySelector?.('h1,h2,h3,.ttl,.nm,.project-title,.hub-kicker');
    if (heading?.textContent) return compact(heading.textContent, 160);

    return compact(element.innerText || element.textContent || element.value, 160);
  }

  function deviceType() {
    if (matchMedia('(max-width: 520px)').matches) return 'mobile';
    if (matchMedia('(max-width: 980px)').matches) return 'tablet';
    return 'desktop';
  }

  function bareLabel(label) {
    return compact(String(label || '').replace(/ · inquiry:(kakao|email)$/u, ''), 160);
  }

  function countKey(label, target) {
    return `${bareLabel(label) || ''}|${normalizeTarget(target) || ''}`;
  }

  function inquiryKind(element) {
    try {
      const href = element?.getAttribute?.('href') || element?.href || '';
      return window.StargateInquiry?.kind(href) || null;
    } catch (_) {
      return null;
    }
  }

  function recordedLabel(label, inquiry) {
    if (!inquiry) return label;
    const base = compact(label, 140) || inquiry;
    return compact(`${base} · inquiry:${inquiry}`, 160);
  }

  function injectCountStyle() {
    if (document.getElementById('stargate-click-count-style')) return;
    const style = document.createElement('style');
    style.id = 'stargate-click-count-style';
    style.textContent = `
      .stargate-analytics-counted{position:relative!important}
      .stargate-click-count{position:absolute;z-index:9;top:4px;right:4px;display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 5px;border:1px solid rgba(255,255,255,.3);border-radius:999px;background:rgba(8,13,24,.82);color:#fff;font:700 9px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:0;box-shadow:0 2px 8px rgba(0,0,0,.24);pointer-events:none;font-variant-numeric:tabular-nums}
      :root[data-theme="light"] .stargate-click-count,:root[data-theme="mono"] .stargate-click-count{border-color:rgba(23,32,51,.2);background:rgba(255,255,255,.92);color:#172033;box-shadow:0 2px 8px rgba(41,61,92,.16)}
      .stargate-click-count.is-inline{position:static;top:auto;right:auto;margin-left:6px;vertical-align:middle;flex:0 0 auto;box-shadow:none}
    `;
    document.head.append(style);
  }

  function countableElements(root = document) {
    const elements = [];
    if (root instanceof Element && root.matches(displaySelector)) elements.push(root);
    if (root.querySelectorAll) elements.push(...root.querySelectorAll(displaySelector));
    return elements;
  }

  function decorateCounts(root = document) {
    countableElements(root).forEach((element) => {
      if (element.matches('[data-analytics-ignore],[data-analytics-count-ignore]')) {
        clearDecoration(element);
        return;
      }
      /* 팝업(dialog) 안의 버튼은 건드리지 않습니다. 예전에는 닫기 X 버튼에
         position:relative!important 와 배지가 붙어 버튼이 화면 밖으로 밀렸습니다. */
      if (element.closest('dialog')) {
        clearDecoration(element);
        return;
      }
      const label = elementLabel(element);
      if (!label) return;
      element.dataset.analyticsLabel = label;
      if (!SHOW_CLICK_COUNTS) {
        clearDecoration(element);
        return;
      }
      const count = usageFor(element);
      if (!count) {
        clearDecoration(element);
        return;
      }
      let badge = element.querySelector(':scope > .stargate-click-count');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'stargate-click-count';
        badge.setAttribute('aria-hidden', 'true');
        element.append(badge);
      }
      // 칩·버튼처럼 작은 요소는 배지를 글자 뒤에 나란히 두어 글자를 가리지 않게 합니다.
      badge.classList.toggle('is-inline', element.matches(inlineBadgeSelector));
      badge.textContent = Number(count).toLocaleString('ko-KR');
      badge.title = `최근 사용 ${Number(count).toLocaleString('ko-KR')}회`;
      element.classList.add('stargate-analytics-counted');
    });
  }

  function clearDecoration(element) {
    element.querySelector(':scope > .stargate-click-count')?.remove();
    element.classList.remove('stargate-analytics-counted');
  }

  function notifyUsage() {
    listeners.forEach((listener) => {
      try { listener(); } catch (_) {}
    });
    document.dispatchEvent(new CustomEvent('stargate-usage-updated'));
  }

  function incrementVisibleCount(element) {
    if (!element.matches(displaySelector)) return;
    const label = element.dataset.analyticsLabel || elementLabel(element);
    const target = targetUrl(element);
    const key = countKey(label, target);
    clickCounts.set(key, (clickCounts.get(key) || 0) + 1);
    addPathCount(clicksByPath, target, 1);
    decorateCounts(element);
    notifyUsage();
  }

  function normalizeUsagePath(value) {
    try {
      const url = new URL(value, window.location.href);
      let path = url.pathname || '/';
      path = path.replace(/index\.html$/i, '');
      if (path === '/') return '/';
      return path.replace(/\/+$/, '') + '/';
    } catch (_) {
      let path = compact(value, 512) || '/';
      path = path.replace(/index\.html$/i, '');
      if (path === '/') return '/';
      return path.replace(/\/+$/, '') + '/';
    }
  }

  function addPathCount(map, value, amount) {
    const path = normalizeUsagePath(value);
    if (!path || path === '/') return;
    const next = (Number(map.get(path)) || 0) + (Number(amount) || 0);
    map.set(path, next);
    map.set(path.replace(/\/$/, ''), next);
  }

  function isPortalProjectPath(url) {
    const host = url.hostname.replace(/^www\./i, '').toLowerCase();
    return host === 'stargateedu.co.kr' || host === location.hostname.replace(/^www\./i, '').toLowerCase();
  }

  function clickCountFor(element) {
    if (!(element instanceof Element)) return 0;
    const label = element.dataset.analyticsLabel || elementLabel(element);
    const target = targetUrl(element);
    return Number(clickCounts.get(countKey(label, target))) || 0;
  }

  function pageViewsFor(element) {
    if (!(element instanceof HTMLAnchorElement)) return 0;
    try {
      const url = new URL(element.href, window.location.href);
      if (!isPortalProjectPath(url)) return 0;
      const path = normalizeUsagePath(url.pathname);
      if (path === '/') return 0;
      return Number(pageViews.get(path) || pageViews.get(path.replace(/\/$/, ''))) || 0;
    } catch (_) {
      return 0;
    }
  }

  function pathClicksFor(element) {
    if (!(element instanceof HTMLAnchorElement)) return 0;
    try {
      const url = new URL(element.href, window.location.href);
      if (!isPortalProjectPath(url)) return 0;
      const path = normalizeUsagePath(url.pathname);
      if (path === '/') return 0;
      return Number(clicksByPath.get(path) || clicksByPath.get(path.replace(/\/$/, ''))) || 0;
    } catch (_) {
      return 0;
    }
  }

  function usageFor(element) {
    return (Number(pageViewsFor(element)) || 0)
      + Math.max(Number(clickCountFor(element)) || 0, Number(pathClicksFor(element)) || 0);
  }

  function trendFor(element) {
    if (!(element instanceof HTMLAnchorElement)) return { current: 0, previous: 0, delta: 0, pct: null, direction: 'flat' };
    try {
      const url = new URL(element.href, window.location.href);
      if (!isPortalProjectPath(url)) return { current: 0, previous: 0, delta: 0, pct: null, direction: 'external' };
      const path = normalizeUsagePath(url.pathname);
      if (path === '/') return { current: 0, previous: 0, delta: 0, pct: null, direction: 'flat' };
      const key = path.replace(/\/$/, '');
      const current = Number(recent7PageViews.get(path) || recent7PageViews.get(key)) || 0;
      const previous = Number(previous7PageViews.get(path) || previous7PageViews.get(key)) || 0;
      const delta = current - previous;
      const pct = previous > 0 ? (delta / previous) * 100 : (current > 0 ? null : 0);
      const direction = delta > 0 ? (previous === 0 ? 'new' : 'up') : delta < 0 ? 'down' : 'flat';
      return { current, previous, delta, pct, direction };
    } catch (_) {
      return { current: 0, previous: 0, delta: 0, pct: null, direction: 'flat' };
    }
  }

  async function loadClickCounts() {
    try {
      const response = await fetch(`${rpcBase}get_site_button_click_counts`, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: rpcHeaders,
        body: JSON.stringify({ p_page_path: pagePath() }),
      });
      if (!response.ok) throw new Error(`CLICK_COUNTS_${response.status}`);
      const rows = await response.json();
      if (!Array.isArray(rows)) throw new Error('CLICK_COUNTS_INVALID');
      const normalizedCounts = new Map();
      rows.forEach((row) => {
        const clicks = Number(row.clicks) || 0;
        const key = countKey(compact(row.element_label, 160), compact(row.target_url, 1024));
        normalizedCounts.set(key, (normalizedCounts.get(key) || 0) + clicks);
        addPathCount(clicksByPath, row.target_url, clicks);
      });
      normalizedCounts.forEach((clicks, key) => clickCounts.set(key, clicks));
      decorateCounts();
      return true;
    } catch (_) { return false; }
  }

  async function fetchUsageStats(days) {
    const response = await fetch(`${rpcBase}${cloudflareAnalytics ? 'get_site_usage_summary' : 'get_site_usage_stats'}`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      headers: rpcHeaders,
      body: JSON.stringify({ p_days: days }),
    });
    if (!response.ok) throw new Error(`USAGE_STATS_${days}_${response.status}`);
    return response.json();
  }

  function pageMap(data) {
    const map = new Map();
    const pages = Array.isArray(data?.pages) ? data.pages : [];
    pages.forEach((row) => {
      const path = normalizeUsagePath(row.page_path);
      const views = Number(row.page_views) || 0;
      const total = (Number(map.get(path)) || 0) + views;
      map.set(path, total);
      if (path !== '/') map.set(path.replace(/\/$/, ''), total);
    });
    return map;
  }
  function pageRows(data) {
    const rows = new Map();
    const pages = Array.isArray(data?.pages) ? data.pages : [];
    pages.forEach((row) => {
      const path = normalizeUsagePath(row.page_path);
      const views = Number(row.page_views) || 0;
      rows.set(path, (Number(rows.get(path)) || 0) + views);
    });
    return [...rows.entries()]
      .map(([page_path, page_views]) => ({ page_path, page_views }))
      .sort((left, right) => right.page_views - left.page_views || left.page_path.localeCompare(right.page_path));
  }

  async function loadPageViews() {
    try {
      const [data30, data7, data14] = await Promise.all([
        fetchUsageStats(30),
        fetchUsageStats(7),
        fetchUsageStats(14),
      ]);
      const map30 = pageMap(data30);
      const map7 = pageMap(data7);
      const map14 = pageMap(data14);
      pageViewRows.splice(0, pageViewRows.length, ...pageRows(data30));

      map30.forEach((views, path) => pageViews.set(path, views));
      map7.forEach((views, path) => recent7PageViews.set(path, views));
      map14.forEach((views14, path) => {
        const recent = Number(map7.get(path)) || 0;
        previous7PageViews.set(path, Math.max(0, Number(views14) - recent));
      });

      const buttons = Array.isArray(data30?.buttons) ? data30.buttons : [];
      buttons.forEach((row) => addPathCount(clicksByPath, row.target_url, row.clicks));
      return { views: true, clicks: Array.isArray(data30?.buttons) };
    } catch (_) { return { views: false, clicks: false }; }
  }

  function record(eventType, detail = {}) {
    const payload = {
      p_event_id: uuid(),
      p_visitor_id: storedId(localStorage, visitorKey, 'visitorId'),
      p_session_id: storedId(sessionStorage, sessionKey, 'sessionId'),
      p_event_type: eventType,
      p_page_path: pagePath(),
      p_page_title: compact(document.title, 240),
      p_element_label: compact(detail.label, 160),
      p_element_kind: compact(detail.kind, 48),
      p_target_url: compact(detail.target, 1024),
      p_device_type: deviceType(),
    };

    fetch(`${rpcBase}record_site_usage_event`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      keepalive: eventType === 'click',
      headers: rpcHeaders,
      body: JSON.stringify(payload),
    }).catch(() => {});
  }

  function clickableFrom(event) {
    if (!(event.target instanceof Element)) return null;
    return event.target.closest('a[href],button,[role="button"],[data-track-click]');
  }

  document.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    const element = clickableFrom(event);
    if (!element || element.matches('[data-analytics-ignore]')) return;

    const label = elementLabel(element);
    const inquiry = inquiryKind(element);
    const target = targetUrl(element);
    const kind = element.tagName.toLowerCase() === 'a' ? 'link' : 'button';
    const key = `${pagePath()}|${kind}|${label || ''}|${target || ''}|${inquiry || ''}`;
    const now = Date.now();
    if (lastClick.key === key && now - lastClick.at < 500) return;
    lastClick = { key, at: now };

    incrementVisibleCount(element);
    record('click', { label: recordedLabel(label, inquiry), kind, target });
  }, true);

  window.StargateUsage = {
    usageFor,
    clickCountFor,
    pageViewsFor,
    pathClicksFor,
    trendFor,
    getPageViewRows(limit = 12) {
      const size = Math.min(50, Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 12));
      return pageViewRows.slice(0, size).map((row) => ({ ...row }));
    },
    whenReady: () => usageReady,
    getLoadState: () => ({ ...loadState }),
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  if (SHOW_CLICK_COUNTS) injectCountStyle();
  decorateCounts();
  new MutationObserver((mutations) => {
    mutations.forEach((mutation) => mutation.addedNodes.forEach((node) => {
      if (node instanceof Element) decorateCounts(node);
    }));
  }).observe(document.body, { childList: true, subtree: true });
  Promise.all([loadClickCounts(), loadPageViews()]).then(([clickCountsOk, stats]) => {
    loadState.views = stats.views ? 'ready' : 'error';
    loadState.clicks = clickCountsOk || stats.clicks ? 'ready' : 'error';
  }).catch(() => {
    loadState.views = 'error';
    loadState.clicks = 'error';
  }).finally(() => {
    usageReadyResolve();
    notifyUsage();
  });
  record('page_view');
})();
