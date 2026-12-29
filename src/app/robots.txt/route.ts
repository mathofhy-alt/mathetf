import { getLongIndex } from '@/lib/exam-long';

// [2026-10-22] 정적 public/robots.txt → 생성 라우트.
// 대표 결정: 구글봇은 장문 분석글이 붙은 시험지(+홈·모의고사·분석 보고서)에만 들어오게 한다.
//   크롤 양은 정해져 있는데, 다 열어 두면 분석글 없는 페이지를 돌다 나간다(10/22 서치콘솔: sitemap 을 9/25 이후 안 읽음,
//   시험지 상당수가 "구글이 모르는 URL").
//   ⚠ Googlebot 전용 블록이 있으면 구글은 '*' 블록을 무시한다 — 막을 것은 Disallow: / 하나로 다 덮인다.
//   ⚠ 네이버(Yeti)·다른 봇 규칙은 전과 같다(주 유입원).
//   분석글 목록은 저장소 색인(exam-analysis/_index.json)에서 읽는다 — 새 분석글이 올라가면 1시간 안에 배포 없이 반영.
//
// [2026-11-25] 대표 지시(코덱스 진단): 학교 페이지와 사이트맵에 올린 공개 안내 페이지를 구글봇에 연다.
//   11/16 서치콘솔: 분석글 사이트맵 4,222개 중 3,825개가 '발견됨-색인 미생성'(본문을 아직 안 가져감), 색인 41개.
//   막혀 있던 것: 개별 학교 /school/… 779개(sitemap.xml 747 + sitemap-neis.xml 32) — 시험지로 가는 내부 링크
//   (동탄고 한 곳에 <a href="/exam/…"> 47개)를 구글이 읽지 못했다. 사이트맵에 올려 놓고 robots 로 막은
//   /store·/study·/question-bank·/teacher·/guide·/predict·/print-transform 도 같은 모순이었다
//   (모두 비로그인 공개·index·follow — 11/25 구글봇 UA 로 확인. 서점 7쪽만 canonical·제목이 없어 같은 커밋에서 붙였다).
//   /school/·/store/·/study/ 는 접두로 열고 그 아래 쿼리 주소는 다시 막는다(Disallow …/*? 가 더 길어 이긴다).
//   ⚠ 파비콘(/icon.png 등)도 막혀 있었다 — 구글은 파비콘 파일과 홈이 둘 다 크롤 가능해야 검색결과에 아이콘을 띄운다.
//   효과 확인: 대표 시험지에 구글의 '마지막 크롤링' 날짜가 생기는지(scripts/gsc/check_index.py).
export const revalidate = 3600;

const COMMON = [
    'Allow: /api/og-image',
    'Allow: /',
    'Disallow: /admin/',
    'Disallow: /api/',
    // 홈의 쿼리 URL은 본문·메타가 홈과 동일해 중복 문서가 된다.
    // (?school= 은 exam 상세의 '다운로드 하러 가기'가 만드는 링크, gad_* 는 광고 유입 파라미터)
    // 네이버 서치어드바이저 'description 중복' 지적 45건이 전부 이 형태였다.
    'Disallow: /?school=',
    // [12/29] 내신기출 화면(/naesin)의 쿼리 주소(?school= ?q= ?free=) — 본문이 /naesin 과 같은 중복 문서
    'Disallow: /naesin?',
    'Disallow: /?gad_source=',
    'Disallow: /?gclid=',
    'Disallow: /?utm_',
    // [2026-09-03] 시험지출제(question-bank)의 쿼리 URL — 본문·title 이 /question-bank 와 같아 중복 문서가 된다.
    // 네이버는 canonical 로 중복 판정을 풀지 않는다. ?src= ?school= ?tour=1 모두 사용자 동선용이라 막아도 지장 없다.
    'Disallow: /question-bank?',
    // [10/24] 로그인·가입의 ?next= 주소 — 시험지마다 하나씩 생겨 아레프스 감사 5,000쪽 중 889쪽(18%)이 이것이었다.
    //   전부 noindex 라 색인엔 해가 없지만 크롤 예산만 먹는다(네이버 Yeti 도 같은 링크를 따라간다).
    'Disallow: /login?',
    'Disallow: /signup?',
];

const TAIL = [
    'Sitemap: https://mathetf.com/sitemap.xml',
    // [2026-09-03] 자료가 이미지(webp) 중심이라 이미지 사이트맵을 따로 둔다.
    'Sitemap: https://mathetf.com/image-sitemap.xml',
    // [2026-10-05] 기출 없는 학교(NEIS 시험 100곳) — 색인 성과를 따로 보려고 나눴다.
    'Sitemap: https://mathetf.com/sitemap-neis.xml',
    // [2026-10-22] 장문 분석글이 붙은 시험지만 — 구글봇 허용 목록과 같은 집합.
    'Sitemap: https://mathetf.com/sitemap-exam-analysis.xml',
    '',
    '#DaumWebMasterTool:4e290b2d559b2197ee12ffc2e977ac55d04cfb8444693cfc70109b9c109dd8b2:9QC48RIDoACLXH3FbFNbCg==',
];

export async function GET() {
    const index = await getLongIndex(true);
    const google = [
        'User-agent: Googlebot',
        // [11/25] 막는 규칙을 맨 위로 — 구글은 robots.txt 의 500KiB 넘는 뒷부분을 읽지 않는다.
        //   맨 끝에 두면 분석글이 늘어 파일이 커질 때 이 줄이 잘려 전부 허용이 된다(11/25 약 219KiB). 규칙 순서는 판정에 영향 없음.
        'Disallow: /',
        'Allow: /$',
        'Allow: /_next/',                                  // 화면을 그리는 CSS·JS — 막으면 렌더링이 깨진다
        'Allow: /api/og-image',
        `Allow: /${encodeURIComponent('모의고사')}`,        // 사관·경찰대 등 — 우리만 가진 자료
        'Allow: /insights',
        // [10/23] 입구 페이지 — 10/22 허용 목록에서 빠져 /schools·/지역·과목 허브가 구글봇에 막혀 있었다
        //   (/schools 는 '크롤링됨-색인 안 됨', /지역 은 '알 수 없는 URL'). 학교 페이지는 11/25 부터 연다(아래).
        'Allow: /schools$',
        `Allow: /${encodeURIComponent('지역')}`,
        'Allow: /subject/',
        // [11/25] 개별 학교 페이지 — 학교별 기출 목록에서 시험지 상세로 이어지는 내부 링크 경로.
        'Allow: /school/',
        'Disallow: /school/*?',                            // 쿼리 주소(?utm_ ?_rsc= 등) — Allow 보다 길어서 이긴다
        // [11/25] 사이트맵에 올린 공개 안내·서점 페이지 — 사이트맵과 robots 를 맞춘다.
        //   $ 로 끝낸 것은 쿼리 주소(?school= ?src= ?demo= 등, 본문이 같은 중복)를 계속 막기 위해서다.
        'Allow: /store$',
        'Allow: /store/',
        'Disallow: /store/*/complete',                     // 구매 완료(로그인 전용·noindex)
        'Disallow: /store/*?',
        'Allow: /study/',
        'Disallow: /study/*?',
        'Allow: /naesin$',                                 // [12/29] 내신기출 목록(홈에서 분리) — 시험지 상세로 가는 링크 경로
        'Allow: /question-bank$',
        'Allow: /teacher$',
        'Allow: /guide$',
        'Allow: /predict$',
        'Allow: /print-transform$',
        // [11/25] 파비콘 — 막혀 있으면 구글 검색결과에 사이트 아이콘이 안 뜬다.
        'Allow: /icon.png',
        'Allow: /icon.svg',
        'Allow: /apple-icon.png',
        'Allow: /og-image.png$',                           // 홈 Organization 구조화 데이터의 로고
        // ⚠ 사이트맵 파일도 허용해야 한다 — 구글은 사이트맵을 가져올 때도 robots 를 지킨다.
        //   10/23 배포 직후 /sitemap-exam-analysis.xml 이 서치콘솔에서 '가져올 수 없음'(Disallow: / 에 막힘).
        'Allow: /sitemap',             // sitemap.xml · sitemap-neis.xml · sitemap-exam-analysis.xml
        'Allow: /image-sitemap.xml',
        'Allow: /rss.xml',
        'Allow: /robots.txt',
        ...Object.keys(index).sort().map(id => `Allow: /exam/${id}$`),
    ];
    const text = [
        'User-agent: *', ...COMMON, '',
        '# 네이버 검색로봇 명시적 허용',
        'User-agent: Yeti', ...COMMON, '',
        '# [2026-10-22] 구글봇: 장문 분석글이 붙은 시험지 + 입구(학교·지역·과목) + 사이트맵의 공개 안내 페이지(11/25)',
        ...google, '',
        ...TAIL,
    ].join('\n');
    return new Response(text + '\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
