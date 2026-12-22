import { NextRequest, NextResponse } from 'next/server';
import { availableCatalog } from '@/lib/questions/catalog';
import { sharedCatalog } from '@/lib/questions/fastScope';
import { privateCatalog } from '@/lib/questions/privateDb';
export const dynamic = 'force-dynamic';
// 출제 자료 목록 = 공개 DB + 이 회원이 결제한 전용 개인DB(10/6)
// [12/22] 평소엔 검색과 같은 5분 기억본. fresh=1(링크 진입)은 새로 읽는다 — 진입 API 는 늘 새 목록을 쓰므로, 방금 등록된 회차로 들어왔을 때 화면 목록에 그 자료가 없으면 검색이 0건이 된다.
export async function GET(req: NextRequest) {
    try {
        const [shared, mine] = await Promise.all([req.nextUrl.searchParams.get('fresh') === '1' ? availableCatalog() : sharedCatalog(), privateCatalog()]);
        return NextResponse.json({ success: true, data: [...shared, ...mine] });
    }
    catch { return NextResponse.json({ success: false, error: '자료 목록을 불러오지 못했습니다.' }, { status: 503 }); }
}
