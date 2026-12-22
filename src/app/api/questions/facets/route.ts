import { NextRequest, NextResponse } from 'next/server';
import { getSiteStats } from '@/lib/stats';
import { memberOnly } from '@/lib/requireMember';
import { cachedFacets, isWholeCatalog, resolveRequestScope } from '@/lib/questions/fastScope';

export const dynamic = 'force-dynamic';

/**
 * 문제 메타데이터(facets) 서버 라우트. 콘텐츠(content_xml/이미지)는 반환하지 않음.
 *
 * GET  → 홈/통계용: { count, schoolCount } (전체 sorted 기준)
 * POST { selectedDbs } → FilterSidebar 트리용: { data: [{subject, unit, key_concepts}] }
 */

export async function GET() {
    try {
        // 예전엔 questions 에서 school 을 통째로 받아 Set 크기를 셌다.
        // PostgREST 가 1,000행에서 자르는 바람에 14,394문항 중 앞 1,000개만 보고
        // **학교 8개**라고 답하고 있었다(실제 121). 시험지 출제 도구 첫 화면이 그 값을 띄웠다.
        const { questionCount, schoolCount } = await getSiteStats();
        return NextResponse.json({ success: true, count: questionCount, schoolCount });
    } catch (e: any) {
        console.error('[questions/facets GET] error:', e);
        return NextResponse.json({ success: false, error: e.message }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    let body: any;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400 });
    }

    const selectedDbs = Array.isArray(body?.selectedDbs) ? body.selectedDbs : [];
    // [12/22] 「쓸 수 있는 자료 전부」는 검색(search 라우트, 12/5)처럼 whole 표시로 받는다 — 화면이 자료 id 약 7천 개(278KB)를 올려 보내지 않아도 된다.
    //   서버가 아는 목록으로 채우므로 올려 보낸 id 와 같은 집합이고 권한이 넓어지지 않는다. 옛 화면(id 를 그대로 보냄)도 그대로 받는다.
    //   (purchasedDbsCount 는 읽기만 하고 쓰지 않던 값이라 읽지 않는다 — 화면이 보내도 무시된다)
    const whole = body?.whole === true;
    // [12/22] whole 은 로그인한 회원만 받는다 — 전에는 전체 목록을 받으려면 자료 id 를 알아야 했는데(자료 목록은 비로그인에 안 내려간다), whole 한 줄로 그 문턱이 없어지지 않게.
    //   id 를 보내는 옛 길은 전과 같다(로그인 확인 없음 그대로).
    if (whole) { const denied = await memberOnly(); if (denied) return denied; }
    // [교과외] 검색(search 라우트)과 같은 기준이어야 사이드바 옵션 = 실제 결과가 맞는다.
    const includeOffCurriculum = body?.includeOffCurriculum === true;
    if (selectedDbs.length === 0 && !whole) {
        return NextResponse.json({ success: true, data: [] });
    }

    let resolved;
    try { resolved = await resolveRequestScope(whole ? [] : selectedDbs, body.mockSlug, whole); }
    catch (e) { return NextResponse.json({ success: false, error: (e as Error).message }, { status: 400 }); }
    // [성능 2026-10-01] '전체' 선택 시 16초 걸리던 단원목록 → 범위 밖 문항만 제외 + 범위별 10분 캐시
    try {
        // [12/22] 전체 빠른 길이면 범위 규칙을 만들지 않는다(cachedFacets 가 대체 길에서만 읽는다 — 그래서 scope 를 늦게 넘긴다)
        const isWhole = isWholeCatalog(resolved.catalog, resolved.requested, body.mockSlug);
        const data = await cachedFacets(resolved.catalog, () => resolved.scope, isWhole, includeOffCurriculum);
        return NextResponse.json({success:true,data});
    } catch (e) {
        console.error('[questions/facets POST] error:', (e as Error).message);
        return NextResponse.json({success:false,error:'출제 가능한 단원을 불러오지 못했습니다.'},{status:503});
    }
}
