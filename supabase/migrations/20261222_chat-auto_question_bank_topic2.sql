-- [2026-12-22] AI로 만들기 후보 조회 — 「전체」 빠른 길 + 전용 교재 묶음 (새 이름 함수, 기존 question_bank_topic 은 그대로 둔다)
--
-- 왜:
--  1) 전용 교재(회원 전용 개인DB)가 붙은 회원은 도우미 요청이 전부 범위 규칙 갈래(question_bank_candidates, 규칙 수천 개)로 갔다.
--     qb_chat_logs 실측: 후보 조회가 있는 107건 중 54건이 이런 계정 1명, 중앙값 1,790ms(일반 회원 746ms).
--     12/5 검색(question_bank_typed 의 p_also_sources)과 같은 방식으로, 공용은 「전체 − 범위 밖 목록」, 전용은 묶음 이름(source_db_id)으로 같이 읽는다.
--  2) 기존 「전체」 갈래는 question_bank_all(SET search_path 가 붙어 안으로 풀리지 않는 함수)로 공개 문항 전부(약 12.5만 행, 임베딩 포함 모든 열)를
--     만든 뒤 걸렀다. 여기서는 questions 를 직접 읽고, 단원 조건이 있으면 unit = ANY(…) 로 먼저 좁힌다(idx_q_unit).
--     12/22 운영에서 본문을 그대로 돌려 본 값(관리 API 왕복 약 0.95초 포함, 단원 2개): 기존 함수 2.0~2.4초, 직접 읽기 1.0초.
--     같은 조건에서 두 방식의 후보 집합이 같았다(7,099행 md5 일치, 전용 묶음 포함 8,627행 일치, 단원 없는 키워드 177,423행 일치).
--
-- 기존 함수와 다른 점은 src 갈래 셋뿐이다. pool 의 조건·정렬·LIMIT·반환 열은 운영 question_bank_topic(12/22 pg_get_functiondef)과 글자 그대로 같다.
--   - p_whole 이면: 공개(sorted) 문항 − p_excluded, 그리고 p_also_sources 가 있으면 그 묶음의 전용(private) 문항 − p_excluded
--   - p_whole 이 아니면: 예전 그대로 question_bank_candidates(p_scope, p_excluded)
--   - 전용 교재 묶음에는 공개(sorted) 문항이 없어(12/22 확인: private 12,568 / sorted 0) 두 갈래가 겹치지 않는다.
--   - 제외 목록은 NOT IN (hashed) — 12/5 기록대로 NOT EXISTS 꼴은 8초 제한에 걸린 전례가 있다.
--
-- 서버 코드(src/app/api/pro/chat-generate/route.ts)는 이 함수가 없으면(PGRST202 / 42883) 예전 함수·예전 갈래로 돌아간다.
--   → 이 SQL 을 적용하기 전에 배포돼도, 적용한 뒤에도 동작한다. 적용 전에는 지금과 속도가 같다.
-- 되돌리기: DROP FUNCTION public.question_bank_topic2(jsonb,boolean,uuid[],text[],integer,integer,boolean,text[],text[],vector,integer,jsonb,text[]);
--
-- 적용 전 대조(권장, 12/5 와 같은 절차): 같은 인자로 question_bank_topic 과 이 함수를 불러 id 집합·tag_hit·kw_hit 가 같은지 본다.
--   끝 정렬에 random() 이 있어 600개를 넘는 조건은 순서·잘린 집합이 호출마다 다르다 → 600개 이하로 떨어지는 조건으로 대조한다.

CREATE OR REPLACE FUNCTION public.question_bank_topic2(p_scope jsonb, p_whole boolean, p_excluded uuid[], p_targets text[], p_min integer, p_max integer, p_include_off boolean, p_concepts text[], p_patterns text[], p_query vector, p_limit integer, p_filter jsonb DEFAULT '{}'::jsonb, p_also_sources text[] DEFAULT NULL::text[])
 RETURNS TABLE(id uuid, difficulty text, unit text, similarity double precision, tag_hit boolean, kw_hit boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  f_years text[] := CASE WHEN jsonb_typeof(p_filter->'years') = 'array' AND jsonb_array_length(p_filter->'years') > 0 THEN ARRAY(SELECT jsonb_array_elements_text(p_filter->'years')) END;
  f_kinds text[] := CASE WHEN jsonb_typeof(p_filter->'kinds') = 'array' AND jsonb_array_length(p_filter->'kinds') > 0 THEN ARRAY(SELECT jsonb_array_elements_text(p_filter->'kinds')) END;
  f_grades text[] := CASE WHEN jsonb_typeof(p_filter->'grades') = 'array' AND jsonb_array_length(p_filter->'grades') > 0 THEN ARRAY(SELECT jsonb_array_elements_text(p_filter->'grades')) END;
  f_sems text[] := CASE WHEN jsonb_typeof(p_filter->'semesters') = 'array' AND jsonb_array_length(p_filter->'semesters') > 0 THEN ARRAY(SELECT jsonb_array_elements_text(p_filter->'semesters')) END;
  f_schools text[] := CASE WHEN jsonb_typeof(p_filter->'schools') = 'array' AND jsonb_array_length(p_filter->'schools') > 0 THEN ARRAY(SELECT '%' || x || '%' FROM jsonb_array_elements_text(p_filter->'schools') x) END;
  f_qtype text := nullif(p_filter->>'qtype', '');
  f_points smallint[] := CASE WHEN jsonb_typeof(p_filter->'points') = 'array' AND jsonb_array_length(p_filter->'points') > 0 THEN ARRAY(SELECT x::smallint FROM jsonb_array_elements_text(p_filter->'points') x) END;
  -- '과목|단원' 에서 단원 이름만 — 색인(idx_q_unit)으로 먼저 좁히는 데만 쓴다. 과목|단원 짝은 pool 에서 예전 조건 그대로 다시 확인한다
  v_units text[] := ARRAY(SELECT DISTINCT split_part(t, '|', 2) FROM unnest(p_targets) AS t);
BEGIN
  RETURN QUERY
  WITH src AS (
    SELECT q.id, q.difficulty, q.unit, q.subject, q.key_concepts, q.plain_text, q.embedding_statement, q.is_off_curriculum, q.year, q.school, q.question_type, q.grade, q.semester
    FROM public.questions q
    WHERE p_whole AND q.work_status = 'sorted'
      AND q.id NOT IN (SELECT ex.id FROM unnest(p_excluded) AS ex(id) WHERE ex.id IS NOT NULL)
      AND (cardinality(p_targets) = 0 OR q.unit = ANY(v_units))
    UNION ALL
    SELECT q.id, q.difficulty, q.unit, q.subject, q.key_concepts, q.plain_text, q.embedding_statement, q.is_off_curriculum, q.year, q.school, q.question_type, q.grade, q.semester
    FROM public.questions q
    WHERE p_whole AND p_also_sources IS NOT NULL AND q.work_status = 'private' AND q.source_db_id = ANY(p_also_sources)
      AND q.id NOT IN (SELECT ex.id FROM unnest(p_excluded) AS ex(id) WHERE ex.id IS NOT NULL)
      AND (cardinality(p_targets) = 0 OR q.unit = ANY(v_units))
    UNION ALL
    SELECT c.id, c.difficulty, c.unit, c.subject, c.key_concepts, c.plain_text, c.embedding_statement, c.is_off_curriculum, c.year, c.school, c.question_type, c.grade, c.semester
    FROM public.question_bank_candidates(p_scope, p_excluded) c WHERE NOT p_whole
  ), pool AS MATERIALIZED (
    SELECT s.id, s.difficulty::text AS difficulty, s.unit::text AS unit,
           CASE WHEN p_query IS NULL THEN NULL ELSE (s.embedding_statement <=> p_query) END AS dist,
           coalesce(s.key_concepts && p_concepts, false) AS tag_hit,
           coalesce(cardinality(p_patterns) > 0 AND replace(s.plain_text, ' ', '') ILIKE ANY(p_patterns), false) AS kw_hit
    FROM src s
    WHERE (p_include_off OR s.is_off_curriculum = false)
      AND (cardinality(p_targets) = 0 OR (s.subject || '|' || s.unit) = ANY(p_targets))
      AND s.difficulty::text IN (SELECT generate_series(greatest(1, p_min), least(10, p_max))::text)
      AND (p_query IS NULL OR s.embedding_statement IS NOT NULL)
      AND (f_years IS NULL OR s.year::text = ANY(f_years))
      AND (f_kinds IS NULL OR (CASE WHEN s.school IN ('전국연합', '평가원', '수능') THEN 'mock'
                                    WHEN s.school IN ('사관학교', '경찰대학교') THEN 'special' ELSE 'school' END) = ANY(f_kinds))
      AND (f_qtype IS NULL OR s.question_type = f_qtype)
      AND (f_grades IS NULL OR s.grade::text = ANY(f_grades))
      AND (f_sems IS NULL OR s.semester = ANY(f_sems))
      AND (f_schools IS NULL OR s.school ILIKE ANY(f_schools))
      AND (f_points IS NULL OR EXISTS (SELECT 1 FROM public.question_points qp WHERE qp.question_id = s.id AND qp.points = ANY(f_points)))
  )
  SELECT pool.id, pool.difficulty, pool.unit, (1 - pool.dist)::double precision, pool.tag_hit, pool.kw_hit
  FROM pool ORDER BY pool.kw_hit DESC, pool.tag_hit DESC, pool.dist NULLS LAST, random()
  LIMIT least(600, greatest(1, p_limit));
END;
$function$;

REVOKE ALL ON FUNCTION public.question_bank_topic2(jsonb,boolean,uuid[],text[],integer,integer,boolean,text[],text[],vector,integer,jsonb,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_topic2(jsonb,boolean,uuid[],text[],integer,integer,boolean,text[],text[],vector,integer,jsonb,text[]) TO service_role;
NOTIFY pgrst, 'reload schema';
