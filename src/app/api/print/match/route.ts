import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { readCrop } from '@/lib/print-vision';
import { generateEmbedding } from '@/lib/embeddings';
import { unitVariants, SUBJECT_UNITS } from '@/lib/curriculum';
import { findOriginals, screen, screenByNumbers, stemOf, type OriginalHit } from '@/lib/print-original';
import { rankBySyllables, syllableQuery, SYLLABLE_MATCH } from '@/lib/print-syllable';
import { rerankCandidates, rerankStem } from '@/lib/print-rerank';
import { previewAccess } from '@/lib/predictAccess';
import { recordBundleSelection, ownedBundleReceipt, BundleError } from '@/lib/planBundles';
import { loadCardImages } from '@/lib/questions/cardImages';
import { stripPrivate } from '@/lib/questions/privateDb';
import { questionPreview } from '@/lib/bundlePolicy';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ALL_VARIANTS = Array.from(new Set(Object.values(SUBJECT_UNITS).flat().flatMap((u) => unitVariants(u))));

// 원본 찾기용 단원 발문 — 가장 큰 단원도 1MB·0.3초지만 같은 단원을 잇달아 자르므로 30분 담아 둔다(인스턴스 메모리)
const STMT_TTL = 30 * 60 * 1000;
const stmtCache: Map<string, { at: number; rows: [string, string, string?][] }> = (globalThis as any).__printStmt || new Map();
(globalThis as any).__printStmt = stmtCache;
const stmtLoading = new Map<string, Promise<[string, string, string?][]>>();
// [11/6] 연결은 됐는데 응답이 멈추면 기본 제한 300초까지 기다린다(실측 305·385초, 운영은 60초에서 잘림) → 단계마다 끊는다
const within = <T,>(p: PromiseLike<T>, ms: number, label: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
        Promise.resolve(p),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('시간 초과: ' + label)), ms); }),
    ]).finally(() => clearTimeout(timer));
};
async function stmtPool(admin: ReturnType<typeof createAdminClient>, units: string[]): Promise<[string, string, string?][]> {
    const key = [...units].sort().join('|');
    const hit = stmtCache.get(key);
    if (hit && Date.now() - hit.at < STMT_TTL) return hit.rows;
    // [11/5] 문제 여러 개를 동시에 찾으면 같은 풀을 동시에 받지 않게 한 번만 부른다
    const going = stmtLoading.get(key);
    if (going) return going;
    const load = (async () => {
        const { data, error } = await within(admin.rpc('print_stmt_pool', { p_units: units }), 20000, '발문 풀');
        if (error) throw error;
        const rows = (Array.isArray(data) ? data : []) as [string, string, string?][];
        // [12/22] 만료된 풀을 먼저 내보낸다 — 전에는 읽을 때 시각만 비교해 만료된 풀이 메모리에 계속 남았고,
        //   41개째에 통째로 비우면서 가장 비싼 전체 풀(다시 받으면 수 초)까지 같이 날렸다. 그래도 넘치면 오래된 것부터 내보낸다.
        const now = Date.now();
        stmtCache.forEach((v, k) => { if (now - v.at >= STMT_TTL) stmtCache.delete(k); });
        while (stmtCache.size > 40) {
            let oldKey = '', oldAt = Infinity;
            stmtCache.forEach((v, k) => { if (v.at < oldAt) { oldAt = v.at; oldKey = k; } });
            stmtCache.delete(oldKey);
        }
        stmtCache.set(key, { at: Date.now(), rows });
        return rows;
    })().finally(() => stmtLoading.delete(key));
    stmtLoading.set(key, load);
    return load;
}

// [12/22] 영수증 「덧붙이기」 — DB 함수 append_print_receipt(supabase/migrations/20261222_print-predict_receipt_append.sql)가 있으면
//   자른 문제마다 새 영수증 행을 만들지 않고, 첫 문제에서 만든 영수증 한 행에 문항 id 를 합친다(본인 것·kind='print' 일 때만, DB 가 검사).
//   그러면 요청끼리 순서가 필요 없어 화면이 2~3개를 동시에 찾을 수 있다. 화면은 응답의 appendable 이 true 일 때만 동시에 돌린다.
//   함수가 아직 없으면(PGRST202·42883) 예전 그대로 — 앞 영수증 문항 + 이번 문항으로 새 영수증을 만든다(화면은 하나씩).
const missingFn = (e: any) => !!e && (e.code === 'PGRST202' || e.code === '42883');
const appendState: { ok: boolean; missAt: number } = (globalThis as any).__printAppend || { ok: false, missAt: 0 };
(globalThis as any).__printAppend = appendState;
/** 첫 문제(앞 영수증 없음)에서 함수가 있는지만 알아본다 — 아무 행도 없는 id 로 불러 false 가 오면 있는 것. 없다는 답은 1분만 기억한다. */
async function appendReady(admin: ReturnType<typeof createAdminClient>, userId: string): Promise<boolean> {
    if (appendState.ok) return true;
    if (Date.now() - appendState.missAt < 60_000) return false;
    try {
        const { error } = await within(admin.rpc('append_print_receipt', { p_id: randomUUID(), p_user: userId, p_ids: [] }), 3000, '덧붙이기 확인');
        if (!error) { appendState.ok = true; return true; }
        if (missingFn(error)) appendState.missAt = Date.now();
        return false;
    } catch { return false; }
}

/**
 * [12/22] 찾은 후보의 미리보기 본문·그림을 찾기 응답에 같이 싣는다.
 *   전에는 화면이 응답을 받은 뒤 /api/predict/content 와 /api/questions/images 를 한 번씩 더 불렀고, 그때마다 로그인·이용권 확인을 처음부터 다시 했다.
 *   규칙은 두 라우트와 같다: 공개·회원 전용 문항만(stripPrivate), 본문은 해설을 뺀 미리보기(questionPreview), 그림은 미리보기 규칙(loadCardImages preview — 문제 그림만).
 *   권한은 이 요청 맨 앞의 previewAccess(user, 'print') 가 이미 확인했다(두 라우트가 새 영수증에 대해 하는 판정과 같은 조건).
 *   실패하면 null — 화면이 예전처럼 두 라우트로 받는다.
 */
async function previewCards(admin: ReturnType<typeof createAdminClient>, ids: string[], ms: number): Promise<{ content: Record<string, string>; images: Record<string, any[]> } | null> {
    if (!ids.length) return { content: {}, images: {} };
    try {
        const [{ data, error }, images] = await Promise.all([
            within(admin.from('questions').select('id, content_xml, work_status, source_db_id').in('id', ids).in('work_status', ['sorted', 'private']), ms, '카드 본문'),
            within(loadCardImages(admin, ids, { withSolutions: false, preview: true, naesinOpen: true }), ms, '카드 그림'),
        ]);
        if (error) throw error;
        const content: Record<string, string> = {};
        for (const r of await stripPrivate((data || []) as any[])) content[r.id] = questionPreview(r.content_xml || '');
        return { content, images };
    } catch (e) {
        console.error('[print/match] 카드 본문·그림 싣기 실패(무시):', String((e as any)?.message || e).slice(0, 120));
        return null;
    }
}

// 단원 → 과목 역인덱스. 크롭에서 읽은 단원으로 과목을 되짚어 쿼리 텍스트에 넣는다.
const UNIT_TO_SUBJECT: Record<string, string> = {};
for (const [subj, units] of Object.entries(SUBJECT_UNITS)) {
    for (const u of units as string[]) if (!UNIT_TO_SUBJECT[u]) UNIT_TO_SUBJECT[u] = subj;
}

/**
 * DB 의 embedding 은 `[핵심개념태그: …]\n[과목: X] [학년: Y] 본문+해설 수식…` 형식으로 만들어져 있다
 * (scratch_batch_ai.ts). 그런데 여기서는 제미나이가 쓴 요약 한 문단만 임베딩하고 있었다.
 * 형식이 달라 벡터가 멀어지고, 같은 문제끼리도 유사도가 0.55 밖에 안 나왔다.
 * 같은 얼개로 감싸면 상위 8건의 단원 일치가 크게 올라간다(측정, 문항 5개 40칸):
 *   요약만 18/40 → 태그+과목 32/40, 유사도도 0.60 → 0.75 대.
 */
function buildQueryText(reading: { text: string; unit: string | null; concepts: string[] }): string {
    const tag = reading.concepts?.length ? `[핵심개념태그: ${reading.concepts.join(', ')}]\n` : '';
    const subj = reading.unit ? UNIT_TO_SUBJECT[reading.unit] : '';
    return `${tag}${subj ? `[과목: ${subj}] ` : ''}${reading.text}`;
}

/**
 * POST /api/print/match  { image: base64(데이터 접두사 제거), mimeType }
 * 크롭 문제 이미지 → Gemini 읽기 → OpenAI 임베딩 → match_predict 로 유사문제 후보 반환.
 * 가입회원 전용.
 */
export async function POST(req: NextRequest) {
    const sb = createClient();
    const { data: { user } } = await sb.auth.getUser();
    if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 });

    try {
        await previewAccess(user, 'print');
        const startedAt = Date.now();   // 운영 제한 60초 안에서 원본 찾기를 최대한 기다린다
        const body = await req.json().catch(() => ({}));
        // 여러 크롭은 이전 프린트 영수증에 이번 서버 매칭 후보만 더해 새 영수증으로 발급한다.
        const previous = body?.receiptId ? await ownedBundleReceipt(user, body.receiptId) : null;
        if (previous && previous.kind !== 'print') throw new BundleError('프린트 매칭 영수증이 필요합니다.', 403);
        let image: string = body?.image || '';
        const mimeType: string = body?.mimeType || 'image/png';
        const want = Math.min(Math.max(Number(body?.count) || 8, 1), 12);
        if (!image) return NextResponse.json({ error: '이미지가 없습니다.' }, { status: 400 });
        // data URL 접두사 제거
        const comma = image.indexOf(',');
        if (image.startsWith('data:') && comma >= 0) image = image.slice(comma + 1);

        // [12/22] 첫 문제면 「덧붙이기」 함수가 있는지 사진 읽기와 동시에 알아본다(기다림 없음). 결과는 응답의 appendable 로 화면에 알린다
        const probe: Promise<boolean> = previous ? Promise.resolve(false) : appendReady(createAdminClient(), user.id);

        // 1) Gemini 로 크롭 읽기
        const reading = await readCrop(image, mimeType);
        if (!reading.text) return NextResponse.json({ error: '문제를 읽지 못했어요. 문제 하나만 들어가게 다시 잘라 주세요.' }, { status: 422 });

        // 2) OpenAI 임베딩 (DB 호환)
        const embed = () => within(generateEmbedding(buildQueryText(reading)), 8000, '임베딩');
        const { embedding } = await embed().catch(() => embed());
        const vecLit = '[' + embedding.join(',') + ']';

        // 3) match_predict 로 유사문제 검색 (단원 변형 포함, 단원 불명이면 전체)
        const admin = createAdminClient();
        // 난이도 밴드. 난이도를 안 보면 '대칭이동' 같은 단어만 겹치는 Lv.1~2 기본 문제가
        // 유사도 0.75 로 최상단에 올라온다(측정). 원본이 Lv.8 인데 기본 문제를 주면
        // 그건 변형문제가 아니다. 예측 난이도 ±2 로 좁히면 같은 급의 문제가 올라온다.
        const d = reading.difficulty;
        const minDiff = d ? Math.max(1, d - 2) : 1;
        const maxDiff = d ? Math.min(10, d + 2) : 10;

        const search = async (targetUnits: string[], lo = minDiff, hi = maxDiff, count = want * 3) => {
            const { data, error } = await within(admin.rpc('match_predict', {
                query_embedding: vecLit,
                target_units: targetUnits,
                min_diff: lo,
                max_diff: hi,
                exclude_school: null,
                match_count: count,
            }), 12000, '유사 검색');
            if (error) throw error;
            return data || [];
        };
        const units = reading.unit ? unitVariants(reading.unit) : ALL_VARIANTS;

        // [10/26 대표·회원 건의] 학교 프린트의 학력평가 문제가 DB 에 그대로 있으면 그 원본(풀이 포함)을 맨 앞에,
        //   숫자만 바꾼 같은 틀 기출을 그다음에 준다. 유사문제 검색과 동시에 돌리고, 실패해도 유사문제는 그대로 간다.
        //   ⚠ 처음엔 임베딩 가까운 40개만 대조했는데 원본이 그 안에 못 들어와 10개 중 3개만 찾았다(실측) →
        //     단원 전체 발문(question_statement)을 글자로 먼저 거르고, 상위 10개만 해설 뺀 발문으로 숫자까지 대조한다.
        // [12/8 대표] DB 에 없는 문제용 「발문 임베딩」 후보 — 받아쓴 원문을 DB 발문 임베딩(embedding_statement)과 같은 얼개로 감싸 찾는다.
        //   요약 임베딩(위 match_predict)과 동시에 돌리고, 원본을 못 찾았을 때만 쓴다. 실패해도 나머지는 그대로 간다.
        const runStmt = (): Promise<any[]> => (async () => {
            if (!reading.verbatim) return [];
            const tagNames = reading.tags.length ? reading.tags : reading.concepts;
            const subj = reading.unit ? UNIT_TO_SUBJECT[reading.unit] : '';
            const text = `${tagNames.length ? `[핵심개념태그: ${tagNames.join(', ')}]\n` : ''}[과목: ${subj || '수학'}] ${reading.verbatim.replace(/\s+/g, ' ')}`;
            const { embedding: sv } = await within(generateEmbedding(text.slice(0, 8000)), 8000, '발문 임베딩');
            const { data: rows, error } = await within(admin.rpc('match_questions_statement', {
                query_embedding: '[' + sv.join(',') + ']', match_threshold: 0, match_count: 20, filter_exclude_id: null, target_unit: null,
            }), 10000, '발문 검색');
            if (error) throw error;
            return (rows || []) as any[];
        })().catch((e) => { console.error('[print/match] 발문 검색 실패(무시):', String(e).slice(0, 120)); return [] as any[]; });

        // [12/22] 발문 임베딩(유료 1회)+발문 검색은 「원본을 못 찾았을 때」만 쓰는데 찾은 문제에도 매번 돌렸다 → 필요해질 때 시작한다(한 번만).
        //   시작하는 때: ① 읽은 단원에서 원본·같은 틀이 하나도 안 나온 즉시 ② 원본 찾기가 1.5초 안에 「찾음」으로 끝나지 않았을 때 ③ 원본 찾기 실패 ④ 아래 못 찾은 갈래에 들어설 때.
        //   건너뛰는 것은 원본 찾기가 1.5초 안에 「찾음」으로 끝난 경우뿐이다(그 경우 결과를 쓰지 않는다). 못 찾은 갈래는 ①로 거의 같은 때 시작한다.
        let stmtTask: Promise<any[]> | null = null;
        const startStmt = () => stmtTask || (stmtTask = runStmt());
        const origTask = (async (): Promise<{ originals: OriginalHit[]; origRows: any[]; looseIds?: string[]; failed?: boolean }> => {
            try {
                if (!reading.verbatim) return { originals: [], origRows: [] };
                // [11/5 대표] 음절 순서 찾기를 먼저 — 한 글자씩 맞춰 보고, 교재가 문장을 바꿨으면 몇 음절 달라도 잡는다
                const syllQuery = syllableQuery(reading.verbatim);
                const tryUnits = async (us: string[]) => {
                    const pool = await stmtPool(admin, us);
                    const hits = rankBySyllables(syllQuery, pool, 10).filter((h) => h.score >= SYLLABLE_MATCH);
                    const top = Array.from(new Set([...hits.map((h) => h.id), ...screen(reading.verbatim, pool, 10), ...screenByNumbers(reading.verbatim, pool, 10)]));
                    if (!top.length) return { originals: [] as OriginalHit[], origRows: [] as any[], looseIds: [] as string[] };
                    const { data: xs } = await within(admin.from('questions')
                        .select('id, unit, difficulty, subject, grade, school, year, semester, question_number, source_db_id, key_concepts, content_xml')
                        .in('id', top).eq('work_status', 'sorted'), 8000, '원본 대조');
                    const rows = (xs || []) as any[];
                    const found = findOriginals(reading.verbatim, rows.map((x) => ({ id: x.id, stem: stemOf(x.content_xml || '') })));
                    const known = new Set(found.map((o) => o.id));
                    const live = new Set(rows.map((x) => x.id));
                    // 숫자까지 같은 원본은 위 대조가 가린다. 나머지 음절 일치는 '같은 틀'로, 합쳐 3개까지
                    //   [12/8] 끌어올린 점수(loose)는 '같은 틀'로 단정하지 않는다 — 새로 지은 문제가 수식만 다른 엉뚱한 기출 3개에 「찾았다」로 나왔다(실측).
                    //     그런 문항은 후보로만 넘겨 사진과 다시 비교한다(아래 「세 갈래 후보」)
                    //     읽은 단원 밖에서 글자만 겹친 것도 마찬가지 — 로그부등식 문제에 문장 틀이 같은 지수부등식 기출이 '같은 틀'로 잡혀 유사문제가 전부 지수부등식으로 나왔다
                    const unitOf = new Map(rows.map((x) => [x.id, x.unit]));
                    const trusted = (h: { id: string; loose?: boolean }) => !h.loose && (!reading.unit || units.includes(unitOf.get(h.id)));
                    const originals = [...found, ...hits.filter((h) => trusted(h) && !known.has(h.id) && live.has(h.id)).slice(0, Math.max(0, 3 - found.length))
                        .map((h) => ({ id: h.id, kind: 'sameFrame' as const, numScore: 0, textScore: h.score }))];
                    return { originals, origRows: rows.map(({ content_xml, ...r }) => r), looseIds: hits.filter((h) => !trusted(h) && !known.has(h.id) && live.has(h.id)).map((h) => h.id) };
                };
                const first = await tryUnits(units);
                if (!first.originals.length) startStmt();   // [12/22] ① 못 찾을 가능성이 높다 — 전체 풀로 넓히는 동안 같이 돌린다
                // 정확한 원본을 찾을 때까지 넓힌다 — 잘못 읽은 단원에서 '같은 틀'만 잡고 멈추면 진짜 원본을 놓친다(11/5 실제 스캔 배재고 1번)
                if (first.originals.some((o) => o.kind === 'original') || !reading.unit) return first;
                // 크롭 단원을 잘못 읽으면(실측 10개 중 2개: 여러가지부등식→이차함수, 지수함수→로그) 원본을 못 찾는다 → DB 전체.
                //   [11/5] 같은 과목만 보면 과목까지 잘못 읽은 문제를 놓친다(DB 문제 50개 시험의 평가원 순열조합 문제). 전체 풀 2.5초·15MB, 30분 캐시
                const second = await tryUnits(ALL_VARIANTS);
                return second.originals.some((o) => o.kind === 'original') || !first.originals.length ? second : first;
            } catch (e) {
                console.error('[print/match] 원본 찾기 실패(무시):', String(e).slice(0, 120));
                startStmt();   // [12/22] ③
                return { originals: [], origRows: [], failed: true };
            }
        })();
        // [12/22] ② 원본 찾기가 오래 걸리면(식은 풀·전체 풀) 예전처럼 미리 돌려 둔다
        let origFound = false;
        origTask.then((r) => { origFound = r.originals.length > 0; }, () => { });
        const stmtTimer = setTimeout(() => { if (!origFound) startStmt(); }, 1500);

        let searchFailed = false as boolean;
        // 150개 — 같은 유형 태그가 붙은 후보를 이 안에서 거른다(아래 「세 갈래 후보」). 같은 단원·난이도대를 정확히 줄 세우는 함수라 개수만 늘어난다
        let data = await search(units, minDiff, maxDiff, 150).catch((e) => { searchFailed = true; console.error('[print/match] 유사 검색 실패(무시):', String(e).slice(0, 120)); return [] as any[]; });

        // 결과가 0건이면 '같은 과목의 다른 단원'까지만 넓힌다 — 전 과목으로 넓히면
        // 결이 안 맞는 문제가 섞인다(그래서 전체 폴백을 걷어냈다).
        // 0건이 되는 실제 경우: 난이도 밴드가 좁아 그 단원·그 난이도대에 문항이 없을 때.
        // (한때 '도형의이동 문항이 0건이라 그렇다'고 적어뒀는데 오진이었다 —
        //  그 단원엔 390문항이 있고, 당시 DB 장애로 쿼리가 실패한 걸 빈 결과로 읽은 것이었다.)
        let widened = false;
        if (data.length === 0 && reading.unit) {
            const subj = UNIT_TO_SUBJECT[reading.unit];
            const siblings = subj ? (SUBJECT_UNITS as Record<string, string[]>)[subj] : null;
            if (siblings?.length) {
                try {
                    data = await search(siblings.flatMap((u) => unitVariants(u)));
                    widened = true;
                } catch (e) {
                    console.error('[print/match] 같은 과목 폴백 실패(무시):', String(e).slice(0, 120));
                }
            }
        }

        // 원본·같은 틀을 맨 앞에(출처 편중 제한 밖) → 그 뒤에 유사문제 want 개(출처 편중 방지)
        const { originals, origRows, looseIds = [], failed: origFailed } = await within(origTask, Math.max(8000, 50000 - (Date.now() - startedAt)), '원본 찾기')
            .catch(() => ({ originals: [] as OriginalHit[], origRows: [] as any[], looseIds: [] as string[], failed: true }));
        clearTimeout(stmtTimer);
        const byId = new Map(origRows.map((r: any) => [r.id, r]));
        const picked: any[] = originals.filter((o) => byId.has(o.id)).map((o) => ({ ...byId.get(o.id), match: o.kind }));
        const pinned = new Set(picked.map((q) => q.id));
        const limit = want + picked.length;
        // [11/5 대표] 문제를 찾았으면 그 문항에 저장된 유사 목록을 먼저 쓴다 — 못 찾으면 예전처럼 사진 요약으로 찾은 후보만
        if (picked.length) {
            try {
                const { data: nb } = await within(admin.from('question_similar').select('basis, neighbors').eq('question_id', picked[0].id).in('basis', ['rerank', 'statement']), 6000, '유사 목록');
                const lists = Object.fromEntries((nb || []).map((r: any) => [r.basis, Array.isArray(r.neighbors) ? r.neighbors : []]));
                const ids: string[] = ((lists.rerank?.length ? lists.rerank : lists.statement) || []).map((x: any) => x[0]).filter((id: string) => !pinned.has(id)).slice(0, want);
                if (ids.length) {
                    const { data: rows } = await within(admin.from('questions')
                        .select('id, unit, difficulty, subject, grade, school, year, semester, question_number, source_db_id, key_concepts')
                        .in('id', ids).eq('work_status', 'sorted'), 6000, '유사 문항');
                    const m = new Map((rows || []).map((r: any) => [r.id, r]));
                    for (const id of ids) { const r = m.get(id); if (r) { picked.push(r); pinned.add(id); } }
                }
            } catch (e) {
                console.error('[print/match] 저장된 유사 목록 실패(무시):', String(e).slice(0, 120));
            }
        }
        // [12/8 대표] DB 에서 못 찾은 문제 — 세 갈래 후보(발문 임베딩+가장 가까운 문항의 저장 목록 · 같은 유형 태그 · 요약 임베딩)를 모아
        //   제미나이가 사진과 비교해 다시 고른다(print-rerank.ts, 눈 채점 「딱 맞는 유형」 20% → 64%). 실패·시간 부족이면 모은 순서 그대로.
        let pooled = false;
        if (!picked.length) {
            try {
                const st = await startStmt();   // [12/22] ④ 아직 안 돌렸으면 여기서
                const stTop = [...st.filter((q) => units.includes(q.unit)), ...st.filter((q) => !units.includes(q.unit))];
                let seed: string[] = [];
                if (stTop[0]) {
                    const { data: nb } = await within(admin.from('question_similar').select('basis, neighbors').eq('question_id', stTop[0].id).in('basis', ['rerank', 'statement']), 6000, '씨앗 목록');
                    const lists = Object.fromEntries((nb || []).map((r: any) => [r.basis, Array.isArray(r.neighbors) ? r.neighbors : []]));
                    seed = [stTop[0].id, ...((lists.rerank?.length ? lists.rerank : lists.statement) || []).map((x: any) => x[0])].slice(0, 8);
                }
                const tagSet = new Set(reading.tags);
                const byTag = tagSet.size ? (data || []).filter((q: any) => (Array.isArray(q.key_concepts) ? q.key_concepts : []).some((t: any) => tagSet.has(String(t).replace(/^#+/, '')))).slice(0, 8).map((q: any) => q.id) : [];
                // looseIds = 한글 뼈대만 겹친 기출(같은 틀일 수도, 전혀 다른 문제일 수도) — 후보로 넣어 사진과 비교시킨다
                const lanes: string[][] = [looseIds.slice(0, 6), seed, byTag, (data || []).slice(0, 8).map((q: any) => q.id), stTop.slice(0, 5).map((q) => q.id)];
                const order: string[] = [];
                for (let i = 0; i < 8 && order.length < 24; i++) for (const lane of lanes) {
                    const id = lane[i];
                    if (id && !order.includes(id) && order.length < 24) order.push(id);
                }
                if (order.length) {
                    const { data: rows, error } = await within(admin.from('questions')
                        .select('id, unit, difficulty, subject, grade, school, year, semester, question_number, source_db_id, key_concepts, content_xml')
                        .in('id', order).eq('work_status', 'sorted'), 8000, '후보 발문');
                    if (error) throw error;
                    const m = new Map((rows || []).map((r: any) => [r.id, r]));
                    const live = order.filter((id) => m.has(id));
                    // 운영 제한 60초 — 이미 오래 걸렸으면 다시 고르기를 건너뛴다
                    const ranked = live.length >= 2 && Date.now() - startedAt < 38000
                        ? await rerankCandidates(image, mimeType, live.map((id) => ({ id, stem: rerankStem(m.get(id).content_xml || '') })), Math.min(live.length, want + 4))
                        : null;
                    const finalOrder = ranked ? [...ranked, ...live.filter((id) => !ranked.includes(id))] : live;
                    const per: Record<string, number> = {};
                    for (const id of finalOrder) {
                        if (picked.length >= want) break;
                        const { content_xml, ...q } = m.get(id);
                        const k = q.source_db_id || '?';
                        if ((per[k] || 0) >= 2) continue;
                        per[k] = (per[k] || 0) + 1; picked.push(q); pinned.add(id);
                    }
                    pooled = picked.length > 0;
                }
            } catch (e) {
                console.error('[print/match] 세 갈래 후보 실패(무시):', String(e).slice(0, 120));
            }
        }
        const perSource: Record<string, number> = {};
        for (const q of (data || [])) {
            if (picked.length >= limit) break;
            if (pinned.has(q.id)) continue;
            const s = q.source_db_id || '?';
            if ((perSource[s] || 0) >= 2) continue;
            picked.push(q); perSource[s] = (perSource[s] || 0) + 1;
        }

        if (searchFailed && !picked.length) throw new Error('찾기 실패: DB 응답 없음');

        // [12/22] 영수증 저장과 카드 본문·그림 읽기를 동시에. 시간이 얼마 안 남았으면(운영 제한 60초) 싣지 않는다 — 화면이 예전처럼 따로 받는다
        const pickedIds: string[] = picked.map((q) => q.id);
        const left = 55000 - (Date.now() - startedAt);
        const cardsTask = left > 2500 ? previewCards(admin, pickedIds, Math.min(6000, left - 1500)) : Promise.resolve(null);
        // [12/22] 앞 영수증이 있고 「덧붙이기」 함수가 있으면 그 영수증에 합친다(영수증 id 그대로). 없으면 예전처럼 새 영수증.
        let receiptId = '';
        let appendable = false;
        if (previous) {
            const { data: done, error: appendError } = await within(admin.rpc('append_print_receipt', { p_id: body.receiptId, p_user: user.id, p_ids: pickedIds }), 8000, '영수증 덧붙이기')
                .catch((e) => ({ data: null, error: e }));
            if (!appendError && done === true) { receiptId = body.receiptId; appendable = true; appendState.ok = true; }
            else if (!appendError && done === false) throw new BundleError('본인의 발급 영수증을 찾을 수 없어요.', 403);
            else if (!missingFn(appendError)) throw new BundleError('문항 출처를 저장하지 못했어요. 다시 시도해 주세요.', 503);
            else { appendState.ok = false; appendState.missAt = Date.now(); }
        }
        if (!receiptId) {
            receiptId = await recordBundleSelection(user, 'print', [...(previous?.question_ids || []), ...pickedIds]);
            appendable = previous ? false : await probe;
        }
        let cards = await cardsTask;
        // [12/22] 본문·그림을 한 응답에 합치면 버셀 응답 한도(4.5MB)를 넘을 수 있다(캡쳐 없는 문항은 한글 원본 그림이 통째로 실린다)
        //   → 3MB 를 넘으면 싣지 않는다. 화면이 예전처럼 두 라우트로 따로 받는다(후보는 그대로 뜬다).
        if (cards && JSON.stringify(cards).length > 3_000_000) cards = null;
        return NextResponse.json({
            receiptId,
            // [12/22] true = 이 영수증에 다음 문제를 덧붙일 수 있다 → 화면이 남은 문제를 동시에 찾아도 된다
            appendable,
            // [12/22] 후보 미리보기 본문·그림(못 실었으면 없음 → 화면이 /api/predict/content·/api/questions/images 로 받는다)
            ...(cards ? { content: cards.content, images: cards.images } : {}),
            reading: { unit: reading.unit, concepts: reading.concepts, difficulty: reading.difficulty },
            // 다시 고른 순서를 화면이 그대로 쓰도록 유사도 값을 뺀다(화면 기본 정렬이 유사도 순 — 값이 없으면 받은 순서 그대로)
            candidates: pooled ? picked.map(({ similarity, ...q }: any) => q) : picked,
            // 넓혀서 찾았으면 화면에 알린다 — 같은 단원이 아니라는 걸 숨기면
            // '이상한 문제가 나온다'로만 보인다(8/22 사용자 제보의 실체).
            widened,
            // [11/5 대표] 프린트 문제를 DB 에서 못 찾았으면 못 찾았다고 말한다 — 후보는 참고용일 뿐
            //   찾기 자체가 실패했으면 null — '없다'고 단정하지 않는다
            found: picked.some((q) => q.match) ? true : origFailed ? null : false,
        });
    } catch (e: any) {
        if (e instanceof BundleError) return NextResponse.json({ error: e.message, needPass: e.needPass }, { status: e.status });
        // 업스트림(OpenAI·Gemini) 에러 문구를 그대로 내보내면 사용자 화면에
        // "429 You exceeded your current quota, please check your plan and billing details ..."
        // 같은 결제 안내가 노출된다(2026-08-07 ~ 08-21 실제로 노출돼 있었고 건의사항으로 접수됨).
        // 원문은 서버 로그에만 남기고, 사용자에게는 상황별 안내만 준다.
        const raw = String(e?.message || e || '');
        console.error('[print/match] 실패:', raw);
        const isQuota = /quota|billing|insufficient_quota|rate limit|429/i.test(raw);
        return NextResponse.json({
            error: isQuota
                ? '지금 변형문제 찾기가 일시적으로 막혀 있어요. 잠시 후 다시 시도해 주세요. (문제가 계속되면 건의사항으로 알려주세요)'
                : '변형문제를 찾지 못했어요. 영역을 다시 잘라 시도해 주세요.',
        }, { status: isQuota ? 503 : 500 });
    }
}
