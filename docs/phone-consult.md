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

- 발송 경로(2가지, 자동 선택):
  - **고정 IP 중계 모드**: Worker 환경에 `SOLAPI_RELAY_URL`·`SOLAPI_RELAY_TOKEN`이 있으면 `notifyConsult()`가 `api.solapi.com` 대신 `POST ${SOLAPI_RELAY_URL}`로 `{timestamp, strict, allowDuplicates, showMessageList, messages}` JSON을 `Authorization: Bearer <SOLAPI_RELAY_TOKEN>` 헤더와 함께 보내고, 고정 공인 IP를 가진 중계 서버(`server/sms/relay-server.mjs`)가 솔라피로 발송한다. 이 모드에서 Worker에는 `SOLAPI_API_KEY`·`SOLAPI_API_SECRET`이 없어도 된다(키는 중계 서버에만 둔다).
  - **직접 호출 모드(하위 호환)**: `SOLAPI_RELAY_URL`이 비어 있으면 기존처럼 `server/sms/service.mjs`의 `solapi()`로 `POST https://api.solapi.com/messages/v4/send-many/detail`을 호출한다. `SOLAPI_API_KEY`·`SOLAPI_API_SECRET`이 없으면 접수만 저장하고 `notifyStatus=not_configured`로 남긴다.
- `SOLAPI_RELAY_URL`은 `https://` 주소만 받는다(로컬 시험용 `http://127.0.0.1`·`http://localhost`만 예외). URL은 있는데 `SOLAPI_RELAY_TOKEN`이 없거나 주소가 잘못되면 직접 호출로 넘어가지 않고 `notifyStatus=failed`와 설정 오류 메시지를 남긴다. `/api/phone-consult/config`의 `notificationConfigured`는 두 경로 중 하나가 준비되었는지를 뜻한다.
- 발신번호: `PHONE_CONSULT_SENDER` → `SOLAPI_SENDER_NUMBER` → 기본값 `01095878225`(기존 등록 발신번호). 2026-12-17에 만료된 `010-4266-8224`는 발신번호로 쓰지 않는다 — 환경변수에 들어와도 발신번호는 `01095878225`로 대체된다(같은 번호가 대표 수신번호 `to`로 쓰이는 것은 정상). 중계 서버도 `from=01042668224` 메시지를 400으로 거절한다.
- 대표 수신번호: `PHONE_CONSULT_NOTIFY_PHONE` → 기본값 `01042668224`(대표 휴대폰).
- 신청자 안내 문자: `PHONE_CONSULT_ACK=off`로 끌 수 있다. 기본값은 켜짐이며, 신청자 번호가 대표 수신번호와 같으면 중복 발송하지 않는다.
- 필요한 Worker 환경: `SOLAPI_API_KEY`, `SOLAPI_API_SECRET`(직접 호출 모드, 기존 `SOLAPI SMS console` 워크플로가 설치한 시크릿) 또는 `SOLAPI_RELAY_URL`, `SOLAPI_RELAY_TOKEN`(중계 모드).
- **주의**: 솔라피는 2026-11 문자 전송자격인증제에 따라 문자 발송 권한이 있는 API Key에 직접 지정한 고정 공인 IP를 1개 이상 요구한다(모든 IP 허용 `0.0.0.0/0`과 클라우드 공급사 대역은 발송용 고정 IP로 인정하지 않는다). Cloudflare Worker는 공유·가변 아웃바운드 IP(예: `172.68.175.85`)를 쓰기 때문에 현재 API Key의 허용 IP에 걸리지 않으면 `허용되지 않은 IP로 접근하고 있습니다`로 거부되어 `notifyStatus=failed`가 된다. 실제 발송이 되게 하려면 고정 공인 IP를 가진 중계 서버를 아래 절차로 세우고 Worker에 중계 설정을 넣는다.

## 고정 IP 중계 서버 (`server/sms/relay-server.mjs`)

솔라피의 IP 제한을 피하려면 고정 공인 IP를 가진 서버(홈 서버·VPS·사무실 서버)에서 중계 서버를 돌리고, Cloudflare Worker는 그 서버로만 발송을 넘긴다. Node 18 이상이면 추가 패키지 없이 실행되며, 실제 솔라피 호출은 `server/sms/service.mjs`의 `solapi()`를 재사용한다.

### 동작과 안전장치

- 엔드포인트: `GET /health`(인증 없음, `{ok, configured, time}`), `POST /send`(인증·검증 후 `messages/v4/send-many/detail` 호출). `POST /`도 `/send`와 똑같이 받는다. POST가 아닌 `/send`·`/` 요청은 405, 그 밖의 경로는 404다.
- 인증: `Authorization: Bearer <SOLAPI_RELAY_TOKEN>`을 해시한 뒤 타이밍 세이프하게 비교한다. `timestamp`가 서버 시각 기준 ±5분을 벗어나면 400으로 거절해 재전송을 막는다.
- 검증: 메시지 1~20건, `to`는 휴대전화번호, `from`은 발신번호 형식이고 만료 번호 `01042668224`는 400으로 거절, 본문 2000바이트 이하, 요청 본문 64KB 이하, JSON 요청만 받는다.
- 제한: 클라이언트 IP당 분당 30건(`SOLAPI_RELAY_RATE_PER_MIN`), 전체 분당 120건(`SOLAPI_RELAY_GLOBAL_PER_MIN`), 솔라피 호출 타임아웃 25초(타임아웃이면 504).
- 응답: 솔라피 응답에서 Worker가 쓰는 필드만 돌려준다 — `{groupInfo:{groupId}, failedMessageList:[{statusCode,statusMessage}], messageList:[{messageId,statusCode}]}`. 수신번호는 되돌려주지 않는다. 솔라피 거절은 502 `{error, errorMessage}`로 돌아가고 Worker는 이를 `notifyError`에 남긴다.
- 로그: 요청 수·성공/실패·groupId·소요 시간만 남기고 전화번호·문자 내용·시크릿은 남기지 않는다. 오류 메시지에 섞인 키·토큰은 `[비공개]`로 지운다.

### 환경변수(중계 서버)

| 변수 | 필수 | 설명 |
| --- | --- | --- |
| `SOLAPI_API_KEY` | 예 | 솔라피 API Key |
| `SOLAPI_API_SECRET` | 예 | 솔라피 API Secret |
| `SOLAPI_RELAY_TOKEN` | 예 | Worker와 공유하는 Bearer 토큰. `openssl rand -hex 32` 같은 무작위 32바이트 이상 |
| `SOLAPI_RELAY_HOST` | 아니오 | 바인드 주소(기본 `127.0.0.1`). 앞단 TLS 리버스 프록시 뒤에 둔다 |
| `SOLAPI_RELAY_PORT` | 아니오 | 포트(기본 `8788`) |
| `SOLAPI_RELAY_RATE_PER_MIN` / `SOLAPI_RELAY_GLOBAL_PER_MIN` | 아니오 | 분당 요청 한도(기본 30 / 120) |

세 필수 값이 없으면 서버는 시작하지 않고 빠진 이름을 출력한다.

### 1. 고정 공인 IP 확인과 솔라피 등록

1. 중계 서버에서 `curl -s https://api.ipify.org; echo`로 아웃바운드 공인 IP를 확인한다. 홈 서버라면 공유기 WAN IP가 그 값이어야 하고, ISP에서 고정 IP(또는 고정 IP 부가서비스)를 쓰는지 확인한다. 사설 IP·유동 IP·클라우드 공용 대역은 솔라피가 고정 IP로 인정하지 않는다.
2. 솔라피 콘솔 `API Key 관리`(국내 회선 로그인·2차 인증 필요)에서 이 API Key의 허용 IP에 그 주소(`/32`)를 등록한다. `0.0.0.0/0`이나 클라우드 공급사 대역은 등록해도 발송용으로 인정되지 않는다.
3. 같은 서버에서 `curl -s http://127.0.0.1:8788/health` → `{"ok":true,"configured":true,...}` 확인.

### 2. 실행 예시

**systemd** — 환경 파일 `/etc/stargate-relay.env`(`chmod 600`, `SOLAPI_API_KEY=...` 등 위 환경변수), 유닛 `/etc/systemd/system/stargate-solapi-relay.service`:

```ini
[Unit]
Description=Stargate Solapi fixed-IP relay
After=network-online.target
Wants=network-online.target

[Service]
User=stargate
EnvironmentFile=/etc/stargate-relay.env
ExecStart=/usr/bin/node /opt/stargate/server/sms/relay-server.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

`sudo systemctl enable --now stargate-solapi-relay && journalctl -u stargate-solapi-relay -f`

**Docker** — 저장소의 `server/sms` 폴더를 읽기 전용으로 마운트:

```
docker run -d --name stargate-solapi-relay --restart unless-stopped \
  --env-file /etc/stargate-relay.env \
  -p 127.0.0.1:8788:8788 \
  -v /opt/stargate/server/sms:/app:ro \
  node:22-alpine node /app/relay-server.mjs
```

**로컬 PC·홈 서버에서 바로 시험**:

```
set -a; . /etc/stargate-relay.env; set +a
node server/sms/relay-server.mjs
```

**HTTPS 앞단**(Bearer 토큰·전화번호가 평문으로 다니지 않도록 `https://`로 노출한다). Caddy 예:

```
relay.stargateedu.co.kr {
  reverse_proxy 127.0.0.1:8788
}
```

nginx라면 `proxy_pass http://127.0.0.1:8788;`에 Let's Encrypt 인증서를 붙인다. Cloudflare Tunnel로 HTTPS를 붙여도 되지만, 솔라피가 보는 IP는 **중계 서버의 아웃바운드 공인 IP**다(인바운드 경로와 무관). 리버스 프록시 뒤에서는 모든 요청이 `127.0.0.1`에서 오므로 IP당 한도가 사실상 전체 한도처럼 동작한다.

### 3. 발송 시험(실제 문자 1건 발송)

```
curl -sS -X POST https://relay.stargateedu.co.kr/send \
  -H "Authorization: Bearer $SOLAPI_RELAY_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"timestamp\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\",\"messages\":[{\"to\":\"01042668224\",\"from\":\"01095878225\",\"text\":\"[스타게이트에듀] 고정 IP 중계 시험\",\"country\":\"82\",\"autoTypeDetect\":true}]}"
```

- 성공: `{"groupInfo":{"groupId":"..."},"failedMessageList":[],"messageList":[...]}`
- 401이면 토큰 불일치, 400이면 `timestamp`(서버 시계)·번호·만료 발신번호 확인, 502 `errorMessage`가 `허용되지 않은 IP로 접근하고 있습니다`이면 1번의 IP 등록과 서버의 아웃바운드 IP를 다시 확인한다.

### 4. Worker에 중계 설정 넣기(머지·배포 후 수동)

```
npx wrangler@4.151.0 secret put SOLAPI_RELAY_URL --config wrangler.jsonc    # 예: https://relay.stargateedu.co.kr/send
npx wrangler@4.151.0 secret put SOLAPI_RELAY_TOKEN --config wrangler.jsonc  # 중계 서버와 같은 토큰
```

- `wrangler deploy`는 기존 시크릿을 지우지 않으므로 `solapi-sms.yml`·`cloudflare-workers.yml` 배포 뒤에도 유지된다. 매 배포마다 자동으로 넣으려면 GitHub Secrets에 같은 두 값을 추가하고 해당 워크플로의 시크릿 설치 단계에 이름을 더한다(현재 워크플로에는 아직 없다).
- 설정 후 `/api/phone-consult/config`의 `notificationConfigured`가 `true`인지 확인하고, `/callback/`에서 시험 신청 1건을 접수해 Firestore 문서의 `notifyStatus`가 `sent`인지 본다.
- 중계를 끄고 원래 직접 호출로 되돌리려면 `npx wrangler@4.151.0 secret delete SOLAPI_RELAY_URL --config wrangler.jsonc`만 하면 된다(`SOLAPI_RELAY_URL`이 비면 직접 호출 경로).
- 테스트: `node --test tests/solapi-relay.test.mjs tests/cloudflare-phone-consult.test.mjs tests/solapi-sms.test.mjs`(모의 fetch로 중계 성공/실패/인증 오류/부분 실패/하위 호환 직접 호출, 중계 서버 HTTP·레이트 리밋·만료 발신번호 가드, Worker→중계 실제 HTTP 통합을 검증한다).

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
