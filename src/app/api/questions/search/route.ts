import { createHash } from 'crypto';
import { sameSeatSubjects } from '@/lib/curriculum';
import { NextRequest, NextResponse } from 'next/server';
import { memberOnly } from '@/lib/requireMember';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { resolveRequestScope, wholeCatalogIneligible, wholeWithPrivateSources } from '@/lib/questions/fastScope';
import { typeDefinitionKey, type TypeDefinitions } from '@/lib/questions/type-groups';
import { canSeeSolutions } from '@/lib/questions/imageAccess';
import { loadCardImages } from '@/lib/questions/cardImages';
import { makeRateLimiter } from '@/lib/questions/rateLimit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/questions/search
 *
 * 문제 검색 전용 서버 라우트.
 * - questions/question_images 테이블의 RLS를 잠근 뒤, 콘텐츠는 오직 이 서버 라우트를 통해서만 나간다.
 * - 서비스 롤로 실행되므로 RLS를 우회하지만, 페이지 크기 상한 + IP 속도제한으로 "원클릭 전체 덤프"를 막는다.
 * - [10/26] 로그인한 회원만(memberOnly). 대량 스크래핑은 쪽 상한·속도 제한으로 막는다. (12/22: 「비로그인도 가능」이라던 옛 설명을 고침)
 *
 * 기존 client fetchQuestions(question-bank/page.tsx)의 쿼리 로직을 그대로 서버로 옮긴 것.
 */

const PAGE_SIZE_MAX = 50; // 서버 강제 상한 ("전부 한 번에" 불가)
const TYPE_CACHE_MS = 10 * 60_000;
type SearchQuestion = Record<string, unknown> & { unit: string | null; type_code?: string | null };
let typedRpcMissingUntil = 0;
let typeDefsCache: { value: TypeDefinitions; expiresAt: number } | null = null;
let typeDefsLoading: Promise<TypeDefinitions> | null = null;

// [12/5] 「함수 없음」은 오류 코드로만 본다. 예전엔 오류 문구에 type_sort 같은 말이 있어도 그렇게 봤는데, DB 오류 문구에는 회원이 보낸 값이
//   그대로 실려서(예: 개념 칸에 "{type_sort") 요청 한 번으로 그 인스턴스의 모든 검색을 10분간 옛 길로 떨어뜨릴 수 있었다.
function isMissingTypedRpc(error: { code?: string }): boolean {
    return error.code === 'PGRST202' || error.code === '42883';
}

async function getTypeDefinitions(supabase: ReturnType<typeof createAdminClient>): Promise<TypeDefinitions> {
    if (typeDefsCache && Date.now() < typeDefsCache.expiresAt) return typeDefsCache.value;
    if (typeDefsLoading) return typeDefsLoading;
    typeDefsLoading = (async () => {
        const value: TypeDefinitions = {};
        try {
            // 전체 목록을 캐시하되 PostgREST의 기본 1,000행 제한에 잘리지 않게 읽는다.
            for (let from = 0; ; from += 1000) {
                const { data, error } = await supabase.from('question_type_defs')
                    .select('unit, code, name, ord').order('unit').order('code').range(from, from + 999);
                if (error) throw error;
                for (const row of data || []) value[typeDefinitionKey(row.unit, row.code)] = { name: row.name, ord: row.ord };
                if (!data || data.length < 1000) break;
            }
            typeDefsCache = { value, expiresAt: Date.now() + TYPE_CACHE_MS };
        } catch {
            // 유형 사전이 없거나 조회에 실패해도 검색은 계속 제공한다.
            typeDefsCache = { value: {}, expiresAt: Date.now() + TYPE_CACHE_MS };
        }
        return typeDefsCache.value;
    })();
    try { return await typeDefsLoading; }
    finally { typeDefsLoading = null; }
}

// ── 경량 IP 속도제한 (best-effort, 인스턴스 단위) ──
// 사람은 절대 안 걸리고 봇만 걸리는 수준. 운영 강화 시 Upstash/Redis 권장.
// [12/22] 같은 함수가 세 라우트에 복사돼 있어 lib/questions/rateLimit 로 모았다. 한도(분당 40)·기억 이름은 그대로.
const rateLimited = makeRateLimiter('__qsearch_hits', 40);

// [12/22] 「전체」 검색의 정확한 개수 기억(5분). 제외 문항이 없고 전용 교재가 안 섞인 전체 검색의 개수는 누구에게나 같은 값이고 자료 등록 때만 바뀌는데,
//   회원마다·검색마다 공개 문항 전부를 다시 셌다(개수만 0.55~0.6초, 12/5 실측). 단원 목록(10분 기억)과 같은 수준의 늦음이고, 화면은 1,000 넘으면 「약 N문항」으로 보여 준다.
//   인스턴스 메모리라 인스턴스마다 따로다. 단원 목록·범위 밖 목록의 기억 칸(fastScope memo 200칸)을 밀어내지 않게 칸을 따로 둔다.
const COUNT_TTL_MS = 5 * 60_000;
const countMemo: Map<string, { at: number; count: number }> = (globalThis as any).__qsearch_counts || new Map();
(globalThis as any).__qsearch_counts = countMemo;

export async function POST(req: NextRequest) {
    const denied = await memberOnly(); if (denied) return denied;   // [10/26] 비로그인 차단
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'unknown';

    let body: any;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ success: false, error: 'Invalid body' }, { status: 400 });
    }
    // [12/5] 「개수만」 요청은 문항을 내주지 않으니 따로 센다 — 전체·유형별 검색 한 번이 요청 둘(문항 + 개수)이 되면서
    //   문항 쪽 한도(분당 40쪽)가 절반으로 줄지 않게. 문항 요청의 한도는 그대로다.
    if (rateLimited(body?.countOnly === true ? `${ip}#count` : ip)) {
        return NextResponse.json(
            { success: false, error: '잠시 후 다시 시도해주세요. (요청이 너무 많습니다)' },
            { status: 429 }
        );
    }

    const {
        selectedDbs = [],          // 선택된 DB 메타데이터 배열 (카탈로그 정보, 비민감)
        // (purchasedDbsCount 는 화면이 보내지만 받기만 하고 쓰지 않던 값이라 12/22 에 뺐다)
        excludedQuestionIds = [],  // 중복출제 방지용 제외 ID
        advancedFilters = null,    // 단원/개념/난이도/과목/키워드
        page = 1,
        whole = false,             // [12/5] 「쓸 수 있는 자료 전부」 — 자료 id 5,739개(224KB)를 올리는 대신 표시만 보낸다(옛 화면은 id 를 그대로 보냄)
        splitCount = false,        // [12/5] 화면이 개수를 따로 받을 줄 안다 → 전체·유형별 1쪽은 개수 없이 먼저 내주고 countPending 을 알린다
        countOnly = false,         // [12/5] 그 「개수만」 요청
    } = body || {};

    // DB 필터가 전혀 없으면 결과 없음 (구매하지 않은 'sorted' 문항 유출 방지)
    if (!Array.isArray(selectedDbs)) {
        return NextResponse.json({ success: true, data: [], count: 0, typeDefs: {} });
    }

    const targetPage = Math.max(1, Math.min(10000, Math.floor(Number(page) || 1)));
    const from = (targetPage - 1) * PAGE_SIZE_MAX;
    const to = from + PAGE_SIZE_MAX - 1;

    const supabase = createAdminClient();
    // [12/5] 카드 그림 정보도 이 응답에 같이 싣는다(아래 images). 해설 캡쳐 권한 확인은 검색과 동시에 돌려 지연이 없게 미리 시작해 둔다.
    const solutionsAllowed: Promise<boolean> = countOnly === true ? Promise.resolve(false) : canSeeSolutions().catch(() => false);
    let resolved;
    const wholeRequest = whole === true;
    try { resolved = await resolveRequestScope(wholeRequest ? [] : selectedDbs, advancedFilters?.mockSlug, wholeRequest); }
    catch (e) { return NextResponse.json({ success: false, error: (e as Error).message }, { status: 400 }); }
    const { catalog, requested } = resolved;   // [12/22] scope 는 아래에서 쓸 때 읽는다 — 전체 빠른 길에서는 규칙을 만들지 않는다(fastScope)
    // [성능 2026-10-01] '전체' 선택이면 범위 계산(자료 2,212개 규칙 대조) 대신
    // 범위 밖 문항(~560개, 30분 캐시)만 빼는 question_bank_all 로 간다. 결과 문항 집합은 같다.
    // 새 SQL 함수가 아직 없으면 null → 아래에서 예전 question_bank_candidates 로 간다.
    // [12/5] 공용 자료 전부 + 내 전용 교재(운영자·전용 교재 보유 회원의 미선택 검색)도 빠른 길: 공용은 p_all, 전용은 묶음 이름(p_also_sources)
    const privateSources = wholeWithPrivateSources(catalog, requested, advancedFilters?.mockSlug);
    const wholeExcluded = privateSources ? await wholeCatalogIneligible(catalog) : null;
    const alsoSources = wholeExcluded && privateSources && privateSources.length > 0 ? privateSources : null;
    const userExcluded: string[] = Array.isArray(excludedQuestionIds) ? excludedQuestionIds.filter((id:unknown)=>typeof id==='string' && /^[0-9a-f-]{36}$/i.test(id)) : [];

    // [성능] 카드 표시는 캡쳐 이미지(question_images)로만 함 (sorted 문제 100% 캡쳐 보유).
    // content_xml/plain_text/equation_scripts 는 표시에 불필요 → 전송 제외 (payload ~74% 감소, 클라 XML 파싱 0).
    // plain_text 는 키워드 검색 '조건'으로만 쓰이며 SELECT 하지 않아도 WHERE 에서 동작함.
    // [성능] 첫 페이지에서만 개수를 요청한다. exact count는 넓은 범위에서
    // 문항 검색 자체를 25초 제한 시간까지 붙잡으므로 estimated count를 사용한다.
    // [12/5] PostgREST 는 개수를 같이 세면 함수 결과를 통째로 굳혀(CTE 두 번 참조) 단원 같은 조건이 안으로 못 들어간다
    //   (전체 + 단원 1쪽: 한 번에 0.7초 / 문항만 0.09초 + 개수만 0.55초). 그래서 전체·유형별 1쪽은 문항을 먼저 내주고 개수는 화면이 따로 받는다.
    //   범위 검색(자료를 골라서)은 범위 계산이 두 번 돌아 손해라 예전처럼 한 번에 센다.
    const typeSort = advancedFilters?.sortBy !== 'exam';
    const canSplitCount = !!wholeExcluded && typeSort;
    const wantCount = targetPage === 1 && !(splitCount === true && canSplitCount);
    // [성능] 한글 원본 그림(question_images 의 base64)은 검색 응답에 싣지 않는다. (12/5 부터 카드용 캡쳐 주소는 아래 images 로 같이 싣는다 — loadCardImages)
    // BMP 등 무거운 base64가 섞이면 응답이 수 MB로 커져 검색 체감속도가 들쭉날쭉하던 원인.
    // 예전엔 카드 골격을 이 메타데이터로 먼저 띄우고 이미지는 /api/questions/images 가 청크로 따라갔다.
    const SELECT_COLS = 'id, question_number, subject, grade, school, year, semester, difficulty, key_concepts, unit, work_status, source_db_id, question_type, is_off_curriculum';
    // [12/5] typed = question_bank_typed 로 부르는가(유형·발문 열이 있는 함수). 예전엔 유형별 보기만 이 함수를 썼고 시험별은
    //   question_bank_all / question_bank_candidates 를 직접 불렀다. 그 길은 ① 함수가 안 풀려 「전체」면 12만 행을 통째로 만들고
    //   ② 발문 낱말(stmt_text)을 행마다 따로 찾아 「시험별 + 전체 + 낱말」이 8초 제한에 걸려 오류가 났다. 12/5 에 question_bank_typed 가
    //   호출 쪽 조건이 안으로 들어가는 함수가 돼서, 시험별도 같은 함수로 부르고 정렬만 다르게 한다(유형 열·유형 교과외 조건은 유형별에서만).
    //   countMode = 개수만(1행 + 정확한 개수, 정렬 없음).
    const buildQuery = (typed: boolean, countMode = false) => {
        const countOptions = countMode ? { count: 'exact' as const } : wantCount ? { count: 'estimated' as const } : {};
        const withTypes = typed && typeSort;
        let query = (typed
            ? supabase.rpc('question_bank_typed', {
                p_scope: wholeExcluded ? [] : resolved.scope,   // 전체면 범위 규칙(433KB)은 안 쓴다 — 보내지 않는다
                p_excluded: wholeExcluded ? [...wholeExcluded, ...userExcluded] : userExcluded,
                p_all: !!wholeExcluded,
                ...(alsoSources ? { p_also_sources: alsoSources } : {}),
            }, countOptions)
            : wholeExcluded && !alsoSources   // 옛 길: question_bank_all 은 공개 문항만 — 전용 교재가 섞였으면 범위 길로
                ? supabase.rpc('question_bank_all', { p_excluded: [...wholeExcluded, ...userExcluded] }, countOptions)
                : supabase.rpc('question_bank_candidates', { p_scope: resolved.scope, p_excluded: userExcluded }, countOptions))
            .select(countMode ? 'id' : withTypes ? `${SELECT_COLS}, type_sort, type_code` : SELECT_COLS)
            // private = 회원 전용 개인DB(10/6). 범위 함수가 그 회원 범위(sources 직접 지정)에서만 내주므로 여기선 통과시킨다
            .in('work_status', ['sorted', 'private']);
        if (countMode) query = query.range(0, 0);
        else {
            if (withTypes) {
                query = query.order('type_sort', { ascending: true, nullsFirst: false });
            }
            // [10/25 대표] 시험별 = 자료(시험지·교재 단원)마다 묶어 그 안에서 번호순. 예전엔 번호만 봐서 두 단원을 고르면 1번,1번,2번,2번… 섞였다
            if (!typeSort) query = query.order('source_db_id', { ascending: true });
            query = query.order('question_number', { ascending: true }).order('id', { ascending: true }).range(from, to);
        }

        // [교과외] 옛 회차의 폐지 단원(부등식의 영역·이중근호·이항연산 등)은 기본 제외.
        // 사용자가 사이드바에서 "교과외 문항 포함"을 켰을 때만 함께 검색된다.
        if (!advancedFilters?.includeOffCurriculum) {
            query = query.eq('is_off_curriculum', false);
            if (withTypes) query = query.eq('type_offcur', false);
        }

        // 고급 필터
        if (advancedFilters) {
            const unitKeys: string[] = Array.isArray(advancedFilters.unitKeys) ? advancedFilters.unitKeys.filter((k: unknown) => typeof k === 'string' && k.includes('::')) : [];
            // [12/29 대표] 조건판이 단원 아래에 개념 태그 대신 유형 이름을 보여 준다 → 고른 유형('과목::단원::코드')으로 거른다.
            //   유형 코드는 단원마다 T01 부터 다시 시작하므로 단원과 짝으로 본다. 유형 열(type_code)은 question_bank_typed 가 주는 열이라 그 길에서만 건다.
            //   단원 전체를 고른 것과 다른 단원의 유형을 고른 것은 「또는」으로 합친다(따로 걸면 서로를 지워 0건이 된다). 같은 단원을 둘 다 골랐으면 유형이 이긴다.
            const typeKeys: string[] = typed && Array.isArray(advancedFilters.types)
                ? advancedFilters.types.filter((k: unknown) => typeof k === 'string' && /^[^:"\\]+::[^:"\\]+::[A-Z]\d{1,3}$/.test(k)).slice(0, 200) : [];
            if (typeKeys.length > 0) {
                const q = (v: string) => `"${v.replace(/["\\]/g, '')}"`;
                const byUnit = new Map<string, string[]>();
                for (const k of typeKeys) { const [s, u, c] = k.split('::'); byUnit.set(`${s}::${u}`, [...(byUnit.get(`${s}::${u}`) || []), c]); }
                const clauses = Array.from(byUnit, ([su, codes]) => { const [s, u] = su.split('::'); return `and(subject.in.(${sameSeatSubjects(s).map(q).join(',')}),unit.eq.${q(u)},type_code.in.(${Array.from(new Set(codes)).join(',')}))`; });
                const bySubject = new Map<string, string[]>();
                for (const k of unitKeys) { if (byUnit.has(k)) continue; const [s, u] = k.split('::'); bySubject.set(s, [...(bySubject.get(s) || []), u]); }
                for (const [s, us] of Array.from(bySubject)) clauses.push(`and(subject.in.(${sameSeatSubjects(s).map(q).join(',')}),unit.in.(${us.map(q).join(',')}))`);
                query = query.or(clauses.join(','));
            } else if (unitKeys.length > 0) {
                // [10/21] 같은 이름 단원(도함수의활용·정적분의활용 — 미적분I·미적분II·수학II)이 다른 과목에서 섞이지 않게 과목까지 맞춘다
                const q = (v: string) => `"${v.replace(/["\\]/g, '')}"`;
                const bySubject = new Map<string, string[]>();
                for (const k of unitKeys) { const [s, u] = k.split('::'); bySubject.set(s, [...(bySubject.get(s) || []), u]); }
                query = query.or(Array.from(bySubject, ([s, us]) => `and(subject.in.(${sameSeatSubjects(s).map(q).join(',')}),unit.in.(${us.map(q).join(',')}))`).join(','));
            } else if (advancedFilters.units && advancedFilters.units.length > 0) {
                // 시험지출제는 facets(DB 실제 단원명)로 드롭다운을 만들므로 exact 매칭이 맞다.
                query = query.in('unit', advancedFilters.units);
            }
            // [12/5] 문자열만 받고, 원소마다 따옴표를 붙인 배열 글자로 직접 적어 보낸다. 예전엔 그대로 이어 붙여서 쉼표가 든 태그(6개)는
            //   둘로 쪼개지고 { } " 가 든 값은 DB 가 배열 문법 오류를 냈다(그 오류 문구가 대체 길 판정에까지 걸렸다).
            const concepts: string[] = Array.isArray(advancedFilters.concepts) ? advancedFilters.concepts.filter((c: unknown) => typeof c === 'string' && c.length > 0) : [];
            if (concepts.length > 0) {
                const quoted = concepts.map(c => '"' + c.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"');
                query = query.overlaps('key_concepts', `{${quoted.join(',')}}`);
            }
            if (advancedFilters.difficulty && advancedFilters.difficulty.length > 0) {
                query = query.in('difficulty', advancedFilters.difficulty);
            }
            if (advancedFilters.subjects && advancedFilters.subjects.length > 0) {
                query = query.in('subject', advancedFilters.subjects);
            }
            if (Array.isArray(advancedFilters.keywords) && advancedFilters.keywords.length > 0) {
                // [10/26 대표] 발문에서만 찾는다 — plain_text 는 해설까지 담아서 해설에만 있는 단어로도 걸렸다.
                //   stmt_text = question_statement(발문) 우선, 아직 없으면 plain_text (20261026_question_statement.sql)
                //   [12/5] 한글·숫자뿐인 낱말은 대소문자가 없어 like 로 찾아도 결과가 같고 훨씬 싸다(15만 행 훑기 0.7초 → 0.1초). 그 밖의 글자가 있으면 예전처럼 ilike.
                advancedFilters.keywords.forEach((keyword: unknown) => {
                    const term = typeof keyword === 'string' ? keyword.trim() : '';
                    if (!term) return;
                    query = /^[가-힣ㄱ-ㅎㅏ-ㅣ0-9\s]+$/.test(term) ? query.like('stmt_text', `%${term}%`) : query.ilike('stmt_text', `%${term}%`);
                });
            }
        }
        return query.returns<SearchQuestion[]>();
    };

    try {
        const typed = Date.now() >= typedRpcMissingUntil;
        const isCountOnly = countOnly === true;
        // [12/22] 누구에게나 같은 개수(전체 · 제외 문항 없음 · 전용 교재 안 섞임)만 기억한다. 열쇠 = 조건 전부 + 범위 밖 목록 + 부른 함수 종류.
        const countKey = isCountOnly && wholeExcluded && !alsoSources && userExcluded.length === 0
            ? createHash('sha1').update(JSON.stringify([advancedFilters ?? null, wholeExcluded])).digest('hex')
            : null;
        if (countKey) {
            const hit = countMemo.get(`${typed ? 't' : 'o'}:${countKey}`);
            if (hit && Date.now() - hit.at < COUNT_TTL_MS) return NextResponse.json({ success: true, count: hit.count, countIsEstimate: hit.count > 1000 });
        }
        let usedTyped = typed;
        let result = await buildQuery(typed, isCountOnly);
        if (typed && result.error && isMissingTypedRpc(result.error)) {
            typedRpcMissingUntil = Date.now() + TYPE_CACHE_MS;
            usedTyped = false;
            result = await buildQuery(false, isCountOnly);
        }
        const { data, error, count } = result;
        if (error) {
            console.error('[questions/search] query error:', error);
            return NextResponse.json(
                { success: false, error: '문항 검색이 지연되고 있습니다. 범위를 좁혀 다시 시도해주세요.' },
                { status: 500 }
            );
        }
        if (isCountOnly) {
            if (countKey && typeof count === 'number') {
                countMemo.set(`${usedTyped ? 't' : 'o'}:${countKey}`, { at: Date.now(), count });
                if (countMemo.size > 300) countMemo.delete(countMemo.keys().next().value as string);
            }
            return NextResponse.json({ success: true, count: count ?? 0, countIsEstimate: (count ?? 0) > 1000 });
        }
        const allTypeDefs = data?.some(q => q.type_code) ? await getTypeDefinitions(supabase) : {};
        const typeDefs: TypeDefinitions = {};
        for (const q of data || []) {
            if (!q.type_code) continue;
            const key = typeDefinitionKey(q.unit, q.type_code);
            if (allTypeDefs[key]) typeDefs[key] = allTypeDefs[key];
        }
        // count 는 1페이지에서만 계산. 그 외 페이지는 null → 클라이언트가 기존 총개수 유지.
        // countPending = 이 응답엔 개수가 없으니 화면이 countOnly 로 따로 받으라는 표시.
        //   1쪽이 꽉 차지 않았으면(50개 미만) 그 수가 곧 전체 개수라 따로 셀 필요가 없다.
        const rows = data || [];
        const firstPageIsAll = targetPage === 1 && !wantCount && rows.length < PAGE_SIZE_MAX;
        // [12/5] 카드 그림(캡쳐 주소 등)을 같이 싣는다 — 예전엔 화면이 이 응답을 받은 뒤 /api/questions/images 로 한 번 더 왕복했다(0.3~0.6초).
        //   규칙은 그 라우트와 같은 함수(loadCardImages)다. 실패하면 싣지 않고, 화면이 예전처럼 따로 받는다.
        //   그림 단계가 2초를 넘기면(DB 가 느린 순간) 기다리지 않고 문항만 먼저 내준다 — 예전처럼 카드가 그림 때문에 늦어지지 않게.
        let images: Record<string, any[]> | null = null;
        if (rows.length) {
            // [12/22] 2초를 넘겨 포기하면 그림 조회도 끊는다 — 전에는 결과만 버리고 서버 일은 끝까지 돌았고, 화면이 같은 그림을 다시 요청해 DB 가 느린 순간에 일이 겹쳤다.
            //   비공개 확인도 방금 받은 행(work_status·source_db_id)으로 한다 — 같은 문항을 한 번 더 조회하지 않는다(거르는 규칙은 loadCardImages 그대로).
            const giveUp = new AbortController();
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                images = await Promise.race([
                    loadCardImages(supabase, rows.map(q => String(q.id)), { withSolutions: solutionsAllowed, signal: giveUp.signal,
                        known: rows.map(q => ({ id: String(q.id), work_status: (q.work_status ?? null) as string | null, source_db_id: (q.source_db_id ?? null) as string | null })) }),
                    new Promise<null>(resolve => { timer = setTimeout(() => { resolve(null); giveUp.abort(); }, 2000); }),
                ]);
            } catch (e) { console.error('[questions/search] images:', (e as Error)?.message); }
            finally { clearTimeout(timer); }
        }
        return NextResponse.json({ success: true, data: rows, typeDefs,
            count: wantCount ? (count ?? 0) : firstPageIsAll ? rows.length : null, countIsEstimate: wantCount && (count ?? 0) > 1000,
            ...(targetPage === 1 && !wantCount && !firstPageIsAll ? { countPending: true } : {}),
            ...(images ? { images } : {}) });
    } catch (e: any) {
        console.error('[questions/search] error:', e);
        // 내부 오류 문구(e.message)는 내보내지 않는다(12/5)
        return NextResponse.json({ success: false, error: '문항 검색 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.' }, { status: 500 });
    }
}
