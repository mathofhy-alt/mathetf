/**
 * 'AI로 만들기' 말 해석 보조 (2026-12-10) — AI 가 자주 틀리는 말을 글자 규칙으로 직접 읽는다.
 *
 * 12/7·12/9 실사용 기록에서 나온 실패:
 *   '원의방정식 빼' → 원의방정식만 30문항(네 번 연속) · '집합과 명제 단원에서 명제만' → 집합 포함 ·
 *   '이차방정식부터 조합까지' → 사이 단원 빠짐 · '도함수활용~정적분활용' → 앞 단원이 끼어듦 ·
 *   '6번 빼', '이 상태에 함수 15문제 추가' → 담아 둔 문항을 통째로 갈아엎음.
 * 여기 함수는 모두 순수 함수다(시험: scratch/chat_guard_test.ts).
 */
import { SUBJECT_UNITS } from '../curriculum';
import type { ConceptCatalog } from './chatPlan';

/** 강사들이 단원 이름 대신 쓰는 말 */
const ALIAS: Record<string, string> = {
    '역함수': '합성함수와역함수', '합성함수': '합성함수와역함수',
    // 12/9 '여러가지 이차 부등식 연립 이차 방정식 …' — 단원 이름이 아닌 말로 범위를 불렀다
    '이차부등식': '여러가지부등식', '연립이차부등식': '여러가지부등식', '연립부등식': '여러가지부등식',
    '삼차방정식': '여러가지방정식', '사차방정식': '여러가지방정식', '고차방정식': '여러가지방정식', '연립이차방정식': '여러가지방정식', '연립방정식': '여러가지방정식',
};
/** 공통수학2·수학(하)에서 '함수 파트/함수 단원 전부'가 가리키는 단원 묶음 */
export const FUNC_GROUP = ['함수', '합성함수와역함수', '유리함수', '무리함수'];
const FUNC_SUBJECTS = ['공통수학2', '수학(하)'];

const HANGUL = /[가-힣]/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 글자 사이 띄어쓰기를 허용하는 정규식('원의 방정식' = 원의방정식) */
const spaced = (name: string) => [...name].map(esc).join('\\s*');
const squeeze = (s: string) => s.replace(/\s+/g, '');

const NEG = '(빼|제외|내지마|내지말|내지않|말고|없이|넣지마|넣지말|안나오|삭제|지워|없애|제거)';
const FILL = '(은|는|을|를|이|가|도|부분|파트|단원|문제|문항|쪽|관련|들|좀|다|전부|[)\'"’”!.,?~])*';
const REASON = '(이|가)?(잖아|니까|라서|인데|이라)';
const KEEP_WORD = '(그대로|놔두|놔둬|바꾸지|유지|건드리지|냅두|냅둬)';

export type Mention = {
    unit: string; start: number; end: number;
    strong: boolean;   // 단원을 가리키는 말이 분명하다(3자 이상 이름이거나 '부분·파트·단원…'이 붙음)
    group: boolean;    // '함수 파트'처럼 함수 단원 묶음을 가리킨다
};

export const unitNamesOf = (catalog: ConceptCatalog) => [...new Set(Object.keys(catalog).map(t => t.split('|')[1]))];
export const subjectsOf = (catalog: ConceptCatalog) => [...new Set(Object.keys(catalog).map(t => t.split('|')[0]))];

/** 문장에 나온 단원 이름들(긴 이름부터, 겹치지 않게). 과목 이름 안의 글자(확률과통계의 '확률')는 세지 않는다 */
export function findMentions(text: string, catalog: ConceptCatalog): Mention[] {
    const units = unitNamesOf(catalog);
    let s = text;
    for (const sub of subjectsOf(catalog).sort((a, b) => b.length - a.length)) s = s.replace(new RegExp(spaced(sub), 'g'), m => ' '.repeat(m.length));
    const names: [string, string][] = [];
    for (const u of units) { names.push([u, u]); if (u.includes('의')) names.push([u.replace(/의/g, ''), u]); }
    for (const [a, u] of Object.entries(ALIAS)) if (units.includes(u)) names.push([a, u]);
    names.sort((a, b) => b[0].length - a[0].length);
    const taken: boolean[] = new Array(s.length).fill(false), out: Mention[] = [];
    for (const [name, unit] of names) {
        const re = new RegExp(spaced(name), 'g');
        let m: RegExpExecArray | null;
        while ((m = re.exec(s))) {
            const a = m.index, b = a + m[0].length;
            if (taken.slice(a, b).some(Boolean)) continue;
            // 두 글자 단원(함수·집합·명제…)은 다른 낱말의 뒷부분이면 단원이 아니다(삼차함수, 연속함수)
            if (name.length <= 2 && a > 0 && HANGUL.test(s[a - 1])) continue;
            for (let i = a; i < b; i++) taken[i] = true;
            const suffixed = /^\s*['"’”)\]]?\s*(파트|부분|단원|쪽|전부|전체|전범위|범위|문제|문항)/.test(s.slice(b, b + 12));
            out.push({ unit, start: a, end: b, strong: name.length >= 3 || suffixed, group: unit === '함수' && name === '함수' && suffixed });
        }
    }
    return out.sort((a, b) => a.start - b.start);
}

/** '빼/제외/내지 마'라고 한 단원 */
export function excludedIn(text: string, mentions: Mention[]): string[] {
    const out = new Set<string>();
    mentions.forEach((m, i) => {
        const stop = mentions[i + 1]?.start ?? text.length;
        const after = squeeze(text.slice(m.end, Math.min(stop, m.end + 18)));
        const before = squeeze(text.slice(Math.max(mentions[i - 1]?.end ?? 0, m.start - 8), m.start));
        if (new RegExp('^' + FILL + NEG).test(after)) out.add(m.unit);
        // '6번 빼 원의방정식이잖아' · '5번도 집합이니까 빼' — 까닭으로 든 단원
        else if (new RegExp('^' + REASON).test(after) && (new RegExp(NEG + '$').test(before) || new RegExp('^' + REASON + '[^가-힣]*' + NEG).test(after))) out.add(m.unit);
    });
    // '집합과 명제 단원에서 명제 부분만' — 묶어 부른 두 단원 가운데 '만'이 붙은 쪽만 남긴다
    for (let i = 0; i + 1 < mentions.length; i++) {
        const a = mentions[i], b = mentions[i + 1];
        if (!/^\s*(과|와|,|·|및)?\s*$/.test(text.slice(a.end, b.start))) continue;
        if (!/^\s*(단원|파트|부분)?\s*(에서|중에서|중에|중)/.test(text.slice(b.end, b.end + 10))) continue;
        const only = mentions.slice(i + 2).find(x => (x.unit === a.unit || x.unit === b.unit) && /^\s*['"’”]?\s*(부분|파트|단원)?\s*만/.test(text.slice(x.end, x.end + 8)));
        if (only) out.add(only.unit === a.unit ? b.unit : a.unit);
    }
    return [...out];
}

/** '함수는 그대로 놔두고', '함수 문제 바꾸지 말라고' — 손대지 말라고 한 단원 */
export function protectedIn(text: string, mentions: Mention[]): string[] {
    const out = new Set<string>();
    mentions.forEach((m, i) => {
        const stop = mentions[i + 1]?.start ?? text.length;
        if (new RegExp('^' + FILL + KEEP_WORD).test(squeeze(text.slice(m.end, Math.min(stop, m.end + 18))))) out.add(m.unit);
    });
    return [...out];
}

/** '난이도 3~8', '난이도는 2-7', '난이도 1부터 5까지' */
export function difficultyIn(text: string): [number, number] | null {
    const m = text.match(/난이도[는은도를가]?\s*(\d{1,2})\s*(?:부터|에서|~|∼|-|–)\s*(\d{1,2})/);
    if (!m) return null;
    const a = Number(m[1]), b = Number(m[2]);
    if (a < 1 || b > 10 || a > b) return null;
    return [a, b];
}

/** 교과서·출판사 이름은 학교가 아니다('비상교과서' → 학교 '비상'으로 걸려 0문항, 12/9) */
export const PUBLISHER = /^(비상|미래엔|천재|지학사|신사고|좋은책|동아|금성|교학사|씨마스|능률|YBM)/i;

const PARTICLE = /(으로|에서|부터|까지|이랑|하고|은|는|이|가|을|를|의|에|로|와|과|도|만|야)$/;

/** 범위의 한쪽 끝 말 → 그 과목의 단원 번호. 말끝(atEnd) 또는 말머리에 단원 이름이 있어야 한다. 흐린 말('방정식', '조합')은 들어 있는 단원 가운데 앞(first)·뒤를 고른다 */
function endpoint(seg: string, order: string[], catalog: ConceptCatalog, atEnd: boolean, first: boolean): number {
    const ms = findMentions(seg, catalog).filter(m => order.includes(m.unit));
    const tidy = (x: string) => x.replace(/\s|단원|부분|파트|쪽|['"’”]/g, '');
    // '이차 삼차 방정식부터' — 앞쪽 끝은 이차방정식이다(삼차방정식만 읽으면 이차방정식·이차함수가 빠진다)
    if (first && atEnd && /이차[\s,·]*(와|과|및)?\s*삼차\s*방정식\s*$/.test(seg) && order.includes('이차방정식')) return order.indexOf('이차방정식');
    const hit = atEnd ? [...ms].reverse().find(m => tidy(seg.slice(m.end)) === '') : ms.find(m => tidy(seg.slice(0, m.start)) === '');
    if (hit) return order.indexOf(hit.unit);
    const words = seg.trim().split(/\s+/).filter(Boolean);
    const tok = ((atEnd ? words[words.length - 1] : words[0]) || '').replace(PARTICLE, '');
    if (tok.length < 2 || /\d/.test(tok)) return -1;
    const cands = order.map((u, i) => (u.includes(tok) ? i : -1)).filter(i => i >= 0);
    if (!cands.length) return -1;
    return first ? cands[0] : cands[cands.length - 1];
}

/**
 * 'A부터 B까지', 'A~B' — 교육과정 순서로 A 와 B 사이 단원 전부.
 * subjects = 찾아볼 과목(강사가 말한 과목 → AI 가 고른 과목 순). 양 끝이 한 과목 안에서 다 읽혀야 한다.
 */
export function rangeIn(text: string, catalog: ConceptCatalog, subjects: string[]): { subject: string; units: string[] } | null {
    const full = text.match(/(.{1,30}?)\s*(?:부터|에서|~|∼)\s*(.{1,30}?)\s*까지/);
    const tilde = full ? null : text.match(/([가-힣A-Za-z0-9() ]{2,20})\s*[~∼]\s*([가-힣A-Za-z0-9() ]{2,20})/);
    const m = full || tilde;
    if (!m) return null;
    for (const subject of subjects) {
        const order = (SUBJECT_UNITS[subject] || []).filter(u => catalog[`${subject}|${u}`]);
        if (order.length < 2) continue;
        const i = endpoint(m[1], order, catalog, true, true), j = endpoint(m[2], order, catalog, !!full, false);
        if (i >= 0 && j >= 0 && i < j) return { subject, units: order.slice(i, j + 1) };
    }
    return null;
}

export type EditAsk = {
    removeNums: number[];   // 'N번 빼' 의 번호(시험지에 보이는 순서)
    keep: boolean;          // 담아 둔 문항은 두고 고치라는 말인가
    addWord: boolean;       // '추가/더/보태'
    count: number | null;   // 'N문제' 라고 한 수
    unusable: boolean;      // '이용할 수 없는 문항 제거' — 번호 없이는 못 고른다
};

/** 담아 둔 시험지를 고치는 말 — '6번 빼', '이 상태에 15문제 추가', '함수는 그대로 두고' */
export function editAsk(text: string): EditAsk {
    const removeNums: number[] = [];
    const re = /((?:\d{1,2}\s*[,·와과]\s*)*\d{1,2})\s*번(?:\s*(?:문제|문항))?/g;
    const hits: { nums: number[]; end: number; start: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) hits.push({ nums: (m[1].match(/\d{1,2}/g) || []).map(Number), start: m.index, end: m.index + m[0].length });
    hits.forEach((h, i) => {
        const tail = squeeze(text.slice(h.end, Math.min(hits[i + 1]?.start ?? text.length, h.end + 24)));
        if (/^(도|은|는|을|를|이|가|,|랑|하고)*[^0-9]{0,10}?(빼|제외|삭제|지워|없애|제거)/.test(tail)) removeNums.push(...h.nums);
    });
    const count = text.match(/(\d{1,2})\s*(문제|문항|개)/);
    return {
        removeNums: [...new Set(removeNums)].filter(n => n >= 1),
        keep: removeNums.length > 0 || /추가|보태|이\s*상태|여기에|그대로|바꾸지\s*(마|말)|놔두|놔둬|유지|건드리지|나머지는/.test(text),
        addWord: /추가|더|보태/.test(text),
        count: count ? Number(count[1]) : null,
        unusable: /(이용|사용)\s*할\s*수\s*없|못\s*쓰는/.test(text) && /(빼|제거|삭제|지워|없애)/.test(text),
    };
}

/** 단원 이름 → 그 단원을 찾을 '과목|단원'. 과목은 subjects(없으면 그 단원이 있는 모든 과목). '함수 파트'는 묶음으로 */
export function targetsFor(mentions: Mention[], catalog: ConceptCatalog, subjects: string[]): string[] {
    const out = new Set<string>();
    for (const m of mentions) {
        const units = m.group ? FUNC_GROUP : [m.unit];
        for (const u of units) {
            const inSubjects = subjects.filter(s => catalog[`${s}|${u}`] && (!m.group || FUNC_SUBJECTS.includes(s)));
            const where = inSubjects.length ? inSubjects : subjectsOf(catalog).filter(s => catalog[`${s}|${u}`] && (!m.group || FUNC_SUBJECTS.includes(s)));
            for (const s of where) out.add(`${s}|${u}`);
        }
    }
    return [...out];
}
