const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const script = fs.readFileSync(path.join(root, 'assets', 'wooju-village.js'), 'utf8');
const invite = fs.readFileSync(path.join(root, 'pickle-invite', 'index.html'), 'utf8');

const CODES = {
  우주인1: 'VTLHPHV3JT5S',
  우주인2: '6B6KHXZWTCLY',
  우주인3: 'F3R5JJGKH8Q6',
  우주인4: 'J4824HFYN7NP',
  우주인5: 'PWPQGDNR2VFW',
};

test('homepage wooju village dialog shows the illustrated classroom and contact controls', () => {
  const dialog = /<dialog id="wooju-village"[\s\S]*?<\/dialog>/.exec(html);
  assert.ok(dialog, 'wooju village dialog expected');
  assert.match(dialog[0], /<h2[^>]*>우주인 마을<\/h2>/);
  assert.match(dialog[0], /<img\b[^>]*src="\/assets\/wooju-village\.webp"[^>]*alt="[^"]+"/);
  assert.ok(fs.statSync(path.join(root, 'assets', 'wooju-village.webp')).size > 0);
  assert.doesNotMatch(dialog[0], /data-copy=/);
  assert.match(dialog[0], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"[^>]*>1:1 문의</);
  assert.match(dialog[0], /href="https:\/\/stargateedu\.co\.kr\/callback\/\?from=home"[^>]*>전화상담</);
  assert.match(dialog[0], /data-village-today/);
  assert.match(dialog[0], /data-village-close/);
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

function environment({ search = '', storage = {}, session = {} } = {}) {
  const dialogListeners = {};
  const makeButton = () => {
    const button = {
      listeners: {},
      addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); },
      click() { (this.listeners.click || []).forEach(listener => listener()); },
    };
    return button;
  };
  const closeButtons = [makeButton()];
  const todayButtons = [makeButton()];
  const dialog = {
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; (dialogListeners.close || []).forEach(listener => listener()); },
    addEventListener(name, listener) { (dialogListeners[name] ||= []).push(listener); },
    querySelectorAll(selector) {
      if (selector === '[data-village-close]') return closeButtons;
      if (selector === '[data-village-today]') return todayButtons;
      return [];
    },
  };
  const title = { focused: false, focus() { this.focused = true; } };
  const asStorage = map => ({
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  });
  const localMap = new Map(Object.entries(storage));
  const sessionMap = new Map(Object.entries(session));
  const context = {
    Date, Number, String, URLSearchParams,
    location: { search },
    localStorage: asStorage(localMap),
    sessionStorage: asStorage(sessionMap),
    document: {
      getElementById: id => (id === 'wooju-village' ? dialog : id === 'wooju-village-title' ? title : null),
    },
  };
  context.window = context;
  return { context, dialog, title, closeButtons, todayButtons, dialogListeners, localMap, sessionMap };
}

test('wooju village popup opens once per session and supports today hide', () => {
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'wooju-village.js' }));

  const first = environment();
  vm.runInNewContext(script, first.context);
  assert.equal(first.dialog.open, true);
  assert.equal(first.title.focused, true);
  assert.equal(typeof first.context.StargateVillage.open, 'function');

  first.closeButtons[0].click();
  assert.equal(first.dialog.open, false);
  assert.equal(first.sessionMap.get('stargate-wooju-village-seen-v1'), '1');

  const again = environment({ session: { 'stargate-wooju-village-seen-v1': '1' } });
  vm.runInNewContext(script, again.context);
  assert.equal(again.dialog.open, false);

  const forced = environment({ search: '?popup=village', session: { 'stargate-wooju-village-seen-v1': '1' } });
  vm.runInNewContext(script, forced.context);
  assert.equal(forced.dialog.open, true);

  const today = environment();
  vm.runInNewContext(script, today.context);
  today.todayButtons[0].click();
  assert.equal(today.dialog.open, false);
  assert.ok(Number(today.localMap.get('stargate-wooju-village-hide-until')) > Date.now());

  const hidden = environment({ storage: { 'stargate-wooju-village-hide-until': String(Date.now() + 3600000) } });
  vm.runInNewContext(script, hidden.context);
  assert.equal(hidden.dialog.open, false);

  const reopened = environment();
  vm.runInNewContext(script, reopened.context);
  reopened.closeButtons[0].click();
  reopened.context.StargateVillage.open();
  assert.equal(reopened.dialog.open, true);
  reopened.dialogListeners.click[0]({ target: reopened.dialog });
  assert.equal(reopened.dialog.open, false);
});
