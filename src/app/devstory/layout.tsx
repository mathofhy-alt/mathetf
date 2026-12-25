import type { Metadata } from 'next';

// Dev Story: 자체 title/description/OG/canonical (없으면 홈 메타 상속 → 홈 중복으로 보임)
export const metadata: Metadata = {
    title: 'Dev Story | 수학ETF',
    description: '수학ETF에 새로 생긴 기능과 사용법을 개발자가 직접 적습니다.',
    alternates: { canonical: '/devstory' },
    openGraph: {
        title: 'Dev Story | 수학ETF',
        description: '수학ETF에 새로 생긴 기능과 사용법을 개발자가 직접 적습니다.',
        url: 'https://mathetf.com/devstory',
        siteName: '수학ETF',
        type: 'website',
        images: ['/og-image.png'],
    },
};

export default function DevStoryLayout({ children }: { children: React.ReactNode }) {
    return children;
}
