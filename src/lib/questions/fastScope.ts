import { createHash } from 'crypto';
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

const freeCatalogCache = unstable_cache(async () => availableCatalog(), ['qb-catalog-v1'], { revalidate: 300, tags: ['qb-catalog'] });
const cachedFreeCatalog = () => memo('catalog', 300_000, freeCatalogCache);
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
    const mine = await privateCatalog();
    const pick = (catalog: CatalogDb[]) => whole ? catalog.filter(db => !db.availability).map(db => db.id) : requested;
    if (!isPersonalDbFree()) {
        const catalog = [...await availableCatalog(), ...mine];
        const req = pick(catalog);
        return { catalog, scope: resolveScope(catalog, req, mockSlug), requested: req };
    }
    let catalog = [...await cachedFreeCatalog(), ...mine];
    try { const req = pick(catalog); return { catalog, scope: resolveScope(catalog, req, mockSlug), requested: req }; }
    catch (e) {
        const known = new Set(catalog.map(db => db.id));
        if (requestedIds(requested).every(id => known.has(id))) throw e;  // 목록 문제가 아님 → 그대로 에러
        catalog = [...await availableCatalog(), ...mine];
        const req = pick(catalog);
        return { catalog, scope: resolveScope(catalog, req, mockSlug), requested: req };
    }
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
    const ready = catalog.filter(db => !db.availability && !db.private);   // 공용 캐시 — 사람마다 다른 전용 DB 는 뺀다
    const scope = resolveScope(ready, ready.map(db => db.id));
    const load = unstable_cache(async () => {
        const { data, error } = await createAdminClient().rpc('question_bank_scope_ineligible', { p_scope: scope });
        if (error) throw Object.assign(new Error(error.message), { code: error.code });
        return (data || []) as string[];
    }, ['qb-all-ineligible-v1', hash(ready.map(db => db.id).sort())], { revalidate: 1800, tags: ['qb-catalog'] });
    try { return await memo(`ineligible:${hash(ready.map(db => db.id).sort())}`, 1_800_000, load); }
    catch (e: any) {
        if (!missingFunction(e)) console.error('[fastScope] ineligible:', e?.message);
        return null;
    }
}

/** 단원·개념 목록. 같은 범위·옵션이면 10분간 캐시된 결과를 모두가 같이 쓴다. */
export async function cachedFacets(catalog: CatalogDb[], scope: ScopeRule[], whole: boolean, includeOff: boolean): Promise<any[]> {
    const sb = createAdminClient();
    if (whole) {
        const excluded = await wholeCatalogIneligible(catalog);
        if (excluded) {
            const viaAll = unstable_cache(async () => {
                const { data, error } = await sb.rpc('question_bank_facets_all', { p_excluded: excluded, p_include_off: includeOff });
                if (error) throw Object.assign(new Error(error.message), { code: error.code });
                return data || [];
            }, ['qb-facets-all-v1', hash(excluded), String(includeOff)], { revalidate: 600, tags: ['qb-catalog'] });
            try { return await memo(`facets-all:${hash(excluded)}:${includeOff}`, 600_000, viaAll); } catch (e: any) { if (!missingFunction(e)) throw e; }
        }
    }
    const viaScope = unstable_cache(async () => {
        const { data, error } = await sb.rpc('question_bank_facets', { p_scope: scope, p_include_off: includeOff });
        if (error) throw new Error(error.message);
        return data || [];
    }, ['qb-facets-v1', hash(scope), String(includeOff)], { revalidate: 600, tags: ['qb-catalog'] });
    return memo(`facets:${hash(scope)}:${includeOff}`, 600_000, viaScope);
}
