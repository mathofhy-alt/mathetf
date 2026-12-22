import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { cachedFacets, isWholeCatalog, resolveRequestScope, wholeCatalogIneligible, wholeWithPrivateSources } from '@/lib/questions/fastScope';
import { hasFilter, likePattern, newChatMeter, type ChatPlan, type ChatTurn, type ConceptCatalog, type TypeCatalog, type Candidate } from '@/lib/questions/chatPlan';
import { buildFromChat } from '@/lib/questions/chatBuild';
import { createTypeCatalogCache } from '@/lib/questions/chatTypes';
import { uuidPattern } from '@/lib/payments/order';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 시험지출제 'AI로 만들기' (2026-10-11) — 말로 한 요청 → 문항 id 목록.
 * 문항 본문은 주지 않는다(클라이언트가 기존 /api/questions/by-ids 로 받는다 — 자동 출제와 같은 길).
 * 조건 해석은 lib/questions/chatPlan.ts, 후보는 question_bank_topic(SQL 20261011_question_bank_topic.sql).
 */

// '과목|단원' 별 태그 수 — 등록 배치 때만 바뀐다. 인스턴스 메모리 1시간
let conceptCache: { at: number; value: Promise<ConceptCatalog> } | null = null;
function conceptCounts(): Promise<ConceptCatalog> {
    if (conceptCache && Date.now() - conceptCache.at < 3_600_000) return conceptCache.value;
    const value = (async () => {
        const { data, error } = await createAdminClient().rpc('question_bank_concept_counts');
        if (error) throw new Error(error.message);
        return (data || {}) as ConceptCatalog;
    })();
    conceptCache = { at: Date.now(), value };
    value.catch(() => { conceptCache = null; });
    return value;
}

const typeCounts = createTypeCatalogCache((table, from, to, count) => createAdminClient().from(table)
    .select('unit,code,name,what,ord,offcur', count ? { count: 'exact' } : {})
    .order('unit').order('code').order('ord').range(from, to),
    () => createAdminClient().rpc('question_type_counts'));

// 한 사람이 짧은 시간에 몰아 부르면 AI 비용만 나간다 — 인스턴스 메모리로 10분 20회
const recent: Map<string, number[]> = (globalThis as any).__qb_chat_rate || new Map();
(globalThis as any).__qb_chat_rate = recent;
function tooMany(userId: string) {
    const now = Date.now(), list = (recent.get(userId) || []).filter(t => now - t < 600_000);
    list.push(now); recent.set(userId, list);
    return list.length > 20;
}

/** 이용 가능한 모든 출제자료 id — 자료 목록이 아직 안 불러와진 채 보낸 요청(빈 목록)도 전체로 찾는다(10/12) */
async function wholeIds(): Promise<string[]> {
    const { catalog } = await resolveRequestScope([]).catch(() => ({ catalog: [] as any[] }));
    return catalog.filter((db: any) => !db.availability && !db.private).map((db: any) => db.id);
}

// [12/22] 새 후보 함수(question_bank_topic2, supabase/migrations/20261222_chat-auto_question_bank_topic2.sql)가 아직 없으면 10분간 예전 함수만 쓴다
const TOPIC2_RETRY_MS = 10 * 60_000;
// [12/22] 함수는 있는데 계속 실패하는 오류(권한 누락 42501·본문 오류)도 1분은 기억한다 — 호출마다 실패 왕복이 한 번씩 더 들지 않게
const TOPIC2_ERROR_RETRY_MS = 60_000;
let topic2MissingUntil = 0;
const missingFunction = (error: any) => ['PGRST202', '42883'].includes(error?.code);

/** [12/22] id 를 size 개씩 나눠 동시에 읽는다 — 전에는 묶음마다 차례로 기다렸다(600개 = 왕복 3번 직렬). 묶음 크기(주소 길이 제한)는 그대로 */
async function inChunks(ids: string[], size: number, read: (part: string[]) => Promise<void>) {
    const parts: string[][] = [];
    for (let i = 0; i < ids.length; i += size) parts.push(ids.slice(i, i + size));
    await Promise.all(parts.map(read));
}

/** 범위 준비(단원 목록·태그 수·전체에서 뺄 문항)를 한꺼번에. 서버가 새로 뜬 뒤 첫 요청이 17초 걸렸다(10/12 운영) */
async function prepare(selectedDbs: string[], includeOff: boolean, wholeAsk = false) {
    const tp = Date.now();
    // [12/22] wholeAsk = 화면이 자료 id 전부(5천여 개) 대신 「전부」 표시만 보낸 요청 — 검색(12/5)과 같이 서버가 아는 목록(공용 전부 + 내 전용)으로 채운다
    //   [12/22] 목록 읽기가 실패하면 아래 빈 목록 길(wholeIds)로 내려간다 — 예전 빈 목록 요청과 같은 응답(no_scope 503)
    const filled = wholeAsk ? await resolveRequestScope([], undefined, true).catch(() => null) : null;
    const ids = filled ? filled.requested : selectedDbs.length ? selectedDbs : await wholeIds();
    const { catalog, scope } = filled || await resolveRequestScope(ids);
    const whole = isWholeCatalog(catalog, ids);
    // [12/22] 「공용 자료 전부 + 내 전용 교재」(전용 교재가 붙은 회원의 도우미 요청은 늘 이 꼴) — 전에는 전용 칸 하나 때문에 규칙 수천 개짜리 범위 길로 갔다.
    //   검색(12/5 wholeWithPrivateSources + p_also_sources)과 같이 공용은 「전체」 빠른 길, 전용은 묶음 이름으로 같이 읽는다. 새 함수가 없으면 null → 예전 범위 길
    const also = whole || Date.now() < topic2MissingUntil ? null : wholeWithPrivateSources(catalog, ids);
    const alsoSources = also && also.length ? also : null;
    const parts: Record<string, number> = { scope: Date.now() - tp };
    const t1 = Date.now();
    // [12/22] 준비 네 갈래의 시간을 따로 남긴다 — 식은 서버에서 무엇이 느린지 가르려고(기록의 _ms.prepParts)
    const timed = <T,>(key: string, p: Promise<T>) => p.finally(() => { parts[key] = Date.now() - t1; });
    const [facets, counts, ineligible, allTypes] = await Promise.all([
        timed('facets', scope.length ? cachedFacets(catalog, scope, whole, includeOff) : Promise.resolve([])),
        timed('counts', conceptCounts()),
        timed('ineligible', whole || alsoSources ? wholeCatalogIneligible(catalog) : Promise.resolve(null)),
        timed('types', typeCounts()),
    ]);
    const concepts: ConceptCatalog = {};
    for (const f of facets as any[]) {
        if (!f?.subject || !f?.unit || (f.is_off_curriculum && !includeOff)) continue;
        const t = `${f.subject}|${f.unit}`;
        concepts[t] = { ...(concepts[t] || {}), ...(counts[t] || {}) };
    }
    const types: TypeCatalog = {};
    const units = new Set(Object.keys(concepts).map(t => t.split('|')[1]));
    for (const [unit, defs] of Object.entries(allTypes || {})) if (units.has(unit)) {
        types[unit] = defs.filter(d => includeOff || !d.offcur);
    }
    return { scope, whole, ineligible, concepts, types, typesAvailable: allTypes !== null, alsoSources, parts };
}

/** 미리 데우기 — 시험지 만들기 화면이 열리면 부른다. AI 는 부르지 않는다(비용 0) */
export async function GET() {
    const t = Date.now();
    try { await prepare([], false); return NextResponse.json({ ok: true, ms: Date.now() - t }); }
    catch { return NextResponse.json({ ok: false }, { status: 200 }); }
}

export async function POST(req: NextRequest) {
    const { data: { user } } = await createClient().auth.getUser();
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });
    if (tooMany(user.id)) return NextResponse.json({ error: '요청이 너무 잦아요. 잠시 뒤에 다시 해 주세요.' }, { status: 429 });

    const body = await req.json().catch(() => null);
    const messages: ChatTurn[] = Array.isArray(body?.messages) ? body.messages
        .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m?.content === 'string')
        .map((m: any) => ({ role: m.role, content: m.content.slice(0, 1000) })).slice(-8) : [];
    if (!messages.length || messages[messages.length - 1].role !== 'user') return NextResponse.json({ error: '요청을 적어 주세요.' }, { status: 400 });
    const maxCount = Math.min(50, Math.max(1, Number(body?.maxCount) || 50));
    const excluded: string[] = Array.isArray(body?.excludedQuestionIds) ? body.excludedQuestionIds : [];
    if (excluded.length > 5000 || excluded.some(id => typeof id !== 'string' || !uuidPattern.test(id))) return NextResponse.json({ error: '제외할 문항 정보를 확인해주세요.' }, { status: 400 });
    // [12/10] 담아 둔 시험지를 고치는 말('6번 빼', '이 상태에 15문제 추가')을 위해 — 이 창이 담은 문항과 시험지 순서. 없으면(열려 있던 옛 화면) 예전처럼 새로 만든다
    const idList = (v: unknown) => Array.isArray(v) && v.length <= 200 && v.every(id => typeof id === 'string' && uuidPattern.test(id)) ? v as string[] : [];
    const placedIds = idList(body?.placedIds), cartIds = idList(body?.cartIds);
    // [12/10] 대화창에서 먼저 고른 과목·단원('과목|단원') — 목록에 없는 값은 buildFromChat 이 버린다
    const scopeTargets: string[] = Array.isArray(body?.scopeTargets) ? body.scopeTargets.filter((x: unknown) => typeof x === 'string' && x.length <= 40).slice(0, 200) : [];
    const includeOff = body?.includeOffCurriculum === true;
    const lastPlan: ChatPlan | null = body?.lastPlan && typeof body.lastPlan === 'object' ? body.lastPlan : null;
    // [10/11 사용자 요청] 사람들이 챗봇에 쓴 말과 챗봇 반응을 다 남긴다 — 그래야 고친다(qb_chat_logs, 서버만 읽고 쓴다)
    const t0 = Date.now();
    // [10/17] 응답을 보내기 전에 저장을 기다린다 — 던져 두기만 하면 서버가 응답 뒤 멈춰 기록이 사라질 수 있다(10/12 뒤 0건이었다)
    // [12/22] AI 호출 시간·횟수·토큰과 마감 — 함수 제한 60초에서 기록 저장·응답 몫 5초를 뺀 시각
    const meter = newChatMeter(t0 + 55_000);
    let auxMs = 0;
    const log = async (row: Record<string, unknown>) => {
        const { error } = await createAdminClient().from('qb_chat_logs').insert({
            user_id: user.id, request: messages[messages.length - 1].content, history: messages.slice(0, -1), ms: Date.now() - t0, ...row,
        });
        if (error) console.error('[chat-generate] log', error.message);
    };

    try {
        const selected: string[] = Array.isArray(body?.selectedDbs) ? body.selectedDbs.filter((x: unknown) => typeof x === 'string') : [];
        // [12/22] whole = 「쓸 수 있는 자료 전부」 표시(자료 id 를 안 올린 요청). 옛 화면처럼 id 를 전부 올려도 그대로 동작한다
        const { scope, whole, ineligible, concepts, types, typesAvailable, alsoSources, parts } = await prepare(selected, includeOff, body?.whole === true && !selected.length);
        const tPrep = Date.now() - t0;
        if (!scope.length || !Object.keys(concepts).length) { await log({ error: 'no_scope' }); return NextResponse.json({ error: '출제할 자료를 불러오지 못했어요. 잠시 뒤에 다시 해 주세요.' }, { status: 503 }); }

        const useWhole = whole && ineligible !== null;   // '전체' 빠른길 함수가 없으면 범위 규칙 길로
        // [12/22] 공용 전부 + 전용 교재 — 새 함수가 있을 때만 빠른 길(없으면 예전처럼 범위 규칙 길)
        const usePrivateWhole = !whole && !!alsoSources && ineligible !== null;
        let dbMs = 0, topicFn = '';
        const aux = async <T,>(work: () => Promise<T>) => { const ta = Date.now(); try { return await work(); } finally { auxMs += Date.now() - ta; } };
        const out = await buildFromChat(messages, concepts, maxCount, lastPlan, async (plan, targets, query, skipped = []) => {
            const td = Date.now();
            try {
                const sb = createAdminClient();
                const common = {
                    p_targets: targets, p_min: plan.minDifficulty, p_max: plan.maxDifficulty, p_include_off: includeOff,
                    p_concepts: plan.concepts, p_patterns: plan.keywords.map(likePattern),
                    p_query: query ? JSON.stringify(query) : null, p_limit: 600, ...(hasFilter(plan) ? { p_filter: plan.filters } : {}),
                };
                // [12/22] 「전체」 요청은 새 함수로 — 공개 문항을 표에서 바로 읽고(단원 색인), 전용 교재 묶음을 같이 낸다. 결과 집합은 예전 함수와 같다(운영 대조).
                //   함수가 아직 없거나(SQL 적용 전 배포) 뜻밖의 오류면 아래 예전 호출로 내려간다. 「전체」의 시간 초과는 그대로 던진다(buildFromChat 이 거리 없이 다시 받는다)
                if ((useWhole || usePrivateWhole) && Date.now() >= topic2MissingUntil) {
                    const fast = await sb.rpc('question_bank_topic2', {
                        ...common, p_scope: [], p_whole: true, p_excluded: [...excluded, ...(ineligible || []), ...skipped],
                        ...(usePrivateWhole ? { p_also_sources: alsoSources } : {}),
                    });
                    if (!fast.error) { topicFn = 'topic2'; return (fast.data || []) as any[]; }
                    if (missingFunction(fast.error)) topic2MissingUntil = Date.now() + TOPIC2_RETRY_MS;
                    // [12/22] 전용 교재 회원은 전에 범위 길을 썼으므로, 새 함수만 시간 초과한 경우 예전 호출로 내려가고 1분 기억한다(한 요청의 후보 조회 1~5번이 매번 8초씩 기다리지 않게). 「전체」는 예전 함수도 같은 시간 초과를 던졌다
                    else if (/timeout/i.test(fast.error.message || '')) { if (!usePrivateWhole) throw new Error(fast.error.message); topic2MissingUntil = Date.now() + TOPIC2_ERROR_RETRY_MS; }
                    else { topic2MissingUntil = Date.now() + TOPIC2_ERROR_RETRY_MS; console.error('[chat-generate] topic2', fast.error.code, fast.error.message); }
                }
                // [12/22] 「전체」일 때 함수는 p_scope 를 쓰지 않는다 — 규칙 수천 개를 호출마다(요청당 1~5번) 실어 보내지 않는다
                const { data, error } = await sb.rpc('question_bank_topic', {
                    ...common, p_scope: useWhole ? [] : scope, p_whole: useWhole, p_excluded: [...excluded, ...(useWhole ? ineligible || [] : []), ...skipped],
                });
                if (error) throw new Error(error.message);
                topicFn = 'topic';
                return (data || []) as any[];
            } finally { dbMs += Date.now() - td; }
        }, (ids) => aux(async () => {
            const m = new Map<string, string[]>();
            await inChunks(ids, 200, async part => {
                const { data } = await createAdminClient().from('questions').select('id,key_concepts').in('id', part);
                for (const r of data || []) m.set(r.id, r.key_concepts || []);
            });
            return m;
        }), (ids) => aux(async () => {
            // [10/17] 한 회차 통째로 담을 때 원본 번호 순서
            const m = new Map<string, number>();
            await inChunks(ids, 200, async part => {
                const { data } = await createAdminClient().from('questions').select('id,question_number').in('id', part);
                for (const r of data || []) { const n = parseInt(String(r.question_number ?? '').replace(/\D/g, ''), 10); if (!isNaN(n)) m.set(r.id, n); }
            });
            return m;
        }), typesAvailable ? { catalog: types, typesOf: (ids) => aux(async () => {
            const m = new Map<string, NonNullable<Candidate['type']>>();
            await inChunks(ids, 200, async part => {
                const { data, error } = await createAdminClient().from('question_types').select('question_id,unit,code,sort_key').in('question_id', part);
                if (error) throw new Error(error.message);
                for (const r of data || []) m.set(r.question_id, {
                    unit: r.unit, code: r.code, sort_key: r.sort_key,
                    ord: types[r.unit]?.find(d => d.code === r.code)?.ord ?? (r.sort_key == null ? Number.MAX_SAFE_INTEGER : r.sort_key % 100),
                });
            });
            return m;
        }) } : undefined, placedIds.length ? {
            placed: placedIds, cart: cartIds,
            infoOf: (ids) => aux(async () => {
                const m = new Map<string, { unit: string; subject: string; difficulty: string | number }>();
                const { data, error } = await createAdminClient().from('questions').select('id,unit,subject,difficulty').in('id', ids);
                if (error) throw new Error(error.message);
                for (const r of data || []) m.set(r.id, { unit: r.unit || '', subject: r.subject || '', difficulty: r.difficulty ?? '' });
                return m;
            }),
        } : undefined, scopeTargets,
        // [12/10] 후보를 AI 가 읽고 거를 때 쓰는 문항 글(수식 든 발문·해설). QB_CHAT_READ=0 이면 읽지 않고 예전 방식으로 고른다
        // [12/22] 해설을 받을 때(withSol)는 해설만 — 발문은 바로 앞에서 받은 것을 refineByReading 이 다시 쓴다(전에는 같은 발문을 두 번 받았다)
        process.env.QB_CHAT_READ === '0' ? undefined : async (ids, withSol) => {
            const m = new Map<string, { stem: string; sol: string }>();
            await inChunks(ids, 150, async part => {
                const { data, error } = await createAdminClient().from('question_statement').select(withSol ? 'question_id,sol_eq' : 'question_id,stem_eq').in('question_id', part);
                if (error) throw new Error(error.message);
                for (const r of (data || []) as any[]) m.set(r.question_id, { stem: r.stem_eq || '', sol: r.sol_eq || '' });
            });
            return m;
        }, meter);
        // 단계별 시간(ms) — 느린 곳을 숫자로 찾으려고. ai = AI 조건 해석 + 임베딩(나머지)
        // [12/22] ai 칸을 갈라서도 남긴다(열 추가 없이 plan._ms 안에): plan = 조건 해석(planCalls 번), embed = 임베딩, judge = 문항 글 읽기 + 판정(judgeCalls 묶음, judgeFailed 실패),
        //   aux = 유형·태그·번호 보조 조회, tok* = 조건 해석 + 판정 토큰, fn = 마지막에 쓴 후보 함수, prepParts = 범위 준비 갈래별, skipped = 시간이 모자라 건너뛴 단계
        const total = Date.now() - t0;
        const split = {
            plan: meter.planMs, planCalls: meter.planCalls, embed: meter.embedMs, judge: meter.judgeMs, judgeCalls: meter.judgeCalls, judgeFailed: meter.judgeFailed, aux: auxMs,
            tokIn: meter.tokIn, tokCached: meter.tokCached, tokOut: meter.tokOut, fn: topicFn, prepParts: parts, ...(meter.skipped.length ? { skipped: meter.skipped } : {}),
        };
        await log({ plan: { ...out.plan, _ms: { prep: tPrep, db: dbMs, ai: total - tPrep - dbMs, total, ...split } }, reply: out.reply, by: out.by, question_ids: out.chosen.map(c => c.id) });
        return NextResponse.json({ reply: out.reply, plan: out.plan, by: out.by, edited: out.edited === true, questions: out.chosen.map(c => ({ id: c.id, difficulty: c.difficulty })) });
    } catch (e) {
        console.error('[chat-generate]', (e as Error).message);
        // [12/22] 실패한 요청도 어느 단계에서 시간을 썼는지 남긴다(오류 글 뒤에 붙임)
        await log({ error: `${(e as Error).message.slice(0, 400)} [plan ${meter.planMs}ms x${meter.planCalls}, embed ${meter.embedMs}ms, judge ${meter.judgeMs}ms, aux ${auxMs}ms]` });
        return NextResponse.json({ error: '시험지를 만들지 못했어요. 잠시 뒤에 다시 해 주세요.' }, { status: 500 });
    }
}
