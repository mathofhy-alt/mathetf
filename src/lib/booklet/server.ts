import 'server-only';
import crypto from 'crypto';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { SUBJECT_UNITS } from '@/lib/curriculum';
import { BOOKLET_MIN_QUESTIONS, BOOKLET_PRICE_PER_QUESTION, BOOKLET_YEARS } from './config';

export type BookletUnit = { unit: string; n: number; low: number; high: number };
type Row = { id: string; unit: string | null; difficulty: string | null };

// 단원 순서 = 교육과정 순서(과목 이름이 바뀌어도 단원 이름은 같다 — 단원 이름으로만 묶는다).
const UNIT_ORDER = [...new Set(Object.values(SUBJECT_UNITS).flat())];
const rank = (unit: string) => { const i = UNIT_ORDER.indexOf(unit); return i < 0 ? 999 : i; };
const fromYear = () => new Date(Date.now() + 9 * 3600_000).getUTCFullYear() - (BOOKLET_YEARS - 1);
export const bookletGrade = (grade: unknown) => { const g = String(grade ?? '').replace(/[^1-3]/g, ''); return g ? `고${g[0]}` : null; };

async function schoolRows(school: string, grade: string): Promise<Row[]> {
    const sb = createAdminClient(); const rows: Row[] = [];
    const years = Array.from({ length: BOOKLET_YEARS }, (_, i) => String(fromYear() + i));
    for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from('questions').select('id,unit,difficulty').eq('school', school).eq('grade', grade)
            .eq('work_status', 'sorted').in('year', years).order('id').range(from, from + 999);
        if (error) throw new Error('문항을 불러오지 못했습니다.');
        rows.push(...(data || []));
        if (!data || data.length < 1000) break;
    }
    return rows.filter(r => r.unit && /^[1-9]$/.test(String(r.difficulty ?? '')));
}

/** 그 학교·학년의 최근 4개년 문항을 단원별로 센다(교육과정 순서). */
export async function bookletUnits(school: string, grade: string): Promise<BookletUnit[]> {
    const map = new Map<string, BookletUnit>();
    for (const r of await schoolRows(school, grade)) {
        const u = map.get(r.unit!) || { unit: r.unit!, n: 0, low: 0, high: 0 };
        u.n++; if (Number(r.difficulty) <= 5) u.low++; else u.high++;
        map.set(r.unit!, u);
    }
    return [...map.values()].sort((a, b) => rank(a.unit) - rank(b.unit));
}

export type BookletState = { id: string; status: 'pending' | 'working' | 'ready' | 'error'; slug?: string; price?: number; questions?: number; ahead?: number };

async function stateOf(job: any): Promise<BookletState> {
    const sb = createAdminClient();
    if (job.status === 'ready' && job.book_id) {
        const { data: book } = await sb.from('store_books').select('slug,price,published').eq('id', job.book_id).maybeSingle();
        if (book?.published && book.price !== null) return { id: job.id, status: 'ready', slug: book.slug, price: book.price, questions: job.n_questions ?? undefined };
        return { id: job.id, status: 'error' };
    }
    if (job.status === 'pending') {
        const { count } = await sb.from('booklet_jobs').select('id', { count: 'exact', head: true }).in('status', ['pending', 'working']).lt('created_at', job.created_at);
        return { id: job.id, status: 'pending', ahead: count || 0 };
    }
    return { id: job.id, status: job.status };
}

/** 고른 단원으로 문제집 굽기를 맡긴다. 같은 구성이 이미 있으면 그 작업을 돌려준다(두 번 굽지 않는다). */
export async function requestBooklet(userId: string, school: string, grade: string, units: string[]): Promise<BookletState> {
    const all = await schoolRows(school, grade);
    const picked = [...new Set(units)].filter(u => all.some(r => r.unit === u)).sort((a, b) => rank(a) - rank(b));
    const ids = all.filter(r => picked.includes(r.unit!)).map(r => r.id).sort();
    if (!picked.length || ids.length < BOOKLET_MIN_QUESTIONS) throw new BookletError(`${BOOKLET_MIN_QUESTIONS}문항(${(BOOKLET_MIN_QUESTIONS * BOOKLET_PRICE_PER_QUESTION).toLocaleString()}원) 이상이 되도록 단원을 더 골라 주세요.`, 400);
    const set_hash = crypto.createHash('sha256').update(['booklet', school, grade, picked.join(','), ids.join(',')].join('|')).digest('hex');
    const sb = createAdminClient();
    const find = async () => (await sb.from('booklet_jobs').select('*').eq('set_hash', set_hash).maybeSingle()).data;
    let job = await find();
    if (!job) {
        // 한 사람이 동시에 여러 권을 굽게 두지 않는다(일꾼 한 대).
        const { count } = await sb.from('booklet_jobs').select('id', { count: 'exact', head: true }).eq('requested_by', userId).in('status', ['pending', 'working']);
        if ((count || 0) >= 1) throw new BookletError('앞서 요청한 문제집을 만들고 있습니다. 끝난 뒤 다시 시도해 주세요.', 429);
        const { error } = await sb.from('booklet_jobs').insert({ kind: 'booklet', set_hash, school, grade, units: picked, question_ids: ids, requested_by: userId });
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
