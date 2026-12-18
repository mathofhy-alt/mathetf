-- [12/18 대표] 유형 문제집·비슷한 기출문제를 굽는 동안 카드에 실제 진행률을 보여 준다.
-- 일꾼(tools/pdf_worker/booklet.py)이 단계가 바뀔 때와 그림을 받는 동안 적고, /api/booklet?id= 가 그대로 돌려준다.
-- {pct: 지금까지, hi: 이 단계가 끝나면, stage: load|img|layout|pdf|pack|save|upload, done, total}
alter table public.booklet_jobs add column if not exists progress jsonb;
comment on column public.booklet_jobs.progress is '굽는 동안의 진행률 {pct,hi,stage,done,total} — 일꾼(booklet.py)이 적고 카드가 읽는다(12/18)';
