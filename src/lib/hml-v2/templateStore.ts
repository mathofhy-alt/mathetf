// [12/25 대표] 학교 양식 한글 파일은 배포 묶음이 아니라 저장소(비공개 통 exam-templates)에서 읽는다.
//   학교가 수백 곳이라 묶음에 넣으면 수십 MB 가 된다. 파일은 C:\selfmade\양식제작\register.py 가 <id>.hml 로 올린다(배포 없이 추가·교체).
//   서버 전용 — 화면 코드에서 부르지 않는다.
import type { SupabaseClient } from '@supabase/supabase-js';

export const TEMPLATE_BUCKET = 'exam-templates';
const TTL_MS = 10 * 60 * 1000;   // 양식을 고쳐 다시 올리면 10분 안에 반영된다
const cache = new Map<string, { xml: string; at: number }>();
const STALE_OK_MS = 60 * 60 * 1000;   // 저장소가 잠깐 안 될 때 조금 전 것을 쓰는 한도 — 지운 양식이 계속 살아 있지 않게
const pending = new Map<string, Promise<string>>();   // 같은 양식을 동시에 두 번 받지 않는다

/** 학교 양식 XML. 못 읽으면 던진다 — 기본 양식으로 몰래 바꿔 만들지 않는다(고른 것과 다른 시험지에 횟수를 쓰게 된다). */
export async function loadSchoolTemplateXml(admin: SupabaseClient, id: string): Promise<string> {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) throw new Error('양식 이름이 올바르지 않습니다.');
    const hit = cache.get(id);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.xml;
    const running = pending.get(id);
    if (running) return running;
    const job = (async () => {
        const { data, error } = await admin.storage.from(TEMPLATE_BUCKET).download(`${id}.hml`);
        if (error || !data) {
            if (hit && Date.now() - hit.at < STALE_OK_MS) return hit.xml;   // 저장소가 잠깐 안 될 때는 조금 전에 받은 것으로
            cache.delete(id);
            throw new Error('고르신 양식 파일을 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
        }
        const xml = await data.text();
        if (!xml.includes('{{CONTENT_HERE}}')) throw new Error('양식 파일이 올바르지 않습니다.');
        cache.set(id, { xml, at: Date.now() });
        return xml;
    })();
    pending.set(id, job);
    try { return await job; } finally { pending.delete(id); }
}
