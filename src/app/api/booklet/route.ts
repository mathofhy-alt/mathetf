import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { bookletAllowed, SIMILAR_PRICE } from '@/lib/booklet/config';
import { BookletError, bookletGrade, bookletState, bookletSubjects, bookletUnits, requestBooklet, requestSimilar, similarPlan } from '@/lib/booklet/server';

export const dynamic = 'force-dynamic';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (e: any) => NextResponse.json({ error: e instanceof BookletError ? e.message : '잠시 후 다시 시도해 주세요.' }, { status: e instanceof BookletError ? e.status : 503 });

/**
 * [12/14 대표] 학교별 유형 문제집(학생용).
 * GET  ?school=&grade=   → { units: [{unit,n,low,high}] }   그 학교·학년의 최근 4개년 문항 수(단원별)
 * GET  ?school=           → { subjects: [{label,old,n}] }  학년 없이 과목별 문항 수(/booklet) / ?school=&subject= → 그 과목 단원
 * GET  ?q=<학교 이름 일부> → { schools: [{school, place}] }  문항 DB 가 있는 고등학교(/booklet 학교 찾기)
 * GET  ?id=<작업>         → { status, slug?, price?, ahead? }  굽기 진행
 * POST { school, grade | subject, units[] } → 같은 응답. 처음 요청이면 굽기를 맡기고, 이미 구운 구성이면 바로 ready.
 * GET  ?exam=<시험지>     → { n, total, price }  비슷한 기출문제 한 회분(n=0 이면 못 만듦) / POST { kind:'similar', examId }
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
        // 비슷한 기출문제 한 회분: 이 시험지로 만들 수 있는지와 문항 수
        const exam = q.get('exam');
        if (exam) {
            const plan = UUID_RE.test(exam) ? await similarPlan(exam) : null;
            return NextResponse.json({ n: plan?.picks.length || 0, total: plan?.total || 0, price: SIMILAR_PRICE }, { headers: { 'Cache-Control': 'private, max-age=300' } });
        }
        const word = (q.get('q') || '').trim().replace(/[%_,()\\]/g, '');
        if (q.has('q')) {
            if (word.length < 2 || word.length > 20) return NextResponse.json({ schools: [] });
            // 「진선여고」처럼 줄여 쓴 이름도 찾는다: 글자 사이에 다른 글자가 끼어도 되게.
            const loose = Array.from(word.replace(/고$/, '')).join('%');
            const { data } = await createAdminClient().from('exam_materials').select('school,region,district')
                .eq('file_type', 'DB').like('school', '%고등학교').ilike('school', `%${loose}%`).limit(400);
            const seen = new Map<string, string>();
            for (const m of data || []) if (m.school && !seen.has(m.school)) seen.set(m.school, [m.region, m.district].filter(Boolean).join(' '));
            const schools = [...seen].map(([school, place]) => ({ school, place }))
                .sort((a, b) => Number(b.school.startsWith(word)) - Number(a.school.startsWith(word)) || a.school.length - b.school.length || a.school.localeCompare(b.school, 'ko')).slice(0, 8);
            return NextResponse.json({ schools }, { headers: { 'Cache-Control': 'private, max-age=300' } });
        }
        const school = (q.get('school') || '').trim(); const grade = bookletGrade(q.get('grade'));
        if (!school || school.length > 40 || (q.has('grade') && !grade)) return NextResponse.json({ error: '잘못된 요청' }, { status: 400 });
        const subject = (q.get('subject') || '').slice(0, 20);
        if (!grade && !subject) return NextResponse.json({ subjects: await bookletSubjects(school) }, { headers: { 'Cache-Control': 'private, max-age=300' } });
        return NextResponse.json({ units: await bookletUnits(school, grade ? { grade } : { subject }) }, { headers: { 'Cache-Control': 'private, max-age=300' } });
    } catch (e) { return fail(e); }
}

export async function POST(req: NextRequest) {
    const { data: { user } } = await createClient().auth.getUser();
    if (!bookletAllowed(user?.email)) return NextResponse.json({ error: '준비 중입니다.' }, { status: 404 });
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    try {
        const body = await req.json().catch(() => ({}));
        if (body?.kind === 'similar') {
            if (typeof body?.examId !== 'string' || !UUID_RE.test(body.examId)) return NextResponse.json({ error: '잘못된 요청' }, { status: 400 });
            return NextResponse.json(await requestSimilar(user.id, body.examId));
        }
        const school = typeof body?.school === 'string' ? body.school.trim() : ''; const grade = bookletGrade(body?.grade);
        const units = Array.isArray(body?.units) ? body.units.filter((u: unknown): u is string => typeof u === 'string' && u.length <= 30).slice(0, 30) : [];
        const subject = typeof body?.subject === 'string' ? body.subject.slice(0, 20) : undefined;
        if (!school || school.length > 40 || (!grade && !subject) || !units.length) return NextResponse.json({ error: '단원을 골라 주세요.' }, { status: 400 });
        return NextResponse.json(await requestBooklet(user.id, school, grade, units, grade ? undefined : subject));
    } catch (e) { return fail(e); }
}
