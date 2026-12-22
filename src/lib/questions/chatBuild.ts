/**
 * 'AI로 만들기' 한 번의 요청 처리 — 대화 → 조건 → 후보 → 문항 고르기 → 안내 문구 (2026-10-11).
 * 라우트(api/pro/chat-generate)와 대량 시험 스크립트(scratch/chat_eval.ts)가 같은 코드를 쓰려고 떼어 냈다.
 * DB 호출은 callTopic 으로 받는다(라우트 = 사용자 범위·제외 목록, 시험 = 전체).
 */
import { refineByReading, refinedNote, type TextsOf } from './chatJudge';
import { pickSpread, planFromChat, relevant, sanitizePlan, timeLeft, usageTotals, type Candidate, type ChatMeter, type ChatPlan, type ChatTurn, type ConceptCatalog, type TypeCatalog } from './chatPlan';
import { withTypes, type TypesOf } from './chatTypes';
import { FUNC_GROUP, PUBLISHER, difficultyIn, editAsk, excludedIn, findMentions, protectedIn, rangeIn, subjectsOf, targetsFor, unitNamesOf, type Mention } from './chatGuards';

export const CURRICULUM_PAIR: Record<string, string> = {
    '수학I': '대수', '대수': '수학I', '수학II': '미적분I', '미적분I': '수학II', '미적분': '미적분II', '미적분II': '미적분',
    '수학(상)': '공통수학1', '공통수학1': '수학(상)', '수학(하)': '공통수학2', '공통수학2': '수학(하)', '기하와벡터': '기하', '기하': '기하와벡터',
};

/** 2022 과정 과목 → 같은 단원이 들어 있는 2015 과정 과목 */
const OLD_SUBJECTS: Record<string, string[]> = { '공통수학1': ['수학(상)', '수학(하)'], '공통수학2': ['수학(상)', '수학(하)'], '대수': ['수학I'], '미적분I': ['수학II'], '미적분II': ['미적분'] };

export async function embedText(text: string): Promise<number[]> {
    const res = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${(process.env.OPENAI_API_KEY || '').trim()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'text-embedding-3-small', input: text }),
    });
    if (!res.ok) throw new Error(`임베딩 오류 (${res.status})`);
    const j = await res.json();
    usageTotals.embedTokens += j.usage?.total_tokens || 0;
    return j.data[0].embedding;
}

/**
 * 강사들이 쓰는 줄임말·숫자 표기를 목록 이름으로(10/11 100문장 시험: '미적분1' 을 2015 수학II 로 읽고, 과목을 말했는데도 짝 과목을 못 가렸다)
 */
export function normalizeAsk(t: string): string {
    // 공통수학을 먼저 — '공통수학2' 의 '수학2' 를 수학II 로 바꿔 버렸다(10/11 3차 시험)
    return t
        .replace(/공통\s*수학\s*1|공수\s*1/g, '공통수학1').replace(/공통\s*수학\s*2|공수\s*2/g, '공통수학2')
        .replace(/미적분\s*(1|Ⅰ|i)(?![0-9I])/gi, '미적분I').replace(/미적분\s*(2|Ⅱ|ii)(?![0-9I])/gi, '미적분II')
        .replace(/(?<!공통)수학\s*(1|Ⅰ)(?![0-9I])/g, '수학I').replace(/(?<!공통)수학\s*(2|Ⅱ)(?![0-9I])/g, '수학II')
        .replace(/(^|\s)수\s?1(?![0-9])/g, '$1수학I').replace(/(^|\s)수\s?2(?![0-9])/g, '$1수학II')
        .replace(/확통/g, '확률과통계').replace(/기벡/g, '기하');   // [11/10] DB 과목명이 '기하'로 통일됨
}
/** 강사가 콕 집은 과목(정규화한 말 기준) — 있으면 짝 과목을 붙이지 않는다. 긴 이름부터(미적분II 가 미적분으로 읽히지 않게) */
function namedSubjects(said: string, subjects: string[]): string[] {
    let rest = said; const found: string[] = [];
    for (const n of [...subjects].sort((a, b) => b.length - a.length)) {
        // [12/10] 두 글자 과목(기하·대수)은 다른 낱말 속이면 과목이 아니다 — 「산술기하평균」을 기하 과목으로 알아들어 이차곡선을 냈다
        const hit = n.length <= 2 ? new RegExp(`(?<![가-힣])${n}`).test(rest) : rest.includes(n);
        if (hit) { found.push(n); rest = rest.split(n).join(' '); }
    }
    return found;
}

const STOP = new Set(['문제', '문항', '쉬운', '어려운', '중간', '난이도', '킬러', '위주', '담아줘', '만들어줘', '시험지', '전부', '섞어서', '활용', '이용', '구하는', '구하기', '응용', '계산', '그래프', '기본', '정도', '대비', '범위', '전체', '아무', '단원']);
/** 요청 말 조각이 태그 이름에 들어 있는 정도로 태그를 찾는다. 두 조각 이상 겹치는 태그, 또는 4자 이상 한 조각이 3개 이하 태그에만 들어 있을 때 */
function lexicalTags(said: string, concepts: ConceptCatalog): string[] {
    const tokens = [...new Set(said.split(/[\s,.!?·/]+/).map(w => w.replace(/(으로|에서|부터|까지|이랑|하고|은|는|이|가|을|를|의|에|로|와|과|도|만)$/, '')).filter(w => w.length >= 2 && !STOP.has(w) && !/\d/.test(w)))];
    if (!tokens.length) return [];
    const all = [...new Set(Object.values(concepts).flatMap(o => Object.keys(o)))];
    const scored = all.map(t => ({ t, n: tokens.filter(w => t.replace(/[#\s]/g, '').includes(w)).length })).filter(x => x.n > 0);
    const max = Math.max(0, ...scored.map(x => x.n));
    if (max >= 2) return scored.filter(x => x.n === max).map(x => x.t).slice(0, 4);
    const strong = tokens.filter(w => w.length >= 4).map(w => all.filter(t => t.replace(/[#\s]/g, '').includes(w))).filter(l => l.length > 0 && l.length <= 3);
    return [...new Set(strong.flat())].slice(0, 4);
}

/** 숫자 뒤 '로/으로' — 3·6·10(삼·육·십)은 '으로' */
const ro = (n: number) => /(^|[^0-9])(3|6)$|0$/.test(String(n)) ? '으로' : '로';
const short = (t: string) => t.replace('|', ' ');
function scopeText(plan: ChatPlan) {
    const units = [...new Set(plan.targets.map(t => t.split('|')[1]))];
    const subjects = [...new Set(plan.targets.map(t => t.split('|')[0]))];
    if (units.length === 1) return `${subjects.join('·')} ${units[0]}`;
    // 단원이 많으면 과목으로 줄인다 — 34개 단원을 다 늘어놓은 답이 나갔다(10/12 실사용)
    return plan.targets.length <= 4 ? plan.targets.map(short).join(', ') : `${subjects.join('·')} ${units.length}개 단원`;
}

/** targets 안(또는 [] = 전체)에서 후보. withQuery=false 면 벡터 거리 없이(전체를 벡터로 훑지 않게) */
export type CallTopic = (plan: ChatPlan, targets: string[], query: number[] | null, skipped?: string[]) => Promise<Candidate[]>;

export type PlacedInfo = { unit: string; subject: string; difficulty: string | number };
/** 담아 둔 시험지를 고칠 때(12/10) — placed = 이 창이 담은 문항, cart = 시험지에 보이는 순서(직접 담은 문항 포함) */
export type EditContext = { placed: string[]; cart: string[]; infoOf: (ids: string[]) => Promise<Map<string, PlacedInfo>> };

export type BuildResult = { reply: string; plan: ChatPlan; by: string; chosen: Candidate[]; widened: boolean; edited?: boolean };

/** 문항 id → 개념 태그(태그별로 번갈아 담을 때만 쓴다) */
export type ConceptsOf = (ids: string[]) => Promise<Map<string, string[]>>;
/** 문항 id → 원본 문항 번호(시험지 한 회차를 통째로 담을 때 번호 순서로) */
export type NumbersOf = (ids: string[]) => Promise<Map<string, number>>;

const SPECIAL_SCHOOL = /^(평가원|수능|전국연합)$/;
const unitOf = (t: string) => t.split('|')[1], subjOf = (t: string) => t.split('|')[0];
const PARTICLES = /(으로|에서|부터|까지|이랑|하고|은|는|이|가|을|를|의|에|로|와|과|도|만)$/;
/** 단원을 늘어놓는 말에 딸려 오는 낱말 — 태그 이름과 겹쳐도 주제로 치지 않는다 */
const LIST_WORDS = new Set(['부분', '파트', '포함', '포함해서', '종류', '제외', '시험', '출제', '고르게']);
const tokensOf = (text: string) => [...new Set(text.split(/[\s,.!?·/()'"+]+/).map(w => w.replace(PARTICLES, '')).filter(w => w.length >= 2 && !STOP.has(w) && !/\d/.test(w)))];
const blank = (text: string, spans: { start: number; end: number }[]) => spans.reduce((s, m) => s.slice(0, m.start) + ' '.repeat(m.end - m.start) + s.slice(m.end), text);

/**
 * [10/17] 한 회차를 통째로 달라는 말인가 — '26년1중간중동고1학년'(대표). AI 가 매번 단원·난이도를 임의로 골라 20문항 시험에서 6개만 담았다.
 * 학교(모의고사 아님)·연도 하나·학기 하나가 정해졌고, 단원·난이도·유형 같은 좁히는 말이 없으면 그 회차 전부.
 */
function wholeExamAsk(plan: ChatPlan, said: string, unitHits: string[]): boolean {
    const f = plan.filters;
    const school = f.schools.filter(x => !SPECIAL_SCHOOL.test(x));
    if (!school.length || f.years.length !== 1 || f.semesters.length !== 1) return false;
    if (unitHits.length || plan.keywords.length) return false;
    return !/난이도|쉬운|어려운|킬러|준킬러|레벨|lv|단원|유형|비슷|변형|서술|서답|객관식|주관식|\d+\s*점/i.test(said);
}

export async function buildFromChat(rawMessages: ChatTurn[], conceptsAll: ConceptCatalog, maxCount: number, lastPlanRaw: ChatPlan | null, callTopicRaw: CallTopic, conceptsOf?: ConceptsOf, numbersOf?: NumbersOf, typeSupport?: { catalog: TypeCatalog; typesOf: TypesOf }, edit?: EditContext, scopeRaw?: string[], textsOf?: TextsOf, meter?: ChatMeter): Promise<BuildResult> {
    // [12/22] 읽고 거르기는 문항 글 조회 + 판정(제한 25초)이 든다 — 함수 제한(60초)까지 남은 시간이 모자라면 건너뛰고 읽기 전 방식으로 고른다.
    //   전에는 앞 단계가 늦어도 그대로 시작해, 넘기면 강사는 60초 뒤 오류만 보고 기록도 남지 않았다. 마감이 없으면(평가 스크립트) 항상 읽는다
    const readTexts = (): TextsOf | undefined => {
        if (!textsOf) return undefined;
        if (timeLeft(meter) < 27_000) { meter?.skipped.push('read'); return undefined; }
        return textsOf;
    };
    const messages = rawMessages.map(m => m.role === 'user' ? { ...m, content: normalizeAsk(m.content) } : m);
    const users = messages.filter(m => m.role === 'user').map(m => m.content);
    const said = users.join(' '), latest = users[users.length - 1] || '';
    /** 읽고 거를 때 AI 에게 보여 줄 요청 글 — 이번 말 + AI 가 정리한 주제 이름 */
    const askText = (plan: ChatPlan) => `${latest}${plan.topicLabel ? ` (주제: ${plan.topicLabel})` : ''}`;
    // [12/10] 화면에서 과목·단원을 먼저 골랐으면 그 범위 안에서만 찾는다 — AI 에 보내는 목록이 10만 토큰에서 수천 토큰으로 줄어 싸고 빠르다.
    // 말로 범위 밖 과목·단원을 꺼내면 고른 범위를 풀고 전체에서 찾는다
    // 화면은 2022 과정 과목만 보여 준다 — 같은 단원의 2015 과정 문항(미적분I ↔ 수학II, 공통수학1·2 ↔ 수학(상)·(하))도 함께 찾는다
    const pickedKeys = [...new Set((scopeRaw || []).flatMap(t => { const [s, u] = t.split('|'); return [t, ...(OLD_SUBJECTS[s] || []).map(o => `${o}|${u}`)]; }).filter(t => conceptsAll[t]))];
    const scopeSubjects = [...new Set(pickedKeys.map(t => t.split('|')[0]))];
    // [12/10] 단원을 골라 놓고 같은 과목 다른 단원의 주제를 말하면(명제만 고르고 「산술기하평균 5개 추가」) 그 과목 전체에서 찾는다 — 고른 단원에서 아무거나 담았다
    const subjKeys = Object.keys(conceptsAll).filter(t => scopeSubjects.includes(t.split('|')[0]));
    const lexSubj = pickedKeys.length && pickedKeys.length < subjKeys.length ? lexicalTags(latest, Object.fromEntries(subjKeys.map(t => [t, conceptsAll[t]]))) : [];
    const scopeKeys = lexSubj.length && !lexSubj.some(c => pickedKeys.some(t => conceptsAll[t]?.[c])) ? subjKeys : pickedKeys;
    const outside = scopeKeys.length > 0 && (namedSubjects(said, subjectsOf(conceptsAll)).some(s => !scopeSubjects.includes(s))
        // [12/10] 고른 과목에 없는 단원 이름(미적분I 를 고르고 「이차함수와 직선 사이 넓이」)은 주제 말이다 — 범위를 풀지 않는다
        || findMentions(said, conceptsAll).some(m => m.strong && !scopeKeys.some(t => t.split('|')[1] === m.unit)
            && scopeSubjects.some(sub => conceptsAll[`${sub}|${m.unit}`])));
    const scoped = scopeKeys.length > 0 && !outside;
    const concepts: ConceptCatalog = scoped ? Object.fromEntries(scopeKeys.map(t => [t, conceptsAll[t]])) : conceptsAll;
    const allUnits = unitNamesOf(concepts);
    // 직전 조건은 브라우저가 돌려보낸 것이다 — 목록 밖 값은 걸러서 쓴다
    const lastPlan = lastPlanRaw && typeof lastPlanRaw === 'object' ? sanitizePlan(lastPlanRaw, concepts, 50, typeSupport?.catalog) : null;
    const namedSaid = namedSubjects(said, subjectsOf(concepts));
    const named = namedSaid.length ? namedSaid : scoped ? scopeSubjects : [];
    // [12/10] 이어 말할 때 과목을 다시 말하지 않으면 직전 조건의 과목 안에서 — 대화가 길어져 '공통수학2'가 밀려나자 수학(하)가 섞였다
    const lock = !named.length && lastPlan ? [...new Set(lastPlan.targets.map(t => t.split('|')[0]))] : [];
    const subjPref = named.length ? named : lock;

    // [12/10] AI 가 자주 틀리는 말은 글자 규칙으로 직접 읽는다(chatGuards) — 빼라는 단원·손대지 말라는 단원·난이도 범위·번호
    const mentions = findMentions(latest, concepts);
    const exNow = excludedIn(latest, mentions), guarded = protectedIn(latest, mentions);
    const positive = mentions.filter(m => m.strong && !exNow.includes(m.unit));
    const want = positive.filter(m => !guarded.includes(m.unit));
    const expand = (ms: Mention[]) => [...new Set(ms.flatMap(m => m.group ? FUNC_GROUP : [m.unit]))];
    const back = expand(positive);   // 다시 내 달라고 한 단원은 제외 목록에서 푼다
    const carried = (Array.isArray(lastPlanRaw?.excludedUnits) ? lastPlanRaw!.excludedUnits! : []).filter(u => typeof u === 'string' && allUnits.includes(u) && !back.includes(u));
    const excluded = [...new Set([...carried, ...exNow])];
    const ask = editAsk(latest), diff = difficultyIn(latest);
    const exOnly = exNow.length > 0 && !positive.length && ask.count == null && !diff && !ask.addWord;   // '원의방정식 빼'만 말했다
    const multi = expand(positive).length >= 2;   // 단원을 여럿 늘어놓은 시험 범위 요청
    const clean = blank(latest, mentions.filter(m => exNow.includes(m.unit)));   // 빼라는 단원 이름은 주제 낱말로 세지 않는다
    const bareToks = tokensOf(blank(latest, mentions)).filter(w => !LIST_WORDS.has(w));

    let skip: string[] = [];
    const callTopic: CallTopic = async (p, t, q, s = []) => (await callTopicRaw(p, t, q, [...s, ...skip])).filter(c => !excluded.includes(c.unit));
    const dropEx = (p: ChatPlan) => {
        if (!excluded.length) return;
        p.targets = p.targets.filter(t => !excluded.includes(unitOf(t)));
        p.types = p.types.filter(t => !excluded.includes(t.unit));
        p.concepts = p.concepts.filter(c => Object.keys(concepts).some(t => !excluded.includes(unitOf(t)) && concepts[t][c]));
    };
    /** 직전 조건에서 빼라는 단원만 뺀 것 — 남는 단원이 없으면 null */
    const fromLast = (): ChatPlan | null => {
        if (!lastPlan) return null;
        const p: ChatPlan = { ...lastPlan, action: 'build', targets: [...lastPlan.targets], concepts: [...lastPlan.concepts], types: [...lastPlan.types], keywords: [...lastPlan.keywords], filters: { ...lastPlan.filters } };
        dropEx(p);
        return p.targets.length ? p : null;
    };

    // '이용할 수 없는 문항 제거'는 번호가 있어야 한다 — 통째로 다시 뽑아 버렸다(12/7)
    if (ask.unusable && !ask.removeNums.length && lastPlan)
        return { reply: '어떤 문항을 뺄지는 제가 가려낼 수 없어요. 시험지에서 뺄 문항 번호를 알려 주시면(예: "3번, 7번 빼 줘") 그 문항만 빼 드릴게요. 담아 둔 문항은 그대로 뒀어요.', plan: { ...lastPlan, excludedUnits: carried }, by: 'ask', chosen: [], widened: false };

    // ── 담아 둔 시험지를 고치는 말인가('6번 빼', '이 상태에 15문제 추가', '함수는 그대로 두고') ──
    const ed = edit && lastPlan && edit.placed.length ? edit : null;
    const info = ed ? await ed.infoOf(ed.placed) : new Map<string, PlacedInfo>();
    const placed = ed ? ed.placed.filter(id => info.has(id)) : [];
    let keep = placed.length > 0 && (ask.keep || exOnly || guarded.length > 0);
    const rm = new Set<string>(), handNums: number[] = [], numsDone: number[] = [];
    const wantUnits = expand(want);
    let addCount = 0, redo = false, byUnit = 0, redone = 0, capped = false;
    if (keep) {
        for (const n of ask.removeNums) { const id = ed!.cart[n - 1]; if (id && placed.includes(id)) { rm.add(id); numsDone.push(n); } else handNums.push(n); }
        const a = rm.size;
        for (const id of placed) if (excluded.includes(info.get(id)!.unit)) rm.add(id);
        byUnit = rm.size - a;
        // '명제 부분은 난이도 1~5로' — 그 단원만 새로 고른다
        redo = !ask.addWord && !ask.removeNums.length && wantUnits.length > 0;
        const b = rm.size;
        if (redo) for (const id of placed) if (wantUnits.includes(info.get(id)!.unit)) rm.add(id);
        redone = rm.size - b;
        const refill = /다른\s*(문제|문항|걸|거)로|바꿔|교체|대신|내라|내\s?줘|넣어|채워/.test(latest);
        addCount = ask.addWord ? (ask.count ?? 10)
            : redo ? (ask.count ?? (redone || 10)) + byUnit
            : exNow.length || (ask.removeNums.length && (refill || wantUnits.length)) ? rm.size : 0;
        const room = Math.max(0, maxCount - (placed.length - rm.size));
        capped = addCount > room;
        addCount = Math.min(addCount, room);
        if (!rm.size && !addCount && !guarded.length && !handNums.length) keep = false;   // 고칠 게 없다 — 평소처럼 새로 만든다
    }
    const keptIds = keep ? placed.filter(id => !rm.has(id)) : [];
    if (keep) skip = [...placed];   // 뺀 문항을 다시 넣지 않는다
    const asked = keep ? want : positive;

    // AI 에 보내는 목록: 과목을 알면 그 과목(과 2015·2022 짝 과목)만 — 못 고르면 전체 목록으로 한 번 더 묻는다
    const narrowTo = scoped ? [] : [...new Set((named.length ? named : lock).flatMap(s => [s, CURRICULUM_PAIR[s]]))];
    const narrowed: ConceptCatalog = Object.fromEntries(Object.entries(concepts).filter(([t]) => narrowTo.includes(subjOf(t))));
    const modelCat = Object.keys(narrowed).length ? narrowed : concepts;
    const typesFor = (cat: ConceptCatalog) => {
        if (!typeSupport) return undefined;
        const us = new Set(Object.keys(cat).map(unitOf));
        return Object.fromEntries(Object.entries(typeSupport.catalog).filter(([u]) => us.has(u)));
    };
    const askModel = async (sheetText: string) => {
        const lp = lastPlan ? { ...lastPlan, excludedUnits: excluded } : null;
        let p = await planFromChat(messages, modelCat, maxCount, lp, typesFor(modelCat), sheetText, meter);
        if (modelCat !== concepts && (p.action === 'ask' || (!p.targets.length && !p.keywords.length && !p.concepts.length && !p.types.length))) {
            // [12/22] 전체 목록으로 다시 묻기(제한 30초)는 남은 시간이 될 때만 — 모자라면 좁힌 목록의 답을 그대로 쓴다
            if (timeLeft(meter) > 31_000) p = await planFromChat(messages, concepts, maxCount, lp, typesFor(concepts), sheetText, meter);
            else meter?.skipped.push('replan');
        }
        return p;
    };

    const sheet = () => {
        const n = new Map<string, number>();
        for (const id of keptIds) n.set(info.get(id)!.unit, (n.get(info.get(id)!.unit) || 0) + 1);
        return `남길 문항 ${keptIds.length}개(${[...n].map(([u, c]) => `${u} ${c}`).join(', ') || '없음'}) · 새로 넣을 문항 ${addCount}개`;
    };

    const core = async (plan: ChatPlan): Promise<BuildResult> => {
        // 강사가 과목을 말하지 않았으면 2015·2022 짝 과목의 같은 단원을 같이 넣는다 — 프롬프트로 시켜도 가끔 한쪽만 골랐다(10/11 실측: 수학II 만)
        if (named.length) {
            const inNamed = plan.targets.filter(t => named.includes(subjOf(t)));
            // 과목만 말하고 단원을 안 정했으면(확통 전범위) 그 과목 모든 단원 — AI 가 [] 로 두면 전체 과목에서 골라 엉뚱했다(10/11 2차)
            plan.targets = inNamed.length ? inNamed : !plan.keywords.length && !plan.concepts.length ? Object.keys(concepts).filter(t => named.includes(subjOf(t))) : plan.targets;
        }
        let locked = false;
        if (lock.length) {
            const inLock = plan.targets.filter(t => lock.includes(subjOf(t)));
            if (inLock.length) { plan.targets = inLock; locked = true; }
        }
        // 학교 이름이 본문 키워드로 들어가면 엉뚱한 문항만 나온다('이의고' → 순열조합 2문항) — 학교 조건으로 옮긴다
        const schoolish = plan.keywords.filter(k => /^[가-힣]{2,8}(고|여고|외고|과고|고등학교)$/.test(k.replace(/\s+/g, '')));
        if (schoolish.length) {
            plan.keywords = plan.keywords.filter(k => !schoolish.includes(k));
            for (const k of schoolish) if (!plan.filters.schools.includes(k) && plan.filters.schools.length < 4) plan.filters.schools.push(k);
        }
        // [12/10] 교과서·출판사 이름이 학교 조건으로 걸려 0문항이 세 번 났다('비상교과서야')
        const pubs = plan.filters.schools.filter(x => PUBLISHER.test(x));
        if (pubs.length) {
            plan.filters.schools = plan.filters.schools.filter(x => !PUBLISHER.test(x));
            plan.unsupported = [plan.unsupported, ...pubs.map(x => `${x.replace(/교과서$/, '')} 교과서`)].filter(Boolean).join(', ');
        }
        plan.keywords = plan.keywords.filter(k => !plan.filters.schools.includes(k) && !PUBLISHER.test(k) && !/고등학교$|교과서/.test(k));
        if (diff) { plan.minDifficulty = diff[0]; plan.maxDifficulty = diff[1]; }
        // [12/10] 이어 말할 때 강사가 꺼내지 않은 단원이 끼어들었다('함수가 더 많아야 함' → 원의방정식 추가). 새 주제(유형·새 태그·새 키워드)가 가리키는 단원만 받는다
        if (lastPlan && lastPlan.targets.length && plan.targets.length && !namedSubjects(latest, subjectsOf(concepts)).length) {
            const lastUnits = new Set(lastPlan.targets.map(unitOf)), said2 = new Set(expand(mentions));
            const newKw = plan.keywords.some(k => !lastPlan.keywords.includes(k));
            const ok = (t: string) => lastUnits.has(unitOf(t)) || said2.has(unitOf(t)) || newKw || plan.types.some(x => x.unit === unitOf(t))
                || plan.concepts.some(c => !lastPlan.concepts.includes(c) && concepts[t]?.[c]);
            const kept = plan.targets.filter(ok);
            if (kept.length) plan.targets = kept;
            plan.concepts = plan.concepts.filter(c => plan.targets.some(t => concepts[t]?.[c]));
        }
        // [12/10] 'A부터 B까지', 'A~B' — 교육과정 순서로 사이 단원 전부('이차방정식부터 조합까지' → 두 단원만 나왔다)
        const rg = rangeIn(latest, concepts, [...new Set([...named, ...plan.targets.map(subjOf), ...(lastPlan?.targets.map(subjOf) || [])])]);
        if (rg) {
            plan.targets = rg.units.map(u => `${rg.subject}|${u}`);
            plan.concepts = []; plan.keywords = []; plan.types = []; plan.topic = ''; plan.topicLabel = '';
            plan.action = 'build';
        }
        // 모의고사·수능 문항은 DB 에 2022 과정 이름(대수·미적분I·미적분II·기하)으로 들어 있다 — '수능 미적분'·'고2 수학1' 처럼 콕 집어도 짝을 붙인다(10/12: 0문항)
        const mockScope = plan.filters.kinds.includes('mock') || plan.filters.schools.some(x => /평가원|수능|전국연합/.test(x));
        if ((mockScope || (!named.length && !locked)) && !/20(15|22)\s*(개정|과정)/.test(said)) {
            const add = plan.targets.map(t => { const [s, u] = t.split('|'); return `${CURRICULUM_PAIR[s]}|${u}`; }).filter(t => concepts[t] && !plan.targets.includes(t));
            plan.targets.push(...add);
        }
        // 고3 모의고사·수능 말투의 '공통' = 수학I·수학II(대수·미적분I) — 공통수학1·2(고1)로 읽어 0문항이 났다(10/12 실사용 '고3 평가원 공통')
        const mockTalk = /수능|평가원|모의|학평|고3/.test(said) || plan.filters.kinds.includes('mock') || plan.filters.grades.includes('고3');
        if (mockTalk && /공통(?!수학)/.test(said) && !/공통수학[12]/.test(said)) {
            const common = Object.keys(concepts).filter(t => /^(수학I|수학II|대수|미적분I)\|/.test(t));
            const kept = plan.targets.filter(t => common.includes(t));
            plan.targets = kept.length ? kept : common;
            plan.concepts = plan.concepts.filter(c => plan.targets.some(t => concepts[t]?.[c]));
            plan.unsupported = plan.unsupported.split(/[,·]/).map(x => x.trim()).filter(x => x && !/공통|선택/.test(x)).join(', ');
        }
        // 배점(2·3·4점) — 모의고사 원본 PDF 에서 읽어 question_points 표에 채웠다(10/13, 11,272문항). AI 가 빠뜨려도 말에 있으면 건다. 본문 키워드로 찾으면 0문항('3점배점')
        const pts = [...said.matchAll(/([234])\s*점(?!\s*대)/g)].map(m => Number(m[1]));
        plan.keywords = plan.keywords.filter(k => !/\d\s*점|배점/.test(k));
        if (pts.length && !plan.filters.points.length) plan.filters.points = [...new Set(pts)];
        if (plan.filters.points.length) {
            plan.filters.kinds = ['mock'];   // 배점은 모의고사·수능에만 있다(사관·경찰대·내신 없음)
            plan.unsupported = plan.unsupported.split(/[,·]/).map(x => x.trim()).filter(x => x && !/점|배점/.test(x)).join(', ');
        }
        // '대비'는 특정 회차 기출만 고르라는 조건이 아니다. 유형 선택에도 동일하게 적용한다.
        if (/대비/.test(said) && !/기출|나온|출제된/.test(said)) plan.filters.semesters = [];
        // [12/10] 단원을 여럿 늘어놓은 요청이 태그 하나·유형 하나로 좁혀졌다(5개 단원 요청 → '#무리함수의합성함수와역함수' 30문항). 단원 이름 말고 따로 짚은 주제가 있을 때만 좁힌다
        if (multi) {
            plan.types = [];
            plan.concepts = plan.concepts.filter(c => bareToks.some(w => c.replace(/[#\s]/g, '').includes(w)));
        }
        if (plan.action === 'ask' && asked.length) plan.action = 'build';
        dropEx(plan);
        if (plan.types.length && typeSupport) {
            // 유형은 태그·키워드·임베딩의 추정 대신 실제 대표 유형으로만 제한한다.
            const typeTargets = plan.targets.filter(t => plan.types.some(x => x.unit === unitOf(t)));
            plan.targets = typeTargets.length ? typeTargets : Object.keys(concepts).filter(t => plan.types.some(x => x.unit === unitOf(t)) && (!named.length || named.includes(subjOf(t))));
            const strict = { ...plan, action: 'build' as const, concepts: [], keywords: [], topic: '', fillRest: false };
            const seen = new Set<string>(), matches: Candidate[] = [];
            let failed = false;
            for (;;) {
                if (!strict.targets.length) break;
                const batch = await callTopic(strict, strict.targets, null, [...seen]);
                const fresh = batch.filter(c => !seen.has(c.id));
                if (!fresh.length) break;
                let assignments;
                try { assignments = await typeSupport.typesOf(fresh.map(c => c.id)); }
                catch { failed = true; break; }
                for (const c of fresh) seen.add(c.id);
                matches.push(...withTypes(fresh, assignments).filter(c => plan.types.some(t => t.unit === c.type?.unit && t.code === c.type.code)));
                // [12/10] 읽고 거를 땐 후보를 넉넉히(요청의 4배, 60~120개) 모은다 — 요청 개수만 차면 멈춰서 읽을 후보가 그때그때 달랐다(꼭 맞는 것 3·6·7개). 묶음은 4번까지
                if (matches.length >= (textsOf ? Math.max(60, Math.min(120, strict.count * 4)) : strict.count) || batch.length < 600 || seen.size >= 2400) break;
            }
            // [12/10] 그 유형 문항이 하나도 없으면('0개를 담았어요') 유형을 풀고 아래 주제 찾기로 넘어간다
            if (!failed && matches.length) {
                // [12/10] 유형 하나를 통째로 내면 세부 조건이 빠진다(「귀류법 빈칸」에 서술형 증명) — 후보를 읽고 맞는 것부터 담는다
                const txType = readTexts();
                const rf = txType ? await refineByReading(askText(plan), tokensOf(clean), matches, strict.count, strict.order, txType, meter) : null;
                const chosen = rf ? rf.chosen : pickSpread(matches, strict.count, strict.order);
                const label = strict.types.map(t => typeSupport.catalog[t.unit]?.find(d => d.code === t.code)?.name || `${t.unit} ${t.code}`).join('·');
                const missing = strict.count - chosen.length;
                const reply = `'${label}' 유형 문항 ${chosen.length}개를 단원·유형·난이도 순으로 담았어요.` +
                    (rf ? refinedNote(rf) : '') +
                    (missing > 0 ? ` 선택 자료와 조건 안에서 요청보다 ${missing}개 부족해요. 다른 유형은 보태지 않았어요.` : '') +
                    (strict.unsupported ? ` ('${strict.unsupported}' 조건은 아직 걸 수 없어 빼고 골랐어요.)` : '');
                return { reply, plan: strict, by: rf ? 'type+read' : 'type', chosen, widened: false };
            }
            // 유형 읽기가 실패하면 기존 주제 선택 흐름으로 돌아간다.
            plan.types = [];
        }
        if (plan.action === 'ask') return { reply: plan.reply, plan, by: 'ask', chosen: [], widened: false };

        // 강사 말에 단원 이름이 있으면 그 단원을 꼭 넣는다(10/11 6차: '이항정리 계수' → AI 가 다항식 단원을 골랐다. 실제는 확률과통계|이항정리)
        // [12/10] 이번에 한 말에서만 읽는다 — 앞 대화의 단원 이름까지 읽어 '원의방정식 빼'가 원의방정식 30문항이 됐다
        const unitHits = targetsFor(asked, concepts, subjPref).filter(t => !excluded.includes(unitOf(t)));
        if (unitHits.length && !plan.targets.some(t => unitHits.includes(t))) {
            plan.targets = unitHits;
            plan.concepts = plan.concepts.filter(c => unitHits.some(t => concepts[t]?.[c]));
        }
        if ((multi || lastPlan) && asked.length) {
            const subjNow = subjPref.length ? subjPref : [...new Set(plan.targets.map(subjOf))];
            for (const t of targetsFor(asked, concepts, subjNow)) if (!plan.targets.includes(t) && !excluded.includes(unitOf(t))) plan.targets.push(t);
        }
        // [12/10] '함수부분만!!!' — 이번 말에 다른 단원이 없으면 그 단원만(직전 조건의 명제가 따라붙었다)
        const onlyM = positive.filter(m => /^\s*['"’”]?\s*(부분|파트|단원|쪽)?\s*만/.test(latest.slice(m.end, m.end + 8)));
        if (!keep && onlyM.length && onlyM.length === positive.length) {
            const just = targetsFor(onlyM, concepts, subjPref.length ? subjPref : [...new Set(plan.targets.map(subjOf))]).filter(t => !excluded.includes(unitOf(t)));
            if (just.length) {
                plan.targets = just;
                plan.concepts = plan.concepts.filter(c => just.some(t => concepts[t]?.[c]));
            }
        }
        dropEx(plan);
        // 빼고 나니 단원이 없다 — 전체 단원에서 아무거나 고르지 않는다(빼라는 단원이 다시 섞인다)
        if (!plan.targets.length && excluded.length && !plan.keywords.length) {
            const f = fromLast();
            if (f) plan.targets = f.targets;
            else return { reply: `${excluded.join('·')} 단원을 빼면 남는 단원이 없어요. 어느 단원에서 낼지 알려 주세요.`, plan: { ...plan, action: 'ask' }, by: 'ask', chosen: [], widened: false };
        }

        // [10/17] 한 회차 통째로 — 단원·난이도·주제 없이 그 시험 문항 전부를 원본 번호 순서로(과목을 말했으면 그 과목만)
        if (!keep && wholeExamAsk(plan, said, unitHits)) {
            const only = named.length ? plan.targets.filter(t => named.includes(subjOf(t))) : [];
            const whole: ChatPlan = { ...plan, targets: only, concepts: [], keywords: [], topic: '', topicLabel: '', minDifficulty: 1, maxDifficulty: 10, fillRest: false };
            const all = await callTopic(whole, only, null);
            const nums = numbersOf && all.length ? await numbersOf(all.map(c => c.id)) : new Map<string, number>();
            const chosen = [...all].sort((a, b) => (nums.get(a.id) ?? 999) - (nums.get(b.id) ?? 999)).slice(0, maxCount);
            const fl = whole.filters;
            const tag = [fl.years.join('·') + '년', fl.grades.join('·'), fl.semesters.join('·'), fl.schools.join('·')].filter(Boolean).join(' · ');
            const reply = chosen.length
                ? `[${tag}] 이 시험 문항 ${chosen.length}개를 원래 번호 순서대로 담았어요.${all.length > maxCount ? ` (전체 ${all.length}개 중 ${maxCount}개까지만 담을 수 있어요.)` : ''}`
                : `[${tag}] 이 시험 문항을 찾지 못했어요. 학교 이름이나 연도·학기를 한 번 더 확인해 주세요.`;
            return { reply, plan: { ...whole, count: chosen.length || plan.count }, by: 'whole_exam', chosen, widened: false };
        }

        // 요청 글자와 태그 이름이 직접 겹치면 그 태그를 쓴다 — AI 가 태그를 못 고르거나 엉뚱한 단원을 골랐을 때(10/11 3차: '삼각함수 덧셈정리' → 0문항)
        // 단, AI 가 태그·키워드를 하나도 못 골랐을 때만, AI 가 고른 단원 안의 태그를 먼저(4차 시험: 넓게 적용했더니 '원의 접선' 을 이차곡선으로 엎었다)
        if (!plan.concepts.length && !plan.keywords.length && !multi && !rg) {
            const lex = lexicalTags(clean, concepts);
            const inside = lex.filter(c => plan.targets.some(t => concepts[t]?.[c]));
            if (inside.length) plan.concepts = inside;
            else if (lex.length && !plan.targets.length) {
                plan.concepts = lex;
                plan.targets = Object.keys(concepts).filter(t => lex.some(c => concepts[t][c]));
            }
        }
        // 미분·적분이 붙은 지수·로그·삼각함수는 미적분II(2015 미적분) — AI 가 수학I 지수함수 단원으로 자주 샜다(10/11 7차)
        if (/미분|도함수|적분/.test(said) && plan.targets.length && plan.targets.every(t => /^(수학I|대수)\|(지수|로그|삼각)/.test(t))) {
            const calc = /적분/.test(said) && !/미분/.test(said) ? '여러가지적분법' : '여러가지미분법';
            plan.targets = Object.keys(concepts).filter(t => /^(미적분II|미적분)\|/.test(t) && t.endsWith(calc));
            plan.concepts = plan.concepts.filter(c => plan.targets.some(t => concepts[t]?.[c]));
        }
        // 고른 태그 중 강사 말 조각이 하나도 안 들어간 태그는 뺀다 — 들어간 태그가 하나라도 있을 때만(10/11: '인수분해' → '#곱셈공식' 섞임)
        if (!multi && !rg) {
            const toks = tokensOf(clean);
            const has = (c: string) => toks.some(w => c.replace(/[#\s]/g, '').includes(w));
            if (plan.concepts.some(c => toks.some(w => w.length >= 3 && c.replace(/[#\s]/g, '').includes(w)))) plan.concepts = plan.concepts.filter(has);
            // 요청에 주제가 여럿인데 한쪽 태그가 통째로 빠졌으면 보탠다('치환적분 부분적분' → 부분적분 태그 0, 7차)
            const subj = new Set(plan.targets.map(subjOf));
            for (const w of toks.filter(w => w.length >= 4 && !plan.concepts.some(c => c.includes(w)))) {
                const add = [...new Set(Object.entries(concepts).filter(([t]) => !subj.size || subj.has(subjOf(t))).flatMap(([, o]) => Object.keys(o).filter(c => c.replace(/[#\s]/g, '').includes(w))))];
                if (add.length && add.length <= 6 && plan.concepts.length) {
                    plan.concepts.push(...add);
                    for (const t of Object.keys(concepts)) if (add.some(c => concepts[t][c]) && (!subj.size || subj.has(subjOf(t))) && !plan.targets.includes(t)) plan.targets.push(t);
                }
            }
            plan.concepts = [...new Set(plan.concepts)].slice(0, 8);
        }
        dropEx(plan);
        // 단원 이름 수준의 키워드는 범위를 좁히기만 한다('기하 벡터' → '벡터' 키워드 1문항, 10/11 3차) — 단원 이름에 들어 있는 말은 뺀다
        plan.keywords = plan.keywords.filter(k => { const kk = k.replace(/\s+/g, ''); return !plan.targets.some(t => { const u = unitOf(t); return u.includes(kk) || kk.includes(u); }); });

        // 화면에서 고른 범위가 있으면 단원을 못 정해도 그 범위 안에서(전체 단원에서 아무거나 고르지 않는다)
        if (scoped && !plan.targets.length && !plan.keywords.length) plan.targets = Object.keys(concepts).filter(t => !excluded.includes(unitOf(t)));
        // 주제 이름은 있는데 AI 가 발문 예시를 안 쓴 경우(10/11 '정적분으로 정의된 함수') — 강사가 쓴 문장 그대로라도 찾는다
        const te = Date.now();
        const query = plan.targets.length && (plan.topic || plan.topicLabel)
            ? await embedText((plan.topic || `${plan.topicLabel} ${said}`).slice(0, 1000)) : null;
        if (meter && query) meter.embedMs += Date.now() - te;   // [12/22] 임베딩 시간을 따로 남긴다

        // 단원도 키워드도 없으면(킬러 5개 아무 단원이나·조건만 있는 요청) 전체에서 조건(난이도·출처)으로 무작위
        const fetchCands = async () => {
            if (!plan.targets.length) return plan.keywords.length ? [] as Candidate[] : callTopic(plan, [], null);
            // [12/10] 범위가 넓으면 발문 유사 거리 계산이 DB 시간 초과가 났다(「정적분으로 정의된 함수」, 단원 14개) — 거리 없이 다시 받는다
            try { return await callTopic(plan, plan.targets, query); }
            catch (e) { if (!query || !/timeout/i.test(String(e))) throw e; return callTopic(plan, plan.targets, null); }
        };
        let cands = await fetchCands();
        // [12/10] 자료에 없는 학교를 조건으로 걸면 0문항만 되풀이했다('이의고 예상문제') — 학교 조건을 풀고 고른 뒤 그렇게 말한다
        let schoolNote = '';
        const lost = plan.filters.schools.filter(x => !SPECIAL_SCHOOL.test(x));
        if (!cands.length && lost.length && (plan.targets.length || !plan.keywords.length)) {
            const before = plan.filters;
            plan.filters = { ...before, schools: before.schools.filter(x => SPECIAL_SCHOOL.test(x)) };
            cands = await fetchCands();
            if (cands.length) schoolNote = ` '${lost.join('·')}' 기출에서는 조건에 맞는 문항을 찾지 못해 학교 조건 없이 골랐어요.`;
            else plan.filters = before;
        }
        // 태그가 여럿이면 태그마다 따로 받아 번갈아 — 한 덩어리로 받으면 많은 쪽으로 쏠렸다(치환적분+부분적분 → 부분적분 17개, 10/11 3차)
        //   (태그마다 DB 를 따로 부르면 동시 조회가 몰려 시간 초과가 났다(4차) — 한 번 받은 후보의 태그만 가볍게 읽어 나눈다)
        if (plan.concepts.length >= 2 && conceptsOf) {
            const hit = cands.filter(c => c.tag_hit);
            const tagsOf = await conceptsOf(hit.map(c => c.id));
            const per = plan.concepts.map(t => hit.filter(c => (tagsOf.get(c.id) || []).includes(t)));
            const seen = new Set<string>(), mixed: Candidate[] = [];
            for (let i = 0; per.some(l => l[i]); i++) for (const l of per) { const x = l[i]; if (x && !seen.has(x.id)) { seen.add(x.id); mixed.push(x); } }
            cands = [...mixed, ...cands.filter(c => !seen.has(c.id))];
        }
        // 풀이 기법 키워드(지렛대·비율관계…)는 여러 단원에 걸친다. 고른 단원 안에서 모자라면 전체 단원에서 키워드로 다시 찾는다
        // (10/11 '지렛대로 풀 수 있는 문제' → AI 가 물리 지렛대로 오해해 여러가지방정식을 골라 엉뚱한 문항. 실제는 평면좌표 등 197문항)
        let widened = false;
        // 단, 고른 단원에 키워드 문항이 하나라도 있으면 넓히지 않는다 — '최단거리' 가 경우의 수 격자 문제로 샜다(10/11 2차)
        if (plan.keywords.length && !cands.some(c => c.kw_hit)) {
            // [12/10] 과목을 말했으면 그 과목 안에서만 넓힌다 — 공통수학1 시험 범위 요청에 확률과통계 문항이 섞였다
            const wideIn = subjPref.length ? Object.keys(concepts).filter(t => subjPref.includes(subjOf(t)) && !excluded.includes(unitOf(t))) : [];
            const wide = (await callTopic(plan, wideIn, null)).filter(c => c.kw_hit);
            if (wide.length) {
                const have = new Set(cands.map(c => c.id));
                cands = [...cands.filter(c => c.kw_hit), ...wide.filter(c => !have.has(c.id)), ...cands.filter(c => !c.kw_hit)];
                widened = true;
            }
        }

        if (typeSupport && cands.length) {
            try { cands = withTypes(cands, await typeSupport.typesOf(cands.map(c => c.id))); }
            catch { /* 기존 난이도 분산 선택을 유지한다. */ }
        }
        let { list, by } = relevant(cands, plan.topic || !plan.topicLabel ? plan : { ...plan, topic: plan.topicLabel });
        // [12/10] 단원을 여럿 늘어놓았으면, 태그·키워드에 맞는 문항이 없는 단원은 단원 전체에서 고른다(태그 하나가 다른 단원을 통째로 지우지 않게)
        if (multi && /^(concept|keyword)/.test(by) && !widened) {
            const hitUnits = new Set(list.map(c => c.unit));
            const rest = cands.filter(c => !hitUnits.has(c.unit));
            if (rest.length) { list = [...list, ...rest]; by = 'unit'; }
        }
        let chosen = pickSpread(list, plan.count, plan.order);
        // [12/10] 여러 단원 시험 범위는 단원마다 고르게 — 유형이 많은 단원으로 쏠렸다(4개 단원 20문항 → 도함수의활용 14·부정적분 1)
        if (by === 'unit' && !widened) {
            const groups = new Map<string, Candidate[]>();
            for (const c of list) { if (!groups.has(c.unit)) groups.set(c.unit, []); groups.get(c.unit)!.push(c); }
            if (groups.size >= 2) {
                const order = plan.targets.map(unitOf);
                const names = [...groups.keys()].sort((a, b) => (order.indexOf(a) + 1 || 999) - (order.indexOf(b) + 1 || 999));
                const quota = new Map(names.map(u => [u, 0]));
                let left = Math.min(plan.count, list.length);
                while (left > 0) for (const u of names) { if (left > 0 && quota.get(u)! < groups.get(u)!.length) { quota.set(u, quota.get(u)! + 1); left--; } }
                const even = names.flatMap(u => pickSpread(groups.get(u)!, quota.get(u)!, plan.order));
                chosen = pickSpread(even, even.length, plan.order);
            }
        }
        // [12/10] 세부 주제 요청(태그·키워드·발문 유사)은 후보를 읽고 맞는 것부터 담는다 — 키워드가 [별해]에만 나오는 문항이 섞였다(비율관계)
        let readNote = '';
        const txTopic = textsOf && !multi && !rg && by !== 'unit' && list.length > 1 ? readTexts() : undefined;
        if (txTopic) {
            const rf = await refineByReading(askText(plan), tokensOf(clean), list, plan.count, plan.order, txTopic, meter);
            if (rf && rf.chosen.length) { chosen = rf.chosen; readNote = refinedNote(rf); by += '+read'; }
        }
        let filled = 0;
        if (chosen.length < plan.count && plan.fillRest) {
            const have = new Set(chosen.map(c => c.id));
            const rest = pickSpread(cands.filter(c => !have.has(c.id)), plan.count - chosen.length, plan.order);
            filled = rest.length;
            chosen = pickSpread([...chosen, ...rest], chosen.length + rest.length, plan.order);
        }

        const diffs = chosen.map(c => Number(c.difficulty)).filter(Boolean);
        const range = diffs.length ? (Math.min(...diffs) === Math.max(...diffs) ? `난이도 ${diffs[0]}` : `난이도 ${Math.min(...diffs)}~${Math.max(...diffs)}`) : '';
        const base = by.split('+')[0];
        const why = (base === 'keyword' ? `문제·해설에 '${plan.keywords.join("'·'")}' 표현이 나오는`
            : base === 'concept' ? `${plan.concepts.slice(0, 3).join(' ')}`
            : base === 'similarity' ? `'${plan.topicLabel || '요청 주제'}'와 발문이 가까운` : '')
            + (by.endsWith('+similarity') ? `(모자라 발문이 비슷한 문항도 보탬)` : '') + ' 문항';
        const fl = plan.filters, tags = [
            fl.years.length ? fl.years.join('·') + '년' : '', fl.kinds.map(k => ({ mock: '모의고사·수능', school: '학교 기출', special: '사관·경찰대' } as any)[k]).join('·'),
            fl.grades.join('·'), fl.semesters.join('·'), fl.schools.map(x => SPECIAL_SCHOOL.test(x) ? x : x + '(학교)').join('·'),
            fl.qtype === 'short_answer' ? '서답형' : fl.qtype === 'multiple_choice' ? '객관식' : '',
            fl.points?.length ? fl.points.join('·') + '점' : '',
        ].filter(Boolean);
        const orderText = chosen.some(c => c.type) ? '단원·유형·난이도 순으로' : plan.order === 'easy_to_hard' ? '쉬운 것부터' : plan.order === 'hard_to_easy' ? '어려운 것부터' : '섞어서';
        const unitsUsed = [...new Set(chosen.map(c => c.unit).filter(Boolean))];
        const where = widened || !plan.targets.length
            ? (unitsUsed.length <= 3 ? unitsUsed.join('·') : `${unitsUsed.slice(0, 3).join('·')} 등 ${unitsUsed.length}개 단원`)
            : scopeText(plan);
        let reply = chosen.length
            ? `${tags.length ? `[${tags.join(' · ')}] ` : ''}${where || '전체 단원'}에서 ${why.trim()} ${chosen.length}개를 ${range ? range + ro(Number(range.match(/\d+$/)![0])) + ' 고르게, ' : ''}${orderText} 담았어요.`
            : `${tags.length ? `[${tags.join(' · ')}] ` : ''}${plan.targets.length ? scopeText(plan) : '전체 단원'}에서 조건(난이도 ${plan.minDifficulty}~${plan.maxDifficulty})에 맞는 문항을 찾지 못했어요. 난이도나 범위를 넓혀 볼까요?`;
        if (chosen.length) reply += schoolNote + readNote;
        if (filled) reply += ` 주제에 딱 맞는 문항이 모자라 ${filled}개는 같은 단원의 다른 문항으로 채웠어요.`;
        if (plan.unsupported) reply += ` ('${plan.unsupported}' 조건은 아직 걸 수 없어 빼고 골랐어요.)`;
        const missing = plan.count - chosen.length;
        if (chosen.length && missing > 0 && !plan.fillRest) {
            reply += cands.length > chosen.length
                ? ` 요청하신 ${plan.count}개보다 ${missing}개 적어요. 나머지를 같은 단원의 다른 문항으로 채울까요?`
                : ` 범위 안에 문항이 ${chosen.length}개뿐이에요.`;
        }
        return { reply, plan, by, chosen, widened };
    };

    // ── 조건 정하기: 뺄 것만 말했으면 AI 없이 직전 조건에서 그것만 뺀다 ──
    let out: BuildResult | null = null;
    if (!keep || addCount > 0) {
        let plan = exOnly ? fromLast() : null;
        if (!plan) plan = await askModel(keep ? sheet() : '');
        if (keep) {
            plan.count = addCount;
            if (wantUnits.length) {
                // 새로 넣을 단원을 콕 집었다('함수 파트 15문제 추가') — 직전 유형·태그가 그 단원을 가리지 않게
                plan.targets = targetsFor(want, concepts, named.length ? named : [...new Set(lastPlan!.targets.map(subjOf))]);
                plan.types = plan.types.filter(t => wantUnits.includes(t.unit));
                plan.concepts = plan.concepts.filter(c => plan.targets.some(t => concepts[t]?.[c]));
                plan.action = 'build';
            } else if (!plan.types.length && !plan.keywords.length && !plan.concepts.length) {
                // 새로 넣을 단원을 말하지 않았다 — 뺀 문항과 같은 단원에서 채운다(없으면 직전 조건 전체)
                const f = fromLast();
                const gone = new Set([...rm].map(id => info.get(id)!.unit).filter(u => !excluded.includes(u)));
                const same = f ? f.targets.filter(t => gone.has(unitOf(t))) : [];
                // AI 가 단원을 따로 좁혔으면(직전 조건과 다르면) 그대로 따른다
                const carriedAll = !plan.targets.length || plan.targets.every(t => lastPlan!.targets.includes(t)) && lastPlan!.targets.every(t => plan!.targets.includes(t) || excluded.includes(unitOf(t)));
                if (f && carriedAll) { plan.targets = same.length ? same : f.targets; plan.action = 'build'; }
            }
        }
        out = await core(plan);
    }
    const exNote = exNow.length ? ` (${exNow.join('·')} 단원은 빼고 골랐어요.)` : '';
    if (!keep) {
        const o = out!;
        return { ...o, reply: o.reply + (o.chosen.length ? exNote : ''), plan: { ...o.plan, excludedUnits: excluded } };
    }

    // ── 담아 둔 시험지 고치기: 남길 문항 + 새 문항 ──
    const added = out?.chosen || [];
    const keptCands: Candidate[] = keptIds.map(id => ({ id, difficulty: info.get(id)!.difficulty, unit: info.get(id)!.unit, similarity: null, tag_hit: false, kw_hit: false }));
    const chosen = [...keptCands, ...added];
    const unitsText = (us: string[]) => us.length <= 4 ? us.join('·') : `${us.slice(0, 3).join('·')} 등 ${us.length}개 단원`;
    const addUnits = [...new Set(added.map(c => c.unit).filter(Boolean))];
    const ds = added.map(c => Number(c.difficulty)).filter(Boolean);
    const dText = ds.length ? `(난이도 ${Math.min(...ds)}~${Math.max(...ds)})` : '';
    const parts: string[] = [];
    if (numsDone.length) parts.push(`${numsDone.join('·')}번을 뺐어요.`);
    if (byUnit) parts.push(`${[...new Set(placed.filter(id => rm.has(id) && excluded.includes(info.get(id)!.unit)).map(id => info.get(id)!.unit))].join('·')} 문항 ${byUnit}개를 뺐어요.`);
    if (added.length) parts.push(redo ? `${unitsText(addUnits)} 문항은 ${added.length}개를 새로 골랐어요${dText}.`
        : ask.addWord ? `${unitsText(addUnits)}에서 ${added.length}개를 더 담았어요${dText}.`
        : `빠진 자리는 ${unitsText(addUnits)}에서 ${added.length}개로 채웠어요.`);
    if (out && out.by === 'ask') parts.push(out.reply);
    else if (addCount > added.length) parts.push(`조건에 맞는 문항이 모자라 ${addCount - added.length}개는 넣지 못했어요.`);
    if (capped) parts.push(`시험지에 담을 수 있는 문항 수가 꽉 차서 ${added.length}개까지만 넣었어요.`);
    if (handNums.length) parts.push(`${handNums.join('·')}번은 직접 담으신 문항이라 제가 뺄 수 없어요. 시험지에서 직접 빼 주세요.`);
    if (!rm.size && !added.length) parts.push('담아 둔 문항은 바꾸지 않았어요.');
    else parts.push(`${keptIds.length ? `나머지 ${keptIds.length}개는 그대로 뒀어요. ` : ''}지금 제가 담은 문항은 모두 ${chosen.length}개예요.`);
    const addPlan = out && out.by !== 'ask' ? out.plan : null;
    const merged: ChatPlan = {
        ...lastPlan!, action: 'build',
        targets: [...new Set([...lastPlan!.targets, ...(addPlan?.targets || [])])].filter(t => !excluded.includes(unitOf(t))),
        concepts: [], keywords: [], types: [], topic: '', topicLabel: '', unsupported: '',
        count: Math.max(1, chosen.length),
        minDifficulty: Math.min(lastPlan!.minDifficulty, addPlan?.minDifficulty ?? 10), maxDifficulty: Math.max(lastPlan!.maxDifficulty, addPlan?.maxDifficulty ?? 1),
        excludedUnits: excluded,
    };
    return { reply: parts.join(' '), plan: merged, by: `edit${addPlan ? '+' + out!.by : ''}`, chosen, widened: false, edited: true };
}
