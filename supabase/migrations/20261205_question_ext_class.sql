-- [12/5] 유사 창 「확장 문항」 탭 분류 (12/4 대표 「다 분류하고 배포」)
--   확장 후보(재정렬 70~89점, 같은 단원, 상위 10개)를 코덱스가 원본과 비교해 분류한 결과.
--   question_id = 원본(기준) 문항, items = [[후보id, kind, level, change], ...]
--     kind  : num(숫자만) / cond(조건 바꿈) / ask(묻는 것 바꿈) / both(결합) / same(그대로) / diff(다름)
--     level : easy(원본보다 쉬움) / same(비슷) / hard(원본보다 어려움)
--     change: 바꾼 점 한 줄(코덱스 서술)
--   question_similar 에 basis 로 섞지 않은 까닭: 그 표를 통째로 내려받는 스크립트(유사 시험지 Top5 등)가 이 분류까지 받게 된다.
--   적재: C:\selfmade\유사분류_전체_1204\load_ext_class.py
CREATE TABLE IF NOT EXISTS public.question_ext_class (
    question_id uuid PRIMARY KEY REFERENCES public.questions(id) ON DELETE CASCADE,
    items       jsonb NOT NULL,
    computed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.question_ext_class ENABLE ROW LEVEL SECURITY;  -- 정책 없음 = 서비스 롤만 접근(10/26 비로그인 차단과 같은 방식)

-- 재정렬(rerank) 목록이 다시 저장되거나 지워지면(재재정렬·같은 id 교체 공정) 그 문항의 분류는 낡은 것 → 지운다.
--   분류가 없으면 화면은 예전처럼 70~89점 전부를 딱지 없이 보여 준다(12/5 검토: 낡은 분류가 새 후보를 가리던 문제).
--   similar_rerank_save.py(merge-duplicates upsert = UPDATE)와 교체 공정의 question_similar DELETE 를 한곳에서 잡는다.
CREATE OR REPLACE FUNCTION public.drop_stale_ext_class() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    DELETE FROM public.question_ext_class WHERE question_id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.question_id ELSE NEW.question_id END);
    RETURN NULL;
END $$;
-- DELETE 트리거의 WHEN 은 NEW 를 못 쓰므로 둘로 나눈다
DROP TRIGGER IF EXISTS question_similar_rerank_drops_ext ON public.question_similar;
DROP TRIGGER IF EXISTS question_similar_rerank_del_drops_ext ON public.question_similar;
CREATE TRIGGER question_similar_rerank_drops_ext
    AFTER INSERT OR UPDATE ON public.question_similar
    FOR EACH ROW WHEN (NEW.basis = 'rerank')
    EXECUTE FUNCTION public.drop_stale_ext_class();
CREATE TRIGGER question_similar_rerank_del_drops_ext
    AFTER DELETE ON public.question_similar
    FOR EACH ROW WHEN (OLD.basis = 'rerank')
    EXECUTE FUNCTION public.drop_stale_ext_class();
