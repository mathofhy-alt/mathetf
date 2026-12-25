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

// 2단 시험지 한 단에 들어가는 글자 폭 어림 — 한글 2, 그 밖 1. 「[출처] 휘문고등학교 2025 1학기 중간 공통수학1 1번 [4.5점]」(57)이 넘쳤다.
const ONE_LINE_UNITS = 52;
const lineUnits = (t: string) => [...t].reduce((n, ch) => n + (/[\u1100-\uFFDC]/.test(ch) ? 2 : 1), 0);

export function withSourceLine(contentXml: string, q: Src, opt: { source?: boolean; points?: number | string | null } = { source: true }): string {
    const pts = pointsLabel(q, opt.points);
    let src = opt.source === false ? '' : sourceLabel(q);
    // [12/25 대표] 배점이 붙어 한 줄을 넘기면 「[4.5」/「점]」으로 갈라졌다 — 길 때만 학교 이름을 줄여 한 줄에 넣는다(휘문고등학교 → 휘문고)
    if (src && pts && lineUnits(`${src} ${pts}`) > ONE_LINE_UNITS) src = src.replace(/여자고등학교/, '여고').replace(/고등학교/, '고');
    const label = [src, pts].filter(Boolean).join(' ');
    const i = contentXml.search(/<P[\s>]/);   // <PICTURE 등은 건너뛴다
    if (!label || i < 0) return contentXml;
    let body = contentXml.slice(i);
    if (!/data-hml-style="QUESTION"/.test(body))
        body = body.replace(/^<P\b[^>]*>/, (tag: string) => tag.replace(/\sdata-hml-style="[^"]*"/, '').replace(/>$/, ' data-hml-style="QUESTION">'));
    return contentXml.slice(0, i) + `<P data-hml-style="CHOICE"><TEXT><CHAR>${esc(label)}</CHAR></TEXT></P>` + body;
}
