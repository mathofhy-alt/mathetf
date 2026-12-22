import { createHash } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { availableCatalog } from '@/lib/questions/catalog';
import { sharedCatalog } from '@/lib/questions/fastScope';
import { privateCatalog } from '@/lib/questions/privateDb';
import type { CatalogDb } from '@/lib/questions/scope';
export const dynamic = 'force-dynamic';
// 출제 자료 목록 = 공개 DB + 이 회원이 결제한 전용 개인DB(10/6)
// [12/22] 평소엔 검색과 같은 5분 기억본. fresh=1(링크 진입)은 새로 읽는다 — 진입 API 는 늘 새 목록을 쓰므로, 방금 등록된 회차로 들어왔을 때 화면 목록에 그 자료가 없으면 진입이 막힌다.
// [12/23] 목록이 지난번과 같으면 본문 없이 304 만 준다. 전에는 들어올 때마다 같은 목록(압축 뒤 약 340KB)을 다시 내려받았다.
//   응답 모양은 그대로다. 브라우저가 지난번 응답을 들고 있다가 표시(ETag)를 붙여 물어보고, 같으면 서버는 「같다」만 답한다(브라우저가 들고 있던 것을 그대로 쓴다).
//   no-cache = 매번 서버에 확인한다는 뜻이라 옛 목록이 그대로 쓰이는 일은 없다. private = 이 브라우저만 보관(중간 서버 보관 금지).
//   표시는 공용 목록 내용 + 이 회원의 전용 교재 목록으로 만든다 — 다른 계정으로 바꿔 들어오면 표시가 달라 새로 받는다.
const sha = (v: string) => createHash('sha1').update(v).digest('hex');
/** 공용 목록(5분 기억본은 같은 배열)의 글자·표시를 배열마다 한 번만 만든다. fresh=1 은 새 배열이라 그때마다 만든다. */
const packed = new WeakMap<CatalogDb[], { inner: string; tag: string }>();
function pack(list: CatalogDb[]) {
    let p = packed.get(list);
    if (!p) { const json = JSON.stringify(list); p = { inner: json.slice(1, -1), tag: sha(json) }; packed.set(list, p); }
    return p;
}
export async function GET(req: NextRequest) {
    try {
        const [shared, mine] = await Promise.all([req.nextUrl.searchParams.get('fresh') === '1' ? availableCatalog() : sharedCatalog(), privateCatalog()]);
        const base = pack(shared);
        const mineInner = mine.length ? JSON.stringify(mine).slice(1, -1) : '';
        const etag = `W/"${sha(base.tag + '|' + mineInner).slice(0, 32)}"`;
        const headers = { 'ETag': etag, 'Cache-Control': 'private, no-cache', 'Vary': 'Cookie' };
        const asked = req.headers.get('if-none-match') || '';
        if (asked && asked.split(',').some(t => t.trim() === etag)) return new NextResponse(null, { status: 304, headers });
        const inner = base.inner && mineInner ? `${base.inner},${mineInner}` : base.inner || mineInner;
        return new NextResponse(`{"success":true,"data":[${inner}]}`, { headers: { ...headers, 'Content-Type': 'application/json' } });
    }
    catch { return NextResponse.json({ success: false, error: '자료 목록을 불러오지 못했습니다.' }, { status: 503 }); }
}
