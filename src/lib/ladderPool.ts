import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * 수업 사다리(/api/pro/ladder) 후보 읽기 (2026-12-22).
 *
 * 전에는 같은 단원 · 목표보다 쉬운 문항을 1,000행씩 차례로 전부 읽었다(큰 단원은 7쪽, 쪽당 약 140KB).
 * 그런데 사다리에 쓰이는 것은 「개념 태그가 목표와 겹치거나, 목표의 유사 목록에 들어 있는」 문항뿐이다.
 * 그 조건을 조회에 걸어 필요한 행만 읽는다 — 고르는 규칙·점수는 라우트에 그대로 있고, 여기서는 읽는 범위만 줄인다.
 *  - 태그 겹침: key_concepts(text[]) && 목표 태그 → PostgREST ov
 *  - 유사 목록: id in (풀이 유사 0.7 이상 또는 발문 유사 0.75 이상인 문항)
 * 두 조회를 동시에 보내 합친 뒤 id 순으로 줄 세운다(전과 같은 순서 — 점수가 같은 문항의 앞뒤가 바뀌지 않게).
 * 좁힌 조회가 실패하면 예전처럼 단원 전체를 읽는다.
 */

export type LadderRow = { id: string; unit: string | null; difficulty: any; key_concepts: any; subject: string | null; source_db_id: string | null };

export const LADDER_COLS = 'id, unit, difficulty, key_concepts, subject, source_db_id';
const PAGE = 1000;
const MAX_ROWS = 8000;

/** 태그 비교용 — 라우트와 같은 규칙('#' 을 떼고 앞뒤 공백 제거) */
export const ladderConcepts = (q: { key_concepts: any }): Set<string> => {
    const k = q.key_concepts;
    const arr = Array.isArray(k) ? k : typeof k === 'string' ? [k] : [];
    return new Set(arr.map((x: any) => String(x).replace(/^#/, '').trim()).filter(Boolean));
};

const baseQuery = (supabase: SupabaseClient, unit: string, targetId: string, td: number) =>
    supabase.from('questions').select(LADDER_COLS)
        .eq('work_status', 'sorted').eq('unit', unit).neq('id', targetId)
        // difficulty 는 text 칸 — lt('10') 은 글자 비교라 '2'~'9' 를 빠뜨린다(11/10 난이도 원상복구로 10점이 생김). 값 목록으로 고른다.
        .in('difficulty', Array.from({ length: td }, (_, i) => String(i)));

/** 예전 방식: 같은 단원 · 목표보다 쉬운 것 전부 */
export async function loadLadderPoolAll(supabase: SupabaseClient, unit: string, targetId: string, td: number): Promise<LadderRow[]> {
    const out: LadderRow[] = [];
    for (let from = 0; from < MAX_ROWS; from += PAGE) {
        const { data, error } = await baseQuery(supabase, unit, targetId, td).order('id').range(from, from + PAGE - 1);
        if (error) throw error;
        out.push(...((data || []) as LadderRow[]));
        if ((data || []).length < PAGE) break;
    }
    return out;
}

/** Postgres 배열 글자꼴 — 태그에 쉼표·중괄호가 들어 있어(「#Σ와등차수열,등비수열」) 원소마다 따옴표로 감싼다 */
const arrayLiteral = (items: string[]) => `{${items.map(s => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;

/**
 * 사다리에 쓰일 수 있는 후보만 읽는다.
 * @param target  목표 문항(태그를 여기서 꺼낸다)
 * @param simIds  목표의 유사 목록 중 사다리 조건을 넘는 문항 id(풀이 0.7 이상 또는 발문 0.75 이상)
 */
export async function loadLadderPool(supabase: SupabaseClient, target: LadderRow, td: number, simIds: string[]): Promise<LadderRow[]> {
    const unit = target.unit as string;
    try {
        // DB 의 태그는 전부 '#이름' 꼴(12/22 운영 203,644개 확인: '#' 없는 것·앞뒤 공백·'##' 0개). 그래도 '#' 유무 두 꼴과 목표의 원래 값을 모두 넣는다.
        const tagForms = new Set<string>();
        for (const raw of Array.isArray(target.key_concepts) ? target.key_concepts : []) {
            const s = String(raw), n = s.replace(/^#/, '').trim();
            if (!n) continue;
            tagForms.add(s); tagForms.add(n); tagForms.add(`#${n}`);
        }
        const byTags = async (): Promise<LadderRow[]> => {
            if (tagForms.size === 0) return [];
            const literal = arrayLiteral(Array.from(tagForms));
            const out: LadderRow[] = [];
            for (let from = 0; from < MAX_ROWS; from += PAGE) {
                const { data, error } = await baseQuery(supabase, unit, target.id, td).overlaps('key_concepts', literal).order('id').range(from, from + PAGE - 1);
                if (error) throw error;
                out.push(...((data || []) as LadderRow[]));
                if ((data || []).length < PAGE) break;
            }
            return out;
        };
        const bySimilar = async (): Promise<LadderRow[]> => {
            const out: LadderRow[] = [];
            for (let i = 0; i < simIds.length; i += 150) {   // 주소 길이 — 150개씩
                const { data, error } = await baseQuery(supabase, unit, target.id, td).in('id', simIds.slice(i, i + 150));
                if (error) throw error;
                out.push(...((data || []) as LadderRow[]));
            }
            return out;
        };
        const [a, b] = await Promise.all([byTags(), bySimilar()]);
        const merged = new Map<string, LadderRow>();
        for (const r of [...a, ...b]) merged.set(r.id, r);
        // uuid 의 DB 정렬(바이트 순)은 소문자 글자 비교와 같다 → 예전 order('id') 와 같은 순서
        return Array.from(merged.values()).sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    } catch (e) {
        console.error('[ladder] 좁힌 후보 조회 실패 → 단원 전체 읽기:', (e as Error)?.message);
        return loadLadderPoolAll(supabase, unit, target.id, td);
    }
}
