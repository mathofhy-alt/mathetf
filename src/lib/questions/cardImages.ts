import type { SupabaseClient } from '@supabase/supabase-js';
import { canSeeNaesin, isQuestionCapture, trimPreviewImages, trimQuestionImages } from './imageAccess';
import { isNaesin } from './naesin';
import { stripPrivate } from './privateDb';

/**
 * 카드에 그릴 문항 그림(캡쳐 주소 등)을 읽는다 (2026-12-05).
 *
 * /api/questions/images 의 본문을 그대로 옮긴 것 — 검색 응답(/api/questions/search)에도 같이 실으려고 한 곳에 모았다.
 * 예전엔 검색 응답을 받은 화면이 그림 주소를 받으러 한 번 더 왕복했다(0.3~0.6초). 규칙(누가 무엇을 받는가)은 하나도 바꾸지 않았다:
 *  - 공개(sorted)가 아닌 문항은 막고, 회원 전용(private)만 쓸 수 있는 사람에게 연다(stripPrivate).
 *  - 해설 캡쳐는 이용권이 있는 사람에게만(withSolutions), 미리보기(preview)는 항상 문제 그림만.
 *  - 문제 캡쳐가 있는 문항은 한글 원본 그림을 빼고, 없는 문항만 본문이 참조하는 원본을 준다.
 * 빨라진 곳:
 *  - 그림 목록·비공개 확인·이용권 확인을 동시에(예전엔 차례로).
 *  - 본문 XML(문항당 수십 KB)은 「문제 캡쳐가 없는 문항」을 미리보기 규칙으로 거를 때만 읽는다 — 예전엔 요청한 문항 전부의 XML 을 매번 읽었는데,
 *    문제 캡쳐가 있으면 XML 은 결과에 아무 영향이 없다(trimPreviewImages 가 캡쳐만 남긴다).
 * 요청한 모든 id 에 키를 준다(그림 없는 문항 = 빈 배열 → 화면이 '로딩 끝'으로 안다).
 *
 * [12/22] 왕복을 한 단계 줄였다. 누가 무엇을 받는가는 그대로다(거르는 함수·순서 동일).
 *  - 캡쳐 행(MANUAL_/AUTO_)의 data 는 150자 안팎의 그림 주소라, 목록을 읽을 때 같이 읽어 둔다. 전에는 거른 뒤 data 를 받으러 한 번 더 다녀왔다.
 *    거른 뒤에도 data 가 없는 행(캡쳐 없는 문항의 한글 원본 그림)만 예전처럼 따로 읽는다. 해설 캡쳐 주소는 서버가 읽기만 하고, 내보낼지는 아래 규칙이 정한다.
 *    이 미리 읽기가 실패하면 그냥 예전 길(전부 2단계)로 간다.
 *  - known: 부르는 쪽이 방금 읽은 문항 행(상태·묶음)을 주면 비공개 확인 조회를 건너뛴다(검색 라우트). 요청한 id 가 전부 들어 있을 때만.
 *  - signal: 부르는 쪽이 기다리기를 포기하면(검색의 2초) 조회를 끊는다.
 */
export async function loadCardImages(
    supabase: SupabaseClient,
    ids: string[],
    opts: {
        withSolutions: boolean | Promise<boolean>; preview?: boolean;
        signal?: AbortSignal;
        known?: { id: string; work_status?: string | null; source_db_id?: string | null }[];
        // [12/26 대표] 내신 문항 그림을 줘도 되나. 안 주면 이 요청의 회원으로 확인한다(canSeeNaesin). 프린트 변형처럼 규칙 밖인 곳만 true 를 넘긴다.
        naesinOpen?: boolean | Promise<boolean>;
    },
): Promise<Record<string, any[]>> {
    const images: Record<string, any[]> = {};
    for (const id of ids) images[id] = [];
    if (ids.length === 0) return images;

    const abortable = <Q extends { abortSignal(signal: AbortSignal): Q }>(q: Q): Q => opts.signal ? q.abortSignal(opts.signal) : q;
    // 방금 읽은 행이 요청한 id 를 전부 덮을 때만 그것으로 비공개 여부를 본다 — 아래 조회와 같은 조건(공개가 아니거나 상태가 빈 것)
    const knownById = opts.known ? new Map(opts.known.map(r => [r.id, r])) : null;
    const knownPriv = knownById && ids.every(id => knownById.has(id))
        ? ids.map(id => knownById.get(id)!).filter(r => r.work_status !== 'sorted').map(r => ({ id: r.id, work_status: r.work_status ?? null, source_db_id: r.source_db_id ?? null }))
        : null;
    const [withSolutions, { data: listed, error: listError }, { data: privRows, error: privError }, early] = await Promise.all([
        opts.withSolutions,
        abortable(supabase.from('question_images').select('question_id, id, original_bin_id, format, created_at').in('question_id', ids).order('created_at', { ascending: true })),
        // 공개(sorted)가 아닌 것 + 상태가 비어 있는 것(NULL) — neq 만 쓰면 NULL 이 빠져 막히지 않는다(운영 쪽 그림 API 가 쓰던 조건 그대로)
        knownPriv
            ? Promise.resolve({ data: knownPriv, error: null })
            : abortable(supabase.from('questions').select('id, work_status, source_db_id').in('id', ids).or('work_status.neq.sorted,work_status.is.null')),
        // [12/22] 캡쳐 행의 data(짧은 주소)를 미리 — like 의 _ 는 아무 글자 하나라 조금 넓게 잡히지만, id 로 찾아 쓰는 표일 뿐이라 결과에 영향이 없다
        abortable(supabase.from('question_images').select('id, data').in('question_id', ids).or('original_bin_id.like.MANUAL_*,original_bin_id.like.AUTO_*'))
            .then(r => r, () => ({ data: null, error: true as unknown })),
    ]);
    if (listError) throw listError;
    if (privError) throw privError;

    const blocked = new Set<string>();
    // [12/26 대표] 내신 = 이용권 전용 — 이용권 없는 회원에게는 내신 문항의 그림(캡쳐 주소 포함)을 내려 주지 않는다. 화면은 잠금 카드를 그린다.
    //   미리보기(예상문제·프린트 변형)는 이번 규칙 밖이라 그대로 둔다 — 그쪽은 previewAccess 가 따로 확인한다.
    if (!(await (opts.naesinOpen ?? (opts.preview ? true : canSeeNaesin())))) {
        const { data: metaRows, error: metaError } = await abortable(supabase.from('questions').select('id, school, semester, work_status').in('id', ids));
        if (metaError) throw metaError;
        for (const r of metaRows || []) if (isNaesin(r)) blocked.add(r.id);
    }
    if (privRows?.length) {
        const ok = new Set((await stripPrivate(privRows.filter(r => r.work_status === 'private'))).map(r => r.id));
        for (const r of privRows) if (!ok.has(r.id)) blocked.add(r.id);
    }
    const byQuestion: Record<string, any[]> = {};
    for (const r of listed || []) if (!blocked.has(r.question_id)) (byQuestion[r.question_id] = byQuestion[r.question_id] || []).push(r);

    const full = withSolutions && !opts.preview;
    const hasQuestionCapture = (rows: any[]) => rows.some(r => isQuestionCapture(r.original_bin_id));   // trimPreviewImages 와 같은 판정(같은 함수)
    const needXml = full ? [] : Object.entries(byQuestion).filter(([, rows]) => !hasQuestionCapture(rows)).map(([id]) => id);
    const xmlById = new Map<string, string>();
    if (needXml.length) {
        const { data: questionRows, error: questionError } = await abortable(supabase.from('questions').select('id, content_xml').in('id', needXml));
        if (questionError) throw questionError;
        for (const q of questionRows || []) xmlById.set(q.id, q.content_xml || '');
    }
    const keep = Object.entries(byQuestion).flatMap(([id, rows]) => full ? trimQuestionImages(rows, true) : trimPreviewImages(rows, xmlById.get(id) || ''));

    const dataById: Record<string, string> = {};
    if (!early.error) for (const r of (early.data || []) as { id: string; data: string | null }[]) if (typeof r.data === 'string') dataById[r.id] = r.data;
    const missing = keep.filter(r => !(r.id in dataById));   // 미리 못 읽은 행만(캡쳐 없는 문항의 원본 그림 · 미리 읽기 실패)
    const chunks: any[][] = [];
    for (let i = 0; i < missing.length; i += 100) chunks.push(missing.slice(i, i + 100));
    await Promise.all(chunks.map(async chunk => {
        const { data: rows, error } = await abortable(supabase.from('question_images').select('id, data').in('id', chunk.map(r => r.id)));
        if (error) throw error;
        for (const r of rows || []) dataById[r.id] = r.data;
    }));
    for (const { created_at, ...r } of keep) {
        void created_at;
        (images[r.question_id] = images[r.question_id] || []).push({ ...r, data: dataById[r.id] ?? '' });
    }
    return images;
}

/**
 * [12/22] 이미 거른 그림 행(id 만 있음)에 data 를 채운다 — /api/questions/by-ids 용.
 *   전에는 문항과 함께 question_images.data 를 전부 읽은 뒤 걸렀다. 문제 캡쳐가 있는 문항의 한글 원본 그림(BMP·PNG base64, 장당 수십~수백 KB)을
 *   DB 에서 읽고는 버렸다. 그림 API 가 10/1 에 고친 것과 같은 순서(목록 → 거르기 → 남은 것만 본문)로 맞춘다.
 */
export async function fillImageData(supabase: SupabaseClient, rows: { question_images?: any[] }[]): Promise<void> {
    const ids = rows.flatMap(r => (r.question_images || []).map(i => i.id)).filter(Boolean);
    if (!ids.length) return;
    const dataById: Record<string, string> = {};
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
    await Promise.all(chunks.map(async chunk => {
        const { data, error } = await supabase.from('question_images').select('id, data').in('id', chunk);
        if (error) throw error;
        for (const r of data || []) dataById[r.id] = r.data;
    }));
    for (const r of rows) if (r.question_images) r.question_images = r.question_images.map(i => ({ ...i, data: dataById[i.id] ?? '' }));
}
