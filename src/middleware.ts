import { INSTITUTION_CATEGORY, schoolDestination } from '@/lib/discovery';
import { NextResponse, type NextRequest } from 'next/server'
import { updateSession } from '@/utils/supabase/middleware'
import examRedirects from '@/lib/exam-redirects.json'

// 한 시험 회차가 exam_materials 3행(PDF·해설/HWP·해설/개인DB)으로 나뉘어 각각 /exam/{id} 페이지를 갖는다.
// 본문 유사도 실측 HWP vs 개인DB 99.6% — 구글이 중복으로 보고 색인 500페이지를
// '크롤링됨 - 현재 색인이 생성되지 않음'으로 옮겼다(8/29 진단).
// → 비대표 928개를 대표(PDF·해설)로 영구 이동시켜 회차 1개 = URL 1개로 만든다.
//
// ⚠ 왜 페이지가 아니라 미들웨어인가
//   page.tsx 에서 permanentRedirect() 를 부르면 Next 14.2 의 ISR 캐시가 리다이렉트를 저장하면서
//   Location 헤더를 잃는다(실측: 1회차 308+Location, 2회차부터 308 에 Location 없음).
//   빌드 시 프리렌더해도 .meta 에 location 이 안 담긴다. noStore() 는 generateStaticParams 가 있는
//   라우트라 DYNAMIC_SERVER_USAGE 로 500. 미들웨어는 캐시 밖이라 이 문제가 없다.
//
// ⚠ 매핑 갱신: 새 자료를 등록하면 회차가 늘어난다. scripts/gen_exam_redirects.py 로 다시 굽고 배포할 것.
//   낡아도 해당 URL 이 200 으로 남을 뿐이라(현 상태와 동일) 잘못된 이동은 생기지 않는다.
const EXAM_REDIRECTS = new Map<string, string>(Object.entries(examRedirects as Record<string, string>))

// 학교 정식명 정정(NEIS 기준) — 자료가 틀린 이름으로 등록돼 있던 학교의 옛 학교 페이지 주소를 새 이름으로 옮긴다.
// ⚠ 넣기 전에 NEIS 에서 옛 이름이 **다른 지역의 실제 학교 이름인지** 확인할 것. 그렇다면 넣지 않는다.
//   (10/3 '동산고등학교' → 안산동산고 를 넣었다가 인천 동산고 자료가 들어와 10/4 제거 — 그 주소는 인천 동산고 것이다.)
const SCHOOL_RENAMES: Record<string, string> = {}

export async function middleware(request: NextRequest) {
    const host = request.headers.get('host')
    let schoolPath=request.nextUrl.pathname;
    try {schoolPath=decodeURIComponent(schoolPath);}catch{}
    const schoolMatch=schoolPath.match(/^\/school\/([^/]+)\/?$/);
    if(schoolMatch&&INSTITUTION_CATEGORY[schoolMatch[1]]){
        const url=request.nextUrl.clone();url.pathname=schoolDestination(schoolMatch[1]);url.search='';return NextResponse.redirect(url,301);
    }
    if(schoolMatch&&SCHOOL_RENAMES[schoolMatch[1]]){
        const url=request.nextUrl.clone();url.pathname=`/school/${encodeURIComponent(SCHOOL_RENAMES[schoolMatch[1]])}`;url.search='';return NextResponse.redirect(url,301);
    }


    // 비대표 시험지 URL → 같은 회차의 대표로 영구 이동 (캐시 밖이라 Location 이 보존된다)
    const examMatch = request.nextUrl.pathname.match(/^\/exam\/([0-9a-fA-F-]{36})\/?$/)
    if (examMatch) {
        // [12/4] 대문자 UUID 는 맵(소문자)에 안 걸려 리다이렉트 없이 200·대문자 canonical 로 중복 주소가 됐다 → 소문자로 맞춰 찾고 소문자 주소로 보낸다
        const id = examMatch[1].toLowerCase()
        const target = EXAM_REDIRECTS.get(id) || (id !== examMatch[1] ? id : undefined)
        if (target && target !== examMatch[1]) {
            const url = request.nextUrl.clone()
            url.pathname = `/exam/${target}`
            // ⚠ 308 이 아니라 301 을 쓴다.
            //   308 은 표준이지만 네이버 Yeti 의 308 처리는 공개 문서가 빈약하고,
            //   308 을 리다이렉트 체인 오류나 색인 탈락으로 다룬 사례가 보고돼 있다.
            //   네이버가 우리 주력 유입 채널이라 보수적으로 간다. GET 만 쓰는 경로라 301 로 충분하다.
            //   (아래 www→apex 는 기존 308 을 그대로 둔다 — 이미 색인이 안정된 경로라 건드릴 이유가 없다)
            return NextResponse.redirect(url, 301)
        }
    }
    
    // www.mathetf.com으로 접속했을 때 mathetf.com으로 영구 리디렉션 (SEO 최적화)
    if (host === 'www.mathetf.com') {
        const url = request.nextUrl.clone()
        url.host = 'mathetf.com'
        url.protocol = 'https'
        return NextResponse.redirect(url, 308)
    }

    // 모의고사 슬러그가 바뀐 회차 → 새 주소로 영구 이동.
    // [2026-09-04] 고3 6월·9월은 평가원(한국교육과정평가원) 주관인데 6월이 '전국연합' 으로
    //   등록돼 있었다. 카테고리를 바로잡으면서 슬러그도 바뀌므로 옛 주소를 넘겨준다.
    //   (사이트맵·네이버에 이미 들어간 주소라 그냥 없애면 404 가 된다)
    const MOCK_SLUG_REDIRECTS: Record<string, string> = {
        '2026-6월-전국연합-고3-수학': '2026-6월-평가원-고3-수학',
    }
    {
        let dec = request.nextUrl.pathname
        try { dec = decodeURIComponent(dec) } catch { }
        const m = dec.match(/^\/(?:모의고사|mock)\/(.+?)\/?$/)
        const to = m && MOCK_SLUG_REDIRECTS[m[1]]
        if (to) {
            const url = request.nextUrl.clone()
            // 사용자가 보는 주소는 한글 경로로 유지한다(정식 주소가 /모의고사 다).
            url.pathname = `/모의고사/${to}`
            return NextResponse.redirect(url, 301)   // 네이버 호환 위해 308 아님
        }
    }

    // [11/10] 과목 '기하와벡터'(2009 개정 이름)를 DB 에서 '기하'로 바꿨다 — 사이트맵·검색에 남은 옛 과목 허브 주소를 넘긴다
    {
        let dec = request.nextUrl.pathname
        try { dec = decodeURIComponent(dec) } catch { }
        if (/^\/subject\/기하와벡터\/?$/.test(dec)) {
            const url = request.nextUrl.clone()
            url.pathname = '/subject/기하'
            return NextResponse.redirect(url, 301)
        }
    }

    // 한글 URL(/모의고사…)은 next start에서 리터럴 한글 라우트 매칭이 깨지므로
    // 브라우저 URL은 한글로 유지하되 내부적으로 영문 라우트(/mock…)로 리라이트한다.
    let decoded = request.nextUrl.pathname
    try { decoded = decodeURIComponent(request.nextUrl.pathname) } catch { }
    if (decoded === '/모의고사' || decoded.startsWith('/모의고사/')) {
        const url = request.nextUrl.clone()
        url.pathname = '/mock' + decoded.slice('/모의고사'.length)
        return NextResponse.rewrite(url)
    }
    // [지역 허브] /지역, /지역/{시도}, /지역/{시도}/{구군} — 같은 이유로 /region 으로 리라이트한다.
    if (decoded === '/지역' || decoded.startsWith('/지역/')) {
        const url = request.nextUrl.clone()
        url.pathname = '/region' + decoded.slice('/지역'.length)
        return NextResponse.rewrite(url)
    }

    // [12/22] 로그인과 무관한 경로는 인증 서버 왕복 없이 보낸다 — 배포 확인(열린 탭마다 60초에 한 번)·크론이 매번 세션 확인을 탔다
    if (request.nextUrl.pathname === '/api/client-release' || request.nextUrl.pathname.startsWith('/api/cron/')) return NextResponse.next()

    return await updateSession(request)
}

export const config = {
    matcher: [
        /*
         * Match all request paths except for the ones starting with:
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         * Feel free to modify this pattern to include more paths.
         */
        '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    ],
}
