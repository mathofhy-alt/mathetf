-- [2026-12-05 대표 「어차피 해결해야 하는 거라면 지금 하자」] 단원 목록·전용 교재 묶음 목록을 가볍게
--
-- 1) question_bank_eligible_ids(새 함수): 범위 규칙에 걸리는 문항 id(+출처 지정 여부)만 돌려준다.
--    ⚠ 규칙 세 갈래는 question_bank_candidates(20261205b)·question_bank_scope_ineligible(20261205c)와 같아야 한다 — 한 곳을 고치면 세 곳 다.
-- 2) question_bank_facets(단원 목록, 자료를 골랐을 때): 예전엔 question_bank_candidates 로 문항 행 전체를 굳힌 뒤(임시 파일 343MB) 단원·개념을 모았다.
--    자료를 5천 개 넘게 직접 고르면 2.3초, 식은 상태에선 6.7~7.9초로 8초 제한에 걸려 503 이 났다. id 와 필요한 열만 읽는다 → 1.8초(임시 파일 27MB).
-- 3) question_bank_facets_all(단원 목록, 전체): question_bank_all 이 문항 행 전체를 굳히던 것을 표에서 필요한 열만 직접 읽는다 → 1.2초 → 0.5초.
--    2)·3) 모두 개념 태그를 고유값부터 모은 뒤 배열로 만든다(array_agg(DISTINCT …) 와 같은 결과·같은 순서).
-- 4) private_bundle_counts(새 함수): 회원 전용 문항의 묶음별 문항 수를 한 번에. 예전엔 서버가 교재마다 따로 훑어서(lib/questions/privateDb.ts bundlesUnder),
--    전용 교재 37권이 전부 붙는 운영자 계정은 식은 인스턴스에서 자료 목록이 4초 걸렸다.
-- 결과는 예전과 같다(같은 이름·인자·반환형). 대조: 단원 목록 21 + 전체 8 + 묶음 수 1 = 30가지 모두 일치.
-- 되돌리기: C:/selfmade/조건검색속도_1205/rollback_e.sql (question_bank_facets·question_bank_facets_all 의 예전 정의). 새 함수 둘은 남아 있어도 해가 없다.

CREATE OR REPLACE FUNCTION public.question_bank_eligible_ids(p_scope jsonb)
 RETURNS TABLE(id uuid, by_source boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH rules AS MATERIALIZED (
  SELECT * FROM jsonb_to_recordset(p_scope) AS r(sources text[],school text,grade text,year text,semesters text[],"semesterPrefix" text,subjects text[])
 ), eligible AS (
  SELECT q.id, true AS by_source FROM public.questions q JOIN rules r ON q.source_db_id=ANY(r.sources) AND (r.grade IS NULL OR q.grade::text=r.grade)
  UNION
  SELECT q.id, false FROM public.questions q JOIN rules r ON q.school=r.school AND q.year=r.year AND q.semester=ANY(r.semesters)
  WHERE r.sources IS NULL AND r.year IS NOT NULL AND r.semesters IS NOT NULL
    AND (r.grade IS NULL OR q.grade::text=r.grade)
    AND (r."semesterPrefix" IS NULL OR starts_with(q.semester,r."semesterPrefix"))
    AND (r.subjects IS NULL OR q.subject=ANY(r.subjects))
  UNION
  SELECT q.id, false FROM public.questions q JOIN rules r ON q.school=r.school
  WHERE r.sources IS NULL AND (r.year IS NULL OR r.semesters IS NULL)
    AND (r.grade IS NULL OR q.grade::text=r.grade)
    AND (r.year IS NULL OR q.year::text=r.year)
    AND (r.semesters IS NULL OR q.semester=ANY(r.semesters))
    AND (r."semesterPrefix" IS NULL OR starts_with(q.semester,r."semesterPrefix"))
    AND (r.subjects IS NULL OR q.subject=ANY(r.subjects))
 )
 SELECT e.id, bool_or(e.by_source) FROM eligible e GROUP BY e.id;
$function$;

CREATE OR REPLACE FUNCTION public.question_bank_facets(p_scope jsonb, p_include_off boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH pool AS MATERIALIZED (
  SELECT q.subject,q.unit,q.is_off_curriculum,q.key_concepts
  FROM public.question_bank_eligible_ids(p_scope) e JOIN public.questions q ON q.id=e.id
  WHERE (q.work_status='sorted' OR (q.work_status='private' AND e.by_source)) AND (p_include_off OR q.is_off_curriculum=false)
 ), grouped AS (
  SELECT subject,unit,is_off_curriculum,coalesce(array_agg(concept ORDER BY concept) FILTER(WHERE concept IS NOT NULL),'{}') AS key_concepts
  FROM (SELECT DISTINCT subject,unit,is_off_curriculum,concept FROM pool LEFT JOIN LATERAL unnest(key_concepts) concept ON true) d
  GROUP BY subject,unit,is_off_curriculum
 ) SELECT coalesce(jsonb_agg(to_jsonb(grouped)),'[]') FROM grouped;
$function$;

CREATE OR REPLACE FUNCTION public.question_bank_facets_all(p_excluded uuid[] DEFAULT '{}'::uuid[], p_include_off boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH pool AS MATERIALIZED (
  SELECT q.subject,q.unit,q.is_off_curriculum,q.key_concepts FROM public.questions q
  WHERE q.work_status='sorted' AND q.id NOT IN (SELECT ex.id FROM unnest(p_excluded) AS ex(id) WHERE ex.id IS NOT NULL)
    AND (p_include_off OR q.is_off_curriculum=false)
 ), grouped AS (
  SELECT subject,unit,is_off_curriculum,coalesce(array_agg(concept ORDER BY concept) FILTER(WHERE concept IS NOT NULL),'{}') AS key_concepts
  FROM (SELECT DISTINCT subject,unit,is_off_curriculum,concept FROM pool LEFT JOIN LATERAL unnest(key_concepts) concept ON true) d
  GROUP BY subject,unit,is_off_curriculum
 ) SELECT coalesce(jsonb_agg(to_jsonb(grouped)),'[]') FROM grouped;
$function$;

CREATE OR REPLACE FUNCTION public.private_bundle_counts()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT coalesce(jsonb_object_agg(t.source_db_id, t.n), '{}'::jsonb)
 FROM (SELECT q.source_db_id, count(*) AS n FROM public.questions q WHERE q.work_status='private' AND q.source_db_id IS NOT NULL GROUP BY q.source_db_id) t;
$function$;

REVOKE ALL ON FUNCTION public.question_bank_eligible_ids(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_eligible_ids(jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.question_bank_facets(jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_facets(jsonb,boolean) TO service_role;
REVOKE ALL ON FUNCTION public.question_bank_facets_all(uuid[],boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_facets_all(uuid[],boolean) TO service_role;
REVOKE ALL ON FUNCTION public.private_bundle_counts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.private_bundle_counts() TO service_role;
