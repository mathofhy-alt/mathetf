// [12/24 대표] 시험지 양식 — 양식마다 한글 파일 하나 + 그 양식이 받는 입력 목록.
//   완성 창은 여기 적힌 입력 칸을 그대로 그리고, 서버는 자리 표시({{KEY}})에 값을 끼운다.
//   학교 양식 정의는 templates.schools.json 에 한 덩어리, 한글 파일은 저장소 비공개 통 exam-templates 에 <id>.hml 로 둔다(templateStore.ts 가 읽는다).
//   (둘 다 C:\selfmade\양식제작\register.py 가 만든다. 화면 코드는 안 고친다).
//   [12/25] 이 파일은 서버 전용이다(학교 목록 JSON 을 품는다). 화면이 쓰는 타입·함수는 templateShared.ts.
import schoolDefs from './templates.schools.json';

import { DEFAULT_TEMPLATE, type ExamTemplate, type TemplateInput } from './templateShared';
export * from './templateShared';   // 서버 코드·시험 스크립트는 지금처럼 여기서 다 가져다 쓴다. ⚠ 화면('use client') 코드는 templateShared 에서만 가져올 것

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
    blanks: d.uses.filter(k => k.startsWith('X_') && !d.inputs.some(i => i.key === k)),
}));

export const EXAM_TEMPLATES: ExamTemplate[] = [
    DEFAULT_TEMPLATE,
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
