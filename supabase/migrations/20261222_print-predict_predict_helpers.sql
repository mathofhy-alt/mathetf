-- [12/22] 예상문제 뽑기: 학교 목록·학교 출제 스타일 벡터를 DB 에서 한 번에 (적용 전에도 코드가 옛 방식으로 돈다)
-- 기존 함수·표·색인은 건드리지 않는다. 둘 다 읽기 전용.
-- 되돌리기: drop function public.predict_school_list(); drop function public.predict_style_vec(text, text, text);

-- 1) 공개 문항이 있는 학교 이름 목록
--    지금: /predict 페이지가 1시간마다 questions 의 school 열을 1,000행씩 약 150번 차례로 읽어 학교 1,042개를 모은다(src/app/predict/page.tsx).
--    바꿈: 색인 idx_q_filter(work_status, school, …)를 학교 이름마다 한 번씩만 짚는다(건너뛰며 읽기) → 요청 1번.
--    12/22 운영에서 대조: distinct 로 센 것과 개수(1,042)·내용(md5)이 같음.
create or replace function public.predict_school_list()
returns text[]
language sql
stable
set search_path = public
as $$
  with recursive t as (
    (select q.school from public.questions q
      where q.work_status = 'sorted' and q.school is not null and q.school <> ''
      order by q.school limit 1)
    union all
    select (select q.school from public.questions q
             where q.work_status = 'sorted' and q.school > t.school
             order by q.school limit 1)
      from t
     where t.school is not null
  )
  select coalesce(array_agg(t.school order by t.school), '{}'::text[]) from t where t.school is not null;
$$;

revoke all on function public.predict_school_list() from public, anon, authenticated;
grant execute on function public.predict_school_list() to service_role;

-- 2) 학교 출제 스타일 벡터(문항 임베딩 평균)
--    지금: 서버가 임베딩 200행(행당 글자 약 19,000자 → 약 3.8MB)을 받아 자바스크립트로 평균 낸 뒤 다시 DB 로 보낸다(src/app/api/predict/generate/route.ts).
--    바꿈: DB 에서 평균만 돌려준다. 기준은 지금과 같다 — 조건(학교·학년·학기)에 맞는 200행의 평균, 하나도 없으면 학교 전체에서 200행.
--    (지금도 정렬 없이 200행이라 어느 200행인지는 정해져 있지 않다. 그 점도 같다.)
create or replace function public.predict_style_vec(p_school text, p_grade text default null, p_semester text default null)
returns vector
language sql
stable
set search_path = public
as $$
  select coalesce(
    (select avg(s.embedding) from (
       select q.embedding from public.questions q
        where q.school = p_school and q.work_status = 'sorted'
          and (p_semester is null or q.semester = p_semester)
          and (p_grade is null or q.grade = p_grade)
        limit 200) s),
    (select avg(s.embedding) from (
       select q.embedding from public.questions q
        where q.school = p_school and q.work_status = 'sorted'
        limit 200) s)
  );
$$;

revoke all on function public.predict_style_vec(text, text, text) from public, anon, authenticated;
grant execute on function public.predict_style_vec(text, text, text) to service_role;

notify pgrst, 'reload schema';
