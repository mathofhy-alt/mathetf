import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Header from '@/components/Header';
import BookletFinder from '@/components/BookletFinder';
import { bookletEnabled } from '@/lib/booklet/config';

// [12/19 대표] 「내신기출 > 우리 학교 유형 문제집」 — 시험지 상세까지 들어가지 않고 학교 이름으로 바로 만든다.
export const metadata: Metadata = {
    title: '우리 학교 유형 문제집 | 수학ETF',
    description: '우리 학교가 최근 4년 동안 낸 수학 기출문제를 단원·유형별로 묶은 PDF 문제집. 학교 이름을 찾고 시험 범위 단원만 골라 만듭니다.',
    alternates: { canonical: '/booklet' },
};

export default function BookletPage() {
    if (!bookletEnabled()) notFound();
    return <div className="rd rd-x rd-bkf">
        <Header />
        <section className="rd-wrap rd-x-top rd-bkf-top">
            <p className="rd-bkf-eyebrow">학생용 · 내신 대비</p>
            <h1 className="rd-bkf-h1">우리 학교 유형 문제집</h1>
            <p className="rd-bkf-lead">우리 학교가 최근 4년 동안 낸 문제를 단원·유형별로 묶은 PDF입니다.<br />시험 범위 단원만 골라 만들 수 있고, 빠른 정답과 해설이 들어 있습니다.</p>
            <BookletFinder />
            <ol className="rd-bkf-steps">
                <li><b>1</b><span>학교를 찾고 과목을 고릅니다</span></li>
                <li><b>2</b><span>시험 범위 단원을 고릅니다</span></li>
                <li><b>3</b><span>미리보기를 확인하고 결제하면 바로 PDF로 받습니다</span></li>
            </ol>
            <p className="rd-bkf-note">시험지 한 회분과 꼭 닮은 문제만 풀고 싶다면, 그 시험지 페이지의 「비슷한 기출문제 한 회분」을 이용해 보세요.</p>
        </section>
    </div>;
}
