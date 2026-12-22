// [12/22] 시험지 만들기 화면 7곳에 따로 있던 「by-ids 로 문항 받기 → id 순서대로 다시 줄 세우기」를 한 곳으로 모았다.
//   성공 판정(개수 일치·5문항 고정·일부만 와도 진행 등)은 곳마다 달라서 호출하는 쪽에 그대로 둔다.

/** POST /api/questions/by-ids. 통신·JSON 오류는 그대로 던진다(호출처가 예전처럼 처리). */
export async function requestByIds(body: Record<string, unknown>): Promise<{ ok: boolean; result: any }> {
    const res = await fetch('/api/questions/by-ids', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { ok: res.ok, result: await res.json() };
}

/** 받은 문항을 요청한 id 순서로. 응답에 없는 id 는 건너뛴다. */
export function inIdOrder(ids: string[], rows: any[] | null | undefined): any[] {
    const map = new Map<string, any>();
    for (const q of rows || []) if (q && !map.has(q.id)) map.set(q.id, q);   // 같은 id 가 둘이면 앞의 것(예전 find 와 같게)
    return ids.map(id => map.get(id)).filter(Boolean);
}
