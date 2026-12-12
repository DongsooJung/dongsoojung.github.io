/*!
 * STARGATE 카카오 로그인 설정 — 공개 클라이언트 설정만 담습니다.
 * JavaScript 키는 카카오가 공개용으로 발급하는 클라이언트 키입니다.
 * REST API 키·클라이언트 시크릿·어드민 키는 절대 이 파일에 넣지 않습니다.
 */
window.STARGATE_KAKAO = {
  appId: '1691373',
  appName: '피클메모',
  jsKey: '5d21e4367a8c23484fb6aacfcf64b3a1',
  sdkUrl: 'https://t1.kakaocdn.net/kakao_js_sdk/2.7.4/kakao.min.js',
  /* 카카오 디벨로퍼스 > 플랫폼 키 > JavaScript 키 > 카카오 로그인 리다이렉트 URI 에 등록된 주소 */
  redirectUri: 'https://stargateedu.co.kr/auth/kakao/',
  scope: 'profile_nickname',
  storageKey: 'stargate-kakao-session-v2',
  stateKey: 'stargate-kakao-state-v2',
  returnKey: 'stargate-kakao-return-v2',
  /* 로그인 후 돌아갈 기본 경로 */
  defaultReturn: '/strategy/',
  /* 로그인 세션을 유지하는 기간(일) — 카카오 리프레시 토큰(60일)보다 짧게 둡니다. */
  sessionDays: 30
};
