-- [12/22] 사이트 통계: 「기출 보유 학교」 세기를 DB 에서 한 번에 (적용 전에도 코드가 옛 방식으로 돈다)
--
-- 지금: getSiteStats(src/lib/stats.ts)가 exam_materials(약 2.4만 행)를 1,000행씩 약 25번 차례로 읽어 학교별로 센다.
--       홈·/teacher 재생성, /api/questions/facets, 프린트 변형 비로그인 화면이 모두 이 비용을 낸다.
-- 바꿈: 학교별 자료 수를 [학교, 개수] 배열 하나로 돌려준다(값 하나라 1,000행 한도에 걸리지 않는다).
--       기준은 지금과 같다 — school <> 'DELETED', content_type 이 '해설'·'개인DB'. 시험 종류(평가원 등) 빼기는 코드(NOT_A_SCHOOL)가 그대로 한다.
--       순서도 지금과 같다 — id 순으로 읽을 때 학교가 처음 나오는 순서(개수가 같은 학교끼리의 「상위 12개」 순서가 달라지지 않게).
-- 기존 함수·표는 건드리지 않는다. 읽기 전용. 되돌리기: drop function public.site_school_counts();

create or replace function public.site_school_counts()
returns jsonb
language sql
stable
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_array(s.school, s.n) order by s.first_id), '[]'::jsonb)
    from (
      select m.school, count(*) as n, (array_agg(m.id order by m.id))[1] as first_id
        from public.exam_materials m
       where m.school <> 'DELETED' and m.school <> ''
         and m.content_type in ('해설', '개인DB')
       group by m.school
    ) s;
$$;

revoke all on function public.site_school_counts() from public, anon, authenticated;
grant execute on function public.site_school_counts() to service_role;

notify pgrst, 'reload schema';
