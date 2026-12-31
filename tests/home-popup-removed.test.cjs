const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const quickInquiry = fs.readFileSync(path.join(root, 'assets', 'quick-inquiry.js'), 'utf8');
const invite = fs.readFileSync(path.join(root, 'pickle-invite', 'index.html'), 'utf8');

const CODES = {
  우주인1: 'VTLHPHV3JT5S',
  우주인2: '6B6KHXZWTCLY',
  우주인3: 'F3R5JJGKH8Q6',
  우주인4: 'J4824HFYN7NP',
  우주인5: 'PWPQGDNR2VFW',
};

test('homepage has no auto-opening popup or dialog', () => {
  // 우주인 마을/1~5 팝업은 홈에서 완전히 제거되었습니다 — 마크업, 스크립트, 자산 모두 없습니다.
  assert.doesNotMatch(html, /<dialog\b/i);
  assert.doesNotMatch(html, /wooju-village/);
  assert.doesNotMatch(html, /data-fab-action="village"/);
  assert.doesNotMatch(html, /우주인 마을 열기/);
  assert.doesNotMatch(html, /showModal\s*\(/);
  assert.equal(fs.existsSync(path.join(root, 'assets', 'wooju-village.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'assets', 'wooju-village.webp')), false);

  // 홈이 불러오는 스크립트 중에서도 팝업을 여는 코드가 없어야 합니다.
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(match => match[1]);
  assert.ok(scripts.length > 0, 'home should still load its scripts');
  for (const src of scripts) {
    if (!src.startsWith('/assets/')) continue;
    const file = path.join(root, src.replace(/^\//, '').split('?')[0]);
    const code = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(code, /showModal\s*\(/, `${src} should not open a modal`);
    assert.doesNotMatch(code, /<dialog\b/i, `${src} should not create a dialog`);
  }
});

test('floating button keeps the inquiry channels and the aphorisms link without the village popup', () => {
  assert.match(html, /id="quick-fab"/);
  const fab = /<div class="quick-fab-menu"[\s\S]*?<\/div>/.exec(html);
  assert.ok(fab, 'floating inquiry menu expected');
  assert.match(fab[0], /href="#customer-care"[^>]*data-fab-action="form"[\s\S]*빠른 문의 남기기/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"[\s\S]*1:1 문의 게시판/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/callback\/\?from=home"[\s\S]*대표와의 전화상담/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/consult\/"[\s\S]*카카오톡 상담 신청/);
  assert.doesNotMatch(fab[0], /#wooju-village/);
  assert.equal((fab[0].match(/<a\b/g) || []).length, 4);

  assert.match(html, /<a class="quick-fab-button quick-fab-link" href="\/aphorisms\.html">오늘의 격언<\/a>/);
  assert.match(html, /id="quick-fab-button"[^>]*aria-expanded="false"[^>]*aria-controls="quick-fab-menu"[^>]*>문의 · 상담<\/button>/);
  assert.match(html, /<script src="\/assets\/quick-inquiry\.js\?v=[^"]+" defer><\/script>/);
  assert.doesNotMatch(quickInquiry, /StargateVillage/);
  assert.doesNotMatch(quickInquiry, /data-fab-action'\) === 'village'/);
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
