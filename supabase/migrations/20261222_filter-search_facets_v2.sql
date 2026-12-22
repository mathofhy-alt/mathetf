-- [12/22] 시험지출제 단원·개념 목록에 「개념별 문항 수」와 「단원 문항 수」를 같이 준다 (새 이름의 함수 2개 추가, 옛 함수는 그대로 둔다).
--
-- 왜: 조건판(FilterSidebar)의 개념 태그 「그 단원의 5% 이상(최소 2회) 나온 것만」 규칙은 문항별 줄을 세도록 짜여 있는데,
--     10/1 속도 개선 때 question_bank_facets / question_bank_facets_all 이 (과목·단원·교과외)마다 한 줄 + 개념 중복 없는 배열로 바뀌었다.
--     그래서 모든 개념의 횟수가 1 이 되어 규칙이 한 번도 통과하지 못하고, 항상 「가나다순 앞 8개」만 보였다(단원당 9개째부터는 사라짐).
-- 무엇: 옛 함수의 반환(subject, unit, is_off_curriculum, key_concepts)에 두 칸을 더한다.
--     total          = 그 줄(과목·단원·교과외)의 문항 수
--     concept_counts = { "개념": 그 개념이 붙은 문항 수 }
--     key_concepts 는 옛 함수와 같은 값(가나다순, 중복 없음) — 옛 화면·AI 도우미(chat-generate)는 이 칸만 읽는다.
-- 대조(12/22 운영, 읽기 전용): 「전체」(교과외 제외) 116줄 · 화홍고등학교 2025(규칙 2개 겹침, 교과외 포함) 34줄 모두 key_concepts 가 옛 함수와 같고,
--     total 의 합이 문항 수와 같았다(149,070 / 159).
-- 속도(12/22 운영, 「전체」 교과외 제외, 관리 API 왕복 포함): 옛 함수 1.75초 / 새 함수 2.0초 — 약 0.25초 더 든다(결과는 서버가 10분 기억).
--     개념별 수는 count(*) 로 센다. pool 은 문항마다 한 줄이라, 한 문항에 같은 개념이 두 번 적힌 경우에만 1 더 세는데 운영에 그런 문항은 0개다(12/22 확인).
--     count(DISTINCT id) 로 쓰면 값은 같고 0.7초 더 느렸다.
-- 응답 크기: 「전체」 기준 45KB → 93KB(압축 전). 자료를 골랐을 때는 그보다 훨씬 작다.
-- 적용 순서: 코드가 먼저 나가도 된다 — 서버(lib/questions/fastScope.ts)는 _v2 가 없으면(PGRST202 / 42883) 옛 함수로 떨어지고, 화면은 건수가 없으면 지금 동작 그대로다.
--     적용 뒤 10분 안에(인스턴스별 「함수 없음」 기억 시간) 새 함수로 넘어간다.
-- 되돌리기: DROP FUNCTION public.question_bank_facets_v2(jsonb, boolean); DROP FUNCTION public.question_bank_facets_all_v2(uuid[], boolean);

CREATE OR REPLACE FUNCTION public.question_bank_facets_v2(p_scope jsonb, p_include_off boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH pool AS MATERIALIZED (
  SELECT q.id,q.subject,q.unit,q.is_off_curriculum,q.key_concepts,
         count(*) OVER (PARTITION BY q.subject,q.unit,q.is_off_curriculum) AS total
  -- 범위 규칙이 겹치면 같은 문항이 두 번(출처 지정 / 학교 조건) 나올 수 있다 → 문항마다 한 줄로 묶는다(옛 함수는 DISTINCT 로 가려졌다)
  FROM (SELECT id, bool_or(by_source) AS by_source FROM public.question_bank_eligible_ids(p_scope) GROUP BY id) e
  JOIN public.questions q ON q.id=e.id
  WHERE (q.work_status='sorted' OR (q.work_status='private' AND e.by_source)) AND (p_include_off OR q.is_off_curriculum=false)
 ), counted AS (
  SELECT subject,unit,is_off_curriculum,concept,max(total) AS total,count(*) AS n
  FROM pool LEFT JOIN LATERAL unnest(key_concepts) concept ON true
  GROUP BY subject,unit,is_off_curriculum,concept
 ), grouped AS (
  SELECT subject,unit,is_off_curriculum,
         coalesce(array_agg(concept ORDER BY concept) FILTER(WHERE concept IS NOT NULL),'{}') AS key_concepts,
         max(total)::int AS total,
         coalesce(jsonb_object_agg(concept,n) FILTER(WHERE concept IS NOT NULL),'{}'::jsonb) AS concept_counts
  FROM counted GROUP BY subject,unit,is_off_curriculum
 ) SELECT coalesce(jsonb_agg(to_jsonb(grouped)),'[]') FROM grouped;
$function$;

CREATE OR REPLACE FUNCTION public.question_bank_facets_all_v2(p_excluded uuid[] DEFAULT '{}'::uuid[], p_include_off boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH pool AS MATERIALIZED (
  SELECT q.id,q.subject,q.unit,q.is_off_curriculum,q.key_concepts,
         count(*) OVER (PARTITION BY q.subject,q.unit,q.is_off_curriculum) AS total
  FROM public.questions q
  WHERE q.work_status='sorted' AND q.id NOT IN (SELECT ex.id FROM unnest(p_excluded) AS ex(id) WHERE ex.id IS NOT NULL)
    AND (p_include_off OR q.is_off_curriculum=false)
 ), counted AS (
  SELECT subject,unit,is_off_curriculum,concept,max(total) AS total,count(*) AS n
  FROM pool LEFT JOIN LATERAL unnest(key_concepts) concept ON true
  GROUP BY subject,unit,is_off_curriculum,concept
 ), grouped AS (
  SELECT subject,unit,is_off_curriculum,
         coalesce(array_agg(concept ORDER BY concept) FILTER(WHERE concept IS NOT NULL),'{}') AS key_concepts,
         max(total)::int AS total,
         coalesce(jsonb_object_agg(concept,n) FILTER(WHERE concept IS NOT NULL),'{}'::jsonb) AS concept_counts
  FROM counted GROUP BY subject,unit,is_off_curriculum
 ) SELECT coalesce(jsonb_agg(to_jsonb(grouped)),'[]') FROM grouped;
$function$;

-- 옛 함수와 같은 권한(운영 proacl 확인: postgres·service_role 만 실행)
REVOKE ALL ON FUNCTION public.question_bank_facets_v2(jsonb, boolean), public.question_bank_facets_all_v2(uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_facets_v2(jsonb, boolean), public.question_bank_facets_all_v2(uuid[], boolean) TO service_role;

-- PostgREST 가 새 함수를 바로 알도록
NOTIFY pgrst, 'reload schema';

-- 적용 뒤 확인(읽기):
--   SELECT jsonb_array_length(public.question_bank_facets_all_v2('{}'::uuid[], false));           -- 옛 함수와 같은 줄 수
--   SELECT x FROM jsonb_array_elements(public.question_bank_facets_all_v2('{}'::uuid[], false)) x WHERE x->>'unit'='등차등비수열' LIMIT 1;   -- total·concept_counts 가 보이면 됨
