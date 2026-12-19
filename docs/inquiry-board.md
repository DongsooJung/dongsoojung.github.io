# 1:1 문의 게시판 운영

- 공개 화면: `/inquiry/` · 관리 화면: `/admin/inquiry/` (기존 Cloudflare Access 관리자 인증)
- 대표/www 도메인의 정적 화면은 기존 `stargate.stargate8225.workers.dev`의 같은 경로로 이동한다. API 요청과 관리자 인증을 Worker와 같은 출처에서 처리한다.
- 데이터: 기존 Firebase 프로젝트 `planning-with-ai-518df` 기본 Firestore의 `stargateInquiries` 컬렉션. 기존 방문자 게시판(`visitorPosts`)과 컬렉션을 나눠 공개 글과 문의가 섞이지 않고, 같은 프로젝트의 다른 앱 컬렉션(`inquiries` 등)과도 겹치지 않게 게시판 전용 이름을 쓴다.
- 저장·조회는 모두 Worker(`cloudflare/inquiries.mjs`)가 서비스 계정 OAuth 토큰으로 Firestore REST API를 호출한다. 브라우저에서 Firestore로 직접 접근하는 경로는 없다.
- 새 테이블·새 시크릿·새 KV 네임스페이스는 만들지 않았다. 기존 `FIREBASE_SERVICE_ACCOUNT`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `PRO_USERS` KV, `VISITOR_ANALYTICS` Durable Object를 그대로 쓴다.
- 배포는 기존 `.github/workflows/cloudflare-workers.yml`(main 푸시 시 Worker 배포)과 GitHub Pages(main) 경로를 쓴다.

## 문의 작성

- 입력: 문의 유형(`수업/과외`, `기업/B2B`, `결제/환불`, `기술/기타`), 제목(2~100자), 작성자(2~30자), 연락처(선택, 이메일 또는 전화번호), 내용(5~5000자), 비밀글 여부(기본 비밀글), 열람 비밀번호(비밀글일 때 4자 이상).
- 개인정보 수집·이용 동의 체크가 필요하다.
- 글 등록마다 Turnstile 서버 검증(action `inquiry_write`)을 수행한다. 같은 IP에서 20초 안에 다시 등록하면 429로 막는다.
- 글 번호는 `VISITOR_ANALYTICS` Durable Object(`inquiry-sequence`)에서 1씩 증가시켜 겹치지 않는다.
- 비밀번호는 평문으로 저장하지 않는다. 16바이트 임의 salt와 PBKDF2-HMAC-SHA256(100,000회) 해시만 Firestore에 남긴다.
- 사이트 로그인(카카오·네이버·구글, Worker 세션 `sg_...`) 상태에서 작성하면 `authorKey`(`provider:id`)를 함께 저장한다. 작성자 이름은 화면에서 미리 채워 준다.

## 목록과 열람

- 목록은 번호, 상태 배지(답변대기/답변완료), 유형, 제목, 작성자(마스킹 예: `홍*동`), 작성일을 10건씩 보여 주고 "더 보기"로 이어 본다. 검색(제목·작성자·문의 번호), 유형, 답변 상태 필터가 있다.
- 비밀글은 목록에서 제목을 `비밀글입니다.`로 가리고 본문·답변·연락처를 내려주지 않는다. 검색도 비밀글 제목·본문과 일치하지 않는다.
- 비밀글 상세는 `POST /api/inquiries/:id/view`로 비밀번호를 확인한 뒤에만 본문과 답변을 돌려준다. 한 문의·IP당 10분에 10회까지 시도할 수 있다.
- 사이트 로그인 세션으로 자기 글이 확인되면 비밀번호 없이 본문과 답변을 볼 수 있다(`GET /api/inquiries/:id`).
- 연락처는 공개 응답에 포함하지 않는다. 관리자 응답에만 포함한다.

## 관리자 답변

1. `https://stargateedu.co.kr/admin/inquiry/` → 기존 Cloudflare Access 로그인을 통과하면 Worker의 `/admin/inquiry/` 관리 화면이 열린다.
2. 목록에서 문의를 누르면 본문과 연락처가 보인다. "관리자 답변"에 답변을 쓰고 "답변 저장"을 누르면 게시판 상태가 답변완료로 바뀌고 공개 상세에 답변이 표시된다.
3. 답변을 모두 지우고 저장하면 답변대기로 돌아간다. "문의 삭제"는 문의를 영구 삭제한다.
4. 관리자 API: `GET /api/admin/inquiries`, `GET /api/admin/inquiries/:id`, `PATCH /api/admin/inquiries/:id`(`{answer}`), `DELETE /api/admin/inquiries/:id`. 모두 Cloudflare Access 인증이 필요하다.

## API 요약

| 경로 | 메서드 | 설명 |
| --- | --- | --- |
| `/api/inquiries/config` | GET | `{ready, turnstileSiteKey}` |
| `/api/inquiries` | GET | 공개 목록 (`q`, `type`, `status`, `cursor`) |
| `/api/inquiries` | POST | 문의 등록 (JSON, `turnstileToken` 필요) |
| `/api/inquiries/:id` | GET | 비밀글이 아니거나 작성자 세션이면 본문·답변, 아니면 잠금 메타 |
| `/api/inquiries/:id/view` | POST | `{password}` 검증 후 본문·답변 |
| `/api/admin/inquiries` | GET | 관리자 목록 (연락처 포함) |
| `/api/admin/inquiries/:id` | GET/PATCH/DELETE | 관리자 상세·답변 저장·삭제 |

## 제한과 운영

- 목록 조회는 최신 Firestore 문서를 최대 900건(300건 × 3페이지)까지 읽어 Worker에서 필터·페이지 계산을 한다. 문의가 그보다 많아지면 `LIST_SCAN_PAGES`를 늘리거나 검색 인덱스를 따로 둬야 한다.
- 첨부파일, 문의 수정, 이메일·문자 답변 알림은 포함하지 않는다. 답변 알림이 필요하면 관리자 답변 저장 시 이메일 발송을 따로 붙인다.
- 비밀글 비밀번호를 잊은 문의는 관리자도 원문을 볼 수 없다. 관리자 화면에서 연락처를 보고 직접 안내하거나 삭제한다.
- Firestore 클라이언트 규칙은 손대지 않았다. 기존 규칙이 만료되어 브라우저 직접 접근이 막혀 있고, 접근은 Worker 경로뿐이다.
- `docs/visitor-board.md`의 공개 방문자 게시판(`/board/`)은 그대로 유지한다.
