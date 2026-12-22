import Header from '@/components/Header';
import { BUNDLE_KEEP_DAYS } from '@/lib/qbPassConfig';
import { createClient } from '@/utils/supabase/server';
import PrintTransformClient from './PrintTransformClient';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getSiteStatsCached } from '@/lib/statsCached';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
    title: '프린트와 비슷한 수학 기출 찾기 | 수학ETF',
    description: '학교에서 받은 수학 프린트를 올리고 문제를 잘라내면, 같은 유형의 기존 기출문항을 찾아 출제 화면에 담을 수 있습니다.',
    keywords: [
        '학교프린트 변형', '수학 변형문제', '수학 변형문제 만들기', '변형문제 사이트',
        '수학 프린트 변형', '내신 변형문제', '수학 유사문제', '변형문제 한글파일',
    ],
    alternates: { canonical: '/print-transform' },
    openGraph: {
        title: '프린트와 비슷한 수학 기출 찾기 | 수학ETF',
        description: '학교 프린트를 올리고 문제를 잘라내면 같은 유형의 기존 기출문항을 찾아 출제 화면에 담을 수 있습니다.',
        url: 'https://mathetf.com/print-transform',
        images: ['/og-image.png'],
    },
};

export default async function PrintTransformPage() {
    let isLoggedIn = false;
    try {
        const sb = createClient();
        const { data: { user } } = await sb.auth.getUser();
        isLoggedIn = !!user;
    } catch { }
    // [2026-09-12] 비로그인 화면이 '회원가입 후 이용할 수 있어요' 한 줄뿐이라
    //   서버가 보내는 본문이 874자였다(/teacher 2,029 · /predict 1,061).
    //   크롤러와 처음 온 사람이 이 기능이 뭔지 알 수 없다. /teacher 와 같은 방식으로 채운다.
    // [12/22] 통계는 비로그인 안내 구역에서만 쓴다 — 회원에게는 세지 않고(전에는 방문마다 조회 약 28개가 끝나야 첫 화면이 나갔다),
    //   비로그인(검색 로봇 포함)에게는 1시간 기억본을 준다. 숫자가 최대 1시간 늦게 바뀐다.
    const { questionCount, schoolCount } = isLoggedIn ? { questionCount: 0, schoolCount: 0 } : await getSiteStatsCached();

    return (
        <div className="rd rd-x rd-tl">
            <Header />
            {/* SEO: 비로그인 화면이 게이트 한 줄뿐이라 크롤러·스크린리더용 정식 H1/설명 제공 */}
            <section className="sr-only">
                <h1>학교 프린트와 비슷한 기존 기출문항 찾기</h1>
                <p>
                    학교에서 받은 수학 프린트(PDF)를 올리고 원하는 문제를 드래그로 잘라내면,
                    AI가 문제의 단원과 유형을 인식해 전국 기출에서 같은 유형의 기존 기출문항을 찾아 드립니다.
                    고른 프린트 변형은 PDF로 받을 수 있습니다. 1회권·시험대비권·강사 이용권으로 받은 프린트 변형은 한글로도 받고, 만든 시각부터 {BUNDLE_KEEP_DAYS}일 동안 마이페이지에서 다시 받습니다.
                    내신 대비로 학교 프린트를 한 번 더 연습하고 싶을 때, 같은 유형의 다른 기출문제로 실전 감각을 키워 보세요.
                </p>
            </section>
            <PrintTransformClient isLoggedIn={isLoggedIn} />
            {!isLoggedIn && (
                <section className="rd-wrap rd-tl-about">
                    <h2 className="rd-x-h2">
                        학교 프린트를 올리면 같은 유형 문제를 찾아 드려요
                    </h2>
                    {(questionCount > 0 || schoolCount > 0) && (
                        <div className="rd-tl-stats">
                            {questionCount > 0 && (
                                <div>
                                    <b>{questionCount.toLocaleString()}</b>
                                    <span>찾아볼 수 있는 기출 문항</span>
                                </div>
                            )}
                            {schoolCount > 0 && (
                                <div>
                                    <b>{schoolCount.toLocaleString()}</b>
                                    <span>기출 보유 학교</span>
                                </div>
                            )}
                        </div>
                    )}
                    <ol className="rd-tl-steps">
                        <li>
                            <p className="rd-tl-step-t">1. 프린트를 올립니다</p>
                            <p>
                                학교에서 받은 수학 프린트나 시험지를 PDF 로 올립니다. 사진을 찍어 PDF 로 만든 것도 됩니다.
                            </p>
                        </li>
                        <li>
                            <p className="rd-tl-step-t">2. 원하는 문제를 잘라냅니다</p>
                            <p>
                                변형문제를 만들고 싶은 문제를 드래그로 감싸면 됩니다. 한 장에서 여러 문제를 골라도 됩니다.
                            </p>
                        </li>
                        <li>
                            <p className="rd-tl-step-t">3. 같은 유형 기출을 받습니다</p>
                            <p>
                                잘라낸 문제의 단원과 유형을 읽어, 전국 학교 기출에서 같은 유형의 문제를 찾아 보여 줍니다.
                                마음에 드는 것을 골라 문제와 해설이 함께 담긴 PDF로 받을 수 있습니다. 무료 체험은 PDF만, 1회권·시험대비권·강사 이용권으로 받은 프린트 변형은 한글도 제공합니다.
                            </p>
                        </li>
                    </ol>
                    <p className="rd-tl-para">
                        학교 프린트는 시험에 그대로 나오지 않습니다. 같은 유형을 한 번 더 풀어 봐야 실전에서 막히지 않습니다.
                        이 기능은 그 한 번을 자동으로 만들어 줍니다. 선생님이라면 숙제나 보충 자료를 만들 때,
                        학생이라면 프린트를 한 번 더 연습할 때 쓰시면 됩니다.
                    </p>
                    <p className="rd-tl-para">
                        문제를 직접 골라 시험지를 만들고 싶다면{' '}
                        <Link href="/question-bank">시험지 출제</Link>,
                        학교와 시험범위만 정하고 싶다면{' '}
                        <Link href="/predict">예상문제 뽑기</Link>를 써 보세요.
                    </p>
                </section>
            )}

        </div>
    );
}
