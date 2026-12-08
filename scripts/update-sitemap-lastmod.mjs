// sitemap.xml의 lastmod를 커밋 이력에 맞춰 갱신한다. 전체 이력(fetch-depth: 0)이 필요하다.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ORIGIN = 'https://stargateedu.co.kr/';
// index.html을 이만큼 함께 고친 커밋은 서체·canonical 같은 일괄 변경으로 보고 제외한다.
const BULK_PAGES = 15;

// 페이지의 index.html, 같은 폴더와 data/ 바로 아래의 데이터 파일을 그 페이지의 내용으로 본다.
export function pageForFile(file) {
  if (path.posix.basename(file) === 'index.html') return file.slice(0, -'index.html'.length);
  if (!/\.(json|csv|geojson)$/.test(file)) return null;
  const dir = path.posix.dirname(file);
  const page = path.posix.basename(dir) === 'data' ? path.posix.dirname(dir) : dir;
  return page === '.' ? null : `${page}/`;
}

// commits: 최신순 [{ date: 'YYYY-MM-DD', files: [...] }]
export function lastChanged(commits) {
  const dates = new Map();
  for (const { date, files } of commits) {
    if (files.filter((file) => path.posix.basename(file) === 'index.html').length >= BULK_PAGES) continue;
    for (const file of files) {
      const page = pageForFile(file);
      if (page !== null && (dates.get(page) ?? '') < date) dates.set(page, date);
    }
  }
  return dates;
}

// 날짜는 앞으로만 움직인다. 직접 적은 더 최근 날짜는 유지한다.
export function updateSitemap(xml, dates) {
  let changed = 0;
  const next = xml.replace(/<url>[\s\S]*?<\/url>/g, (block) => {
    const loc = block.match(/<loc>\s*([^<]*?)\s*<\/loc>/)?.[1];
    if (!loc?.startsWith(ORIGIN)) return block;
    const date = dates.get(loc.slice(ORIGIN.length));
    const current = block.match(/<lastmod>\s*([^<]*?)\s*<\/lastmod>/)?.[1];
    if (!date || (current && current.slice(0, 10) >= date)) return block;
    changed += 1;
    if (current) return block.replace(/<lastmod>[^<]*<\/lastmod>/, `<lastmod>${date}</lastmod>`);
    return block.replace(/(\s*)(<loc>[^<]*<\/loc>)/, `$1$2$1<lastmod>${date}</lastmod>`);
  });
  return { xml: next, changed };
}

function readCommits(root) {
  const git = (...args) => execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, env: { ...process.env, TZ: 'Asia/Seoul' },
  });
  if (git('rev-parse', '--is-shallow-repository').trim() === 'true') {
    throw new Error('얕은 복제본에서는 수정일을 알 수 없습니다. 전체 이력을 받아 주세요.');
  }
  return git('log', '--no-renames', '--format=%x00%cd', '--date=format-local:%Y-%m-%d', '--name-only')
    .split('\0').slice(1).map((entry) => {
      const [date, ...files] = entry.split('\n').filter(Boolean);
      return { date, files };
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const file = path.join(root, 'sitemap.xml');
  const { xml, changed } = updateSitemap(fs.readFileSync(file, 'utf8'), lastChanged(readCommits(root)));
  if (changed) fs.writeFileSync(file, xml);
  console.log(`sitemap lastmod ${changed}건 갱신`);
}
