const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const script = fs.readFileSync(path.join(root, 'assets', 'quick-inquiry.js'), 'utf8');

test('homepage hero and floating button open every inquiry channel', () => {
  const hero = /<div class="hero-actions">([\s\S]*?)<\/div>/.exec(html);
  assert.ok(hero, 'hero actions expected');
  assert.match(hero[1], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"[^>]*>1:1 문의하기 →/);

  assert.match(html, /id="quick-fab"/);
  const fab = /<div class="quick-fab-menu"[\s\S]*?<\/div>/.exec(html);
  assert.ok(fab, 'floating inquiry menu expected');
  assert.match(fab[0], /href="#customer-care"[^>]*data-fab-action="form"[\s\S]*빠른 문의 남기기/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"[\s\S]*1:1 문의 게시판/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/callback\/\?from=home"[\s\S]*대표와의 전화상담/);
  assert.match(fab[0], /href="https:\/\/stargateedu\.co\.kr\/consult\/"[\s\S]*카카오톡 상담 신청/);
  assert.match(html, /<script src="\/assets\/quick-inquiry\.js\?v=[^"]+" defer><\/script>/);
});

test('homepage keeps the eight channel links and adds an inline quick inquiry form', () => {
  const care = /<section class="sec" id="customer-care"[\s\S]*?<\/section>/.exec(html);
  assert.ok(care, 'customer-care section expected');
  const actions = /<ol class="contact-actions">([\s\S]*?)<\/ol>/.exec(care[0]);
  assert.ok(actions, 'channel list expected');
  assert.equal((actions[1].match(/<li><a /g) || []).length, 8);

  const form = /<form id="quick-inquiry-form"[\s\S]*?<\/form>/.exec(care[0]);
  assert.ok(form, 'quick inquiry form expected');
  for (const id of ['qi-type', 'qi-author', 'qi-title', 'qi-contact', 'qi-body', 'qi-secret', 'qi-password', 'qi-consent', 'qi-challenge', 'qi-status', 'qi-submit']) {
    assert.match(form[0], new RegExp(`id="${id}"`), `field ${id}`);
  }
  for (const [name, value] of [['type', '수업/과외'], ['type', '기업/B2B'], ['type', '결제/환불'], ['type', '기술/기타']]) {
    assert.match(form[0], new RegExp(`name="${name}"[\\s\\S]*<option value="${value}"`), `option ${value}`);
  }
  assert.match(form[0], /id="qi-secret"[^>]*checked/);
  assert.match(form[0], /https:\/\/stargateedu\.co\.kr\/privacy\.html/);

  const success = /<div id="qi-success"[\s\S]*?<\/div>\s*<\/div>/.exec(care[0]);
  assert.ok(success, 'success panel expected');
  assert.match(success[0], /id="qi-success-title"/);
  assert.match(success[0], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"[^>]*>1:1 문의 게시판에서 확인 →/);
});

test('quick inquiry script posts the Worker API fields and handles success state', () => {
  assert.doesNotThrow(() => new vm.Script(script, { filename: 'quick-inquiry.js' }));
  assert.match(script, /https:\/\/stargate\.stargate8225\.workers\.dev/);
  assert.match(script, /\/api\/inquiries\/config/);
  assert.match(script, /\/api\/inquiries'/);
  assert.match(script, /action: 'inquiry_write'/);
  for (const field of ['type', 'title', 'authorName', 'contact', 'body', 'secret', 'password']) {
    assert.match(script, new RegExp(`${field}:`), `payload field ${field}`);
  }
  assert.match(script, /data\.turnstileToken = token/);
  assert.match(script, /문의 ' \+ number \+ '이 접수되었습니다\./);
  assert.match(script, /1:1 문의 게시판에서 문의 번호/);
  assert.match(script, /method: 'POST'/);
  assert.match(script, /quickInquiryTurnstileReady/);
});

const servicePages = [
  'winter-class/index.html',
  'zoom-class/index.html',
  'koi-coach/index.html',
  'koi-ebooks-2026/index.html',
  'spatial-data-ai/index.html',
  'membership/index.html',
  'board/index.html',
  'en/index.html',
];

test('service pages link to the inquiry board, phone consultation and Kakao consultation', () => {
  for (const page of servicePages) {
    const source = fs.readFileSync(path.join(root, page), 'utf8');
    const block = /<(?:section|div)[^>]*id="inquiry"[\s\S]*?<\/(?:section|div)>\s*(?:<footer|<\/main>|<div class="business-info-block")/.exec(source);
    assert.ok(block, `${page}: inquiry block expected`);
    assert.match(block[0], /href="https:\/\/stargateedu\.co\.kr\/inquiry\/"/, `${page}: inquiry board link`);
    assert.match(block[0], /href="https:\/\/stargateedu\.co\.kr\/callback\/\?from=[a-z0-9-]+"/, `${page}: phone consult link`);
    assert.match(block[0], /href="https:\/\/stargateedu\.co\.kr\/consult\/"/, `${page}: kakao consult link`);
  }
});
