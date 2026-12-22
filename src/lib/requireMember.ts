import { NextResponse } from 'next/server';
import { headers } from 'next/headers';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/server';

/**
 * [12/22] 같은 요청 안에서는 로그인 확인(auth.getUser = 인증 서버 왕복)을 한 번만 한다.
 *   검색 한 번에 memberOnly → canSeeSolutions → 전용 교재 조회가 저마다 getUser 를 불러 인증 서버를 3번 다녀왔다(미들웨어까지 4번).
 *   요청마다 하나뿐인 객체(next/headers 의 headers() — Next 가 요청 저장소에 한 번 만들어 계속 같은 것을 준다)를 열쇠로 약속을 기억한다.
 *   요청이 끝나면 열쇠가 사라지므로 다른 요청·다른 회원과 섞이지 않는다. 판정 결과는 getUser 를 매번 부를 때와 같다(같은 쿠키, 같은 순간).
 *   확인 실패(예외)는 예전처럼 비로그인(null)으로 본다. 요청 밖에서 부르면(열쇠를 못 얻으면) 기억 없이 그냥 확인한다.
 */
const userByRequest = new WeakMap<object, Promise<User | null>>();
async function readUser(): Promise<User | null> {
    try {
        const { data, error } = await createClient().auth.getUser();
        return error ? null : (data?.user ?? null);
    } catch { return null; }
}
export function requestUser(): Promise<User | null> {
    let key: object | null = null;
    try { key = headers(); } catch { /* 요청 밖 */ }
    if (!key) return readUser();
    let hit = userByRequest.get(key);
    if (!hit) { hit = readUser(); userByRequest.set(key, hit); }
    return hit;
}

/**
 * [10/26 대표] 문항 내용(검색 결과·문제 그림·문제 글)은 로그인한 회원에게만 준다.
 * 10/25 로봇이 비로그인으로 시험지 만들기를 하루 600번 열어 문제 그림을 받아 갔다 — "비로그인은 아무것도 못 하게".
 * 로그인 안 했으면 401 응답을, 했으면 null 을 돌려준다.
 */
export async function memberOnly(): Promise<NextResponse | null> {
    if (await requestUser()) return null;   // [12/22] 이 요청에서 한 번 확인한 결과를 같이 쓴다(세션 확인 실패도 비로그인으로 본다 — 그대로)
    return NextResponse.json({ success: false, error: '로그인이 필요합니다.' }, { status: 401 });
}
