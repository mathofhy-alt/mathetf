// og:image용 Supabase 스토리지 URL → 자체 도메인 프록시 경로 변환
// (직링크는 스토리지 이그레스 비용 + 소셜 스크레이퍼 안정성에 불리 — /api/og-image가 대신 서빙)

const STORAGE_MARKER = '/storage/v1/object/public/';

/**
 * Supabase 공개 스토리지 URL이면 /api/og-image?path=... 상대경로로 변환.
 * (root layout의 metadataBase가 https://mathetf.com 절대 URL로 풀어줌)
 * 그 외 URL(자체 /og-image.png 등)은 그대로 반환.
 */
export function proxiedOgImage(url: string): string {
    if (!url) return url;
    const i = url.indexOf(STORAGE_MARKER);
    if (i === -1) return url;
    // [12/4] 미리보기 주소 끝의 ?v=…·?r=…(교체 시각·재생성 표시)까지 path 에 넣으면 /api/og-image 가 경로 검사에서 400 을 냈다
    //   (11/15 무렵부터 시험지 상세 약 82%·일부 학교 페이지의 카톡·카페 미리보기 썸네일이 안 나옴). 경로와 꼬리를 나누고,
    //   꼬리는 스크레이퍼가 바뀐 그림을 새로 가져가도록 ver 로만 넘긴다(라우트는 path 만 읽는다).
    const rest = url.slice(i + STORAGE_MARKER.length).split('#')[0];
    const q = rest.indexOf('?');
    const path = q === -1 ? rest : rest.slice(0, q);
    const ver = q === -1 ? '' : rest.slice(q + 1);
    return `/api/og-image?path=${encodeURIComponent(path)}${ver ? `&ver=${encodeURIComponent(ver)}` : ''}`;
}
