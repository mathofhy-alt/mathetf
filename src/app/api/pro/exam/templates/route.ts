// [12/25 대표] 고를 수 있는 시험지 양식 목록 — 학교 양식은 아직 운영자 전용이라 화면 묶음에 넣지 않고 여기서 내려 준다.
//   운영자가 아니면 기본 양식 하나만 간다(학교 목록·지역·입력 칸은 내려가지 않는다).
import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { visibleTemplates } from '@/lib/hml-v2/templates';

export const dynamic = 'force-dynamic';

export async function GET() {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    const admin = user.email === 'mathofhy@naver.com';
    return NextResponse.json({ templates: visibleTemplates(admin) }, { headers: { 'Cache-Control': 'private, no-store' } });
}
