# STARGATE 멤버십(1단계 유료화) 운영 메모

2026-12-12 기준. 무료 샘플 → Pro(월 19,000원) → B2B·팀(월 99,000원~)의 1단계 구조입니다.

## 구성

| 조각 | 위치 | 역할 |
| --- | --- | --- |
| 멤버십 안내·입금 신청 화면 | `/membership/` (`membership/index.html`) | 등급 안내, 엑셀 목록, 카카오 로그인, 입금 신청 폼 |
| 화면 스크립트 | `assets/membership.js` | Worker에서 등급·엑셀 링크 확인, 신청 전송 |
| 멤버십 게이트 | `cloudflare/members.mjs` | 카카오·네이버·구글 로그인 검증, 카탈로그 샘플/전체 분기, 엑셀 서명 링크, 신청 접수 |
| 로그인 게이트(화면) | `assets/kakao-auth.js` + `assets/kakao-gate.css` | 3사 버튼, 세션 보관, 페이지 잠금 |
| 로그인 콜백 | `/auth/kakao/`, `/auth/naver/`, `/auth/google/` | 각 사 응답을 Worker 세션으로 교환 |
| 엑셀 원본 | `cloudflare/members/files/*.xlsx` + `manifest.json` | Worker 번들에 `Data` 모듈로 들어가 공개 URL이 없다 |
| 엑셀 13종 생성 | `scripts/build-pro-excel-2026-12.py` | 사이트 공개 데이터를 표로 옮겨 위 파일을 다시 만든다 |
| KV | `PRO_USERS` (`6491843689d643aeb6adf7adf9e2f1a4`) | Pro 화이트리스트·다운로드 토큰·입금 신청 보관 |
| 라우팅 | `cloudflare/worker.mjs` | `/api/members/*` 요청을 `handleMembers`로 넘긴다 |

게이트는 **기존 `stargate` Worker 안에서** 돕니다(새 Worker·새 워크플로를 만들지 않았습니다).
배포는 `.github/workflows/cloudflare-workers.yml`이 push(main) 때 그대로 수행합니다.
`wrangler.jsonc`에 `kv_namespaces`(PRO_USERS)와 `rules`(`*.xlsx` → Data)를 추가했습니다.

API 호스트: `https://stargate.stargate8225.workers.dev/api/members/...` (사이트가 이미 쓰는 Worker 주소).

## 등급 규칙

- **Free(비로그인 포함)**: `/api/members/catalog`가 전략 5 + 연구 5 샘플 카드만 반환하고 `locked: true`를 붙입니다.
- **Pro·B2B·Owner**: KV `PRO_USERS`에 카카오 회원번호(key)가 있고 값의 `tier`가 `pro|b2b|team|owner`이면 113개 전체와 `locked: false`를 반환합니다.
- 등급의 근거는 오직 KV 조회 결과입니다. 브라우저가 보낸 등급·닉네임은 쓰지 않습니다.
- 카카오 액세스 토큰은 요청마다 `https://kapi.kakao.com/v2/user/me`로 확인합니다(위조 불가).

## KV `PRO_USERS` 사용법

| key | value | 설명 |
| --- | --- | --- |
| `kakao:5237951105` | `{"tier":"pro","plan":"owner","nickname":"정동수","since":"2026-12-12","note":"owner/CEO 계정"}` | 대표(사장님) 기본 Pro |
| `naver:{네이버 회원번호}` | `{"tier":"pro"}` | 네이버 로그인 Pro |
| `google:{sub}` | `{"tier":"pro"}` | 구글 로그인 Pro |
| `sess:sg_<토큰>` | `{"provider":"kakao|naver|google","id":"...","exp":...}` | Worker 발급 세션(30일) |
| `apply:<ISO시각>:<id>` | 신청서 JSON | `/api/members/apply` 접수분, 180일 보관 |
| `dl:<token>` | `{"id":"<카카오ID>","exp":...}` | 엑셀 다운로드 서명 토큰, 15분 |

Pro 회원 추가: Cloudflare 대시보드 → 스토리지 및 데이터베이스 → Workers KV → `PRO_USERS` → 항목 추가.
key는 `kakao:{카카오 회원번호}`, `naver:{네이버 회원번호}`, `google:{구글 sub}` 중 하나, value는 `{"tier":"pro"}`.
회원번호는 회원이 `/api/me`(Bearer 토큰)로 확인하거나 신청서에 적힌 `카카오 회원번호`를 씁니다.
해지: 해당 key를 지우면 즉시 Free로 내려갑니다.

## API

| 엔드포인트 | 권한 | 반환 |
| --- | --- | --- |
| `GET /api/members/health` | 공개 | 상태·카탈로그 수(44+69=113)·엑셀 수(13) |
| `GET /api/members/config` | 공개 | 등급 3개, 엑셀 수, 카탈로그 수 |
| `POST /api/members/auth/kakao` | 공개 | `{access_token}` → Worker 세션(`sg_...`) |
| `POST /api/members/auth/naver` | 공개 | `{code, state}` → 네이버 토큰 교환(서버 시크릿) 후 Worker 세션 |
| `POST /api/members/auth/google` | 공개 | `{credential}`(GIS ID 토큰) 검증 후 Worker 세션 |
| `POST /api/members/logout` | 세션 | `sess:` 삭제 |
| `GET /api/members/me` | Bearer 필요 | `signedIn`, `id`, `provider`, `nickname`, `tier`, `pro` |
| `GET /api/members/catalog?hub=all\|strategy\|research` | 선택 | Free는 샘플 5개씩, Pro는 전체 |
| `GET /api/members/files` | 선택 | Pro면 15분 서명 링크가 붙은 엑셀 13종, Free면 빈 목록 |
| `GET /api/members/file/<파일>?t=<토큰>` | 서명 토큰 | xlsx 다운로드(파일명은 한글 제목) |
| `POST /api/members/apply` | 공개 | `{email, depositor, tier, memo, nickname, kakaoId}` → 접수번호 |

CORS 허용: `https://stargateedu.co.kr`, `https://www.stargateedu.co.kr`, `https://stargate.stargate8225.workers.dev`.
Bearer 토큰은 Worker가 발급한 `sg_...` 세션 토큰이고, 예전 세션(각 사 액세스 토큰)도 `X-Auth-Provider` 헤더와 함께 계속 받는다.

## 3사 로그인 설정

| 제공자 | 공개 값(저장소) | 비밀 값 | 비고 |
| --- | --- | --- | --- |
| 카카오 | `assets/kakao-config.js` JS 키, 리다이렉트 URI | 없음(공개 클라이언트) | 카카오 로그인은 SDK로 인가 코드를 받고 클라이언트 키로 교환 |
| 네이버 | `naver.clientId` = `9385l34pbh`, 콜백 `/auth/naver/` | **Cloudflare Worker Secret `NAVER_CLIENT_SECRET`만** | 토큰 교환은 Worker에서만 |
| 구글 | `google.clientId` = `391369862970-...apps.googleusercontent.com` | 없음(GIS ID 토큰) | `https://oauth2.googleapis.com/tokeninfo`로 `sub`·`aud` 검증 |

로그인 흐름은 세 갈래지만 끝은 같다.

1. 카카오: JS SDK → `/auth/kakao/`에서 인가 코드를 카카오 토큰으로 교환 → Worker `/auth/kakao`에 액세스 토큰을 보내 세션 발급(실패해도 카카오 토큰 세션으로 계속 동작).
2. 네이버: `/auth/naver/`로 리디렉트 → 콜백 페이지가 인가 코드를 Worker `/auth/naver`로 보내고, **Worker가 클라이언트 시크릿으로 토큰 교환** 후 세션 발급.
3. 구글: GIS 리디렉트 모드(`login_uri=https://stargateedu.co.kr/auth/google/`) → 구글이 ID 토큰을 Worker `POST /auth/google/`로 보내고, Worker가 검증·세션 발급 후 `/membership/#sg=...`로 303. 멤버십 화면이 해시의 토큰을 저장하고 주소에서 지운다.

### 현재 상태(2026-12-12)

- 카카오: 동작 확인(비즈 앱 전환 완료).
- 구글: 동작 확인(프로덕션 게시, `jds068888@gmail.com` = `google:101622645204132293897` 기본 Pro).
- 네이버: **디벨로퍼스 앱 `9385l34pbh`에 네이버 로그인 API/콜백이 등록되지 않아 인가 화면이 `error=invalid_request&error_description=client info invalid.`로 떨어진다.**
  네이버 로그인 API 사용 설정 + Callback URL `https://stargateedu.co.kr/auth/naver/` 등록이 필요하다. 등록되면 코드 수정 없이 바로 동작한다(Worker 시크릿·프론트 설정은 이미 배포됨).

구글 OAuth 클라이언트는 Cloudflare 프로젝트 `stargate-blogger-api-pilot`에 있다(승인된 자바스크립트 원본 `https://stargateedu.co.kr`, 리다이렉트 `https://stargateedu.co.kr/auth/google/`, 동의 화면 프로덕션 게시).

## 엑셀 13종

`python3 scripts/build-pro-excel-2026-12.py`로 다시 만듭니다. 사이트에 이미 있는 공개 자료(카탈로그 JSON, 전략·연구 데이터 JSON, 기존 xlsx)를 표로 옮길 뿐 새 수치를 만들지 않습니다.
구성: 전략 카탈로그 44 · 연구 카탈로그 69 · AI 기업 재무 · 베스트셀러 2026 · 창업 산업 구조 · 범죄 통계 · 공항 혼잡 · 월별 혼인 · 가계금융복지 · 법원경매 주택 · 법원경매 상업용 · 창업 개인사업자 원표 · 창업 법인 원표.
파일을 바꾸면 `manifest.json`도 함께 갱신되고, 다음 push에서 Worker 번들에 새로 들어갑니다.

## 남은 한계 (2단계 후보)

- 정적 사이트의 `strategy/index.html`, `research/index.html`, `assets/data/*-catalog.json`은 여전히 로그인 없이 URL로 내려받을 수 있습니다. Worker 게이트는 **API 응답과 엑셀 파일**을 잠급니다. 페이지 자체를 잠그려면 `/strategy/`·`/research/` 응답을 Worker가 대신 서빙해야 합니다.
- 입금 확인·등급 개설은 아직 사람이 KV에 넣습니다. 자동화하려면 은행 입금 알림(웹훅) 또는 관리자 화면이 필요합니다.
- 입금 계좌는 사이트에 싣지 않고 신청자에게 메일로만 안내합니다.
- GitHub App 권한에 `workflows`가 없어 새 워크플로 파일은 push할 수 없습니다. 그래서 게이트를 기존 Worker에 붙였습니다.
