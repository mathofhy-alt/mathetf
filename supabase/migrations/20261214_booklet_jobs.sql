-- [12/14 대표 승인] 학생용 파생상품 굽기 대기표 — 학교별 유형 문제집(booklet)·비슷한 기출문제 한 회분(similar).
-- 사이트가 pending 을 넣으면 아이윈브 일꾼(tools/pdf_worker/booklet.py)이 구워 서점 책(store_books) 한 권으로 등록하고 ready 로 적는다.
-- 같은 구성(set_hash)은 한 번만 굽고, 그 뒤 구매자는 저장된 책을 그대로 산다. 기존 표는 건드리지 않는다.
create table if not exists public.booklet_jobs (
    id uuid primary key default gen_random_uuid(),
    kind text not null check (kind in ('booklet', 'similar')),
    set_hash text not null unique,
    school text not null,
    grade text,
    units text[] not null default '{}',
    exam_id uuid,
    question_ids uuid[] not null,
    status text not null default 'pending' check (status in ('pending', 'working', 'ready', 'error')),
    error text,
    book_id uuid references public.store_books(id) on delete set null,
    n_questions integer,
    pages integer,
    sec numeric,
    worker text,
    requested_by uuid,
    created_at timestamptz not null default now(),
    started_at timestamptz,
    done_at timestamptz
);
create index if not exists booklet_jobs_pending_idx on public.booklet_jobs (status, created_at);
create index if not exists booklet_jobs_school_idx on public.booklet_jobs (school, kind);
alter table public.booklet_jobs enable row level security;   -- 정책 없음: 서버(서비스 키)만 읽고 쓴다
