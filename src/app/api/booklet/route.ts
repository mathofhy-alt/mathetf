import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { bookletAllowed } from '@/lib/booklet/config';
import { BookletError, bookletGrade, bookletState, bookletUnits, requestBooklet } from '@/lib/booklet/server';

export const dynamic = 'force-dynamic';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (e: any) => NextResponse.json({ error: e instanceof BookletError ? e.message : '잠시 후 다시 시도해 주세요.' }, { status: e instanceof BookletError ? e.status : 503 });

/**
 * [12/14 대표] 학교별 유형 문제집(학생용).
 * GET  ?school=&grade=   → { units: [{unit,n,low,high}] }   그 학교·학년의 최근 4개년 문항 수(단원별)
 * GET  ?id=<작업>         → { status, slug?, price?, ahead? }  굽기 진행
 * POST { school, grade, units[] } → 같은 응답. 처음 요청이면 굽기를 맡기고, 이미 구운 구성이면 바로 ready.
 * 결제는 ready 가 된 뒤 서점 책(/store/<slug>)에서 한다 — 파일이 확인된 뒤에만 돈을 받는다.
 */
export async function GET(req: NextRequest) {
    const { data: { user } } = await createClient().auth.getUser();
    if (!bookletAllowed(user?.email)) return NextResponse.json({ error: '준비 중입니다.' }, { status: 404 });
    const q = new URL(req.url).searchParams;
    try {
        const id = q.get('id');
        if (id) {
            if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
            const state = UUID_RE.test(id) ? await bookletState(id) : null;
            return state ? NextResponse.json(state) : NextResponse.json({ error: '찾을 수 없습니다.' }, { status: 404 });
        }
        const school = (q.get('school') || '').trim(); const grade = bookletGrade(q.get('grade'));
        if (!school || school.length > 40 || !grade) return NextResponse.json({ error: '잘못된 요청' }, { status: 400 });
        return NextResponse.json({ units: await bookletUnits(school, grade) }, { headers: { 'Cache-Control': 'private, max-age=300' } });
    } catch (e) { return fail(e); }
}

export async function POST(req: NextRequest) {
    const { data: { user } } = await createClient().auth.getUser();
    if (!bookletAllowed(user?.email)) return NextResponse.json({ error: '준비 중입니다.' }, { status: 404 });
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    try {
        const body = await req.json().catch(() => ({}));
        const school = typeof body?.school === 'string' ? body.school.trim() : ''; const grade = bookletGrade(body?.grade);
        const units = Array.isArray(body?.units) ? body.units.filter((u: unknown): u is string => typeof u === 'string' && u.length <= 30).slice(0, 30) : [];
        if (!school || school.length > 40 || !grade || !units.length) return NextResponse.json({ error: '단원을 골라 주세요.' }, { status: 400 });
        return NextResponse.json(await requestBooklet(user.id, school, grade, units));
    } catch (e) { return fail(e); }
}
