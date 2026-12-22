import type { Folder } from '@/types/storage';

/**
 * [12/22] 보관함 창들이 같은 폴더 나무를 겹쳐 받지 않게 하는, 브라우저 탭 안의 작은 기억(새로고침하면 사라진다).
 *
 * ① 저장 위치 창(SaveLocationModal) — 열 때마다 스피너를 보여 주며 폴더 나무를 새로 받았다.
 *    마지막으로 본 나무를 먼저 그리고 뒤에서 조용히 한 번 갱신한다. 다른 회원 것이 보이지 않게 회원 id 로 묶는다.
 * ② 탐색기(FolderExplorer) — 부모가 미리 받아 준 목록(initialData)을 그대로 믿어도 되는지 판단한다.
 *    탐색기 안에서 폴더·시험지를 바꾼 적이 있으면(만들기·이름·옮기기·삭제) 부모가 가진 목록은 낡았을 수 있어 다시 받는다.
 */
let changeSeq = 0;
const seenAt = new WeakMap<object, number>();
// [12/22 검토 반영] 그 미리받기를 본 때의 부모 저장·삭제 횟수(refreshKey) — 그 뒤로 횟수가 올랐는데 같은 객체가 그대로면 부모의 재미리받기가 실패한 것이다
const seenRefresh = new WeakMap<object, number>();

/** 보관함 내용을 바꾸는 요청을 보냈다 — 이 뒤로는 전에 받아 둔 미리받기를 믿지 않는다 */
export function markStorageChanged() { changeSeq++; }
/** 이 미리받기를 그대로 써도 되나: 처음 보는 것이면 그동안 바꾼 적이 없어야 하고, 본 것이면 본 뒤로 바꾼 적이 없어야 한다 */
export function prefetchIsFresh(data: object, refreshKey?: number): boolean {
    const at = seenAt.get(data);
    const seenKey = seenRefresh.get(data);
    if (refreshKey !== undefined && seenKey !== undefined && refreshKey > seenKey) return false;
    return at === undefined ? changeSeq === 0 : at === changeSeq;
}
export function notePrefetchSeen(data: object, refreshKey?: number) {
    seenAt.set(data, changeSeq);
    if (refreshKey !== undefined) seenRefresh.set(data, refreshKey);
}
/** [12/22 검토 반영] 순서가 뒤바뀌어 도착했을 수 있는 미리받기 — 다음에 탐색기가 뜰 때도 믿지 않고 다시 받게 한다 */
export function distrustPrefetch(data: object) { seenAt.set(data, -1); }

let examTree: { uid: string; folders: Folder[] } | null = null;
export function cachedExamTree(uid: string | null | undefined): Folder[] | null {
    return uid && examTree && examTree.uid === uid ? examTree.folders : null;
}
export function rememberExamTree(uid: string | null | undefined, folders: Folder[]) {
    if (!uid) return;
    // 서버가 아직 id 를 안 준 임시 폴더(tmp-…)는 빼고 기억한다 — 저장 위치로 고르면 저장이 실패한다
    examTree = { uid, folders: folders.filter(f => !String(f.id).startsWith('tmp-')) };
}
