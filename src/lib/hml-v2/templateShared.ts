// [12/25] 양식 — 화면과 서버가 같이 쓰는 부분(타입·순수 함수). 학교 양식 목록(templates.schools.json)은 여기 넣지 않는다:
//   화면 묶음에 들어가면 운영자가 아닌 사람 브라우저에도 미공개 학교 목록이 내려가고, 학교가 수백 곳이면 묶음도 커진다.
//   목록은 서버(templates.ts)에만 있고 화면은 /api/pro/exam/templates 로 받는다.
export type TemplateInput = {
    key: string;
    label: string;
    kind: 'select' | 'text';
    options?: { value: string; label: string }[];   // select — 맨 앞에 「비움」이 자동으로 붙는다
    maxLength?: number;
    placeholder?: string;
    help?: string;
    numeric?: boolean;   // 숫자만 받는 칸(휴대폰 숫자 자판)
};

export type ExamTemplate = {
    id: string;
    name: string;
    desc: string;
    paidOnly?: boolean;   // [12/26 대표] 학교 양식은 이용권 구매자만 — 주 무료 횟수로는 만들 수 없다(서버 save 가 막는다)
    school?: string;   // [12/25 대표] 학교 정식 이름·지역 — 동명이교를 「광남고 · 서울 광진구」로 구분하고, 담은 문항의 학교로 양식을 추천한다
    region?: string;
    gu?: string;
    inputs: TemplateInput[];
    blanks?: string[];   // 양식 파일에는 있지만 입력을 받지 않는 칸(인쇄 매수·결재 등 학교 안에서만 쓰는 칸) — 빈칸으로 비운다
    subjectCodes?: Record<string, string>;   // 과목 → 과목코드(원본 시험지에서 읽은 가장 최근 값)
    layout?: { page1Lines: number; columnLines: number; lineScale?: number };   // 지면이 기본 양식과 다를 때의 단 용량
};

export const DEFAULT_TEMPLATE_ID = 'mathetf';
export const DEFAULT_TEMPLATE: ExamTemplate = { id: DEFAULT_TEMPLATE_ID, name: '수학ETF 기본', desc: '지금까지 쓰던 기본 양식입니다.', inputs: [] };

// 지역 — 「서울 강남구」. 없으면 빈 글자
export const templatePlace = (t: ExamTemplate) => [t.region, t.gu].filter(Boolean).join(' ');

// [12/25 대표] 양식 찾기 — 학교 이름(약칭·정식)과 지역으로 거른다. 띄어쓰기는 무시한다.
export function searchTemplates(list: ExamTemplate[], query: string, limit = 8): ExamTemplate[] {
    const words = query.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hay = (t: ExamTemplate) => `${t.name} ${t.school || ''} ${templatePlace(t)}`.replace(/\s+/g, '');
    const hit = list.filter(t => t.id !== DEFAULT_TEMPLATE_ID && words.every(w => hay(t).includes(w)));
    // 이름이 검색어로 시작하는 것을 앞에
    return hit.sort((a, b) => Number(b.name.startsWith(words[0])) - Number(a.name.startsWith(words[0])) || a.name.localeCompare(b.name, 'ko')).slice(0, limit);
}

// [12/25 대표] 담은 문항이 가장 많이 나온 학교의 양식 — 동명이교는 문항의 지역으로 가른다. 절반 이상이 그 학교일 때만 추천한다.
export function recommendTemplate(list: ExamTemplate[], questions: { school?: string | null; region?: string | null; district?: string | null }[]): ExamTemplate | null {
    const count = new Map<string, { n: number; school: string; region: string; district: string }>();
    for (const q of questions) {
        if (!q.school) continue;
        const k = `${q.school}|${q.region || ''}|${q.district || ''}`;
        const c = count.get(k) || { n: 0, school: q.school, region: q.region || '', district: q.district || '' };
        c.n++; count.set(k, c);
    }
    const top = [...count.values()].sort((a, b) => b.n - a.n)[0];
    if (!top || top.n * 2 < questions.length) return null;
    const same = list.filter(t => t.school === top.school);
    if (!same.length) return null;
    // 문항에 지역이 있으면 지역까지 맞는 양식만 권한다(울산 현대고 문항에 서울 현대고 양식을 권하지 않는다). 시군구는 「수원시 영통구」처럼 구까지 붙기도 해서 앞부분으로 맞춘다.
    if (top.region) {
        const here = same.filter(t => !t.region || t.region === top.region);
        const exact = here.find(t => !!t.gu && !!top.district && top.district.startsWith(t.gu));
        if (exact) return exact;
        // 시군구를 둘 다 아는데 다르면 다른 학교다(남양주 다산고 양식을 이천 다산고 문항에 권하지 않는다)
        const loose = here.filter(t => !t.gu || !top.district);
        return loose.length === 1 && here.length === 1 ? loose[0] : null;
    }
    // 지역을 모르는 문항(예전에 담아 둔 것)은 같은 이름의 양식이 하나뿐일 때만 — 화면에 지역이 같이 보인다
    return same.length === 1 ? same[0] : null;
}

// 화면이 보낸 입력을 양식에 적힌 칸만, 허용된 값만 남긴다(서버에서 다시 한 번 거른다).
export function cleanTemplateInputs(t: ExamTemplate, raw: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const inp of t.inputs) {
        const v = (raw as Record<string, unknown>)[inp.key];
        if (typeof v !== 'string') continue;
        const s = v.trim();
        if (!s) continue;
        if (inp.kind === 'select') { if (inp.options?.some(o => o.value === s)) out[inp.key] = s; }
        else if (/^[0-9A-Za-z가-힣 .,~·()\/-]+$/.test(s)) out[inp.key] = s.slice(0, inp.maxLength ?? 20);
    }
    return out;
}

// 담은 문항에서 미리 채울 값 — 과목은 가장 많은 것, 문항 수는 유형으로 센다.
export function templateDefaults(t: ExamTemplate, questions: { subject?: string | null; question_type?: string | null }[]): Record<string, string> {
    const out: Record<string, string> = {};
    if (!t.inputs.length) return out;
    const bySubject = new Map<string, number>();
    for (const q of questions) if (q.subject) bySubject.set(q.subject, (bySubject.get(q.subject) || 0) + 1);
    const top = [...bySubject.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const code = top ? t.subjectCodes?.[top] : undefined;
    if (code && t.inputs.some(i => i.key === 'subjectCode')) out.subjectCode = code;
    if (t.inputs.some(i => i.key === 'nChoice')) {
        const choice = questions.filter(q => q.question_type === 'multiple_choice').length;
        out.nChoice = String(choice);
        out.nEssay = String(questions.length - choice);
    }
    return out;
}

// 학년도 — 3월에 시작한다(1·2월은 전해 학년도).
export function schoolYearOf(d: Date): number {
    const kst = new Date(d.getTime() + 9 * 3600 * 1000);
    return kst.getUTCMonth() < 2 ? kst.getUTCFullYear() - 1 : kst.getUTCFullYear();
}

// 자리 표시에 끼울 값. 비운 칸은 손으로 적을 수 있게 빈칸으로 남긴다.
export function templateFields(t: ExamTemplate, inputs: Record<string, string>, now: Date): Record<string, string> {
    const blank = (v: string | undefined, pad: string) => v || pad;
    const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? v : '');
    const c = num(inputs.nChoice), e = num(inputs.nEssay);
    const out: Record<string, string> = {};
    for (const k of t.blanks || []) out[k] = '  ';
    for (const inp of t.inputs) if (inp.key.startsWith('X_')) out[inp.key] = blank(inputs[inp.key], '  ');
    return {
        ...out,
        SUBJECT_CODE: blank(inputs.subjectCode, '    '),
        SCHOOL_YEAR: `${schoolYearOf(now)}학년도`,
        YEAR: String(schoolYearOf(now)),
        GRADE: blank(inputs.grade, '  '),
        SEMESTER: blank(inputs.semester, '  '),
        TERM: blank(inputs.term, '    '),
        TERM_LINE: `${blank(inputs.grade, '   ')}학년 ${blank(inputs.semester, '   ')}학기 ${blank(inputs.term, '      ')}고사`,
        N_CHOICE: blank(c, '　'),
        N_ESSAY: blank(e, '　'),
        N_TOTAL: c && e ? String(Number(c) + Number(e)) : '　',
    };
}
