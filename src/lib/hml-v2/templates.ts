// [12/24 대표] 시험지 양식 — 양식마다 한글 파일 하나 + 그 양식이 받는 입력 목록.
//   완성 창은 여기 적힌 입력 칸을 그대로 그리고, 서버는 자리 표시({{KEY}})에 값을 끼운다.
//   학교 양식은 templates.schools.json 에 한 덩어리, 한글 파일은 exam-templates/ 에, 파일 경로는 templateFiles.ts 에 둔다
//   (셋 다 C:\selfmade\양식제작\register.py 가 만든다. 화면 코드는 안 고친다).
//   화면·서버가 같이 쓰므로 파일 읽기 같은 서버 전용 코드는 넣지 않는다.
import schoolDefs from './templates.schools.json';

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
    adminOnly?: boolean;   // 누구에게 열지 정하기 전에는 운영자만
    school?: string;   // [12/25 대표] 학교 정식 이름·지역 — 동명이교를 「광남고 · 서울 광진구」로 구분하고, 담은 문항의 학교로 양식을 추천한다
    region?: string;
    gu?: string;
    inputs: TemplateInput[];
    subjectCodes?: Record<string, string>;   // 과목 → 과목코드(원본 시험지에서 읽은 가장 최근 값)
    layout?: { page1Lines: number; columnLines: number; lineScale?: number };   // 지면이 기본 양식과 다를 때의 단 용량
};

// 양식 파일에 든 자리 표시(uses)를 보고 공통 입력 칸을 만든다. 학교마다 다른 칸(X_…)은 extra 로 뒤에 붙는다.
const opts = (vs: string[], suffix: string) => vs.map(v => ({ value: v, label: `${v}${suffix}` }));
function standardInputs(uses: string[]): TemplateInput[] {
    const has = (...ks: string[]) => ks.some(k => uses.includes(k));
    const out: TemplateInput[] = [];
    if (has('SUBJECT_CODE')) out.push({ key: 'subjectCode', label: '과목코드', kind: 'text', maxLength: 3, numeric: true });
    if (has('GRADE', 'TERM_LINE')) out.push({ key: 'grade', label: '학년', kind: 'select', options: opts(['1', '2', '3'], '학년') });
    if (has('SEMESTER', 'TERM_LINE')) out.push({ key: 'semester', label: '학기', kind: 'select', options: opts(['1', '2'], '학기') });
    if (has('TERM', 'TERM_LINE')) out.push({ key: 'term', label: '고사', kind: 'select', options: opts(['중간', '기말'], '고사') });
    if (has('N_CHOICE', 'N_TOTAL')) out.push({ key: 'nChoice', label: '선택형 문항 수', kind: 'text', maxLength: 2, numeric: true, help: '담은 문항에서 센 값입니다. 다르면 고쳐 주세요.' });
    if (has('N_ESSAY', 'N_TOTAL')) out.push({ key: 'nEssay', label: '서답형 문항 수', kind: 'text', maxLength: 2, numeric: true });
    return out;
}

type SchoolDef = { id: string; name: string; desc: string; school?: string; region?: string; gu?: string; uses: string[]; inputs: TemplateInput[]; subjectCodes?: Record<string, string>; layout?: ExamTemplate['layout'] };
const SCHOOL_TEMPLATES: ExamTemplate[] = (schoolDefs as SchoolDef[]).map(d => ({
    id: d.id, name: d.name, desc: d.desc, school: d.school, region: d.region, gu: d.gu, adminOnly: true,   // 누구에게 열지는 대표가 완성품을 보고 정한다
    subjectCodes: d.subjectCodes, layout: d.layout,
    inputs: [...standardInputs(d.uses), ...d.inputs],
}));

export const DEFAULT_TEMPLATE_ID = 'mathetf';

export const EXAM_TEMPLATES: ExamTemplate[] = [
    { id: 'mathetf', name: '수학ETF 기본', desc: '지금까지 쓰던 기본 양식입니다.', inputs: [] },
    {
        id: 'whimoon', name: '휘문형', desc: '학교 시험지 모양(과목코드 머리말·맺음 상자)입니다.', adminOnly: true, school: '휘문고등학교', region: '서울', gu: '강남구',
        // 휘문고 원본 57장 첫 쪽에서 읽은 값. 해마다 바뀌는 번호라 가장 최근 것을 적었다(2학년 과목은 2025년에 30번대 → 40번대).
        subjectCodes: { '공통수학1': '13', '공통수학2': '14', '수학I': '43', '수학II': '44', '확률과통계': '45', '미적분I': '44', '수학(상)': '12', '수학(하)': '12', '미적분': '65' },
        inputs: standardInputs(['SUBJECT_CODE', 'TERM_LINE', 'N_CHOICE', 'N_ESSAY']),
    },
    ...SCHOOL_TEMPLATES,
];

export function findTemplate(id: unknown, admin: boolean): ExamTemplate {
    const t = EXAM_TEMPLATES.find(x => x.id === id);
    if (!t || (t.adminOnly && !admin)) return EXAM_TEMPLATES[0];
    return t;
}

export function visibleTemplates(admin: boolean): ExamTemplate[] {
    return EXAM_TEMPLATES.filter(t => !t.adminOnly || admin);
}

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
    if (same.length <= 1) return same[0] || null;
    // 문항의 시군구는 「수원시 영통구」처럼 구까지 붙기도 해서 앞부분으로 맞춘다
    return same.find(t => t.region === top.region && !!t.gu && top.district.startsWith(t.gu)) || same.find(t => t.region === top.region) || null;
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
    if (!t.inputs.length) return {};
    const blank = (v: string | undefined, pad: string) => v || pad;
    const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? v : '');
    const c = num(inputs.nChoice), e = num(inputs.nEssay);
    const out: Record<string, string> = {};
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
