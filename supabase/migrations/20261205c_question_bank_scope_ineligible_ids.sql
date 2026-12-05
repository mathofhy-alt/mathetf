-- [2026-12-05] 「범위 밖 문항 목록」 계산을 가볍게 — 쉰 뒤 첫 「전체」 검색에 얹히던 시간
--
-- 「전체 자료」 검색은 자료 규칙 5,739개에 안 걸리는 공개 문항(약 550개) 목록을 빼고 찾는다(question_bank_scope_ineligible).
-- 서버 인스턴스가 이 목록을 메모리에 30분만 들고 있어(fastScope.ts), 새 인스턴스가 받거나 30분이 지나면 회원의 검색 도중에 다시 계산한다.
-- 검색이 하루 30~40번인데 재계산이 하루 25번꼴 — 실제 회원의 「전체」 검색 대부분에 이 시간이 얹혀 있었다(12/5 오전 수정 전 4.5초, 수정 후 1.4초).
--
-- 예전 본문은 question_bank_candidates 를 불러 문항 행 전체(SETOF questions, 본문 글 포함 12.4만 행)를 굳힌 뒤 id 만 썼다
-- (한 번에 임시 파일 약 170MB). 여기서는 규칙 세 갈래에서 문항 id 만 모은다 → 임시 파일 0, 1.4초 → 0.45초. 결과는 같다(30가지 범위 대조 일치).
-- 이름·인자·반환형·STABLE 그대로라 서버 코드는 고칠 것이 없다.
--
-- ⚠ 규칙 세 갈래는 question_bank_candidates(20261205b_question_bank_search_speed.sql)와 같아야 한다 — 그쪽을 고치면 여기도 같이 고칠 것.
--
-- [검토 기록] 처음엔 목록을 표에 보관하고 pg_cron 으로 10분마다 다시 계산하는 안(0.02초)을 만들었으나, 예약 작업·쓰기 경로·잠금 대기라는
--   새 장치가 생기는 데 비해 이득(0.45초 → 0.02초)이 작아 이 단순한 길을 택했다. 부족해지면 그때 보관 방식을 다시 본다.
-- 되돌리기: C:\selfmade\조건검색속도_1205\rollback_scope_ineligible.sql

CREATE OR REPLACE FUNCTION public.question_bank_scope_ineligible(p_scope jsonb)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH rules AS MATERIALIZED (
  SELECT * FROM jsonb_to_recordset(p_scope) AS r(sources text[],school text,grade text,year text,semesters text[],"semesterPrefix" text,subjects text[])
 ), eligible AS (
  SELECT q.id FROM public.questions q JOIN rules r ON q.source_db_id=ANY(r.sources) AND (r.grade IS NULL OR q.grade::text=r.grade)
  UNION
  SELECT q.id FROM public.questions q JOIN rules r ON q.school=r.school AND q.year=r.year AND q.semester=ANY(r.semesters)
  WHERE r.sources IS NULL AND r.year IS NOT NULL AND r.semesters IS NOT NULL
    AND (r.grade IS NULL OR q.grade::text=r.grade)
    AND (r."semesterPrefix" IS NULL OR starts_with(q.semester,r."semesterPrefix"))
    AND (r.subjects IS NULL OR q.subject=ANY(r.subjects))
  UNION
  SELECT q.id FROM public.questions q JOIN rules r ON q.school=r.school
  WHERE r.sources IS NULL AND (r.year IS NULL OR r.semesters IS NULL)
    AND (r.grade IS NULL OR q.grade::text=r.grade)
    AND (r.year IS NULL OR q.year::text=r.year)
    AND (r.semesters IS NULL OR q.semester=ANY(r.semesters))
    AND (r."semesterPrefix" IS NULL OR starts_with(q.semester,r."semesterPrefix"))
    AND (r.subjects IS NULL OR q.subject=ANY(r.subjects))
 )
 SELECT coalesce(array_agg(q.id),'{}')
 FROM public.questions q LEFT JOIN eligible e ON e.id=q.id
 WHERE q.work_status='sorted' AND e.id IS NULL;
$function$;

REVOKE ALL ON FUNCTION public.question_bank_scope_ineligible(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_scope_ineligible(jsonb) TO service_role;
