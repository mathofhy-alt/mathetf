-- [12/22] 제안만 — 이 파일은 그대로 실행해도 아무것도 바꾸지 않는다(DROP 은 전부 주석). 대표 승인 뒤 한 줄씩 풀어 실행한다.
--
-- 근거(12/22 조사, pg_stat_user_indexes): 아래 색인들의 사용 횟수가 0~2회.
-- ⚠ 이 통계는 서버가 다시 뜬 2026-12-10 이후 약 12일치다. 「한 번도 안 쓰였다」가 아니라 「최근 12일간 안 쓰였다」.
--    월 1회 배치·관리자 화면·scripts 폴더(original_bin_id 로 찾는 스크립트 등)는 이 기간에 안 잡혔을 수 있다.
--
-- 실행 전 다시 확인하는 조회(읽기):
--   SELECT relname, indexrelname, idx_scan, pg_size_pretty(pg_relation_size(indexrelid)) AS size
--   FROM pg_stat_user_indexes WHERE relname IN ('questions','question_images') ORDER BY idx_scan, pg_relation_size(indexrelid) DESC;
--   SELECT pg_postmaster_start_time();   -- 통계가 언제부터 쌓였는지

-- ① 지워도 되는 것(확실): idx_question_images_question_id 와 같은 열 btree(question_id) 가 겹친다. 남는 색인이 그림 조회를 그대로 받는다. (약 13MB)
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_question_images_question;

-- ② 한 달 통계 + 코드·스크립트 grep 뒤에 판단할 것(지금 지우지 말 것)
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_question_images_original_bin_id;   -- 약 29MB, scripts/refresh-math-v28.ts 등이 original_bin_id 로 찾는다
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_questions_meta;
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_questions_fragment_len;
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_questions_file_id;
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_questions_grade;
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_questions_sorted_in_curriculum;
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_questions_is_sorted;               -- 1회
-- DROP INDEX CONCURRENTLY IF EXISTS public.idx_questions_year;                    -- 2회

-- ③ 유사 문항 담당 조사 결과와 맞춰 본 뒤에만: 풀이 임베딩 HNSW(약 1.4GB). 다시 만드는 데 오래 걸린다.
-- DROP INDEX CONCURRENTLY IF EXISTS public.questions_embedding_hnsw;

-- (참고) DROP INDEX CONCURRENTLY 는 트랜잭션 안에서 못 돈다 — SQL 편집기에서 한 줄씩 따로 실행한다.
