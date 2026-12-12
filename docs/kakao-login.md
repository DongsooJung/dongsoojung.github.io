# 카카오 로그인 · 라이브 허브 운영 메모

`/strategy/`와 `/research/`는 카카오 로그인 후에 열리는 대시보드입니다.
홈(`/`)은 공개이며, 허브 카드 데이터는 JSON 카탈로그로 분리되어 라이브 인덱스
패널(동적 카운터·섹션 차트·배지 필터·통합 검색·카드 상세 드로어)이 이를 읽습니다.

## 1. 카카오 디벨로퍼스 설정 (앱 `피클메모`, ID 1691373)

| 항목 | 값 |
| --- | --- |
| JavaScript 키 | `5d21e4367a8c23484fb6aacfcf64b3a1` (공개 클라이언트 키) |
| JavaScript SDK 도메인 | `https://stargateedu.co.kr` |
| 카카오 로그인 리다이렉트 URI | `https://stargateedu.co.kr/`, `/strategy/`, `/research/`, `/auth/kakao/` |
| 동의항목 | 닉네임(`profile_nickname`, 선택 동의) — 헤더 표시용 |
| 기존 동의항목 | `talk_message`(선택) 그대로 유지 — `kakao/kakao-send.sh` 전송에 영향 없음 |

REST API 키·클라이언트 시크릿·어드민 키는 저장소에 넣지 않습니다. 브라우저에는
JavaScript 키만 들어갑니다(`assets/kakao-config.js`).

## 2. 로그인 흐름

1. `/strategy/`, `/research/`에서 미로그인 → `assets/kakao-auth.js`가 게이트를 띄우고 본문을 잠급니다.
2. `Kakao.Auth.authorize()` → 카카오 동의 화면 → `https://stargateedu.co.kr/auth/kakao/?code=…&state=…`
3. `/auth/kakao/`(`assets/kakao-auth.js`의 `exchangeCode`)가
   - `state` 값을 세션에 저장한 값과 대조(CSRF 방지),
   - `https://kauth.kakao.com/oauth/token`에 인가 코드를 교환(공개 클라이언트 키만 사용, 시크릿 없음),
   - `https://kapi.kakao.com/v2/user/me`로 닉네임·프로필 조회,
   - 세션(액세스·리프레시 토큰, 만료 시각, 프로필)을 `localStorage`(`stargate-kakao-session-v2`)에 저장,
   - 원래 페이지로 되돌립니다.
4. 이후 방문 시 세션을 검증하고, 만료 전이면 리프레시 토큰으로 자동 갱신합니다.
5. 헤더에 `닉네임님 + 로그아웃` 칩이 붙고, 로그아웃은 카카오 토큰 만료 + 로컬 세션 삭제 후 새로고침합니다.

## 3. 보안 범위 (중요)

- 이 게이트는 **클라이언트 화면 잠금**입니다. 정적 호스팅(GitHub Pages)이라
  `strategy/index.html`, `research/index.html`, `assets/data/*-catalog.json`은
  로그인 없이도 URL로 내려받을 수 있습니다. 실제 접근 차단이 필요하면
  Cloudflare Worker(이 저장소의 `cloudflare/worker.mjs`)나 Cloudflare Access에서
  세션 검증을 붙여야 합니다.
- 브라우저에 저장되는 토큰은 `profile_nickname` 동의 범위만 가진 액세스 토큰입니다
  (`talk_message`는 요청하지 않음). 따라서 이 토큰으로 카카오톡 메시지를 보낼 수 없습니다.
- 2026-12-12에 사업자 정보(주식회사 별의문, 848-86-03835)를 등록해 **비즈 앱으로 전환**했습니다.
  이제 앱 멤버가 아닌 카카오 계정도 카카오 로그인으로 들어올 수 있습니다(동의항목은 그대로
  `profile_nickname` 선택). 앱 아이콘·대표 도메인(`https://stargateedu.co.kr`)도 함께 등록했습니다.

## 4. 카드 카탈로그 JSON

```
python3 scripts/build_hub_catalog.py           # HTML에서 JSON을 다시 만든다
python3 scripts/build_hub_catalog.py --check    # HTML과 JSON이 어긋나면 종료코드 1
```

- 생성 파일: `assets/data/strategy-catalog.json`(44), `research-catalog.json`(69), `portal-catalog.json`(53)
- 카드를 추가·수정할 때는 원본 HTML을 고친 뒤 위 스크립트를 실행합니다.
- 라이브 패널은 JSON을 먼저 읽고, JSON에 없는 카드가 화면에 있으면 화면 카드로 보완합니다.

## 5. 테마

- 기본은 흰색(라이트)입니다. `assets/theme-boot.js`가 첫 페인트 전에 `data-theme`을 정하고,
  `assets/theme.js`가 토글(라이트↔다크)·셀렉트(오션·모노 포함)를 처리하며 선택을
  `localStorage['stargate-theme']`에 저장합니다. OS 다크 모드로 자동 전환하지 않습니다.
