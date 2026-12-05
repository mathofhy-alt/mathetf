import { NextRequest, NextResponse } from 'next/server';
import { memberOnly } from '@/lib/requireMember';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { canSeeSolutions } from '@/lib/questions/imageAccess';
import { loadCardImages } from '@/lib/questions/cardImages';
import { createClient } from '@/utils/supabase/server';
import { previewAccess } from '@/lib/predictAccess';
import { BundleError } from '@/lib/planBundles';

export const dynamic = 'force-dynamic';

/**
 * POST /api/questions/images
 *
 * 카드 이미지 공급용(장바구니 보충·유사 문항·다시 받기 등). 검색 결과는 12/5 부터 /api/questions/search 응답에 그림 정보가 같이 실려 오고,
 * 그쪽이 못 실었을 때(실패·지연)만 화면이 이 라우트로 청크를 받는다. 읽는 본문은 lib/questions/cardImages (두 라우트 공용).
 * - 검색 라우트와 동일한 보안 수준: 서비스 롤 + 요청당 ID 상한 + IP 속도제한.
 */

const IDS_MAX = 20;            // 요청당 문제 ID 상한 (클라이언트 청크 크기와 맞춤)
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 200;          // 검색 1회당 이미지 요청 ~5회 발생 → 검색(40/분)보다 높게
const hits: Map<string, { count: number; resetAt: number }> = (globalThis as any).__qimages_hits || new Map();
(globalThis as any).__qimages_hits = hits;

function rateLimited(ip: string): boolean {
    const now = Date.now();
    const rec = hits.get(ip);
    if (!rec || now > rec.resetAt) {
        hits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
        return false;
    }
    rec.count++;
    return rec.count > RATE_MAX;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
    const denied = await memberOnly(); if (denied) return denied;   // [10/26] 비로그인 차단
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';
    if (rateLimited(ip)) {
        return NextResponse.json(
            { success: false, error: '잠시 후 다시 시도해주세요. (요청이 너무 많습니다)' },
            { status: 429 }
        );
    }

    let body: any;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400 });
    }

    const rawIds = Array.isArray(body?.ids) ? body.ids : [];
    const ids = rawIds.filter((x: any) => typeof x === 'string' && UUID_RE.test(x)).slice(0, IDS_MAX);
    if (ids.length === 0) {
        return NextResponse.json({ success: true, images: {} });
    }

    const supabase = createAdminClient();
    try {
        if (body?.preview) {
            const { data: { user } } = await createClient().auth.getUser();
            if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
            await previewAccess(user, 'predict', ids, body);
        }
        // [성능 2026-10-01] 카드는 캡쳐(MANUAL_/AUTO_)가 있으면 캡쳐만 그린다(QuestionRenderer manualCaps).
        // 그런데 한글 원본 그림(BMP·PNG base64)까지 같이 보내 응답의 98%가 버려지고 있었다
        // (실측: 문항 50개에 원본 그림 1MB, 실제 쓰는 캡쳐 주소 15KB).
        // → 먼저 data 없이 목록만 읽고 거른 뒤(lib/questions/imageAccess), 남은 행의 data 만 읽는다.
        // [보안 2026-10-02] 해설 캡쳐는 이용권이 있는 사람에게만 — 권한 확인은 목록 조회와 동시에 해서 지연이 없다.
        // [12/5] 읽는 본문은 lib/questions/cardImages 로 옮겼다(검색 응답에도 같은 그림 정보를 싣는다). 규칙은 그대로.
        const images = await loadCardImages(supabase, ids, { withSolutions: canSeeSolutions(), preview: !!body?.preview });
        return NextResponse.json({ success: true, images });
    } catch (e: any) {
        if (e instanceof BundleError) return NextResponse.json({ success: false, images: {}, error: e.message, needPass: e.needPass }, { status: e.status });
        console.error('[questions/images] error:', e);
        return NextResponse.json({ success: false, error: e.message || '이미지 로딩 실패' }, { status: 500 });
    }
}
