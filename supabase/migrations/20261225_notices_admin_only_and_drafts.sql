-- [12/25 대표 승인] 공지(notices) 규칙 정리.
--   1) 쓰기·수정·삭제는 운영자만 — 20261027 파일이 운영에 적용되지 않아 「로그인한 누구나 자기 이름으로 공지 쓰기」가 열려 있었고, 삭제 규칙은 아예 없어 운영자 삭제 단추도 동작하지 않았다.
--   2) Dev Story 초안(본문 머리말에 draft: true)은 운영자만 읽는다 — 화면에서만 가려 REST 로는 본문이 읽혔다.
BEGIN;
DROP POLICY IF EXISTS "Public Read" ON public.notices;
DROP POLICY IF EXISTS "Auth Insert" ON public.notices;
DROP POLICY IF EXISTS "Auth Update" ON public.notices;
DROP POLICY IF EXISTS "Users can create notices" ON public.notices;
DROP POLICY IF EXISTS "Users can update own notices" ON public.notices;
DROP POLICY IF EXISTS "Users can delete own notices" ON public.notices;
DROP POLICY IF EXISTS "Read published or admin" ON public.notices;
DROP POLICY IF EXISTS "Admin insert" ON public.notices;
DROP POLICY IF EXISTS "Admin update" ON public.notices;
DROP POLICY IF EXISTS "Admin delete" ON public.notices;
CREATE POLICY "Read published or admin" ON public.notices FOR SELECT USING (
    NOT (content LIKE '<!--devstory%' AND split_part(content, '-->', 1) LIKE '%draft: true%')
    OR (auth.jwt() ->> 'email') = 'mathofhy@naver.com'
);
CREATE POLICY "Admin insert" ON public.notices FOR INSERT WITH CHECK ((auth.jwt() ->> 'email') = 'mathofhy@naver.com');
CREATE POLICY "Admin update" ON public.notices FOR UPDATE USING ((auth.jwt() ->> 'email') = 'mathofhy@naver.com') WITH CHECK ((auth.jwt() ->> 'email') = 'mathofhy@naver.com');
CREATE POLICY "Admin delete" ON public.notices FOR DELETE USING ((auth.jwt() ->> 'email') = 'mathofhy@naver.com');
COMMIT;
NOTIFY pgrst, 'reload schema';
