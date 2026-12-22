import { unstable_cache } from 'next/cache';
import { getSiteStatsOrThrow, type SiteStats } from '@/lib/stats';

/**
 * [12/22] 사이트 통계 1시간 기억본 — 방문마다 다시 세지 않아도 되는 화면용(프린트 변형 비로그인 안내).
 *   getSiteStats 는 문항 수 세기 3번 + 학교 세기를 매번 새로 한다. 프린트 변형 페이지는 force-dynamic 이라 방문(검색 로봇 포함)마다 그 비용을 냈다.
 *   실패하면 던져서 기억하지 않는다(홈의 'home-site-stats-v3' 와 같은 방식) — 0 이 1시간 동안 굳지 않게. 화면에는 예전처럼 0(숫자 칸 숨김)을 준다.
 */
const cached = unstable_cache(async (): Promise<SiteStats> => {
    const s = await getSiteStatsOrThrow();
    if (!s.questionCount) throw new Error('[statsCached] 문항 수 0 — 기억하지 않음');
    return s;
}, ['site-stats-shared-v1'], { revalidate: 3600 });

export async function getSiteStatsCached(): Promise<SiteStats> {
    try {
        return await cached();
    } catch (e) {
        console.error('[getSiteStatsCached]', e);
        return { questionCount: 0, holdingCount: 0, schoolCount: 0, recentCount: 0, topSchools: [] };
    }
}
