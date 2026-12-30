import { createAdminClient } from '@/utils/supabase/server-admin';

/**
 * 사이트 규모 통계 (기출 문항 수 · 기출 보유 학교 수).
 *
 * ⚠ PostgREST 는 한 요청에 최대 1,000행만 준다. `.limit(5000)` 을 써도 1,000행에서 잘린다.
 *   그걸 모르고 "받아온 행에서 학교를 세는" 코드가 두 군데 있었고, 실제와 크게 어긋났다(2026-08-29 발견).
 *     /api/questions/facets : questions 14,394행 중 1,000행만 보고 → **학교 8개**로 표시 (실제 121)
 *     /teacher              : exam_materials 1,565행 중 1,000행만 보고 → 학교 120개 (실제 121)
 *   시험지 출제 도구 첫 화면이 "학교 기출 8" 이라고 띄우고 있었다. 강사를 설득해야 할 자리다.
 *   → 세는 일은 전부 여기로 모으고, 반드시 range 로 끝까지 훑는다.
 *
 * 학교 수는 questions 가 아니라 exam_materials 를 센다. 행이 1/9 수준(1,565 vs 14,394)이라
 * 요청이 2번이면 끝나고, '기출 보유 학교' 라는 표현에도 그쪽이 맞다.
 */

// 학교가 아니라 시험 종류. '기출 보유 학교' 수에 넣으면 안 된다.
// [2026-09-14] 학교 페이지·과목 허브도 같은 목록을 써야 한다. /school/전국연합 같은 가짜 학교 페이지가
//   색인 가능 상태로 살아 있었다(410KB). export 해서 한 곳에서 관리한다.
export const NOT_A_SCHOOL = new Set(['경찰대학교', '사관학교', '전국연합', '평가원', '수능', '육군사관학교', '해군사관학교', '공군사관학교', '국군간호사관학교', 'DELETED']);

const PAGE = 1000;

// holdingCount·recentCount: 홈·강사 안내 숫자 칸(10/7). 시중교재(회원 전용, work_status='private')까지 '보유'로 센다(사용자 결정).
//   recentCount 는 created_at 기준 7일 — 교체 재등록은 id·created_at 유지라 여기엔 안 잡힌다. 화면 숫자엔 replaced-recent.ts 가 교체분을 더한다(12/30).
//   questionCount 는 그대로 공개(sorted)만 — 검색 화면 등 '지금 찾을 수 있는 문항' 자리에 쓴다.
export type SiteStats = { questionCount: number; holdingCount: number; schoolCount: number; recentCount: number; topSchools: string[] };

// [12/22] 실패하면 던지는 판 — 1시간 기억본(src/lib/statsCached.ts)이 0 을 담아 두지 않게 한다. getSiteStats 는 예전처럼 실패 시 0 을 준다.
export async function getSiteStatsOrThrow(): Promise<SiteStats> {
    const supabase = createAdminClient();

    // [10/12] 세기 실패를 0 으로 넘기면 안 된다 — 공개 문항 수 조회가 한 번 실패(시간 초과 추정)해 0 이 되고,
    //   홈 '보유 문항 수' 가 교재 문항 6,571 만 1시간 동안 떴다(실제 64,596 + 6,571). 두 번 더 해 보고,
    //   그래도 안 되면 정확한 수 대신 통계 추정치(planned)를 쓴다.
    const countOf = async (build: (q: any) => any): Promise<number> => {
        for (let i = 0; i < 3; i++) {
            const { count, error } = await build(supabase.from('questions').select('id', { count: 'exact', head: true }));
            if (!error && count != null) return count;
            await new Promise(r => setTimeout(r, 500 * (i + 1)));
        }
        const { count, error } = await build(supabase.from('questions').select('id', { count: 'planned', head: true }));
        if (error || count == null) throw new Error('문항 수를 세지 못했습니다');
        return count;
    };

    // 학교별 자료 수. 넣는 순서 = id 순으로 읽을 때 학교가 처음 나오는 순서(개수가 같은 학교끼리의 상위 12개 순서가 여기서 정해진다).
    const schoolCounts = async (): Promise<Record<string, number>> => {
        const bySchool: Record<string, number> = {};
        // [12/22] exam_materials 가 약 2.4만 행으로 늘어 1,000행씩 25번을 차례로 읽고 있었다(아래 주석의 「2번」은 1,565행이던 때 숫자).
        //   DB 함수 site_school_counts(supabase/migrations/20261222_print-predict_site_school_counts.sql)가 있으면 한 번에 받는다.
        //   함수가 아직 없거나(PGRST202·42883) 실패하면 아래 옛 방식으로 센다. 기준·순서는 같다.
        try {
            const { data, error } = await supabase.rpc('site_school_counts');
            if (!error && Array.isArray(data) && data.length) {
                for (const row of data as any[]) {
                    const school = Array.isArray(row) ? row[0] : null, n = Array.isArray(row) ? Number(row[1]) : 0;
                    if (school && n > 0 && !NOT_A_SCHOOL.has(school)) bySchool[school] = n;
                }
                return bySchool;
            }
        } catch { /* 옛 방식으로 */ }
        // range 로 끝까지.
        // [12/22] 세는 것은 '해설'·'개인DB' 뿐이라 그 둘만 읽는다(원본제보 약 4,500행은 받아서 버리고 있었다). 세는 결과는 같다.
        for (let from = 0; true; from += PAGE) {
            const { data, error } = await supabase
                .from('exam_materials')
                .select('school, content_type').order('id')
                .neq('school', 'DELETED')
                .in('content_type', ['해설', '개인DB'])
                .range(from, from + PAGE - 1);
            if (error) throw error;
            const rows = data || [];
            for (const m of rows as any[]) {
                // [2026-09-14 전수조사] /schools 는 163, 여기는 166 — 차이 3은 원본제보만 있는 학교(포천·백마·가재울).
                //   해설도 개인DB도 없는 학교는 '기출 보유 학교'가 아니다. /schools 와 같은 기준으로 센다.
                if (m.school && !NOT_A_SCHOOL.has(m.school) && (m.content_type === '해설' || m.content_type === '개인DB')) {
                    bySchool[m.school] = (bySchool[m.school] || 0) + 1;
                }
            }
            if (rows.length < PAGE) break;
        }
        return bySchool;
    };

    // [12/22] 세기 3개와 학교 세기를 동시에 — 서로 기다릴 이유가 없는데 차례로 하고 있었다
    const [count, privateCount, recent, bySchool] = await Promise.all([
        countOf(q => q.eq('work_status', 'sorted')),
        countOf(q => q.eq('work_status', 'private')),
        countOf(q => q.in('work_status', ['sorted', 'private']).gte('created_at', new Date(Date.now() - 7 * 864e5).toISOString())),
        schoolCounts(),
    ]);

    return {
        questionCount: count ?? 0,
        holdingCount: (count ?? 0) + (privateCount ?? 0),
        recentCount: recent ?? 0,
        schoolCount: Object.keys(bySchool).length,
        topSchools: Object.entries(bySchool)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12)
            .map(([s]) => s),
    };
}

export async function getSiteStats(): Promise<SiteStats> {
    const empty: SiteStats = { questionCount: 0, holdingCount: 0, schoolCount: 0, recentCount: 0, topSchools: [] };
    try {
        return await getSiteStatsOrThrow();
    } catch (e) {
        console.error('[getSiteStats]', e);
        return empty;
    }
}
