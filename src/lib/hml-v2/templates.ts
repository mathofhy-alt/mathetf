// [12/24 대표] 시험지 양식 — 양식마다 한글 파일 하나 + 그 양식이 받는 입력 목록.
//   완성 창은 여기 적힌 입력 칸을 그대로 그리고, 서버는 자리 표시({{KEY}})에 값을 끼운다.
//   새 양식은 이 목록에 한 줄 추가하고 한글 파일을 저장소 맨 위에 두면 된다(화면 코드는 안 고친다).
//   화면·서버가 같이 쓰므로 파일 읽기 같은 서버 전용 코드는 넣지 않는다.

export type TemplateInput = {
    key: string;
    label: string;
    kind: 'select' | 'text';
    options?: { value: string; label: string }[];   // select — 맨 앞에 「비움」이 자동으로 붙는다
    maxLength?: number;
    placeholder?: string;
    help?: string;
};

export type ExamTemplate = {
    id: string;
    name: string;
    desc: string;
    adminOnly?: boolean;   // 누구에게 열지 정하기 전에는 운영자만
    inputs: TemplateInput[];
    subjectCodes?: Record<string, string>;   // 과목 → 과목코드(원본 시험지에서 읽은 가장 최근 값)
};

export const DEFAULT_TEMPLATE_ID = 'mathetf';

export const EXAM_TEMPLATES: ExamTemplate[] = [
    { id: 'mathetf', name: '수학ETF 기본', desc: '지금까지 쓰던 기본 양식입니다.', inputs: [] },
    {
        id: 'whimoon', name: '휘문형', desc: '학교 시험지 모양(과목코드 머리말·맺음 상자)입니다.', adminOnly: true,
        // 휘문고 원본 57장 첫 쪽에서 읽은 값. 해마다 바뀌는 번호라 가장 최근 것을 적었다(2학년 과목은 2025년에 30번대 → 40번대).
        subjectCodes: { '공통수학1': '13', '공통수학2': '14', '수학I': '43', '수학II': '44', '확률과통계': '45', '미적분I': '44', '수학(상)': '12', '수학(하)': '12', '미적분': '65' },
        inputs: [
            { key: 'subjectCode', label: '과목코드', kind: 'text', maxLength: 3, placeholder: '예: 44' },
            { key: 'grade', label: '학년', kind: 'select', options: ['1', '2', '3'].map(v => ({ value: v, label: `${v}학년` })) },
            { key: 'semester', label: '학기', kind: 'select', options: ['1', '2'].map(v => ({ value: v, label: `${v}학기` })) },
            { key: 'term', label: '고사', kind: 'select', options: ['중간', '기말'].map(v => ({ value: v, label: `${v}고사` })) },
            { key: 'nChoice', label: '선택형 문항 수', kind: 'text', maxLength: 2, help: '담은 문항에서 센 값입니다. 다르면 고쳐 주세요.' },
            { key: 'nEssay', label: '서답형 문항 수', kind: 'text', maxLength: 2 },
        ],
    },
];

export function findTemplate(id: unknown, admin: boolean): ExamTemplate {
    const t = EXAM_TEMPLATES.find(x => x.id === id);
    if (!t || (t.adminOnly && !admin)) return EXAM_TEMPLATES[0];
    return t;
}

export function visibleTemplates(admin: boolean): ExamTemplate[] {
    return EXAM_TEMPLATES.filter(t => !t.adminOnly || admin);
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
        else if (/^[0-9A-Za-z가-힣 ]+$/.test(s)) out[inp.key] = s.slice(0, inp.maxLength ?? 20);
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
    return {
        SUBJECT_CODE: blank(inputs.subjectCode, '    '),
        SCHOOL_YEAR: `${schoolYearOf(now)}학년도`,
        TERM_LINE: `${blank(inputs.grade, '   ')}학년 ${blank(inputs.semester, '   ')}학기 ${blank(inputs.term, '      ')}고사`,
        N_CHOICE: blank(c, '　'),
        N_ESSAY: blank(e, '　'),
        N_TOTAL: c && e ? String(Number(c) + Number(e)) : '　',
    };
}
