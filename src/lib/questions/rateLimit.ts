/**
 * [12/22] 문항 API 의 경량 IP 속도 제한 — 검색·그림·by-ids 라우트에 같은 함수가 세 벌 복사돼 있던 것을 한 곳으로 모았다.
 *   규칙은 그대로다: 인스턴스 메모리에 (열쇠 → 창 안의 횟수)를 두고, 창(기본 60초) 안에 max 번을 넘으면 true.
 *   best-effort(인스턴스 단위) — 사람은 절대 안 걸리고 봇만 걸리는 수준. 라우트별 한도와 기억 이름(globalThis 의 Map)은 호출하는 쪽이 예전 값 그대로 넘긴다.
 *   달라진 것 하나: 전에는 지난 기록을 지우지 않아 인스턴스가 오래 살면 IP 수만큼 Map 이 커졌다. 5,000칸을 넘으면 창이 지난 기록만 지운다(판정에는 영향 없음).
 */
type Rec = { count: number; resetAt: number };

export function makeRateLimiter(globalKey: string, max: number, windowMs = 60_000): (key: string) => boolean {
    const store = globalThis as unknown as Record<string, Map<string, Rec> | undefined>;
    const hits: Map<string, Rec> = store[globalKey] || new Map();
    store[globalKey] = hits;
    return (key: string): boolean => {
        const now = Date.now();
        const rec = hits.get(key);
        if (!rec || now > rec.resetAt) {
            if (hits.size > 5000) for (const [k, r] of hits) if (now > r.resetAt) hits.delete(k);
            hits.set(key, { count: 1, resetAt: now + windowMs });
            return false;
        }
        rec.count++;
        return rec.count > max;
    };
}
