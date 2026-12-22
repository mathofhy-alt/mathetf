import { stemOf } from '@/lib/print-original';

/**
 * 프린트 변형 「후보 다시 고르기」 (2026-12-08 대표).
 *
 * 프린트 문제가 DB 에 없으면 저장된 재정렬 목록을 쓸 수 없어 임베딩 순서 그대로 냈다. 실측(36문항·눈 채점 10문제, 후보 상위 5개):
 *   지금 방식 「딱 맞는 유형」 20% · 발문 임베딩+씨앗 38% · 표준 태그 36% · 세 갈래를 모아 제미나이가 고르면 64% (재정렬 목록 72%).
 * 좋은 후보는 세 갈래 모음 안에 이미 있고(완벽히 고르면 평균 1.60, 제미나이 1.56), 고르는 단계가 없었다.
 * 문제당 호출 1회·평균 4.4초(2~7.4초)가 더 든다 — 실패하거나 늦으면 null 을 돌려주고, 부른 쪽이 모은 순서 그대로 낸다.
 */

/** 후보 발문 — 해설을 뺀 본문(수식 포함)에서 한글 수식의 군더더기(it·rm·LEFT 등)를 지워 읽기 쉽게 */
export function rerankStem(contentXml: string, max = 500): string {
    return stemOf(contentXml)
        .replace(/(?<![A-Za-z])(it|rm|bold|LEFT|RIGHT|left|right)(?![A-Za-z])/g, ' ')
        .replace(/[`~]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const SYS = `너는 한국 고등학교 수학 교사다. 사진의 문제(원래 문제)와 아래 후보 문제들을 비교해, 학생에게 「유사문제」로 줄 만한 것을 고른다.
기준: ① 풀이의 핵심 아이디어·유형이 같을 것 ② 난이도가 비슷할 것(원래 문제보다 훨씬 쉬운 기본 문제는 제외) ③ 숫자만 다른 같은 틀이면 가장 좋다.
후보의 수식은 한글 수식 표기다(예: {a} over {b} 는 분수, leq 는 ≤).
JSON 으로만 답하라: {"pick": [가장 비슷한 순서로 후보 번호]}`;

/**
 * 사진과 후보 발문을 보여 주고 비슷한 순서로 후보 id 를 받는다. 실패·시간 초과면 null.
 * @param n 받을 개수(후보가 모자라면 있는 만큼)
 */
export async function rerankCandidates(
    imageBase64: string, mimeType: string, candidates: { id: string; stem: string }[], n: number, timeoutMs = 12000,
): Promise<string[] | null> {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey || candidates.length < 2) return null;
    const list = candidates.map((c, i) => `[${i + 1}] ${c.stem}`).join('\n');
    try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.7-flash:generateContent?key=${apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: SYS }] },
                contents: [{ role: 'user', parts: [{ text: `원래 문제는 사진이다. 후보 중 ${Math.min(n, candidates.length)}개를 골라라.\n\n후보:\n${list}` }, { inlineData: { mimeType, data: imageBase64 } }] }],
                generationConfig: { temperature: 0.1, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } },
            }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`Gemini ${res.status}`);
        const data = await res.json();
        // [12/22] 사용량 기록(사진 읽기와 같은 이유)
        if (data?.usageMetadata) console.log('[print/rerank] usage', JSON.stringify(data.usageMetadata).slice(0, 400));
        const out = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
        const pick = JSON.parse(out.replace(/^```(json)?\n?/i, '').replace(/\n?```$/i, '').trim())?.pick;
        if (!Array.isArray(pick)) return null;
        const ids: string[] = [];
        for (const x of pick) {
            const c = candidates[Number(x) - 1];
            if (c && !ids.includes(c.id)) ids.push(c.id);
        }
        return ids.length ? ids : null;
    } catch (e) {
        console.error('[print/rerank] 실패(무시):', String(e).slice(0, 120));
        return null;
    }
}
