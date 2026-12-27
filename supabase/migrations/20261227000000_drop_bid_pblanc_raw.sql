-- 나라장터 입찰공고(용역·공사) 표에서 원문 JSON을 담던 raw 컬럼을 제거한다.
-- 2026-12-27: 두 표의 raw 값은 '{}'::jsonb로 비우고 VACUUM FULL 완료(~346 MB 확보).
-- 실행 시점: 수집기의 raw 저장 중단 변경(api/_lib/bid-pblanc-core.js)이 main에 머지·배포되어
-- 수집기가 더 이상 raw를 보내지 않는 것을 확인한 뒤 SQL Editor에서 실행한다.

alter table public.bid_pblanc_servc drop column if exists raw;
alter table public.bid_pblanc_cnstwk drop column if exists raw;
