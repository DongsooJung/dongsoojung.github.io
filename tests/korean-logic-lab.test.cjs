const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'research/korean-logic-lab/index.html'), 'utf8');

test('독해논증 랩 결과에는 측정 점수만 담는 공유 카드와 버튼이 있다', () => {
  assert.ok(html.includes('id="share-card"'));
  assert.ok(html.includes('id="btn-share"'));
  assert.ok(html.includes('id="btn-share-link"'));
  assert.ok(html.includes('id="btn-share-png"'));
  assert.ok(html.includes('navigator.share'));
  assert.ok(html.includes('navigator.clipboard'));
  assert.ok(html.includes("'share_click'"));
  assert.ok(html.includes('buildShareCanvas'));
  assert.ok(html.includes('toBlob'));
  assert.ok(html.includes('/assets/conversion-track.js'));
  assert.ok(fs.existsSync(path.join(root, 'assets/conversion-track.js')));
});

test('공유 문구에는 근거 없는 백분위가 없다', () => {
  assert.ok(!/상위\s*\d+\s*%/.test(html));
  assert.ok(!/백분위/.test(html));
  assert.ok(html.includes('내 논리력 채점 점수'));
  assert.ok(html.includes('규칙 기반 학습 보조 점수'));
});

test('독해논증 랩 머리말에 전용 OG 카드와 트위터 카드가 있다', () => {
  assert.ok(html.includes('<meta property="og:title" content="스타게이트 독해논증 랩'));
  assert.ok(html.includes('<meta property="og:image" content="https://stargateedu.co.kr/assets/og/korean-logic-lab.png">'));
  assert.ok(html.includes('<meta property="og:image:width" content="1200">'));
  assert.ok(html.includes('<meta property="og:image:height" content="630">'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'));
  assert.ok(html.includes('<meta name="twitter:image" content="https://stargateedu.co.kr/assets/og/korean-logic-lab.png">'));
  assert.ok(html.includes('<link rel="canonical" href="https://stargateedu.co.kr/research/korean-logic-lab/">'));
});

test('OG 이미지 파일은 1200x630 PNG다', () => {
  const png = fs.readFileSync(path.join(root, 'assets/og/korean-logic-lab.png'));
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
  assert.ok(png.length < 300 * 1024);
});
