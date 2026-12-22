/**
 * 프린트변형 「원본 문항」 찾기 (10/26 대표 — 회원 건의: 학교 프린트의 학력평가 문제는 원본·풀이를 먼저 주고 유사문제를 더하자).
 * 크롭 받아쓰기(verbatim)와 기출 발문(해설 뺀 content_xml)을 숫자 묶음·한글 3글자 묶음으로 양방향 비교(Dice)한다.
 * 10/25 시험: 원본 12개는 숫자 1.0·글자 0.917 이상으로 전부 1위, DB 에 없는 숫자 변형 10개는 숫자 최고 0.846·글자 0.98~1.0.
 *   → 원본 = 숫자 0.9↑ + 글자 0.85↑ / 같은 틀(숫자만 바뀐 기출) = 글자 0.9↑ 인데 숫자는 원본 기준 미달.
 */
const NUM = /\d+(?:\.\d+)?/g;

type Bag = Map<string, number>;
const bag = (items: string[]): Bag => {
    const m: Bag = new Map();
    for (const x of items) m.set(x, (m.get(x) || 0) + 1);
    return m;
};
const size = (b: Bag) => { let n = 0; b.forEach((v) => { n += v; }); return n; };
function dice(a: Bag, b: Bag): number {
    let common = 0;
    a.forEach((v, k) => { common += Math.min(v, b.get(k) || 0); });
    const total = size(a) + size(b);
    return total ? (2 * common) / total : 0;
}
// 시험지의 배점([5.1점])은 DB 발문에 없다 — 받아쓰기에서 빼고 숫자를 잰다(11/5 실제 스캔)
// 맨 앞 문제 번호도 빼고, 사진이 ₂Π₃·x²처럼 읽은 작은 숫자는 보통 숫자로 맞춘다
const SMALL = '₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹';
const plainDigits = (t: string) => t.replace(/[₀-₉⁰¹²³⁴-⁹]/g, (c) => String(SMALL.indexOf(c) % 10));
const nums = (t: string) => bag(plainDigits(t).replace(/^\s*\d{1,2}\s*[.)]\s*/, ' ').replace(/[\[(]?\d+(?:\.\d+)?\s*점[\])]?/g, ' ').match(NUM) || []);
const body = (t: string) => t.split(/[①②③④⑤]/)[0];
const grams = (t: string) => {
    const h = t.replace(/[^가-힣]/g, '');
    const out: string[] = [];
    for (let i = 0; i + 3 <= h.length; i++) out.push(h.slice(i, i + 3));
    return bag(out);
};

const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** content_xml 에서 해설(ENDNOTE)을 뺀 발문 — 수식(SCRIPT)은 숫자 비교에 필요해서 남긴다 */
export function stemOf(xml: string): string {
    const s = (xml || '').replace(/<ENDNOTE\b[\s\S]*?<\/ENDNOTE>/gi, '');
    // [12/8] 한글 수식에는 숫자가 한 글자씩 띄어 적힌 것이 있다({1 6} over {3}, 0 . 4 3 3 2 — DB 문항의 약 1%) → 붙여야 받아쓰기의 16·0.4332 와 같은 숫자가 된다
    //   (실측: 사관학교 문항 2개가 숫자 0.89·0.59 로 떨어져 원본이 '같은 틀'로만 잡혔다)
    const joinDigits = (m: string) => m.replace(/(\d)\s*\.\s*(?=\d)/g, '$1.').replace(/(\d)\s+(?=\d)/g, '$1');
    const withEq = s.replace(/<EQUATION\b[\s\S]*?<SCRIPT>([\s\S]*?)<\/SCRIPT>[\s\S]*?<\/EQUATION>/gi, (_, m) => ` ${joinDigits(m)} `);
    return unescape(withEq.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// [12/8] 숫자가 하나도 없는 문제(벡터·집합·명제의 ㄱㄴㄷ 등, DB 의 약 0.5%)는 숫자로 원본을 가릴 수 없다 → 수식의 문자(A, B, a, b …)로 대신 잰다.
//   받아쓰기는 LaTeX(\vec{AB}), DB 는 한글 수식(vec {rm AB})이라 명령어(\로 시작·소문자 두 글자 이상·LEFT 류)를 빼고 낱글자만 센다
const letters = (t: string) => bag(t.replace(/\\[a-zA-Z]+/g, ' ').replace(/(?<![A-Za-z])(LEFT|RIGHT|LEQ|GEQ|NEQ|OVER|SQRT|TIMES)(?![A-Za-z])/g, ' ').replace(/[a-z]{2,}/g, ' ').match(/[A-Za-z]/g) || []);

export type OriginalKind = 'original' | 'sameFrame';
export interface OriginalHit { id: string; kind: OriginalKind; numScore: number; textScore: number }

/** 후보 발문들 중 원본 1개(있으면)와 같은 틀(숫자 변형) 최대 2개 */
export function findOriginals(verbatim: string, stems: { id: string; stem: string }[]): OriginalHit[] {
    if (!verbatim || verbatim.length < 10) return [];
    const nv = nums(verbatim), gv = grams(verbatim);
    // 글이 거의 없는 계산 문제(「…의 값은? ①…」)는 글자 비교가 무의미 → 숫자만, 대신 더 엄격하게(숫자 6개 이상·0.95↑)
    const shortText = size(gv) < 5;
    if (shortText && size(nv) < 6) return [];
    const scored = stems.map(({ id, stem }) => ({ id, numScore: dice(nv, nums(stem)), textScore: shortText ? 0 : dice(gv, grams(stem)) }))
        .sort((a, b) => (b.numScore + b.textScore) - (a.numScore + a.textScore));
    const out: OriginalHit[] = [];
    // 짧은 계산 문제는 선지 숫자가 우연히 같을 수 있어 선지 앞 숫자도 같아야 원본(11/5 ₂Π₃+₃H₂ 가 선지 13~17 이 같은 조합 문제를 원본으로 잡았음)
    const nb = nums(body(verbatim)), byId = new Map(stems.map((x) => [x.id, x.stem]));
    //   글이 있는 문제도 발문 숫자가 달라지면 원본이 아니다(11/5 실제 스캔: 「곡선 위의 점 … 접선의 기울기」 선지만 같은 다른 학교 문제를 원본으로 잡았음)
    const bodyOk = (s: { id: string }, min: number) => dice(nb, nums(body(byId.get(s.id) || ''))) >= min;
    // 숫자 없는 문제: 글자가 거의 같고(0.95↑) 충분히 길며(3글자 묶음 12개↑) 후보 발문에도 숫자가 없고 수식 문자가 같으면(0.8↑) 원본
    const lv = letters(verbatim);
    const noNumOrig = (s: { id: string; textScore: number }) => size(nv) === 0 && size(gv) >= 12 && s.textScore >= 0.95
        && size(nums(byId.get(s.id) || '')) === 0 && (size(lv) === 0 ? size(letters(byId.get(s.id) || '')) === 0 : dice(lv, letters(byId.get(s.id) || '')) >= 0.8);
    const orig = scored.find((s) => shortText ? s.numScore >= 0.95 && bodyOk(s, 0.95) : (s.numScore >= 0.9 && s.textScore >= 0.85 && (size(nb) === 0 || bodyOk(s, 0.9))) || noNumOrig(s));
    if (orig) out.push({ ...orig, kind: 'original' });
    if (shortText) return out;   // 숫자만 다른 짧은 계산 문제는 '같은 틀'을 가릴 근거가 없다
    for (const s of scored) {
        if (out.filter((x) => x.kind === 'sameFrame').length >= 2) break;
        if (s.id === orig?.id) continue;
        // 글이 충분히 길고(짧은 상투 발문끼리 겹치는 것 방지) 숫자도 일부는 겹쳐야 같은 틀(10/25 숫자 변형 10개: 숫자 0.36~0.85)
        if (s.textScore >= 0.9 && s.numScore >= 0.3 && size(gv) >= 12) out.push({ ...s, kind: 'sameFrame' });
    }
    return out;
}

const numBags = new WeakMap<object, { id: string; b: Bag }[]>();
// [12/22] 풀마다 한 번만 만드는 숫자 묶음 — screenByNumbers 와 screen(숫자 갈래)이 같이 쓴다
function numBagsOf(pool: [string, string, string?][]): { id: string; b: Bag }[] {
    let rows = numBags.get(pool);
    if (!rows) { rows = pool.map(([id, , ns]) => ({ id, b: bag((ns || '').split(' ').filter(Boolean)) })); numBags.set(pool, rows); }
    return rows;
}
// [12/22] 한글 3글자 묶음을 숫자 하나로 — 한글 음절 11,172자라 세 자를 곱해도 2^53 안(약 1.39조)이라 겹치지 않는다
const HANGUL_FIRST = 0xAC00, HANGUL_LAST = 0xD7A3, HANGUL_N = HANGUL_LAST - HANGUL_FIRST + 1;
const gramKey = (a: number, b: number, c: number) => ((a - HANGUL_FIRST) * HANGUL_N + (b - HANGUL_FIRST)) * HANGUL_N + (c - HANGUL_FIRST);
/** 숫자 묶음이 가까운 순 n개 id — 글이 짧은 계산 문제는 같은 문장이 수백 개라 글자로는 상위에 못 든다(11/5 「의 전개식에서 의 계수는?」) */
export function screenByNumbers(verbatim: string, pool: [string, string, string?][], n: number): string[] {
    const nv = nums(verbatim);
    if (size(nv) < 5) return [];
    return numBagsOf(pool).map((r) => ({ id: r.id, s: dice(nv, r.b) })).filter((x) => x.s >= 0.7).sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.id);
}

/** 단원 전체 발문 [id, 글(수식 없음), 수식 숫자] 중 받아쓰기와 가까운 순 n개 id — 숫자 대조 전 1차 거르기.
 *  글이 있으면 한글 3글자 겹침, 글이 거의 없으면 숫자 겹침으로 고른다. */
export function screen(verbatim: string, pool: [string, string, string?][], n: number): string[] {
    const gv = grams(verbatim), nv = nums(verbatim);
    const byText = size(gv) >= 5;
    if (!byText && size(nv) < 6) return [];
    // [12/22] 점수는 예전과 똑같이 내되(Dice = 2×겹침 ÷ (받아쓰기 묶음 수 + 발문 묶음 수)) 계산만 가볍게 한다.
    //   예전엔 요청마다 풀의 모든 행(전체 풀이면 약 15만 행)에서 한글만 뽑은 새 문자열·3글자 조각·Map 을 다시 만들었다.
    //   글 갈래: 받아쓰기의 3글자 묶음만 숫자 열쇠로 들고, 발문은 글자 코드를 한 번 훑으며 겹침을 센다(문자열·Map 을 새로 만들지 않음).
    //   숫자 갈래: screenByNumbers 가 풀마다 한 번 만들어 두는 숫자 묶음(numBags)을 같이 쓴다(같은 식으로 만든 같은 묶음).
    let scored: { id: string; s: number }[];
    if (byText) {
        const sizeV = size(gv);
        const need = new Map<number, number>();   // 3글자 묶음(숫자 열쇠) → 칸 번호
        const cap: number[] = [];                 // 칸마다 받아쓰기에 나온 횟수
        gv.forEach((v, k) => { need.set(gramKey(k.charCodeAt(0), k.charCodeAt(1), k.charCodeAt(2)), cap.length); cap.push(v); });
        const seen = new Int32Array(cap.length);
        scored = pool.map(([id, text]) => {
            const t = text || '';
            seen.fill(0);
            let a = 0, b = 0, h = 0, common = 0;   // a·b = 바로 앞 한글 두 자, h = 지금까지 한글 수
            for (let i = 0; i < t.length; i++) {
                const c = t.charCodeAt(i);
                if (c < HANGUL_FIRST || c > HANGUL_LAST) continue;
                h++;
                if (h >= 3) {
                    const slot = need.get(gramKey(a, b, c));
                    if (slot !== undefined && seen[slot] < cap[slot]) { seen[slot]++; common++; }
                }
                a = b; b = c;
            }
            const total = sizeV + (h >= 3 ? h - 2 : 0);
            return { id, s: total ? (2 * common) / total : 0 };
        });
    } else {
        scored = numBagsOf(pool).map((r) => ({ id: r.id, s: dice(nv, r.b) }));
    }
    return scored
        .filter((x) => x.s >= (byText ? 0.5 : 0.6))
        .sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.id);
}
