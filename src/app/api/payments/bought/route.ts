import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { buildSourceDbId } from '@/lib/examKey';

// [12/18 대표] 결제 결과 화면용 — 이 주문으로 산 것의 종류와, 유료 시험지 파일(PDF·한글)을 샀다면 그 학교·학년.
// 결제 확정(complete) 응답은 건드리지 않고 따로 읽는다. 본인 주문·완료된 주문만.
const FILE_TYPES = ['MOCK_EXAM', 'HWP_DOC'];
export async function GET(req: NextRequest) {
    const { data: { user } } = await createClient().auth.getUser();
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    const paymentId = new URL(req.url).searchParams.get('paymentId') || '';
    if (!paymentId || paymentId.length > 80) return NextResponse.json({ error: '잘못된 요청' }, { status: 400 });
    const sb = createAdminClient();
    const { data: order } = await sb.from('payment_orders').select('items,status').eq('payment_id', paymentId).eq('user_id', user.id).maybeSingle();
    const items: any[] = order?.status === 'completed' && Array.isArray(order.items) ? order.items : [];
    const fileIds = items.filter(i => FILE_TYPES.includes(i?.item_type)).map(i => i.item_id).filter(Boolean);
    let exams: { id: string; school: string; grade: string; units: string[] }[] = [];
    if (fileIds.length) {
        const { data } = await sb.from('exam_materials').select('id,school,grade,exam_year,semester,exam_type,subject,source_db_id').in('id', fileIds.slice(0, 30));
        const seen = new Set<string>();
        for (const m of data || []) {
            if (!m.school || !m.grade || !/고등학교$/.test(m.school)) continue;
            const k = `${m.school}|${m.grade}`;
            if (seen.has(k)) continue;
            seen.add(k);
            // 방금 산 시험지의 단원 — 문제집 팝업에서 이 단원만 먼저 골라 둔다(시험지 상세의 카드와 같은 기준).
            const key = buildSourceDbId(m);
            const { data: qs } = key ? await sb.from('questions').select('unit').eq('source_db_id', key).limit(100) : { data: null };
            const units = [...new Set((qs || []).map(q => String(q.unit || '')).filter(Boolean))];
            exams.push({ id: m.id, school: m.school, grade: String(m.grade), units });
            if (exams.length >= 3) break;
        }
        exams = exams.sort((a, b) => fileIds.indexOf(a.id) - fileIds.indexOf(b.id));
    }
    return NextResponse.json({ files: fileIds.length, others: items.length - fileIds.length, exams }, { headers: { 'Cache-Control': 'private, no-store' } });
}
