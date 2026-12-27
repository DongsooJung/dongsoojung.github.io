// 이메일 뉴스레터 구독자 저장소 — VisitorAnalytics Durable Object의 SQLite(db) 위에서 동작한다.
// 구독자 한 명은 normalized(소문자·앞뒤 공백 제거) 이메일 한 행으로 저장해 중복을 막는다.
// 새 테이블·새 바인딩·새 시크릿은 필요 없다(테이블은 처음 사용할 때 만든다).

export const NEWSLETTER_TABLE = 'newsletter_subscribers';
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function ensureNewsletterTable(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS ${NEWSLETTER_TABLE} (
    email TEXT PRIMARY KEY,
    source TEXT NOT NULL DEFAULT '',
    consent_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  sql.exec(`CREATE INDEX IF NOT EXISTS newsletter_subscribers_created ON ${NEWSLETTER_TABLE}(created_at)`);
}

// 같은 이메일이 다시 들어오면 새 행을 만들지 않고 최신 유입 경로·동의 시각·수정 시각만 갱신한다.
export function subscribeNewsletter(sql, { email, source = '', consent_at, received_at }) {
  ensureNewsletterTable(sql);
  const insert = sql.exec(
    `INSERT OR IGNORE INTO ${NEWSLETTER_TABLE}(email, source, consent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    email, source, consent_at, received_at, received_at
  );
  const created = Number(insert?.rowsWritten || 0) > 0;
  if (!created) {
    sql.exec(
      `UPDATE ${NEWSLETTER_TABLE} SET source = ?, consent_at = ?, updated_at = ? WHERE email = ?`,
      source, consent_at, received_at, email
    );
  }
  const summary = sql.exec(`SELECT COUNT(*) AS total, MAX(updated_at) AS updated_at FROM ${NEWSLETTER_TABLE}`).one();
  return {
    status: created ? 'subscribed' : 'already_subscribed',
    already: !created,
    total: Number(summary?.total || 0),
    updated_at: summary?.updated_at || null
  };
}

export function countNewsletterSubscribers(sql) {
  ensureNewsletterTable(sql);
  const row = sql.exec(`SELECT COUNT(*) AS total, MAX(updated_at) AS updated_at FROM ${NEWSLETTER_TABLE}`).one();
  return { count: Number(row?.total || 0), updated_at: row?.updated_at || null };
}

// 한국 시간(KST, UTC+9) 자정을 UTC 밀리초로 돌려준다.
export function koreaDayStart(time) {
  return Math.floor((Number(time) + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
}

// 관리자 화면용 집계: 전체·오늘·최근 7일·최근 30일, 최근 14일 일별 신규 수, 최신 구독자 목록.
export function buildNewsletterReport(sql, { limit = 100, now = Date.now() } = {}) {
  ensureNewsletterTable(sql);
  const totalRow = sql.exec(`SELECT COUNT(*) AS total, MAX(updated_at) AS updated_at FROM ${NEWSLETTER_TABLE}`).one();
  const todayStart = koreaDayStart(now);
  const since = (days) => new Date(koreaDayStart(now) - (days - 1) * DAY_MS).toISOString();
  const countSince = (iso) => Number(sql.exec(`SELECT COUNT(*) AS count FROM ${NEWSLETTER_TABLE} WHERE created_at >= ?`, iso).one()?.count || 0);
  const dailyRows = sql.exec(
    `SELECT date(created_at, '+9 hours') AS date, COUNT(*) AS count
       FROM ${NEWSLETTER_TABLE}
      WHERE created_at >= ?
      GROUP BY date
      ORDER BY date DESC`,
    since(14)
  ).toArray();
  const size = Math.min(Math.max(Math.floor(Number(limit)) || 100, 1), 5000);
  const subscribers = sql.exec(
    `SELECT email, source, consent_at, created_at, updated_at
       FROM ${NEWSLETTER_TABLE}
      ORDER BY created_at DESC, email ASC
      LIMIT ?`,
    size
  ).toArray().map(row => ({
    email: row.email,
    source: row.source || '',
    consent_at: row.consent_at,
    created_at: row.created_at,
    updated_at: row.updated_at
  }));
  return {
    total: Number(totalRow?.total || 0),
    today: countSince(new Date(todayStart).toISOString()),
    last7days: countSince(since(7)),
    last30days: countSince(since(30)),
    updated_at: totalRow?.updated_at || null,
    daily: dailyRows.map(row => ({ date: row.date, count: Number(row.count || 0) })),
    subscribers
  };
}
