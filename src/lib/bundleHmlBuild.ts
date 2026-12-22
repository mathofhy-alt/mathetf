import { createAdminClient } from '@/utils/supabase/server-admin';
import { stripPrivate } from '@/lib/questions/privateDb';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

/**
 * [12/22] 예상·프린트 묶음의 한글 파일 조립 — predict-hml.ts 의 buildPredictHml 과 결과가 같고, 읽는 양만 줄였다.
 *   planBundles.ts 가 이것을 쓴다(새 묶음 생성, 지워진 파일 복원).
 *
 * 바꾼 것 (저장 API 가 10/6 에 고친 것과 같은 규칙 — src/app/api/pro/exam/save/route.ts):
 *   ① 캡쳐 그림을 받지 않는다. 전에는 문항당 2장(문제·해설 캡쳐)을 저장소 주소에서 한 장씩 차례로, 제한 시간 없이 받았다(30문항 = 60장).
 *      그런데 조립기는 캡쳐를 파일에 넣지 않는다(generator.ts 「캡쳐는 파일에 넣지 않는다」).
 *        · 해설 캡쳐(_S_)는 어디에도 안 쓰인다 → 버린다
 *        · 문제 캡쳐(_Q_)는 실측 줄 수(layout_lines)가 없는 문항의 줄 높이 추정에만 쓰인다 → 그 문항 것만 받는다
 *   ② 주소로 된 그림은 동시에 6장까지, 한 장에 10초까지만 기다린다. 못 받으면 전처럼 그대로 넘긴다(조립기가 기본 줄 수를 쓴다).
 *   ③ 문항은 조립기·권한 거르기가 읽는 열만 읽는다 — select * 는 임베딩 2개(문항당 약 38KB)까지 실어 왔다.
 *      generator.ts 는 id·content_xml·layout_lines, stripPrivate 는 work_status·source_db_id, 이 파일은 fragment_xml 을 읽는다.
 *      ⚠ 조립기가 새 열을 읽게 되면 QUESTION_COLS 에도 넣을 것.
 *   ④ 문항과 그림을 동시에 읽는다(같은 id 목록). 권한에서 걸러진 문항의 그림은 아래에서 쓰이지 않는다.
 * 권한 규칙(sorted·private 만, 전용 교재는 stripPrivate)·문항 순서·양식·제목 처리는 그대로다.
 */
const QUESTION_COLS = 'id,content_xml,fragment_xml,work_status,source_db_id,layout_lines';

async function runLimited<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) await work(items[next++]);
    }));
}

export async function buildBundleHml(ids: string[], title: string): Promise<string> {
    const admin = createAdminClient();
    // [10/8] 전용 개인DB(시중교재, private)·대기(pending) 문항은 id 만 알면 통째로 받아 갈 수 있었다 — predict/content 와 같은 규칙으로 거른다
    const [{ data: rawQ, error }, { data: imgRows }] = await Promise.all([
        admin.from('questions').select(QUESTION_COLS).in('id', ids).in('work_status', ['sorted', 'private']),
        ids.length ? admin.from('question_images').select('*').in('question_id', ids) : Promise.resolve({ data: [] as any[] }),
    ]);
    if (error) throw new Error('문항 조회 실패: ' + error.message);
    const qData = await stripPrivate((rawQ || []) as any[]);
    const okIds = new Set(qData.map((q: any) => q.id));
    ids = ids.filter(id => okIds.has(id));   // 순서는 요청 순서 그대로

    const measured = new Set(qData.filter((q: any) => typeof q.layout_lines === 'number' && q.layout_lines > 0).map((q: any) => q.id));
    const imgData = ((imgRows || []) as any[]).filter((img: any) => {
        if (!okIds.has(img.question_id)) return false;
        const bin = img.original_bin_id || '';
        if (/^(MANUAL|AUTO)_S_/.test(bin)) return false;
        if (/^(MANUAL|AUTO)_Q_/.test(bin)) return !measured.has(img.question_id);
        return true;
    });

    await runLimited(imgData, 6, async (img: any) => {
        try {
            let buffer: Buffer | null = null;
            if (img.data && (img.data.startsWith('http://') || img.data.startsWith('https://'))) {
                const res = await fetch(img.data, { signal: AbortSignal.timeout(10000) });
                if (res.ok) buffer = Buffer.from(await res.arrayBuffer());
            } else if (img.data && typeof img.data === 'string') {
                buffer = Buffer.from(img.data, 'base64');
                const head = buffer.subarray(0, 2).toString('hex');
                const isRaster = head === '8950' || head === 'ffd8' || head === '5249' || buffer.subarray(0, 2).toString('ascii') === 'BM';
                const isSvg = buffer.subarray(0, 5).toString('ascii').toLowerCase().startsWith('<svg') || buffer.subarray(0, 2).toString('ascii') === '<s';
                if (!isRaster && !isSvg) {
                    try { buffer = zlib.inflateRawSync(buffer); } catch { try { buffer = zlib.inflateSync(buffer); } catch { } }
                }
            }
            if (buffer) { img.data = buffer.toString('base64'); img.size_bytes = buffer.length; }
        } catch { }
    });
    // 그림 순서는 읽어 온 순서 그대로(동시에 받아도 묶는 순서는 바뀌지 않는다)
    const byQ = new Map<string, any[]>();
    for (const img of imgData) {
        if (!byQ.has(img.question_id)) byQ.set(img.question_id, []);
        byQ.get(img.question_id)!.push(img);
    }

    const qMap = new Map((qData || []).map((q: any) => [q.id, q]));
    const questions = ids.map((id) => qMap.get(id)).filter(Boolean) as any[];
    questions.forEach((q, idx) => {
        if (!q.content_xml || q.content_xml.trim().length === 0) {
            q.content_xml = q.fragment_xml || `<P ParaShape="0" Style="0"><TEXT CharShape="0"></TEXT></P>`;
        }
        q.question_number = idx + 1;
        q.images = byQ.get(q.id) || [];
    });
    if (questions.length === 0) throw new Error('문항이 없습니다.');

    let templatePath = path.join(process.cwd(), '수학ETF양식.hml');
    if (!fs.existsSync(templatePath)) templatePath = path.join(process.cwd(), '재조립양식.hml');
    if (!fs.existsSync(templatePath)) templatePath = path.join(process.cwd(), 'template.hml');
    if (!fs.existsSync(templatePath)) throw new Error('템플릿 파일이 없습니다.');
    const templateXml = fs.readFileSync(templatePath, 'utf-8');

    const { generateHmlFromTemplate } = await import('@/lib/hml-v2/generator');
    const titleStr = title.replace(/[\\/<>:"|?*]/g, '_').trim() || '예상문제';
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '.');
    const result = await generateHmlFromTemplate(templateXml, questions.map((q) => ({ question: q, images: q.images || [] })), {
        title: titleStr, date: dateStr, questionsPerColumn: 2,
    });
    if (!result) throw new Error('HML 생성 실패');
    return result.hmlContent;
}
