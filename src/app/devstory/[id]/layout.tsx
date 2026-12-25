import type { Metadata } from 'next';

// 글마다 제 주소를 대표 주소로 — 없으면 목록(/devstory)의 canonical 을 물려받아 글 전부가 목록의 중복으로 보인다
export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
    const { id } = params;
    // openGraph 는 상위 것과 합쳐지지 않고 통째로 바뀐다 — 그림·사이트 이름까지 다시 적는다(빠지면 카페·카톡 미리보기 그림이 사라진다)
    return {
        alternates: { canonical: `/devstory/${id}` },
        openGraph: { title: 'Dev Story | 수학ETF', description: '수학ETF에 새로 생긴 기능과 사용법을 개발자가 직접 적습니다.', url: `https://mathetf.com/devstory/${id}`, siteName: '수학ETF', type: 'article', images: ['/og-image.png'] },
    };
}

export default function DevStoryPostLayout({ children }: { children: React.ReactNode }) {
    return children;
}
