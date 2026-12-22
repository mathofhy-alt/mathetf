// [12/10] 'AI로 만들기' — 후보 문항을 AI 가 직접 읽고 요청에 맞는지 가린다.
//   그전에는 단원·태그·대표 유형·해설 앞 300자(수식 없음)만으로 골라, 세부 조건(「귀류법 '빈칸'」「원의 '접선의 방정식'」)이 빠졌다(시험 20요청 중 맞는 문항 49%).
//   재료는 question_statement.stem_eq / sol_eq (수식을 제자리에 둔 발문·해설, scripts/fill_statement.py 가 채운다).
import type { Candidate, ChatMeter, ChatPlan } from './chatPlan';
import { pickSpread } from './chatPlan';

export type ReadText = { stem: string; sol: string };
/** 문항 글 읽기 — withSol 이 false 면 발문만(가볍게 600개까지), true 면 해설([12/22] 발문은 앞에서 받은 것을 다시 쓰므로 안 줘도 된다) */
export type TextsOf = (ids: string[], withSol: boolean) => Promise<Map<string, ReadText>>;

/** 프로세스 안 누적(시험의 비용 계산용) */
export const judgeUsage = { calls: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, read: 0 };

const SYS = `너는 한국 고등학교 수학 교사다. 강사의 요청과 번호가 붙은 문항 목록(발문 + 해설 앞부분, 수식은 한글 수식 표기)을 받는다.
문항마다 요청한 주제·조건에 맞는지 점수를 매긴다.
- 2: 요청이 말한 주제와 세부 조건(문제 형식, 다루는 대상, 묻는 것)을 모두 갖춘 문제
- 1: 주제는 같지만 세부 조건 하나가 다르다(예: 「빈칸 채우기」를 원했는데 서술형 증명, 「접선의 방정식」을 원했는데 교점의 개수, 「사차함수」를 원했는데 삼차함수)
- 0: 다른 주제
규칙:
- 풀이 기법을 요청했으면(비율관계, 넓이 공식 등) 본풀이나 문제 구조가 그 기법이어야 2 다. 해설의 [별해]·[참고]·[다른 풀이]에만 나오면 1.
- 요청에 문제 형식이 있으면(빈칸 채우기, 서술형, 보기 ㄱㄴㄷ, 증명, 참·거짓 고르기) 형식이 다르면 1 이다. 문항 글의 box{ (가) }, □, (가)·(나)·(다)에 알맞은 것은 빈칸 채우기다. 「증명하시오」「서술하시오」로 끝나면 빈칸 채우기가 아니다.
- 요청이 「A에서 B 구하는 문제」꼴이면 B(묻는 것)가 맞으면 2 다. A 는 단원·배경이다.
- 개수·난이도·학년·출처 조건은 무시한다(다른 단계가 맞춘다).
- 그림을 못 보니, 글로 알 수 있는 만큼만 판단한다.
답은 번호 목록 두 개다. exact 에는 2 인 문항 번호를, near 에는 1 인 문항 번호를 모두 적는다. 0 인 문항은 적지 않는다.`;

const SCHEMA = {
    type: 'object', additionalProperties: false, required: ['exact', 'near'],
    properties: { exact: { type: 'array', items: { type: 'integer' } }, near: { type: 'array', items: { type: 'integer' } } },
};

async function callJudge(user: string): Promise<{ text: string; inTok: number; cached: number; outTok: number }> {
    const model = process.env.QB_CHAT_JUDGE_MODEL || 'gpt-4.1-mini';
    if (model.startsWith('gemini')) {
        const key = (process.env.GEMINI_API_KEY || '').trim();
        if (!key) throw new Error('AI 설정이 없습니다.');
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST', signal: AbortSignal.timeout(25_000),
            headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
            body: JSON.stringify({ systemInstruction: { parts: [{ text: SYS }] }, contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: SCHEMA } }),
        });
        if (!res.ok) throw new Error(`AI 응답 오류 (${res.status})`);
        const j = await res.json(); const u = j.usageMetadata || {};
        return { text: (j.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join(''), inTok: u.promptTokenCount || 0, cached: u.cachedContentTokenCount || 0, outTok: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) };
    }
    const key = (process.env.OPENAI_API_KEY || '').trim();
    if (!key) throw new Error('AI 설정이 없습니다.');
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST', signal: AbortSignal.timeout(25_000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, temperature: 0, messages: [{ role: 'system', content: SYS }, { role: 'user', content: user }], response_format: { type: 'json_schema', json_schema: { name: 'fit', strict: true, schema: SCHEMA } } }),
    });
    if (!res.ok) throw new Error(`AI 응답 오류 (${res.status})`);
    const j = await res.json();
    return { text: j.choices?.[0]?.message?.content || '{}', inTok: j.usage?.prompt_tokens || 0, cached: j.usage?.prompt_tokens_details?.cached_tokens || 0, outTok: j.usage?.completion_tokens || 0 };
}

/** 문항들이 요청에 맞는 정도(0·1·2). 판정에 실패한 묶음의 문항은 결과에 없다 */
export async function judgeFit(ask: string, items: { id: string; stem: string; sol: string }[], meter?: ChatMeter): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const chunks: typeof items[] = [];
    for (let i = 0; i < items.length; i += 20) chunks.push(items.slice(i, i + 20));   // 40개씩 주면 번호를 덜 적었다(홀짝 점화식 10개 요청에 3개만)
    await Promise.all(chunks.map(async chunk => {
        const body = chunk.map((x, i) => `[${i + 1}] ${x.stem.slice(0, 400)}\n  해설: ${x.sol.slice(0, 450)}`).join('\n');
        // [12/22] 묶음 하나가 실패(응답 오류·시간 초과)해도 나머지 묶음의 판정은 살린다 — 전에는 Promise.all 이 통째로 실패해
        //   이미 받은 판정까지 버리고 읽기 전 방식으로 돌아갔다. 실패한 묶음의 문항은 「안 읽은 것」으로 남는다(위 주석 그대로).
        if (meter) meter.judgeCalls++;
        let res;
        try { res = await callJudge(`강사의 요청: ${ask}\n\n문항 목록:\n${body}`); }
        catch (e) { if (meter) meter.judgeFailed++; console.error('[chatJudge] 묶음 판정 실패', (e as Error).message); return; }
        const { text, inTok, cached, outTok } = res;
        if (meter) { meter.tokIn += inTok; meter.tokCached += cached; meter.tokOut += outTok; }
        judgeUsage.calls++; judgeUsage.inputTokens += inTok; judgeUsage.cachedTokens += cached; judgeUsage.outputTokens += outTok; judgeUsage.read += chunk.length;
        // [12/10] 문항마다 점수를 받으니 AI 가 일부 번호를 빼먹어 같은 요청의 결과가 흔들렸다(꼭 맞는 것 3·6·10개) — 맞는 번호·가까운 번호 목록으로 받고, 안 적힌 것은 0
        let j: any;
        try { j = JSON.parse(text); } catch { return; /* 이 묶음은 판정 없음(안 읽은 것으로 남는다) */ }
        chunk.forEach(x => out.set(x.id, 0));
        for (const n of j.near || []) { const it = chunk[Number(n) - 1]; if (it) out.set(it.id, 1); }
        for (const n of j.exact || []) { const it = chunk[Number(n) - 1]; if (it) out.set(it.id, 2); }
    }));
    return out;
}

export type Refined = { chosen: Candidate[]; exact: number; near: number; rest: number; read: number };

/**
 * 후보를 읽고 골라 담는다. 맞는 것(2) → 가까운 것(1) → 아직 안 읽은 후보 → 아님(0) 순으로 채운다.
 * 읽을 후보는 요청 낱말이 발문에 많이 들어 있는 순으로 앞세운다(같으면 기존 순서). 실패하면 null — 부르는 쪽이 기존 방식으로 고른다.
 */
export async function refineByReading(ask: string, tokens: string[], cands: Candidate[], count: number, order: ChatPlan['order'], textsOf: TextsOf, meter?: ChatMeter): Promise<Refined | null> {
    if (cands.length <= 1) return null;
    const tj = Date.now();
    try {
        const pool = cands.slice(0, 600);
        const stems = await textsOf(pool.map(c => c.id), false);
        const toks = tokens.filter(w => w.length >= 2);
        const score = (id: string) => { const s = (stems.get(id)?.stem || '').replace(/\s+/g, ''); return toks.filter(w => s.includes(w)).length; };
        const ranked = pool.map((c, i) => ({ c, i, n: score(c.id) })).sort((a, b) => b.n - a.n || a.i - b.i).map(x => x.c);
        const R = Math.min(ranked.length, Math.max(60, Math.min(120, count * 4)));
        const top = ranked.slice(0, R);
        const texts = await textsOf(top.map(c => c.id), true);
        // [12/22] 발문은 위에서 받은 것을 다시 쓴다(같은 표·같은 행) — 라우트의 두 번째 조회는 해설만 받는다
        const stemOf = (id: string) => stems.get(id)?.stem || texts.get(id)?.stem || '';
        const fit = await judgeFit(ask.slice(0, 500), top.filter(c => stemOf(c.id)).map(c => ({ id: c.id, stem: stemOf(c.id), sol: texts.get(c.id)?.sol || '' })), meter);
        if (!fit.size) return null;
        const exact = top.filter(c => fit.get(c.id) === 2), near = top.filter(c => fit.get(c.id) === 1);
        // 아님(0)으로 본 문항도 맨 뒤에 남겨 둔다 — 판정이 인색하면 요청 개수를 못 채웠다(10개 요청에 3개). 예전 방식보다 적게 담지는 않는다
        const unread = ranked.filter(c => !fit.has(c.id)), zero = top.filter(c => fit.get(c.id) === 0);
        const a = pickSpread(exact, count, order);
        const b = a.length < count ? pickSpread(near, count - a.length, order) : [];
        const c = a.length + b.length < count ? pickSpread(unread, count - a.length - b.length, order) : [];
        const d = a.length + b.length + c.length < count ? pickSpread(zero, count - a.length - b.length - c.length, order) : [];
        const all = [...a, ...b, ...c, ...d];
        return { chosen: pickSpread(all, all.length, order), exact: a.length, near: b.length, rest: c.length + d.length, read: fit.size };
    } catch {
        return null;
    } finally {
        if (meter) meter.judgeMs += Date.now() - tj;   // [12/22] 문항 글 읽기 + 판정에 걸린 시간
    }
}

/** 읽고 고른 결과를 강사에게 알리는 말(전부 맞으면 빈 문자열) */
export function refinedNote(r: Refined): string {
    if (!r.chosen.length || r.exact === r.chosen.length) return '';
    if (!r.exact) return ` 문항을 읽어 보니 요청에 꼭 맞는 문항은 찾지 못해, 가까운 문항으로 담았어요.`;
    return ` 문항을 읽어 보니 요청에 꼭 맞는 것은 ${r.exact}개이고, 나머지 ${r.chosen.length - r.exact}개는 가까운 문항이에요.`;
}
