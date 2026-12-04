-- [2026-12-05 대표 「조건검색이 예전에 비해 느려진 것 같아」] 시험지 만들기 조건 검색 속도
--
-- 실측(운영, 문항 12.5만):
--   「전체 자료」 유형별 검색 2.2~2.9초, 30분 넘게 쉰 뒤 첫 검색은 7초(범위 밖 목록 재계산 4.5초가 얹힘 — 12/2 이후 사흘에 약 75번)
--   「모의고사 전체」처럼 출처 연결 없는 자료를 많이 고른 검색 2.6초
--
-- 원인 1) question_bank_typed 가 plpgsql + SET search_path 라 호출 쪽 조건·정렬·LIMIT 이 함수 안으로 못 들어간다.
--   「전체」면 12만 문항을 본문 글(plain_text·stmt_text)까지 통째로 만든 뒤(임시 파일 274MB) 50개를 고른다.
--   10/19 유형별 보기 때 생긴 구조인데 그때는 문항이 4.8만이라 드러나지 않았고, 10/26 발문 열(stmt_text)이 붙으며 더 무거워졌다.
--   → LANGUAGE sql, SET 절 없이 다시 쓴다(끼워 넣기 가능). 표와 사용자 함수는 public. 으로 한정했고,
--     내장 함수·연산자(unnest, regexp_replace, = 등)는 pg_catalog 가 먼저 탐색되는 데 기댄다. SECURITY INVOKER, 실행 권한은 service_role 뿐.
--     ⚠ 이 함수에 SET 절·STRICT·SECURITY DEFINER·VOLATILE 을 붙이면 결과는 같지만 끼워 넣기가 풀려 조용히 예전 속도(2초대)로 돌아간다.
--     p_all 은 PostgREST 가 상수가 아닌 값으로 넘기므로 IF 대신 UNION ALL 두 갈래 + One-Time Filter 로 한쪽만 실행되게 한다.
--     결합(유형·발문)을 갈래마다 따로 두는 이유: 한데 묶으면 작은 범위 검색도 question_types 전체를 훑는다(+0.04초, 실측).
--     제외 목록을 NOT IN (… WHERE ex.id IS NOT NULL) 로 쓰는 이유: NOT EXISTS/LEFT JOIN 꼴은 발문 낱말 조건(추정 0.5%)과 만나면
--     Nested Loop Anti Join 이 골라져 「걸린 문항 수 × 제외 수」만큼 비교한다 — 흔한 낱말 2쪽이 8초 제한에 걸렸다(검증에서 발견).
--     NOT IN 은 hashed SubPlan 이라 추정과 무관하게 행당 한 번만 찾는다. NULL 배열·NULL 원소는 예전처럼 「제외 없음」으로 처리된다.
--
-- 원인 2) question_bank_candidates 가 출처 연결 없는 규칙(school/year/semesters — 주로 모의고사 461개)을 school 색인 하나로 읽는다.
--   모의고사는 school 값 하나에 문항이 수천 개라 규칙 하나에 4천~8천 행을 읽고 버렸다(전체 규칙 3.3초 중 2.4초).
--   → 연도·학기가 둘 다 정해진 규칙은 idx_questions_sorting(year, semester, school, …)으로 그 시험만 읽는다. 나머지 규칙은 예전 그대로.
--
-- 결과는 예전과 같다(같은 이름·인자·반환형). 대조(운영 함수 vs 새 판, 모두 일치):
--   검색 함수 — PostgREST 경유 무작위 261 + 경계 47 + 고정 29 + 낱말×제외 목록 36, SQL 수준 19개 열 27(NULL 인자 포함)
--   범위 함수 — 개별 217 + 규칙 한 개짜리 칸 조합 1,620 + 경계 18
-- 되돌리기: C:\selfmade\조건검색속도_1205\rollback.sql (수정 전 정의 그대로) 또는 20261026_question_statement.sql·20261006_private_db.sql 의 정의.

CREATE OR REPLACE FUNCTION public.question_bank_candidates(p_scope jsonb, p_excluded uuid[] DEFAULT '{}'::uuid[])
 RETURNS SETOF questions
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH rules AS MATERIALIZED (
  SELECT * FROM jsonb_to_recordset(p_scope) AS r(sources text[],school text,grade text,year text,semesters text[],"semesterPrefix" text,subjects text[])
 ), eligible AS (
  SELECT q.id, true AS by_source FROM public.questions q JOIN rules r ON q.source_db_id=ANY(r.sources) AND (r.grade IS NULL OR q.grade::text=r.grade)
  UNION
  -- 연도·학기가 둘 다 정해진 규칙: (year, semester, school) 색인으로 그 시험만
  SELECT q.id, false FROM public.questions q JOIN rules r ON q.school=r.school AND q.year=r.year AND q.semester=ANY(r.semesters)
  WHERE r.sources IS NULL AND r.year IS NOT NULL AND r.semesters IS NOT NULL
    AND (r.grade IS NULL OR q.grade::text=r.grade)
    AND (r."semesterPrefix" IS NULL OR starts_with(q.semester,r."semesterPrefix"))
    AND (r.subjects IS NULL OR q.subject=ANY(r.subjects))
  UNION
  -- 그 밖의 학교 규칙(연도나 학기가 비어 있음): 예전 그대로
  SELECT q.id, false FROM public.questions q JOIN rules r ON q.school=r.school
  WHERE r.sources IS NULL AND (r.year IS NULL OR r.semesters IS NULL)
    AND (r.grade IS NULL OR q.grade::text=r.grade)
    AND (r.year IS NULL OR q.year::text=r.year)
    AND (r.semesters IS NULL OR q.semester=ANY(r.semesters))
    AND (r."semesterPrefix" IS NULL OR starts_with(q.semester,r."semesterPrefix"))
    AND (r.subjects IS NULL OR q.subject=ANY(r.subjects))
 ), merged AS (SELECT id, bool_or(by_source) AS by_source FROM eligible GROUP BY id)
 SELECT q.* FROM public.questions q JOIN merged e ON q.id=e.id
 WHERE (q.work_status='sorted' OR (q.work_status='private' AND e.by_source)) AND NOT(q.id=ANY(p_excluded));
$function$;

-- 언어가 plpgsql → sql 로 바뀌지만 이름·인자·반환형이 같아 CREATE OR REPLACE 로 덮인다(권한 유지, SET search_path 는 사라짐 — 의도).
CREATE OR REPLACE FUNCTION public.question_bank_typed(p_scope jsonb, p_excluded uuid[] DEFAULT '{}'::uuid[], p_all boolean DEFAULT false)
 RETURNS TABLE(id uuid, question_number integer, subject text, grade text, school text, year text, semester text, difficulty text, key_concepts text[], unit text, work_status text, source_db_id text, question_type text, is_off_curriculum boolean, plain_text text, type_sort bigint, type_code text, type_offcur boolean, stmt_text text)
 LANGUAGE sql
 STABLE
AS $function$
 SELECT q.id,q.question_number,q.subject,q.grade,q.school,q.year,q.semester,q.difficulty,q.key_concepts,q.unit,q.work_status,q.source_db_id,q.question_type,q.is_off_curriculum,q.plain_text,
    t.sort_key::bigint*100 + coalesce(nullif(regexp_replace(coalesce(q.difficulty,''),'[^0-9]','','g'),'')::int,0), t.code, coalesce(d.offcur,false),
    coalesce(s.text, q.plain_text)
   FROM public.questions q
   LEFT JOIN public.question_types t ON t.question_id=q.id LEFT JOIN public.question_type_defs d ON d.unit=t.unit AND d.code=t.code
   LEFT JOIN public.question_statement s ON s.question_id=q.id
  WHERE p_all IS TRUE AND q.work_status='sorted'
    AND q.id NOT IN (SELECT ex.id FROM unnest(p_excluded) AS ex(id) WHERE ex.id IS NOT NULL)
 UNION ALL
 SELECT q.id,q.question_number,q.subject,q.grade,q.school,q.year,q.semester,q.difficulty,q.key_concepts,q.unit,q.work_status,q.source_db_id,q.question_type,q.is_off_curriculum,q.plain_text,
    t.sort_key::bigint*100 + coalesce(nullif(regexp_replace(coalesce(q.difficulty,''),'[^0-9]','','g'),'')::int,0), t.code, coalesce(d.offcur,false),
    coalesce(s.text, q.plain_text)
   FROM public.question_bank_candidates(p_scope, p_excluded) q
   LEFT JOIN public.question_types t ON t.question_id=q.id LEFT JOIN public.question_type_defs d ON d.unit=t.unit AND d.code=t.code
   LEFT JOIN public.question_statement s ON s.question_id=q.id
  WHERE p_all IS NOT TRUE;
$function$;

REVOKE ALL ON FUNCTION public.question_bank_typed(jsonb,uuid[],boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_typed(jsonb,uuid[],boolean) TO service_role;
REVOKE ALL ON FUNCTION public.question_bank_candidates(jsonb,uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_candidates(jsonb,uuid[]) TO service_role;
