/** Search aliases only; never replace stored school names or merge school identities. */
/** 교명이 바뀐 학교의 옛 이름(정식명 짧은 이름 순). 자료는 NEIS 현재 이름으로 저장하고, 학교 페이지에 「구 ○○」로 보이며 검색에도 걸린다.
 *  ⚠ 옛 이름이 다른 지역의 실제 학교 이름이면 넣지 말 것(검색이 섞인다). */
export const FORMER_SCHOOL_NAMES: Record<string, string[]> = {
    '울산가온고등학교': ['울산중앙여자고등학교', '울산중앙여고'],   // 2025학년도 남녀공학 전환·교명 변경(울산매일 2024-08)
    '숭신고등학교': ['숭신여자고등학교', '숭신여고'],             // 성남 숭신여고 → 숭신고 남녀공학 전환(학교 공지 2025-08)
};

/** 실제로 쓰이는 약칭(근거 있는 것만). 학교 페이지 제목의 「(약칭)」에 기계적 줄임 대신 쓰이고 검색에도 걸린다. */
export const SCHOOL_SHORT_NAMES: Record<string, string> = {
    '단국대학교사범대학부속고등학교': '단대부고',
};

const SCHOOL_ALIASES: Record<string, string[]> = {
    ...Object.fromEntries(Object.entries(SCHOOL_SHORT_NAMES).map(([k, v]) => [k, [v]])),
    ...FORMER_SCHOOL_NAMES,
};

function normalize(value: string): string {
    return value.normalize('NFKC').toLocaleLowerCase('ko-KR').replace(/\s+/gu, '');
}

export function schoolSearchNames(school: string): string[] {
    const name = normalize(school);
    const shortName = name
        .replace(/여자고등학교$/, '여고')
        .replace(/여자중학교$/, '여중')
        .replace(/고등학교$/, '고')
        .replace(/중학교$/, '중');
    return [...new Set([name, shortName, ...(SCHOOL_ALIASES[name] || [])])];
}

interface CatalogSearchItem {
    school: string;
    title?: string;
    year?: string | number;
    grade?: string | number;
    semester?: string | number;
    examType?: string;
    subject?: string;
}

/** Shared by the catalog API and client so fetched matches survive local filtering. */
export function matchesCatalogSearch(item: CatalogSearchItem, query: string): boolean {
    const needle = normalize(query);
    if (!needle) return true;
    const metadata = [item.year, item.grade, item.semester, item.examType, item.subject]
        .filter(value => value !== undefined && value !== null).join(' ');
    return normalize(item.title || '').includes(needle)
        || schoolSearchNames(item.school || '').some(name => normalize(`${name} ${metadata}`).includes(needle));
}
