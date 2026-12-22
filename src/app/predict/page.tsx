import { createAdminClient } from '@/utils/supabase/server-admin';
import Header from '@/components/Header';
import PredictClient from './PredictClient';
import type { Metadata } from 'next';

export const revalidate = 3600;

export const metadata: Metadata = {
    title: '예상문제 뽑아보기 — 우리 학교 중간·기말 예상문제 | 수학ETF',   // [2026-09-14] '기말' 고정이라 중간 시즌 검색을 놓쳤다
    description: '학교와 시험범위를 고르면 전국 기출 DB에서 조건과 유형이 맞는 실제 기출을 모아 예상문제 세트를 만들어 드립니다. 고른 문항을 출제 화면에 담아 시험지로 만듭니다.',
    alternates: { canonical: '/predict' },
    openGraph: {
        title: '예상문제 뽑아보기 | 수학ETF',
        description: '학교+시험범위 선택 → 같은 유형 실제 기출로 예상문제 세트 자동 생성.',
        url: 'https://mathetf.com/predict',
        siteName: '수학ETF',
        type: 'website',
        images: ['/og-image.png'],
    },
};

export default async function PredictPage() {
    // 문항 데이터가 있는 학교(=예상문제 잘 나오는 학교) 목록
    let richSchools: string[] = [];
    // [12/22] 빌드 때는 예전처럼 실패해도 넘어간다(배포가 DB 한 번 삐끗한 것으로 깨지지 않게).
    //   운영 중 재생성(1시간마다)에서 실패하면 던진다 — 던지면 Next 가 직전 화면을 그대로 두고 다음 방문 때 다시 만든다.
    //   전에는 중간에 한 번 실패하면 앞부분 학교만 담긴 목록(또는 빈 목록)이 1시간 동안 굳어 자동완성에서 학교가 빠졌다.
    const building = process.env.NEXT_PHASE === 'phase-production-build';
    try {
        const admin = createAdminClient();
        const set = new Set<string>();
        // [12/22] DB 함수 predict_school_list(supabase/migrations/20261222_print-predict_predict_helpers.sql)가 있으면 한 번에 받는다.
        //   전에는 공개 문항 약 15만 행의 school 열을 1,000행씩 약 150번 차례로 읽었다. 함수가 아직 없거나 실패하면 아래 옛 방식 그대로.
        const { data: listed, error: listError } = await admin.rpc('predict_school_list');
        if (!listError && Array.isArray(listed) && listed.length) {
            for (const s of listed as any[]) if (s && typeof s === 'string') set.add(s);
        } else {
            let from = 0;
            while (true) {
                const { data, error } = await admin.from('questions').select('school').eq('work_status', 'sorted').range(from, from + 999);
                if (error && !building) throw error;
                if (error || !data || data.length === 0) break;
                data.forEach((r: any) => { if (r.school) set.add(r.school); });
                if (data.length < 1000) break;
                from += 1000;
            }
        }
        richSchools = Array.from(set).sort((a, b) => a.localeCompare(b, 'ko'));
    } catch (e) {
        if (!building) throw e;
        richSchools = [];
    }

    // [PERF] 로그인 여부는 PredictClient가 클라이언트에서 확인 — 쿠키를 읽지 않아야 revalidate(ISR)가 실제로 동작
    return (
        <div className="rd rd-x rd-tl">
            <Header />
            <PredictClient richSchools={richSchools} />
        </div>
    );
}
