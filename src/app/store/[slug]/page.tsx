import type { Metadata } from 'next';
import Link from 'next/link';
import Image from 'next/image';
import { notFound } from 'next/navigation';
import BookCover from '@/components/store/BookCover';
import BookCheckout from '@/components/store/BookCheckout';
import BookExamples from '@/components/store/BookExamples';
import BookPreface from '@/components/store/BookPreface';

// 구성 칩은 이 순서로(jsonb 는 키 순서를 지키지 않는다)
const CHIP_ORDER = ['원본', '변형', '구성', '분량'];
const chipRank = (k: string) => { const i = CHIP_ORDER.indexOf(k); return i < 0 ? 99 : i; };
import { storeBookBySlug, storeViewer, purchasedBookIds, withStoreImages } from '@/lib/store/server';
import { createClient } from '@/utils/supabase/server';
import { BOOKLET_SERIES } from '@/lib/booklet/config';

// [11/25] 책마다 제목·설명·canonical — 예전엔 7쪽(/store + 책 6권)이 모두 「서점 | 수학ETF」 한 제목에 canonical 이 없어
//   구글봇에 열면 같은 제목 문서 7개가 되고, ?ref= 같은 쿼리 주소가 하나로 합쳐지지 않았다. robots 는 레이아웃 값을 따른다.
export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
    let book: Awaited<ReturnType<typeof storeBookBySlug>> = null;
    try { book = await storeBookBySlug(params.slug, false, []); } catch { book = null; }
    if (!book) return {};
    const summary = (book.subtitle || book.description || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return {
        title: `${book.title} | 수학ETF 서점`,
        description: summary || '수학ETF가 직접 만든 변형 문제집.',
        alternates: { canonical: `/store/${encodeURIComponent(params.slug)}` },
        // [12/14] 학교별 유형 문제집은 학교·단원 조합마다 생기는 책이라 검색에 싣지 않는다.
        ...(book.series === BOOKLET_SERIES ? { robots: { index: false, follow: false } } : {}),
    };
}

export default async function BookPage({ params }: { params: { slug: string } }) {
    const viewer = await storeViewer();
    if (!viewer.allowed) notFound();
    const paid = await purchasedBookIds(viewer.user?.id);
    const raw = await storeBookBySlug(params.slug, viewer.admin, paid);
    if (!raw) notFound();
    // No automatic question previews; even uploaded samples are omitted for guests.
    const book = withStoreImages({ ...raw, sample_paths: viewer.user ? raw.sample_paths : [] });
    const booklet = book.series === BOOKLET_SERIES;
    const { data: profile } = viewer.user ? await createClient().from('profiles').select('earned_points').eq('id', viewer.user.id).maybeSingle() : { data: null };
    return <>
        <div className="store-wrap store-breadcrumb"><Link href="/store">서점</Link><span>/</span><span>{book.title}</span></div>
        <section className="store-detail-hero"><div className="store-wrap store-detail-grid">
            <BookCover book={book} />
            <div className="store-detail-heading"><p className="store-eyebrow">{book.series || '수학ETF 변형 문제집'}</p><h1>{book.title}</h1>{book.subtitle && <p className="store-subtitle">{book.subtitle}</p>}
                <div className="store-chips">{Object.entries(book.contents).sort((a, b) => chipRank(a[0]) - chipRank(b[0])).map(([key, value]) => <span className="store-chip" key={key}>{key} {value}</span>)}</div>
                <dl className="store-target"><dt>대상 학년</dt><dd>{book.grade || '등록 준비 중'}</dd>{!booklet && <><dt>과목</dt><dd>{book.subject || '등록 준비 중'}</dd></>}</dl>
            </div>
            <BookCheckout book={book} bought={paid.includes(book.id)} userId={viewer.user?.id} points={profile?.earned_points ?? 0} />
        </div></section>
        <div className="store-reading">
            {/* [11/17 대표] 소개 글은 위 칸에서 빼고 아래에서 읽기 좋게 — 방식 설명 바로 밑에 원본 ↔ 변형 예시 */}
            {(book.description || book.examples.length > 0) && <section className="store-intro"><p className="store-eyebrow">책 소개</p><h2>이 책을 펴는 학생에게</h2>
                <BookPreface text={book.description}>{book.examples.length > 0 && <BookExamples examples={book.examples} />}</BookPreface></section>}
            <section><p className="store-eyebrow">책의 구성</p><h2>이렇게 구성되어 있어요</h2><p className="store-preline">{book.contents_description || (booklet ? '책 표지와 차례 뒤에 단원마다 단원 표지, 유형 익히기, 연습문제가 차례로 나오고, 빠른 정답과 정답과 해설은 책 맨 뒤에 모았습니다.' : '자세한 구성 안내를 준비하고 있습니다.')}</p></section>
            {book.sample_paths.length > 0 && <section><h2>책 미리보기</h2><div className="store-samples">{book.sample_paths.map((url, i) => <Image key={url} src={url} alt={`${book.title} 관리자가 등록한 미리보기 ${i + 1}`} width={1200} height={1600} unoptimized />)}</div></section>}
            {book.pdf ? <section><p className="store-eyebrow">구입 후 이용 방법</p><h2>결제하면 바로 PDF로</h2><ol className="store-steps"><li><b>01</b><h3>결제</h3><p>카드 또는 보유 포인트로 결제합니다. 포인트로 전액 결제할 수 있습니다.</p></li><li><b>02</b><h3>PDF 받기</h3><p>결제가 끝나면 이 페이지와 마이페이지 구매 내역에서 PDF를 받습니다.</p></li><li><b>03</b><h3>인쇄해서 풀기</h3><p>{booklet ? '유형 익히기부터 풀고, 빠른 정답으로 채점한 뒤 틀린 문제만 해설을 보세요.' : '원본을 먼저 풀고 DAY 1부터 하루 한 묶음씩 풀어 보세요.'}</p></li></ol></section> :
            <section><p className="store-eyebrow">구입 후 이용 방법</p><h2>책에서 나만의 시험지까지</h2><ol className="store-steps"><li><b>01</b><h3>내 개인DB에 추가</h3><p>결제가 완료되면 구매한 회원의 출제 자료 목록에 책이 나타납니다.</p></li><li><b>02</b><h3>필요한 범위 선택</h3><p>시험지 만들기에서 개인DB를 열고 책과 단원을 선택합니다.</p></li><li><b>03</b><h3>시험지 만들기</h3><p>구매한 책의 문항을 골라 시험지를 구성합니다.</p></li></ol></section>}
            <section className="store-notes"><h2>이용 안내</h2>{book.pdf ? <><p>실물 배송 없이 PDF 파일로 제공되는 디지털 문제집입니다. 구매한 책은 마이페이지 구매 내역에서 기간 제한 없이 다시 받을 수 있습니다.</p><p>구매한 회원 본인의 학습용으로만 이용해 주세요. 파일의 복제·공유·재판매는 금지됩니다.</p></> : <><p>실물 배송 없이 개인DB로 제공되는 디지털 문제집입니다. 구매한 책은 마이페이지의 개인DB 구매 내역에서도 확인할 수 있습니다.</p><p>책 구매와 시험지 만들기 이용권은 별도입니다. 시험지 제작은 사이트의 기존 이용 정책을 따릅니다.</p></>}{book.usage_notes && <p className="store-preline">{book.usage_notes}</p>}<p>이용약관과 취소·환불정책은 페이지 아래 안내에서 확인해 주세요.</p></section>
        </div>
    </>;
}
