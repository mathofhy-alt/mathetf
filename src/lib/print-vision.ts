import { SUBJECT_UNITS } from '@/lib/curriculum';
import TAGS_BY_UNIT from '@/lib/print-tags.json';

// 전체 canonical 단원 목록 (Gemini가 이 중에서만 고르게)
const ALL_UNITS = Array.from(new Set(Object.values(SUBJECT_UNITS).flat()));

// [12/8] DB 문항의 핵심개념 태그는 정해진 목록이다(단원마다 15~50개, src/lib/print-tags.json — 그 단원에서 8문항 이상에 쓰인 것).
//   제미나이가 「사차방정식, 인수정리」처럼 지어낸 말은 DB 태그와 글자가 달라 못 쓴다 → 이 목록에서 고르게 한다(36문항 실측: DB 태그와 하나 이상 일치 81%).
const TAG_LINES = Object.entries(TAGS_BY_UNIT as Record<string, string[]>).map(([u, ts]) => `${u}: ${ts.join(', ')}`).join('\n');
const ALL_TAGS = new Set(Object.values(TAGS_BY_UNIT as Record<string, string[]>).flat());

export interface CropReading {
    text: string;        // 문제 전사/요약 (임베딩용)
    verbatim: string;    // 문제 원문 그대로(숫자·선지 포함) — 원본 문항 찾기용 (10/26)
    unit: string | null; // canonical 단원
    concepts: string[];  // 개념 태그(자유 서술)
    tags: string[];      // DB 표준 유형 태그(목록에서 고른 것만, 없으면 빈 배열) — 같은 유형 후보 찾기용 (12/8)
    difficulty: number | null;  // 1~10. 유사문제를 같은 난이도대에서 찾기 위함
}

/**
 * 크롭된 수학 문제 이미지를 Gemini 2.5 Pro 로 읽어 텍스트·단원·개념 추출.
 * (임베딩은 별도로 OpenAI 로 — DB 호환)
 */
export async function readCrop(imageBase64: string, mimeType = 'image/png'): Promise<CropReading> {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) throw new Error('GEMINI_API_KEY 가 설정되지 않았습니다.');

    const sys = `너는 한국 고등학교 수학 문제 이미지를 분석하는 전문가다. 주어진 이미지의 수학 문제를 보고 아래 JSON 형식으로만 답하라.
{
  "text": "문제의 핵심 내용을 한 문단으로 전사/요약 (수식은 자연어로 풀어 써라. 예: x의 제곱 더하기 ...). 유사문제 검색에 쓰일 것이므로 어떤 개념·유형인지 잘 드러나게.",
  "verbatim": "문제 원문을 빠짐없이 그대로. 숫자·문자·연산은 사진에 보이는 그대로(예: x^2+3x-4=0, f(x)=2^(x-1), 1/2). 선지 ①~⑤도 포함.",
  "unit": "아래 목록 중 가장 적합한 단원 하나",
  "concepts": ["핵심 개념/유형 2~4개"],
  "tags": ["아래 [단원별 유형 태그]에서 고른 단원의 태그 중 이 문제의 유형에 맞는 것 1~3개. 목록에 있는 글자 그대로, 가장 핵심인 것을 맨 앞에"],
  "difficulty": 난이도 1~10 정수
}
[난이도 기준] 1~3 기본 계산·공식 적용 / 4~5 평이한 3점 / 6~7 일반 4점(복합 개념) / 8~9 준킬러 / 10 킬러
이미지에 수학 문제가 없으면(머리글·이름·표지 등) text 를 빈 문자열로 둔다.
unit 은 반드시 다음 중에서만 고른다: ${ALL_UNITS.join(', ')}
[단원별 유형 태그]
${TAG_LINES}`;

    // 2026-08-22: gemini-2.5-flash → gemini-3.7-flash (thinkingLevel:'low').
    // 크롭 24문항(2010 가형·2009 나형)으로 단원 판정 정확도를 재본 결과:
    //   3.7-flash level=low   22/24 (92%) · 2.3~3.2초
    //   3.7-flash 생각 끔      21/24 (88%) · 2.6~3.1초
    //   2.5-flash 생각 끔      13/24 (54%) · 2.7~2.8초   ← 직전 설정
    //   2.5-flash 생각 켬       8/12 (67%) · 12.7초       ← 그 전 설정
    // 3.7 이 틀린 2건은 폐지단원(이중근호·이항연산)이라 후보 목록에 아예 없는 문항 —
    // 즉 고를 수 있는 것 중에서는 22/22 다. 더 빠르면서 더 정확하다.
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.7-flash:generateContent?key=${apiKey}`;
    // [11/6] 구글 쪽 연결이 끊기거나 멈출 때가 있다(170회 중 1회 ECONNRESET) — 18초씩 두 번까지. 운영 제한이 60초라 45초를 기다릴 수 없다
    const call = async () => {
        const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: sys }] },
            contents: [{ role: 'user', parts: [{ text: '이 수학 문제를 분석해줘.' }, { inlineData: { mimeType, data: imageBase64 } }] }],
            // thinkingLevel:'low' — 생각을 완전히 끄면(budget:0) 정확도가 조금 떨어지고,
            // 기본값으로 두면 크롭 한 장에 생각 토큰을 수천 개 써서 15초씩 걸린다.
            // 'low' 가 둘 다 잡는 지점이다(위 측정표 참고).
            generationConfig: { temperature: 0.1, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'low' } },
        }),
        signal: AbortSignal.timeout(18000),
        });
        if (!res.ok) throw Object.assign(new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`), { noRetry: res.status < 500 && res.status !== 429 });
        return res.json();
    };
    const data = await call().catch((e) => { if (e?.noRetry) throw e; return call(); });
    // [12/22] 사용량 기록 — 지시문에 태그 목록(약 9,800자)이 매번 실리는데 구글 자동 캐시가 걸리는지 알 기록이 없었다(입력·캐시 적중·생각 토큰)
    if (data?.usageMetadata) console.log('[print/vision] usage', JSON.stringify(data.usageMetadata).slice(0, 400));
    const out = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    let p: any = {};
    try { p = JSON.parse(out.replace(/^```(json)?\n?/i, '').replace(/\n?```$/i, '').trim()); } catch { }

    const unit = p.unit && typeof p.unit === 'string' ? p.unit.replace(/[\s#`"']/g, '') : null;
    // [12/8] 예전엔 여기서 1 을 뺐다(DB 난이도가 판정값에서 1 을 뺀 값이던 시절). 11/10 에 DB 쪽 1 빼기를 없앴는데 여기만 남아
    //   36문항 중 33문항을 실제보다 낮게(평균 -1.8) 읽었다 → 빼지 않는다.
    const diff: number | null = typeof p.difficulty === 'number' ? Math.max(1, Math.min(10, Math.floor(p.difficulty))) : null;
    return {
        text: String(p.text || ''),
        verbatim: String(p.verbatim || ''),
        unit: unit && ALL_UNITS.includes(unit) ? unit : (unit || null),
        concepts: Array.isArray(p.concepts) ? p.concepts.map((c: any) => String(c)) : [],
        tags: Array.isArray(p.tags) ? Array.from(new Set(p.tags.map((t: any) => String(t).replace(/^#+/, '').trim()).filter((t: string) => ALL_TAGS.has(t)))).slice(0, 3) as string[] : [],
        difficulty: diff,
    };
}
