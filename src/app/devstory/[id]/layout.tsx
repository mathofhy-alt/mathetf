import type { Metadata } from 'next';

// 글마다 제 주소를 대표 주소로 — 없으면 목록(/devstory)의 canonical 을 물려받아 글 전부가 목록의 중복으로 보인다
export async function generateMetadata({ params }: { params: { id: string } }): Promise<Metadata> {
    const { id } = params;
    return { alternates: { canonical: `/devstory/${id}` }, openGraph: { url: `https://mathetf.com/devstory/${id}` } };
}

export default function DevStoryPostLayout({ children }: { children: React.ReactNode }) {
    return children;
}
