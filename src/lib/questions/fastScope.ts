import { createHash } from 'crypto';
import { gzipSync, gunzipSync } from 'zlib';
import { unstable_cache } from 'next/cache';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { isPersonalDbFree } from '@/lib/config';
import { availableCatalog } from './catalog';
import { privateCatalog } from './privateDb';
import { resolveScope, toScopeRule, type CatalogDb, type ScopeRule } from './scope';

/**
 * 시험지출제 검색·단원목록의 '범위' 계산을 빠르게 하는 서버 공용 모듈 (2026-10-01).
 *
 * 실측(운영): 검색 1회마다 자료 목록(exam_materials 2,212행, 3쪽)을 새로 읽고,
 * '전체' 선택이면 2,212개 규칙으로 4.8만 문항을 걸러 검색 2~7초 · 단원목록 16초가 걸렸다.
 *  - 자료 목록은 등록 배치 때만 바뀐다 → 5분 캐시 (무료 모드 한정: 유료 모드는 사용자별 구매 목록이라 캐시 불가)
 *  - '전체' 범위에서 빠지는 문항은 ~560개뿐 → 그 목록만 30분 캐시하고 question_bank_all 로 '제외'만 한다
 *  - 단원목록은 같은 범위면 모두에게 같은 결과 → 범위 해시로 10분 캐시
 * 새 SQL 함수(20261001_question_bank_speed.sql)가 없으면 호출부가 예전 길로 돌아간다.
 */

const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20);

/**
 * 인스턴스 메모리 캐시. [2026-10-02 배포 실측] Vercel 에서는 이 라우트들(force-dynamic)의 unstable_cache 가
 * 유지되지 않아 '전체' 검색이 매번 범위 밖 목록(1.3초)을 새로 계산했다(로컬 next start 에선 정상).
 * 같은 인스턴스가 연달아 요청을 받으므로 메모리에 한 번 더 들고 있는다. 실패한 계산은 지운다.
 */
const memoStore: Map<string, { at: number; value: Promise<any> }> = (globalThis as any).__qb_memo || new Map();
(globalThis as any).__qb_memo = memoStore;
function memo<T>(key: string, ttlMs: number, make: () => Promise<T>): Promise<T> {
    const hit = memoStore.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = make().catch(e => { memoStore.delete(key); throw e; });
    memoStore.set(key, { at: Date.now(), value });
    if (memoStore.size > 200) memoStore.delete(memoStore.keys().next().value as string);
    return value;
}

// [12/23] 자료 목록은 압축해서 캐시에 넣는다. Next 데이터 캐시는 한 칸이 2MB(글자 수)를 넘으면 조용히 저장을 건너뛰는데,
//   목록(6,946행)은 JSON 으로 약 192만 글자이고 캐시가 한 번 더 따옴표를 풀어 적으면 그 한도를 넘는다 → 인스턴스가 새로 뜰 때마다 표를 다시 읽고 있었다.
//   gzip + base64 로 약 47만 글자(따옴표 없음)라 자료가 3만 행쯤 될 때까지 여유가 있다. 내용은 같다(JSON 왕복은 전에도 캐시가 하던 것).
//   캐시는 기한(5분)이 지난 칸도 일단 그대로 돌려주고 뒤에서 새로 읽는다 — 밤새 요청이 없다가 온 첫 요청이 등록 배치 이전 목록을 받을 수 있다.
//   그래서 만든 시각을 같이 넣어 두고, 5분이 넘은 칸이면 쓰지 않고 표를 바로 읽는다(칸은 Next 가 뒤에서 새로 채운다).
const freeCatalogPacked = unstable_cache(async () => `${Date.now()}:${gzipSync(JSON.stringify(await availableCatalog())).toString('base64')}`, ['qb-catalog-v3'], { revalidate: 300, tags: ['qb-catalog'] });
const cachedFreeCatalog = () => memo('catalog', 300_000, async () => {
    const packed = await freeCatalogPacked();
    const cut = packed.indexOf(':');
    if (Date.now() - Number(packed.slice(0, cut)) > 300_000) return availableCatalog();
    return JSON.parse(gunzipSync(Buffer.from(packed.slice(cut + 1), 'base64')).toString('utf8')) as CatalogDb[];
});
/** [12/22] 자료 목록 API 용 — 무료 모드에서는 검색과 같은 5분 기억본을 쓴다(전에는 진입마다 6,946행을 새로 읽었다). 유료 모드는 사람마다 달라 그대로 읽는다. */
export const sharedCatalog = () => isPersonalDbFree() ? cachedFreeCatalog() : availableCatalog();

const requestedIds = (requested: unknown): string[] =>
    Array.isArray(requested) ? [...new Set(requested.map((db: any) => typeof db === 'string' ? db : db?.id).filter((id: unknown): id is string => typeof id === 'string'))] : [];

/**
 * 요청 범위를 규칙으로 바꾼다. 캐시된 자료 목록에 없는 자료(방금 등록된 회차)가 섞여 있으면
 * 캐시를 건너뛰고 한 번 더 새 목록으로 확인한다 — 캐시 때문에 새 자료가 '이용할 수 없음' 으로 막히지 않게.
 *
 * [12/5] whole = true 면 「이 회원이 쓸 수 있는 자료 전부」로 푼다. 예전엔 화면이 자료 id 를 전부(5,739개, 224KB) 올려 보냈다.
 *   서버가 아는 목록으로 채우므로 올려 보낸 id 와 같은 집합이고(무료 모드 = 공용 전체 + 내 전용, 유료 모드 = 구매한 것), 권한이 넓어지지 않는다.
 *   돌려주는 requested 는 실제로 쓴 id 목록 — isWholeCatalog 에 그대로 넘긴다.
 */
export async function resolveRequestScope(requested: unknown, mockSlug?: unknown, whole = false): Promise<{ catalog: CatalogDb[]; scope: ScopeRule[]; requested: unknown }> {
    // 회원 전용 개인DB 는 사람마다 달라 공용 캐시 밖에서 붙인다 (10/6)
    // [12/22] 전용 교재 조회와 공용 목록을 동시에 기다린다(공용은 보통 기억본이라 식은 인스턴스에서만 이득)
    const minePromise = privateCatalog();
    const pick = (catalog: CatalogDb[]) => whole ? catalog.filter(db => !db.availability).map(db => db.id) : requested;
    // [12/22] 「전체」(whole) 요청은 범위 규칙을 쓸 때 만든다. 전에는 검색마다 자료 수(약 7천)만큼 규칙을 만들었는데, 빠른 길(범위 밖 문항만 빼기)에서는 그 규칙을 쓰지 않고 버렸다.
    //   빠른 길이 안 될 때(대체 길)는 scope 를 읽는 순간 예전과 똑같은 계산(resolveScope)이 돈다. 전체 요청의 id 는 방금 이 목록에서 뽑은 것이라
    //   resolveScope 가 내던 오류(없는 자료·이용 불가)는 날 수 없고, 개수 상한만 미리 확인한다. 모의고사 회차 제한(mockSlug)이 있으면 예전처럼 바로 만든다(오류를 여기서 내야 한다).
    const build = (catalog: CatalogDb[]) => {
        const req = pick(catalog);
        if (!whole || mockSlug) return { catalog, scope: resolveScope(catalog, req, mockSlug), requested: req };
        if (!Array.isArray(req) || req.length > 20000) throw new Error('선택한 자료 범위를 확인해주세요.');   // resolveScope 첫 줄과 같은 검사
        let made: ScopeRule[] | null = null;
        return { catalog, requested: req as unknown, get scope(): ScopeRule[] { return made ?? (made = resolveScope(catalog, req, mockSlug)); } };
    };
    if (!isPersonalDbFree()) {
        const [shared, mine] = await Promise.all([availableCatalog(), minePromise]);
        return build([...shared, ...mine]);
    }
    const [shared, mine] = await Promise.all([cachedFreeCatalog(), minePromise]);
    let catalog = [...shared, ...mine];
    sharedBaseOf.set(catalog, shared);   // 이 목록의 공용 부분 = 5분 기억본(같은 배열) → 아래 sharedParts 가 계산을 다시 쓰게
    try { return build(catalog); }
    catch (e) {
        const known = new Set(catalog.map(db => db.id));
        if (requestedIds(requested).every(id => known.has(id))) throw e;  // 목록 문제가 아님 → 그대로 에러
        catalog = [...await availableCatalog(), ...mine];
        return build(catalog);
    }
}

/**
 * [12/22] 공용 자료 목록에서 나오는 값(쓸 수 있는 자료·전체 규칙·id 해시)을 목록마다 한 번만 계산한다.
 *   전에는 「전체」 검색 요청마다(문항 요청·개수 요청 각각) 규칙 약 7천 개를 다시 만들고 id 7천 개를 정렬·해시하기를 두 번씩 했다.
 *   열쇠는 5분 기억본 배열 그 자체 — 기억본이 새로 읽히면 새 배열이라 저절로 다시 계산한다. 요청마다 새로 만드는 합친 목록은 sharedBaseOf 로 그 원본을 찾는다.
 *   원본을 못 찾는 목록(유료 모드·새로 읽은 목록·다른 호출부)은 예전처럼 그 자리에서 계산한다. 결과 값은 같다.
 */
const sharedBaseOf = new WeakMap<CatalogDb[], CatalogDb[]>();
type SharedParts = { scope: ScopeRule[]; idsHash: string };
const sharedPartsMemo = new WeakMap<CatalogDb[], SharedParts>();
function computeParts(catalog: CatalogDb[]): SharedParts {
    const ready = catalog.filter(db => !db.availability && !db.private);   // 공용 캐시 — 사람마다 다른 전용 DB 는 뺀다
    const ids = ready.map(db => db.id);
    return { scope: resolveScope(ready, ids), idsHash: hash([...ids].sort()) };
}
function sharedParts(catalog: CatalogDb[]): SharedParts {
    const base = sharedBaseOf.get(catalog);
    if (!base) return computeParts(catalog);
    let parts = sharedPartsMemo.get(base);
    if (!parts) { parts = computeParts(base); sharedPartsMemo.set(base, parts); }   // 공용 기억본에는 전용 DB 가 없다 → 합친 목록으로 계산한 것과 같다
    return parts;
}

/** 이용 가능한 자료를 전부 고른 요청인가 ('전체 선택' 버튼, 또는 미선택 → 클라이언트가 전체를 보냄) */
export function isWholeCatalog(catalog: CatalogDb[], requested: unknown, mockSlug?: unknown): boolean {
    if (mockSlug) return false;
    const ids = new Set(requestedIds(requested));
    // 전용 개인DB 를 골랐으면 빠른길(question_bank_all = sorted 만)을 못 쓴다 → 범위 계산 길로
    if (catalog.some(db => db.private && ids.has(db.id))) return false;
    const ready = catalog.filter(db => !db.availability && !db.private);
    return ready.length > 0 && ready.every(db => ids.has(db.id));
}

/**
 * [12/5] 「공용 자료 전부(+ 내 전용 교재 몇 개)」인 요청인가 — 그렇다면 같이 고른 전용 교재 묶음 이름을 돌려준다(없으면 빈 배열). 아니면 null.
 *   예전(isWholeCatalog)엔 전용 교재가 하나라도 섞이면 빠른 길을 못 탔다. 운영자 계정은 전용 교재 37권(2,622묶음)이 전부 붙어 있어
 *   미선택 검색이 규칙 8,361개짜리 범위 길로 갔다(2.5~3.4초, 일반 회원 0.7초). question_bank_typed 의 넷째 인자(p_also_sources)가
 *   그 묶음의 전용 문항을 같이 내주므로(20261205d), 공용은 빠른 길로 가고 전용만 묶음 이름으로 붙인다.
 *   전용 교재 규칙이 「출처 지정」 하나뿐일 때만 — 다른 꼴이 섞이면 null(→ 예전처럼 범위 길).
 */
export function wholeWithPrivateSources(catalog: CatalogDb[], requested: unknown, mockSlug?: unknown): string[] | null {
    if (mockSlug) return null;
    const ids = new Set(requestedIds(requested));
    const ready = catalog.filter(db => !db.availability && !db.private);
    if (!ready.length || !ready.every(db => ids.has(db.id))) return null;
    const rules = catalog.filter(db => db.private && ids.has(db.id)).map(toScopeRule);
    if (!rules.every(r => Array.isArray(r.sources) && r.sources.length > 0 && Object.keys(r).length === 1)) return null;
    return [...new Set(rules.flatMap(r => r.sources as string[]))];
}

const missingFunction = (error: any) => ['PGRST202', '42883'].includes(error?.code);

/**
 * '전체' 범위에서 빠지는 문항 id. 새 SQL 함수가 없으면 null(→ 예전 길).
 * 에러는 캐시되지 않도록 던진 뒤 여기서 null 로 바꾼다.
 */
export async function wholeCatalogIneligible(catalog: CatalogDb[]): Promise<string[] | null> {
    // [12/22] 규칙·해시는 공용 목록마다 한 번만(sharedParts). 캐시 포장(unstable_cache)도 기억값이 없을 때만 만든다.
    const { scope, idsHash } = sharedParts(catalog);
    try {
        return await memo(`ineligible:${idsHash}`, 1_800_000, () => unstable_cache(async () => {
            const { data, error } = await createAdminClient().rpc('question_bank_scope_ineligible', { p_scope: scope });
            if (error) throw Object.assign(new Error(error.message), { code: error.code });
            return (data || []) as string[];
        }, ['qb-all-ineligible-v1', idsHash], { revalidate: 1800, tags: ['qb-catalog'] })());
    }
    catch (e: any) {
        if (!missingFunction(e)) console.error('[fastScope] ineligible:', e?.message);
        return null;
    }
}

/**
 * 단원·개념 목록. 같은 범위·옵션이면 10분간 캐시된 결과를 모두가 같이 쓴다.
 *
 * [12/22] 새 함수(_v2, 20261222_filter-search_facets_v2.sql)가 있으면 그것을 부른다 — 줄마다 total(단원 문항 수)·concept_counts(개념별 문항 수)가 더 온다.
 *   화면의 개념 태그 「5% 거르기」가 이 숫자로 동작한다(옛 함수는 개념 이름만 줘서 그 규칙이 늘 헛돌았다). subject·unit·is_off_curriculum·key_concepts 는 옛 함수와 같다.
 *   새 함수가 아직 없으면(PGRST202 / 42883) 옛 함수로 가고 그 사실을 10분 기억해 요청마다 두 번 부르지 않는다. 그 밖의 실패는 그 요청만 옛 함수로 간다(기억하지 않음). SQL 을 적용하면 10분 안에 저절로 넘어간다.
 *   기억 열쇠는 v2 를 따로 쓴다 — 옛 꼴과 새 꼴이 한 열쇠에 섞이지 않게.
 */
let facetsV2MissingUntil = 0;
export async function cachedFacets(catalog: CatalogDb[], scope: ScopeRule[] | (() => ScopeRule[]), whole: boolean, includeOff: boolean): Promise<any[]> {
    const sb = createAdminClient();
    const call = async (fn: string, args: Record<string, unknown>) => {
        const { data, error } = await sb.rpc(fn, args);
        if (error) throw Object.assign(new Error(error.message), { code: error.code });
        return data || [];
    };
    // 새 함수 먼저, 안 되면 옛 함수. 새 함수가 없을 때뿐 아니라 실패(시간 초과 등)해도 옛 함수로 간다 — 새 함수 때문에 단원 목록이 지금보다 나빠지는 일이 없게.
    const viaEither = async (v2: () => Promise<any[]>, v1: () => Promise<any[]>) => {
        if (Date.now() >= facetsV2MissingUntil) {
            try { return await v2(); }
            catch (e: any) {
                // 「함수 없음」일 때만 10분 기억한다. 일시 실패(시간 초과 등)는 이번 요청만 옛 함수로 보낸다 — 한 번 삐끗했다고 10분간 옛 꼴 트리가 섞여 나가지 않게.
                if (missingFunction(e)) facetsV2MissingUntil = Date.now() + 600_000;
                else console.error('[fastScope] facets v2:', e?.message);
            }
        }
        return v1();
    };
    if (whole) {
        const excluded = await wholeCatalogIneligible(catalog);
        if (excluded) {
            const key = hash(excluded);
            try {
                return await viaEither(
                    () => memo(`facets-all-v2:${key}:${includeOff}`, 600_000, () => unstable_cache(
                        () => call('question_bank_facets_all_v2', { p_excluded: excluded, p_include_off: includeOff }),
                        ['qb-facets-all-v2', key, String(includeOff)], { revalidate: 600, tags: ['qb-catalog'] })()),
                    () => memo(`facets-all:${key}:${includeOff}`, 600_000, () => unstable_cache(
                        () => call('question_bank_facets_all', { p_excluded: excluded, p_include_off: includeOff }),
                        ['qb-facets-all-v1', key, String(includeOff)], { revalidate: 600, tags: ['qb-catalog'] })()),
                );
            } catch (e: any) { if (!missingFunction(e)) throw e; }
        }
    }
    // scope 는 함수로도 받는다 — 전체 빠른 길에서는 규칙을 만들 필요가 없어서, 여기(범위 길)까지 왔을 때만 만든다
    const rules = typeof scope === 'function' ? scope() : scope;
    const key = hash(rules);
    return viaEither(
        () => memo(`facets-v2:${key}:${includeOff}`, 600_000, () => unstable_cache(
            () => call('question_bank_facets_v2', { p_scope: rules, p_include_off: includeOff }),
            ['qb-facets-v2', key, String(includeOff)], { revalidate: 600, tags: ['qb-catalog'] })()),
        () => memo(`facets:${key}:${includeOff}`, 600_000, () => unstable_cache(
            () => call('question_bank_facets', { p_scope: rules, p_include_off: includeOff }),
            ['qb-facets-v1', key, String(includeOff)], { revalidate: 600, tags: ['qb-catalog'] })()),
    );
}
