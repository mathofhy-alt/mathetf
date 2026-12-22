import { createAdminClient } from '@/utils/supabase/server-admin';
import { createClient } from '@/utils/supabase/server';
import { headers } from 'next/headers';
import type { CatalogDb } from './scope';
import { STORE_ITEM_TYPE } from '@/lib/store/config';

/**
 * 회원 전용 개인DB (2026-10-06) — 개인DB 요청으로 받은 시중 교재를 운영자가 DB 로 만들어 그 회원에게만 판다.
 *
 * 공개 자료표(exam_materials)에는 넣지 않는다. 홈·학교·사이트맵 등 공개 페이지 15곳 이상이 그 표를 읽기 때문.
 *  - 상품: private_dbs (주인 회원 · 가격 · 문항 묶음 source_db_id)
 *  - 문항: questions.work_status = 'private' — 전체검색·유사문항·예상문제·프린트변형·자동출제 등은
 *    전부 'sorted' 만 읽으므로 다른 회원에게는 자동으로 안 나온다.
 *  - 주인이 결제하면(purchased_items item_type='PRIVATE_DB') 그 회원의 출제 자료 목록에만 추가된다.
 *    question_bank_candidates 는 범위의 sources 로 직접 지정된 경우에만 private 문항을 낸다(20261006_private_db.sql).
 */
export const PRIVATE_ITEM_TYPE = 'PRIVATE_DB';
const ADMIN_EMAIL = 'mathofhy@naver.com';

export type PrivateDb = { id: string; owner_user_id: string; title: string; source_db_id: string; subject: string | null; grade: string | null; price: number | null; request_id: string | null };

async function currentUser() {
    try { return (await createClient().auth.getUser()).data.user; } catch { return null; }
}

// [12/22] 한 요청 안에서는 한 번만 계산한다 — 저장·검색 경로가 자료 목록(privateCatalog)과 문항 거르기(stripPrivate)에서 같은 조회를 두 번 돌았다.
//   기억 범위는 「이 요청」뿐이다(요청마다 새로 생기는 헤더 객체가 열쇠, 요청이 끝나면 같이 사라진다). 시간으로 기억하는 권한 캐시가 아니다.
//   요청 밖(스크립트·빌드)이거나 열쇠를 못 얻으면 기억 없이 예전처럼 매번 계산한다.
const perRequest = new WeakMap<object, Promise<PrivateDb[]>>();
/** 이 회원이 쓸 수 있는 전용 DB — 주인이면서 결제했거나(가격 0 이면 결제 불필요), 운영자면 전부 */
export function usablePrivateDbs(): Promise<PrivateDb[]> {
    let key: object | null = null;
    try { key = headers() as unknown as object; } catch { key = null; }
    if (!key || typeof key !== 'object') return computeUsablePrivateDbs();
    const hit = perRequest.get(key);
    if (hit) return hit;
    const task = computeUsablePrivateDbs();
    perRequest.set(key, task);
    return task;
}
async function computeUsablePrivateDbs(): Promise<PrivateDb[]> {
    const user = await currentUser();
    if (!user) return [];
    const sb = createAdminClient();
    // Store purchases use the same scope and image authorization as owner-only DBs.
    // Unpublishing a book or changing its price does not revoke a purchase.
    // [12/22] 서점 구매·내 전용 DB·전용 DB 결제를 동시에 읽는다 — 전에는 차례로 3~4왕복이 검색·단원 목록 요청마다 본 조회 앞에 붙었다
    const isAdmin = user.email === ADMIN_EMAIL;
    //   (.then 을 붙여야 요청이 바로 나간다 — 빌더는 await 할 때 출발한다. 오류는 던지지 않고 { error } 로 온다)
    const mineTask = isAdmin ? null : sb.from('private_dbs').select('*').eq('owner_user_id', user.id).then(r => r);
    const paidTask = isAdmin ? null : sb.from('purchased_items').select('item_id').eq('user_id', user.id).eq('item_type', PRIVATE_ITEM_TYPE).then(r => r);
    let storeRows: PrivateDb[] = [];
    try {
        const { data: bookPaid, error: paidError } = await sb.from('purchased_items').select('item_id').eq('user_id', user.id).eq('item_type', STORE_ITEM_TYPE);
        if (paidError) throw paidError;
        if (user.email === ADMIN_EMAIL || bookPaid?.length) {
            let query = sb.from('store_books').select('id,title,source_db_id,subject,grade,price');
            if (user.email !== ADMIN_EMAIL) query = query.in('id', bookPaid!.map(p => p.item_id));
            const { data, error } = await query;
            if (error) throw error;
            // [11/17] PDF 책(문항 묶음 없음)은 개인DB 목록에 넣지 않는다
            storeRows = (data || []).filter(b => !!b.source_db_id).map(b => ({ ...b, source_db_id: b.source_db_id as string, owner_user_id: user.id, request_id: null }));
        }
    } catch (error) {
        // This lookup only adds entitlements. Keep owner-only DBs usable on failure.
        console.error('[Store DB entitlements]', error);
    }
    if (user.email === ADMIN_EMAIL) {
        const { data } = await sb.from('private_dbs').select('*').order('created_at');
        // 같은 교재를 여러 회원에게 연결하면 줄이 여러 개 — 운영자 목록에는 교재마다 하나(10/7)
        const seen = new Set<string>();
        return [...((data || []) as PrivateDb[]), ...storeRows].filter(db => !seen.has(db.source_db_id) && !!seen.add(db.source_db_id));
    }
    const [{ data: mine }, { data: paid }] = await Promise.all([mineTask!, paidTask!]);
    if (!mine?.length) return storeRows;
    const paidIds = new Set((paid || []).map(p => p.item_id));
    return [...(mine as PrivateDb[]).filter(db => db.price === 0 || paidIds.has(db.id)), ...storeRows];
}

/**
 * [10/7] 교재 폴더 — 상품의 source_db_id 가 교재 이름(맨 앞 이름)이면, 문항 묶음 '교재 > 단원 > 스텝' 전부가 그 상품이다.
 *   결제·연결은 교재 하나, 출제 자료 목록에는 묶음마다 한 칸(폴더 트리로 보이게 path 를 붙인다).
 *   예전 상품(묶음 하나를 그대로 가리킴)은 아래 묶음이 없으니 예전처럼 한 칸.
 */
export const PATH_SEP = ' > ';
/** [10/8] 관리자 '미분류'·일괄 삭제에서 회원 전용 교재를 빼는 PostgREST or 조건 두 개(같이 걸면 AND).
 *  예전엔 neq('work_status','sorted') 라 private 쎈이 미분류에 섞였고 '미분류 전체 삭제'가 교재 4,335문항을 지울 수 있었다. */
export const ADMIN_UNSORTED_OR = 'work_status.is.null,work_status.not.in.(sorted,private)';
export const NOT_TEXTBOOK_OR = 'source_db_id.is.null,source_db_id.not.like.*>*';
/** 교재 문항인가(상태 private 이거나 경로 ' > ' 가 붙은 묶음 — 등록 중 pending 포함) */
export const isTextbookRow = (r: { work_status?: string | null; source_db_id?: string | null }) => r.work_status === 'private' || (r.source_db_id || '').includes(PATH_SEP);
/** 이 상품이 이 묶음을 포함하나 — 같거나, 교재 이름 아래 경로 */
export const coversSource = (dbSource: string, source: string) => source === dbSource || source.startsWith(dbSource + PATH_SEP);
const likeEscape = (s: string) => s.replace(/[\\%_]/g, m => '\\' + m);
/** 교재 이름 아래 묶음 찾기용 LIKE 패턴 */
export const subPattern = (dbSource: string) => likeEscape(dbSource + PATH_SEP) + '%';

type Bundle = { source: string; n: number };
const bundleMemo = new Map<string, { at: number; list: Bundle[] }>();
/**
 * [12/5] 전용 문항의 묶음별 문항 수를 한 번에 받는다(private_bundle_counts, 20261205e). 10분 기억.
 *   예전엔 교재마다 따로 문항을 훑어서, 전용 교재 37권이 전부 붙는 운영자 계정은 식은 인스턴스에서 자료 목록이 4초 걸렸다(조회 60번 안팎).
 *   함수가 없거나 실패하면 null → 아래에서 예전처럼 교재마다 조회한다.
 */
let allBundleCounts: { at: number; ttl: number; value: Promise<Map<string, number> | null> } | null = null;
function bundleCounts(): Promise<Map<string, number> | null> {
    if (allBundleCounts && Date.now() - allBundleCounts.at < allBundleCounts.ttl) return allBundleCounts.value;
    const value = (async () => {
        try {
            const { data, error } = await createAdminClient().rpc('private_bundle_counts');
            if (error || !data || typeof data !== 'object') return null;
            return new Map<string, number>(Object.entries(data as Record<string, number>).map(([source, n]) => [source, Number(n)]));
        } catch { return null; }
    })();
    const entry = { at: Date.now(), ttl: 600_000, value };
    allBundleCounts = entry;
    void value.then(v => { if (!v) entry.ttl = 60_000; });   // 실패는 1분만 기억한다(그동안은 예전 길) — 교재마다 다시 부르지 않게
    return value;
}
const bundleOrder = (a: Bundle, b: Bundle) => a.source.localeCompare(b.source, 'ko', { numeric: true });
/** 교재 아래 묶음(전용으로 바뀐 문항만) — 10분 기억한다 */
async function bundlesUnder(dbSource: string): Promise<Bundle[]> {
    // 개수 표가 있으면 매번 거기서 걸러 쓴다(교재별 기억을 또 거치면 10분 + 10분으로 겹친다). 2,622줄 접두 비교라 1ms 안쪽.
    const counts = await bundleCounts();
    if (counts) {
        const prefix = dbSource + PATH_SEP;   // 아래 like 조건(subPattern)과 같은 뜻: 「교재 이름 > 」으로 시작
        const list: Bundle[] = [];
        const root = counts.get(dbSource);   // 교재 이름 그대로인 묶음(서점 책 등) — 아래 예전 길의 rootCount 와 같다
        if (root) list.push({ source: dbSource, n: root });
        for (const [source, n] of counts) if (source.startsWith(prefix)) list.push({ source, n });
        return list.sort(bundleOrder);
    }
    const hit = bundleMemo.get(dbSource);
    if (hit && Date.now() - hit.at < 600_000) return hit.list;
    const sb = createAdminClient();
    const count = new Map<string, number>();
    const { count: rootCount, error: rootError } = await sb.from('questions').select('id', { count: 'exact', head: true })
        .eq('work_status', 'private').eq('source_db_id', dbSource);
    if (rootError) throw rootError;
    if (rootCount) count.set(dbSource, rootCount);
    for (let from = 0; from < 50_000; from += 1000) {
        const { data, error } = await sb.from('questions').select('id, source_db_id').eq('work_status', 'private')
            .like('source_db_id', subPattern(dbSource)).order('id').range(from, from + 999);
        if (error) throw error;
        for (const r of data || []) count.set(r.source_db_id, (count.get(r.source_db_id) || 0) + 1);
        if ((data || []).length < 1000) break;
    }
    const list = [...count].map(([source, n]) => ({ source, n })).sort(bundleOrder);
    bundleMemo.set(dbSource, { at: Date.now(), list });
    return list;
}

/** 출제 자료 목록에 붙일 형태. school 자리에 '내 개인DB' 를 넣어 목록에서 한데 묶여 보이게 한다. */
export async function privateCatalog(): Promise<CatalogDb[]> {
    const out: CatalogDb[] = [];
    for (const db of await usablePrivateDbs()) {
        const base = { school: '내 개인DB', grade: db.grade || undefined, subject: db.subject || undefined, file_type: 'DB', exam_type: '개인DB', private: true };
        const subs = await bundlesUnder(db.source_db_id).catch(() => [] as Bundle[]);
        if (!subs.length) { out.push({ ...base, id: db.id, title: db.title, source_db_id: db.source_db_id } as CatalogDb); continue; }
        // 칸 id = 상품 id + 경로 — 묶음이 늘어도 기존 칸 id 가 바뀌지 않는다
        for (const b of subs) {
            if (b.source === db.source_db_id) { out.push({ ...base, id: db.id, title: db.title, source_db_id: b.source, book: db.title, question_count: b.n } as CatalogDb); continue; }
            out.push({
                ...base, id: `${db.id}::${b.source.slice(db.source_db_id.length + PATH_SEP.length)}`, title: b.source, source_db_id: b.source,
                book: db.title, path: b.source.slice(db.source_db_id.length + PATH_SEP.length).split(PATH_SEP), question_count: b.n,
            } as CatalogDb);
        }
    }
    return out;
}

/** 문항 id 로 내용을 주는 경로용 — 쓸 수 없는 전용 문항을 뺀다. rows 에 work_status·source_db_id 가 있어야 한다. */
export async function stripPrivate<T extends { work_status?: string | null; source_db_id?: string | null }>(rows: T[]): Promise<T[]> {
    if (!rows.some(r => r.work_status === 'private')) return rows;
    const allowed = (await usablePrivateDbs()).map(db => db.source_db_id);
    return rows.filter(r => r.work_status !== 'private' || (!!r.source_db_id && allowed.some(a => coversSource(a, r.source_db_id!))));
}
