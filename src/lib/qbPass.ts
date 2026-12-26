import { createAdminClient } from '@/utils/supabase/server-admin';
import { hasSchemaCapability } from './schemaCapabilities';

/**
 * 시험지 만들기 이용권 (2026-10-07, 브랜치 redesign-2026 — 배포 시점은 사용자가 결제와 묶어 정한다)
 *
 * - 강사 이용권: 30일, 29,000원. 결제는 기존 포트원 주문(item_type 'QB_PASS')을 그대로 쓴다 — 정기결제 계약이 필요 없다.
 *   이용 기간은 purchased_items 의 QB_PASS 줄을 시간순으로 이어 붙여 계산한다(기간 중에 또 사면 끝에 30일이 붙는다).
 * - 무료·1회권·시험대비권: planAccess.ts (시험대비권은 시험지·프린트 합산, 예상은 기간 중 무제한).
 * - 숫자(가격·무료 횟수)는 qbPassConfig.ts 한 곳에서 바꾼다(사용자 고민 중).
 */
import { QB_PASS, PASS_EXAM, PASS_ONCE, PASS_SHEET, passTerm, paywallOn, naesinRuleOn, naesinRuleStart } from './qbPassConfig';
import { computeAccess, predictWindows, planFeature, type Access, type PlanCharge, type UseKind } from './planAccess';
export { QB_PASS };

export const PLAN_FEATURES = ['plan_free_exam', 'plan_free_bundle', 'plan_free_predict', 'plan_exam_exam', 'plan_exam_bundle', 'plan_exam_predict', 'plan_once_bundle', 'plan_sheet_exam', 'plan_teacher_exam', 'plan_open_exam'];
const ADMIN_EMAIL = 'mathofhy@naver.com';
const DAY = 86_400_000;

export type PassStatus = Access & {
    unlimited: boolean;          // 강사 이용권이 있거나 운영자, 또는 유료화 시작 전(누구나)
    paywall: boolean;            // 유료화가 켜졌나(QB_PAYWALL_START 이후)
    admin: boolean;
    naesinRule: boolean;         // [12/26] 내신 = 이용권 전용 규칙이 켜졌나(NAESIN_RULE_START 이후)
    naesinOpen: boolean;         // 내신 문항을 보고 담을 수 있나 — 규칙 전이면 누구나, 뒤에는 살아 있는 이용권(강사·시험대비권·안 쓴 1장권)·운영자
    legacyFree: boolean;         // 규칙 전에 산 시험대비권·1장권이 살아 있다 → 그동안은 내신도 주 무료 횟수를 먼저 쓴다
    passUntil: string | null;    // 이용권 끝나는 시각(ISO)
    freePerWeek: number;
    usedThisWeek: number;
    resetsAt: string;
    freeLeft: number;            // 지금 시험지를 저장할 수 있는 무료 횟수
    price: number;
    days: number;
    offer: Offer;
    viewers: number | null;    // 최근 30분 동안 시험지 만들기 화면에 들어온 사람(방문 단위). 3명 미만이면 null
    teacherCap: { used: number; limit: number; nextAt: string | null } | null;   // [11/18] 강사 이용권 시험지 30일 한도(한도 적용 대상일 때만)
};

export type Offer = { price: number; listPrice: number };

/** 지금 가격 — 출시 할인가(salePrice), 정가(price)는 줄 그어 보여 준다. 결제 주문도 이걸로 서버가 정한다. */
export async function currentOffer(): Promise<Offer> {
    return { price: QB_PASS.salePrice, listPrice: QB_PASS.price };
}

/** 최근 30분 동안 시험지 만들기 화면에 들어온 사람 수(운영 사이트 qb_enter, 방문 단위로 중복 제거). 3명 미만이면 null */
export async function recentViewers(): Promise<number | null> {
    const since = new Date(Date.now() - 30 * 60_000).toISOString();
    const { data, error } = await createAdminClient().from('question_bank_events').select('session_id')
        .eq('event', 'qb_enter').gte('created_at', since).limit(2000);
    if (error) return null;
    const n = new Set((data || []).map(r => r.session_id).filter(Boolean)).size;
    return n >= 3 ? n : null;
}

/** 결제 기록을 이어 붙여 이용권 끝나는 시각 */
export function passUntilFrom(purchases: { created_at: string; item_id?: string | null; plan_ends_at?: string | null }[]): Date | null {
    let until = 0;
    for (const p of [...purchases].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
        const at = new Date(p.created_at).getTime();
        // Installed SQL freezes each purchase's extension. Removing an earlier
        // purchase must not move a surviving purchase's expiry backwards.
        until = p.plan_ends_at ? Math.max(until, Date.parse(p.plan_ends_at))
            : Math.max(until, at) + (passTerm(String(p.item_id || ''))?.days ?? QB_PASS.days) * DAY;
    }
    return until ? new Date(until) : null;
}

/**
 * [12/5] passStatus(user).unlimited 와 같은 값만 가볍게 계산한다 — 해설 캡쳐 권한 확인(canSeeSolutions)용.
 *   passStatus 는 이용권 화면에 쓰는 값(남은 횟수·특가·최근 접속자 수 등)까지 조회 7번 안팎을 세 단계로 돈다. 카드 그림을 줄 때마다
 *   그걸 다 부르니 그림 요청이 검색보다 오래 걸렸다(검색 0.27초, 권한 확인 0.4초대). 무제한 여부는 운영자·유료화 여부·강사 이용권 구매 기록만 보면 된다.
 *   ⚠ passStatus 의 unlimited 계산(active || 운영자 || !paywallOn())을 바꾸면 여기도 같이 바꿀 것.
 */
export async function passUnlimited(user: { id: string; email?: string | null }): Promise<boolean> {
    if (user.email === ADMIN_EMAIL || !paywallOn()) return true;
    const sb = createAdminClient();
    const buys: any[] = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await sb.from('purchased_items').select('*').eq('user_id', user.id).eq('item_type', QB_PASS.itemType).order('id').range(from, from + 999);
        if (error) throw new Error('이용 기록을 확인하지 못했습니다.');
        buys.push(...(data || []));
        if ((data || []).length < 1000) break;
    }
    const until = passUntilFrom(buys);
    return !!until && until.getTime() > Date.now();
}

/** 규칙이 바뀌기 전에 산 시험대비권(기간 중)·시험지 1장권(안 쓴 것, 30일 안)이 남아 있나 */
function legacyPlan(buys: { id?: string; item_type: string; created_at: string; plan_ends_at?: string | null }[], uses: { feature: string; qb_sheet_purchase_id?: string | null }[], now = Date.now()): boolean {
    const start = naesinRuleStart();
    const spent = new Set(uses.filter(u => u.feature === 'plan_sheet_exam').map(u => u.qb_sheet_purchase_id));
    return buys.some(b => {
        const at = Date.parse(b.created_at);
        if (!(at < start)) return false;
        if (b.item_type === PASS_EXAM.itemType) return (b.plan_ends_at ? Date.parse(b.plan_ends_at) : at + PASS_EXAM.days * DAY) > now;
        if (b.item_type === PASS_SHEET.itemType) return !!b.id && !spent.has(b.id) && at + PASS_SHEET.days * DAY > now;
        return false;
    });
}

/**
 * [12/26 대표] passStatus(user).naesinOpen 과 같은 값만 가볍게 — 카드 그림을 줄 때마다 부른다(passUnlimited 와 같은 이유).
 *   ⚠ passStatus 의 naesinOpen 계산을 바꾸면 여기도 같이 바꿀 것.
 */
export async function naesinOpenFor(user: { id: string; email?: string | null } | null | undefined): Promise<boolean> {
    if (!naesinRuleOn()) return true;
    if (!user) return false;
    if (user.email === ADMIN_EMAIL) return true;
    const sb = createAdminClient();
    const { data: buys, error } = await sb.from('purchased_items').select('*').eq('user_id', user.id)
        .in('item_type', [QB_PASS.itemType, PASS_EXAM.itemType, PASS_SHEET.itemType]).order('id').limit(1000);
    if (error) throw new Error('이용 기록을 확인하지 못했습니다.');
    const rows = buys || [];
    const until = passUntilFrom(rows.filter(b => b.item_type === QB_PASS.itemType));
    if (until && until.getTime() > Date.now()) return true;
    const rest = rows.filter(b => b.item_type !== QB_PASS.itemType);
    if (!rest.length) return false;
    if (computeAccess(rest, []).examUntil) return true;
    if (!rest.some(b => b.item_type === PASS_SHEET.itemType)) return false;
    const { data: used, error: usedError } = await sb.from('feature_usage').select('feature, created_at, qb_sheet_purchase_id').eq('user_id', user.id).eq('feature', 'plan_sheet_exam').limit(1000);
    if (usedError) throw new Error('이용 기록을 확인하지 못했습니다.');
    return computeAccess(rest, (used || []) as any).sheetLeft > 0;
}

export async function passStatus(user: { id: string; email?: string | null }): Promise<PassStatus> {
    const sb = createAdminClient();
    const oncePurchaseUsage = await hasSchemaCapability(sb, 'oncePurchaseUsage');
    // 평생 횟수는 PostgREST의 기본 1,000행 제한으로 잘리면 안 된다. 읽기 실패는 503으로 돌린다.
    const all = async (query: () => any): Promise<any[]> => {
        const rows: any[] = [];
        for (let from = 0; ; from += 1000) {
            const { data, error } = await query().order('id').range(from, from + 999);
            if (error) throw new Error('이용 기록을 확인하지 못했습니다.');
            rows.push(...(data || []));
            if ((data || []).length < 1000) return rows;
        }
    };
    // [12/22] 「최근 30분 방문자」 조회는 아래 네 조회와 무관하다 → 같이 출발시킨다(전에는 네 조회가 끝난 뒤 따로 한 왕복). 실패하면 전처럼 null.
    const viewersTask = recentViewers().catch(() => null);
    const [buys, other, uses, failed] = await Promise.all([
        // '*' also retains frozen periods if SQL commits during a negative
        // capability cache; the deployed table works before these columns exist.
        all(() => sb.from('purchased_items').select('*').eq('user_id', user.id).eq('item_type', QB_PASS.itemType)),
        all(() => sb.from('purchased_items').select('*').eq('user_id', user.id).in('item_type', [PASS_ONCE.itemType, PASS_EXAM.itemType, PASS_SHEET.itemType])),
        // The old view has no purchase attribution columns. '*' retains new IDs if
        // the migration commits during the five-second negative cache window.
        all(() => sb.from('plan_usage').select(oncePurchaseUsage
            ? 'feature, title, created_at, qb_sheet_purchase_id, qb_once_purchase_id, qb_exam_purchase_id' : '*').eq('user_id', user.id).in('feature', PLAN_FEATURES)),
        all(() => sb.from('pdf_jobs').select('id').eq('user_id', user.id).eq('status', 'error').eq('hwp_ready', false).eq('pdf_delivered', false)),
    ]);
    const [offer, viewers] = await Promise.all([currentOffer(), viewersTask]);
    const until = passUntilFrom(buys || []);
    const active = !!until && until.getTime() > Date.now();
    const access = computeAccess(other || [], uses || [], new Set((failed || []).map(f => f.id)));
    // [11/18 대표] 강사 이용권 시험지 최근 30일 150장. 한도 전에 산 이용권이 덮는 기간 안에서는 적용하지 않는다.
    let teacherCap: PassStatus['teacherCap'] = null;
    const capFrom = Date.parse(QB_PASS.capFrom);
    const legacyUntil = passUntilFrom((buys || []).filter(b => Date.parse(b.created_at) < capFrom));
    if (active && user.email !== ADMIN_EMAIL && Date.now() >= capFrom && !(legacyUntil && legacyUntil.getTime() > Date.now())) {
        // [12/9 대표] 「무제한」으로 판 이용권 기간(legacyUntil 까지)에 만든 시험지는 세지 않는다 —
        //   그 기간에 1,047장을 만든 회원이 새 이용권을 사면 사자마자 한도를 넘겨 3주 넘게 못 쓰게 되던 것(개념의힘).
        const since = Math.max(Date.now() - 30 * DAY, legacyUntil ? legacyUntil.getTime() : 0);
        const times =(uses || []).filter(u => u.feature === 'plan_teacher_exam').map(u => Date.parse(u.created_at)).filter(t => t > since).sort((a, b) => a - b);
        const limit = QB_PASS.examsPer30Days;
        // 다 쓰면, 가장 오래된 기록이 30일 창에서 빠지는 시각부터 다시 저장 가능
        const nextAt = times.length >= limit ? new Date(times[times.length - limit] + 30 * DAY).toISOString() : null;
        teacherCap = { used: times.length, limit, nextAt };
    }
    const rule = naesinRuleOn();
    return {
        ...access,
        naesinRule: rule,
        naesinOpen: !rule || active || user.email === ADMIN_EMAIL || !!access.examUntil || access.sheetLeft > 0,
        legacyFree: rule && legacyPlan(other || [], uses || []),
        unlimited: active || user.email === ADMIN_EMAIL || !paywallOn(),
        paywall: paywallOn(),
        admin: user.email === ADMIN_EMAIL,
        passUntil: active ? until!.toISOString() : null,
        freeLeft: access.freeExamLeft,
        freePerWeek: QB_PASS.freePerWeek,
        usedThisWeek: QB_PASS.freePerWeek - access.freeExamLeft,
        resetsAt: new Date(predictWindows().week + 7 * DAY).toISOString(),
        price: offer.price,
        days: QB_PASS.days,
        offer, viewers, teacherCap,
    };
}

/** 쓴 횟수 한 줄 — jobId 가 있으면 PDF 실패 때 빠진다. setHash 는 같은 묶음 다시 받기를 알아보는 표시 */
export async function recordPlanUse(user: { id: string; email?: string | null }, plan: PlanCharge, kind: UseKind, o: { jobId?: string; setHash?: string; questions?: number } = {}) {
    const { error } = await createAdminClient().from('feature_usage').insert({
        user_id: user.id, user_email: user.email ?? null, feature: planFeature(plan, kind), title: o.jobId ?? null, question_count: o.questions ?? null, set_hash: o.setHash ?? null,
    });
    if (error) console.error('[plan] 사용 기록 실패', error.code, error.message);
}

/** 저장 성공 뒤 한 줄. 실패해도 저장은 그대로 둔다(횟수 하나 덜 세는 쪽이 낫다). */
export async function recordUsage(userId: string, examId: string | null) {
    const { error } = await createAdminClient().from('qb_usage').insert({ user_id: userId, exam_id: examId });
    if (error) console.error('[qb_usage]', error.code, error.message);
}
