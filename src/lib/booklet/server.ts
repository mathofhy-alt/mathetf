import 'server-only';
import crypto from 'crypto';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { SUBJECT_UNITS } from '@/lib/curriculum';
import { BOOKLET_MIN_QUESTIONS, BOOKLET_PRICE_PER_QUESTION, BOOKLET_SUBJECTS, BOOKLET_YEARS, bookletSubjectOf, SIMILAR_MIN_QUESTIONS, SIMILAR_MIN_SCORE } from './config';
import { buildSourceDbId } from '@/lib/examKey';

export type BookletUnit = { unit: string; n: number; low: number; high: number };
type Row = { id: string; unit: string | null; difficulty: string | null; subject?: string | null };

// 단원 순서 = 교육과정 순서(과목 이름이 바뀌어도 단원 이름은 같다 — 단원 이름으로만 묶는다).
const UNIT_ORDER = [...new Set(Object.values(SUBJECT_UNITS).flat())];
const rank = (unit: string) => { const i = UNIT_ORDER.indexOf(unit); return i < 0 ? 999 : i; };
const fromYear = () => new Date(Date.now() + 9 * 3600_000).getUTCFullYear() - (BOOKLET_YEARS - 1);
export const bookletGrade = (grade: unknown) => { const g = String(grade ?? '').replace(/[^1-3]/g, ''); return g ? `고${g[0]}` : null; };

// by.grade: 그 학년만(시험지 상세 카드) / by.subject: 학년을 가리지 않고 그 과목만(/booklet — 자사고처럼 진도가 학년과 안 맞는 학교가 있다) / 둘 다 없으면 전부.
type By = { grade?: string | null; subject?: string | null };
async function schoolRows(school: string, by: By): Promise<Row[]> {
    const sb = createAdminClient(); const rows: Row[] = [];
    const years = Array.from({ length: BOOKLET_YEARS }, (_, i) => String(fromYear() + i));
    for (let from = 0; ; from += 1000) {
        let query = sb.from('questions').select('id,unit,difficulty,subject').eq('school', school);
        if (by.grade) query = query.eq('grade', by.grade);
        const { data, error } = await query.eq('work_status', 'sorted').in('year', years).order('id').range(from, from + 999);
        if (error) throw new Error('문항을 불러오지 못했습니다.');
        rows.push(...(data || []));
        if (!data || data.length < 1000) break;
    }
    return rows.filter(r => r.unit && /^[1-9]$/.test(String(r.difficulty ?? '')) && (!by.subject || bookletSubjectOf(r.unit, r.subject) === by.subject));
}

/** 그 학교가 최근 4개년에 낸 문항 수를 과목별로(전 학년). 문제집을 만들 수 있는 과목만. */
export async function bookletSubjects(school: string): Promise<{ label: string; old: string; n: number }[]> {
    const n = new Map<string, number>();
    for (const r of await schoolRows(school, {})) { const k = bookletSubjectOf(r.unit, r.subject); if (k) n.set(k, (n.get(k) || 0) + 1); }
    return BOOKLET_SUBJECTS.map(x => ({ label: x.label, old: x.old, n: n.get(x.label) || 0 })).filter(x => x.n >= BOOKLET_MIN_QUESTIONS);
}

/** 그 학교·학년의 최근 4개년 문항을 단원별로 센다(교육과정 순서). */
export async function bookletUnits(school: string, by: By): Promise<BookletUnit[]> {
    const map = new Map<string, BookletUnit>();
    for (const r of await schoolRows(school, by)) {
        const u = map.get(r.unit!) || { unit: r.unit!, n: 0, low: 0, high: 0 };
        u.n++; if (Number(r.difficulty) <= 5) u.low++; else u.high++;
        map.set(r.unit!, u);
    }
    return [...map.values()].sort((a, b) => rank(a.unit) - rank(b.unit));
}

export type BookletProgress = { pct: number; hi?: number; stage?: string; done?: number; total?: number };
export type BookletState = { id: string; status: 'pending' | 'working' | 'ready' | 'error'; slug?: string; price?: number; questions?: number; ahead?: number; progress?: BookletProgress };

// [12/18] 일꾼이 적은 진행률(booklet_jobs.progress). 칸이 없거나 값이 이상하면 없는 것으로 본다(화면은 퍼센트 없이 기다린다).
function progressOf(job: any): BookletProgress | undefined {
    const p = job?.progress; const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    if (!p || typeof p !== 'object' || num(p.pct) === undefined) return undefined;
    return { pct: Math.max(0, Math.min(99, p.pct)), hi: num(p.hi), stage: typeof p.stage === 'string' ? p.stage.slice(0, 12) : undefined, done: num(p.done), total: num(p.total) };
}

async function stateOf(job: any): Promise<BookletState> {
    const sb = createAdminClient();
    if (job.status === 'ready' && job.book_id) {
        const { data: book } = await sb.from('store_books').select('slug,price,published').eq('id', job.book_id).maybeSingle();
        // 값은 사이트가 정한다 — 일꾼이 옛 단가로 등록했으면 지금 단가로 맞춘다.
        const want = job.kind === 'booklet' && job.n_questions ? job.n_questions * BOOKLET_PRICE_PER_QUESTION : null;
        if (book && want !== null && book.price !== want) { await sb.from('store_books').update({ price: want }).eq('id', job.book_id); book.price = want; }
        if (book?.published && book.price !== null) return { id: job.id, status: 'ready', slug: book.slug, price: book.price, questions: job.n_questions ?? undefined };
        return { id: job.id, status: 'error' };
    }
    if (job.status === 'pending') {
        const { count } = await sb.from('booklet_jobs').select('id', { count: 'exact', head: true }).in('status', ['pending', 'working']).lt('created_at', job.created_at);
        return { id: job.id, status: 'pending', ahead: count || 0 };
    }
    if (job.status === 'working') return { id: job.id, status: 'working', progress: progressOf(job) };
    return { id: job.id, status: job.status };
}

/** 고른 단원으로 문제집 굽기를 맡긴다. 같은 구성이 이미 있으면 그 작업을 돌려준다(두 번 굽지 않는다). */
// [12/19 대표] subject 를 주면 학년 없이 그 과목 문항만(전 학년) 묶는다. 작업의 grade 칸에는 과목 이름을 적는다(일꾼이 표지·책 이름에 그대로 쓴다).
export async function requestBooklet(userId: string, school: string, grade: string | null, units: string[], subject?: string): Promise<BookletState> {
    if (!grade && !BOOKLET_SUBJECTS.some(x => x.label === subject)) throw new BookletError('과목을 골라 주세요.', 400);
    const all = await schoolRows(school, grade ? { grade } : { subject });
    const picked = [...new Set(units)].filter(u => all.some(r => r.unit === u)).sort((a, b) => rank(a) - rank(b));
    const ids = all.filter(r => picked.includes(r.unit!)).map(r => r.id).sort();
    if (!picked.length || ids.length < BOOKLET_MIN_QUESTIONS) throw new BookletError(`${BOOKLET_MIN_QUESTIONS}문항(${(BOOKLET_MIN_QUESTIONS * BOOKLET_PRICE_PER_QUESTION).toLocaleString()}원) 이상이 되도록 단원을 더 골라 주세요.`, 400);
    const set_hash = crypto.createHash('sha256').update(['booklet', school, grade || subject, picked.join(','), ids.join(',')].join('|')).digest('hex');
    return enqueue(userId, set_hash, { kind: 'booklet', school, grade: grade || subject, units: picked, question_ids: ids });
}

/** 같은 구성(set_hash)이 있으면 그 작업을, 없으면 새 작업을 줄에 세우고 상태를 돌려준다. */
async function enqueue(userId: string, set_hash: string, row: Record<string, unknown>): Promise<BookletState> {
    const sb = createAdminClient();
    const find = async () => (await sb.from('booklet_jobs').select('*').eq('set_hash', set_hash).maybeSingle()).data;
    let job = await find();
    if (!job) {
        // 한 사람이 동시에 여러 권을 굽게 두지 않는다(일꾼 한 대).
        const { count } = await sb.from('booklet_jobs').select('id', { count: 'exact', head: true }).eq('requested_by', userId).in('status', ['pending', 'working']);
        if ((count || 0) >= 1) throw new BookletError('앞서 요청한 문제집을 만들고 있습니다. 끝난 뒤 다시 시도해 주세요.', 429);
        const { error } = await sb.from('booklet_jobs').insert({ ...row, set_hash, requested_by: userId });
        if (error && error.code !== '23505') throw new Error('문제집 요청을 접수하지 못했습니다.');
        job = await find();
        if (!job) throw new Error('문제집 요청을 접수하지 못했습니다.');
    } else if (job.status === 'error' || (job.status === 'ready' && !job.book_id) || (job.status === 'working' && Date.now() - new Date(job.started_at || job.created_at).getTime() > 10 * 60_000)) {
        // 실패했거나 10분 넘게 멈춘 작업은 다시 줄에 세운다.
        await sb.from('booklet_jobs').update({ status: 'pending', error: null, started_at: null, requested_by: userId }).eq('id', job.id).eq('status', job.status);
        job = await find();
    }
    return stateOf(job);
}

export async function bookletState(id: string): Promise<BookletState | null> {
    const { data: job } = await createAdminClient().from('booklet_jobs').select('*').eq('id', id).maybeSingle();
    return job ? stateOf(job) : null;
}

export class BookletError extends Error { constructor(message: string, public status: number) { super(message); } }

// ── 비슷한 기출문제 한 회분 ─────────────────────────────────────────────
type Pick = { no: number; id: string; score: number };
export type SimilarPlan = { school: string; grade: string; key: string; total: number; picks: Pick[] };

/**
 * 그 시험의 문항마다, 미리 재정렬해 둔 유사 문항(question_similar.rerank) 가운데 다른 학교 기출 하나를 고른다.
 * 점수가 높은 것부터 보되 같은 문제를 두 번 쓰지 않는다. 10문항이 안 되거나 시험의 70%를 못 채우면 팔지 않는다(null).
 */
export async function similarPlan(examId: string): Promise<SimilarPlan | null> {
    const sb = createAdminClient();
    const { data: exam } = await sb.from('exam_materials').select('id,school,grade,exam_year,semester,exam_type,subject,source_db_id').eq('id', examId).maybeSingle();
    const grade = bookletGrade(exam?.grade); const key = exam ? buildSourceDbId(exam) : null;
    if (!exam?.school || !grade || !key) return null;
    const { data: qs } = await sb.from('questions').select('id,question_number,plain_text').eq('source_db_id', key).eq('work_status', 'sorted').order('question_number').limit(60);
    if (!qs || qs.length < SIMILAR_MIN_QUESTIONS) return null;
    const { data: sims } = await sb.from('question_similar').select('question_id,neighbors').eq('basis', 'rerank').in('question_id', qs.map(q => q.id));
    const near = new Map<string, [string, number][]>();
    for (const r of sims || []) near.set(r.question_id, ((r.neighbors || []) as any[]).filter(n => Array.isArray(n) && typeof n[1] === 'number' && n[1] >= SIMILAR_MIN_SCORE).slice(0, 12).map(n => [String(n[0]), Number(n[1])]));
    const cand = [...new Set([...near.values()].flat().map(n => n[0]))];
    // 본문이 원래 문제와 글자까지 똑같은 후보(같은 문제가 다른 학교에도 실린 경우)는 건너뛴다.
    const flat = (t: unknown) => String(t ?? '').replace(/\s+/g, '');
    const ok = new Set<string>(); const body = new Map<string, string>();
    for (let i = 0; i < cand.length; i += 100) {
        const { data } = await sb.from('questions').select('id,school,work_status,difficulty,plain_text').in('id', cand.slice(i, i + 100));
        for (const m of data || []) if (m.work_status === 'sorted' && m.school && m.school !== exam.school && /^[1-9]$/.test(String(m.difficulty ?? ''))) { ok.add(m.id); body.set(m.id, flat(m.plain_text)); }
    }
    const used = new Set<string>(); const picks: Pick[] = [];
    for (const q of qs) {
        const mine = flat((q as any).plain_text);
        const hit = (near.get(q.id) || []).find(n => ok.has(n[0]) && !used.has(n[0]) && !(mine.length > 20 && body.get(n[0]) === mine));
        if (hit) { used.add(hit[0]); picks.push({ no: Number(q.question_number) || picks.length + 1, id: hit[0], score: hit[1] }); }
    }
    if (picks.length < SIMILAR_MIN_QUESTIONS || picks.length < qs.length * 0.7) return null;
    return { school: exam.school, grade, key, total: qs.length, picks };
}

/** 비슷한 기출문제 한 회분 굽기를 맡긴다. 같은 시험·같은 선택이면 이미 구운 책으로 간다. */
export async function requestSimilar(userId: string, examId: string): Promise<BookletState> {
    const plan = await similarPlan(examId);
    if (!plan) throw new BookletError('이 시험지는 아직 비슷한 기출문제를 만들 수 없습니다.', 400);
    const ids = plan.picks.map(p => p.id);
    const set_hash = crypto.createHash('sha256').update(['similar', plan.key, ids.join(',')].join('|')).digest('hex');
    // units 칸에는 원래 시험의 문항 번호를 같은 순서로 담는다(일꾼이 그 번호를 그대로 찍는다).
    return enqueue(userId, set_hash, { kind: 'similar', school: plan.school, grade: plan.grade, exam_id: examId, units: plan.picks.map(p => String(p.no)), question_ids: ids });
}
