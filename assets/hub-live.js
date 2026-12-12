/*!
 * 허브 라이브 인덱스 — assets/data/*-catalog.json 을 읽어
 *  · 동적 카운터·섹션 차트·배지 필터를 렌더링하고
 *  · Ctrl/⌘+K 통합 검색과 카드 상세 드로어를 제공합니다.
 * JSON을 못 읽으면 화면의 카드에서 같은 지표를 다시 계산해 표시합니다.
 */
(function () {
  'use strict';

  var panel = document.querySelector('[data-live-panel]');
  if (!panel) return;
  var hub = panel.getAttribute('data-live-panel') || 'strategy';
  var HUB_LABEL = { strategy: '전략', research: '연구', portal: '포털' };
  var CATALOG_URL = function (name) { return '/assets/data/' + name + '-catalog.json'; };
  var badgeFilter = '';

  /* --------------------------------------------------------------- utils */
  var el = function (tag, attrs, html) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (key) {
      if (key === 'class') node.className = attrs[key];
      else if (key === 'text') node.textContent = attrs[key];
      else node.setAttribute(key, attrs[key]);
    });
    if (html != null) node.innerHTML = html;
    return node;
  };

  var esc = function (value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  };

  var fmtNumber = function (value) {
    return Number(value || 0).toLocaleString('ko-KR');
  };

  var fmtKst = function (iso) {
    if (!iso) return '—';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '—';
    try {
      return new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
      }).format(date);
    } catch (_) {
      return date.toISOString().slice(0, 16).replace('T', ' ');
    }
  };

  var countUp = function (node, target) {
    if (!node) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || target < 2) {
      node.textContent = fmtNumber(target);
      return;
    }
    var start = performance.now();
    var duration = 620;
    var step = function (time) {
      var progress = Math.min(1, (time - start) / duration);
      var eased = 1 - Math.pow(1 - progress, 3);
      node.textContent = fmtNumber(Math.round(target * eased));
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  /* ---------------------------------------------------------------- data */
  function normalize(catalog) {
    var cards = (catalog && catalog.cards) || [];
    return cards.map(function (card) {
      return {
        id: card.id,
        index: Number(card.index) || 0,
        href: card.href || '#',
        title: card.title || '',
        summary: card.summary || '',
        badges: card.badges || [],
        tags: card.tags || [],
        action: card.action || '',
        emoji: card.emoji || '•',
        categories: card.categories || [],
        primary: card.primary || '',
        group: card.group || '',
        groupTitle: card.group_title || '',
        lane: card.lane || '',
        hub: hub === 'portal' ? (catalog.hub || 'portal') : hub,
        external: !!card.external
      };
    });
  }

  function domEntries(root) {
    var selector = hub === 'portal' ? 'a.proj' : '[data-card]';
    var nodes = [].slice.call(root.querySelectorAll(selector));
    var seen = {};
    var out = [];
    nodes.forEach(function (node) {
      var href = node.getAttribute('href') || '';
      if (!href || seen[href]) return;
      seen[href] = true;
      var titleNode = node.querySelector(hub === 'portal' ? '.ttl' : 'h3');
      var summaryNode = node.querySelector(hub === 'portal' ? '.sub' : 'p');
      var pills = [].slice.call(node.querySelectorAll(hub === 'portal' ? '.badge' : '.pill')).map(function (p) {
        return p.textContent.trim();
      });
      var tagNode = node.querySelector(hub === 'portal' ? '.tag' : '.project-footer span');
      var actionNode = node.querySelector(hub === 'portal' ? '.go' : '.project-footer b');
      var groupNode = node.closest ? node.closest('[data-card-group]') : null;
      var emojiNode = node.querySelector(hub === 'portal' ? '.emo' : '.visual');
      out.push({
        id: href,
        index: out.length,
        href: href,
        title: (titleNode && titleNode.textContent.trim()) || href,
        summary: (summaryNode && summaryNode.textContent.trim()) || '',
        badges: pills,
        tags: tagNode ? [tagNode.textContent.trim()] : [],
        action: (actionNode && actionNode.textContent.trim()) || '',
        emoji: (emojiNode && emojiNode.textContent.trim().slice(0, 2)) || '•',
        categories: (node.getAttribute('data-category') || '').split(' ').filter(Boolean),
        primary: node.getAttribute('data-primary') || '',
        group: groupNode ? groupNode.id : '',
        groupTitle: groupNode ? ((groupNode.querySelector('strong') || {}).textContent || '').trim() : '',
        lane: groupNode ? (groupNode.getAttribute('data-lane') || '') : '',
        hub: hub,
        external: node.getAttribute('target') === '_blank'
      });
    });
    return out;
  }

  var state = { entries: [], catalogs: {}, byHref: {}, jsonOk: false, generatedAt: '' };

  function mergeEntries(jsonEntries, domList) {
    var byHref = {};
    var merged = jsonEntries.slice();
    jsonEntries.forEach(function (entry) { byHref[entry.href] = entry; });
    domList.forEach(function (entry) {
      if (byHref[entry.href]) {
        var existing = byHref[entry.href];
        if (!existing.group && entry.group) {
          existing.group = entry.group;
          existing.groupTitle = entry.groupTitle;
          existing.lane = entry.lane;
        }
        return;
      }
      byHref[entry.href] = entry;
      merged.push(entry);
    });
    state.byHref = byHref;
    return merged;
  }

  function fetchCatalog(name) {
    return fetch(CATALOG_URL(name), { cache: 'no-cache' }).then(function (response) {
      if (!response.ok) throw new Error('catalog ' + name + ' ' + response.status);
      return response.json();
    });
  }

  function load() {
    var names = hub === 'portal' ? ['portal', 'strategy', 'research'] : [hub];
    return Promise.all(names.map(function (name) {
      return fetchCatalog(name).then(function (catalog) {
        return { name: name, catalog: catalog };
      }).catch(function () { return { name: name, catalog: null }; });
    })).then(function (results) {
      var primary = null;
      results.forEach(function (row) {
        if (!row.catalog) return;
        state.catalogs[row.name] = row.catalog;
        if (row.name === hub) primary = row.catalog;
      });
      state.jsonOk = !!primary;
      state.generatedAt = (primary && primary.generated_at) || '';
      var jsonEntries = primary ? normalize(primary) : [];
      state.entries = mergeEntries(jsonEntries, domEntries(document));
      return state;
    });
  }

  /* ------------------------------------------------------------ rendering */
  function groupRows() {
    var map = {};
    state.entries.forEach(function (entry) {
      var key = entry.group || 'etc';
      if (!map[key]) {
        map[key] = {
          id: key,
          title: entry.groupTitle || (hub === 'portal' ? entry.groupTitle : '기타'),
          lane: entry.lane,
          count: 0
        };
      }
      map[key].count += 1;
    });
    return Object.keys(map).map(function (key) { return map[key]; })
      .sort(function (a, b) { return b.count - a.count; });
  }

  /* 기간·숫자만 있는 배지는 필터 칩에서 뺀다(검색에는 그대로 쓴다). */
  function meaningfulBadge(badge) {
    if (!badge || badge.length > 24) return false;
    if (/\d{4}/.test(badge)) return false;
    if (/^\d/.test(badge)) return false;
    if (/[–~]/.test(badge)) return false;
    return true;
  }

  function badgeRows() {
    var map = {};
    state.entries.forEach(function (entry) {
      entry.badges.forEach(function (badge) {
        if (!meaningfulBadge(badge)) return;
        map[badge] = (map[badge] || 0) + 1;
      });
    });
    var rows = Object.keys(map).map(function (key) { return { name: key, count: map[key] }; })
      .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name, 'ko'); });
    /* 한 번만 쓰인 배지는 칩을 어지럽히므로, 여러 카드가 공유하는 배지를 우선한다. */
    var shared = rows.filter(function (row) { return row.count > 1; });
    return shared.length >= 4 ? shared : rows;
  }

  var stats = {};
  function render() {
    var groups = groupRows();
    var badges = badgeRows();
    panel.hidden = false;
    panel.innerHTML = [
      '<div class="live-head">',
      '  <div>',
      '    <p class="live-eyebrow">LIVE INDEX · JSON</p>',
      '    <h2 id="live-panel-title">' + esc(HUB_LABEL[hub] || '') + ' 카탈로그 현황</h2>',
      '    <p class="live-sub">카드 데이터를 JSON에서 읽어 지표·차트·검색을 실시간으로 그립니다.</p>',
      '  </div>',
      '  <button class="live-open" type="button" data-live-open>통합 검색 <kbd>Ctrl</kbd><kbd>K</kbd></button>',
      '</div>',
      '<div class="live-stats">',
      '  <div class="live-stat"><span>카드</span><strong data-live-total>0</strong></div>',
      '  <div class="live-stat"><span>섹션</span><strong data-live-groups>0</strong></div>',
      '  <div class="live-stat"><span>배지 종류</span><strong data-live-badges>0</strong></div>',
      '  <div class="live-stat"><span>카탈로그 갱신</span><strong class="is-text" data-live-updated>—</strong></div>',
      '</div>',
      '<div class="live-bars" data-live-bars role="group" aria-label="섹션별 카드 수"></div>',
      '<div class="live-chips" data-live-badge-chips role="group" aria-label="배지 필터"></div>',
      '<footer class="live-foot"><span data-live-foot></span><a href="' + CATALOG_URL(hub) + '" target="_blank" rel="noopener">카탈로그 JSON 보기 ↗</a></footer>'
    ].join('');

    stats.total = panel.querySelector('[data-live-total]');
    stats.groups = panel.querySelector('[data-live-groups]');
    stats.badges = panel.querySelector('[data-live-badges]');
    stats.updated = panel.querySelector('[data-live-updated]');
    countUp(stats.total, state.entries.length);
    countUp(stats.groups, groups.length);
    countUp(stats.badges, badges.length);
    stats.updated.textContent = state.jsonOk ? fmtKst(state.generatedAt) : '화면 기준';

    var bars = panel.querySelector('[data-live-bars]');
    var max = groups.reduce(function (peak, row) { return Math.max(peak, row.count); }, 1);
    groups.slice(0, 18).forEach(function (row) {
      var button = el('button', {
        class: 'live-bar', type: 'button', 'data-group-jump': row.id,
        'aria-label': row.title + ' ' + row.count + '개 보기'
      });
      button.innerHTML = [
        '<span class="live-bar-label">' + esc(row.title || row.id) + '</span>',
        '<span class="live-bar-track"><span class="live-bar-fill" style="--w:' +
          Math.max(6, Math.round((row.count / max) * 100)) + '%"></span></span>',
        '<span class="live-bar-count">' + row.count + '</span>'
      ].join('');
      bars.appendChild(button);
    });

    var chips = panel.querySelector('[data-live-badge-chips]');
    badges.slice(0, 10).forEach(function (row) {
      var chip = el('button', {
        class: 'live-chip', type: 'button', 'data-badge': row.name,
        'aria-pressed': String(badgeFilter === row.name)
      });
      chip.innerHTML = esc(row.name) + '<small>' + row.count + '</small>';
      chips.appendChild(chip);
    });

    panel.querySelector('[data-live-foot]').textContent = state.jsonOk
      ? state.entries.length + '개 카드 · ' + groups.length + '개 섹션 · JSON 카탈로그에서 집계'
      : 'JSON 카탈로그를 불러오지 못해 화면의 카드에서 집계했습니다.';

    panel.querySelector('[data-live-open]').addEventListener('click', function () { openPalette(); });
    bars.addEventListener('click', function (event) {
      var button = event.target.closest('[data-group-jump]');
      if (!button) return;
      jumpToGroup(button.getAttribute('data-group-jump'));
    });
    chips.addEventListener('click', function (event) {
      var chip = event.target.closest('[data-badge]');
      if (!chip) return;
      openPalette(chip.getAttribute('data-badge'));
    });

    panel.setAttribute('data-ready', 'true');
    document.dispatchEvent(new CustomEvent('stargate:live', { detail: { entries: state.entries } }));
  }

  function clearFilters() {
    var all = document.querySelector('[data-filter="all"]');
    if (all) all.click();
    var input = document.querySelector('[data-search]');
    if (input && input.value) {
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function jumpToGroup(id) {
    if (!id || id === 'etc') return;
    if (hub === 'portal') {
      var label = (groupRows().filter(function (row) { return row.id === id; })[0] || {}).title || id;
      var button = [].slice.call(document.querySelectorAll('[data-project-category]'))
        .filter(function (node) { return node.getAttribute('data-project-category') === label; })[0];
      if (button) button.click();
      var grid = document.getElementById('projects-grid');
      if (grid) grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    clearFilters();
    var target = document.getElementById(id);
    if (!target) return;
    if (target.tagName === 'DETAILS') target.open = true;
    var parent = target.parentElement;
    while (parent) {
      if (parent.tagName === 'DETAILS') parent.open = true;
      parent = parent.parentElement;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    var summary = target.querySelector('summary');
    if (summary) summary.focus({ preventScroll: true });
  }

  /* --------------------------------------------------------------- search */
  var palette = null;
  var drawer = null;
  var activeIndex = 0;
  var results = [];

  function score(entry, query) {
    if (!query) return 1;
    var q = query.toLowerCase();
    var hay = [entry.title, entry.summary, entry.categories.join(' '), entry.tags.join(' '),
      entry.groupTitle, entry.badges.join(' ')].join(' ').toLowerCase();
    if (!hay.includes(q)) return 0;
    var title = entry.title.toLowerCase();
    if (title === q) return 100;
    if (title.startsWith(q)) return 80;
    if (title.includes(q)) return 60;
    if (entry.badges.join(' ').toLowerCase().includes(q)) return 40;
    if (entry.categories.join(' ').toLowerCase().includes(q)) return 30;
    return 20;
  }

  function searchPool() {
    if (hub !== 'portal') return state.entries;
    var pool = [];
    Object.keys(state.catalogs).forEach(function (name) {
      var catalog = state.catalogs[name];
      if (!catalog) return;
      pool = pool.concat(normalize(catalog));
    });
    if (!pool.length) pool = state.entries;
    return pool;
  }

  function buildPalette() {
    var node = el('div', { class: 'live-cmdk', 'data-live-cmdk': '', hidden: '' });
    node.innerHTML = [
      '<div class="live-cmdk-backdrop" data-live-close></div>',
      '<div class="live-cmdk-box" role="dialog" aria-modal="true" aria-labelledby="live-cmdk-label">',
      '  <div class="live-cmdk-head">',
      '    <span id="live-cmdk-label" class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">통합 검색</span>',
      '    <input type="search" data-live-input autocomplete="off" spellcheck="false" placeholder="' +
        (hub === 'portal' ? '전체 프로젝트 검색 — 제목·요약·배지·키워드' : '제목·요약·배지·키워드로 검색') + '">',
      '    <button class="live-cmdk-close" type="button" data-live-close>Esc</button>',
      '  </div>',
      '  <div class="live-cmdk-chips" data-live-chip-row role="group" aria-label="배지 필터"></div>',
      '  <ul class="live-cmdk-list" data-live-results role="listbox" aria-label="검색 결과"></ul>',
      '  <p class="live-cmdk-empty" data-live-empty hidden>조건에 맞는 카드가 없습니다. 다른 키워드를 입력해 보세요.</p>',
      '  <footer class="live-cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 이동</span><span><kbd>Enter</kbd> 상세 보기</span><span><kbd>Esc</kbd> 닫기</span></footer>',
      '</div>'
    ].join('');
    document.body.appendChild(node);
    return node;
  }

  function buildDrawer() {
    var node = el('div', { class: 'live-drawer', 'data-live-drawer': '', hidden: '' });
    node.innerHTML = [
      '<div class="live-drawer-back" data-live-close></div>',
      '<aside class="live-drawer-card" role="dialog" aria-modal="true" aria-labelledby="live-drawer-title">',
      '  <button class="live-drawer-x" type="button" data-live-close aria-label="상세 닫기">×</button>',
      '  <div class="live-drawer-emoji" data-live-emoji aria-hidden="true">•</div>',
      '  <p class="live-drawer-eyebrow" data-live-eyebrow></p>',
      '  <h2 id="live-drawer-title" data-live-title></h2>',
      '  <div class="live-drawer-badges" data-live-drawer-badges></div>',
      '  <p class="live-drawer-summary" data-live-summary></p>',
      '  <dl class="live-drawer-meta" data-live-meta></dl>',
      '  <div class="live-drawer-actions">',
      '    <a class="live-btn primary" data-live-page href="#">페이지 열기 →</a>',
      '    <button class="live-btn" type="button" data-live-copy>링크 복사</button>',
      '  </div>',
      '</aside>'
    ].join('');
    document.body.appendChild(node);
    return node;
  }

  function badgeChips(container, onPick) {
    var badges = badgeRows().slice(0, 12);
    container.innerHTML = '';
    if (!badges.length) return;
    var all = el('button', {
      class: 'live-chip', type: 'button', 'data-palette-badge': '',
      'aria-pressed': String(!badgeFilter)
    }, '전체');
    container.appendChild(all);
    badges.forEach(function (row) {
      var chip = el('button', {
        class: 'live-chip', type: 'button', 'data-palette-badge': row.name,
        'aria-pressed': String(badgeFilter === row.name)
      });
      chip.innerHTML = esc(row.name) + '<small>' + row.count + '</small>';
      container.appendChild(chip);
    });
    container.onclick = function (event) {
      var chip = event.target.closest('[data-palette-badge]');
      if (!chip) return;
      onPick(chip.getAttribute('data-palette-badge') || '');
    };
  }

  function currentQuery() {
    var input = palette && palette.querySelector('[data-live-input]');
    return input ? input.value.trim() : '';
  }

  function renderResults() {
    var query = currentQuery();
    var pool = searchPool();
    results = pool
      .map(function (entry) { return { entry: entry, score: score(entry, query) }; })
      .filter(function (row) {
        if (!row.score) return false;
        if (badgeFilter && row.entry.badges.indexOf(badgeFilter) === -1) return false;
        return true;
      })
      .sort(function (a, b) {
        return b.score - a.score || (a.entry.index || 0) - (b.entry.index || 0);
      })
      .slice(0, 40)
      .map(function (row) { return row.entry; });

    if (activeIndex >= results.length) activeIndex = 0;
    var list = palette.querySelector('[data-live-results]');
    list.innerHTML = '';
    results.forEach(function (entry, index) {
      var item = el('li', { role: 'presentation' });
      var button = el('button', {
        class: 'live-result', type: 'button', role: 'option',
        'aria-selected': String(index === activeIndex), 'data-result-index': String(index)
      });
      button.innerHTML = [
        '<span class="live-result-emoji" aria-hidden="true">' + esc(entry.emoji || '•') + '</span>',
        '<span><span class="live-result-title">' + esc(entry.title) + '</span>',
        '<span class="live-result-sub">' + esc(entry.summary || entry.tags.join(' · ')) + '</span></span>',
        '<span class="live-result-meta">' + esc(entry.groupTitle || (hub === 'portal' ? entry.hub : '')) + '</span>'
      ].join('');
      item.appendChild(button);
      list.appendChild(item);
    });
    palette.querySelector('[data-live-empty]').hidden = results.length > 0;
    var selected = list.querySelector('[aria-selected="true"]');
    if (selected) {
      /* 목록만 스크롤한다(모달 전체가 움직여 배지 줄이 가려지지 않도록). */
      var top = selected.offsetTop;
      var bottom = top + selected.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
  }

  function openPalette(badge) {
    if (!palette) {
      palette = buildPalette();
      palette.addEventListener('click', function (event) {
        if (event.target.closest('[data-live-close]')) { closePalette(); return; }
        var result = event.target.closest('[data-result-index]');
        if (result) {
          var entry = results[Number(result.getAttribute('data-result-index'))];
          if (entry) openDrawer(entry);
        }
      });
      palette.querySelector('[data-live-input]').addEventListener('input', function () {
        activeIndex = 0;
        renderResults();
      });
      palette.querySelector('[data-live-input]').addEventListener('keydown', function (event) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          activeIndex = Math.min(results.length - 1, activeIndex + 1);
          renderResults();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          activeIndex = Math.max(0, activeIndex - 1);
          renderResults();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (results[activeIndex]) openDrawer(results[activeIndex]);
        }
      });
    }
    badgeFilter = badge || '';
    palette.hidden = false;
    document.body.style.overflow = 'hidden';
    var refreshChips;
    var onPick = function (name) {
      badgeFilter = name;
      activeIndex = 0;
      if (refreshChips) refreshChips();
      renderResults();
    };
    refreshChips = function () {
      badgeChips(palette.querySelector('[data-live-chip-row]'), onPick);
    };
    refreshChips();
    var input = palette.querySelector('[data-live-input]');
    input.value = '';
    renderResults();
    setTimeout(function () { input.focus(); }, 30);
  }

  function closePalette() {
    if (!palette || palette.hidden) return;
    palette.hidden = true;
    if (!drawer || drawer.hidden) document.body.style.overflow = '';
  }

  var lastFocus = null;
  function openDrawer(entry) {
    if (!entry) return;
    if (!drawer) drawer = buildDrawer();
    lastFocus = document.activeElement;
    drawer.querySelector('[data-live-emoji]').textContent = entry.emoji || '•';
    drawer.querySelector('[data-live-eyebrow]').textContent =
      [entry.groupTitle, entry.lane ? entry.lane : '', entry.hub !== hub && hub === 'portal' ? HUB_LABEL[entry.hub] || entry.hub : '']
        .filter(Boolean).join(' · ') || 'STARGATE';
    drawer.querySelector('[data-live-title]').textContent = entry.title;
    var badgeWrap = drawer.querySelector('[data-live-drawer-badges]');
    badgeWrap.innerHTML = '';
    entry.badges.forEach(function (badge) {
      var span = el('span', { class: 'live-drawer-badge' }, esc(badge));
      badgeWrap.appendChild(span);
    });
    drawer.querySelector('[data-live-summary]').textContent = entry.summary || '설명이 등록되지 않았습니다.';
    var meta = drawer.querySelector('[data-live-meta]');
    var rows = [];
    if (entry.tags.filter(Boolean).length) rows.push(['요약 정보', entry.tags.join(' · ')]);
    if (entry.categories.filter(Boolean).length) rows.push(['키워드', entry.categories.join(' · ')]);
    if (entry.action) rows.push(['카드 동작', entry.action]);
    rows.push(['주소', entry.href]);
    meta.innerHTML = rows.map(function (row) {
      return '<dt>' + esc(row[0]) + '</dt><dd>' + esc(row[1]) + '</dd>';
    }).join('');

    var pageLink = drawer.querySelector('[data-live-page]');
    pageLink.setAttribute('href', entry.href);
    if (entry.external) {
      pageLink.setAttribute('target', '_blank');
      pageLink.setAttribute('rel', 'noopener');
      pageLink.textContent = '새 창에서 열기 ↗';
    } else {
      pageLink.removeAttribute('target');
      pageLink.removeAttribute('rel');
      pageLink.textContent = '페이지 열기 →';
    }
    var copy = drawer.querySelector('[data-live-copy]');
    copy.textContent = '링크 복사';
    copy.onclick = function () {
      var absolute = new URL(entry.href, location.origin).href;
      var done = function () {
        copy.textContent = '복사됨 ✓';
        setTimeout(function () { copy.textContent = '링크 복사'; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(absolute).then(done, done);
      } else {
        done();
      }
    };
    drawer.hidden = false;
    document.body.style.overflow = 'hidden';
    var closeBtn = drawer.querySelector('.live-drawer-x');
    if (closeBtn) closeBtn.focus({ preventScroll: true });
    document.dispatchEvent(new CustomEvent('stargate:cardopen', { detail: { entry: entry } }));
  }

  function closeDrawer(restore) {
    if (!drawer || drawer.hidden) return;
    drawer.hidden = true;
    if (!palette || palette.hidden) document.body.style.overflow = '';
    if (restore !== false && lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
  }

  /* --------- 카드에 '자세히' 빠른 보기 버튼 (허브 페이지만) --------- */
  function addQuickView() {
    if (hub === 'portal') return;
    var nodes = [].slice.call(document.querySelectorAll('[data-card]'));
    nodes.forEach(function (card) {
      var footer = card.querySelector('.project-footer');
      if (!footer || footer.querySelector('.live-qv')) return;
      var chip = el('span', {
        class: 'live-qv', role: 'button', tabindex: '0',
        'aria-label': '카드 상세 보기', 'data-analytics-ignore': ''
      }, '자세히');
      chip.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        var href = card.getAttribute('href') || '';
        var entry = state.byHref[href];
        if (!entry) {
          entry = { href: href, title: (card.querySelector('h3') || {}).textContent || href,
            summary: (card.querySelector('p') || {}).textContent || '', badges: [], tags: [], emoji: '•',
            categories: [], groupTitle: '', lane: '', hub: hub, action: '' };
        }
        openDrawer(entry);
      });
      chip.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          chip.click();
        }
      });
      footer.appendChild(chip);
    });
  }

  /* --------------------------------------------------------------- wiring */
  document.addEventListener('keydown', function (event) {
    var target = event.target;
    var typing = target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
    if ((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      openPalette();
      return;
    }
    if (event.key === '/' && !typing) {
      event.preventDefault();
      openPalette();
      return;
    }
    if (event.key === 'Escape') {
      if (drawer && !drawer.hidden) { closeDrawer(); return; }
      if (palette && !palette.hidden) closePalette();
    }
  });

  load().then(function () {
    render();
    addQuickView();
  }).catch(function () {
    state.entries = domEntries(document);
    render();
    addQuickView();
  });
})();
