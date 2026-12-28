import { NextResponse } from 'next/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { memberOnly } from '@/lib/requireMember';

export const dynamic = 'force-dynamic';

/**
 * [12/29 대표] 조건판(FilterSidebar)의 단원 아래에 개념 태그 대신 「유형 이름」을 보여 준다 — 그 목록.
 * GET → { data: { [단원]: [{ code, name, offcur }] } }  (question_type_defs, 단원 안 순서 ord)
 * 문항 내용은 없지만 다른 문항 API 처럼 로그인한 회원에게만 준다.
 */
type Def = { code: string; name: string; offcur: boolean };
let cache: { value: Record<string, Def[]>; expiresAt: number } | null = null;

export async function GET() {
    const denied = await memberOnly(); if (denied) return denied;
    if (cache && Date.now() < cache.expiresAt) return NextResponse.json({ success: true, data: cache.value });
    try {
        const supabase = createAdminClient();
        const value: Record<string, Def[]> = {};
        // PostgREST 기본 1,000행 제한에 잘리지 않게 나눠 읽는다
        for (let from = 0; ; from += 1000) {
            const { data, error } = await supabase.from('question_type_defs')
                .select('unit, code, name, ord, offcur').order('unit').order('ord').order('code').range(from, from + 999);
            if (error) throw error;
            for (const row of data || []) (value[row.unit] ||= []).push({ code: row.code, name: row.name, offcur: !!row.offcur });
            if (!data || data.length < 1000) break;
        }
        cache = { value, expiresAt: Date.now() + 10 * 60_000 };
        return NextResponse.json({ success: true, data: value });
    } catch (e: any) {
        console.error('[questions/type-defs] error:', e);
        return NextResponse.json({ success: false, error: '유형 목록을 불러오지 못했습니다.' }, { status: 500 });
    }
}
