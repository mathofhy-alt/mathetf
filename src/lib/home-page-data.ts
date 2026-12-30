import { getHomeExams } from '@/lib/home-catalog';
import { unpackHomeRow } from '@/lib/data';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { unstable_cache } from 'next/cache';
import { countThisWeekUploads } from '@/lib/home-weekly-uploads';
import { getSiteStats } from '@/lib/stats';
import { countReplacedRecentQuestions } from '@/lib/replaced-recent';

// [12/29 대표] 홈(/)과 내신기출(/naesin)을 나누면서 두 페이지가 같이 쓰는 자료 읽기를 여기로 옮겼다.

// 홈 첫 화면 숫자(문항 수·학교 수) — 1시간 캐시, /teacher 와 같은 기준
//   [10/12] 0 이 나오면(조회 실패) 캐시에 넣지 않는다 — 던지면 unstable_cache 는 저장하지 않고 ISR 은 직전 화면을 그대로 둔다
const getCachedStats = unstable_cache(async () => {
    const [s, replacedRecent] = await Promise.all([getSiteStats(), countReplacedRecentQuestions()]);
    if (!s.questionCount) throw new Error('[home] 문항 수 0 — 캐시하지 않음');
    // [12/30 대표] 최근 7일 숫자에 교체한 문항도 더한다(replaced-recent.ts)
    return { questionCount: s.holdingCount, schoolCount: s.schoolCount, recentCount: s.recentCount + replacedRecent };
}, ['home-site-stats-v4'], { revalidate: 3600 });

// Schools data cached for 1 hour (rarely changes)
const getCachedSchools = unstable_cache(
    async () => {
        const supabase = createAdminClient();
        let allSchoolData: any[] = [];
        let from = 0;
        while (true) {
            const { data, error } = await supabase
                .from('schools')
                .select('region, district, name')
                .range(from, from + 999);
            if (error || !data || data.length === 0) break;
            allSchoolData = [...allSchoolData, ...data];
            if (data.length < 1000) break;
            from += 1000;
        }
        return allSchoolData;
    },
    ['schools-data'],
    { revalidate: 3600 }
);

export async function loadHomePageData() {
    const [examData, schoolsRaw, siteStats] = await Promise.all([
        getHomeExams(),
        getCachedSchools(),
        getCachedStats().catch(() => ({ questionCount: 0, schoolCount: 0, recentCount: 0 })),   // 실패하면 숫자 칸을 숨긴다(틀린 숫자보다 낫다)
    ]);
    const initialExamCount = new Set(examData.map(unpackHomeRow)
        .filter(row => row.content_type !== '원본제보')
        .map(row => `${row.region || ''}-${row.district || ''}-${row.school}-${row.exam_year || new Date().getFullYear()}-${row.grade}-${row.semester}-${row.exam_type}-${row.subject || 'Unknown'}`)).size;
    const withExams = new Set(examData.map(row => unpackHomeRow(row).school));
    return {
        examData, initialExamCount, siteStats,
        thisWeekUploads: countThisWeekUploads(examData),
        schools: schoolsRaw.filter(s => withExams.has(s.name)),
    };
}
