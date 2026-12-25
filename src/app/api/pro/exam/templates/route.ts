// [12/25 대표] 고를 수 있는 시험지 양식 목록 — 학교 양식은 아직 운영자 전용이라 화면 묶음에 넣지 않고 여기서 내려 준다.
//   운영자가 아니면 기본 양식 하나만 간다(학교 목록·지역·입력 칸은 내려가지 않는다).
import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { visibleTemplates } from '@/lib/hml-v2/templates';

export const dynamic = 'force-dynamic';

export async function GET() {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    const admin = user.email === 'mathofhy@naver.com';
    return NextResponse.json({ templates: visibleTemplates(admin) }, { headers: { 'Cache-Control': 'private, no-store' } });
}

// 담은 문항의 지역(시도·시군구) — 양식 추천에서 동명이교를 가르는 데만 쓴다. 운영자 전용(그 밖에는 빈 답).
export async function POST(req: Request) {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    if (user.email !== 'mathofhy@naver.com') return NextResponse.json({ places: {} });
    const body = await req.json().catch(() => null);
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x: unknown) => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)).slice(0, 300) : [];
    if (!ids.length) return NextResponse.json({ places: {} });
    const { data, error } = await createAdminClient().from('questions').select('id, region, district').in('id', ids);
    if (error) return NextResponse.json({ places: {} });
    const places: Record<string, { region: string | null; district: string | null }> = {};
    for (const r of data || []) places[r.id] = { region: r.region, district: r.district };
    return NextResponse.json({ places }, { headers: { 'Cache-Control': 'private, no-store' } });
}
