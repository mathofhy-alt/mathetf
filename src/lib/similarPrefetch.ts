'use client';

/**
 * 유사문항 결과 미리 받기 (2026-10-01).
 * '유사' 버튼에 마우스를 올리거나 손가락을 대는 순간 요청을 시작해 두고,
 * 모달이 열리면 같은 요청을 이어받는다. 같은 문항을 다시 열 때도 다시 받지 않는다.
 * 실패한 요청은 지워서 다음에 다시 시도하게 한다.
 */

export type SimilarResult = { ok: boolean; json: any };

const metaCache = new Map<string, Promise<SimilarResult>>();
const imageCache = new Map<string, Promise<Record<string, any[]>>>();
const MAX_ENTRIES = 60;

function remember<T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>, keep: (v: T) => boolean): Promise<T> {
    const hit = map.get(key);
    if (hit) return hit;
    const p = make().then(v => { if (!keep(v)) map.delete(key); return v; }, e => { map.delete(key); throw e; });
    map.set(key, p);
    if (map.size > MAX_ENTRIES) map.delete(map.keys().next().value as string);
    return p;
}

export const DEFAULT_SIMILAR_BASIS: 'statement' | 'solution' = 'statement';

export function fetchSimilarMeta(id: string, basis: 'statement' | 'solution' = DEFAULT_SIMILAR_BASIS): Promise<SimilarResult> {
    return remember(metaCache, `${id}|${basis}`,
        // [12/4] 추천(statement)은 split=1 — 쌍둥이·확장 각 10개(합 20 = 이미지 API 상한)
        // [12/22] nolog=1 — 이 요청은 버튼에 올리기만 해도 나가므로 「클릭」으로 기록하지 않는다(기록은 창이 열릴 때 logSimilarOpen).
        // [12/22] img=1 — 카드 그림 정보를 같은 응답에 받는다(전에는 이 응답 뒤 /api/questions/images 로 한 번 더 왕복).
        () => fetch(`/api/pro/similar-questions?id=${id}&limit=10&meta=1&nolog=1&img=1&basis=${basis}${basis === 'statement' ? '&split=1' : ''}`)
            .then(async r => {
                const json = await r.json().catch(() => ({}));
                // 같이 온 그림은 그림 기억에 넣어 둔다 → 뒤따르는 fetchSimilarImages(같은 id 목록)가 요청 없이 끝난다. 없으면(옛 서버·2초 초과) 예전처럼 따로 받는다.
                if (r.ok && json?.success && json.images && typeof json.images === 'object') {
                    const ids: string[] = (json.data || []).map((q: any) => q.id);
                    if (ids.length > 0) remember(imageCache, ids.join(','), () => Promise.resolve(json.images as Record<string, any[]>), () => true);
                }
                return { ok: r.ok, json };
            }),
        v => v.ok && v.json?.success);
}

// [12/22] 「유사 창을 실제로 열었다」 기록 — 재정렬 우선순위(similar_click_log)용. 미리 받기는 기록하지 않으므로 창이 열릴 때 한 번 보낸다.
//   전과 같이 한 화면에서 문항당 1건(전에는 결과 기억 때문에 다시 열어도 요청이 안 나가 1건이었다). 실패하면 다음에 다시 보낸다.
const openLogged = new Set<string>();
export function logSimilarOpen(id: string | undefined) {
    if (!id || openLogged.has(id)) return;
    openLogged.add(id);
    fetch(`/api/pro/similar-questions?id=${id}&log=1`, { cache: 'no-store', keepalive: true })
        .then(r => { if (!r.ok) openLogged.delete(id); }, () => { openLogged.delete(id); });
}

export function fetchSimilarImages(ids: string[]): Promise<Record<string, any[]>> {
    if (ids.length === 0) return Promise.resolve({});
    return remember(imageCache, ids.join(','),
        () => fetch('/api/questions/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) })
            .then(async r => { const j = await r.json(); if (!r.ok || !j.success) throw new Error('이미지 요청 실패'); return j.images || {}; }),
        () => true);
}

/** 버튼에 올리거나 누르기 시작할 때 부른다. 결과와 그 이미지까지 미리 받아 둔다. */
export function prefetchSimilar(id: string | undefined, basis: 'statement' | 'solution' = DEFAULT_SIMILAR_BASIS) {
    if (!id) return;
    fetchSimilarMeta(id, basis)
        .then(({ ok, json }) => { if (ok && json?.success) fetchSimilarImages((json.data || []).map((q: any) => q.id)).catch(() => { }); })
        .catch(() => { });
}
