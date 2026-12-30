const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const script = fs.readFileSync(path.join(root, 'assets', 'wooju-village.js'), 'utf8');
const invite = fs.readFileSync(path.join(root, 'pickle-invite', 'index.html'), 'utf8');
const maximBoard = fs.readFileSync(path.join(root, 'strategy', 'maxim-board', 'index.html'), 'utf8');

const CODES = {
  우주인1: 'VTLHPHV3JT5S',
  우주인2: '6B6KHXZWTCLY',
  우주인3: 'F3R5JJGKH8Q6',
  우주인4: 'J4824HFYN7NP',
  우주인5: 'PWPQGDNR2VFW',
};

test('homepage wooju village popup shows the 2,000 visitor milestone and maxim board update', () => {
  const dialog = /<dialog id="wooju-village"[\s\S]*?<\/dialog>/.exec(html);
  assert.ok(dialog, 'wooju village dialog expected');
  assert.match(dialog[0], /<h2[^>]*>우주인 마을<\/h2>/);
  assert.match(dialog[0], /<img\b[^>]*src="\/assets\/wooju-village\.webp"[^>]*alt="[^"]+"/);
  assert.ok(fs.statSync(path.join(root, 'assets', 'wooju-village.webp')).size > 0);
  assert.doesNotMatch(dialog[0], /data-copy=/);
  assert.match(dialog[0], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"[^>]*>1:1 문의</);
  assert.match(dialog[0], /href="https:\/\/stargateedu\.co\.kr\/callback\/\?from=home"[^>]*>전화상담</);

  // 누적 방문객 2,000명 돌파 소식 — 실측 수치가 들어가고 방문 통계 페이지로 연결됩니다.
  assert.match(dialog[0], /누적 방문객 2,000명 돌파/);
  assert.match(dialog[0], /data-village-visitors>[\d,]+명</);
  assert.match(dialog[0], /href="https:\/\/stargateedu\.co\.kr\/visitors\/"[^>]*>방문자 통계</);

  // 격언 대시보드 업데이트 소식 — 실제 페이지(/strategy/maxim-board/)로 연결되고 문구가 페이지 내용과 맞습니다.
  assert.match(dialog[0], /격언 대시보드 업데이트/);
  assert.match(dialog[0], /href="https:\/\/stargateedu\.co\.kr\/strategy\/maxim-board\/"[^>]*>격언 대시보드 열기/);
  assert.match(maximBoard, /<title>격언 대시보드 \| STARGATE<\/title>/);
  assert.match(maximBoard, /data-filter="전략"/);
  assert.match(maximBoard, /평화를 원하거든 전쟁을 준비하라/);

  // 지속 표시: '오늘 하루 보지 않기'로 숨기지 않고 닫기만 둡니다.
  assert.match(dialog[0], /data-village-close/);
  assert.doesNotMatch(dialog[0], /data-village-today/);
  assert.doesNotMatch(dialog[0], /오늘 하루 보지 않기/);
});

test('homepage Pickle invite section lists all five verified invite codes', () => {
  const section = /<article class="invite" aria-labelledby="invite-pickle-title">[\s\S]*?<\/article>/.exec(html);
  assert.ok(section, 'Pickle invite section expected');
  const rows = section[0].match(/<li class="invite-row">[\s\S]*?<\/li>/g) || [];
  assert.equal(rows.length, 5);
  for (const [name, code] of Object.entries(CODES)) {
    assert.ok(invite.includes(code), `${name} code expected in /pickle-invite/`);
    const row = rows.find(item => item.includes('>' + name + '<'));
    assert.ok(row, `${name} row`);
    assert.ok(row.includes('data-copy="' + code + '"'), `${name} copy button`);
    assert.ok(row.includes('href="https://pickle.com/i/' + code + '"'), `${name} invite link`);
  }
});

test('homepage replaces the visit purpose question popup and floating inquiry label', () => {
  assert.doesNotMatch(html, /id="visit-purpose"/);
  assert.doesNotMatch(html, /assets\/visit-purpose\.js/);
  assert.match(html, /<script src="\/assets\/wooju-village\.js\?v=[^"]+" defer><\/script>/);
  assert.match(html, /id="quick-fab-button"[^>]*>우주인 마을<\/button>/);
  const fab = /<div class="quick-fab-menu"[\s\S]*?<\/div>/.exec(html);
  assert.ok(fab, 'floating menu expected');
  assert.match(fab[0], /data-fab-action="village"[\s\S]*우주인 마을 열기/);
  assert.match(fab[0], /href="#customer-care"[^>]*data-fab-action="form"[\s\S]*빠른 문의 남기기/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"[\s\S]*1:1 문의 게시판/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/callback\/\?from=home"[\s\S]*대표와의 전화상담/);
});

function environment({ fetchImpl } = {}) {
  const dialogListeners = {};
  const makeButton = () => {
    const button = {
      listeners: {},
      addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); },
      click() { (this.listeners.click || []).forEach(listener => listener()); },
    };
    return button;
  };
  const closeButtons = [makeButton(), makeButton()];
  const visitors = { textContent: '2,154명' };
  let showModalCalls = 0;
  const dialog = {
    open: false,
    showModal() { showModalCalls += 1; this.open = true; },
    close() { this.open = false; (dialogListeners.close || []).forEach(listener => listener()); },
    addEventListener(name, listener) { (dialogListeners[name] ||= []).push(listener); },
    querySelector(selector) {
      return selector === '[data-village-visitors]' ? visitors : null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-village-close]') return closeButtons;
      return [];
    },
  };
  const title = { focused: false, focus() { this.focused = true; } };
  const context = {
    Date, Number, String, URLSearchParams,
    location: { search: '' },
    document: {
      getElementById: id => (id === 'wooju-village' ? dialog : id === 'wooju-village-title' ? title : null),
    },
  };
  if (fetchImpl) context.fetch = fetchImpl;
  context.window = context;
  return { context, dialog, title, closeButtons, visitors, dialogListeners, showModalCalls: () => showModalCalls };
}

test('wooju village popup opens on every visit and closing does not hide it for long', () => {
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'wooju-village.js' }));
  assert.doesNotMatch(script, /localStorage|sessionStorage/);

  const first = environment();
  vm.runInNewContext(script, first.context);
  assert.equal(first.dialog.open, true);
  assert.equal(first.title.focused, true);
  assert.equal(typeof first.context.StargateVillage.open, 'function');

  first.closeButtons[0].click();
  assert.equal(first.dialog.open, false);
  first.context.StargateVillage.open();
  assert.equal(first.dialog.open, true);
  assert.equal(first.showModalCalls(), 2);

  // 플로팅 메뉴에서 다시 열어도 이미 열려 있으면 그대로 둡니다.
  first.context.StargateVillage.open();
  assert.equal(first.showModalCalls(), 2);

  first.dialogListeners.click[0]({ target: first.dialog });
  assert.equal(first.dialog.open, false);

  // 닫은 뒤 새 방문(새 실행)에서도 다시 열립니다.
  const again = environment();
  vm.runInNewContext(script, again.context);
  assert.equal(again.dialog.open, true);

  // 닫기 버튼 두 개(상단 X, 하단 닫기) 모두 닫습니다.
  const buttons = environment();
  vm.runInNewContext(script, buttons.context);
  buttons.closeButtons[1].click();
  assert.equal(buttons.dialog.open, false);
});

test('popup refreshes the verified visitor total from the public visitor summary API', async () => {
  let request = null;
  const ok = environment({
    fetchImpl: (url, options) => {
      request = { url, options };
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ source: 'cloudflare', today: 2, total: 2154, historical_included: true }),
      });
    },
  });
  vm.runInNewContext(script, ok.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(String(request.url), /\/api\/analytics\/get_site_visit_summary$/);
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), { p_days: 30 });
  assert.equal(ok.visitors.textContent, '2,154명');

  const failing = environment({ fetchImpl: () => Promise.reject(new Error('offline')) });
  vm.runInNewContext(script, failing.context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(failing.visitors.textContent, '2,154명');
});
