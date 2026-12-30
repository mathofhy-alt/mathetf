import { getHomeExams } from '@/lib/home-catalog';
import { unpackHomeRow } from '@/lib/data';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { unstable_cache } from 'next/cache';

// [12/30 대표] '최근 7일간 업로드된 문항 수' 에 교체한 문항도 센다.
//   교체는 문항 id·created_at 을 그대로 두므로 questions 만 봐서는 알 수 없다.
//   교체일은 시험지 미리보기 주소의 ?v= (홈 목록의 replaced_at, home-catalog.ts) — '이번 주 새로 올라온 학교 기출' 과 같은 기준.
//   최근 7일 안에 만들어진 문항은 원래 숫자에 이미 들어 있으니, 그보다 먼저 만들어진 문항만 더한다(두 번 세지 않게).
//   실패하면 0 — 숫자 칸 전체를 깨뜨리지 않는다.
async function countNow(): Promise<number> {
    const now = new Date();
    {
        const cutMs = now.getTime() - 7 * 864e5;
        const cutDay = new Date(cutMs + 9 * 3600 * 1000).toISOString().slice(0, 10);   // 한국 날짜
        const rows = (await getHomeExams()).map(unpackHomeRow);
        const keyOf = (r: any) => `${r.region || ''}|${r.district || ''}|${r.school}|${r.exam_year}|${r.grade}|${r.semester}|${r.exam_type}|${r.subject}`;
        const replaced = new Set<string>();
        for (const r of rows) {
            if (r.content_type !== '원본제보' && typeof r.replaced_at === 'string' && r.replaced_at >= cutDay) replaced.add(keyOf(r));
        }
        if (!replaced.size) return 0;
        const dbIds = rows.filter(r => r.file_type === 'DB' && replaced.has(keyOf(r))).map(r => r.id);
        if (!dbIds.length) return 0;

        const supabase = createAdminClient();
        const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
        const sources = new Set<string>();
        for (const ids of chunk(dbIds, 100)) {
            const { data, error } = await supabase.from('exam_materials').select('source_db_id').in('id', ids);
            if (error) throw error;
            for (const m of data || []) if (m.source_db_id) sources.add(m.source_db_id);
        }
        const cutIso = new Date(cutMs).toISOString();
        // source_db_id 는 한글이라 주소가 길어진다 — 20개씩 나눠 센다
        const counts = await Promise.all(chunk([...sources], 20).map(async (ids) => {
            const { count, error } = await supabase.from('questions').select('id', { count: 'exact', head: true })
                .in('source_db_id', ids).in('work_status', ['sorted', 'private']).lt('created_at', cutIso);
            if (error) throw error;
            return count ?? 0;
        }));
        return counts.reduce((a, b) => a + b, 0);
    }
}

// 1시간 기억 — 홈 목록(약 2.4만 행)을 다시 읽는 일이라 강사 안내 페이지(10분마다 다시 굽기)가 매번 하지 않게 한다.
//   실패는 던져서 기억하지 않고, 여기서 0 으로 바꾼다.
const cached = unstable_cache(countNow, ['replaced-recent-questions-v1'], { revalidate: 3600 });

export async function countReplacedRecentQuestions(): Promise<number> {
    try {
        return await cached();
    } catch (e) {
        console.error('[countReplacedRecentQuestions]', e);
        return 0;
    }
}
