import type { SupabaseClient } from '@supabase/supabase-js';
import { isQuestionCapture, trimPreviewImages, trimQuestionImages } from './imageAccess';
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
 */
export async function loadCardImages(
    supabase: SupabaseClient,
    ids: string[],
    opts: { withSolutions: boolean | Promise<boolean>; preview?: boolean },
): Promise<Record<string, any[]>> {
    const images: Record<string, any[]> = {};
    for (const id of ids) images[id] = [];
    if (ids.length === 0) return images;

    const [withSolutions, { data: listed, error: listError }, { data: privRows, error: privError }] = await Promise.all([
        opts.withSolutions,
        supabase.from('question_images').select('question_id, id, original_bin_id, format, created_at').in('question_id', ids).order('created_at', { ascending: true }),
        // 공개(sorted)가 아닌 것 + 상태가 비어 있는 것(NULL) — neq 만 쓰면 NULL 이 빠져 막히지 않는다(운영 쪽 그림 API 가 쓰던 조건 그대로)
        supabase.from('questions').select('id, work_status, source_db_id').in('id', ids).or('work_status.neq.sorted,work_status.is.null'),
    ]);
    if (listError) throw listError;
    if (privError) throw privError;

    const blocked = new Set<string>();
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
        const { data: questionRows, error: questionError } = await supabase.from('questions').select('id, content_xml').in('id', needXml);
        if (questionError) throw questionError;
        for (const q of questionRows || []) xmlById.set(q.id, q.content_xml || '');
    }
    const keep = Object.entries(byQuestion).flatMap(([id, rows]) => full ? trimQuestionImages(rows, true) : trimPreviewImages(rows, xmlById.get(id) || ''));

    const dataById: Record<string, string> = {};
    const chunks: any[][] = [];
    for (let i = 0; i < keep.length; i += 100) chunks.push(keep.slice(i, i + 100));
    await Promise.all(chunks.map(async chunk => {
        const { data: rows, error } = await supabase.from('question_images').select('id, data').in('id', chunk.map(r => r.id));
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
