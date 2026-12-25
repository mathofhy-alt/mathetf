/**
 * [11/11 대표] 시험지 만들기 「출처 표시」 — 문항마다 문제 바로 위에 번호 없는 [출처] 줄.
 *   [12/23 대표] 「배점 표시」 — 출처 뒤에 원본 배점 `[4.0점]`. 배점이 없는 문항에는 붙이지 않는다. 출처 없이 배점만 켜면 `[4.0점]` 한 줄.
 *   서식은 10/31 대표 확정(scratch/predict-hml-src.ts): 출처 문단은 CHOICE 서식(번호 없음)으로 맨 앞,
 *   번호는 문제 첫 문단(QUESTION). 원래 QUESTION 문단이 없으면 첫 문단을 QUESTION 으로 바꾼다.
 *   ⚠ question_number 를 시험지 번호로 덮어쓰기 '전에' 불러야 원본 번호가 들어간다.
 */
type Src = { source_db_id?: string | null; school?: string | null; year?: string | number | null; grade?: string | null;
    semester?: string | null; subject?: string | null; question_number?: number | string | null };

const MOCK = new Set(['전국연합', '평가원', '수능']);
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function sourceLabel(q: Src): string {
    const no = q.question_number != null && String(q.question_number).trim() ? ` ${q.question_number}번` : '';
    const school = String(q.school || '').trim();
    const year = Number(q.year);
    const month = String(q.semester || '').replace(/\s*모의고사$/, '').trim();   // '11월 모의고사' → '11월'
    if (MOCK.has(school) && year) {
        // 선택과목 회차면 과목을 붙인다(공통·전과목은 생략): 수능_2025_11월 모의고사_확률과 통계 → '확률과 통계'
        const tail = String(q.source_db_id || '').split('_').slice(3).join(' ').trim();
        const subj = tail && !/공통|전과목/.test(tail) ? ` ${tail}` : '';
        // DB 연도 = 시행 연도. 수능·평가원은 학년도(시행 연도+1)로 부른다 — 2025년 11월 수능 = 2026학년도 수능
        if (school === '수능') return `[출처] ${year + 1}학년도 수능${subj}${no}`;
        if (school === '평가원') return `[출처] ${year + 1}학년도 ${month} 평가원${subj}${no}`;
        return `[출처] ${year} ${q.grade || ''} ${month} 전국연합${subj}${no}`.replace(/\s+/g, ' ');
    }
    // 학교 기출: 방산고등학교_2023_2학기기말_수학II → 방산고등학교 2023 2학기 기말 수학II / 교재: 'A > B > C' → 'A B C'
    const raw = String(q.source_db_id || school || '').trim();
    const text = raw.replace(/\s*>\s*/g, ' ').replace(/_/g, ' ').replace(/학기(중간|기말)/, '학기 $1').replace(/\s+/g, ' ').trim();
    return text ? `[출처] ${text}${no}` : '';
}

/** 원본 배점 글자 — 학교 시험은 소수 첫째 자리까지(4.0점), 모의고사는 시험지 표기대로 정수(4점). 없으면 빈 글자 */
export function pointsLabel(q: Src, points: number | string | null | undefined): string {
    const p = Number(points);
    if (points == null || points === '' || !Number.isFinite(p) || p <= 0) return '';
    return MOCK.has(String(q.school || '').trim()) && Number.isInteger(p) ? `[${p}점]` : `[${p.toFixed(1)}점]`;
}

// [12/25 대표] 대학 부속·부설 학교는 「서울사대부고」「단대부고」처럼 흔히 부르는 이름으로 줄인다(출처 줄 전용 — 학교 페이지·검색의 약칭 사전과는 별개).
const UNIV_SHORT: Record<string, string> = {
    '서울대학교사범대학부설고등학교': '서울사대부고', '단국대학교사범대학부속고등학교': '단대부고', '단국대학교부속소프트웨어고등학교': '단대소프트웨어고',
    '건국대학교사범대학부속고등학교': '건대부고', '고려대학교사범대학부속고등학교': '고대부고', '동국대학교사범대학부속고등학교': '동대부고',
    '동국대학교사범대학부속가람고등학교': '동대부속가람고', '동국대학교사범대학부속영석고등학교': '동대부속영석고',
    '한양대학교사범대학부속고등학교': '한대부고', '홍익대학교사범대학부속고등학교': '홍대부고', '홍익대학교사범대학부속여자고등학교': '홍대부여고',
    '중앙대학교사범대학부속고등학교': '중대부고', '이화여자대학교사범대학부속이화금란고등학교': '이대부고', '인하대학교사범대학부속고등학교': '인하사대부고',
    '상명대학교사범대학부속여자고등학교': '상명사대부여고', '용인한국외국어대학교부설고등학교': '용인외대부고',
    '강원대학교사범대학부설고등학교': '강원사대부고', '경북대학교사범대학부설고등학교': '경북사대부고', '부산대학교사범대학부설고등학교': '부산사대부고',
    '전남대학교사범대학부설고등학교': '전남사대부고', '전북대학교사범대학부설고등학교': '전북사대부고', '충북대학교사범대학부설고등학교': '충북사대부고',
};
function shortenSchool(label: string): string {
    for (const [full, short] of Object.entries(UNIV_SHORT)) if (label.includes(full)) return label.replace(full, short);
    return label.replace(/외국어고등학교/, '외고').replace(/여자고등학교/, '여고').replace(/고등학교/, '고');
}

// 2단 시험지 한 단에 들어가는 글자 폭 — 한글 2, 그 밖 1. [12/25 실측] 기본 양식에서 56 까지 한 줄, 57 부터 넘친다(가재울고·목포정명여고 문항으로 구워 확인). 글자 폭 차이를 봐서 1 남긴다.
const ONE_LINE_UNITS = 55;
const lineUnits = (t: string) => [...t].reduce((n, ch) => n + (/[\u1100-\uFFDC]/.test(ch) ? 2 : 1), 0);

// 문항 위에 붙일 줄들 — 보통 한 줄(「[출처] … [4.5점]」). 학교 이름을 줄여도 한 줄을 넘으면 배점을 아랫줄로 통째로 내린다(두 줄).
export function sourceLines(q: Src, opt: { source?: boolean; points?: number | string | null } = { source: true }): string[] {
    const pts = pointsLabel(q, opt.points);
    let src = opt.source === false ? '' : sourceLabel(q);
    // 배점 없이 출처만 켠 줄도 넘치면 줄인다(12/25 대표) — 「목포정명여자고등학교 … 3 / 번」으로 갈라졌다
    if (src && lineUnits([src, pts].filter(Boolean).join(' ')) > ONE_LINE_UNITS) src = shortenSchool(src);
    // [12/25 대표] 줄여도 넘치면 「[4.5」/「점]」으로 갈라지는 대신 배점만 다음 줄에 둔다
    if (src && pts && lineUnits(`${src} ${pts}`) > ONE_LINE_UNITS) return [src, pts];
    const one = [src, pts].filter(Boolean).join(' ');
    return one ? [one] : [];
}

export function withSourceLine(contentXml: string, q: Src, opt: { source?: boolean; points?: number | string | null } = { source: true }): string {
    const lines = sourceLines(q, opt);
    // [12/25 대표] 배점이 붙어 한 줄을 넘기면 「[4.5」/「점]」으로 갈라졌다 — 길 때만 학교 이름을 줄이고(휘문고등학교 → 휘문고, 대학 부속·부설은 서울사대부고·단대부고 식), 그래도 넘치면 배점을 아랫줄로
    const i = contentXml.search(/<P[\s>]/);   // <PICTURE 등은 건너뛴다
    if (!lines.length || i < 0) return contentXml;
    let body = contentXml.slice(i);
    if (!/data-hml-style="QUESTION"/.test(body))
        body = body.replace(/^<P\b[^>]*>/, (tag: string) => tag.replace(/\sdata-hml-style="[^"]*"/, '').replace(/>$/, ' data-hml-style="QUESTION">'));
    return contentXml.slice(0, i) + lines.map(l => `<P data-hml-style="CHOICE"><TEXT><CHAR>${esc(l)}</CHAR></TEXT></P>`).join('') + body;
}
