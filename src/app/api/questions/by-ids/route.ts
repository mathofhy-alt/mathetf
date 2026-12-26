import { NextRequest, NextResponse } from 'next/server';
import { memberOnly } from '@/lib/requireMember';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { canSeeSolutions, canSeeNaesin, trimQuestionImages } from '@/lib/questions/imageAccess';
import { isNaesin } from '@/lib/questions/naesin';
import { stripPrivate } from '@/lib/questions/privateDb';
import { fillImageData } from '@/lib/questions/cardImages';
import { makeRateLimiter } from '@/lib/questions/rateLimit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/questions/by-ids   { ids: string[] }
 *
 * 특정 ID의 문제들을 조회 (장바구니 복원 / 시험지 재편집용).
 * RLS 잠금 후 클라이언트가 questions를 직접 못 읽으므로 서버 경유.
 *
 * [보안] content_xml(편집 가능한 원본)은 반환하지 않음.
 *  - 카드 표시는 100% 캡쳐 이미지로 이루어지고, 저장/생성은 ID로 서버가 재조회하므로
 *    클라이언트는 content_xml 이 필요 없음. → 원본 대량 추출(스크래핑) 경로 차단.
 *  - ID를 이미 알아야 하고, 개수 상한 + IP 속도제한으로 대량 덤프 방지.
 */
const MAX_IDS = 200;

// 경량 IP 속도제한 (search 라우트와 동일 정책)
// [12/22] 같은 함수가 세 라우트에 복사돼 있어 lib/questions/rateLimit 로 모았다. 한도(분당 40)·기억 이름은 그대로.
const rateLimited = makeRateLimiter('__qbyids_hits', 40);

const SELECT_COLS = 'id, question_number, subject, grade, school, region, district, year, semester, difficulty, key_concepts, unit, work_status, source_db_id, question_type, question_images(question_id, id, original_bin_id, format)';   // [12/22] data 는 거른 뒤 남은 그림만 따로 읽는다(fillImageData)

export async function POST(req: NextRequest) {
    const denied = await memberOnly(); if (denied) return denied;   // [10/26] 비로그인 차단
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
    if (rateLimited(ip)) {
        return NextResponse.json({ success: false, error: '잠시 후 다시 시도해주세요. (요청이 너무 많습니다)' }, { status: 429 });
    }

    let body: any;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400 });
    }

    const ids = Array.isArray(body?.ids) ? body.ids.slice(0, MAX_IDS) : [];
    // [2026-08-30] src 모드 — 시험지 상세(/exam/[id])에서 '이 문항으로 시험지 만들기' 로 올 때.
    // 유입의 대부분이 네이버 정확매칭 검색으로 시험지 상세에 곧장 떨어지는데, 거기서 출제 도구로
    // 가는 길이 없어 빈 화면에서 검색부터 다시 시작해야 했다(도구 완주율 20%).
    // 회차 하나의 문항은 그 페이지에 이미 미리보기로 공개돼 있으므로 새로 열리는 것이 없다.
    // ids 모드와 같은 컬럼·같은 속도제한을 쓴다.
    const src = typeof body?.src === 'string' ? body.src.slice(0, 200) : '';
    // [11/14] 보관함 「비슷한 문제로」 — 저장한 시험지의 문항 목록(base)과 뺄 문항(exclude: 원본·이미 낸 시험지)
    const UUID = /^[0-9a-f-]{36}$/i;
    const baseIds: string[] = Array.isArray(body?.base) ? body.base.filter((x: any) => typeof x === 'string' && UUID.test(x)).slice(0, 50) : [];
    const excludeIds: string[] = Array.isArray(body?.exclude) ? body.exclude.filter((x: any) => typeof x === 'string' && UUID.test(x)).slice(0, 5000) : [];
    if (ids.length === 0 && !src && !baseIds.length) {
        return NextResponse.json({ success: true, data: [] });
    }

    const supabase = createAdminClient();

    // [2026-10-06] similar1 모드 — 무료PDF 팝업의 '유사문제 풀기' 버튼. 회차의 각 문항을 유사 1순위로 바꾼 시험지.
    //   기준은 시험지출제 화면의 유사문항 버튼과 같다(미리계산 question_similar · 발문 기준 · 같은 단원 · sorted).
    //   원본 회차 문항과 이미 고른 문항은 건너뛰고 다음 순위를 쓴다. 후보가 없으면 그 문항은 뺀다(missing 으로 알림).
    if ((src || baseIds.length) && body?.variant === 'similar1') {
        let baseRows: { id: string; unit: string | null }[];
        if (baseIds.length) {
            const { data: base, error: baseErr } = await supabase.from('questions').select('id, unit').in('id', baseIds);
            if (baseErr) return NextResponse.json({ success: false, error: baseErr.message }, { status: 500 });
            const byId = new Map((base || []).map((r: any) => [r.id, r]));
            baseRows = baseIds.map(id => byId.get(id)).filter(Boolean) as any[];   // 시험지 순서 그대로
        } else {
            const { data: base, error: baseErr } = await supabase.from('questions')
                .select('id, unit').eq('source_db_id', src).eq('work_status', 'sorted')
                .order('question_number', { ascending: true }).limit(MAX_IDS);
            if (baseErr) return NextResponse.json({ success: false, error: baseErr.message }, { status: 500 });
            baseRows = base || [];
        }
        const { data: sims } = baseRows.length
            ? await supabase.from('question_similar').select('question_id, neighbors')
                .in('question_id', baseRows.map(r => r.id)).eq('basis', 'statement')
            : { data: [] as any[] };
        const TOP = excludeIds.length ? 20 : 8;   // 원본별 상위 몇 개까지 후보로 볼지 — 중복·단원 불일치로 1순위를 못 쓸 때 대비
        const nbrs = new Map<string, string[]>((sims || []).map((s: any) =>
            [s.question_id, (Array.isArray(s.neighbors) ? s.neighbors : []).filter(([, sim]: [string, number]) => sim > 0.5).slice(0, TOP).map(([id]: [string, number]) => id)]));
        const candIds = Array.from(new Set(Array.from(nbrs.values()).flat()));
        // 후보가 수백 개면 주소가 너무 길어 조회가 통째로 실패한다 → 150개씩 나눠 읽는다
        // [12/22] 조각들을 동시에 읽는다 — 전에는 차례로(시험지 한 장 2번, 문항이 많은 회차는 11번까지) 다녀왔다. 결과는 id → 단원 표라 순서와 무관하다
        const candChunks: string[][] = [];
        for (let i = 0; i < candIds.length; i += 150) candChunks.push(candIds.slice(i, i + 150));
        const candResults = await Promise.all(candChunks.map(chunk => supabase.from('questions').select('id, unit').in('id', chunk).eq('work_status', 'sorted')));
        const cands: any[] = [];
        for (const { data, error: cErr } of candResults) {
            if (cErr) return NextResponse.json({ success: false, error: cErr.message }, { status: 500 });
            cands.push(...(data || []));
        }
        const unitOf = new Map(cands.map((c: any) => [c.id, c.unit]));
        const used = new Set<string>([...baseRows.map(r => r.id), ...excludeIds]);
        const picked: string[] = [];
        for (const r of baseRows) {
            const pick = (nbrs.get(r.id) || []).find(id => unitOf.has(id) && !used.has(id) && (!r.unit || unitOf.get(id) === r.unit));
            if (pick) { used.add(pick); picked.push(pick); }
        }
        const [withSolutions, naesinOk, { data: rows, error }] = await Promise.all([
            canSeeSolutions(), canSeeNaesin(),
            picked.length ? supabase.from('questions').select(SELECT_COLS).in('id', picked) : Promise.resolve({ data: [] as any[], error: null }),
        ]);
        if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
        const byId = new Map((rows || []).map((r: any) => [r.id, r]));
        const data = picked.map(id => byId.get(id)).filter(Boolean)
            .map((r: any) => ({ ...r, question_images: !naesinOk && isNaesin(r) ? [] : trimQuestionImages(r.question_images || [], withSolutions) }));   // [12/26] 내신 = 이용권 전용(그림을 주지 않는다)
        try { await fillImageData(supabase, data); }
        catch (e: any) { return NextResponse.json({ success: false, error: e?.message || 'image error' }, { status: 500 }); }
        return NextResponse.json({ success: true, data, missing: baseRows.length - data.length });
    }

    let q = supabase.from('questions').select(SELECT_COLS);
    q = src
        ? q.eq('source_db_id', src).eq('work_status', 'sorted').order('question_number', { ascending: true }).limit(MAX_IDS)
        : q.in('id', ids).in('work_status', ['sorted', 'private']);   // [10/7] 등록 대기(pending) 문항은 id 를 알아도 안 준다 — 시중교재가 연결 전 pending 으로 있다
    // [보안 2026-10-02] 해설 캡쳐는 로그인한 사람에게만 (이미지 API 와 같은 규칙: lib/questions/imageAccess)
    const [withSolutions, naesinOk, { data: rows, error }] = await Promise.all([canSeeSolutions(), canSeeNaesin(), q]);
    // 회원 전용 개인DB 문항은 쓸 수 있는 사람에게만 (10/6)
    if (error) {
        console.error('[questions/by-ids] error:', error);
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }
    const data = (await stripPrivate((rows || []) as any[])).map((r: any) => ({ ...r, question_images: !naesinOk && isNaesin(r) ? [] : trimQuestionImages(r.question_images || [], withSolutions) }));   // [12/26] 내신 = 이용권 전용
    try { await fillImageData(supabase, data); }
    catch (e: any) {
        console.error('[questions/by-ids] image error:', e);
        return NextResponse.json({ success: false, error: e?.message || 'image error' }, { status: 500 });
    }
    return NextResponse.json({ success: true, data: data || [] });
}
