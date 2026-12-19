# 대표와의 전화상담 운영

- 공개 화면: `/callback/` (기존 전화 상담 예약 주소를 그대로 쓴다) · 관리 화면: `/admin/phone-consult/` (기존 Cloudflare Access 관리자 인증)
- `/callback/`은 흰 배경·Pretendard로 정비했고, 홈(`/#customer-care`)·`/consult/`·`/inquiry/`·`/contact/`·`/support/` 등의 전화상담 링크가 이 화면으로 연결된다.
- 공개 화면은 `stargateedu.co.kr`에서 열려도 Worker API(`https://stargate.stargate8225.workers.dev/api/phone-consult`)를 CORS로 호출한다. 그래서 페이지 주소가 바뀌지 않는다.
- 데이터: 기존 Firebase 프로젝트 `planning-with-ai-518df` 기본 Firestore의 `stargatePhoneConsults` 컬렉션. 기존 `stargateInquiries`·`visitorPosts`와 컬렉션을 나눠 섞이지 않게 한다.
- 저장·조회는 Worker(`cloudflare/phone-consult.mjs`)가 서비스 계정 OAuth 토큰으로 Firestore REST API를 호출한다. 브라우저에서 Firestore로 직접 접근하는 경로는 없다.
- 새 테이블·새 KV 네임스페이스는 만들지 않았다. 기존 `FIREBASE_SERVICE_ACCOUNT`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `VISITOR_ANALYTICS` Durable Object를 그대로 쓴다.

## 신청 접수

- 입력: 이름(2~40자), 연락처(휴대전화번호), 통화 희망 날짜(오늘부터 30일 안), 통화 희망 시간대(6개 중 하나), 상담 주제(6개 중 하나), 상담 내용(선택, 500자 이내), 개인정보 수집·이용 동의.
- 등록마다 Turnstile 서버 검증(action `phone_consult`)을 수행하고, 같은 IP에서 20초 안에 다시 신청하면 429로 막는다. 같은 번호로는 30분에 3건까지 허용한다.
- 접수 번호는 `VISITOR_ANALYTICS` Durable Object(`phone-consult-sequence`)의 `phoneConsultSequence()`로 증가시킨다.
- 접수 내용을 먼저 Firestore에 저장한 뒤 알림 문자를 보내고, 발송 결과(`notifyStatus`: `sent`·`partial`·`failed`·`not_configured`, `notifyError`, `notifyAccepted`, `notifyGroupId`, `notifiedAt`)를 같은 문서에 다시 기록한다. 문자 발송이 실패해도 접수 내용은 남는다.

## 솔라피 알림

- 발송 경로: `server/sms/service.mjs`의 `solapi()` 헬퍼로 `POST https://api.solapi.com/messages/v4/send-many/detail` 호출.
- 발신번호: `PHONE_CONSULT_SENDER` → `SOLAPI_SENDER_NUMBER` → 기본값 `01095878225`(기존 등록 발신번호). 2026-12-17에 만료된 `010-4266-8224`는 발신번호로 쓰지 않는다.
- 대표 수신번호: `PHONE_CONSULT_NOTIFY_PHONE` → 기본값 `01042668224`(대표 휴대폰).
- 신청자 안내 문자: `PHONE_CONSULT_ACK=off`로 끌 수 있다. 기본값은 켜짐이며, 신청자 번호가 대표 수신번호와 같으면 중복 발송하지 않는다.
- 필요한 Worker 환경: `SOLAPI_API_KEY`, `SOLAPI_API_SECRET`(기존 `SOLAPI SMS console` 워크플로가 설치한 시크릿). 둘이 없으면 접수만 저장하고 `notifyStatus=not_configured`로 남긴다.
- **주의**: 솔라피는 2026-11 문자 전송자격인증제에 따라 문자 발송 권한이 있는 API Key에 직접 지정한 고정 공인 IP를 1개 이상 요구한다(모든 IP 허용 `0.0.0.0/0`과 클라우드 공급사 대역은 발송용 고정 IP로 인정하지 않는다). Cloudflare Worker는 공유·가변 아웃바운드 IP(예: `172.68.175.85`)를 쓰기 때문에 현재 API Key의 허용 IP에 걸리지 않으면 `허용되지 않은 IP로 접근하고 있습니다`로 거부되어 `notifyStatus=failed`가 된다. 실제 발송이 되려면 솔라피 콘솔(`API Key 관리`, 국내 회선 로그인·2차 인증 필요)에서 허용 IP를 관리하거나, 고정 공인 IP를 가진 중계 서버·함수를 통해 발송하도록 `notifyConsult()`의 호출 경로를 바꿔야 한다.

## 관리자 화면

1. `https://stargateedu.co.kr/admin/phone-consult/` → 기존 Cloudflare Access 로그인을 통과하면 Worker의 `/admin/phone-consult/` 관리 화면이 열린다.
2. 목록은 번호, 상태(신규/처리 완료), 이름, 연락처, 희망 일시, 주제, 상담 내용, 접수일을 보여 준다. 검색과 처리 상태 필터가 있다.
3. 신청을 누르면 상세 창에서 연락처·희망 시간·상담 내용·유입 경로·알림 발송 상태를 확인하고, 처리 상태와 관리 메모를 저장하거나 삭제할 수 있다. 알림이 실패한 신청은 상세 창에 발송 실패 사유가 표시된다.
4. 관리자 API: `GET /api/admin/phone-consult`, `GET /api/admin/phone-consult/:id`, `PATCH /api/admin/phone-consult/:id`(`{status, adminNote}`), `DELETE /api/admin/phone-consult/:id`. 모두 Cloudflare Access 인증이 필요하다.

## API 요약

| 경로 | 메서드 | 설명 |
| --- | --- | --- |
| `/api/phone-consult/config` | GET | `{ready, turnstileSiteKey, notificationConfigured}` |
| `/api/phone-consult` | POST | 전화상담 신청 (JSON, `turnstileToken` 필요) |
| `/api/admin/phone-consult` | GET | 관리자 목록 (`q`, `status`) |
| `/api/admin/phone-consult/:id` | GET/PATCH/DELETE | 관리자 상세·처리 상태/메모 저장·삭제 |

## 제한과 운영

- 관리자 목록은 최신 Firestore 문서를 최대 600건(200건 × 3페이지)까지 읽어 최신 100건을 보여 준다.
- 알림 실패 건의 자동 재발송은 하지 않는다. 관리자 화면에서 접수 내용을 확인해 직접 연락한다.
- 기존 `/consult/`(소셜 로그인 후 Supabase `leads` 저장)과 `/contact/`(이메일 인증 문의)는 그대로 유지한다.
