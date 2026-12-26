// 화면에서도 쓰는 숫자라 서버 코드 없는 파일에 둔다 (qbPass.ts 는 서버 전용)
export const QB_PASS = {
    itemId: '7b0c6f2e-30da-4a5e-9c11-000000000030',   // 상품 고정 id (purchased_items.item_id)
    itemType: 'QB_PASS',
    title: '강사 이용권 30일',
    price: 29_000,
    salePrice: 29_000,    // 결제 가격. [10/8] 줄 그은 정가(39,000) 표시는 뺐다 — 판 적 없는 가격을 할인처럼 보이면 가짜 할인 소지(사용자 결정)
    days: 30,
    freePerWeek: 2,
    // [11/18 대표] 시험지는 최근 30일에 150장까지(공정 사용). 하루 100장 넘게 통째로 받아 간 회원이 나와서.
    // 이 시각 전에 산 이용권은 「무제한」으로 판 것이라 그 기간이 끝날 때까지 한도 없음(배포 시각으로 맞출 것).
    examsPer30Days: 150,
    // [11/27] 11/18 커밋이 배포되지 않고 남아 있다가 11/27 새벽 배포 — 그 사이(11/19~) 산 이용권도 「무제한」으로 팔렸으므로 실제 배포 직후로 옮김
    capFrom: '2026-11-27T02:30:00+09:00',
} as const;

/** 시험지는 주 2회, 프린트는 평생 체험, 예상문제는 한국 시간 일/주 한도. */
export const FREE_TRIAL = { exam: QB_PASS.freePerWeek, bundle: 2, predictDaily: 1, predictWeekly: 3, questions: 30, bundleQuestions: 20 } as const;
/** [12/9 대표] 프린트 변형 무료 체험은 건당 20문항까지 — 1회권·시험대비권(30문항)과 차이를 둔다. 21~30문항은 유료 건수로만 받는다. */
export const freeBundleOverMessage = (n: number) =>
    `무료 체험은 한 번에 ${FREE_TRIAL.bundleQuestions}문항까지 받을 수 있어요. 지금 ${n}문항을 고르셨으니 ${FREE_TRIAL.bundleQuestions}문항 이하로 줄여 주세요.\n(1회권·시험대비권은 한 번에 ${FREE_TRIAL.questions}문항까지 받을 수 있어요.)`;
/** [12/9] 프린트 변형·예상문제 한 번에 받는 문항 한도를 넘겼을 때 — 화면과 서버가 같은 말을 쓴다. 이 한도는 강사 이용권만 푼다. */
export const overLimitMessage = (n: number) =>
    `한 번에 ${FREE_TRIAL.questions}문항까지 받을 수 있어요. 지금 ${n}문항을 고르셨으니 ${FREE_TRIAL.questions}문항 이하로 나눠서 받아 주세요.\n(한 번에 ${FREE_TRIAL.questions}문항 넘게 받기는 강사 이용권에서만 됩니다. 1회권·시험대비권으로는 풀리지 않아요.)`;
export const BUNDLE_KEEP_DAYS = 30;
export const NAESIN_RULE_START = '2026-12-27T00:00:00+09:00';   // [12/26 대표] 「적용은 오늘 저녁 12시」 — 설명은 아래 QB_PAYWALL_START 옆
// [12/26 대표] 내신 = 이용권 전용이 되는 시각(NAESIN_RULE_START) 뒤에는 주 무료 횟수가 없다 — 차감 순서를 말하는 문구는 전부 이 함수를 쓴다.
export function naesinRuleOn(now = Date.now()) { return now >= naesinRuleStart(); }
export function naesinRuleStart() { return new Date(process.env.NEXT_PUBLIC_NAESIN_RULE_START || NAESIN_RULE_START).getTime(); }
export const examOrderCopy = () => naesinRuleOn()
    ? '모의고사·사관·경찰대만 담은 시험지는 횟수 제한 없이 무료이고, 내신 문제나 학교 양식이 들어가면 시험대비권 → 시험지 1장권 순서로 사용'
    : `시험지는 주 무료 ${FREE_TRIAL.exam}회 → 시험대비권 → 시험지 1장권 순서로 사용`;
export const PASS_SHEET = { itemId: '7b0c6f2e-30da-4a5e-9c11-000000000050', itemType: 'QB_SHEET', title: '시험지 1장권', price: 2_900, days: 30 } as const;
export const PASS_ONCE = { itemId: '7b0c6f2e-30da-4a5e-9c11-000000000001', itemType: 'QB_ONCE', title: '1회권', price: 2_900 } as const;
export const PASS_EXAM = { itemId: '7b0c6f2e-30da-4a5e-9c11-000000000014', itemType: 'QB_EXAM', title: '시험대비권 14일', price: 9_900, days: 14, bundles: 10 } as const;

/**
 * [10/8] 몇 개월 살지 고르기(사용자 요청). 개월마다 상품 번호가 따로 있다 — 한 주문에 같은 상품을 여러 줄 넣을 수 없어서.
 * 가격 = 한 달 가격 × 개월(할인 없음). 기간은 결제 줄을 이어 붙여 계산할 때 이 표의 days 를 쓴다(qbPass.passUntilFrom).
 */
export const QB_PASS_TERMS = [
    { months: 1, days: 30, itemId: '7b0c6f2e-30da-4a5e-9c11-000000000030' },
    { months: 3, days: 90, itemId: '7b0c6f2e-30da-4a5e-9c11-000000000090' },
    { months: 6, days: 180, itemId: '7b0c6f2e-30da-4a5e-9c11-000000000180' },
    { months: 12, days: 360, itemId: '7b0c6f2e-30da-4a5e-9c11-000000000360' },
] as const;
export const passTerm = (itemId: string) => QB_PASS_TERMS.find(t => t.itemId === itemId);
export const termPrice = (months: number) => QB_PASS.salePrice * months;
export const termTitle = (months: number) => `강사 이용권 ${months}개월`;

/** [10/8] 이용권 혜택 — 한 시험지 문항 수·보관함 개수(사용자 제안: 이용권 50·100). 문항 100은 저장 시간 실측 뒤 확정 */
export const QB_LIMITS = {
    free: { questions: 50, saved: 20 },
    pass: { questions: 100, saved: 50 },
} as const;

/**
 * [11/5 대표] 이용권 3단 — 받는 양·파일 형식으로 나눈다(가입 역할은 본인이 고르는 값이라 직업으로 못 막는다).
 */
export const SHEET_PLAN = { id: 'sheet' as const, name: PASS_SHEET.title, price: PASS_SHEET.price, unit: '1장', itemId: PASS_SHEET.itemId, get fit() { return naesinRuleOn() ? '내신 시험지를 한 장 만들 때' : '시험지 한 장을 더 만들 때'; }, get example() { return naesinRuleOn() ? '내신 문제나 학교 양식으로 시험지를 한 장 만들 때' : '이번 주 무료 횟수를 모두 쓴 뒤 시험지를 한 장 더 저장할 때'; },
    get lines() { return [`새 시험지 1장 저장 · 최대 ${QB_LIMITS.free.questions}문항`, '한글·PDF 둘 다 · 로고 없음', `구매 후 ${PASS_SHEET.days}일 안에 사용 (이후 소멸)`, `만든 시험지는 만든 뒤 ${BUNDLE_KEEP_DAYS}일 동안 다시 받기`, naesinRuleOn() ? '내신 문제·학교 양식 시험지에 사용 · 모의고사만 담으면 차감 없음 · 여러 장 구매하면 누적' : '이번 주 무료 횟수를 먼저 사용 · 여러 장 구매하면 누적']; } };
export const PASS_PLANS = [
    { id: 'once', name: '1회권', price: PASS_ONCE.price, unit: '1건', itemId: PASS_ONCE.itemId, fit: '이번 한 번만 필요한 분께 맞아요', example: '내일 볼 프린트와 비슷한 문제만 풀어 보고 싶을 때',
      lines: [`프린트 변형 1건 (PDF·한글, ${BUNDLE_KEEP_DAYS}일 동안 다시 받기)`, `건당 최대 ${FREE_TRIAL.questions}문항`, '로고 없음', '사용 전 기간 제한 없음 · 시험지 만들기·예상문제에는 쓸 수 없어요'] },
    { id: 'exam', name: '시험대비권', price: PASS_EXAM.price, unit: `${PASS_EXAM.days}일`, itemId: PASS_EXAM.itemId, fit: '시험 전 2주, 시험지와 학교 프린트를 함께 준비할 때 맞아요', example: '기말 2주 전, 반별 시험지와 학교 프린트 비슷한 문제를 같이 준비할 때',
      lines: [`시험지 만들기·프린트 변형 합쳐 ${PASS_EXAM.bundles}건 · 한글/PDF · ${BUNDLE_KEEP_DAYS}일 다시 받기 · 예상문제 제한 없음`, `시험지 최대 ${QB_LIMITS.free.questions}문항 · 프린트 건당 최대 ${FREE_TRIAL.questions}문항`, `만든 뒤 ${BUNDLE_KEEP_DAYS}일 동안 다시 받기 (추가 차감 없음)`, '로고 없음', examOrderCopy(), '예상문제는 이용 기간 중 횟수 제한 없음 (PDF) · 건수 차감 없음', `${Math.ceil(PASS_EXAM.price / PASS_ONCE.price)}건 이상 쓰신다면 1회권보다 유리해요`] },
    { id: 'teacher', name: '강사 이용권', price: QB_PASS.salePrice, unit: `${QB_PASS.days}일`, itemId: QB_PASS.itemId, fit: '수업 자료를 자주 만들고 고쳐 쓰는 분께 맞아요', example: '반별 시험지와 숙제를 매주 만들 때', lines: [] as string[] },
] as const;
export type PassPlanId = (typeof PASS_PLANS)[number]['id'] | 'sheet';

/**
 * [10/8] 유료화 시작 시각(사용자 결정: 다음 주 월요일 0시). 그 전에는 시험지 만들기 제한 없이 무료·이용권 판매 안 함.
 * 이 시각이 지나면 배포 없이 저절로 주 2회 제한·이용권 판매가 켜진다. 미루려면 이 값만 바꿔 배포.
 */
export const QB_PAYWALL_START = '2026-10-12T00:00:00+09:00';
export const paywallOn = (now = Date.now()) => now >= new Date(QB_PAYWALL_START).getTime();

/**
 * [12/26 대표] 내신 = 이용권 전용으로 바뀌는 시각. 이때부터 주 무료 2회가 없어지고, 모의고사·사관·경찰대만 담은 시험지는 횟수 제한 없이 무료다.
 *   이 시각 전에 산 시험대비권·시험지 1장권은 「주 무료 횟수 먼저」를 보고 산 것이라, 그 이용권이 살아 있는 동안은 옛 규칙(주 무료 2회)을 그대로 쓴다.
 *   환경 변수 NEXT_PUBLIC_NAESIN_RULE_START 가 있으면 그 값을 쓴다(개발 서버 시험용 — 화면·서버가 같이 본다).
 *   ⚠ 켜기 전에 DB 함수 save_plan_exam_item_v2 가 운영에 있어야 한다(supabase/migrations/20261226_naesin_pass_only.sql).
 */
// (값은 위 BUNDLE_KEEP_DAYS 아래에 있다 — PASS_PLANS 가 파일을 읽는 순간 examOrderCopy() 를 부르므로 그보다 먼저 정해져 있어야 한다)


export const PLAN_COPY = {
    expired: `만든 지 ${BUNDLE_KEEP_DAYS}일이 지나 다시 받을 수 없어요.`,
    exhausted: `시험지 1장권 ${PASS_SHEET.price.toLocaleString('ko-KR')}원·시험대비권 ${PASS_EXAM.price.toLocaleString('ko-KR')}원(${PASS_EXAM.days}일, 시험지·프린트 합쳐 ${PASS_EXAM.bundles}건)·강사 이용권 ${QB_PASS.salePrice.toLocaleString('ko-KR')}원으로 계속 만들 수 있어요. 원본 제보로 포인트도 받을 수 있어요.`,
    predict: `무료 예상문제는 한국 시간 기준 하루 ${FREE_TRIAL.predictDaily}회·주 ${FREE_TRIAL.predictWeekly}회(월요일 0시 시작)까지 받을 수 있어요. 기간 중인 시험대비권·강사 이용권 회원은 횟수 제한이 없어요. 1회권은 해당하지 않아요.`,
};
