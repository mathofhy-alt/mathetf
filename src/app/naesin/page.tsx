import type { Metadata } from 'next';
import HomeClient from '../HomeClient';
import { loadHomePageData } from '@/lib/home-page-data';

// [12/29 대표] 내신기출 — 학교 시험지를 찾아 내려받는 화면. 예전엔 홈(/) 아래쪽에 붙어 있었다.
//   홈은 소개만 남기고, 상단 메뉴 「기출문제 › 내신기출」이 여기로 온다.
export const revalidate = 3600;

export const metadata: Metadata = {
    title: '전국 고등학교 수학 내신기출 | 수학ETF',
    description: '전국 고등학교 수학 중간·기말고사 기출 시험지를 학교·학년·과목으로 찾아보세요. 문제 PDF는 회원 무료, 해설이 들어간 PDF와 한글 파일은 따로 받을 수 있습니다.',
    alternates: { canonical: '/naesin' },
};

export default async function NaesinPage() {
    const d = await loadHomePageData();
    return (
        <HomeClient
            view="catalog"
            initialExamData={d.examData.slice(0, 120)}
            initialExamCount={d.initialExamCount}
            thisWeekUploads={d.thisWeekUploads}
            siteStats={d.siteStats}
            initialSchoolsRaw={d.schools}
        />
    );
}
