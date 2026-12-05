-- [2026-12-05] 「공용 자료 전부 + 내 전용 교재」 검색도 빠른 길로 — 운영자(대표)·전용 교재 보유 회원
--
-- 미선택 검색은 「쓸 수 있는 자료 전부」다. 전용 교재(회원 전용 개인DB, work_status='private')가 붙은 계정은 그 묶음까지 포함되는데,
-- 빠른 길(p_all = 공개 문항 전부 − 범위 밖 목록)은 공개 문항만 다뤄서 이런 계정은 규칙 수천 개를 하나하나 푸는 범위 길로 갔다.
-- 운영자 계정은 전용 교재 37권(2,622묶음)이 전부 붙어 규칙 8,361개 — 12/5 오전 수정 뒤에도 검색 한 번에 2.5~3.4초였다(일반 회원 0.7초).
--
-- 고침: 넷째 인자 p_also_sources(전용 교재 묶음 이름들)를 받아, p_all 일 때 셋째 갈래로 그 묶음의 전용 문항을 같이 낸다.
--   - 전용 교재 묶음에는 공개(sorted) 문항이 없어(12/5 확인: 0개) 첫 갈래(공개 전부)와 겹치지 않는다.
--   - 표를 직접 읽는 갈래라 호출 쪽 조건(단원 등)이 안으로 들어간다. 묶음 이름은 idx_questions_source_db_id 색인으로 찾는다.
--   - 결과는 예전 범위 길과 같다(25사례 대조 일치). 운영자 꼴 3.1초 → 0.7~1.1초.
-- 인자를 안 주면(NULL) 예전과 똑같이 동작한다 — 지금 배포된 서버 코드(인자 3개로 부름)는 그대로 돈다(무작위 254 + 경계 47 + 전체 열 23 대조 일치).
-- 인자 목록이 바뀌므로 예전 함수를 지우고 새로 만든다(이름이 같은 함수가 둘이면 PostgREST 가 고르지 못한다). 권한은 다시 준다.
--
-- ⚠ 20261205b 의 주의 그대로: 이 함수에 SET 절·STRICT·SECURITY DEFINER·VOLATILE 을 붙이면 끼워 넣기가 풀려 조용히 느려진다.
-- 되돌리기: C:\selfmade\조건검색속도_1205\rollback_typed_p4.sql (인자 3개짜리 12/5 오전 정의)

DROP FUNCTION IF EXISTS public.question_bank_typed(jsonb, uuid[], boolean);
CREATE OR REPLACE FUNCTION public.question_bank_typed(p_scope jsonb, p_excluded uuid[] DEFAULT '{}'::uuid[], p_all boolean DEFAULT false, p_also_sources text[] DEFAULT NULL::text[])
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
  WHERE p_all IS NOT TRUE
 UNION ALL
 SELECT q.id,q.question_number,q.subject,q.grade,q.school,q.year,q.semester,q.difficulty,q.key_concepts,q.unit,q.work_status,q.source_db_id,q.question_type,q.is_off_curriculum,q.plain_text,
    t.sort_key::bigint*100 + coalesce(nullif(regexp_replace(coalesce(q.difficulty,''),'[^0-9]','','g'),'')::int,0), t.code, coalesce(d.offcur,false),
    coalesce(s.text, q.plain_text)
   FROM public.questions q
   LEFT JOIN public.question_types t ON t.question_id=q.id LEFT JOIN public.question_type_defs d ON d.unit=t.unit AND d.code=t.code
   LEFT JOIN public.question_statement s ON s.question_id=q.id
  WHERE p_all IS TRUE AND p_also_sources IS NOT NULL AND q.work_status='private' AND q.source_db_id=ANY(p_also_sources)
    AND q.id NOT IN (SELECT ex.id FROM unnest(p_excluded) AS ex(id) WHERE ex.id IS NOT NULL);
$function$;

REVOKE ALL ON FUNCTION public.question_bank_typed(jsonb,uuid[],boolean,text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.question_bank_typed(jsonb,uuid[],boolean,text[]) TO service_role;
NOTIFY pgrst, 'reload schema';
