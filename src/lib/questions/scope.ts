import mockLinks from './verified-mock-links.json';
import verifiedLinks from './verified-source-links.json';
import type { DbDescriptor } from './dbFilter';

// private: 회원 전용 개인DB(private_dbs, 10/6) — 그 회원 목록에만 붙고 '전체' 빠른길·공용 캐시에서는 빠진다
export type CatalogDb = DbDescriptor & { id: string; availability?: string; private?: boolean };
export type ScopeRule = { sources?: string[]; school?: string; grade?: string; year?: string; semesters?: string[]; semesterPrefix?: string; subjects?: string[] };
const mockSubjects = ['기하', '기하와벡터', '미적분II', '미적분', '확률과통계', '확률과 통계'];
export const unavailableDbs: Record<string, string> = {
};

// Audited source links identify an original paper, never a curriculum-wide subject alias.
export function toScopeRule(db: CatalogDb): ScopeRule {
    const source = db.source_db_id || (verifiedLinks as Record<string, string>)[db.id];
    // '|' 로 여러 묶음: 옛 고3 가형(2006~2009)은 공통 25 + 선택 5 가 묶음이 따로라 '가형 미분과적분' 개인DB = 공통|선택 (10/6)
    if (source) return { sources: source.split('|') };
    const rule: ScopeRule = { school: db.school };
    const grade = String(db.grade || '').replace('고', '');
    if (grade) rule.grade = ['1', '2', '3'].includes(grade) ? `고${grade}` : grade;
    const year = db.title?.match(/20\d{2}/)?.[0] || db.exam_year || db.year;
    if (year) rule.year = String(year);
    if (db.exam_type === '입학시험') rule.semesters = ['입학시험'];
    else if (['모의고사', '수능'].includes(db.exam_type || '')) {
        const month = String(db.semester || '').replace(/월.*$/, '');
        rule.semesters = [`${month}월`, `${month}월 모의고사`];
    } else if (db.semester) {
        const sem = String(db.semester).replace(/[^0-9]/g, '');
        const kind = db.exam_type?.includes('중간') ? '중간' : db.exam_type?.includes('기말') ? '기말' : '';
        if (kind) rule.semesters = [`${sem}학기${kind}`];
        else if (sem) rule.semesterPrefix = `${sem}학기`;
    }
    if (db.subject && !['전과정', '전과목'].includes(db.subject)) {
        rule.subjects = ['모의고사', '수능', '입학시험'].includes(db.exam_type || '') && mockSubjects.includes(db.subject)
            ? ['대수', '미적분I', db.subject] : [db.subject];
    }
    return rule;
}

export function resolveScope(catalog: CatalogDb[], requested: unknown, mockSlug?:unknown): ScopeRule[] {
    if (!Array.isArray(requested) || requested.length > 20000) throw new Error('선택한 자료 범위를 확인해주세요.');   // 11/3: 5000 → 20000 — 교과서 32권 연결한 회원은 묶음이 펼쳐져 공용 4,113 + 1,500 칸이 되어 저장이 막혔다
    const map = new Map(catalog.map(db => [db.id, db]));
    const ids = [...new Set(requested.map((db: any) => typeof db === 'string' ? db : db?.id))];
    const scopes=ids.map(id => {
        const db = map.get(id);
        if (!db) throw new Error('이용할 수 없는 자료가 포함되어 있습니다. 자료 목록을 새로 불러와 주세요.');
        if (unavailableDbs[db.id]) throw new Error(unavailableDbs[db.id]);
        return toScopeRule(db);
    });
    if(mockSlug){
        const link=typeof mockSlug==='string'&&Object.prototype.hasOwnProperty.call(mockLinks,mockSlug)?(mockLinks as Record<string,{source:string;grade?:string|null;dbIds:string[]}>)[mockSlug]:null;
        if(!link||!link.dbIds.every(id=>ids.includes(id)))throw new Error('선택한 모의고사 회차와 자료가 일치하지 않습니다. 회차 제한을 해제하거나 원래 자료를 선택해주세요.');
        return [{sources:[link.source],...(link.grade?{grade:link.grade}:{})}];
    }
    return scopes;
}

// [12/31] 문항 하나가 범위 규칙에 걸리는지 — SQL 함수 question_bank_candidates / question_bank_scope_ineligible 의 세 갈래와 같은 판정.
//   ⚠ 그쪽 규칙을 고치면 여기도 같이 고칠 것. (저장 API 가 고른 문항 최대 50개만 확인할 때 쓴다 — 전체 범위를 DB 에서 계산하지 않으려고)
//   SQL 과 같게: 학년·연도는 글자로 비교, 묶음 규칙(sources)은 학년만 더 본다.
export function scopeMatcher(rules: ScopeRule[]): (q: { source_db_id?: string | null; school?: string | null; grade?: unknown; year?: unknown; semester?: string | null; subject?: string | null }) => boolean {
    const bySource = new Map<string, ScopeRule[]>(), bySchool = new Map<string, ScopeRule[]>();
    const push = (m: Map<string, ScopeRule[]>, k: string, r: ScopeRule) => { const a = m.get(k); if (a) a.push(r); else m.set(k, [r]); };
    for (const r of rules) {
        if (r.sources) for (const s of r.sources) push(bySource, s, r);
        else if (r.school) push(bySchool, r.school, r);
    }
    const text = (v: unknown) => v == null ? null : String(v);
    return q => {
        const grade = text(q.grade);
        if (q.source_db_id && (bySource.get(q.source_db_id) || []).some(r => !r.grade || grade === r.grade)) return true;
        if (!q.school) return false;
        return (bySchool.get(q.school) || []).some(r =>
            (!r.grade || grade === r.grade)
            && (!r.year || text(q.year) === r.year)
            && (!r.semesters || (q.semester != null && r.semesters.includes(q.semester)))
            && (!r.semesterPrefix || (q.semester != null && q.semester.startsWith(r.semesterPrefix)))
            && (!r.subjects || (q.subject != null && r.subjects.includes(q.subject))));
    };
}
