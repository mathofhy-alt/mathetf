import { DEFAULT_TEMPLATE_ID, EXAM_TEMPLATES, findTemplate, cleanTemplateInputs, templateFields } from '@/lib/hml-v2/templates';
import { loadSchoolTemplateXml } from '@/lib/hml-v2/templateStore';
import { withSourceLine, sourceLines } from '@/lib/hml-v2/sourceLine';
import { createHash, randomUUID } from 'crypto';
import {parseDraft} from '@/lib/questions/draft';
import {stampMemberId} from '@/lib/hml-v2/member-stamp';
import {createAdminClient} from '@/utils/supabase/server-admin';
import {availableCatalog} from '@/lib/questions/catalog';
import { privateCatalog, stripPrivate } from '@/lib/questions/privateDb';
import { passStatus } from '@/lib/qbPass';
import { chooseCharge, type PlanCharge } from '@/lib/planAccess';
import { isNaesin, NAESIN_LOCK_COPY } from '@/lib/questions/naesin';
import { PLAN_COPY, QB_LIMITS, FREE_TRIAL, naesinRuleOn } from '@/lib/qbPassConfig';
import { wholeCatalogIneligible, sharedCatalog } from '@/lib/questions/fastScope';
import { isPersonalDbFree } from '@/lib/config';
import {resolveScope} from '@/lib/questions/scope';
import {uuidPattern} from '@/lib/payments/order';
import {productionSite} from '@/lib/analytics/server';
import {validateQuestionXml} from '@/lib/hml-v2/validate';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import fs from 'fs';
import path from 'path';
import os from 'os';
import zlib from 'zlib';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// [12/22] 서로 무관한 조회를 한꺼번에 보내되, 오류는 예전 순서 그대로 꺼내 보려고 결과를 「성공/실패」로 싸 둔다(던지지 않는다)
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T,>(work: PromiseLike<T>): Promise<Settled<T>> =>
    Promise.resolve(work).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
const unwrap = <T,>(r: Settled<T>): T => { if (!r.ok) throw r.error; return r.value; };
// [12/22] 한글 파일 조립·출처 줄·권한 거르기가 읽는 열만 — select * 는 임베딩 2개(문항당 약 38KB)까지 실어 왔다.
//   generator.ts 는 id·content_xml·layout_lines, sourceLine.ts 는 question_number·school·year·semester·grade·source_db_id, 이 파일은 fragment_xml·work_status·difficulty 를 읽는다.
//   ⚠ 조립기·출처 줄이 새 열을 읽게 되면 여기에도 넣을 것.
const QUESTION_COLS = 'id,content_xml,fragment_xml,work_status,source_db_id,layout_lines,difficulty,question_number,school,year,semester,grade';

export async function POST(req: NextRequest) {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) return NextResponse.json({success:false,error:'로그인이 필요합니다.'},{status:401});
    const admin = createAdminClient();

    // 저장 도중 실패하면 되돌릴 수 있도록, 업로드한 스토리지 경로를 추적한다. (고아 파일 방지)
    const uploadedPaths: string[] = [];
    let rpcStarted = false;
    let definiteFailure = false;
    let requestId = '';
    let requestFingerprint = '';
    const priorResult = async () => {
        const { data, error } = await admin.from('qb_save_requests').select('fingerprint, result')
            .eq('user_id', user.id).eq('request_id', requestId).maybeSingle();
        if (error) throw new Error('저장 요청을 확인하지 못했습니다. 같은 요청으로 다시 시도해 주세요.');
        if (data && data.fingerprint !== requestFingerprint) throw new Error('REQUEST_MISMATCH');
        return data?.result;
    };
    const success = (item: any) => NextResponse.json({ success: true, item,
        savedTitle: item.name || item.details?.title, fileBytes: item.details?.file_bytes });

    try {
        const body = await req.json();
        requestId = body?.requestId ?? randomUUID();
        if (typeof requestId !== 'string' || !uuidPattern.test(requestId))
            return NextResponse.json({success:false,error:'저장 요청 ID가 필요합니다.'},{status:400});
        const { ids, questions: rawQuestions, title, folderId, dbIds, questionsPerColumn } = body;
        const showSource = body?.showSource === true;   // [11/11 대표] 출처 표시 — 문항 위에 [출처] 줄
        const showPoints = body?.showPoints === true;   // [12/23 대표] 배점 표시 — 출처 줄 뒤에 원본 배점 [4.0점](켠 사람만)
        const templateAsked = typeof body?.templateId === 'string' && body.templateId !== DEFAULT_TEMPLATE_ID ? body.templateId : null;   // [12/24 대표] 양식 선택 — 기본 양식이면 요청·지문이 전과 같다
        requestFingerprint = createHash('sha256').update(JSON.stringify({ids,title,folderId,dbIds,questionsPerColumn,filters:body.filters,...(showSource?{showSource}:{}),...(showPoints?{showPoints}:{}),...(templateAsked?{templateId:templateAsked,templateInputs:body.templateInputs}:{})})).digest('hex');
        // [12/22] 재전송 검사·이용권·보관함 개수·폴더·자료 목록·전용 교재·같은 이름 조회는 서로 결과를 쓰지 않는다 → 한꺼번에 보낸다.
        //   전에는 차례로 7~10왕복이었다. 판정 순서와 오류 문구는 그대로 두려고, 결과는 아래에서 예전 순서대로 하나씩 꺼내 검사한다.
        const folderAsked = !!folderId && folderId !== 'root';
        const titleOk = typeof title === 'string' && !!title.trim() && title.length <= 100;
        // [12/26 대표] 내신 = 이용권 전용 — 담은 문항에 내신이 있는지는 차감을 정하기 전에 알아야 한다(가벼운 열만 먼저 읽는다).
        const idsLookOk = Array.isArray(ids) && ids.length >= 1 && ids.length <= QB_LIMITS.pass.questions && ids.every((id: unknown) => typeof id === 'string' && uuidPattern.test(id));
        const [priorR, passR, countR, folderR, sharedR, mineR, sameNameR, naesinR] = await Promise.all([
            settle(priorResult()),
            settle(passStatus(user)),
            settle(supabase.from('user_items').select('*', { count: 'exact', head: true }).eq('user_id', user.id).eq('type', 'saved_exam')),
            folderAsked && uuidPattern.test(folderId) ? settle(supabase.from('folders').select('id').eq('id', folderId).eq('user_id', user.id).single()) : null,
            settle(sharedCatalog()),      // 무료 모드에서는 검색과 같은 5분 기억본(전에는 저장마다 exam_materials 6,946행 약 1.9MB 를 새로 읽었다)
            settle(privateCatalog()),     // 전용 개인DB 는 사람마다 달라 매번 읽는다
            titleOk ? settle(supabase.from('user_items').select('name').eq('user_id', user.id).eq('type', 'saved_exam').like('name', `${title}%`)) : null,
            naesinRuleOn() && idsLookOk ? settle(admin.from('questions').select('id,school,semester,work_status').in('id', ids)) : null,
        ]);
        const prior = unwrap(priorR);
        if (prior) return success(prior);
        // [10/7] 시험지 만들기 이용권 — 이용권이 없으면 한 주 무료 횟수까지만 (lib/qbPass)
        const pass = passR.ok ? passR.value : null;
        if (!pass) return NextResponse.json({ success: false, error: '이용 현황을 확인하지 못했습니다. 잠시 후 다시 시도해주세요.' }, { status: 503 });
        // [V73] 보관함 한도 — [10/8] 이용권이면 50개, 아니면 20개(QB_LIMITS). DB 함수(save_exam_item p_limit)도 같은 숫자로 다시 막는다
        const savedLimit = (pass.passUntil || pass.admin) ? QB_LIMITS.pass.saved : QB_LIMITS.free.saved;
        const { count, error: countError } = unwrap(countR);

        if (countError) throw new Error("Count check failed");
        if (count !== null && count >= savedLimit) {
            return NextResponse.json({
                success: false,
                error: `보관함에는 시험지를 최대 ${savedLimit}개까지 둘 수 있습니다. 기존 시험지를 삭제한 후 다시 시도해주세요.`
            }, { status: 403 });
        }

        // [11/18 대표] 강사 이용권 시험지 최근 30일 150장
        if (pass.teacherCap && pass.teacherCap.used >= pass.teacherCap.limit) {
            const at = pass.teacherCap.nextAt ? new Date(pass.teacherCap.nextAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
            return NextResponse.json({ success: false, code: 'QB_TEACHER_CAP', pass,
                error: `강사 이용권은 최근 30일 동안 시험지를 ${pass.teacherCap.limit}장까지 만들 수 있습니다.${at ? ` ${at}부터 다시 만들 수 있습니다.` : ''} 이미 만든 시험지는 보관함에서 그대로 받으실 수 있습니다.` }, { status: 429 });
        }
        // 시험지는 주 무료 → 시험대비권 → 시험지 1장권. 강사 이용권은 차감하지 않는다.
        // [12/26 대표] 학교 양식은 이용권 구매자만 — 주 무료 횟수로는 만들 수 없다. 강사 이용권·운영자는 그대로, 그 밖에는 시험대비권 → 1장권에서 뺀다(무료 횟수는 남겨 둔다).
        const paidTemplate = !!templateAsked && !!EXAM_TEMPLATES.find(t => t.id === templateAsked)?.paidOnly;
        const passHolder = !!pass.passUntil || pass.admin;
        // [12/26 대표] 내신 = 이용권 전용. 규칙이 켜지면 주 무료 횟수는 없다:
        //   모의고사·사관·경찰대만 담았으면 횟수 제한 없이 무료('open'), 내신이 한 문항이라도 있으면 시험대비권 → 1장권에서 뺀다.
        //   규칙 전에 산 시험대비권·1장권이 살아 있는 회원(legacyFree)은 그동안 내신도 주 무료 횟수를 먼저 쓴다(산 때의 약속).
        let hasNaesin = false;
        if (pass.naesinRule && !passHolder) {
            if (!naesinR) return NextResponse.json({ success: false, error: `서로 다른 문항을 1~${QB_LIMITS.free.questions}개 선택해주세요.` }, { status: 400 });
            const { data: metaRows, error: metaError } = unwrap(naesinR);
            if (metaError) return NextResponse.json({ success: false, error: '문항 정보를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.' }, { status: 503 });
            hasNaesin = (metaRows || []).some(isNaesin);
        }
        const charge: PlanCharge | null = pass.naesinRule
            ? (passHolder ? null
                : !hasNaesin && !paidTemplate ? 'open'
                : pass.legacyFree && !paidTemplate && pass.freeExamLeft > 0 ? 'free'
                : chooseCharge(pass, 'exam', true))
            : paidTemplate ? (passHolder ? null : chooseCharge(pass, 'exam', true)) : pass.unlimited ? null : chooseCharge(pass, 'exam');
        if (pass.naesinRule && hasNaesin && !passHolder && !charge) return NextResponse.json({
            success: false, code: 'QB_NAESIN_PASS', pass,
            error: pass.naesinOpen ? `이용권의 남은 횟수를 모두 쓰셨습니다. ${PLAN_COPY.exhausted}` : NAESIN_LOCK_COPY,
        }, { status: 402 });
        if (paidTemplate && !passHolder && !charge) return NextResponse.json({
            success: false, code: 'QB_TEMPLATE_PASS', pass,
            error: pass.naesinRule ? '학교 양식은 이용권 회원만 쓸 수 있습니다. 기본 양식은 모의고사·사관·경찰대 문제로 무료로 만들 수 있어요.' : '학교 양식은 이용권 회원만 쓸 수 있습니다. 주 무료 횟수로는 기본 양식만 만들 수 있어요.',
        }, { status: 402 });
        if (!pass.naesinRule && !paidTemplate && !pass.unlimited && !charge) return NextResponse.json({
            success: false, code: 'QB_PASS_REQUIRED', pass,
            error: `이번 주 무료 횟수를 모두 쓰셨습니다. ${PLAN_COPY.exhausted}`,
        }, { status: 402 });

        console.log('[SaveAPI] Request received');
        // [10/8] 이용권이 있으면(또는 운영자) 한 시험지 문항 한도를 늘린다(QB_LIMITS)
        const maxQ = (pass.passUntil || pass.admin) ? QB_LIMITS.pass.questions : QB_LIMITS.free.questions;   // 유료화 전 '제한 없음'은 횟수만 — 이용권 혜택은 이용권·운영자만
        if (!Array.isArray(ids) || ids.length<1 || ids.length>maxQ || ids.some((id:unknown)=>typeof id!=='string'||!uuidPattern.test(id)) || new Set(ids).size!==ids.length) return NextResponse.json({success:false,error:`서로 다른 문항을 1~${maxQ}개 선택해주세요.`},{status:400});
        if (typeof title!=='string' || !title.trim() || title.length>100 || ![1,2,3].includes(questionsPerColumn)) return NextResponse.json({success:false,error:'제목은 100자 이내, 열당 문항 수는 1~3개로 설정해주세요.'},{status:400});
        if (folderId && folderId!=='root') {
            if (!uuidPattern.test(folderId)) throw new Error('저장 폴더를 확인해주세요.');
            const {data:folder,error:folderError}=unwrap(folderR!);   // [12/22] 위에서 같이 보낸 조회
            if(folderError || !folder) throw new Error('저장 폴더를 찾을 수 없습니다.');
        }
        let shared = unwrap(sharedR);   // 오류는 예전 순서(자료 목록 → 전용 교재)대로
        const mine = unwrap(mineR);
        // [12/22] 기억본에 없는 자료(방금 등록된 회차)를 골랐으면 새로 읽는다 — fastScope.resolveRequestScope 와 같은 방식. 기억본 때문에 source_db_ids 에서 빠지지 않게.
        let catalogFresh = !isPersonalDbFree();   // 유료 모드는 sharedCatalog 가 이미 매번 새로 읽는다
        if (!catalogFresh && Array.isArray(dbIds)) {
            const known = new Set([...shared, ...mine].map(d => d.id));
            if (dbIds.some((id: unknown) => typeof id === 'string' && !known.has(id))) { shared = await availableCatalog(); catalogFresh = true; }
        }
        let catalog = [...shared, ...mine];   // 전용 개인DB 문항도 저장 가능(10/6)
        const allowedDbIds=new Set(catalog.filter(d=>!d.availability).map(d=>d.id));
        const savedDbIds=Array.isArray(dbIds)?Array.from(new Set(dbIds.filter((id:unknown)=>typeof id==='string'&&allowedDbIds.has(id)))):[];


        // [V74] Limit: Max 50 questions per exam
        const MAX_QUESTIONS_PER_EXAM = maxQ;
        const questionCount = ids?.length ?? rawQuestions?.length ?? 0;
        if (questionCount > MAX_QUESTIONS_PER_EXAM) {
            return NextResponse.json({
                success: false,
                error: `한 시험지에 최대 ${MAX_QUESTIONS_PER_EXAM}문제까지만 담을 수 있습니다. (요청: ${questionCount}개)`
            }, { status: 400 });
        }

        // 이름이 겹치면 막지 않고 뒤에 번호를 붙인다.
        // [2026-08-31] 예전엔 409 로 거절했다. 그런데 8/31 에 한 사용자가 17:27 에 저장에 성공하고
        // 17:28 에 같은 이름으로 두 번째 시험지를 만들려다 막혔다. 담기까지 다 해놓고 마지막에
        // 튕기는 건 퍼널에서 가장 아까운 이탈이다(그날 저장 실패 2건 중 1건이 이것).
        // 이름은 사용자가 나중에 보관함에서 바꿀 수 있으니, 여기서 막을 이유가 없다.
        let finalTitle = title;
        if (title && sameNameR) {
            const { data: sameName } = unwrap(sameNameR);   // [12/22] 위에서 같이 보낸 조회

            const taken = new Set((sameName || []).map((x: { name: string }) => x.name));
            if (taken.has(title)) {
                let n = 2;
                while (taken.has(`${title} (${n})`) && n < 1000) n++;
                finalTitle = `${title} (${n})`;
            }
        }

        let questions: any[] = rawQuestions || [];
        let finalImagesByQuestion = new Map<string, any[]>();

        // 1. Fetch full data if IDs are provided
        if (ids && ids.length > 0) {
            console.log(`[SaveAPI] Fetching data for ${ids.length} IDs from DB...`);

            // [10/6] 저장 실패 36%(10/6 하루 23/64) 대응. 예전엔 고른 문항 수십 개를 확인하려고 전체 자료 2,212개 규칙으로
            //   범위를 통째로 계산(question_bank_candidates)한 뒤 거기서 찾았다 → DB 가 바쁘면 제한시간 초과로
            //   '문항 원본을 불러오지 못했습니다'. 이제 문항만 직접 읽고, 검색과 같은 '범위 밖 문항 목록'(30분 캐시)으로 거른다.
            //   결과 집합은 같다: sorted 이면서 범위 밖이 아닌 문항 + 이 회원이 쓸 수 있는 전용 개인DB 문항.
            //   범위 밖 목록 함수가 없으면(null) 예전 길로 간다.
            // [12/22] 범위 밖 목록(30분 기억)·문항·그림은 같은 id 목록으로 읽고 서로 기다릴 이유가 없다 → 동시에. 오류 검사 순서는 그대로(문항 → 개수 → 그림).
            const [ineligibleR, questionsR, imagesR] = await Promise.all([
                settle(wholeCatalogIneligible(catalog)),
                settle(admin.from('questions').select(QUESTION_COLS).in('id', ids)),
                settle(admin.from('question_images').select('*').in('question_id', ids)),
            ]);
            const ineligible = unwrap(ineligibleR);
            let qData: any[] | null = null, qError: any = null;
            // [12/22] 예비 길(범위 밖 목록을 못 받았을 때). 범위 규칙(자료 6,946개분)은 여기서만 만든다 — 전에는 저장마다 만들고 버렸다. 부르는 시점의 catalog 를 쓴다.
            const viaCandidates = async () => {
                const scope = resolveScope(catalog, catalog.filter(db=>!db.availability).map(db=>db.id));
                const res = await admin.rpc('question_bank_candidates', {p_scope:scope}).select('*').in('id', ids).returns<any[]>();
                qData = res.data as any[] | null; qError = res.error;
            };
            if (ineligible) {
                const res = unwrap(questionsR);
                qError = res.error;
                if (!qError) {
                    const rows = (res.data || []) as any[];
                    const okPrivate = new Set((await stripPrivate(rows.filter(r => r.work_status === 'private'))).map(r => r.id));
                    const pick = (list: string[]) => { const out = new Set(list); return rows.filter(r => (r.work_status === 'sorted' && !out.has(r.id)) || okPrivate.has(r.id)); };
                    qData = pick(ineligible);
                    // [12/22] 기억본 자료 목록으로 걸러서 모자라면, 방금 등록된 자료의 문항일 수 있다 → 새 목록으로 한 번 더 확인한다(전에는 늘 새 목록이었다).
                    if (qData.length !== ids.length && !catalogFresh) {
                        catalog = [...await availableCatalog(), ...mine]; catalogFresh = true;
                        const again = await wholeCatalogIneligible(catalog);
                        if (again) qData = pick(again);
                        else await viaCandidates();   // [12/22] 새 목록의 범위 밖 목록을 못 받으면(null) 전처럼 예비 길로 — 모자란 채로 거절하지 않는다
                    }
                }
            } else {
                await viaCandidates();
            }

            if (qError) { console.error('[SaveAPI] question fetch error', qError.code, qError.message); throw new Error("문항 원본을 불러오지 못했습니다."); }
            if(!Array.isArray(qData) || qData.length!==ids.length) throw new Error("선택한 문항 중 이용할 수 없는 문항이 있습니다. 목록을 확인해주세요.");

            const { data: imgRows, error: imgError } = unwrap(imagesR);

            if (imgError) throw new Error('문항 그림을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.');

            // [10/6] 저장 실패('문항 그림 원본을 불러오지 못했습니다') 대응.
            //   예전엔 캡쳐(MANUAL_/AUTO_)까지 문항당 2장을 저장소 주소에서 한꺼번에(24문항 → 48장) 받았고, 한 장이라도
            //   10초를 넘기면 저장 전체가 실패했다. 그런데 HML 본문은 원본 그림(original_bin_id)만 참조한다.
            //   · 해설 캡쳐(_S_)는 어디에도 안 쓰인다 → 받지 않는다
            //   · 문제 캡쳐(_Q_)는 실측 줄 수(layout_lines)가 없는 문항의 줄 높이 추정에만 쓰인다 → 그 문항 것만
            //   · 캡쳐를 끝내 못 받으면 저장을 막지 않고 기본 줄 수로 간다(generator 폴백). 원본 그림 실패는 그대로 실패.
            const measured = new Set((qData || []).filter((q: any) => typeof q.layout_lines === 'number' && q.layout_lines > 0).map((q: any) => q.id));
            const isCapture = (img: any) => /^(MANUAL|AUTO)_/.test(img.original_bin_id || '');
            const imgData = (imgRows || []).filter((img: any) => {
                const b = img.original_bin_id || '';
                if (/^(MANUAL|AUTO)_S_/.test(b)) return false;
                if (/^(MANUAL|AUTO)_Q_/.test(b)) return !measured.has(img.question_id);
                return true;
            });
            const fetchImage = async (url: string): Promise<Buffer | null> => {
                for (let attempt = 0; attempt < 2; attempt++) {
                    try {
                        const res = await fetch(url, { signal: AbortSignal.timeout(attempt ? 20000 : 10000) });
                        if (res.ok) return Buffer.from(await res.arrayBuffer());
                    } catch (e) { console.warn(`[SaveAPI] URL Fetch Fail (${attempt + 1}/2): ${url}`, e); }
                }
                return null;
            };
            // 동시에 6장까지만 받는다 — 수십 장을 한꺼번에 요청하면 저장소 응답이 늦어져 시간 초과가 난다
            const runLimited = async <T,>(items: T[], limit: number, work: (item: T) => Promise<void>) => {
                let next = 0;
                await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
                    while (next < items.length) await work(items[next++]);
                }));
            };
            const droppedCaptures = new Set<any>();

            // [BATCH OPTIMIZATION V3] Delegate Resizing to VPS
            if (imgData && imgData.length > 0) {
                console.log(`[SaveAPI] Resolving/Resizing ${imgData.length} images...`);

                const resizeTasks: { input: Buffer, img: any }[] = [];

                await runLimited(imgData, 6, async (img: any) => {
                    let buffer: Buffer | null = null;

                    // Resolve URL to Buffer
                    if (img.data && (img.data.startsWith('http://') || img.data.startsWith('https://'))) {
                        buffer = await fetchImage(img.data);
                        if (!buffer && isCapture(img)) { droppedCaptures.add(img); return; }   // 줄 높이 추정용 캡쳐 — 없으면 기본값
                    } else if (img.data && typeof img.data === 'string') {
                        try {
                            buffer = Buffer.from(img.data.replace(/^data:[^,]*,/, ''), 'base64');
                            // Decompress if needed (but skip known image formats: PNG, JPEG, BMP, WebP/RIFF)
                            const headHex = buffer.subarray(0, 2).toString('hex');
                            if (headHex !== '8950' && headHex !== 'ffd8' && headHex !== '5249' && buffer.subarray(0, 2).toString('ascii') !== 'BM') {
                                try { buffer = zlib.inflateRawSync(buffer); } catch (e) {
                                    try { buffer = zlib.inflateSync(buffer); } catch (e2) { }
                                }
                            }
                        } catch (e) { }
                    }

                    if (!buffer || !buffer.length) throw new Error('문항 그림 원본을 불러오지 못했습니다.');
                    img.data = buffer.toString('base64');
                    img.size_bytes = buffer.length;

                    // Filter for resizing (>50KB)
                    if (buffer.length > 50 * 1024) {
                        resizeTasks.push({ input: buffer, img });
                    } else {
                        img.data = buffer.toString('base64');
                        img.size_bytes = buffer.length;
                    }
                });

                if (resizeTasks.length > 0 && process.env.NEXT_PUBLIC_LOCAL_PREVIEW !== '1') {
                    console.log(`[SaveAPI] Sending ${resizeTasks.length} images to VPS for batch resize...`);
                    try {
                        const vpsUrl = process.env.MATH_PROXY_URL || process.env.NEXT_PUBLIC_MATH_PROXY_URL || 'http://127.0.0.1:5001';
                        const response = await fetch(`${vpsUrl}/batch-resize`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                images: resizeTasks.map(t => t.input.toString('base64')),
                                max_width: 1000,
                                quality: 80
                            }),
                            signal: AbortSignal.timeout(60000) // 1 min timeout
                        });

                        if (response.ok) {
                            const result = await response.json();
                            if (result.success) {
                                console.log(`[SaveAPI] VPS Batch Resize Success (${result.elapsed_ms}ms)`);
                                for (let i = 0; i < resizeTasks.length; i++) {
                                    const task = resizeTasks[i];
                                    const resData = result.results[i];
                                    if (resData && resData.success) {
                                        task.img.data = resData.data;
                                        task.img.size_bytes = resData.size;
                                        task.img.format = 'jpg';
                                    } else {
                                        task.img.data = task.input.toString('base64');
                                        task.img.size_bytes = task.input.length;
                                    }
                                }
                            }
                        }
                    } catch (err: any) {
                        console.error(`[SaveAPI] VPS Resize Failed, using originals:`, err.message);
                        resizeTasks.forEach(t => {
                            t.img.data = t.input.toString('base64');
                            t.img.size_bytes = t.input.length;
                        });
                    }
                }

                // Group images
                imgData.forEach((img: any) => {
                    if (droppedCaptures.has(img)) return;   // 끝내 못 받은 줄 높이용 캡쳐
                    const qid = img.question_id;
                    if (!finalImagesByQuestion.has(qid)) finalImagesByQuestion.set(qid, []);
                    finalImagesByQuestion.get(qid)!.push(img);
                });
            }

            // Restore ordered questions
            if (qData) {
                const qMap = new Map<string,any>(qData.map((q:any) => [q.id, q]));
                questions = ids.map((id: string) => {
                    const q = qMap.get(id);
                    if (q) {
                        q.images = finalImagesByQuestion.get(q.id) || [];
                        return q;
                    }
                    return null;
                }).filter(Boolean);
            }
        }

        if (questions.length === 0) return NextResponse.json({ success: false, error: 'No questions provided' }, { status: 400 });

        // [12/23] 배점 표시를 켰을 때만 배점 표를 읽는다. 읽기에 실패하면 배점 없이 만든다(시험지 생성은 막지 않는다).
        const pointsById = new Map<string, number>();
        if (showPoints) {
            const { data: pts, error: ptsError } = await admin.from('question_points').select('question_id,points').in('question_id', questions.map((q: any) => q.id));
            if (ptsError) console.error('[exam/save] 배점 읽기 실패', ptsError.message);
            for (const p of pts || []) pointsById.set(p.question_id, Number(p.points));
        }
        const lineAdded = showSource || showPoints;

        // 2. Prepare questions for HML
        questions.forEach((q, idx) => {
            if (!q.content_xml || q.content_xml.trim().length === 0) {
                if(!q.fragment_xml?.trim()) throw new Error(`${idx+1}번 문항의 원본 내용이 없습니다.`);
                q.content_xml = q.fragment_xml;
            }
            validateQuestionXml(q.content_xml);
            if (lineAdded) {
                const srcOpt = { source: showSource, points: pointsById.get(q.id) };
                q.extra_lines = Math.max(0, sourceLines(q, srcOpt).length - 1);   // 배점이 아랫줄로 내려간 문항은 한 줄 더 — 단 높이 계산에 넣는다(번호 덮어쓰기 전에 센다)
                q.content_xml = withSourceLine(q.content_xml, q, srcOpt);
            }   // 원본 번호로 — 번호 덮어쓰기 전에
            q.question_number = idx + 1;
        });

        // 3. Load Template
        // [12/24 대표] 양식 선택 — 열리지 않은 양식(운영자 전용)을 보내면 기본 양식으로 만든다.
        const tpl = findTemplate(templateAsked);
        const tplInputs = cleanTemplateInputs(tpl, body?.templateInputs);
        let templatePath = path.join(process.cwd(), '수학ETF양식.hml');
        if (!fs.existsSync(templatePath)) templatePath = path.join(process.cwd(), '재조립양식.hml');
        if (!fs.existsSync(templatePath)) templatePath = path.join(process.cwd(), 'hml v2-test-tem.hml');
        if (!fs.existsSync(templatePath)) templatePath = path.join(process.cwd(), 'template.hml');
        if (!fs.existsSync(templatePath)) throw new Error('Template file missing');

        // [12/25 대표] 학교 양식은 저장소에서 읽는다(templateStore.ts). 못 읽으면 여기서 멈춘다 — 저장·차감 전이다.
        const templateXml = tpl.id === DEFAULT_TEMPLATE_ID ? fs.readFileSync(templatePath, 'utf-8') : await loadSchoolTemplateXml(admin, tpl.id);

        // [12/25] 학교 양식 파일(저장소)과 그 입력 칸 정의(배포된 목록)는 따로 올라간다 — 파일에 우리가 채울 줄 모르는 자리 표시가 있으면
        //   「{{X_…}}」 글자가 그대로 찍힌 시험지가 나오므로 만들기 전에 멈춘다(저장·차감 전).
        const tplFields = tpl.id === DEFAULT_TEMPLATE_ID ? null : templateFields(tpl, tplInputs, new Date());
        if (tplFields) {
            const builtIn = new Set(['CONTENT_HERE', 'AFTER_QUESTIONS_BEGIN', 'AFTER_QUESTIONS_END', 'TITLE', 'DATE']);
            const unknown = Array.from(new Set(Array.from(templateXml.matchAll(/\{\{([A-Z_0-9]+)\}\}/g), m => m[1]))).filter(k => !builtIn.has(k) && !(k in tplFields));
            if (unknown.length) { console.error('[exam/save] 양식 자리 표시 불일치', tpl.id, unknown.join(',')); throw new Error('이 양식은 지금 손보는 중입니다. 잠시 뒤 다시 시도하거나 다른 양식을 골라 주세요.'); }
        }

        // 4. Generate HML
        const { generateHmlFromTemplate } = await import('@/lib/hml-v2/generator');
        const questionsWithImages = questions.map(q => ({
            question: q,
            images: q.images || []
        }));

        // finalTitle — 이름이 겹쳐 번호가 붙었을 수 있다. 파일·보관함 이름 모두 이걸 쓴다.
        const titleStr = (finalTitle || 'Exam_Paper').replace(/[\\/<>:"|\?\*]/g, '_').trim() || 'Exam_Paper';
        const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '.');

        const result = await generateHmlFromTemplate(templateXml, questionsWithImages, {
            title: titleStr,
            date: dateStr,
            questionsPerColumn: questionsPerColumn || 2,
            extraLinesPerQuestion: lineAdded ? 1 : 0,
            ...(tplFields ? { fields: tplFields } : {}), ...(tpl.layout ? { layout: tpl.layout } : {}),
        });

        if (!result || result.questionCount!==ids.length) throw new Error("시험지 문항 수가 일치하지 않습니다.");
        // [12/22] 여기서 따로 하던 구조 검사(validateHml)는 뺐다 — stampMemberId 가 같은 문자열을 표시 전에 한 번, 표시 뒤에 한 번 검사한다(member-stamp.ts). 평균 3.9MB 통째 파싱이 세 번 → 두 번.
        result.hmlContent = stampMemberId(result.hmlContent, user.email);

        // 5. Upload to Storage
        const fileId = crypto.randomUUID();
        const storageFilename = `${fileId}.hml`;
        // 무료·시험대비권·1장권·강사 이용권 모두 보관함에서 한글과 PDF를 다시 받는다.
        // locked는 기존 exams 회원 정책의 첫 폴더(auth.uid())와 다르다.
        // 차감 전후 모두 서버만 읽고 쓸 수 있으며 받기 API는 저장 증거를 확인한다.
        const filePath = `locked/${user.id}/${storageFilename}`;

        // 6. Metadata Sidecar
        const totalDifficulty = questions.reduce((sum: number, q: any) => sum + (Number(q.difficulty) || 0), 0);
        const avgDifficulty = Number((totalDifficulty / questions.length).toFixed(2));

        const metaData = {
            hml_path: filePath,
            source_db_ids: savedDbIds.length > 0
                ? savedDbIds  // 프론트에서 전달된 exam_materials UUID 배열 사용
                : Array.from(new Set(questions.map((q: any) => q.source_db_id).filter(Boolean))),  // fallback
            question_ids: questions.map((q: any) => q.id), // [V73] For re-editing
            question_count: questions.length,
            questions_per_column:questionsPerColumn,
            show_source:showSource,
            ...(showPoints ? { show_points: true } : {}),
            ...(tpl.id !== DEFAULT_TEMPLATE_ID ? { template_id: tpl.id, template_inputs: tplInputs } : {}),
            filters:parseDraft(JSON.stringify({version:1,updatedAt:Date.now(),cartIds:[],selectedDbIds:[],filters:body.filters}))?.filters||null,
            file_bytes:Buffer.byteLength(result.hmlContent,'utf8'),
            average_difficulty: avgDifficulty,
            title: titleStr,
            created_at: new Date().toISOString()
        };

        // [12/22] 한글 파일과 편집 정보 json 을 동시에 올린다(전에는 차례로 — json 은 한글 파일 올리기가 끝나길 기다릴 이유가 없다).
        //   오류 문구·순서는 그대로. 올라갔거나 올라갔을 수 있는 경로는 먼저 전부 적어 둬, 한쪽만 실패해도 아래 되돌리기가 둘 다 지운다(없는 파일 삭제는 무해).
        const sidecarPath = `locked/${user.id}/${fileId}.json`;
        const [hmlUp, sidecarUp] = await Promise.all([
            settle(admin.storage.from('exams').upload(filePath, result.hmlContent, { contentType: 'application/xml', upsert: false })),
            settle(admin.storage.from('exams').upload(sidecarPath, JSON.stringify(metaData), { contentType: 'application/json', upsert: false })),
        ]);
        if (!hmlUp.ok || !hmlUp.value.error) uploadedPaths.push(filePath);
        if (!sidecarUp.ok || !sidecarUp.value.error) uploadedPaths.push(sidecarPath);
        const { error: uploadError } = unwrap(hmlUp);
        if (uploadError) throw new Error(`Upload failed: ${uploadError.message}`);
        const { error: sidecarError } = unwrap(sidecarUp);
        if(sidecarError) throw new Error('시험지 편집 정보를 저장하지 못했습니다.');

        // 7. DB Item
        const session = req.headers.get('x-qb-session-id') || '';
        rpcStarted = true;
        //   [12/26] 규칙이 켜지면 서버가 정한 차감을 그대로 따르는 v2 함수를 쓴다(옛 함수는 무료 횟수가 남으면 무조건 무료부터 썼다).
        const {data:itemData,error:itemError} = await admin.rpc(pass.naesinRule ? 'save_plan_exam_item_v2' : 'save_plan_exam_item',{
            p_user_id:user.id,p_folder_id:folderId==='root'?null:(folderId||null),p_name:titleStr,p_reference_id:fileId,
            p_details:{...metaData,request_id:requestId,request_fingerprint:requestFingerprint,file_format:'hml',pdf_only:false,analytics_session_id:uuidPattern.test(session)?session:null},
            p_session_id:uuidPattern.test(session)?session:null,p_track:productionSite(req)&&user.email!=='mathofhy@naver.com',
            p_limit:savedLimit,
            p_charge:charge ?? 'teacher',p_email:user.email ?? null,
            p_plan_limit:charge==='exam'?pass.examGranted:FREE_TRIAL.exam,
            p_plan_since:charge==='exam'?pass.examStart:null,
        });

        if (itemError || !itemData) {
            // 명시적인 SQL 롤백만 삭제 가능. 타임아웃/응답 유실은 커밋 여부가 불명확하다.
            definiteFailure = itemError?.code === 'P0001' || /^2[23]/.test(itemError?.code || '');
            throw new Error(`Item creation failed: ${itemError?.message || '응답 유실'}`);
        }
        if (itemData.reference_id && itemData.reference_id !== fileId)
            await admin.storage.from('exams').remove(uploadedPaths);
        // 저장과 사용 기록은 RPC의 같은 트랜잭션에서 확정된다.
        return success(itemData);

    } catch (e: any) {
        if (rpcStarted && !definiteFailure) {
            try {
                const prior = await priorResult();
                if (prior) {
                    // 중복 요청이 올린 별도 파일만 정리하고 커밋된 원본은 반드시 보존한다.
                    const ref = prior.reference_id;
                    if (ref) await admin.storage.from('exams').remove(uploadedPaths.filter(p => !p.endsWith(`${ref}.hml`) && !p.endsWith(`${ref}.json`)));
                    return success(prior);
                }
            } catch { /* 조회도 실패하면 원본 보존 후 같은 요청 ID로 재시도 */ }
        }
        // 실패 시 이미 업로드된 .hml/.json 을 삭제해 '목록엔 없는데 파일만 남는' 고아를 방지한다.
        if (uploadedPaths.length > 0 && (!rpcStarted || definiteFailure)) {
            try {
                await admin.storage.from('exams').remove(uploadedPaths);
                console.log(`[SaveAPI] Rolled back ${uploadedPaths.length} orphan file(s) after failure`);
            } catch (cleanupErr) {
                console.warn('[SaveAPI] Rollback cleanup failed:', cleanupErr);
            }
        }
        console.error('[SaveAPI] Fatal Error:', e);
        if (String(e.message).includes('REQUEST_MISMATCH')) return NextResponse.json({success:false,error:'같은 요청 ID에 다른 시험지 내용을 사용할 수 없습니다.'},{status:409});
        if (String(e.message).includes('PLAN_LIMIT')) return NextResponse.json({ success: false, code: 'QB_PASS_REQUIRED', error: '다른 요청에서 남은 횟수를 사용했어요. 이용 현황을 확인한 뒤 다시 저장해 주세요.' }, { status: 402 });
        return NextResponse.json({ success: false, error: e.message }, { status: 500 });
    }
}
