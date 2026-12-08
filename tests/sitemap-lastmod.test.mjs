import assert from 'node:assert/strict';
import test from 'node:test';
import { lastChanged, pageForFile, updateSitemap } from '../scripts/update-sitemap-lastmod.mjs';

test('파일을 해당 페이지에 연결한다', () => {
  assert.equal(pageForFile('index.html'), '');
  assert.equal(pageForFile('airbnb/index.html'), 'airbnb/');
  assert.equal(pageForFile('airbnb/candidates.json'), 'airbnb/');
  assert.equal(pageForFile('research/ipo/data/latest.json'), 'research/ipo/');
  for (const file of ['data/latest.json', 'package.json', 'airbnb/app.js', 'airbnb/README.md']) assert.equal(pageForFile(file), null, file);
});

test('일괄 변경 커밋은 수정일로 보지 않는다', () => {
  const bulk = Array.from({ length: 15 }, (_, i) => `p${i}/index.html`);
  const dates = lastChanged([
    { date: '2026-12-05', files: bulk },
    { date: '2026-12-01', files: ['p0/index.html'] },
    { date: '2026-11-01', files: ['p0/index.html', 'p1/data/a.csv'] },
  ]);
  assert.deepEqual([...dates], [['p0/', '2026-12-01'], ['p1/', '2026-11-01']]);
});

test('오래된 날짜만 갱신하고 나머지는 그대로 둔다', () => {
  const url = (page, mod) => `  <url>\n    <loc>https://stargateedu.co.kr/${page}</loc>\n${mod ? `    <lastmod>${mod}</lastmod>\n` : ''}  </url>\n`;
  const dates = new Map([['old/', '2026-12-01'], ['new/', '2026-11-01'], ['none/', '2026-10-01']]);
  const result = updateSitemap(url('old/', '2026-11-01') + url('new/', '2026-11-20') + url('none/') + url('other/'), dates);
  assert.equal(result.changed, 2);
  assert.equal(result.xml, url('old/', '2026-12-01') + url('new/', '2026-11-20') + url('none/', '2026-10-01') + url('other/'));
  assert.equal(updateSitemap(result.xml, dates).changed, 0);
});
