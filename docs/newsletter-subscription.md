# 이메일 뉴스레터 구독·구독자 수 집계 운영

- 공개 화면: 메인 홈페이지 `/#subscribe` (STARGATE EDU 상단 NOTICE 아래 뉴스레터 구독 밴드) · 관리 화면: `/admin/subscribers/` (기존 Cloudflare Access 관리자 인증)
- 홈페이지는 GitHub Pages(`stargateedu.co.kr`)가 정적으로 제공하고, 구독 접수·구독자 수는 기존 Cloudflare Worker(`https://stargate.stargate8225.workers.dev`) API를 CORS로 호출한다. Worker 호스트에서 열면 같은 출처로 부른다.
- 데이터: 기존 `VISITOR_ANALYTICS` Durable Object(`stargate-visitors-v1`)의 SQLite 테이블 `newsletter_subscribers`. 첫 구독 때 테이블을 자동으로 만든다.
  - 컬럼: `email`(소문자·앞뒤 공백 제거, PRIMARY KEY), `source`(유입 경로, 최대 200자), `consent_at`(동의 시각 ISO), `created_at`(최초 구독 시각 ISO), `updated_at`(마지막 갱신 시각 ISO)
  - 새 테이블·새 바인딩·새 시크릿·외부 서비스(n8n, Supabase, Vercel, Google Sheets)는 필요 없다. Vercel `STARGATE-DATA` 중지와 Supabase 용량 초과의 영향을 받지 않는다.
- 배포: PR을 `main`에 머지하면 GitHub Actions `Cloudflare Worker stargate`가 Worker와 정적 스냅샷을, GitHub Pages가 `index.html`·`assets/subscribe.js`를 자동 배포한다. 별도로 눌러야 할 설정은 없다.

## 구독 접수

- 입력: 이메일 주소(최대 254자, 소문자로 정규화), 개인정보 수집·이용 동의 체크, `source`(페이지 경로), `consent_at`(브라우저 동의 시각).
- 같은 이메일이 다시 들어오면 새 행을 만들지 않고 `source`·`consent_at`·`updated_at`만 갱신하며 `already: true`(이미 구독 중)로 응답한다. `total`은 바뀌지 않는다.
- 요청 제한: 같은 IP(원문 IP는 저장하지 않고 SHA-256 앞 24자리 버킷 이름만 사용)에서 1시간 20회. 본문 4KB 초과 413, JSON이 아니면 415.
- 숨김 허니팟 필드(`website`)가 채워진 요청은 400으로 거부한다. Turnstile은 쓰지 않아 추가 동의·위젯 로딩이 없다.
- 개인정보 처리방침(`/privacy.html`) 1항에 이메일 뉴스레터 구독 항목을 추가했다(이메일 주소, 구독 경로, 동의 시각 / 목적: 뉴스레터 발송 / 보관: 해지 요청 시까지).

## API 요약

| 경로 | 메서드 | 설명 |
| --- | --- | --- |
| `/api/subscribe/count` | GET | 구독자 수 `{ count: number, updated_at: string \| null }`. `Cache-Control: public, max-age=30, stale-while-revalidate=300`, 허용 출처 CORS |
| `/api/subscribe` | POST | 구독 신청. 요청 `{ email, source, consent: true, consent_at, website }` → `{ ok: true, status: 'subscribed' \| 'already_subscribed', already: boolean, total: number, updated_at }` |
| `/api/admin/subscribe` | GET | 관리자 집계 `{ total, today, last7days, last30days, updated_at, daily: [{date,count}], subscribers: [...], generated_at }` (`?limit=100`, 최대 5000, Cloudflare Access 인증 필요) |
| `/api/admin/subscribe?format=csv` | GET | 구독자 CSV 내려받기(최신 5000명, UTF-8 BOM, KST 시각, Cloudflare Access 인증 필요) |

- 오류 응답: `{ "error": "한국어 안내" }` + 400(입력값)·403(허용되지 않은 출처)·413(본문 초과)·415(JSON 아님)·429(요청 제한)·503(저장소 오류).
- 허용 출처: `https://stargateedu.co.kr`, `https://www.stargateedu.co.kr`, `https://stargate.stargate8225.workers.dev`.

## 관리자 확인 (3줄)

1. `https://stargate.stargate8225.workers.dev/admin/subscribers/` (또는 `https://stargateedu.co.kr/admin/subscribers/` — 자동으로 Worker 주소로 이동)에 열고 기존 Cloudflare Access 관리자 로그인을 통과한다.
2. 상단 카드에서 전체 구독자·오늘(KST)·최근 7일·최근 30일 수를, 아래 표에서 최신 구독자(이메일·구독일·동의 시각·유입 경로)와 최근 14일 일별 신규 수를 확인한다.
3. 발송 도구에 넣을 명단은 `CSV 내려받기` 버튼(`GET /api/admin/subscribe?format=csv`)으로 받는다.
- 구독자 수만 빠르게 확인: `curl -s https://stargate.stargate8225.workers.dev/api/subscribe/count`

## 제한과 운영

- 이 기능은 구독 접수·중복 방지·집계까지만 한다. 실제 뉴스레터 발송과 수신 거부 링크는 별도 도구에서 처리한다. 해지·삭제 요청은 `support@stargateedu.co.kr`로 받아 관리자가 처리한다(관리자 삭제 API는 아직 없다).
- 홈페이지는 구독자 수 응답이 성공하고 1명 이상일 때만 `현재 N명 구독 중`을 표시한다. 0명이면 `첫 구독자가 되어 보세요`, 응답 실패 시 `함께 받아보세요`로 남으며 가짜 숫자는 쓰지 않는다.
- 관련 파일: `cloudflare/newsletter-store.mjs`(SQLite 저장·집계), `cloudflare/subscribe.mjs`(API 라우터), `cloudflare/worker.mjs`(DO 메서드), `cloudflare/routes.mjs`(라우팅), `index.html` + `assets/subscribe.js`(홈페이지 UI), `admin/subscribers/index.html`(관리 화면), `tests/cloudflare-subscribe.test.mjs`·`tests/cloudflare-subscribe-local.test.mjs`
