"use client";
import { BUNDLE_KEEP_DAYS, FREE_TRIAL, overLimitMessage } from '@/lib/qbPassConfig';
import BundlePassGate from '@/components/BundlePassGate';
import { usePassInfo } from '@/lib/usePassInfo';
import { passLine } from '@/components/question-bank/PassModal';
import FeatureExplanation from '@/components/FeatureExplanation';
import {sendToExamCart} from '@/lib/questions/handoff';
import React, { useRef, useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { Loader2, Upload, Wand2, Check, Download, Trash2, ChevronLeft, ChevronRight, FileText } from 'lucide-react';
import { downloadPdf } from '@/lib/pdfDownload';
import QuestionRenderer from '@/components/QuestionRenderer';
import ExamPromoModal, { isExamPromoHidden } from '@/components/ExamPromoModal';

interface CropItem {
    id: string;
    dataUrl: string;
    loading: boolean;
    reading?: { unit: string | null; concepts: string[]; difficulty?: number | null };
    candidates?: any[];                 // 유사문제 후보
    contents: Record<string, string>;   // id -> content_xml
    images: Record<string, any[]>;      // id -> 이미지행
    selected: string[];                 // 채택한 유사문제 id
    widened?: boolean;                  // 같은 단원에 문항이 없어 과목 전체로 넓혀 찾았음
    found?: boolean | null;             // 프린트 문제를 DB 에서 찾았음(원본·같은 틀), null = 찾기 실패로 모름
    error?: string;
    held?: any;                         // [12/22] 찾기는 됐는데 본문·그림만 못 받은 찾기 응답 — 「다시 찾기」가 본문·그림만 다시 받는다
}

let _cid = 0;

export default function PrintTransformClient({ isLoggedIn }: { isLoggedIn: boolean }) {
    const { info: passInfo } = usePassInfo(isLoggedIn);
    const paidHwp = !!(passInfo?.unlimited || passInfo?.examLeft || passInfo?.onceLeft);
    const [numPages, setNumPages] = useState(0);
    const [cur, setCur] = useState(0);              // 현재 보고 있는 페이지 (0-based)
    const [loadingPdf, setLoadingPdf] = useState(false);
    const [crops, setCrops] = useState<CropItem[]>([]);
    const [making, setMaking] = useState(false);
    const [showPromo, setShowPromo] = useState(false);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const pdfRef = useRef<any>(null);
    const renderSeq = useRef(0);
    const receiptRef = useRef('');
    const matchEpoch = useRef(0);
    // [12/22] 찾기 작업 줄 — 전에는 앞 문제의 영수증을 다음 요청에 넘겨야 해서 무조건 하나씩 찾았다(10문제면 1분 넘게).
    //   서버가 「이 영수증에 덧붙일 수 있다」(appendable)고 답한 뒤에는 같은 영수증으로 2개까지 동시에 찾는다
    //   (3개는 식은 인스턴스 여러 곳이 전체 발문 풀을 동시에 받을 수 있어, 재 본 뒤에 올린다).
    //   그 답이 없으면(DB 함수 적용 전·옛 서버) 예전처럼 하나씩 — 첫 문제는 영수증이 아직 없으므로 언제나 혼자 먼저 간다.
    const appendOk = useRef(false);
    const slots = useRef({ running: 0, waiting: [] as (() => void)[] });
    const pumpSlots = () => {
        const s = slots.current;
        const limit = appendOk.current && receiptRef.current ? 2 : 1;
        while (s.running < limit && s.waiting.length) { s.running++; s.waiting.shift()!(); }
    };
    const takeSlot = () => new Promise<void>((resolve) => { slots.current.waiting.push(resolve); pumpSlots(); });
    const freeSlot = () => { slots.current.running--; pumpSlots(); };
    // [10/22 대표 시안] 두 단계 화면 — ① 자르기(PDF 크게, 자른 문제는 오른쪽 좁은 줄) ② 고르기(PDF 숨기고 후보를 넓게, 접기 없이 전체)
    //   예전엔 PDF 오른쪽 좁은 칸에 후보가 작은 스크롤 상자로 쌓여 문제를 읽기 어려웠다(느티 선생님 문의).
    const [step, setStep] = useState<'crop' | 'pick'>('crop');
    const [activeId, setActiveId] = useState<string | null>(null);
    const [sortBy, setSortBy] = useState<'sim' | 'easy' | 'hard'>('sim');

    // PDF 업로드 → 렌더
    const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // 같은 파일을 다시 골라도 열리게
        if (file) void openFile(file);
    };
    const openFile = async (file: File) => {
        matchEpoch.current++;
        setLoadingPdf(true); setNumPages(0); setCur(0); setCrops([]); setStep('crop'); setActiveId(null); receiptRef.current = ''; appendOk.current = false;
        try {
            // [10/21 Clarity] 삼성 인터넷 휴대폰에서 'PDF 여는 중…' 에 멈춰 여러 번 누르다 떠난 세션 — pdf.js 6 기본판은 최신 브라우저 전용이라
            //   구형 브라우저용(legacy) 판으로 바꾸고, 30초 안에 안 열리면 멈춘 채 두지 않고 알린다.
            const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
            pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.legacy.min.mjs'; // public 정적 파일 (webpack 번들 회피)
            const buf = await file.arrayBuffer();
            const doc = await Promise.race([
                // [10/22] wasmUrl — 캐논 복합기 스캔(CCITT 흑백 글자 이미지)·JBIG2·JPX 는 pdf.js 6 이 이 모듈로 푼다.
                //   없으면 글자 이미지를 통째로 버려 배경만 남은 빈 쪽이 됐다(느티 선생님 학교 프린트 8쪽).
                pdfjs.getDocument({ data: buf, wasmUrl: '/pdfjs-wasm/', cMapUrl: '/pdf-cmaps/', cMapPacked: true }).promise,
                new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 30000)),
            ]) as any;
            pdfRef.current = doc;
            // 예전엔 여기서 전 페이지를 한꺼번에 렌더했다. 50쪽짜리 프린트를 올리면
            // 업로드가 한참 걸리고 스크롤도 감당이 안 됐다 → 현재 페이지만 렌더한다.
            setNumPages(doc.numPages);
        } catch (err) {
            alert(String((err as any)?.message) === 'timeout' ? 'PDF가 너무 오래 걸려 멈췄어요. 다른 브라우저(크롬)로 다시 열거나 쪽 수를 줄여 올려 주세요.' : 'PDF를 여는 데 실패했어요. 사진(JPG)이면 PDF로 바꿔 올려 주세요.');
        }
        setLoadingPdf(false);
    };

    // [12/25 대표] 파일을 끌어다 놓아도 올라간다 — 자르기 화면 어디에 놓아도 받는다(놓친 파일을 브라우저가 새 탭으로 여는 것도 막는다)
    const [dragging, setDragging] = useState(false);
    const openRef = useRef(openFile); openRef.current = openFile;
    const busyRef = useRef(false); busyRef.current = loadingPdf || step !== 'crop';
    useEffect(() => {
        let depth = 0, inner = false;   // inner: 이 화면 안에서 시작한 끌기(자른 문제 그림 등) — 브라우저에 따라 Files 로 보이므로 올리기로 받지 않는다
        const start = () => { inner = true; }, end = () => { inner = false; };
        const hasFile = (e: DragEvent) => !inner && Array.from(e.dataTransfer?.types || []).includes('Files');
        const enter = (e: DragEvent) => { if (!hasFile(e) || busyRef.current) return; depth++; setDragging(true); };
        const leave = (e: DragEvent) => { if (!hasFile(e)) return; depth = Math.max(0, depth - 1); if (!depth) setDragging(false); };
        const over = (e: DragEvent) => { if (!hasFile(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = busyRef.current ? 'none' : 'copy'; };
        const drop = (e: DragEvent) => {
            if (!hasFile(e)) return;
            e.preventDefault(); depth = 0; setDragging(false);
            if (busyRef.current) return;
            const files = Array.from(e.dataTransfer?.files || []);
            const pdf = files.find(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
            if (!pdf) { alert('PDF 파일만 올릴 수 있어요. 사진(JPG)이면 PDF로 바꿔 올려 주세요.'); return; }
            void openRef.current(pdf);
        };
        window.addEventListener('dragenter', enter); window.addEventListener('dragleave', leave);
        window.addEventListener('dragover', over); window.addEventListener('drop', drop);
        window.addEventListener('dragstart', start); window.addEventListener('dragend', end);
        return () => {
            window.removeEventListener('dragstart', start); window.removeEventListener('dragend', end);
            window.removeEventListener('dragenter', enter); window.removeEventListener('dragleave', leave);
            window.removeEventListener('dragover', over); window.removeEventListener('drop', drop);
        };
    }, []);

    // 현재 페이지만 캔버스에 렌더 (페이지를 빠르게 넘기면 이전 렌더 결과는 버린다)
    useEffect(() => {
        const doc = pdfRef.current;
        const cv = canvasRef.current;
        if (!doc || !cv || numPages === 0) return;
        const seq = ++renderSeq.current;
        (async () => {
            try {
                const page = await doc.getPage(cur + 1);
                const vp = page.getViewport({ scale: 1.5 });
                if (seq !== renderSeq.current) return;
                cv.width = vp.width; cv.height = vp.height;
                const ctx = cv.getContext('2d');
                if (ctx) await page.render({ canvasContext: ctx, viewport: vp }).promise;
            } catch { /* 렌더 취소 등 */ }
        })();
    }, [cur, numPages]);

    const goPage = useCallback((n: number) => {
        setCur((c) => Math.min(Math.max(n, 0), Math.max(numPages - 1, 0)));
    }, [numPages]);

    // ←/→ 키로도 넘길 수 있게 (입력창에 포커스가 있을 땐 제외)
    useEffect(() => {
        if (numPages === 0) return;
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
            if (e.key === 'ArrowLeft') goPage(cur - 1);
            if (e.key === 'ArrowRight') goPage(cur + 1);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [cur, numPages, goPage]);

    // 페이지에서 영역 드래그 → 크롭 추가
    const addCrop = (sx: number, sy: number, sw: number, sh: number) => {
        const cv = canvasRef.current;
        if (!cv || sw < 12 || sh < 12) return;
        const scaleX = cv.width / cv.clientWidth;
        const scaleY = cv.height / cv.clientHeight;
        const rx = sx * scaleX, ry = sy * scaleY, rw = sw * scaleX, rh = sh * scaleY;
        const tmp = document.createElement('canvas');
        tmp.width = rw; tmp.height = rh;
        const tctx = tmp.getContext('2d');
        if (!tctx) return;
        tctx.fillStyle = '#fff'; tctx.fillRect(0, 0, rw, rh);
        tctx.drawImage(cv, rx, ry, rw, rh, 0, 0, rw, rh);
        const dataUrl = tmp.toDataURL('image/png');
        setCrops((prev) => [...prev, { id: `c${_cid++}`, dataUrl, loading: false, contents: {}, images: {}, selected: [] }]);
    };

    const removeCrop = (id: string) => {
        setCrops((p) => p.filter((c) => c.id !== id));
        if (activeId === id) setActiveId(crops.find((c) => c.id !== id)?.id ?? null);
    };

    // 찾기 응답(j) → 카드 표시. 본문·그림이 응답에 실려 왔으면 그대로 쓰고, 없으면 예전처럼 두 라우트로 받는다.
    // [12/22] 본문·그림만 못 받았으면 찾기 응답을 held 에 들고 있는다 — 전에는 버려서 「다시 찾기」가 사진 읽기·임베딩(유료)을 처음부터 다시 했다.
    const showCards = async (id: string, j: any) => {
        const cands = j.candidates || [];
        const ids = cands.map((q: any) => q.id);
        let cont: any = { content: j.content }, imgs: any = { images: j.images };
        if (!j.content || !j.images) {
            const receiptId = receiptRef.current || j.receiptId;   // 다시 받을 때는 지금 영수증(앞 문항을 모두 담고 있다)
            // [12/22] 통신이 끊겼을 때는 예전 그대로 — 후보 카드는 뜨고 본문·그림만 빈다
            [cont, imgs] = await Promise.all([
                fetch('/api/predict/content', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, receiptId }) }).then((x) => x.json()).catch(() => ({})),
                fetch('/api/questions/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, receiptId, preview: true }) }).then((x) => x.json()).catch(() => ({})),
            ]);
        }
        if (cont.needPass) window.dispatchEvent(new Event('qb-pass-required'));
        if (cont.error || imgs.error) {
            setCrops((p) => p.map((c) => c.id === id ? { ...c, loading: false, error: cont.error || imgs.error, held: j } : c));
            return;
        }
        setCrops((p) => p.map((c) => c.id === id ? {
            ...c, loading: false, held: undefined, reading: j.reading, candidates: cands, widened: !!j.widened, found: j.found,
            contents: cont.content || {}, images: imgs.images || {},
            selected: ids.slice(0, 1),
        } : c));
    };

    // 크롭 → 유사문제 찾기
    const findSimilar = async (id: string, crop = crops.find((c) => c.id === id)) => {
        if (!crop) return;
        setCrops((p) => p.map((c) => c.id === id ? { ...c, loading: true, error: undefined } : c));
        const epoch = matchEpoch.current;
        // [12/22] 찾기는 이미 됐고 본문·그림만 못 받은 문제 — 찾기(유료)를 다시 하지 않고 본문·그림만 다시 받는다
        if (crop.held) {
            try { await showCards(id, crop.held); }
            catch { setCrops((p) => p.map((c) => c.id === id ? { ...c, loading: false, error: '오류' } : c)); }
            return;
        }
        await takeSlot();
        try {
            if (epoch !== matchEpoch.current) return;
            const r = await fetch('/api/print/match', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: crop.dataUrl, mimeType: 'image/png', count: 8, receiptId: receiptRef.current || undefined }) });
            const j = await r.json();
            if (epoch !== matchEpoch.current) return;
            if (!r.ok) { if (j.needPass) window.dispatchEvent(new Event('qb-pass-required')); setCrops((p) => p.map((c) => c.id === id ? { ...c, loading: false, error: j.error || '실패' } : c)); return; }
            receiptRef.current = j.receiptId;
            appendOk.current = j.appendable === true;   // [12/22] 서버가 덧붙이기가 된다고 답했을 때만 다음 문제들을 동시에
            // 내용·이미지 로드
            await showCards(id, j);
        } catch {
            setCrops((p) => p.map((c) => c.id === id ? { ...c, loading: false, error: '오류' } : c));
        } finally {
            freeSlot();
        }
    };

    // 「변형 찾기」 — 아직 안 찾은 문제를 순서대로 찾고 ② 고르기로 넘어간다
    const goPick = async () => {
        const todo = crops.filter((c) => !c.candidates && !c.loading);
        setStep('pick');
        if (!activeId || !crops.some((c) => c.id === activeId)) setActiveId((todo[0] || crops[0])?.id ?? null);
        // 소개 문단이 위에 있어 맨 위로 올리면 고르기 화면이 가려진다 — 고르기 영역 머리로
        requestAnimationFrame(() => document.getElementById('pt-pick')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
        // 이전 영수증을 다음 서버 매칭으로 이어 한 영수증의 범위 안에서만 선택한다.
        // [12/22] 한꺼번에 줄에 세운다 — 몇 개를 동시에 돌릴지는 위 작업 줄(takeSlot)이 정한다(덧붙이기가 안 되면 예전처럼 하나씩, 자른 순서대로)
        await Promise.all(todo.map((c) => findSimilar(c.id, c)));
    };

    const toggleSel = (cropId: string, qid: string) =>
        setCrops((p) => p.map((c) => c.id === cropId && c.candidates?.some(q => q.id === qid) ? { ...c, selected: c.selected.includes(qid) ? c.selected.filter((x) => x !== qid) : [...c.selected, qid] } : c));

    const totalSelected = crops.reduce((n, c) => n + c.selected.length, 0);

    // [12/9 대표] 한 번에 30문항 한도 — 서버에 묻기 전에 바로 알려 준다(이용 현황을 아직 못 읽었으면 서버가 같은 말로 막는다).
    //   결제 창은 띄우지 않는다: 1회권·시험대비권으로는 이 한도가 풀리지 않는다.
    const overLimit = (n: number) => {
        if (!passInfo || passInfo.unlimited || n <= FREE_TRIAL.questions) return false;
        alert(overLimitMessage(n)); return true;
    };

    // 채택한 변형문제 전체 → 한글파일
    const makeHwp = async () => {
        const ids = crops.flatMap((c) => c.selected);
        if (ids.length === 0) { alert('채택한 변형문제가 없어요.'); return; }
        if (overLimit(ids.length)) return;
        setMaking(true);
        try {
            const r = await fetch('/api/predict/hwp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids, title: '학교프린트 변형문제', receiptId: receiptRef.current }) });
            if (!r.ok) { let m = 'HWP 생성 실패'; try { const j = await r.json(); if (j.needPass) window.dispatchEvent(new Event('qb-pass-required')); if (j.error) m = j.error; } catch { } alert(m); setMaking(false); return; }
            const blob = await r.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a'); a.href = url; a.download = '학교프린트_변형문제.hml';
            document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 40_000);
            if (!isExamPromoHidden()) setShowPromo(true);
        } catch { alert('다운로드 오류'); }
        setMaking(false);
    };

    // [10/25] 채택한 변형문제 → PDF (서버 한글로 변환). 대표: 무료 회원은 PDF(로고)만, 이용권 회원은 한글·PDF 중 골라 받기
    const [pdfStatus, setPdfStatus] = useState('');
    const makePdf = async () => {
        const ids = crops.flatMap((c) => c.selected);
        if (ids.length === 0 || pdfStatus) return;
        if (overLimit(ids.length)) return;
        setPdfStatus('PDF 만드는 중…');
        try { await downloadPdf(ids, '학교프린트 변형문제', 'print', setPdfStatus, receiptRef.current); if (!isExamPromoHidden()) setShowPromo(true); }
        catch (e: any) { alert(e?.message || 'PDF를 만들지 못했습니다.'); }
        setPdfStatus('');
    };

    if (!isLoggedIn) {
        return (
            <main className="rd-tl-main">
                <div className="rd-wrap">
                    <div className="rd-tl-gate">
                        {/* 화면 제목은 h2 — 이 페이지의 h1 은 page.tsx 의 sr-only 하나뿐이다.
                            여기까지 h1 이면 거의 같은 문장의 h1 이 한 페이지에 둘이 된다. */}
                        <h2>프린트와 비슷한 기출 찾기</h2>
                        <p>회원가입 후 무료로 이용할 수 있어요.</p>
                        <Link href="/signup" className="rd-btn rd-btn-primary">무료로 가입하기</Link>
                    </div>
                </div>
            </main>
        );
    }

    return (
        <main className="rd-tl-main">
            <section className="rd-wrap rd-tl-intro">
                <p className="rd-kicker rd-tl-kicker">FROM YOUR CLASSROOM</p>
                <h2 className="rd-tl-h1">한 장의 프린트에서,<br/>새로운 연습으로.</h2>
                <p className="rd-lead rd-tl-lead">PDF를 올리고 연습할 문제를 잘라내세요. 비슷한 유형의 기존 기출문항을 찾아 시험지로 이어갑니다.</p>
                <div className="rd-tl-actions">
                    <span className="rd-pill is-accent">무료 체험 평생 {FREE_TRIAL.bundle}건 · 건당 {FREE_TRIAL.bundleQuestions}문항 · PDF</span>
                    <button className="rd-btn rd-btn-tint" disabled={!totalSelected} onClick={()=>sendToExamCart(crops.flatMap(c=>c.selected),'프린트 유사 기출','print')}>선택 문항으로 시험지 만들기</button>
                </div>
                <div className="rd-tl-explain"><FeatureExplanation/></div>
            </section>

            <div className="rd-wrap">
            {/* ① 자르기 — 고르기로 넘어가도 지우지 않고 숨긴다(캔버스가 다시 그려지지 않아도 되게, 「원본에서 더 자르기」로 바로 돌아온다) */}
            <div hidden={step !== 'crop'}>
                <label className={dragging ? 'rd-tl-drop is-drag' : 'rd-tl-drop'} aria-busy={loadingPdf} style={loadingPdf ? { pointerEvents: 'none', opacity: .7 } : undefined}>
                    <span className="rd-tl-drop-icon"><Upload size={22} /></span>
                    <span className="rd-tl-drop-text">{loadingPdf ? 'PDF 여는 중…' : dragging ? '여기에 놓으면 올라갑니다' : numPages > 0 ? '다른 PDF 올리기' : '학교 프린트 PDF 올리기'}</span>
                    {!loadingPdf && !dragging && <span className="rd-tl-drop-sub">눌러서 고르거나, 파일을 이 화면에 끌어다 놓으세요</span>}
                    <input type="file" accept="application/pdf" onChange={onFile} className="hidden" />
                </label>

                {numPages > 0 && (
                    <div className="rd-pt-crop" id="pt-crop">
                        <div className="rd-tl-left">
                            <p className="rd-tl-hint">
                                <span className="hidden sm:inline">문제 위를 마우스로 드래그하면 오른쪽 줄에 담겨요. 다 자르면 「변형 찾기」. (← → 키로 페이지 이동)</span>
                                <span className="sm:hidden">문제 위를 <strong>길게 누른 뒤 드래그</strong>하면 아래 줄에 담겨요.</span>
                            </p>
                            <PageNav cur={cur} total={numPages} go={goPage} />
                            <div className="rd-tl-stage">
                                {/* 페이지 좌우 오버레이 버튼 — 캔버스에서 손을 떼지 않고 넘길 수 있게 */}
                                <button onClick={() => goPage(cur - 1)} disabled={cur === 0} aria-label="이전 페이지" className="rd-tl-flip is-prev">
                                    <ChevronLeft size={20} />
                                </button>
                                <button onClick={() => goPage(cur + 1)} disabled={cur >= numPages - 1} aria-label="다음 페이지" className="rd-tl-flip is-next">
                                    <ChevronRight size={20} />
                                </button>
                                <PageCanvas setRef={(el) => { canvasRef.current = el; }} onCrop={addCrop} />
                            </div>
                            <PageNav cur={cur} total={numPages} go={goPage} />
                        </div>

                        <aside className="rd-pt-tray" aria-label="자른 문제">
                            <div className="rd-pt-tray-head"><h2>자른 문제</h2><span>{crops.length}개</span></div>
                            {crops.length === 0 && <p className="rd-pt-tray-empty">왼쪽에서 문제를 드래그하세요.</p>}
                            <ol className="rd-pt-tray-list">
                                {crops.map((c, idx) => (
                                    <li key={c.id} className="rd-pt-tray-item">
                                        <span className="rd-tl-qno">{idx + 1}</span>
                                        <img src={c.dataUrl} alt={`자른 문제 ${idx + 1}`} />
                                        <button onClick={() => removeCrop(c.id)} className="rd-tl-del" aria-label={`자른 문제 ${idx + 1} 삭제`}><Trash2 size={16} /></button>
                                    </li>
                                ))}
                            </ol>
                            <button onClick={goPick} disabled={crops.length === 0} className="rd-btn rd-btn-primary rd-btn-block rd-pt-go">
                                <Wand2 size={16} /> 변형 찾기{crops.length ? ` (${crops.length})` : ''}
                            </button>
                        </aside>
                    </div>
                )}
            </div>

            {/* ② 고르기 — PDF 는 숨기고, 자른 문제 하나씩 원본을 크게 + 후보를 두 줄 격자로(접기 없이 문제 전체) */}
            {step === 'pick' && (() => {
                const active = crops.find((c) => c.id === activeId) || crops[0];
                const aIdx = active ? crops.indexOf(active) : -1;
                const diff = (q: any) => Number(q.difficulty) || 0;
                // [10/26] 원본 문항·같은 틀 기출(숫자 변형)은 어떤 정렬에서도 맨 앞 — 학교 프린트의 학력평가 문제는 원본부터(회원 건의)
                const pin = (q: any) => q.match === 'original' ? 0 : q.match === 'sameFrame' ? 1 : 2;
                const cands = active?.candidates ? [...active.candidates].sort((a: any, b: any) => pin(a) - pin(b) ||
                    (sortBy === 'easy' ? diff(a) - diff(b) : sortBy === 'hard' ? diff(b) - diff(a) : (b.similarity || 0) - (a.similarity || 0))) : [];
                const notYet = crops.map((c, i) => c.selected.length === 0 ? i + 1 : 0).filter(Boolean);
                return (
                    <div className="rd-pt-pick" id="pt-pick">
                        <nav className="rd-pt-qlist" aria-label="자른 문제 고르기">
                            <p className="rd-pt-qlist-title">자른 문제</p>
                            {crops.map((c, idx) => (
                                <button key={c.id} type="button" aria-pressed={c.id === active?.id}
                                    onClick={() => {   // 다른 번호를 고르면 오른쪽은 그 문제의 맨 위부터 보여 준다(목록 스크롤은 그대로)
                                        setActiveId(c.id);
                                        const top = document.getElementById('pt-pick')?.getBoundingClientRect().top ?? 0;
                                        if (top < 0) window.scrollTo({ top: window.scrollY + top - 88 });
                                    }}
                                    className={`rd-pt-qbtn${c.id === active?.id ? ' is-on' : ''}`}>
                                    <span className="rd-pt-qbtn-t">{idx + 1}번{c.reading?.unit ? ` · ${c.reading.unit}` : ''}</span>
                                    <span className={`rd-pt-qbtn-s${c.selected.length ? ' is-ok' : ''}`}>
                                        {c.loading ? '찾는 중…' : c.error ? '다시 찾기 필요' : c.selected.length ? `✓ ${c.selected.length}개 고름` : '아직 안 고름'}
                                    </span>
                                </button>
                            ))}
                            <button type="button" onClick={() => { setStep('crop'); requestAnimationFrame(() => document.getElementById('pt-crop')?.scrollIntoView({ behavior: 'smooth', block: 'start' })); }} className="rd-btn rd-btn-gray rd-pt-back">
                                <ChevronLeft size={16} /> 원본에서 더 자르기
                            </button>
                        </nav>

                        {active && (
                            <section className="rd-pt-main" aria-label={`${aIdx + 1}번 문제의 비슷한 기출`}>
                                <div className="rd-pt-orig">
                                    <div className="rd-pt-orig-meta">
                                        <span className="rd-pt-badge">원본 {aIdx + 1}번</span>
                                        {active.reading?.unit && <span>인식: {active.reading.unit}{active.reading.difficulty ? ` · 난이도 ${active.reading.difficulty}` : ''}{active.reading.concepts?.length ? ` · ${active.reading.concepts.slice(0, 2).join(', ')}` : ''}</span>}
                                    </div>
                                    <img src={active.dataUrl} alt={`원본 ${aIdx + 1}번`} />
                                </div>

                                {active.loading && <p className="rd-pt-wait"><Loader2 size={18} className="animate-spin" /> 비슷한 기출을 찾는 중이에요…</p>}
                                {active.error && (
                                    <div className="rd-tl-err is-small">{active.error} <button type="button" className="rd-btn rd-btn-sm rd-btn-tint" onClick={() => findSimilar(active.id)}>다시 찾기</button></div>
                                )}
                                {active.widened && (
                                    <p className="rd-alert rd-tl-note">‘{active.reading?.unit}’ 단원 문제가 아직 DB에 없어, <strong>같은 과목의 다른 단원</strong>에서 찾았어요. 유형이 다를 수 있습니다.</p>
                                )}
                                {active.candidates && active.candidates.length > 0 && active.found === false && (
                                    <p className="rd-alert rd-tl-note"><strong>이 문제는 수학ETF 자료에서 찾지 못했어요.</strong> 아래는 비슷한 내용으로 고른 참고용 문제예요.</p>
                                )}
                                {active.candidates && active.candidates.length === 0 && (
                                    <p className="rd-tl-note is-gray">비슷한 문제를 찾지 못했어요. 「원본에서 더 자르기」로 영역을 다시 잘라 보세요.</p>
                                )}

                                {cands.length > 0 && (
                                    <>
                                        <div className="rd-pt-candhead">
                                            <h2>비슷한 기출 <small>카드를 누르면 골라져요</small></h2>
                                            <div className="rd-pt-sort" role="group" aria-label="정렬">
                                                {([['sim', '비슷한 순'], ['easy', '쉬운 순'], ['hard', '어려운 순']] as const).map(([k, l]) => (
                                                    <button key={k} type="button" aria-pressed={sortBy === k} className={sortBy === k ? 'is-on' : ''} onClick={() => setSortBy(k)}>{l}</button>
                                                ))}
                                            </div>
                                        </div>
                                        <div className="rd-pt-grid">
                                            {cands.map((q: any) => {
                                                const on = active.selected.includes(q.id);
                                                const xml = active.contents[q.id];
                                                return (
                                                    <div key={q.id} className={`rd-pt-card${on ? ' is-on' : ''}`} onClick={() => toggleSel(active.id, q.id)}>
                                                        <div className="rd-pt-card-head">
                                                            <button type="button" aria-pressed={on} aria-label={on ? '고른 것 빼기' : '이 문제 고르기'} className="rd-tl-check"
                                                                onClick={(e) => { e.stopPropagation(); toggleSel(active.id, q.id); }}>
                                                                <span>{on && <Check size={14} />}</span>
                                                            </button>
                                                            {on && <span className="rd-pt-card-on">고름</span>}
                                                            {q.match === 'original' && <span className="rd-pt-match is-orig">원본 문항</span>}
                                                            {q.match === 'sameFrame' && <span className="rd-pt-match">같은 틀 기출</span>}
                                                            <span className="rd-pt-card-meta">{q.unit} · 난이도 {q.difficulty}{q.similarity ? ` · ${Math.round(q.similarity * 100)}%` : ''}</span>
                                                        </div>
                                                        <div className="rd-pt-card-body">
                                                            {xml
                                                                ? <QuestionRenderer xmlContent={xml} externalImages={active.images[q.id] || []} displayMode="question" showDownloadAction={false} className="border-none shadow-none p-0" />
                                                                : <span className="rd-tl-muted">불러오는 중…</span>}
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </>
                                )}
                            </section>
                        )}

                        <div className="rd-pt-bar">
                            <p><b>{totalSelected}개</b> 골랐어요{notYet.length ? <span> · {notYet.join(', ')}번은 아직</span> : null}</p>
                            <button onClick={makeHwp} disabled={making || !!pdfStatus || totalSelected === 0} className="rd-btn rd-btn-gray rd-pt-hwp">
                                {making ? <><Loader2 size={16} className="animate-spin" /> 만드는 중…</> : <><Download size={16} /> 한글파일 ({totalSelected}){passInfo && !paidHwp ? ' · 이용권 확인' : ''}</>}
                            </button>
                            <button onClick={makePdf} disabled={making || !!pdfStatus || totalSelected === 0} className="rd-btn rd-btn-primary rd-pt-hwp">
                                {pdfStatus ? <><Loader2 size={16} className="animate-spin" /> {pdfStatus}</> : <><FileText size={16} /> 변형문제 PDF 받기 ({totalSelected})</>}
                            </button>
                        </div>
                        {passInfo && <p role="status" className="rd-tl-hint">{passLine(passInfo)}</p>}
                        <p className="rd-tl-hint">무료 체험은 로고가 있는 PDF로 받아요. 1회권·시험대비권은 프린트 변형을 PDF·한글로 받고, 마이페이지에서 {BUNDLE_KEEP_DAYS}일 동안 추가 차감 없이 다시 받을 수 있어요.</p>
                    </div>
                );
            })()}
            </div>

            <BundlePassGate />
            {showPromo && <ExamPromoModal onClose={() => setShowPromo(false)} />}
        </main>
    );
}

function PageNav({ cur, total, go }: { cur: number; total: number; go: (n: number) => void }) {
    return (
        <div className="rd-tl-pager">
            <button onClick={() => go(cur - 1)} disabled={cur === 0}
                className="rd-btn rd-btn-gray rd-btn-sm">
                <ChevronLeft size={16} /> 이전
            </button>
            <div className="rd-tl-pageno">
                <input type="number" min={1} max={total} value={cur + 1}
                    onChange={(e) => go(Number(e.target.value) - 1)}
                    className="rd-input [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none" />
                <span>/ {total}</span>
            </div>
            <button onClick={() => go(cur + 1)} disabled={cur >= total - 1}
                className="rd-btn rd-btn-gray rd-btn-sm">
                다음 <ChevronRight size={16} />
            </button>
        </div>
    );
}

/** PDF 한 페이지 캔버스 + 드래그 크롭 오버레이 (터치: 길게 눌러 크롭, 짧은 스와이프는 스크롤) */
function PageCanvas({ setRef, onCrop }: { setRef: (el: HTMLCanvasElement | null) => void; onCrop: (sx: number, sy: number, sw: number, sh: number) => void }) {
    const wrapRef = useRef<HTMLDivElement>(null);
    const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
    const start = useRef<{ x: number; y: number } | null>(null);
    // 터치 롱프레스 상태 (native listener에서 최신값 참조용 ref들)
    const boxRef = useRef(box); boxRef.current = box;
    const onCropRef = useRef(onCrop); onCropRef.current = onCrop;

    const ptXY = (clientX: number, clientY: number) => {
        const r = wrapRef.current!.getBoundingClientRect();
        return { x: clientX - r.left, y: clientY - r.top };
    };
    const pt = (e: React.MouseEvent) => ptXY(e.clientX, e.clientY);

    // 모바일: 짧은 터치/스와이프 = 스크롤 유지, 길게(0.35s) 누르면 크롭 모드 진입
    // (touchmove preventDefault가 필요해 passive:false native 리스너로 부착)
    useEffect(() => {
        const el = wrapRef.current;
        if (!el) return;
        let timer: any = null;
        let touchOrigin: { x: number; y: number } | null = null;
        let cropping = false;

        const onTS = (e: TouchEvent) => {
            if (e.touches.length !== 1) return;
            const t = e.touches[0];
            touchOrigin = { x: t.clientX, y: t.clientY };
            cropping = false;
            timer = setTimeout(() => {
                cropping = true;
                const p = ptXY(t.clientX, t.clientY);
                start.current = p;
                setBox({ ...p, w: 0, h: 0 });
                (navigator as any).vibrate?.(30);
            }, 350);
        };
        const onTM = (e: TouchEvent) => {
            const t = e.touches[0];
            if (!cropping) {
                // 롱프레스 전에 크게 움직이면 스크롤 의도 → 크롭 취소 (브라우저가 평소처럼 스크롤)
                if (touchOrigin && (Math.abs(t.clientX - touchOrigin.x) > 10 || Math.abs(t.clientY - touchOrigin.y) > 10)) clearTimeout(timer);
                return;
            }
            e.preventDefault(); // 크롭 중엔 스크롤 차단
            if (!start.current) return;
            const p = ptXY(t.clientX, t.clientY);
            setBox({ x: Math.min(start.current.x, p.x), y: Math.min(start.current.y, p.y), w: Math.abs(p.x - start.current.x), h: Math.abs(p.y - start.current.y) });
        };
        const onTE = () => {
            clearTimeout(timer);
            if (cropping) {
                const b = boxRef.current;
                if (b && b.w > 12 && b.h > 12) onCropRef.current(b.x, b.y, b.w, b.h);
            }
            cropping = false;
            start.current = null;
            setBox(null);
        };

        el.addEventListener('touchstart', onTS, { passive: true });
        el.addEventListener('touchmove', onTM, { passive: false });
        el.addEventListener('touchend', onTE);
        el.addEventListener('touchcancel', onTE);
        return () => {
            clearTimeout(timer);
            el.removeEventListener('touchstart', onTS);
            el.removeEventListener('touchmove', onTM);
            el.removeEventListener('touchend', onTE);
            el.removeEventListener('touchcancel', onTE);
        };
    }, []);

    return (
        <div ref={wrapRef} className="relative inline-block w-full select-none [-webkit-touch-callout:none]"
            onMouseDown={(e) => { start.current = pt(e); setBox({ ...pt(e), w: 0, h: 0 }); }}
            onMouseMove={(e) => { if (!start.current) return; const p = pt(e); setBox({ x: Math.min(start.current.x, p.x), y: Math.min(start.current.y, p.y), w: Math.abs(p.x - start.current.x), h: Math.abs(p.y - start.current.y) }); }}
            onMouseUp={() => { if (box && box.w > 12 && box.h > 12) onCrop(box.x, box.y, box.w, box.h); start.current = null; setBox(null); }}
            onMouseLeave={() => { start.current = null; setBox(null); }}>
            <canvas ref={setRef} className="rd-tl-canvas" />
            {box && <div className="rd-tl-cropbox" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
        </div>
    );
}
