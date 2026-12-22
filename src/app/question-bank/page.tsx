'use client';

import { Fragment, useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { createClient } from '@/utils/supabase/client';
import { usePassInfo } from '@/lib/usePassInfo';
import { SAVED_EXAM_LIMIT } from '@/lib/config';
import { questionBankLoginUrl } from '@/lib/auth-return';
import { DRAFT_KEY, parseDraft, draftContext, shouldRestoreDraft, shouldSearchRestoredDraft } from '@/lib/questions/draft';
import { logQuestionBankEvent, questionBankSession } from '@/lib/analytics/question-bank';
import { indexQuestionTypeGroups, typeDefinitionKey, type TypeDefinitions } from '@/lib/questions/type-groups';
import SaveLocationModal from '@/components/storage/SaveLocationModal';
import AutoGenModal from '@/components/question-bank/AutoGenModal';
import ChatGenModal from '@/components/question-bank/ChatGenModal';
import QbBuddy from '@/components/question-bank/QbBuddy';
import FolderExplorer from '@/components/storage/FolderExplorer';
import { OPEN_STORAGE_EVENT } from '@/lib/storageLink';
import SourceCatalog from '@/components/storage/SourceCatalog';
import FilterSidebar from '@/components/question-bank/FilterSidebar';
import GuidedTour, { TourStep } from '@/components/GuidedTour';

import QuestionRenderer from '@/components/QuestionRenderer';

// 선생님·강사 시험지 만들기 투어
const TEACHER_TOUR_STEPS: TourStep[] = [
    {
        target: '[data-tour="qb-pool"]',
        title: '① 문제 범위 선택',
        body: '출제 자료에서 학교와 시험 회차를 고르세요. 특정 기출에서 들어왔다면 해당 회차가 선택되어 있습니다. 만든 시험지에서는 기존 시험지를 불러올 수 있습니다.',
        placement: 'right',
    },
    { target: '[data-tour="qb-filter"]', title: '② 조건으로 좁히기', body: '과목·단원·난이도·키워드로 원하는 문제만 골라낼 수 있어요.', placement: 'right' },
    { target: '[data-tour="qb-search"]', title: '③ 조건 검색', body: '고른 조건에 맞는 기출 문제를 불러와요. 결과에서 원하는 문제를 담으면 돼요.', placement: 'right' },
    { target: '[data-tour="qb-auto"]', title: '④ 범위에 맞춰 자동 출제', body: '선택 자료의 단원·난이도에 맞는 문항을 자동으로 고릅니다. 이미 담은 문항은 제외하며, 부족하면 범위를 넓히지 않고 안내합니다.', placement: 'bottom' },
    { target: '[data-tour="qb-generate"]', title: '⑤ 시험지 만들기', body: '담은 문제로 나만의 시험지를 만들어요. 완성본은 한글 파일과 PDF로 받을 수 있어요. 저장한 시험지는 보관함에서 다시 받을 수 있습니다.', placement: 'bottom' },
];
import DuplicateCheckModal from '@/components/storage/DuplicateCheckModal';

import ConfigModal from '@/components/question-bank/ConfigModal';
import AnswerPdfBanner from '@/components/question-bank/AnswerPdfBanner';
import { isAnswerEntry, answerExamTitle } from '@/lib/role-cta';
import SimilarQuestionsModal from '@/components/question-bank/SimilarQuestionsModal';
import SolutionViewerModal from '@/components/question-bank/SolutionViewerModal';
import ReportModal from '@/components/ReportModal';
import { prefetchSimilar } from '@/lib/similarPrefetch';
import Header from '@/components/Header';
import AccessPolicy from '@/components/AccessPolicy';
import RecentExams from '@/components/question-bank/RecentExams';
import { hasEntryContext } from '@/lib/questions/entry';
import { formatFileSize } from '@/lib/discovery';
import UploadModal from '@/components/UploadModal';
import PassModal, { passLine } from '@/components/question-bank/PassModal';
import { downloadExamPdf } from '@/lib/pdfDownload';
import LadderModal from '@/components/question-bank/LadderModal';
import { QB_LIMITS } from '@/lib/qbPassConfig';
import { Folder as FolderIcon, Database, X, Trash2, FileText, Search, CheckSquare, ChevronUp, ChevronDown, AlertTriangle } from 'lucide-react';
import { SUBJECT_UNITS, SUBJECTS_2015, SUBJECTS_2022, compareByCurriculum } from '@/lib/curriculum';
import type { UserItem } from '@/types/storage';



// A/B형·가/나형 회차는 같은 학년·월·번호를 공유해서 카드 라벨이 완전히 똑같아진다
// (2010 6월 가형 2번 = 나형 2번). 형은 source_db_id 끝토막에만 있으므로 그걸 꺼내 붙인다.
function examFormLabel(sourceDbId?: string | null): string {
    const m = /_([A-B가나])형$/.exec(sourceDbId || '');
    return m ? ` ${m[1]}형` : '';
}

/**
 * [시험지출제 퍼널 로깅] 2026-08-26.
 * 그전까지는 저장 성공(saved_exam)만 남아, 몇 명이 만들려다 그만뒀는지 알 수 없었다.
 * 행동 횟수와 이용 세션 수를 별도로 집계한다 —
 * 검색·담기는 수십 번 반복되므로 그대로 두면 로그가 행동이 아니라 클릭 수를 세게 된다.
 */
function logQb(step: string, title?: string) { logQuestionBankEvent(step, { detail: title?.slice(0, 200) }); }

export default function QuestionBankPage() {
    const [questions, setQuestions] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [runTeacherTour, setRunTeacherTour] = useState(false);

    // [10/26 대표] 비로그인은 시험지 만들기를 아예 못 쓴다 — 10/25 로봇이 하루 600번 들어와 문제 그림을 받아 갔다.
    //   진입(qb_enter)은 로그인한 사람만 센다(로봇이 지표를 부풀리던 것). 비로그인은 qb_login_wall 로 따로.
    const [authChecked, setAuthChecked] = useState(false);

    // ?tour=1 강제 진입 또는 이 페이지 첫 방문이면 투어 시작 (1회)
    useEffect(() => {
        if (typeof window === 'undefined') return;
        const forced = new URLSearchParams(window.location.search).get('tour') === '1';
        const seen = localStorage.getItem('mathetf_qb_tour_seen');
        // [모바일] 투어가 바텀시트를 자동으로 열고 그 위에 카드를 겹쳐 첫 화면이 이중 오버레이가 됐다(9/7 감사 ③).
        //   폰에서는 자동 시작하지 않는다. ?tour=1 로 직접 부른 경우만 연다.
        if (!forced && window.innerWidth < 768) return;
        if (forced) {
            // DOM/요소 준비 후 시작
            const t = setTimeout(() => setRunTeacherTour(true), 600);
            return () => clearTimeout(t);
        }
    }, []);

    // ?school=○○고등학교 → 그 학교 개인DB만 자동 선택 (학교 페이지 '시험지 만들기'에서 진입)
    const schoolPrefillDone = useRef(false);
    const [savedCount,setSavedCount]=useState(0);
    const [filterVersion,setFilterVersion]=useState(0);
    const [entryLabel,setEntryLabel]=useState('');
    const [entryFailure,setEntryFailure]=useState(false);
    const [answerSource, setAnswerSource] = useState('');
    const answerIntent = !!answerSource;
    const [cart, setCart] = useState<any[]>([]);
    const [draftReady, setDraftReady] = useState(false);
    const restoredDraftRef=useRef(false);
    const searchedRestoredDraft=useRef(false);
    const resumeSearchRef=useRef(false);
    const [catalogNotice, setCatalogNotice] = useState('');
    const [savedExam, setSavedExam] = useState<{ id: string; name: string; bytes?:number; count?:number } | null>(null);
    // [10/7] 시험지 만들기 이용권 — 남은 무료 횟수·이용권 기간, 다 쓰면 결제 창
    const { info: passInfo, setInfo: setPassInfo, refresh: loadPass } = usePassInfo();
    const [showPass, setShowPass] = useState(false);
    const [examPdfStatus, setExamPdfStatus] = useState('');   // [11/5] 완성 창 PDF 받기 진행 문구
    const [passFrom, setPassFrom] = useState('button');   // [10/12] 결제 화면을 어디서 열었나(계측)
    // [10/8] 이용권이 있으면 한 시험지 문항 한도가 늘어난다(QB_LIMITS) — 서버도 같은 기준으로 다시 확인
    const MAX_CART_SIZE: number = (passInfo?.passUntil || passInfo?.admin) ? QB_LIMITS.pass.questions : QB_LIMITS.free.questions;
    const SAVED_LIMIT: number = (passInfo?.passUntil || passInfo?.admin) ? QB_LIMITS.pass.saved : SAVED_EXAM_LIMIT;   // 보관함 한도(10/8)
    const [hasSearched, setHasSearched] = useState(false);
    const [searchError, setSearchError] = useState('');
    const [currentPage, setCurrentPage] = useState(1);
    const [totalQuestions, setTotalQuestions] = useState(0);
    const [countIsEstimate, setCountIsEstimate] = useState(false);
    // [12/5] 전체·유형별 검색은 문항을 먼저 받고 개수는 뒤따라 받는다(서버 countPending). 그 사이엔 불러온 수에 '+' 를 붙여 보여 준다.
    const [countPending, setCountPending] = useState(false);
    // 이번 결과의 개수를 따로 받았는가 — 개수 배지 폭을 처음부터 넓게 잡아, 개수가 도착할 때 머리줄이 두 줄로 바뀌며 카드가 밀리지 않게 한다(휴대폰·태블릿 폭)
    const [countSplit, setCountSplit] = useState(false);
    const [catalogFailed, setCatalogFailed] = useState(false);   // 자료 목록을 못 불러옴 — 「문제 DB가 없습니다」 대신 그 사실을 안내한다
    const itemsPerPage = 50;

    // Toast 알림 시스템
    const [toastMessage, setToastMessage] = useState('');
    const [toastType, setToastType] = useState<'success' | 'error' | 'info'>('info');
    const toastTimerRef = useRef<any>(null);
    const showToast = useCallback((msg: string, type: 'success' | 'error' | 'info' = 'info') => {
        setToastMessage(msg);
        setToastType(type);
        if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
        toastTimerRef.current = setTimeout(() => setToastMessage(''), 3500);
    }, []);

    // Derived State for performance (O(1) lookup)
    const cartIdSet = useMemo(() => new Set((cart || []).filter(item => item && item.id).map(item => item.id)), [cart]);

    const [isGenerating, setIsGenerating] = useState(false);
    const saveInFlight=useRef(false);
    const [recentOpen,setRecentOpen]=useState(false);
    const [isAutoAdding, setIsAutoAdding] = useState(false);
    const [selectedReviewIds, setSelectedReviewIds] = useState<Set<string>>(new Set());
    const [showSaveModal, setShowSaveModal] = useState(false);
    const [similarTarget, setSimilarTarget] = useState<any | null>(null);
    const [solutionTarget, setSolutionTarget] = useState<any | null>(null);
    const [showConfigModal, setShowConfigModal] = useState(false);
    const [showSource, setShowSource] = useState(true);   // [11/11 대표] 시험지 설정 창 「출처 표시」 — 기본 켜짐
    const [viewMode, setViewMode] = useState<'search' | 'review'>('search');
    const [searchSortBy, setSearchSortBy] = useState<'type' | 'exam'>('type');
    const searchSortRef = useRef<'type' | 'exam'>('type');
    const searchRequestToken = useRef(0);
    const countRequestToken = useRef(0);   // 개수만 따로 받는 요청 — 새 검색(1쪽)이 시작되면 이전 검색의 늦은 개수를 버린다
    // [12/5] 자료 목록이 오기 전에 누른 「전체」 검색(아무것도 안 고름)은 목록이 필요 없다 — 자료 id 대신 이 표시 하나를 범위로 넘긴다(서버엔 whole 로 간다).
    //   진입 문맥(?school= 등)·이어하기가 있으면 목록이 와야 범위가 정해지므로 해당하지 않는다(earlyWholeOk).
    const WHOLE_SCOPE = '__whole__';
    const [earlyWholeOk, setEarlyWholeOk] = useState(false);
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        setEarlyWholeOk(!params.has('resume') && !hasEntryContext(params));
    }, []);
    const [typeDefs, setTypeDefs] = useState<TypeDefinitions>({});
    const [collapsedTypeGroups, setCollapsedTypeGroups] = useState<Set<string>>(new Set());
    const typeGroups = useMemo(() => indexQuestionTypeGroups(questions), [questions]);
    // [10/25] 시험별 보기 머리줄 — 자료(source_db_id)가 바뀌는 자리에 '어느 시험지·교재 단원인지'와 문항 수
    const examGroups = useMemo(() => {
        const out: { start: number; count: number; label: string }[] = []; let cur: { start: number; count: number; label: string; src: string } | null = null;
        questions.forEach((q: any, i: number) => {
            const src = q.source_db_id || '';
            if (!cur || cur.src !== src) { cur = { start: i, count: 0, src, label: src.includes(' > ') ? src.split(' > ').join(' › ') : src.replace(/_/g, ' ') || `${q.school || ''} ${q.year || ''}`.trim() }; }
            cur.count++; out.push(cur);
        });
        return out;
    }, [questions]);
    const [loadingMore, setLoadingMore] = useState(false);
    const [hasMoreTypes, setHasMoreTypes] = useState(false);
    // 검색 결과 개수 문구 — 개수를 아직 못 받았으면 불러온 수에 '+'
    //   (개수를 끝내 못 받았어도 더 불러올 것이 없으면 불러온 수가 곧 전체다)
    const totalLabel = countPending ? `${questions.length.toLocaleString()}문항${hasMoreTypes ? '+' : ''}` : `${countIsEstimate ? '약 ' : ''}${totalQuestions.toLocaleString()}문항`;
    useEffect(() => {
        try {
            if (localStorage.getItem('qb_search_sort_by') === 'exam') {
                searchSortRef.current = 'exam';
                setSearchSortBy('exam');
            }
        } catch { }
    }, []);
    // 검색 결과 카드 열 수 (3=크게, 4=많이) — 사용자 선택, localStorage 유지
    const [searchCols, setSearchCols] = useState<3 | 4>(3);
    const [isFilterCollapsed, setIsFilterCollapsed] = useState(false);
    const desktopFilterToggleRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const v = localStorage.getItem('qb_search_cols');
        if (v === '3' || v === '4') setSearchCols(Number(v) as 3 | 4);
    }, []);
    const changeSearchCols = (n: 3 | 4) => { setSearchCols(n); try { localStorage.setItem('qb_search_cols', String(n)); } catch { } };
    const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
    const dragOrderRef = useRef<any[]>([]); // 드래그 중 순서를 ref에만 저장 (re-render 최소화)
    const [showAutoModal, setShowAutoModal] = useState(false);
    const [showChatModal, setShowChatModal] = useState(false);   // [10/11] AI 시험지 도우미(말로 요청)
    const [chatMounted, setChatMounted] = useState(false);
    const [buddyMood, setBuddyMood] = useState<'idle' | 'busy' | 'done'>('idle');
    const [regenerateItem,setRegenerateItem]=useState<any>(null);
    const [user, setUser] = useState<any>(null);
    // [10/16] 문항 오류 제보 — 회원 메일 '오류·오타 어떻게 제보하냐'. 신고 목록(exam_reports)에 group_key 'question:<id>' 로 쌓인다
    const [reportQuestion, setReportQuestion] = useState<any>(null);
    const [isDbInitialized, setIsDbInitialized] = useState(false);
    const isAdmin = user?.email === 'mathofhy@naver.com';
    // [10/20 대표] 운영자 전용 단원 옮기기 — 같은 과목은 바로, 다른 과목은 '이동 대기'(회차 개인DB 확인 후 apply_unit_moves.py 가 옮김)
    const [unitMoves, setUnitMoves] = useState<Record<string, { unit: string; subject: string; queued: boolean }>>({});
    const moveUnit = async (q: any, value: string) => {
        const [subject, unit] = value.split('|');
        if (!subject || !unit) return;
        try {
            const r = await fetch('/api/admin/questions/move-unit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: q.id, subject, unit }) });
            const j = await r.json();
            if (!j.success) { showToast(j.error || '옮기지 못했습니다.', 'error'); return; }
            if (j.mode === 'moved') q.unit = unit;
            setUnitMoves(prev => ({ ...prev, [q.id]: { unit, subject, queued: j.mode === 'queued' } }));
            showToast(j.mode === 'queued' ? `${subject} ${unit}(으)로 이동 대기 — 회차 확인 뒤 옮깁니다` : `${unit}(으)로 옮겼습니다`, 'success');
        } catch { showToast('옮기지 못했습니다.', 'error'); }
    };
    const mainScrollRef = useRef<HTMLDivElement>(null);


    // 해설/유사문항 모달 열릴 때 배경 스크롤 전체 차단
    useEffect(() => {
        if (!solutionTarget && !similarTarget) return;

        const handleWheel = (e: WheelEvent) => {
            const isInsideModal = (e.target as Element)?.closest('[data-modal-scroll]');
            if (!isInsideModal) e.preventDefault();
        };

        document.addEventListener('wheel', handleWheel, { passive: false });
        return () => document.removeEventListener('wheel', handleWheel);
    }, [solutionTarget, similarTarget]);

    // Personal DB State
    const [purchasedDbs, setPurchasedDbs] = useState<any[]>([]);
    const [selectedDbIds, setSelectedDbIds] = useState<string[]>([]);
    // 자료 목록 없이 검색해도 되는가 — 진입 문맥·이어하기가 없고(earlyWholeOk), 초안 복원이 끝났고(복원된 선택이 있으면 selectedDbIds 에 들어와 있다), 아무것도 안 골랐을 때
    const canSearchWithoutCatalog = earlyWholeOk && draftReady && selectedDbIds.length === 0;
    const sourceScopeLabel = selectedDbIds.length === 0 || (purchasedDbs.length > 100 && selectedDbIds.length / purchasedDbs.length >= 0.99)
        ? '전체 출제자료' : `출제자료 ${selectedDbIds.length}개`;
    // 마지막 검색이 실제로 쓴 DB 범위. 미선택('전체 문제 검색')일 때 페이징이 범위를 잃지 않게 한다.
    const lastSearchDbIds = useRef<string[]>([]);
    const lastSearchFilters = useRef<any>(null);
    const [filterState, setFilterState] = useState<any>(null); // Store filters locally for manual search
    const activeFilterCount = ['subjects', 'units', 'concepts', 'difficulty', 'keywords'].reduce(
        (count, key) => count + (Array.isArray(filterState?.[key]) ? filterState[key].length : 0), 0
    ) + (filterState?.mockSlug ? 1 : 0);
    // Derived for legacy support or convenience if needed, but mainly use IDs

    // [퍼널 2026-08-30] ?src=<source_db_id> 로 들어오면 그 회차 문항을 장바구니에 담은 채로 시작한다.
    // 시험지 상세(/exam/[id])의 '이 문항으로 시험지 만들기' 가 여기로 보낸다.
    // 유입 대부분이 네이버 정확매칭 검색으로 시험지 상세에 떨어지는데, 도구로 오면 빈 화면이라
    // 검색부터 다시 시작해야 했다(도구 완주율 20%, 검색→담기 53% 이탈).
    const srcLoaded = useRef(false);

    /** 회차 하나를 통째로 장바구니에 담는다. ?src= 진입과 '이어서 만들기' 카드가 같이 쓴다. */
    // variant='similar1' (10/6): 무료PDF 팝업 '유사문제 풀기' 버튼 — 각 문항을 유사 1순위로 바꾼 시험지로 채운다.
    const fillFromSrc = async (src: string, logTitle: string, variant?: 'similar1') => {
        const res = await fetch('/api/questions/by-ids', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(variant ? { src, variant } : { src }),
        });
        const r = await res.json();
        const data = (r?.data || []) as any[];
        if (!data.length) return 0;
        const params = new URLSearchParams(window.location.search);
        if (!variant && isAnswerEntry(params) && params.get('src') === src) {
            setAnswerSource(src);
            setExamTitle(answerExamTitle(src, data[0]));
        }
        setCart(data.slice(0, MAX_CART_SIZE));
        setViewMode('review');
        setShowMobileSidebar(false);
        logQb('qb_cart_add', logTitle.replace('{n}', String(data.length)));
        if (data.length > MAX_CART_SIZE) {
            showToast(`한 시험지 최대 ${MAX_CART_SIZE}문제라 ${MAX_CART_SIZE}개만 담았습니다.`, 'info');
        } else if (variant && r?.missing > 0) {
            showToast(`${r.missing}문항은 비슷한 문항이 없어 빠졌습니다.`, 'info');
        }
        return data.length;
    };

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        if (srcLoaded.current || hasEntryContext(params)) return;
        // 정답 목적은 로그인 복귀여도 확인되지 않은 초안 대신 원본 회차를 담는다.
        if (params.has('resume') && params.get('intent') !== 'answer') return;
        const src = params.get('src');
        if (!src) return;
        // 같은 회차·variant·intent의 작업은 복원 effect에 맡겨 문항과 제목을 덮어쓰지 않는다.
        let savedDraft = null;
        try { savedDraft = parseDraft(localStorage.getItem(DRAFT_KEY)); } catch { }
        if (shouldRestoreDraft(savedDraft, params)) return;
        srcLoaded.current = true;
        (async () => {
            const similar = new URLSearchParams(window.location.search).get('variant') === 'similar1';
            try { await fillFromSrc(src, similar ? 'from_exam_similar1:{n}' : 'from_exam:{n}', similar ? 'similar1' : undefined); }
            catch { /* 조용히 — 빈 도구로 시작한다 */ }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // [퍼널 2026-09-13] 직접 들어온 사람에게 '직전에 받아간 회차'를 한 번에 담을 카드를 준다.
    //   실측(8/26~9/12): 빈 화면 진입 82명 중 32명이 아무것도 누르지 않고 이탈했고,
    //   그중 21명은 이미 무료PDF 를 받아본 사람이었다. 만들 학교는 있는데 첫 화면에 할 일이 없었다.
    const [resumeItem, setResumeItem] = useState<{ src: string; school: string; count: number; label: string } | null>(null);
    const [resumeBusy, setResumeBusy] = useState(false);
    useEffect(() => {
        const q = new URLSearchParams(window.location.search);
        if (q.get('src') || q.get('school')) return;   // 이미 채워져 들어온 사람에겐 필요 없다
        let alive = true;
        fetch('/api/questions/resume')
            .then(r => r.json())
            .then(r => { if (alive && r?.item) setResumeItem(r.item); })
            .catch(() => { });
        return () => { alive = false; };
    }, []);

    // [강사 유입] ?school= 로 들어오면 그 학교 DB만 선택된 상태로 시작 (학교 페이지 → 시험지 만들기 동선)
    useEffect(() => {
        if (schoolPrefillDone.current || purchasedDbs.length === 0 || hasEntryContext(new URLSearchParams(window.location.search))) return;
        schoolPrefillDone.current = true;
        if (new URLSearchParams(window.location.search).has('resume')) return;
        const raw = new URLSearchParams(window.location.search).get('school');
        if (!raw) return;
        const target = decodeURIComponent(raw);
        const ids = purchasedDbs.filter((d: any) => d.school === target).map((d: any) => d.id);
        if (ids.length > 0) setSelectedDbIds(ids);
    }, [purchasedDbs]);

    // Header & Points State
    const [purchasedPoints, setPurchasedPoints] = useState<number>(0);
    const [earnedPoints, setEarnedPoints] = useState<number>(0);
    const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);

    // Storage Explorer State
    const [showStorageModal, setShowStorageModal] = useState(false);
    // [12/22] 보관함 창 안쪽은 한 번 연 뒤에만 그린다 — 닫힌 채로도 탐색기가 올라가 진입마다 아무도 안 보는 목록(/api/storage/folders?mode=all)을 받았다
    const [storageOpened, setStorageOpened] = useState(false);
    useEffect(() => { if (showStorageModal) setStorageOpened(true); }, [showStorageModal]);
    const [moveUnitId, setMoveUnitId] = useState<string | null>(null);   // 운영자 「단원 옮기기」를 펼친 카드
    const moveSelRef = useRef<HTMLSelectElement | null>(null);
    useEffect(() => { if (moveUnitId) try { (moveSelRef.current as any)?.showPicker?.(); } catch { /* 지원하지 않는 브라우저는 한 번 더 누른다 */ } }, [moveUnitId]);
    const [storageModalMode, setStorageModalMode] = useState<'all' | 'db' | 'exam'>('all');
    // DB/시험지 모달용 프리페치 — 버튼 누르기 전에 미리 받아둬서 열자마자 목록 표시
    const [storagePrefetch, setStoragePrefetch] = useState<{ db?: any; exam?: any }>({});
    const [storageRefreshKey, setStorageRefreshKey] = useState(0);
    const [selectedExamIds, setSelectedExamIds] = useState<string[]>([]);
    const [currentExamItems, setCurrentExamItems] = useState<any[]>([]); // tracks viewItems from FolderExplorer
    const [excludedQuestionIds, setExcludedQuestionIds] = useState<string[]>([]); // 중복출제 방지용 제외 문제 ID

    // [11/12 대표] 「내 시험지 보관함」(상단 계정 메뉴·최근 시험지) — ?open=exams 로 들어오거나 이 화면에서 누르면 '만든 시험지' 폴더 창을 바로 연다
    useEffect(() => {
        const open = () => { setStorageModalMode('exam'); setShowStorageModal(true); setShowMobileSidebar(false); };
        const q = new URLSearchParams(window.location.search);
        if (q.get('open') === 'exams') {
            open();
            q.delete('open');
            window.history.replaceState(window.history.state, '', window.location.pathname + (q.toString() ? `?${q}` : '') + window.location.hash);
        }
        window.addEventListener(OPEN_STORAGE_EVENT, open);
        return () => window.removeEventListener(OPEN_STORAGE_EVENT, open);
    }, []);

    // ESC로 모달 닫기
    useEffect(() => {
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                if (solutionTarget) setSolutionTarget(null);
                else if (similarTarget) setSimilarTarget(null);
                else if (showConfigModal) setShowConfigModal(false);
                else if (showSaveModal) {if(!saveInFlight.current)setShowSaveModal(false);}
                else if (showAutoModal) {setShowAutoModal(false);setRegenerateItem(null);}
                else if (showStorageModal) setShowStorageModal(false);
            }
        };
        document.addEventListener('keydown', handleEsc);
        return () => document.removeEventListener('keydown', handleEsc);
    }, [solutionTarget, similarTarget, showConfigModal, showSaveModal, showAutoModal, showStorageModal]);

    // Pre-fetch Storage Data for Instant Feel — DB/시험지 모달 데이터를 미리 받아 열자마자 표시
    // (storageRefreshKey 변경 시 재프리페치 → 저장 직후에도 최신 유지)
    useEffect(() => {
        if (!user) return;
        // 'db' 미리받기는 쓰는 곳이 없어 뺐다(10/7) — 출제 자료 창은 카탈로그를 직접 읽는다
        (['exam'] as const).forEach((t) => {
            fetch(`/api/storage/folders?mode=all&folderType=${t}`)
                .then(res => res.json())
                .then(data => {
                    if (data && !data.error) setStoragePrefetch(prev => ({ ...prev, [t]: data }));
                })
                .catch(err => console.error(`Storage Pre-fetch Error(${t}):`, err));
        });
    }, [user, storageRefreshKey]);



    const supabase = createClient();

    // 전역 레이아웃의 Footer 때문에 생기는 브라우저 스크롤 제거
    useEffect(() => {
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = ''; };
    }, []);

    // [12/5] 여기서 진입할 때마다 GET /api/questions/facets(문항 수·학교 수 통계)를 불렀는데 화면 어디서도 쓰지 않았다.
    //   questions 정확 개수 세기 3번 + exam_materials 훑기로 1.1~1.4초짜리 조회였다 → 뺐다.

    const fetchMyPoints = async (userId: string) => {
        const { data, error } = await supabase.from('profiles').select('purchased_points, earned_points').eq('id', userId).single();
        if (data) {
            setPurchasedPoints(data.purchased_points || 0);
            setEarnedPoints(data.earned_points || 0);
        }
    };

    useEffect(() => {
        // Check auth
        supabase.auth.getUser().then(({ data }) => {
            setUser(data.user);
            setAuthChecked(true);
            logQb(data.user ? 'qb_enter' : 'qb_login_wall');
            if (data.user) {
                // [10/7] 예전엔 여기서 /api/storage/sync 로 전체 자료(약 2,200개)를 회원마다 user_items 에 복사했다.
                //   지금 출제 자료 창(SourceCatalog)은 /api/questions/catalog 를 바로 읽어서 그 복사본을 아무도 안 쓴다.
                //   방문할 때마다 수천 행을 읽고 쓰기만 해서(누적 58만 행) 뺐다.
                fetchPurchasedDbs(data.user.id, data.user.email ?? undefined).finally(() => setIsDbInitialized(true));
                fetchMyPoints(data.user.id);
            } else {
                // [12/22] 비로그인은 회원 전용 안내만 보인다(10/26) — 쓰지도 않는 자료 목록(압축 뒤 300KB 대)을 받지 않는다
                setIsDbInitialized(true);
            }
        });

        // Do NOT fetch questions initially. Require DB selection.
        setLoading(false);
    }, []);

    const fetchPurchasedDbs = async (userId: string, userEmail?: string) => {
        try {
            const response = await fetch(hasEntryContext(new URLSearchParams(window.location.search)) ? '/api/questions/catalog?fresh=1' : '/api/questions/catalog');   // [12/22] 링크 진입은 새 목록(방금 등록된 회차 대비)
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.error || '자료 목록을 불러오지 못했습니다.');
            const ready = result.data.filter((db: any) => !db.availability);
            const pending = result.data.filter((db: any) => db.availability);
            setPurchasedDbs(ready);
            setCatalogFailed(false);
            setCatalogNotice(pending.length ? `${pending.length}개 자료는 문항 검수 또는 학년 정보 확인 중입니다. 준비된 자료만 선택할 수 있습니다.` : '');
            // 미선택 상태는 검색 시 전체 자료로 해석한다. 시작부터 모든 ID를 선택하면
            // 특정 분류를 '전체 선택'해도 다른 분류가 범위에 남는다.
            if (!restoredDraftRef.current && !new URLSearchParams(window.location.search).has('resume') && !hasEntryContext(new URLSearchParams(window.location.search))) setSelectedDbIds([]);
        } catch (error) {
            setCatalogFailed(true);
            setCatalogNotice(error instanceof Error ? error.message : '자료 목록을 불러오지 못했습니다.');
        }
    };

    // [2단계 로딩 대응] 이미지 도착 전에 담긴 장바구니 항목의 이미지 보충
    // (검색/유사문제 카드를 스켈레톤 상태에서 담으면 question_images 가 null 인 채 들어옴)
    useEffect(() => {
        const missing = (cart || []).filter(c => c && c.id && c.question_images == null).map(c => c.id);
        if (missing.length === 0) return;
        const ids = missing.slice(0, 20);
        fetch('/api/questions/images', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids }),
        })
            .then(r => r.json())
            .then(j => {
                if (!j?.success) return;
                setCart(prev => prev.map(c =>
                    c && ids.includes(c.id) && c.question_images == null
                        ? { ...c, question_images: j.images?.[c.id] || [] }
                        : c
                ));
            })
            .catch(() => { });
    }, [cart]);

    // [성능] 이미지 지연 로딩: 검색 직후 카드는 스켈레톤으로 즉시 뜨고,
    // 이미지는 20개씩 청크로 받아 도착하는 대로 채운다.
    // [성능 2026-10-01] 청크를 하나씩 기다리지 않고 동시에 보낸다(50장 = 3청크 → 왕복 1번 시간).
    // 토큰: 새 검색/페이지 이동 시 이전 검색의 늦은 응답이 화면을 덮어쓰지 않게 차단.
    const imageLoadToken = useRef(0);
    const loadImagesProgressively = async (ids: string[], append = false) => {
        const token = append ? imageLoadToken.current : ++imageLoadToken.current;
        const CHUNK = 20;
        const chunks: string[][] = [];
        for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
        await Promise.all(chunks.map(async chunk => {
            let imagesMap: Record<string, any[]> | null = null;
            try {
                const res = await fetch('/api/questions/images', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids: chunk }),
                });
                const json = await res.json();
                if (res.ok && json.success) imagesMap = json.images || {};
            } catch { /* 아래에서 빈 배열 처리 */ }
            if (imageLoadToken.current !== token) return; // 새 검색 시작됨 → 버림
            // 실패한 청크는 빈 배열로 채워 스켈레톤이 영원히 남지 않게 함
            setQuestions(prev => prev.map(q =>
                chunk.includes(q.id)
                    ? { ...q, question_images: (imagesMap && imagesMap[q.id]) || [], imageLoadError: imagesMap === null }
                    : q
            ));
        }));
    };

    const retryQuestionImages = async (id: string) => {
        const update = (images: any[] | null, failed: boolean) => {
            const patch = (items: any[]) => items.map(q => q.id === id ? { ...q, question_images: images, imageLoadError: failed } : q);
            setQuestions(patch); setCart(patch);
        };
        update(null, false);
        try {
            const res = await fetch('/api/questions/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [id] }) });
            const result = await res.json();
            if (!res.ok || !result.success) throw new Error('이미지 요청 실패');
            update(result.images?.[id] || [], false);
        } catch { update([], true); }
    };

    // [10/25 대표] 교재(내 개인DB)만 고른 검색은 기본이 시험별(교재 번호순) — 유형별은 학교 기출용 기본값.
    //   보기 선택은 교재/기출 따로 기억한다(교재에서 유형별을 고른 사람은 교재에서만 유형별).
    const privateDbIdSet = useMemo(() => new Set<string>(purchasedDbs.filter((d: any) => d.private).map((d: any) => d.id)), [purchasedDbs]);   // [12/5] find 를 id 마다 돌면 묶음 수 × 자료 수
    const isTextbookScope = (ids: string[] | undefined) => !!ids?.length && ids.every(id => privateDbIdSet.has(id));
    const sortKeyFor = (ids: string[] | undefined) => isTextbookScope(ids) ? 'qb_search_sort_by_textbook' : 'qb_search_sort_by';
    const preferredSort = (ids: string[] | undefined): 'type' | 'exam' => {
        let v: string | null = null; try { v = localStorage.getItem(sortKeyFor(ids)); } catch { }
        return v === 'type' || v === 'exam' ? v : isTextbookScope(ids) ? 'exam' : 'type';
    };
    const fetchQuestions = async (dbFilter?: any, advancedFilters?: any, targetPage: number = 1, explicitSort?: 'type' | 'exam') => {
        let sortBy = explicitSort ?? searchSortRef.current;
        if (!explicitSort && targetPage === 1 && Array.isArray(dbFilter) && dbFilter.length) {
            sortBy = preferredSort(dbFilter);
            if (sortBy !== searchSortRef.current) { searchSortRef.current = sortBy; setSearchSortBy(sortBy); }
        }
        const requestToken = ++searchRequestToken.current;
        const append = sortBy === 'type' && targetPage > 1;
        if (!append) ++imageLoadToken.current;
        // Security: Do not fetch ANY questions if no specific DB filter is provided
        // This prevents leaking 'sorted' questions that the user hasn't purchased.
        if (!dbFilter) {
            setQuestions([]);
            setLoading(false);
            setLoadingMore(false);
            return;
        }

        setLoading(!append);
        setLoadingMore(append);
        setSearchError('');
        if (targetPage === 1) {
            setCurrentPage(1);
            setCollapsedTypeGroups(new Set());
            setCountPending(false);   // 이전 검색의 '개수 기다리는 중' 표시가 새 검색(실패 포함)에 남지 않게
            setCountSplit(false);
            lastSearchDbIds.current = dbFilter;
            lastSearchFilters.current = advancedFilters;
        }

        // [보안] 문제 콘텐츠는 더 이상 클라이언트가 DB를 직접 조회하지 않는다.
        // RLS를 잠그고, 오직 서버 라우트(/api/questions/search)를 통해서만 콘텐츠가 나간다.
        // (서버에서 페이지 상한 + IP 속도제한으로 대량 스크래핑 방지)
        // [성능 2026-10-01] 서버는 자료 id 만 쓴다(resolveScope). 예전엔 자료 설명을 통째로 보내
        // '전체' 검색 한 번에 1.1MB 를 올렸다(휴대폰에서 체감). id 만 보내면 ~80KB.
        // [12/5] ① includes 로 고르면 5,739 × 5,739 번 비교(누를 때마다 76ms, 느린 기기 0.4초 멈춤) → Set.
        //   ② 쓸 수 있는 자료를 전부 고른 검색(미선택 포함)은 id 5,739개(224KB)를 올리지 않고 whole 표시만 보낸다 — 서버가 같은 목록으로 채운다.
        const wholeEarly = dbFilter.length === 1 && dbFilter[0] === WHOLE_SCOPE;   // 자료 목록이 오기 전에 시작한 「전체」 검색
        const wanted = new Set<string>(dbFilter);
        const pickedDbs: string[] = wholeEarly ? [] : dbFilter.length > 0 ? purchasedDbs.filter(d => wanted.has(d.id)).map(d => d.id) : [];
        const whole = wholeEarly || (pickedDbs.length > 0 && pickedDbs.length === purchasedDbs.length);
        const searchBody = {
            selectedDbs: whole ? [] : pickedDbs,
            whole,
            purchasedDbsCount: purchasedDbs.length,
            excludedQuestionIds,
            advancedFilters: { ...advancedFilters, sortBy },
            page: targetPage,
            splitCount: true,
        };
        const countToken = targetPage === 1 ? ++countRequestToken.current : countRequestToken.current;

        try {
            const res = await fetch('/api/questions/search', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(searchBody),
            });
            const result = await res.json();
            if (searchRequestToken.current !== requestToken) return;
            if (!res.ok || !result.success) {
                throw new Error(result.error || '데이터베이스 검색 중 오류가 발생했습니다.');
            }
            const data = result.data || [];
            // [성능] 예전엔 검색 응답에 이미지가 없어 카드 골격(스켈레톤)을 먼저 띄우고 /api/questions/images 에서 청크로 뒤따라 채웠다.
            // [12/5] 서버가 그림 정보(images)를 같이 실어 보내면 바로 쓴다 — 예전엔 항상 따로 받았다(왕복 한 번, 0.3~0.6초). 없으면(옛 서버·실패) 예전처럼 따로 받는다.
            const embedded: Record<string, any[]> | null = result.images && typeof result.images === 'object' ? result.images : null;
            const cards = data.map((q: any) => ({ ...q, question_images: embedded ? (embedded[q.id] ?? []) : null }));
            setQuestions(prev => {
                if (!append) return cards;
                const loadedIds = new Set(prev.map(q => q.id));
                return [...prev, ...cards.filter((q: any) => !loadedIds.has(q.id))];
            });
            setTypeDefs(prev => append ? { ...prev, ...result.typeDefs } : result.typeDefs || {});
            setHasMoreTypes(data.length === itemsPerPage);
            setCurrentPage(targetPage);
            if (!embedded) loadImagesProgressively(data.map((q: any) => q.id), append);
            if (result.count !== null && result.count !== undefined) {
                setTotalQuestions(result.count);
                setCountIsEstimate(Boolean(result.countIsEstimate));
                setCountPending(false);
            } else if (result.countPending && targetPage === 1) {
                // 문항은 왔고 개수는 따로 받는다. 한 번 실패하면 1.5초 뒤 한 번 더, 그래도 안 되면 '+' 표시로 남는다(검색 자체는 정상).
                setCountPending(true);
                setCountSplit(true);
                const askCount = (triesLeft: number) => {
                    fetch('/api/questions/search', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...searchBody, countOnly: true }) })
                        .then(r => r.json())
                        .then(c => {
                            if (countRequestToken.current !== countToken) return;
                            if (!c?.success || typeof c.count !== 'number') throw new Error('count');
                            setTotalQuestions(c.count);
                            setCountIsEstimate(Boolean(c.countIsEstimate));
                            setCountPending(false);
                        })
                        .catch(() => { if (triesLeft > 0 && countRequestToken.current === countToken) window.setTimeout(() => { if (countRequestToken.current === countToken) askCount(triesLeft - 1); }, 1500); });
                };
                askCount(1);
            }
            if (targetPage === 1) setHasSearched(true);
            if (data.length === 0 && targetPage === 1) {
                setIsFilterCollapsed(false);
                // [퍼널] 검색 15명 → 장바구니 7명(53% 이탈)의 원인이
                // '결과가 0건' 인지 '찾았는데 안 담음' 인지 지금 로그로는 구분이 안 된다.
                logQb('qb_search_empty', `f:${Object.keys(advancedFilters || {}).filter(k => (advancedFilters as any)[k]?.length).join(',') || 'none'}`);
                showToast('해당 조건에 일치하는 문항이 없습니다. (0건)', 'info');
            }
        } catch (err: any) {
            if (searchRequestToken.current !== requestToken) return;
            if (targetPage === 1) setIsFilterCollapsed(false);
            console.error("fetchQuestions error:", err);
            const message = err.message || '오류가 발생했습니다.';
            setSearchError(message);
            showToast(`검색 실패: ${message}`, 'error');
            if (!append) setQuestions([]);
        } finally {
            if (searchRequestToken.current === requestToken) {
                setLoading(false);
                setLoadingMore(false);
            }
        }

    };

    const handleSearch = () => {
        // [12/5] 자료 목록 없이도 되는 검색: 아무것도 안 고른 「전체」 검색(진입 문맥·이어하기 없음)은 자료 id 가 필요 없다(서버엔 whole 표시로 간다).
        //   그래서 목록이 오기 전(진입 직후 0.7~1초, 전용 교재가 많은 계정은 더 길다)이나 목록 요청이 실패한 뒤에도 그대로 보낸다.
        //   범위를 골랐거나 진입 문맥이 있으면 목록이 와야 하므로 기다리게 한다(예전엔 이때 '사용할 수 있는 문제 DB가 없습니다' 가 잘못 떴다).
        //   단추의 막힘 판정(canSearchWithoutCatalog)과 같은 값을 쓴다.
        const withoutCatalog = (!isDbInitialized || catalogFailed) && canSearchWithoutCatalog;
        if (!isDbInitialized && !withoutCatalog) {
            showToast('자료 목록을 불러오는 중입니다. 잠시 후 다시 눌러주세요.', 'info');
            return;
        }
        if(entryFailure&&!selectedDbIds.length){showToast('진입한 범위에 출제 자료가 없습니다. 자료를 직접 선택하거나 전체 검색으로 전환해주세요.','error');return;}
        // [퍼널 2026-08-29] 예전엔 DB 미선택이면 토스트만 띄우고 막았다.
        // 로그를 붙여 재보니 도구 진입 29명 중 8명(28%)이 첫 동작에서 여기서 튕겼다.
        // 게다가 화면 제목은 이 상태에서 '전체 문제 검색' 이라고 써 있어 앞뒤가 안 맞았다.
        //
        // 서버(/api/questions/search)는 '전체 선택'(selectedDbs >= purchasedDbsCount)이면
        // 학교·DB 필터를 아예 걸지 않는다. 즉 '아무것도 안 고름' 과 '전체 선택' 의 결과가 같아야 맞다.
        // 그래서 미선택이면 보유 DB 전체를 넘긴다 — 사용자가 '전체 선택' 버튼을 누른 것과 똑같은 요청이라
        // 노출되는 문항이 늘지 않는다. 무료 기간이 끝나 purchasedDbs 가 '구매한 것' 으로 좁혀지면
        // 이 경로도 자동으로 그만큼만 검색한다.
        const effectiveDbIds = withoutCatalog ? [WHOLE_SCOPE]
            : selectedDbIds.length > 0
            ? selectedDbIds
            : purchasedDbs.map((d: any) => d.id);

        if (effectiveDbIds.length === 0 && catalogFailed) {
            // [12/5] 목록 요청이 실패한 것이지 자료가 없는 것이 아니다 — 아래 안내('문제 DB가 없습니다')가 잘못 뜨던 경우
            showToast('자료 목록을 불러오지 못했습니다. 새로고침한 뒤 다시 시도해주세요.', 'error');
            return;
        }
        if (effectiveDbIds.length === 0) {
            // 정말로 쓸 수 있는 DB 가 하나도 없는 경우 — 고르라고 해봐야 고를 게 없다
            logQb('qb_search', 'blocked:empty_catalog');
            showToast('아직 사용할 수 있는 문제 DB가 없습니다. 홈에서 학교 기출을 담아주세요.', 'info');
            return;
        }

        logQb('qb_db_select', withoutCatalog ? 'dbs:early' : `dbs:${effectiveDbIds.length}`);
        logQb('qb_search', withoutCatalog ? 'all:early' : selectedDbIds.length > 0 ? `dbs:${effectiveDbIds.length}` : `all:${effectiveDbIds.length}`);
        setHasSearched(false);
        setIsFilterCollapsed(true);
        // 이전 결과를 아래까지 본 상태에서도 새 검색의 로딩과 첫 카드를 바로 보여준다.
        if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
        if (window.innerWidth >= 768) window.requestAnimationFrame(() => desktopFilterToggleRef.current?.focus());
        lastSearchDbIds.current = effectiveDbIds;
        fetchQuestions(effectiveDbIds, filterState, 1);
    };

    const handlePageChange = (newPage: number) => {
        // 미선택 상태로 '전체 문제 검색' 을 했으면 2페이지도 같은 범위여야 한다.
        // selectedDbIds 를 그대로 쓰면 빈 배열이 넘어가 2페이지부터 0건이 된다.
        fetchQuestions(lastSearchDbIds.current.length > 0 ? lastSearchDbIds.current : selectedDbIds,
                       lastSearchFilters.current, newPage);
        // Scroll to top of the actual scrollable container
        if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
    };

    // 자료를 고르는 즉시 보기 단추도 맞춰 둔다(검색 전부터 '시험별'이 눌려 보이게)
    useEffect(() => {
        if (!selectedDbIds.length || !purchasedDbs.length) return;
        const v = preferredSort(selectedDbIds);
        if (v !== searchSortRef.current) { searchSortRef.current = v; setSearchSortBy(v); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedDbIds, purchasedDbs]);
    const changeSearchSortBy = (sortBy: 'type' | 'exam') => {
        if (searchSortRef.current === sortBy) return;
        searchSortRef.current = sortBy;
        setSearchSortBy(sortBy);
        setCollapsedTypeGroups(new Set());
        setCurrentPage(1);
        try { localStorage.setItem(sortKeyFor(lastSearchDbIds.current.length ? lastSearchDbIds.current : selectedDbIds), sortBy); } catch { }
        if (hasSearched || lastSearchDbIds.current.length > 0) {
            fetchQuestions(lastSearchDbIds.current.length ? lastSearchDbIds.current : selectedDbIds,
                lastSearchFilters.current, 1, sortBy);
            if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
        }
    };

    const handleDbToggle = (dbId: string) => {
        let newIds = [...selectedDbIds];
        if (newIds.includes(dbId)) {
            newIds = newIds.filter(id => id !== dbId);
        } else {
            newIds.push(dbId);
        }
        setSelectedDbIds(newIds);

        if (newIds.length === 0) {
            setQuestions([]);
        }
        // No auto fetch
    };



    // 로그인 여부와 무관하게 같은 출제 자료 카탈로그를 보여준다.
    const guestDbInitialData = useMemo(() => {
        const items = [...purchasedDbs]
            .sort((a: any, b: any) =>
                (a.school || '').localeCompare(b.school || '', 'ko')
                || (Number(b.exam_year) || 0) - (Number(a.exam_year) || 0))
            .map((db: any) => {
                // FileGrid 그룹핑 규칙(고N / N학기 중간·기말 / 연도)에 맞춰 이름 구성
                const isMock = db.exam_type === '모의고사' || db.exam_type === '수능';
                const isAdmission = db.exam_type === '입학시험';
                const gradePart = db.grade ? `고${String(db.grade).replace('고', '')}` : '';
                const examPart = isAdmission ? '입학시험' : isMock
                    ? `${db.semester ? db.semester + '월 ' : ''}${db.exam_type}`
                    : `${db.semester ? db.semester + '학기 ' : ''}${db.exam_type?.includes('중간') ? '중간' : db.exam_type?.includes('기말') ? '기말' : (db.exam_type || '')}`;
                return {
                    id: db.id,
                    folder_id: 'root',
                    user_id: 'guest',
                    type: 'personal_db' as const,
                    reference_id: db.id,
                    // 회원 전용 개인DB(10/6)는 운영자가 정한 상품 이름 그대로
                    name: db.private ? `${db.title} [내 개인DB]` : `${db.school} ${gradePart} ${db.exam_year ? db.exam_year + '년' : ''} ${examPart} ${db.subject || ''} [개인DB]`.replace(/\s+/g, ' ').trim(),
                    created_at: '',
                    details: db,
                };
            });
        return { folders: [], items, isUnified: true };
    }, [purchasedDbs]);

    const handleStorageItemSelect = async (item: UserItem) => {
        if (item.type === 'personal_db') {
            handleDbToggle(item.reference_id);
            // 개인디비 선택 시 창이 닫히지 않음 - 조건검색하기 버튼에서 닫힘
        } else if (item.type === 'saved_exam') {
            // [V73] Toggle Selection instead of instant load
            setSelectedExamIds(prev => {
                if (prev.includes(item.id)) return prev.filter(id => id !== item.id);
                return [...prev, item.id];
            });
        } else {
            showToast('알 수 없는 파일 형식입니다.', 'error');
        }
    };

    // [V73] Dedicated Load function for editing
    const handleEditSelectedExam = async () => {
        if (selectedExamIds.length === 0) return showToast('수정할 시험지를 선택해주세요.', 'info');
        if (selectedExamIds.length > 1) return showToast('한 번에 하나의 시험지만 수정할 수 있습니다.', 'info');

        const examId = selectedExamIds[0];
        setLoading(true);
        try {
            // Fetch the item to get details (question_ids)
            const { data: item, error: itemError } = await supabase
                .from('user_items')
                .select('*')
                .eq('id', examId)
                .single();

            if (itemError || !item) throw new Error("시험지 정보를 불러올 수 없습니다.");

            const qIds = item.details?.question_ids;
            if (!qIds || !Array.isArray(qIds) || qIds.length === 0) {
                return showToast('이 시험지는 재편집 기능을 지원하지 않는 이전 버전입니다. 새록게 생성한 시험지부터 재편집이 가능합니다.', 'info');
            }

            const res = await fetch('/api/questions/by-ids', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: qIds }),
            });
            const result = await res.json();
            if (!res.ok || !result.success) throw new Error(result.error || '문항 데이터를 불러올 수 없습니다.');
            const data = result.data;
            if (!data || data.length === 0) throw new Error('문항 데이터를 불러올 수 없습니다.');

            const sortedData = qIds.map((id: string) => data.find((q: any) => q.id === id)).filter(Boolean);
            setCart(sortedData);
            setViewMode('review');
            setShowStorageModal(false);
            setSelectedExamIds([]); // Reset selection
            showToast(`"${item.name}" 시험지 구성을 불러왔습니다.`, 'success');
        } catch (err: any) {
            console.error("Failed to load exam questions:", err);
            showToast('시험지 데이터를 불러오는데 실패했습니다.', 'error');
        } finally {
            setLoading(false);
        }
    };

    // [V73] Bulk Delete for Exams
    const handleBulkDeleteExams = async () => {
        if (selectedExamIds.length === 0) return showToast('삭제할 시험지를 선택해주세요.', 'info');
        if (!confirm(`${selectedExamIds.length}개의 시험지를 영구 삭제하시겠습니까?`)) return;

        setLoading(true);
        let successCount = 0;
        let failCount = 0;
        try {
            // [성능] 순차 N회 요청 → 병렬 처리 (20개 삭제 시 20번 대기 → 동시)
            const results = await Promise.allSettled(
                selectedExamIds.map(id =>
                    fetch(`/api/storage/items?id=${id}`, { method: 'DELETE' }).then(async (res) => {
                        if (!res.ok) {
                            const errData = await res.json().catch(() => ({}));
                            console.error(`[DeleteExam] Failed to delete id=${id}, status=${res.status}`, errData);
                            throw new Error(`status ${res.status}`);
                        }
                        return true;
                    })
                )
            );
            for (const r of results) {
                if (r.status === 'fulfilled') successCount++;
                else failCount++;
            }
            setSelectedExamIds([]);
            setStorageRefreshKey(prev => prev + 1);
            if (failCount > 0) {
                showToast(`${successCount}개 삭제 완료, ${failCount}개 삭제 실패. 실패한 항목은 새로고침 후 다시 시도해주세요.`, 'error');
            } else {
                showToast(`${successCount}개 시험지가 삭제되었습니다.`, 'success');
            }
        } catch (e) {
            console.error(e);
            showToast('삭제 중 오류가 발생했습니다.', 'error');
        } finally {
            setLoading(false);
        }
    };

    // [11/14 대표] 보관함 시험지 줄의 「비슷한 문제로」 — 각 문항을 유사 1순위로 바꾼 새 시험지를 편집 화면에 담는다.
    //   바로 저장하지 않는다(유사 1순위 적합률이 40% 남짓 — 강사가 보고 「유사 교체」로 고친 뒤 저장).
    //   원본 시험지와 강사가 고른 이전 시험지(이미 낸 회차)의 문항은 빼고 다음 순위를 쓴다.
    const [similarBase, setSimilarBase] = useState<any | null>(null);
    const buildSimilarExam = async (base: any, exclude: string[]) => {
        setSimilarBase(null);
        const baseIds: string[] = (base?.details?.question_ids || []).map((q: any) => typeof q === 'string' ? q : q?.id).filter(Boolean);
        if (!baseIds.length) { showToast('이 시험지에는 문항 기록이 없어 비슷한 문제를 찾을 수 없습니다.', 'info'); return; }
        if (cart.length && !window.confirm(`지금 담아 둔 ${cart.length}문항을 비우고 새 시험지를 만들까요?`)) return;
        showToast('비슷한 문제를 찾는 중…', 'info');
        const r = await fetch('/api/questions/by-ids', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ variant: 'similar1', base: baseIds, exclude }),
        }).then(x => x.json()).catch(() => null);
        const data = (r?.data || []) as any[];
        if (!data.length) { showToast(r?.error || '비슷한 문제를 찾지 못했습니다.', 'error'); return; }
        setCart(data.slice(0, MAX_CART_SIZE));
        setExamTitle(`${base.name || '시험지'} 비슷한 문제`);
        setViewMode('review');
        setShowStorageModal(false);
        setShowMobileSidebar(false);
        logQb('qb_cart_add', `similar_exam:${data.length}`);
        showToast(r?.missing > 0
            ? `비슷한 문제 ${data.length}개를 담았습니다. ${r.missing}문항은 맞는 문제가 없어 빠졌습니다. 확인 후 저장하세요.`
            : `비슷한 문제 ${data.length}개를 담았습니다. 확인 후 저장하세요.`, 'success');
    };

    const handleBulkDownloadExams = async (format: 'hml' | 'pdf' = 'hml') => {
        if (selectedExamIds.length === 0) return showToast('다운로드할 시험지를 선택해주세요.', 'info');
        if (examPdfStatus) return;
        // 보관함의 동일 시험지를 다시 받는 경로는 저장/횟수 차감을 호출하지 않는다.
        // [11/14 대표] 한글 여러 장은 압축 없이 한글 파일 그대로 하나씩 — 「압축 푸는 수고를 왜 사용자가」.
        //   크롬은 두 번째 파일부터 「여러 파일 다운로드」 허용을 한 번 묻는다(사이트가 끌 수 없음) → 미리 안내.
        //   파일을 먼저 받아 확인한 뒤 저장해서, 실패한 시험지는 이름으로 알린다(건의 89994210: 한 장만 받아짐).
        if (format === 'hml') {
            const names = new Map((currentExamItems || []).map((i: any) => [i.id, i.name]));
            if (selectedExamIds.length > 1) showToast(`한글 파일 ${selectedExamIds.length}개를 차례로 받습니다. 브라우저가 「여러 파일 다운로드」를 물으면 「허용」을 눌러 주세요.`, 'info');
            const failed: string[] = [];
            for (const id of selectedExamIds) {
                try {
                    const res = await fetch(`/api/storage/download?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
                    if (!res.ok) throw new Error(await res.text());
                    const cd = res.headers.get('content-disposition') || '';
                    const m = cd.match(/filename\*=UTF-8''([^;]+)/i);
                    const filename = m ? decodeURIComponent(m[1]) : `${names.get(id) || '시험지'}.hml`;
                    const url = URL.createObjectURL(await res.blob());
                    const link = document.createElement('a');
                    link.href = url; link.download = filename; link.style.display = 'none';
                    document.body.appendChild(link); link.click(); document.body.removeChild(link);
                    setTimeout(() => URL.revokeObjectURL(url), 60_000);
                } catch {
                    failed.push(names.get(id) || '시험지');
                }
                await new Promise(ok => setTimeout(ok, 700));
            }
            if (failed.length) showToast(`${failed.length}개는 받지 못했습니다: ${failed.join(', ')}`, 'error');
            return;
        }
        for (const id of selectedExamIds) {
            setExamPdfStatus('PDF 요청 중…');
            try { await downloadExamPdf(id, setExamPdfStatus); }
            catch (e: any) { showToast(e?.message || 'PDF를 받지 못했습니다.', 'error'); }
            finally { setExamPdfStatus(''); }
        }
    };

    const handleSimilarReplace = (oldQ: any, newQ: any) => {
        setCart(prev => {
            const idx = prev.findIndex(item => item.id === oldQ.id);
            if (idx === -1) return prev;
            const newCart = [...prev];
            newCart[idx] = newQ;
            return newCart;
        });
        setSimilarTarget(null);
    };

    // [유사문제 삽입] baseQuestion 바로 뒤에 삽입 (이미 추가된 유사문제들 뒤로)
    const handleAddSimilarAfter = (baseQ: any, newQ: any) => {
        setCart(prev => {
            const alreadyIn = prev.find(q => q.id === newQ.id);
            if (alreadyIn) {
                // 이미 담긴 경우 → 제거
                return prev.filter(q => q.id !== newQ.id);
            }
            // 50개 제한 체크
            if (prev.length >= MAX_CART_SIZE) {
                showToast(`한 시험지에 최대 ${MAX_CART_SIZE}문제까지만 담을 수 있습니다.`, 'info');
                return prev;
            }
            const baseIdx = prev.findIndex(q => q.id === baseQ.id);
            if (baseIdx === -1) return [...prev, { ...newQ, _similarOf: baseQ.id }];
            // baseQ 뒤에 이미 있는 유사문제들을 건너뛰고 삽입
            let insertAt = baseIdx + 1;
            while (insertAt < prev.length && prev[insertAt]._similarOf === baseQ.id) {
                insertAt++;
            }
            const newCart = [...prev];
            newCart.splice(insertAt, 0, { ...newQ, _similarOf: baseQ.id });
            return newCart;
        });
    };

    // [유사문항 자동추가] Promise.allSettled로 병렬 호출 (기존 직렬: 최대 100초 → 병렬: 1~2초)
    const handleAutoAddSimilar = async () => {
        if (cart.length === 0) return;
        if (!user) { setShowLoginGate(true); return; } // 유사문항 자동추가는 로그인 필요
        setIsAutoAdding(true);

        const targetQuestions = selectedReviewIds.size > 0
            ? cart.filter(q => !q._similarOf && selectedReviewIds.has(q.id))
            : cart.filter(q => !q._similarOf);

        const existingIds = new Set(cart.map(q => q.id));
        const availableSlots = MAX_CART_SIZE - cart.length;
        const eligible = targetQuestions.slice(0, Math.max(0, availableSlots));
        const skippedCount = targetQuestions.length - eligible.length;

        // 병렬 API 호출 (기존 for-await 직렬 → Promise.allSettled 병렬)
        const apiResults = await Promise.allSettled(
            eligible.map(baseQ =>
                fetch(`/api/pro/similar-questions?id=${baseQ.id}&limit=1&nolog=1`)
                    .then(r => r.ok ? r.json() : null)
                    .catch(() => null)
                    .then(data => ({
                        baseId: baseQ.id,
                        similar: data?.success && data?.data?.[0] ? data.data[0] : null
                    }))
            )
        );

        // baseId → similar 맵 구성 (중복/기존 제외)
        // [버그수정] 이전엔 insertMap(키=baseId)에 대해 insertMap.has(similar.id)로 검사해
        // 중복 가드가 전혀 작동하지 않아 같은 유사문항이 두 번 삽입될 수 있었음.
        // → 삽입된 similar.id 를 별도 Set 으로 추적해 검사.
        const insertMap = new Map<string, any>();
        const usedSimilarIds = new Set<string>();
        for (const result of apiResults) {
            if (result.status === 'fulfilled' && result.value?.similar) {
                const { baseId, similar } = result.value;
                if (!existingIds.has(similar.id) && !usedSimilarIds.has(similar.id)) {
                    insertMap.set(baseId, similar);
                    usedSimilarIds.add(similar.id);
                }
            }
        }

        // 원본 cart 순서대로 올바른 위치에 삽입
        let updatedCart = [...cart];
        let addedCount = 0;
        let offset = 0;

        for (let i = 0; i < cart.length; i++) {
            const baseQ = cart[i];
            const similar = insertMap.get(baseQ.id);
            if (!similar) continue;

            const baseIdxInUpdated = i + offset;
            let insertAt = baseIdxInUpdated + 1;
            // 이미 있는 유사문항 이후에 삽입
            while (insertAt < updatedCart.length && updatedCart[insertAt]._similarOf === baseQ.id) {
                insertAt++;
            }
            updatedCart = [
                ...updatedCart.slice(0, insertAt),
                { ...similar, _similarOf: baseQ.id },
                ...updatedCart.slice(insertAt)
            ];
            addedCount++;
            offset++;
        }

        setCart(updatedCart);
        setSelectedReviewIds(new Set());
        setIsAutoAdding(false);
        if (skippedCount > 0) {
            showToast(`유사문항 자동추가 완료! ${addedCount}개 추가됨. (최대 ${MAX_CART_SIZE}문제 제한으로 ${skippedCount}개 생략)`, 'success');
        } else {
            showToast(`유사문항 자동추가 완료! ${addedCount}개 추가됨`, 'success');
        }
    };



    /**
     * [수업 사다리 2026-08-30] 문항 하나 → 기초·유형·목표 3단으로 장바구니를 채운다.
     * 사용자(현직 강사)가 "쉬운것부터 사다리 하는건 강사가 수업을 구성할때 필요한 단계"라고 했다.
     * 킬러 하나 가르치려고 하위 문제를 검색창에서 뒤지던 것을 없앤다.
     */
    // [10/7] 버튼을 누르면 바로 담지 않고 사다리 창을 연다 — 단계별 개수 선택·문항 교체 후 담기(LadderModal)
    const [ladderTarget, setLadderTarget] = useState<any>(null);
    const addLadder = (qs: any[], summary: string) => {
        const room = MAX_CART_SIZE - cart.length;
        const add = qs.filter(q => !cartIdSet.has(q.id)).slice(0, Math.max(0, room));
        if (add.length === 0) { showToast(`장바구니가 이미 ${MAX_CART_SIZE}문제로 가득 찼습니다.`, 'info'); return; }
        setCart((prev) => [...(Array.isArray(prev) ? prev : []), ...add]);
        void fetch('/api/log/feature', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feature: 'qb_ladder', title: summary }) }).catch(() => {});
        setLadderTarget(null);
        showToast(`${summary} — ${add.length}문항을 순서대로 담았습니다.${add.length < qs.length ? ' (장바구니가 가득 차 일부만)' : ''}`, 'success');
    };

    const toggleCart = (question: any) => {
        if (cart.find(q => q.id === question.id)) {
            setCart(cart.filter(q => q.id !== question.id));
        } else {
            if (cart.length >= MAX_CART_SIZE) {
                showToast(`한 시험지에 최대 ${MAX_CART_SIZE}문제까지만 담을 수 있습니다.`, 'info');
                return;
            }
            logQb('qb_cart_add');   // [퍼널] 담을 때만(12/22 — 전에는 뺄 때도 나갔다)
            setCart([...cart, question]);
        }
    };

    const handleSelectAllToggle = () => {
        if (!questions || questions.length === 0) return;

        // [퍼널] 담기 경로가 둘이라 여기도 남긴다. 개별 클릭(toggleCart)만 걸어뒀더니
        // 전체선택으로 50문항을 담아 저장해도 qb_cart_add 가 안 찍혔다(8/26 확인).
        logQb('qb_cart_add', 'select_all');

        const allInSearchInCart = questions.every(q => q && cartIdSet.has(q.id));

        if (allInSearchInCart) {
            // Remove all current search results from cart
            const searchIds = new Set(questions.filter(q => q && q.id).map(q => q.id));
            setCart(prev => (Array.isArray(prev) ? prev : []).filter(c => c && !searchIds.has(c.id)));
        } else {
            // Add all current search results to cart (avoiding duplicates)
            const toAdd = questions.filter(q => q && q.id && !cartIdSet.has(q.id));
            const currentCart = Array.isArray(cart) ? cart : [];
            const remaining = MAX_CART_SIZE - currentCart.length;
            if (remaining <= 0) {
                showToast(`한 시험지에 최대 ${MAX_CART_SIZE}문제까지만 담을 수 있습니다.`, 'info');
                return;
            }
            if (toAdd.length > remaining) {
                showToast(`최대 ${MAX_CART_SIZE}문제 제한으로 인해 ${remaining}개만 추가됩니다.`, 'info');
            }
            setCart(prev => [...(Array.isArray(prev) ? prev : []), ...toAdd.slice(0, remaining)]);
        }
    };

    // 1. Initial Review Block (Switch to Review Mode)
    // 'solution' = 해설보기에서 열림(문구가 다르다). 해설은 회원 전용(2026-10-02).
    const [showLoginGate, setShowLoginGate] = useState<boolean | 'solution'>(false);

    const handleGenerate = () => {
        if (cart.length === 0) return;
        // 비로그인 유저도 조립된 시험지(검토 화면)를 '맛보기'로 볼 수 있게 허용.
        // 로그인 벽은 저장/다운로드 시점으로 이동 (아래 '최종 생성' 버튼).
        setViewMode('review');
    };

    // [모바일] HTML5 드래그는 터치에서 동작하지 않아 폰에서는 순서를 바꿀 방법이 없었다(9/7 감사 ②).
    //   위/아래 한 칸 이동 버튼용. 데스크톱은 드래그 그대로.
    const moveInCart = (idx: number, dir: -1 | 1) => {
        setCart(prev => {
            const j = idx + dir;
            if (j < 0 || j >= prev.length) return prev;
            const next = [...prev];
            [next[idx], next[j]] = [next[j], next[idx]];
            return next;
        });
    };

    // Sorting Logic for Review Mode
    const getDifficultyValue = (diff: any) => {
        if (!diff) return 5; // Default middle
        // If numeric (1-10)
        const num = parseInt(String(diff));
        if (!isNaN(num)) return num;

        // If categorical
        const map: { [key: string]: number } = {
            '하': 2, 'Easy': 2,
            '중': 5, 'Medium': 5,
            '상': 8, 'Hard': 8
        };
        return map[String(diff)] || 5;
    };

    const SORT_OPTIONS: Record<string, { label: string; compareFn: (a: any, b: any) => number }> = {
        'type-mc': { label: '객관식→단답형', compareFn: (a, b) => { const o = (t: string) => t === 'multiple_choice' ? 0 : 1; return o(a.question_type) - o(b.question_type); } },
        'type-sa': { label: '단답형→객관식', compareFn: (a, b) => { const o = (t: string) => t === 'short_answer' ? 0 : 1; return o(a.question_type) - o(b.question_type); } },
        'diff-asc': { label: '쉬운순', compareFn: (a, b) => getDifficultyValue(a.difficulty) - getDifficultyValue(b.difficulty) },
        'diff-desc': { label: '어려운순', compareFn: (a, b) => getDifficultyValue(b.difficulty) - getDifficultyValue(a.difficulty) },
        'unit': { label: '단원순', compareFn: compareByCurriculum },
        'original': { label: '원본순', compareFn: (a, b) => (a.question_number || 0) - (b.question_number || 0) },
    };

    // 상충되는 기준 그룹: 같은 그룹 내 기준은 동시 선택 불가
    const SORT_CONFLICTS: Record<string, string[]> = {
        'type-mc': ['type-sa'],
        'type-sa': ['type-mc'],
        'diff-asc': ['diff-desc'],
        'diff-desc': ['diff-asc'],
    };

    const [sortKeys, setSortKeys] = useState<string[]>([]);
    // [10/6] 정렬은 '켜져 있는 동안 계속 유지'한다. 예전엔 고르는 순간 한 번만 정렬해서, 그 뒤 문항을 더 담거나
    //   유사문항으로 바꾸면 순서가 흐트러졌는데 정렬 칸엔 기준이 그대로 떠 있어 '정렬이 안 된다'로 보였다(사용자 지적).
    //   정렬 전 순서(sortBaseRef)를 기억해 '초기화'하면 그 순서로 돌린다. 손으로 끌어 옮기면 자동 정렬은 끈다.
    const sortBaseRef = useRef<string[] | null>(null);
    const sortCart = (items: any[], keys: string[]) => [...items].sort((a, b) => {
        for (const key of keys) {
            const opt = SORT_OPTIONS[key];
            if (!opt) continue;
            const result = opt.compareFn(a, b);
            if (result !== 0) return result;
        }
        return 0;
    });

    const applySortKeys = (keys: string[]) => {
        if (keys.length === 0) {
            const base = sortBaseRef.current;
            if (base) {   // 정렬 전 순서로 — 정렬 중에 새로 담은 문항은 뒤에 담은 순서대로
                const rank = new Map(base.map((id, i) => [id, i]));
                setCart(prev => [...prev].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity)));
            }
            sortBaseRef.current = null;
            setSortKeys([]);
            return;
        }
        if (!sortBaseRef.current) sortBaseRef.current = cart.map(q => q.id);
        setSortKeys(keys);
        setCart(prev => sortCart(prev, keys));
    };

    // 정렬이 켜져 있으면 문항이 바뀔 때마다(담기·빼기·유사문항 교체) 같은 기준으로 다시 맞춘다
    useEffect(() => {
        if (!sortKeys.length) return;
        if (sortBaseRef.current) { const known = new Set(sortBaseRef.current); for (const q of cart) if (!known.has(q.id)) sortBaseRef.current.push(q.id); }
        const sorted = sortCart(cart, sortKeys);
        if (sorted.some((q, i) => q.id !== cart[i]?.id)) setCart(sorted);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cart, sortKeys]);

    // Drag and Drop Handlers
    // dragOrderRef: 드래그 중 순서를 ref에 저장 → dragEnd 시에만 setCart 1회 호출
    // (기존: onDragOver마다 setCart → 50카드 수백 번 re-render → 극심한 성능 저하)
    const handleDragStart = (idx: number) => {
        dragOrderRef.current = [...cart]; // 현재 cart 스냅샷
        setDraggingIndex(idx);
    };

    const handleDragOver = (e: React.DragEvent, idx: number) => {
        e.preventDefault();
        if (draggingIndex === null || draggingIndex === idx) return;

        // ref만 업데이트 (state 변경 없음 → re-render 없음)
        const newOrder = [...dragOrderRef.current];
        const draggedItem = newOrder[draggingIndex];
        newOrder.splice(draggingIndex, 1);
        newOrder.splice(idx, 0, draggedItem);
        dragOrderRef.current = newOrder;
        setDraggingIndex(idx); // 인덱스 표시만 state (숫자 1개, 경량)
    };

    const handleDragEnd = () => {
        if (dragOrderRef.current.length > 0) {
            // 손으로 정한 순서가 우선 — 자동 정렬을 끈다(켜 두면 바로 다시 정렬돼 드래그가 안 먹는다)
            if (sortKeys.length) { setSortKeys([]); sortBaseRef.current = null; }
            setCart(dragOrderRef.current); // 드래그 완료 시 딱 1번만 setCart
        }
        dragOrderRef.current = [];
        setDraggingIndex(null);
    };

    const [examTitle, setExamTitle] = useState('');
    const [questionsPerColumn, setQuestionsPerColumn] = useState(2);

    // 기존 설정 → 저장 위치 → 저장 처리를 함께 쓰며 여기서는 설정 창만 연다.
    const openFinalConfig = () => {
        if (!draftReady || !cart.length) return;
        if (!user) { setShowLoginGate(true); return; }
        const params = new URLSearchParams(window.location.search);
        void fetch('/api/log/feature', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
            body: JSON.stringify({ feature: 'qb_generate_click', title: `${answerIntent ? 'v2|answer' : 'standard'}|${params.get('origin') || 'direct'}|${cart.length}|${answerSource}` }),
        }).catch(() => {});
        setShowConfigModal(true);
    };

    useEffect(() => {
        let active = true;
        const restore = async () => {
            try {
                const resuming = new URLSearchParams(window.location.search).has('resume');
                const params = new URLSearchParams(window.location.search);
                if (isAnswerEntry(params)) setAnswerSource(params.get('src')!);
                const savedDraft=parseDraft(localStorage.getItem(DRAFT_KEY));
                const draft=shouldRestoreDraft(savedDraft,new URLSearchParams(window.location.search))?savedDraft:null;
                let ids: string[] = [];
                if (draft) {
                    restoredDraftRef.current=true;
                    resumeSearchRef.current=shouldSearchRestoredDraft(draft,new URLSearchParams(window.location.search));
                    setEntryLabel(resumeSearchRef.current ? '저장 전 작업을 이어서 만들고 있습니다.' : '이전 출제 조건을 복원했습니다. 조건 검색하기를 눌러 문항을 확인하세요.');
                    ids = draft.cartIds;
                    setSelectedDbIds(draft.selectedDbIds);
                    setExcludedQuestionIds(draft.excludedQuestionIds);
                    setSelectedExamIds(draft.selectedExamIds);
                    setFilterState(draft.filters);
                    setExamTitle(draft.title);
                    setQuestionsPerColumn(draft.questionsPerColumn);
                    setViewMode(draft.cartIds.length ? draft.viewMode : 'search');
                    setShowAutoModal(draft.autoOpen);
                } else if (!new URLSearchParams(window.location.search).has('src') && !hasEntryContext(new URLSearchParams(window.location.search))) {
                    const legacy = JSON.parse(localStorage.getItem('exam_cart_ids') || '[]');
                    if (Array.isArray(legacy)) ids = legacy.filter(x => typeof x === 'string').slice(0, 50);
                }
                if (ids.length) {
                    const response = await fetch('/api/questions/by-ids', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
                    });
                    const result = await response.json();
                    if (!response.ok || !Array.isArray(result.data)) throw new Error('이전 문제를 불러오지 못했습니다. 새로고침하면 다시 시도합니다.');
                    const map = new Map(result.data.map((q: any) => [q.id, q]));
                    if (active) {
                        const restored = ids.map(id => map.get(id)).filter(Boolean);
                        setCart(restored);
                        if (restored.length && isAnswerEntry(params) && !draft?.title) setExamTitle(answerExamTitle(params.get('src')!, restored[0] as any));
                        if (!restored.length) setViewMode('search');
                        if (result.data.length !== ids.length) showToast('일부 문항을 복원하지 못했습니다. 저장 전에 문항 수를 확인해주세요.', 'info');
                    }
                }
                if (active) {setDraftReady(true);if(resuming)logQb('qb_resume');}
            } catch (error) { if (active) showToast((error as Error).message, 'error'); }
        };
        restore();
        return () => { active = false; };
    }, [showToast]);

    useEffect(() => {
        if (!draftReady) return;
        try {
            const ids = cart.map(q => q.id);
            localStorage.setItem('exam_cart_ids', JSON.stringify(ids));
            localStorage.setItem(DRAFT_KEY, JSON.stringify({ version: 1, updatedAt: Date.now(), entryContext:draftContext(new URLSearchParams(window.location.search)), cartIds: ids,
                selectedDbIds, excludedQuestionIds, selectedExamIds, filters: filterState, title: examTitle,
                questionsPerColumn, viewMode, autoOpen: showAutoModal && !regenerateItem }));
        } catch { showToast('이 브라우저에서 작업을 임시 보관할 수 없습니다.', 'info'); }
    }, [draftReady, cart, selectedDbIds, excludedQuestionIds, selectedExamIds, filterState, examTitle, questionsPerColumn, viewMode, showAutoModal, regenerateItem, showToast]);


    const entryStarted=useRef(false);
    useEffect(()=>{
      const params=new URLSearchParams(window.location.search);
      if(!draftReady||!isDbInitialized||restoredDraftRef.current||entryStarted.current||params.has('resume')||!hasEntryContext(params))return;
      entryStarted.current=true;
      const entryQuery=new URLSearchParams(params);if(entryQuery.get('demo')!=='1'&&!entryQuery.get('blueprint'))entryQuery.set('noq','1');   // [12/22] 문항은 아래 검색이 받는다
      fetch(`/api/questions/entry?${entryQuery}`).then(async r=>{const d=await r.json();if(!r.ok)throw Error(d.error);
       setSelectedDbIds(d.dbIds);setFilterState(d.filters);setFilterVersion(v=>v+1);setEntryLabel(d.label);
       if(d.demo){const detail=await fetch('/api/questions/by-ids',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:d.data.map((q:any)=>q.id)})}).then(r=>r.json());
        if(detail.data?.length!==5)throw Error('예시 문항을 불러오지 못했습니다.');setCart(d.data.map((q:any)=>detail.data.find((x:any)=>x.id===q.id)));setExamTitle('기출 5문항 체험');setViewMode('review');logQb('qb_demo');}
       else if(d.cart){const detail=await fetch('/api/questions/by-ids',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:d.data.map((q:any)=>q.id)})}).then(r=>r.json());
        const rows=d.data.map((q:any)=>detail.data?.find((x:any)=>x.id===q.id)).filter(Boolean);if(!rows.length)throw Error('문항을 불러오지 못했습니다.');
        setCart(rows.slice(0,MAX_CART_SIZE));setExamTitle(String(d.label).slice(0,100));setViewMode('review');if(d.notice)showToast(d.notice,'info');logQb('qb_cart_add',`blueprint:${rows.length}`);}
       else{await fetchQuestions(d.dbIds,d.filters,1);}
      }).catch(e=>{setEntryFailure(true);setSelectedDbIds([]);setQuestions([]);setTotalQuestions(0);setHasSearched(true);setEntryLabel((e as Error).message);showToast((e as Error).message,'error');});
    },[draftReady,isDbInitialized]);
    useEffect(()=>{
      if(!draftReady||!isDbInitialized||!restoredDraftRef.current||searchedRestoredDraft.current)return;
      searchedRestoredDraft.current=true;
      if(resumeSearchRef.current&&viewMode==='search'&&selectedDbIds.length)handleSearch();
    },[draftReady,isDbInitialized,viewMode,selectedDbIds]);
    const restoreRecent=async(item:any,fresh:boolean)=>{
      if(cart.length&&!confirm('현재 담은 문항을 이 시험지로 바꾸시겠습니까?'))return;
      const allowed=new Set(purchasedDbs.filter(d=>!d.availability).map(d=>d.id));
      const scope=(item.dbIds||[]).filter((id:string)=>allowed.has(id));
      if(fresh&&(!scope.length||scope.length!==item.dbIds.length)){showToast('이전 시험지의 자료 범위를 모두 이용할 수 없습니다. 자료를 직접 선택해주세요.','error');return;}
      if(fresh){setRegenerateItem({...item,dbIds:scope});setShowAutoModal(true);return;}
      let restored:any[]=[];
      if(!fresh){try{const r=await fetch('/api/questions/by-ids',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:item.ids})});const d=await r.json();if(!r.ok||d.data?.length!==item.ids.length)throw Error();const map=new Map(d.data.map((q:any)=>[q.id,q]));restored=item.ids.map((id:string)=>map.get(id));}catch{showToast('전체 문항을 불러오지 못했습니다. 기존 작업은 유지됩니다.','error');return;}}
      setSelectedDbIds(scope);setFilterState(item.filters);setFilterVersion(v=>v+1);setQuestionsPerColumn(item.questionsPerColumn);setExamTitle(`${item.name} 다시 만들기`.slice(0,100));setEntryLabel(`${item.name}에서 이어서 출제`);setEntryFailure(false);
      setRecentOpen(false);setCart(restored);setExcludedQuestionIds([]);setViewMode('review');showToast('시험지를 불러왔습니다. 수정 후 저장하면 새 시험지로 남습니다.');
      logQb('qb_clone');
    };

    // Config Confirmed -> Open Save Modal
    const handleConfigConfirm = (title: string, qpc: number, src: boolean) => {
        setExamTitle(title);
        setQuestionsPerColumn(qpc);
        setShowSource(src);
        setShowConfigModal(false);
        setShowSaveModal(true);
    };

    const pendingSaveRequest = useRef<{ payload: string; id: string } | null>(null);

    // Save Location Confirmed -> Execute Save
    const handleSaveConfirm = async (folderId: string | null) => {
        if(saveInFlight.current)return;
        if(savedCount>=SAVED_LIMIT){showToast('보관함이 가득 찼습니다. 파일을 받은 뒤 기존 시험지를 정리해주세요.','error');return;}
        saveInFlight.current=true;setIsGenerating(true);

        try {
            const payload = { ids: cart.map(q => q.id), title: examTitle, folderId: folderId || 'root',
                dbIds: selectedDbIds, questionsPerColumn, filters: filterState, ...(showSource ? { showSource: true } : {}) };
            const serialized = JSON.stringify(payload);
            let pending = pendingSaveRequest.current;
            try { pending ||= JSON.parse(sessionStorage.getItem('qb-pending-save') || 'null'); } catch {}
            const requestId = pending?.payload === serialized ? pending.id : crypto.randomUUID();
            pendingSaveRequest.current = { payload: serialized, id: requestId };
            try { sessionStorage.setItem('qb-pending-save', JSON.stringify(pendingSaveRequest.current)); } catch {}
            const response = await fetch('/api/pro/exam/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-qb-session-id': questionBankSession() },
                body: JSON.stringify({ ...payload, requestId }),
            });

            const result = await response.json();
            if (response.ok && result.success) {
                pendingSaveRequest.current = null;
                try { sessionStorage.removeItem('qb-pending-save'); } catch {}
            }

            if (response.status === 402 && result.code === 'QB_PASS_REQUIRED') {
                // 무료 횟수를 다 씀 — 오류가 아니라 결제 안내. 담은 문항은 그대로 둔다.
                logQb('qb_pass_block', 'QB_PASS_REQUIRED');   // 11/3: 무료 횟수 소진은 실패가 아님 — 따로 센다
                if (result.pass) setPassInfo(result.pass);
                setShowSaveModal(false); setPassFrom('save_blocked'); setShowPass(true);
                return;
            }
            if (!response.ok || !result.success) {
                // [퍼널] 저장까지 왔는데 실패한 건 가장 아까운 이탈이라 따로 남긴다
                logQb('qb_save_fail', String(result.error || response.status).slice(0, 120));
                throw new Error(result.error || 'Save failed');
            }

            logQuestionBankEvent('qb_save', { exam_id: result.item.id, question_count: cart.length });
            void loadPass();
            setSavedExam({ id: result.item.id, name: result.savedTitle || examTitle,bytes:result.fileBytes,count:cart.length });
            // 이름이 겹쳐 번호가 붙었으면 그대로 알려준다. 조용히 바꾸면 보관함에서 못 찾는다.
            const saved = result.savedTitle as string | undefined;
            showToast(
                saved && saved !== examTitle
                    ? `같은 이름이 있어 "${saved}" 로 저장했어요. 아래 파일 받기 버튼을 눌러주세요.`
                    : '보관함에 저장되었습니다! 아래 파일 받기 버튼을 눌러주세요.',
                'success');
            setCart([]);
            try{localStorage.removeItem('exam_cart');}catch{}
            setShowSaveModal(false);
            setViewMode('search');

            // [V72] Refresh storage data & Invalidate cache
            // (storageRefreshKey 변경 → 프리페치 effect가 db/exam 데이터 자동 재로드)
            setStorageRefreshKey(prev => prev + 1);

            // Optional: Open Storage Modal to show the result?
            // setShowStorageModal(true);

        } catch (e) {
            const errorMessage = e instanceof Error ? e.message : String(e);
            showToast('저장 실패: ' + errorMessage, 'error');
        } finally {
            saveInFlight.current=false;setIsGenerating(false);
        }
    };

    const handleUploadClick = () => {
        if (!user) return showToast('로그인이 필요합니다.', 'info');
        setIsUploadModalOpen(true);
    };

    const [showDuplicateModal, setShowDuplicateModal] = useState(false);
    const [showMobileSidebar, setShowMobileSidebar] = useState(false);

    // Mouse Parallax for Hero Section
    const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
    const heroRef = useRef<HTMLDivElement>(null);
    const handleHeroMouse = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        if (!heroRef.current) return;
        const rect = heroRef.current.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width - 0.5) * 2; // -1 to 1
        const y = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
        setMousePos({ x, y });
    }, []);

    if (authChecked && !user) {
        return (
            <main className="rd rd-tl-main">
                <div className="rd-wrap">
                    <div className="rd-tl-gate">
                        <h2>시험지 만들기는 회원 전용이에요</h2>
                        <p>로그인하면 기출 문항을 골라 나만의 시험지를 만들 수 있어요. 회원가입은 무료입니다.</p>
                        <a href={questionBankLoginUrl()} className="rd-btn rd-btn-primary">로그인하고 시작하기</a>
                        <a href="/signup" className="rd-btn rd-btn-gray">무료로 가입하기</a>
                    </div>
                </div>
            </main>
        );
    }

    return (
        <>
        <GuidedTour
            steps={TEACHER_TOUR_STEPS}
            run={runTeacherTour}
            onStepChange={(i) => {
                // 모바일: 사이드바 단계(0~2)면 바텀시트 열고, 헤더 단계(3~4)면 닫아서 스포트라이트가 보이게
                if (typeof window !== 'undefined' && window.innerWidth < 768) {
                    setShowMobileSidebar(i <= 2);
                }
            }}
            onClose={() => { setRunTeacherTour(false); setShowMobileSidebar(false); try { localStorage.setItem('mathetf_qb_tour_seen', '1'); } catch {} }}
        />
        {/* [모바일] h-screen(100vh)은 iOS 주소창 높이를 포함해 하단 60~80px이 잘린다 → dvh. 미지원 브라우저는 h-screen 폴백 */}
        <div data-question-bank="true" className="rd rd-qb flex flex-col h-screen bg-[#F7F8FA] overflow-hidden" style={{ height: process.env.NEXT_PUBLIC_LOCAL_PREVIEW === '1' ? 'calc(100dvh - 28px)' : '100dvh' }}>
            <Header
                user={user}
                purchasedPoints={purchasedPoints}
                earnedPoints={earnedPoints}
                onUploadClick={handleUploadClick}
            />

            {user && answerIntent && viewMode === 'review' && cart.length > 0 && <AnswerPdfBanner info={passInfo} disabled={!draftReady || isGenerating} onGenerate={openFinalConfig} />}
            <div className="workbench-title"><div><h2>시험지 만들기</h2></div><div className="workbench-tabs" aria-label="편집 화면"><button aria-pressed={viewMode==='search'} onClick={()=>setViewMode('search')}>문항 찾기</button><button disabled={!cart.length} aria-pressed={viewMode==='review'} onClick={()=>{setViewMode('review');setShowMobileSidebar(false);}}>선택한 문항 {cart.length}</button></div></div>
            <div className="qb-context px-3 py-2 bg-white border-b text-xs shrink-0 flex flex-wrap gap-2 items-center"><a href="/guide" className="hover:text-[#166B68]">사용법·이용 범위 ↗</a><button className="hover:text-[#166B68]" onClick={()=>{setViewMode('search');setShowMobileSidebar(true);setRunTeacherTour(true);}}>화면 안내</button>{catalogNotice&&<details className="relative"><summary className="cursor-pointer">자료 안내</summary><p className="absolute top-6 left-0 z-40 w-60 rounded-xl border bg-white p-4 shadow-lg">{catalogNotice}</p></details>}<span>한글·PDF 저장 · 보관함 {savedCount}/{SAVED_LIMIT}</span>{user&&passInfo&&<span role="status">{passLine(passInfo, true)}</span>}{user&&passInfo?.paywall&&<button className="rd-qb-ctxpass" onClick={()=>{setPassFrom('top');setShowPass(true);}}>{passInfo.passUntil?passLine(passInfo, true):passInfo.unlimited?'이용권':'이용권 구매'}</button>}{entryLabel&&<span role="status" className="text-[#0F5552]">{entryLabel}</span>}{filterState?.mockSlug&&<button className="underline" onClick={()=>{setFilterState((f:any)=>f?{...f,mockSlug:undefined}:null);setFilterVersion(v=>v+1);setEntryLabel('자료 범위에서 검색');}}>모의고사 회차 제한 해제</button>}{entryFailure&&<button className="underline" onClick={()=>{setEntryFailure(false);setEntryLabel('전체 자료에서 검색');setFilterState(null);setFilterVersion(v=>v+1);}}>전체 검색으로 전환</button>}</div>
            <nav aria-label="출제 단계" className="md:hidden grid grid-cols-3 shrink-0 border-b bg-white text-xs"><button className="p-3" onClick={()=>setShowMobileSidebar(true)}>1. 범위 선택</button><button className="p-3" onClick={()=>{setViewMode('search');setShowMobileSidebar(false);}}>2. 문항 확인</button><button className="p-3" disabled={!cart.length} onClick={()=>{setViewMode('review');setShowMobileSidebar(false);}}>3. 완성 ({cart.length})</button></nav>
            <div className="flex flex-1 overflow-hidden relative">

                {/* 로그인 게이트 모달 - 비로그인 유저가 시험지 생성 클릭 시 */}
                {showLoginGate && <div role="dialog" aria-modal="true" aria-label="로그인 안내" className="rd rd-overlay" onClick={e=>{if(e.target===e.currentTarget)setShowLoginGate(false);}}><div className="rd-modal rd-modal-sm"><div className="rd-sheet-handle"/><span className="rd-modal-icon" style={{marginBottom:18}}><FileText size={20}/></span>{showLoginGate==='solution'?<><h2 className="rd-modal-title" style={{fontSize:24}}>해설은<br/>회원에게 보여드려요.</h2><p className="rd-modal-text">로그인하면 모든 문항의 해설을 볼 수 있습니다. 선택한 문항과 출제 조건은 이 브라우저에 보관됩니다.</p></>:<><h2 className="rd-modal-title" style={{fontSize:24}}>고른 문제를<br/>시험지로 간직하세요.</h2><p className="rd-modal-text">로그인하면 저장하고 한글 파일로 받을 수 있습니다. 선택한 문항과 출제 조건은 이 브라우저에 보관됩니다.</p></>}<div className="rd-modal-actions"><a className="rd-btn rd-btn-primary rd-btn-block" href={questionBankLoginUrl()}>{showLoginGate==='solution'?'로그인하고 해설 보기':'로그인하고 이어서 만들기'}</a><button className="rd-btn rd-btn-gray rd-btn-block" onClick={()=>setShowLoginGate(false)}>계속 둘러보기</button></div></div></div>}

                {/* Storage Modal - Persistent Rendering for 0s Loading (visibility 전환으로 열림 애니메이션) */}
                <div className={`rd rd-overlay rd-storage-overlay ${showStorageModal ? 'visible opacity-100' : 'invisible opacity-0 pointer-events-none'}`} aria-hidden={!showStorageModal}>
                    <div className={`rd-modal rd-modal-flush rd-modal-catalog transition-transform duration-200 ${showStorageModal ? 'translate-y-0 sm:scale-100' : 'translate-y-4 sm:scale-[0.98]'}`}>
                        <div className="rd-sheet-handle" />
                        <div className="rd-modal-band rd-modal-head" style={{ alignItems: 'center' }}>
                            <h3 className="rd-modal-title rd-modal-title-row">
                                {storageModalMode === 'db' ? (
                                    <><span className="rd-modal-icon"><Database size={20} /></span> 기출 자료 선택</>
                                ) : storageModalMode === 'exam' ? (
                                    <><span className="rd-modal-icon"><FolderIcon size={20} /></span> 만든 시험지 선택</>
                                ) : (
                                    <><span className="rd-modal-icon"><FolderIcon size={20} /></span> 내 보관함</>
                                )}
                            </h3>
                            <button onClick={() => setShowStorageModal(false)} aria-label="닫기" className="rd-modal-x" style={{ marginTop: 0 }}>
                                <X size={22} />
                            </button>
                        </div>
                        <div className="rd-storage-body">
                            {!user && storageModalMode === 'exam' && (
                                /* 비로그인 '만든 시험지': 아직 만든 게 없음 — 안내 */
                                <div className="rd-modal-note">
                                    시험지를 만들어 저장하면 이곳에 모여요. 저장에는 로그인이 필요해요.
                                </div>
                            )}
                            <div className="flex-1 min-h-0">
                            {!storageOpened ? null : storageModalMode === 'db' ? <SourceCatalog
                                items={guestDbInitialData?.items || []}
                                selectedIds={selectedDbIds}
                                onItemSelect={handleStorageItemSelect}
                                onGroupSelect={(items, select) => {
                                    const ids = items.map(i => i.reference_id || i.id);
                                    const idSet = new Set(ids);
                                    setSelectedDbIds(prev => select ? [...new Set([...prev, ...ids])] : prev.filter(id => !idSet.has(id)));
                                }}
                                onGetViewItems={setCurrentExamItems}
                                cart={cart} cartIds={cartIdSet}
                                onToggleQuestion={toggleCart}
                                onAddQuestions={(qs) => {
                                    const room = MAX_CART_SIZE - cart.length;
                                    const add = qs.filter(q => !cartIdSet.has(q.id)).slice(0, Math.max(0, room));
                                    if (!add.length) { showToast(`한 시험지에 최대 ${MAX_CART_SIZE}문제까지만 담을 수 있습니다.`, 'info'); return 0; }
                                    logQb('qb_cart_add');
                                    setCart(prev => [...(Array.isArray(prev) ? prev : []), ...add]);
                                    if (add.length < qs.length) showToast(`장바구니가 가득 차 ${add.length}문항만 담았습니다.`, 'info');
                                    return add.length;
                                }}
                            /> : <FolderExplorer
                                initialData={user && storageModalMode === 'exam' ? storagePrefetch.exam : undefined}
                                key={storageModalMode}
                                onItemSelect={handleStorageItemSelect}
                                onSelectAll={(items) => {
                                    const ids = items.filter(i => i.type === 'saved_exam').map(i => i.id);
                                    setSelectedExamIds(ids);
                                }}
                                onGroupSelect={(items, select) => {
                                    const ids = items.map(i => i.id);
                                    setSelectedExamIds(prev => select
                                        ? [...new Set([...prev, ...ids])]
                                        : prev.filter(id => !ids.includes(id)));
                                }}
                                selectedIds={selectedExamIds}
                                filterType={storageModalMode}
                                refreshKey={storageRefreshKey}
                                onGetViewItems={(items) => setCurrentExamItems(items)}
                                onSimilarExam={(item) => setSimilarBase(item)}
                            />}
                            </div>
                        </div>
                        <div className="rd-modal-band-foot">
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                {/* Actions for DBs - 전체 선택 */}
                                {storageModalMode === 'db' && (() => {
                                        const allDbIds = currentExamItems
                                            .filter(i => i.type === 'personal_db')
                                            .map(i => i.reference_id || i.id);
                                        const pickedIdSet = new Set(selectedDbIds);   // [12/5] 탭 전체가 선택돼 있으면 그릴 때마다 탭 크기 × 선택 수를 비교했다
                                        const allSelected = allDbIds.length > 0 && allDbIds.every(id => pickedIdSet.has(id));
                                        // [10/17] 다른 탭에서 고른 것은 건드리지 않는다 — 예전엔 '이 탭만 전체 선택'이 다른 탭 선택을 지웠다
                                        //   (대표: 내신 몇 개·사관 몇 개·전국연합 몇 개를 섞어 고르려는데 탭을 바꾸면 앞의 것이 사라짐)
                                        return (
                                            <button
                                                onClick={() => {
                                                    const tabIdSet = new Set(allDbIds);
                                                    setSelectedDbIds(prev => allSelected ? prev.filter(id => !tabIdSet.has(id)) : [...new Set([...prev, ...allDbIds])]);
                                                }}
                                                className={`rd-btn rd-btn-sm ${allSelected ? 'rd-btn-tint rd-btn-on' : 'rd-btn-gray'}`}
                                            >
                                                <CheckSquare size={16} />
                                                {allSelected ? '이 탭 선택 해제' : '이 탭 전체 선택'}
                                                {selectedDbIds.length > 0 && (
                                                    <span style={{ fontSize: 12, fontWeight: 800, padding: '2px 7px', borderRadius: 999, background: 'var(--rd-ink)', color: '#fff' }}>
                                                        {selectedDbIds.length}
                                                    </span>
                                                )}
                                            </button>
                                        );
                                    })()
                                }
                                {/* Actions for Exams */}
                                {storageModalMode === 'exam' && (
                                    <button
                                        onClick={() => {
                                            // user_items.id(기본키)를 사용해야 DELETE API가 정상 동작함
                                            const ids = currentExamItems
                                                .filter(i => i.type === 'saved_exam')
                                                .map(i => i.id);
                                            setSelectedExamIds(ids);
                                        }}
                                        className="rd-btn rd-btn-gray rd-btn-sm"
                                    >
                                        <CheckSquare size={16} /> 전체 선택
                                    </button>
                                )}
                                {storageModalMode === 'exam' && selectedExamIds.length > 0 && (
                                    <>
                                        <button
                                            onClick={() => void handleBulkDownloadExams('hml')}
                                            className="rd-btn rd-btn-tint rd-btn-sm"
                                        >
                                            <FileText size={16} /> 한글 받기 ({selectedExamIds.length})
                                        </button>
                                        <button type="button" className="rd-btn rd-btn-tint rd-btn-sm" disabled={!!examPdfStatus} onClick={() => void handleBulkDownloadExams('pdf')}>
                                            {examPdfStatus || `PDF 받기 (${selectedExamIds.length})`}
                                        </button>
                                        <button
                                            onClick={handleEditSelectedExam}
                                            className="rd-btn rd-btn-gray rd-btn-sm"
                                        >
                                            <Search size={16} /> 수정/재편집
                                        </button>
                                        <button
                                            onClick={handleBulkDeleteExams}
                                            className="rd-btn rd-btn-danger rd-btn-sm"
                                        >
                                            <Trash2 size={16} /> 선택 삭제
                                        </button>
                                    </>
                                )}

                            </div>
                            <button
                                onClick={() => {
                                    if (storageModalMode === 'db') {
                                        setShowStorageModal(false);
                                        const chosenIds = new Set(selectedDbIds);
                                        const chosen = purchasedDbs.filter(db => chosenIds.has(db.id));
                                        setEntryLabel(chosen.length === 1 ? chosen[0].title : chosen.length ? `선택한 자료 ${chosen.length}개` : '전체 자료에서 검색');
                                        setEntryFailure(false);
                                        if (filterState?.mockSlug) { setFilterState((f:any) => ({...f, mockSlug:undefined})); setFilterVersion(v => v + 1); }
                                        // 저장한 시험지가 없으면 비교할 게 없다 — 빈 '중복 소스 체크' 창을 띄우지 않는다(10/7)
                                        // [10/11] 모의고사 표에서 번호로 바로 담기만 했으면(검색 범위 없음) 중복 확인 창은 필요 없다
                                        if (user && savedCount > 0 && selectedDbIds.length > 0) setShowDuplicateModal(true);
                                        else setExcludedQuestionIds([]);
                                    } else {
                                        setShowStorageModal(false);
                                        setSelectedExamIds([]); // Reset selection on close
                                    }
                                }}
                                className={`rd-btn ${storageModalMode === 'db' ? 'rd-btn-primary' : 'rd-btn-gray'}`}
                                style={{ marginLeft: 'auto' }}
                            >
                                {storageModalMode === 'db' ? '선택 완료' : '창 닫기'}
                            </button>
                        </div>
                    </div>
                </div>



                {/* Mobile overlay */}
                {showMobileSidebar && viewMode !== 'review' && (
                    <div
                        className="fixed inset-0 z-40 bg-black/40 md:hidden"
                        onClick={() => setShowMobileSidebar(false)}
                    />
                )}
                {/* Sidebar for Filters - Hidden in Review Mode */}
                <div id="qb-filter-sidebar" className={`workbench-sidebar ${
                    viewMode === 'review'
                        ? 'hidden'
                        : showMobileSidebar
                            ? 'fixed bottom-0 left-0 right-0 z-50 bg-white border-t rounded-t-2xl shadow-2xl flex flex-col w-full max-h-[85dvh] md:relative md:bottom-auto md:z-20 md:border-t-0 md:border-r md:rounded-none md:shadow-none md:w-64 md:max-h-full'
                            : isFilterCollapsed
                                ? 'hidden'
                                : 'hidden md:flex md:flex-col md:w-64 md:bg-white md:border-r md:z-20'
                }`}>
                    {/* Mobile bottom-sheet handle */}
                    <div className="flex items-center justify-between px-4 pt-3 pb-0 md:hidden">
                        <div className="w-8 h-1 rounded-full bg-slate-300 mx-auto" />
                        <button
                            onClick={() => setShowMobileSidebar(false)}
                            className="absolute right-4 top-3 text-slate-400 hover:text-slate-600 text-xl font-bold"
                        >×</button>
                    </div>
                    <div data-tour="qb-pool" className="px-4 py-2.5 md:px-4 md:py-3 border-b space-y-2">
                        <h2 className="sr-only">출제 범위</h2>
                        {/* ... existing DB selectors ... */}
                        <div className="flex gap-2">
                            {/* 비로그인도 열람 가능 (맛보기 — 게이트는 시험지 저장에서만) */}
                            <button
                                onClick={() => {
                                    setStorageModalMode('db');
                                    setShowStorageModal(true);
                                    setShowMobileSidebar(false);
                                }}
                                className="flex-1 py-2 md:py-2.5 px-3 bg-[#E8F6F5] text-[#1B7E7A] border border-[#BFE5E2] rounded-xl hover:bg-[#E5EDFF] flex items-center justify-center gap-2 font-bold text-sm transition-colors whitespace-nowrap"
                            >
                                <Database size={16} />
                                출제 자료
                            </button>
                            <button
                                onClick={() => {
                                    setStorageModalMode('exam');
                                    setShowStorageModal(true);
                                    setShowMobileSidebar(false);
                                }}
                                className="flex-1 py-2 md:py-2.5 px-3 bg-[#E8F6F5] text-[#166B68] border border-[#1B7E7A]/40 rounded-xl hover:bg-[#C8F0EE] flex items-center justify-center gap-2 font-bold text-sm transition-colors whitespace-nowrap"
                            >
                                <FolderIcon size={16} />
                                만든 시험지
                            </button>
                        </div>
                        {!user && (
                            /* 비로그인: 전체 DB 자동 선택 안내 (한 줄) */
                            <div className="flex items-center gap-1.5 text-[11px] font-bold text-green-700 bg-green-50 border border-green-200 rounded-lg px-2.5 py-1.5">
                                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                                {!isDbInitialized ? '자료 목록을 불러오는 중…' : `${sourceScopeLabel}에서 검색`}
                            </div>
                        )}
                        {/* 관리자 전체 DB 선택 버튼 */}
                        {isAdmin && purchasedDbs.length > 0 && (
                            <button
                                onClick={() => {
                                    const allIds = purchasedDbs.map((d: any) => d.id);
                                    setSelectedDbIds(allIds);
                                }}
                                className="w-full py-2 px-3 bg-amber-50 text-amber-700 border border-amber-300 rounded-xl hover:bg-amber-100 flex items-center justify-center gap-2 font-bold text-xs transition-colors"
                            >
                                ⚡ 관리자: 전체 DB 선택 ({purchasedDbs.length}개)
                            </button>
                        )}

                        {/* Selected DB count block removed per user request */}
                    </div>

                    {/* Advanced Filters */}
                    <div className="flex-1 overflow-hidden flex flex-col min-h-0">
                        {/* 모바일에서만 보이는 필터 섹션 타이틀 */}
                        <div className="md:hidden px-4 pt-3 pb-1 border-b">
                            <h3 className="font-bold text-sm text-slate-700 flex items-center gap-1.5">
                                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
                                상세 필터
                            </h3>
                        </div>
                        <div data-tour="qb-filter" className="flex-1 overflow-y-auto">
                            <FilterSidebar
                                key={(draftReady ? 'restored' : 'loading')+filterVersion}
                                initialFilters={filterState}
                                dbFilter={null}
                                selectedDbIds={selectedDbIds}
                                purchasedDbs={purchasedDbs}
                                onFilterChange={(filters) => {
                                    if (draftReady) setFilterState(filters);
                                }}
                            />
                        </div>
                        <div className="p-3 border-t bg-[#F7F8FA]">
                            <button
                                data-tour="qb-search"
                                onClick={() => {
                                    handleSearch();
                                    setShowMobileSidebar(false);
                                    setShowStorageModal(false);
                                }}
                                disabled={loading || (!isDbInitialized && !canSearchWithoutCatalog)}
                                className="w-full py-3 bg-[#1B7E7A] text-white font-bold rounded-xl shadow-md hover:bg-[#166B68] disabled:opacity-60 transition flex items-center justify-center gap-2"
                            >
                                <span>{!isDbInitialized && !canSearchWithoutCatalog ? '자료 목록 불러오는 중…' : loading ? '문항 검색 중…' : '조건 검색하기'}</span>
                            </button>
                        </div>
                    </div>
                </div>

                {/* Main List Area */}
                <div ref={mainScrollRef} id="main-scroll" className="flex-1 overflow-y-auto overflow-x-hidden relative">
                    {user&&<details className="m-3 rounded-xl bg-white border p-3" open={recentOpen} onToggle={e=>setRecentOpen(e.currentTarget.open)}><summary className="cursor-pointer text-sm">최근 시험지 · 수정·재출제</summary><RecentExams refresh={storageRefreshKey} onRestore={restoreRecent} onCount={setSavedCount}/></details>}

                    {viewMode === 'search' ? (
                        <header className="sticky top-0 z-10 flex flex-wrap justify-between items-center gap-2 px-3 sm:px-6 py-2 sm:py-4 bg-white/90 backdrop-blur-sm border-b border-[#BFE5E2]/60 shadow-sm">
                            <div className="flex items-center gap-2 min-w-0">
                                <button
                                    className="md:hidden flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-sm font-bold text-slate-700 shadow-sm hover:bg-slate-50 flex-shrink-0"
                                    onClick={() => setShowMobileSidebar(true)}
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="14" y2="12"/><line x1="4" y1="18" x2="10" y2="18"/></svg>
                                    필터
                                </button>
                                <button
                                    ref={desktopFilterToggleRef}
                                    type="button"
                                    className="hidden md:inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-700 hover:bg-slate-50 flex-shrink-0"
                                    aria-controls="qb-filter-sidebar"
                                    aria-expanded={!isFilterCollapsed}
                                    onClick={() => setIsFilterCollapsed(value => !value)}
                                >
                                    {isFilterCollapsed ? '조건 펼치기' : '조건 접기'}
                                </button>
                                {/* 화면 제목은 h2 — 이 페이지의 h1 은 layout.tsx 의 sr-only 하나뿐이다.
                                    전체화면 툴이라 화면에 본문이 없어 크롤러·스크린리더용 h1 을 layout 에 뒀는데,
                                    여기까지 h1 이면 한 페이지에 h1 이 둘이 된다(2026-09-03 전수검사에서 확인). */}
                                <h2 className="hidden sm:block sm:text-2xl font-bold text-gray-800 truncate">
                                    {selectedDbIds.length > 0 ? '문항 고르기' : '전체 문제 검색'}
                                </h2>
                                {(loading || hasSearched) && <span role="status" className={`inline-flex shrink-0 rounded-full bg-[#E8F6F5] px-2.5 py-1 text-xs font-bold text-[#1B7E7A] ${countSplit && !loading ? 'min-w-[6.5rem] justify-center sm:min-w-[10.75rem]' : ''}`}>{loading ? '검색 중…' : <><span className="sm:hidden">{totalLabel}</span><span className="hidden sm:inline">검색 결과 {totalLabel}</span></>}</span>}
                            </div>
                            <div className="flex gap-1.5 sm:gap-2 items-center">
                                {/* 카드 크기(열 수) 토글 — lg 이상에서만 의미 있음 */}
                                <div className="hidden lg:flex items-center border border-slate-200 rounded-lg overflow-hidden text-xs font-bold">
                                    <button
                                        onClick={() => changeSearchCols(3)}
                                        title="카드 크게 (3열)"
                                        className={`px-2.5 py-2 transition-colors ${searchCols === 3 ? 'bg-[#1B7E7A] text-white' : 'bg-white text-slate-400 hover:bg-slate-50'}`}
                                    >
                                        크게
                                    </button>
                                    <button
                                        onClick={() => changeSearchCols(4)}
                                        title="카드 작게 (4열)"
                                        className={`px-2.5 py-2 transition-colors ${searchCols === 4 ? 'bg-[#1B7E7A] text-white' : 'bg-white text-slate-400 hover:bg-slate-50'}`}
                                    >
                                        작게
                                    </button>
                                </div>
                                {questions.length > 0 && (
                                    <button
                                        onClick={handleSelectAllToggle}
                                        className="border border-[#BFE5E2] text-[#1B7E7A] px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg hover:bg-[#E8F6F5] shadow-sm transition font-bold text-xs sm:text-sm whitespace-nowrap"
                                    >
                                        {questions.every(q => q && cartIdSet.has(q.id)) ? '전체 해제' : '전체 선택'}
                                    </button>
                                )}
                                <button
                                    data-tour="qb-generate"
                                    onClick={handleGenerate}
                                    disabled={cart.length === 0 || isGenerating}
                                    className="bg-[#1B7E7A] disabled:bg-slate-300 text-white px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg hover:bg-[#166B68] shadow-sm transition font-bold flex items-center gap-1 whitespace-nowrap text-xs sm:text-sm"
                                >
                                    <span className="hidden sm:inline">시험지 만들기 ({cart.length}/{MAX_CART_SIZE})</span>
                                    <span className="sm:hidden">만들기 ({cart.length})</span>
                                </button>
                                <button
                                    data-tour="qb-auto"
                                    onClick={() => {
                                        // 장바구니가 이미 꽉 찼으면 '최대 1문제' 짜리 모달이 열려 혼란만 준다
                                        if (cart.length >= MAX_CART_SIZE) {
                                            showToast(`장바구니가 이미 ${MAX_CART_SIZE}문제로 가득 찼습니다. 빼고 다시 시도해주세요.`, 'info');
                                            return;
                                        }
                                        setShowAutoModal(true);
                                    }}
                                    className="bg-[#1B7E7A] text-white px-2 sm:px-3 py-1.5 sm:py-2 rounded-lg hover:bg-[#166B68] shadow-sm transition font-bold whitespace-nowrap text-xs sm:text-sm"
                                >
                                    자동 출제
                                </button>
                            </div>
                        </header>
                    ) : (
                        <header className="rd-qb-rhead sticky top-0 z-10">
                            {/* [10/7] 한 줄로 — 예전엔 제목·설명·정렬 상자가 3층이라 카드 볼 자리가 너무 적었다(사용자 지적) */}
                            <h2 title="문항을 더하거나 순서를 바꾼 뒤 저장하세요. 저장한 시험지는 PDF로 받을 수 있습니다.">시험지 문항 검토 <small>{cart.length}문항</small></h2>
                            {passLine(passInfo, true) && <button type="button" className={`rd-qb-passline ${passInfo && !passInfo.unlimited && passInfo.freeLeft <= 0 ? 'is-out' : ''}`} onClick={() => { setPassFrom('save_modal'); setShowPass(true); }}>{passLine(passInfo, true)}</button>}
                            <div className="rd-qb-ractions">
                                    <button
                                        onClick={() => { setViewMode('search'); setStorageModalMode('db'); setShowStorageModal(true); }}
                                        className="px-3 sm:px-4 py-2 sm:py-2.5 border border-[#BFE5E2] bg-[#E8F6F5] text-[#1B7E7A] rounded-xl font-bold hover:bg-[#E5EEFF] text-xs sm:text-sm whitespace-nowrap"
                                    >
                                        다른 학교 문항 더하기
                                    </button>
                                    <button
                                        onClick={() => setViewMode('search')}
                                        className="px-3 sm:px-5 py-2 sm:py-2.5 border border-slate-300 text-slate-600 rounded-xl font-bold hover:bg-slate-50 transition-all text-xs sm:text-sm whitespace-nowrap"
                                    >
                                        ← <span className="hidden sm:inline">검색으로 </span>돌아가기
                                    </button>
                                    <button
                                        onClick={openFinalConfig}
                                        className="px-3 sm:px-8 py-2 sm:py-2.5 bg-[#1B7E7A] text-white rounded-xl font-bold hover:bg-[#166B68] shadow-lg shadow-[#1B7E7A]/20 transition-all text-xs sm:text-sm whitespace-nowrap"
                                    >
                                        최종 생성 ({cart.length})
                                    </button>
                                    <button
                                        onClick={() => { if (confirm('장바구니를 비우시겠습니까?')) { setCart([]); showToast('장바구니를 비웠습니다.', 'info'); } }}
                                        className="px-3 py-2 border border-red-200 text-red-500 rounded-xl font-bold hover:bg-red-50 transition-all text-xs whitespace-nowrap"
                                    >
                                        비우기
                                    </button>
                                </div>

                            {/* 정렬 + 유사문항 */}
                                <div className="rd-qb-sort">
                                    <span className="text-xs font-black text-slate-400 uppercase tracking-widest flex-shrink-0">정렬</span>
                                    {sortKeys.map((key, idx) => (
                                        <div key={idx} className="flex items-center gap-0.5">
                                            {idx > 0 && <span className="text-slate-300 text-xs mr-1">→</span>}
                                            <select
                                                value={key}
                                                onChange={(e) => {
                                                    const next = [...sortKeys];
                                                    next[idx] = e.target.value;
                                                    // [10/6] 뒤 기준은 남기고, 새로 고른 것과 같거나 부딪히는 뒤 기준만 뺀다(예전엔 뒤를 전부 잘랐다)
                                                    const clash = new Set([e.target.value, ...(SORT_CONFLICTS[e.target.value] || [])]);
                                                    applySortKeys(next.filter((k, i) => i <= idx || !clash.has(k)));
                                                }}
                                                className="text-xs font-bold bg-[#E8F6F5] text-[#166B68] border border-[#BFE5E2] rounded-lg px-2 py-1.5 outline-none cursor-pointer hover:bg-[#D9F0EE] transition-colors"
                                            >
                                                {Object.entries(SORT_OPTIONS).map(([k, v]) => (
                                                    <option key={k} value={k} disabled={
                                                        (sortKeys.includes(k) && sortKeys[idx] !== k) ||
                                                        (sortKeys[idx] !== k && sortKeys.some((sk, j) => j !== idx && (SORT_CONFLICTS[sk] || []).includes(k)))
                                                    }>{v.label}</option>
                                                ))}
                                            </select>
                                            <button onClick={() => { const next = sortKeys.slice(0, idx); applySortKeys(next); }} className="text-slate-300 hover:text-red-400 transition-colors text-sm px-0.5">✕</button>
                                        </div>
                                    ))}
                                    {sortKeys.length < Object.keys(SORT_OPTIONS).length && (
                                        <button
                                            onClick={() => {
                                                const used = new Set(sortKeys);
                                                const conflicted = new Set(sortKeys.flatMap(sk => SORT_CONFLICTS[sk] || []));
                                                const nextKey = Object.keys(SORT_OPTIONS).find(k => !used.has(k) && !conflicted.has(k));
                                                if (nextKey) applySortKeys([...sortKeys, nextKey]);
                                            }}
                                            className="px-2 py-1 rounded-lg text-xs font-bold text-slate-400 border border-dashed border-slate-200 hover:border-[#9ED8D4] hover:text-[#3AADA9] transition-all"
                                        >
                                            + 기준 추가
                                        </button>
                                    )}
                                    {sortKeys.length > 0 && (
                                        <button onClick={() => applySortKeys([])} className="text-[10px] text-slate-400 hover:text-red-500 transition-colors font-bold">
                                            초기화
                                        </button>
                                    )}
                                    <div className="flex-1"></div>
                                    {selectedReviewIds.size > 0 && (
                                        <span className="text-[11px] font-bold text-violet-700 bg-violet-100 px-2 py-1 rounded-full flex-shrink-0">
                                            ✓ {selectedReviewIds.size}개 선택
                                        </span>
                                    )}
                                    <button
                                        onClick={handleAutoAddSimilar}
                                        disabled={isAutoAdding || cart.length === 0}
                                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-[#1B7E7A] text-white hover:bg-[#166B68] disabled:opacity-50 transition-all flex items-center gap-1.5 shadow-sm whitespace-nowrap flex-shrink-0"
                                    >
                                        {isAutoAdding ? (
                                            <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none">
                                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                                            </svg>
                                        ) : null}
                                        <span>{isAutoAdding ? '분석중' : selectedReviewIds.size > 0 ? `${selectedReviewIds.size}개 유사추가` : '유사문항'}</span>
                                    </button>
                                </div>
                        </header>
                    )}

                    {viewMode === 'search' && <div className="flex flex-wrap items-center gap-2 border-b border-[#ECEFF2] bg-[#F7F8FA] px-4 py-2 text-[11px] font-semibold text-[#5F6B78] sm:px-6">
                        <div role="group" aria-label="검색 결과 보기" className="flex shrink-0 overflow-hidden rounded-lg border border-[#497AB7]/30 bg-white text-xs">
                            {(['type', 'exam'] as const).map(sortBy => (
                                <button key={sortBy} type="button" aria-pressed={searchSortBy === sortBy}
                                    onClick={() => changeSearchSortBy(sortBy)}
                                    className={`min-h-10 px-3 font-bold transition-colors ${searchSortBy === sortBy ? 'bg-[#497AB7] text-white' : 'text-[#497AB7] hover:bg-[#EDF3FA]'}`}>
                                    {sortBy === 'type' ? '유형별' : '시험별'}
                                </button>
                            ))}
                        </div>
                        <span>① {sourceScopeLabel}</span><span className="text-[#A9B8D2]">→</span>
                        <span>② 조건 {activeFilterCount > 0 ? `${activeFilterCount}개 적용` : '선택 사항'}</span><span className="text-[#A9B8D2]">→</span>
                        <span>③ {hasSearched ? `결과 ${totalLabel}에서 담기` : '검색 후 문항 담기'}</span>
                        <a href="/guide" className="ml-auto underline underline-offset-2 hover:text-[#1B7E7A]">출제 방법</a>
                    </div>}

                    {loading && viewMode === 'search' ? (
                        /* 검색 로딩: 문제 카드 모양 스켈레톤 (스피너보다 체감 빠름) */
                        <div className={`grid grid-cols-1 md:grid-cols-2 ${searchCols === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-4'} gap-6 px-6 pt-6 pb-10`} aria-label="문제 검색 중" role="status">
                            <p className="col-span-full pt-1 text-sm font-semibold text-[#1B7E7A]">문항을 찾고 있습니다. 검색 조건에 따라 잠시 걸릴 수 있어요.</p>
                            {Array.from({ length: 8 }).map((_, i) => (
                                <div key={i} className="animate-pulse bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-2.5">
                                    <div className="flex justify-between">
                                        <div className="h-3 w-16 bg-slate-200 rounded" />
                                        <div className="h-3 w-10 bg-slate-100 rounded" />
                                    </div>
                                    <div className="h-3.5 bg-slate-200 rounded w-11/12" />
                                    <div className="h-3.5 bg-slate-200 rounded w-4/5" />
                                    <div className="h-4 bg-slate-100 rounded w-1/2 mx-auto my-2" />
                                    <div className="flex gap-3 pt-1">
                                        <div className="h-3 bg-slate-100 rounded w-10" />
                                        <div className="h-3 bg-slate-100 rounded w-10" />
                                        <div className="h-3 bg-slate-100 rounded w-10" />
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <>
                            <div className={`grid grid-cols-1 md:grid-cols-2 ${viewMode === 'review' ? 'lg:grid-cols-3 xl:grid-cols-4' : (searchCols === 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-4')} gap-6 px-6 pt-6 pb-10 animate-in fade-in duration-500`}>
                                {(viewMode === 'search' ? questions : cart).length > 0 ? (viewMode === 'search' ? questions : cart).map((q, idx) => {
                                    const inCart = q && cartIdSet.has(q.id);
                                    const typeGroup = viewMode === 'search' && searchSortBy === 'type' ? typeGroups[idx] : null;
                                    const collapsed = !!typeGroup && collapsedTypeGroups.has(typeGroup.key);
                                    // 검토용 표시만 계산한다. cart 순서와 저장·출력 번호는 그대로 유지한다.
                                    const isSimilarReview = viewMode === 'review' && !!q._similarOf;
                                    const parentIdx = isSimilarReview ? cart.findIndex(c => c.id === q._similarOf) : -1;
                                    const similarOrder = isSimilarReview
                                        ? cart.slice(0, idx + 1).filter(c => c._similarOf === q._similarOf).length
                                        : 0;
                                    const similarCount = viewMode === 'review' && !q._similarOf
                                        ? cart.filter(c => c._similarOf === q.id).length
                                        : 0;
                                    const reviewLabel = isSimilarReview && parentIdx !== -1
                                        ? `${parentIdx + 1}-${similarOrder}`
                                        : idx + 1;
                                return (
                                    <Fragment key={`${viewMode}-${q.id}`}>
                                    {typeGroup && typeGroup.start === idx && (
                                        <h3 className="col-span-full min-w-0">
                                            <button type="button" aria-expanded={!collapsed}
                                                onClick={() => setCollapsedTypeGroups(prev => {
                                                    const next = new Set(prev);
                                                    next.has(typeGroup.key) ? next.delete(typeGroup.key) : next.add(typeGroup.key);
                                                    return next;
                                                })}
                                                className="flex w-full min-w-0 items-center gap-2 rounded-xl border border-[#3AADA9]/30 bg-[#F1F9F8] px-3 py-3 text-left text-sm font-bold text-[#365E8D] hover:bg-[#E8F6F5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#497AB7] sm:px-4">
                                                <ChevronDown size={16} aria-hidden="true" className={`shrink-0 transition-transform ${collapsed ? '-rotate-90' : ''}`} />
                                                <span className="min-w-0 flex-1 break-words">
                                                    {typeGroup.unit || '단원 미정'} · {typeGroup.code ? (typeDefs[typeDefinitionKey(typeGroup.unit, typeGroup.code)]?.name || `유형 ${typeGroup.code}`) : '유형 미분류'}
                                                </span>
                                                {/* 불러온 개수다 — 마지막 묶음이고 더 불러올 문항이 남았으면 '+' (전체 개수로 오해하지 않게) */}
                                                <span className="shrink-0 text-xs text-[#278581]">· {typeGroup.count}문항{typeGroup.start + typeGroup.count >= questions.length && (countPending ? hasMoreTypes : questions.length < totalQuestions) ? '+' : ''}</span>
                                            </button>
                                        </h3>
                                    )}
                                    {viewMode === 'search' && searchSortBy === 'exam' && examGroups[idx]?.start === idx && (
                                        <h3 className="col-span-full flex min-w-0 items-center gap-2 rounded-xl border border-[#497AB7]/20 bg-[#F4F7FB] px-3 py-3 text-sm font-bold text-[#365E8D] sm:px-4">
                                            <span className="min-w-0 flex-1 break-words">{examGroups[idx].label}</span>
                                            <span className="shrink-0 text-xs text-[#5F6B78]">· {examGroups[idx].count}문항{examGroups[idx].start + examGroups[idx].count >= questions.length && questions.length < totalQuestions ? '+' : ''}</span>
                                        </h3>
                                    )}
                                    {!collapsed && (
                                    <div
                                        role="checkbox"
                                        tabIndex={0}
                                        aria-label={`${idx+1}번 문항 ${viewMode==='search'?'담기':'선택'}`}
                                        aria-checked={viewMode==='search'?inCart:selectedReviewIds.has(q.id)}
                                        onClick={(e) => {
                                            if ((e.target as HTMLElement).closest('button,a,input,label')) return;
                                            if(viewMode==='search')toggleCart(q);
                                            else setSelectedReviewIds(prev=>{const next=new Set(prev);next.has(q.id)?next.delete(q.id):next.add(q.id);return next;});
                                        }}
                                        onKeyDown={(e) => {
                                            if(e.target!==e.currentTarget||!['Enter',' '].includes(e.key))return;
                                            e.preventDefault();
                                            if(viewMode==='search')toggleCart(q);
                                            else setSelectedReviewIds(prev=>{const next=new Set(prev);next.has(q.id)?next.delete(q.id):next.add(q.id);return next;});
                                        }}

                                        draggable={viewMode === 'review'}
                                        onDragStart={(e) => {
                                            if (viewMode !== 'review') return;
                                            // data-no-drag 요소에서 시작된 드래그는 차단 (번호 뱃지 클릭)
                                            const t = e.target as HTMLElement;
                                            if (t.closest('[data-no-drag]')) {
                                                e.preventDefault();
                                                return;
                                            }
                                            handleDragStart(idx);
                                        }}
                                        onDragOver={(e) => viewMode === 'review' && handleDragOver(e, idx)}
                                        onDragEnd={() => viewMode === 'review' && handleDragEnd()}
                                        className={`qb-card relative min-h-[450px] max-h-[780px] rounded-2xl shadow-sm border transition flex flex-col overflow-hidden group
                                            ${viewMode === 'review'
                                                ? draggingIndex === idx
                                                    ? `opacity-40 scale-95 border-dashed ${isSimilarReview ? 'border-orange-200 border-l-4 border-l-orange-400' : 'border-[#1B7E7A]'}`
                                                    : selectedReviewIds.has(q.id)
                                                        ? `bg-[#E8F6F5] ring-2 ring-[#1B7E7A] cursor-move hover:shadow-md ${isSimilarReview ? 'border-orange-200 border-l-4 border-l-orange-400' : 'border-[#1B7E7A]'}`
                                                        : isSimilarReview
                                                            ? 'bg-white border-orange-200 border-l-4 border-l-orange-400 cursor-move hover:border-orange-300 hover:shadow-md'
                                                            : 'bg-white border-slate-200 cursor-move hover:border-[#BFE5E2] hover:shadow-md'
                                                : inCart ? 'bg-[#E8F6F5] border-[#1B7E7A] ring-2 ring-[#1B7E7A] shadow-md cursor-pointer' : 'bg-white hover:shadow-lg border-gray-200 cursor-pointer'}
                                        `}
                                    >
                                        {/* Header */}
                                        <div className={`flex justify-between items-center p-4 border-b ${viewMode === 'review' ? 'flex-wrap gap-2' : ''} ${isSimilarReview ? 'bg-orange-50 border-orange-100' : 'bg-gray-50/50'}`}>
                                            <div className={`flex items-center gap-2 flex-wrap ${viewMode === 'review' ? 'w-full min-w-0 break-words' : ''}`}>
                                                {/* 번호 뱃지 클릭 시 선택/해제 토글 */}
                                                <span
                                                    data-no-drag="true"
                                                    onMouseDown={(e) => {
                                                        if (viewMode === 'review' && !q._similarOf) e.stopPropagation();
                                                    }}
                                                    onClick={(e) => {
                                                        if (viewMode !== 'review' || q._similarOf) return;
                                                        e.stopPropagation();
                                                        e.preventDefault();
                                                        setSelectedReviewIds(prev => {
                                                            const next = new Set(prev);
                                                            if (next.has(q.id)) next.delete(q.id);
                                                            else next.add(q.id);
                                                            return next;
                                                        });
                                                    }}
                                                    className={`${isSimilarReview ? 'min-w-7 px-1.5 shrink-0' : 'w-7'} h-7 rounded-lg flex items-center justify-center font-black text-sm transition-colors select-none
                                                        ${viewMode === 'review' && !q._similarOf ? 'cursor-pointer' : ''}
                                                        ${isSimilarReview
                                                            ? `bg-orange-100 text-orange-800 ${selectedReviewIds.has(q.id) ? 'ring-2 ring-[#1B7E7A]/50' : ''}`
                                                            : selectedReviewIds.has(q.id)
                                                            ? 'bg-[#1B7E7A] text-white ring-2 ring-[#1B7E7A]/50'
                                                            : viewMode === 'review' ? 'bg-[#1B7E7A] text-white hover:bg-[#1B7E7A]' : 'bg-slate-200 text-slate-500'
                                                        }`}
                                                    title={viewMode === 'review' && !q._similarOf ? '클릭하여 선택' : ''}
                                                >
                                                    {isSimilarReview ? reviewLabel : (viewMode==='search'?inCart:selectedReviewIds.has(q.id)) ? '✓' : idx + 1}
                                                </span>
                                                {similarCount > 0 && (
                                                    <span className="max-w-full border border-orange-300 text-orange-700 text-[10px] px-2 py-0.5 rounded-md font-bold">
                                                        유사 {similarCount}개 ↓
                                                    </span>
                                                )}
                                                <span className={`bg-[#E8F6F5] text-[#1B7E7A] text-xs px-2 py-0.5 rounded-md font-bold ${viewMode === 'review' ? 'max-w-full' : ''}`}>
                                                    {q.unit || '단원 미정'}
                                                </span>
                                                {isAdmin && unitMoves[q.id]?.queued && (
                                                    <span className="bg-amber-50 text-amber-700 text-[10px] px-2 py-0.5 rounded-md font-bold border border-amber-200">
                                                        이동 대기: {unitMoves[q.id].subject} {unitMoves[q.id].unit}
                                                    </span>
                                                )}
                                                {/* [10/20] 운영자 전용 단원 옮기기 — 같은 과목 단원은 바로, 다른 과목은 이동 대기 */}
                                                {/* [12/22] 누른 카드에만 목록을 그린다 — 전에는 카드마다 선택지 약 58개를 매 렌더 새로 만들었다 */}
                                                {isAdmin && moveUnitId !== q.id && (
                                                    <button type="button" data-no-drag="true"
                                                        onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setMoveUnitId(q.id); }}
                                                        className="text-[10px] font-bold text-slate-500 border border-slate-200 rounded-md px-1 py-0.5 bg-white whitespace-nowrap">단원 옮기기</button>
                                                )}
                                                {isAdmin && moveUnitId === q.id && (
                                                    <select
                                                        data-no-drag="true" aria-label="단원 옮기기" value="" autoFocus ref={moveSelRef}
                                                        onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
                                                        onBlur={() => setMoveUnitId(null)}
                                                        onChange={e => { setMoveUnitId(null); moveUnit(q, e.target.value); }}
                                                        className="text-[10px] font-bold text-slate-500 border border-slate-200 rounded-md px-1 py-0.5 bg-white max-w-[7.5rem]"
                                                    >
                                                        <option value="">단원 옮기기</option>
                                                        {(() => {
                                                            const subs = ((SUBJECTS_2015 as readonly string[]).includes(q.subject) && !(SUBJECTS_2022 as readonly string[]).includes(q.subject) ? SUBJECTS_2015 : SUBJECTS_2022) as readonly string[];
                                                            const order = [q.subject, ...subs.filter(s => s !== q.subject)].filter(s => SUBJECT_UNITS[s]);
                                                            return order.map(s => (
                                                                <optgroup key={s} label={s === q.subject ? `${s} (같은 과목 — 바로)` : `${s} (다른 과목 — 대기)`}>
                                                                    {SUBJECT_UNITS[s].filter(u => !(s === q.subject && u === q.unit)).map(u => <option key={u} value={`${s}|${u}`}>{u}</option>)}
                                                                </optgroup>
                                                            ));
                                                        })()}
                                                    </select>
                                                )}
                                                {/* [교과외] 현행 교육과정에서 삭제된 단원 — 시험지에 담기 전에 눈에 띄어야 함 */}
                                                {q.is_off_curriculum && (
                                                    <span
                                                        title="현행 교육과정에서 삭제된 단원입니다"
                                                        className="bg-amber-100 text-amber-800 text-[10px] px-2 py-0.5 rounded-md font-bold border border-amber-200"
                                                    >
                                                        교과외
                                                    </span>
                                                )}
                                                <span className="text-[11px] font-bold text-gray-500">
                                                    {/* [10/25 대표] 교재는 '고1 원본 1번'이 무슨 말인지 모름 → '단원 › 묶음 N번' (교재 이름은 카드 아래에 있다) */}
                                                    {String(q.source_db_id || '').includes(' > ')
                                                        ? `${String(q.source_db_id).split(' > ').slice(1).join(' › ')} ${q.question_number}번`
                                                        : <>{q.year && `${q.year}년 `}{q.grade && `${q.grade} `}{q.school === '수능' ? '대학수학능력시험' : q.semester}{examFormLabel(q.source_db_id)} 원본 {q.question_number}번</>}
                                                </span>
                                            </div>
                                            <div className={`flex items-center gap-2 ${viewMode === 'review' ? 'flex-wrap max-w-full ml-auto' : ''}`}>
                                                {/* [수업 사다리] 이 문항을 가르치기 전에 시킬 쉬운 문항부터 3단으로 담는다.
                                                    난이도 5 이상에서만 의미가 있다(그 아래는 내려갈 계단이 없다). */}
                                                {Number(q.difficulty) >= 5 && (
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); if (!user) { setShowLoginGate(true); return; } setLadderTarget(q); }}
                                                        className="px-2 py-1 bg-[#1B7E7A] hover:bg-[#166B68] text-white rounded-md shadow-sm transition-all flex items-center gap-1 whitespace-nowrap"
                                                        title="이 문항까지 올라가는 사다리(기초→유형→목표)를 미리 보고 담습니다"
                                                    >
                                                        <span className="text-[11px] font-bold">수업 사다리</span>
                                                    </button>
                                                )}
                                                {viewMode === 'review' && (
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); if (!user) { setShowLoginGate(true); return; } setSimilarTarget(q); }}
                                                        // [성능] 누르기 전(올림·터치 시작)에 유사문항 요청을 시작해 둔다 → 모달이 이어받음
                                                        onPointerEnter={() => { if (user) prefetchSimilar(q.id); }}
                                                        onPointerDown={() => { if (user) prefetchSimilar(q.id); }}
                                                        className="px-2 py-1 bg-[#A47864] hover:bg-[#8A6553] text-white rounded-md shadow-sm transition-all flex items-center gap-1 whitespace-nowrap"
                                                        title="유사문항 찾기"
                                                    >
                                                        <Search size={13} />
                                                        <span className="text-[10px] font-bold">유사</span>
                                                    </button>
                                                )}
                                                <span className={`text-[10px] px-2 py-0.5 rounded-full font-black ${
                                                    !q.difficulty ? 'bg-slate-100 text-slate-500' :
                                                    Number(q.difficulty) >= 7 ? 'bg-red-100 text-red-600' :
                                                    Number(q.difficulty) >= 4 ? 'bg-orange-100 text-orange-600' :
                                                    'bg-emerald-100 text-emerald-600'
                                                }`}>
                                                    {q.difficulty ? `Lv.${q.difficulty}` : '미정'}
                                                </span>
                                                {viewMode === 'review' && (
                                                    <button
                                                        aria-label={`${idx+1}번 문항 삭제`} onClick={(e) => { e.stopPropagation(); toggleCart(q); }}
                                                        className="p-1 hover:bg-red-50 text-slate-300 hover:text-red-500 rounded-md transition-all"
                                                    >
                                                        <Trash2 size={16} />
                                                    </button>
                                                )}
                                            </div>
                                        </div>

 {/* Content */}
                                        <div className="p-3 bg-white flex-auto min-h-0 overflow-y-auto scrollbar-thin">
                                            {q.question_images === null ? (
                                                // 이미지 로딩 중 스켈레톤
                                                <div className="space-y-2 animate-pulse">
                                                    <div className="h-4 bg-gray-200 rounded w-3/4" />
                                                    <div className="h-4 bg-gray-200 rounded w-full" />
                                                    <div className="h-20 bg-gray-200 rounded w-full mt-3" />
                                                    <div className="h-4 bg-gray-200 rounded w-1/2" />
                                                </div>
                                            ) : (
                                                <QuestionRenderer
                                                    xmlContent={q.content_xml}
                                                    externalImages={q.question_images}
                                                    loadError={q.imageLoadError}
                                                    onRetry={() => retryQuestionImages(q.id)}
                                                    displayMode="question"
                                                    showDownloadAction={false}
                                                    className="border-none shadow-none !p-0 !text-base"
                                                />
                                            )}
                                        </div>

                                        {/* Meta/Actions Footer */}
                                        <div className="px-4 py-3 bg-white border-t flex flex-wrap gap-2 items-center justify-between">
                                            <div className="text-[12px] sm:text-[10px] text-slate-400 font-medium truncate flex-1 pr-2">
                                                {q.school} {q.year||q.exam_year}
                                            </div>
                                            {/* [모바일 ②] 순서 이동 — 헤더에 두면 390px 에서 뱃지가 줄바꿈되어 푸터(검토 모드엔 비어 있음)에 둔다. 데스크톱은 드래그. */}
                                            {viewMode === 'review' && (
                                                <div className="flex items-center gap-1.5 md:hidden" data-no-drag="true">
                                                    <button onClick={(e) => { e.stopPropagation(); moveInCart(idx, -1); }} disabled={idx === 0} aria-label="위로" className="w-10 h-9 rounded-lg bg-white border border-slate-200 text-slate-600 disabled:opacity-30 flex items-center justify-center active:bg-slate-100"><ChevronUp size={16} /></button>
                                                    <button onClick={(e) => { e.stopPropagation(); moveInCart(idx, 1); }} disabled={idx === cart.length - 1} aria-label="아래로" className="w-10 h-9 rounded-lg bg-white border border-slate-200 text-slate-600 disabled:opacity-30 flex items-center justify-center active:bg-slate-100"><ChevronDown size={16} /></button>
                                                </div>
                                            )}
                                            {/* [10/7] 상세보기 버튼 제거 — 카드가 문제 전체를 보여 줘 같은 문제를 크게 띄우는 것뿐이었다(사용자) */}
                                            {/* [10/6] 검토 화면에서도 해설보기 — 예전엔 검색 화면에서만 보여 '해설보기가 어디 갔냐'(사용자) */}
                                            <div className="flex items-center gap-2 transition-opacity" data-no-drag="true">
                                                <button
                                                    aria-label={`${idx+1}번 문항 오류 제보`} title="오류 제보"
                                                    className="question-action"
                                                    onClick={(e) => { e.stopPropagation(); if (!user) { setShowLoginGate('solution'); return; } setReportQuestion(q); }}
                                                >
                                                    <AlertTriangle size={12} />
                                                    <span className="hidden sm:inline">오류</span>
                                                </button>
                                                <button
                                                    aria-label={`${idx+1}번 문항 해설보기`}
                                                    className="question-action"
                                                    onClick={(e) => { e.stopPropagation(); if (!user) { setShowLoginGate('solution'); return; } setSolutionTarget(q); }}
                                                >
                                                    <FileText size={12} />
                                                    해설보기
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                    )}
                                    </Fragment>
                                );
                            }) : (
                                <div className="col-span-full">
                                    {viewMode === 'review' ? (
                                        /* 검토 모드에서 문항이 없을 때 */
                                        <div className="text-center py-20 text-slate-400 bg-white rounded-2xl border border-dashed flex flex-col items-center justify-center gap-3">
                                            <Database size={48} className="text-slate-200" />
                                            <p className="text-lg font-medium text-slate-500">출제할 문항이 없습니다.</p>
                                            <p className="text-sm text-slate-400">검색으로 돌아가서 문제를 담아주세요.</p>
                                            <button onClick={() => setViewMode('search')} className="rounded-xl bg-[#1B7E7A] px-5 py-2.5 text-sm font-bold text-white">문항 검색하기 →</button>
                                        </div>
                                    ) : searchError ? (
                                        <div role="alert" className="text-center py-20 bg-white rounded-2xl border border-red-200 flex flex-col items-center justify-center gap-3">
                                            <p className="text-lg font-bold text-red-700">문항 검색에 실패했습니다.</p>
                                            <p className="text-sm text-slate-600">{searchError}</p>
                                            <button onClick={handleSearch} className="rounded-xl bg-[#1B7E7A] px-5 py-2.5 text-sm font-bold text-white">다시 검색하기</button>
                                        </div>
                                    ) : hasSearched ? (
                                        /* 검색했지만 결과 없음 */
                                        <div className="text-center py-20 text-slate-400 bg-white rounded-2xl border border-dashed flex flex-col items-center justify-center gap-3">
                                            <Search size={48} className="text-slate-200" />
                                            <p className="text-lg font-medium text-slate-500">조건에 맞는 문제가 없습니다 (0건)</p>
                                            <p className="text-sm text-slate-400">조건을 넓혀 다시 찾거나 다른 출제 자료를 선택해보세요.</p>
                                            <div className="mt-2 flex flex-wrap justify-center gap-2">
                                                <button onClick={() => { setFilterState(null); setFilterVersion(v => v + 1); fetchQuestions(lastSearchDbIds.current.length ? lastSearchDbIds.current : purchasedDbs.map((d: any) => d.id), null, 1); }} className="rounded-xl bg-[#1B7E7A] px-5 py-2.5 text-sm font-bold text-white">조건 지우고 다시 검색</button>
                                                <button onClick={() => { setStorageModalMode('db'); setShowStorageModal(true); }} className="rounded-xl border border-[#BFE5E2] bg-white px-5 py-2.5 text-sm font-bold text-[#1B7E7A]">출제 자료 바꾸기</button>
                                            </div>
                                        </div>
                                    ) : selectedDbIds.length > 0 ? (
                                        /* DB 선택됨, 아직 검색 안 함 */
                                        <div className="flex flex-col gap-4">
                                        {/* [퍼널 2026-09-13] 받아간 회차가 있으면 그것부터. 이 화면에서 39%가
                                                아무것도 누르지 않고 나갔는데, 그중 대부분이 무료PDF 를 받아본 사람이었다.
                                                고를 것을 주는 대신, 이미 고른 것을 되돌려준다. */}
                                            {resumeItem && (
                                                <div className="rounded-2xl border-2 border-[#166B68]/40 bg-[#E8F6F5] p-4 flex flex-wrap items-center justify-between gap-3">
                                                    <div className="min-w-0">
                                                        <p className="text-[11px] font-black text-[#2A8C89] tracking-wide">직전에 받아가신 회차예요</p>
                                                        <p className="font-extrabold text-[#1D2C45] mt-1 break-keep">{resumeItem.label}</p>
                                                        <p className="text-xs text-slate-500 mt-0.5">{resumeItem.count}문항 · 담은 뒤 빼거나 더 채우실 수 있어요</p>
                                                    </div>
                                                    <button
                                                        disabled={resumeBusy}
                                                        onClick={async () => {
                                                            if (resumeBusy) return;
                                                            setResumeBusy(true);
                                                            try {
                                                                const n = await fillFromSrc(resumeItem.src, 'resume:{n}');
                                                                if (!n) showToast('이 회차 문항을 불러오지 못했어요. 검색으로 골라주세요.', 'info');
                                                            } catch {
                                                                showToast('불러오지 못했어요. 잠시 후 다시 눌러주세요.', 'info');
                                                            }
                                                            setResumeBusy(false);
                                                        }}
                                                        className="shrink-0 px-5 py-3 bg-[#166B68] hover:bg-[#2A8C89] disabled:opacity-60 text-white font-black rounded-xl shadow-sm transition-colors active:scale-95"
                                                    >
                                                        {resumeBusy ? '담는 중…' : '이 회차로 시작하기 →'}
                                                    </button>
                                                </div>
                                            )}
                                        <div className="text-center py-20 bg-white rounded-2xl border border-dashed flex flex-col items-center justify-center gap-3">
                                            <div className="w-12 h-12 rounded-full bg-[#D9F0EE] flex items-center justify-center">
                                                <Search size={24} className="text-[#3AADA9]" />
                                            </div>
                                            <p className="text-base font-semibold text-slate-600"><span className="hidden md:inline">왼쪽 필터 조건 설정 후 </span><span className="md:hidden">위 「필터」에서 조건을 고른 뒤 </span><span className="text-[#1B7E7A]">「조건 검색하기」</span>를 눌러주세요.</p>
                                            <a href="/question-bank?demo=1&origin=question-bank" className="rounded-xl border border-[#BFE5E2] bg-[#E8F6F5] px-5 py-2.5 text-sm font-bold text-[#1B7E7A]">실제 기출 5문항으로 먼저 체험하기 →</a>
                                            {/* [모바일] 폰에는 "왼쪽 필터"가 없다 — 시트를 여는 버튼을 바로 준다 (9/7 모바일 감사 ④) */}
                                            <button onClick={() => setShowMobileSidebar(true)} className="md:hidden mt-3 inline-flex items-center gap-2 px-5 py-3 bg-[#1B7E7A] text-white font-bold rounded-xl shadow-md active:scale-95 transition">필터 열기</button>
                                            <p className="text-sm text-slate-400">단원, 난이도, 키워드를 조합해 원하는 문제를 찾을 수 있어요.</p>
                                            {/* [퍼널] 이 화면은 수동 경로만 안내하고 있었다. 같은 화면 상단에 한 번에 채워주는
                                                '자동생성' 버튼이 이미 있는데 처음 온 사람은 그걸 쓸 생각을 못 한다.
                                                (프리셋을 새로 만들기 전에, 있는 길부터 안내한다 — qb_autogen 로그로 효과를 본다) */}
                                            <button
                                                onClick={() => {
                                                    if (cart.length >= MAX_CART_SIZE) {
                                                        showToast(`장바구니가 이미 ${MAX_CART_SIZE}문제로 가득 찼습니다.`, 'info');
                                                        return;
                                                    }
                                                    setShowAutoModal(true);
                                                }}
                                                className="mt-2 bg-[#1B7E7A] hover:bg-[#166B68] text-white text-sm font-bold px-4 py-2.5 rounded-xl shadow-sm transition-colors"
                                            >
                                                고르기 어렵다면 — 단원·난이도만 정하고 자동생성 →
                                            </button>
                                        </div>
                                        </div>
                                    ) : !isDbInitialized ? (
                                        /* DB 초기 로딩 중 - 가이드 깜빡임 방지 (스켈레톤) */
                                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 px-6 pt-6 pb-10 animate-pulse" aria-label="문제 풀 준비 중">
                                            {Array.from({ length: 4 }).map((_, i) => (
                                                <div key={i} className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-2.5">
                                                    <div className="h-3 w-16 bg-slate-200 rounded" />
                                                    <div className="h-3.5 bg-slate-200 rounded w-11/12" />
                                                    <div className="h-3.5 bg-slate-200 rounded w-4/5" />
                                                    <div className="h-4 bg-slate-100 rounded w-1/2 mx-auto my-2" />
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <div className="workbench-start"><div><h2>우리 학교 기출로<br/>시험지를 만들어 보세요</h2><p>학교와 시험 회차를 고르면 그 시험의 문항 카드가 나옵니다. 필요한 문항을 눌러 담고, 시험지로 받아 보세요.</p><div className="workbench-start-actions"><button className="rd-btn rd-btn-primary" onClick={()=>{setStorageModalMode('db');setShowStorageModal(true);setShowMobileSidebar(false);}}>학교 기출 고르기</button><a className="rd-btn rd-btn-gray" href="/question-bank?demo=1&origin=question-bank">기출 5문항으로 체험</a></div><a href="/guide" className="rd-link">시험지 만들기 가이드</a></div><div className="workbench-empty-paper rd-qb-paper" aria-hidden="true">{/* eslint-disable-next-line @next/next/no-img-element */}<img src="/home/paper-2.webp" alt="" width={1200} height={1052} /></div></div>
                                    )}
                                </div>
                            )}
                        </div>

                        {viewMode === 'search' && searchSortBy === 'type' && hasSearched && hasMoreTypes && !loading && (
                            <div className="flex flex-col items-center gap-2 px-6 pb-8">
                                <p className="text-xs text-slate-500">지금까지 {questions.length.toLocaleString()}문항 불러옴</p>
                                <button type="button" disabled={loadingMore}
                                    onClick={() => fetchQuestions(lastSearchDbIds.current, lastSearchFilters.current, currentPage + 1)}
                                    className="min-h-11 rounded-xl border border-[#497AB7]/30 bg-white px-6 py-2 text-sm font-bold text-[#497AB7] hover:bg-[#EDF3FA] disabled:opacity-50">
                                    {loadingMore ? '불러오는 중…' : searchError ? '다시 불러오기' : '더 불러오기'}
                                </button>
                            </div>
                        )}
                        {/* 시험별 보기는 기존 페이지 이동 유지 */}
                        {viewMode === 'search' && searchSortBy === 'exam' && totalQuestions > itemsPerPage && !loading && (
                            <div className="py-8 flex justify-center gap-1">
                                <button
                                    onClick={() => handlePageChange(Math.max(1, currentPage - 1))}
                                    disabled={currentPage === 1}
                                    className="w-8 h-8 border border-slate-300 rounded hover:bg-slate-50 flex items-center justify-center text-slate-500 disabled:opacity-30"
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="rotate-180"><path d="m9 18 6-6-6-6"/></svg>
                                </button>
                                {(() => {
                                    const totalPages = Math.ceil(totalQuestions / itemsPerPage);
                                    const pages: (number | '...')[] = [];
                                    if (totalPages <= 7) {
                                        for (let i = 1; i <= totalPages; i++) pages.push(i);
                                    } else {
                                        pages.push(1);
                                        if (currentPage > 3) pages.push('...');
                                        for (let i = Math.max(2, currentPage - 1); i <= Math.min(totalPages - 1, currentPage + 1); i++) pages.push(i);
                                        if (currentPage < totalPages - 2) pages.push('...');
                                        pages.push(totalPages);
                                    }
                                    return pages.map((page, idx) => page === '...' ? (
                                        <span key={`ellipsis-${idx}`} className="w-8 h-8 flex items-center justify-center text-slate-400">…</span>
                                    ) : (
                                        <button
                                            key={page}
                                            onClick={() => handlePageChange(page as number)}
                                            className={`w-8 h-8 rounded flex items-center justify-center font-bold transition-colors ${currentPage === page ? 'bg-[#1B7E7A] text-white' : 'border border-slate-300 hover:bg-slate-50 text-slate-600'}`}
                                        >
                                            {page}
                                        </button>
                                    ));
                                })()}
                                <button
                                    onClick={() => handlePageChange(Math.min(Math.ceil(totalQuestions / itemsPerPage), currentPage + 1))}
                                    disabled={currentPage === Math.ceil(totalQuestions / itemsPerPage)}
                                    className="w-8 h-8 border border-slate-300 rounded hover:bg-slate-50 flex items-center justify-center text-slate-500 disabled:opacity-30"
                                >
                                    <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg>
                                </button>
                            </div>
                        )}
                        </>
                    )}
                    {viewMode === 'search' && cart.length > 0 && (
                        <div className="rd-qb-bar" role="region" aria-label="담은 문항">
                            <div className="rd-qb-bar-in">
                                <span className="rd-qb-bar-info">
                                    <span className="rd-qb-bar-count">{cart.length}문항 담음</span>
                                    {passLine(passInfo, true) && <button type="button" className={`rd-qb-bar-pass ${passInfo && !passInfo.unlimited && passInfo.freeLeft <= 0 ? 'is-out' : ''}`} onClick={() => { setPassFrom('cart_bar'); setShowPass(true); }}>{passLine(passInfo, true)}</button>}
                                </span>
                                <span className="rd-qb-bar-nums" aria-hidden="true">{cart.slice(-6).map((q: any, i: number) => <span key={q.id || i}>{q.question_number ? `${q.question_number}번` : i + 1}</span>)}</span>
                                <button type="button" onClick={handleGenerate} disabled={isGenerating} className="rd-qb-bar-go">시험지 만들기</button>
                            </div>
                        </div>
                    )}
                </div>




                {savedExam && (
                    <div role="dialog" aria-modal="true" aria-labelledby="saved-exam-title" className="rd rd-overlay">
                        <div className="rd-modal rd-modal-sm">
                            <div className="rd-sheet-handle" />
                            <span className="rd-modal-icon" style={{ marginBottom: 18 }}><CheckSquare size={20} /></span>
                            <h2 id="saved-exam-title" className="rd-modal-title" style={{ fontSize: 24 }}>시험지가 완성되었습니다</h2>
                            <div style={{ marginTop: 16, padding: '14px 16px', borderRadius: 16, background: 'var(--rd-zone)' }}>
                                <p style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--rd-text)', overflowWrap: 'anywhere' }}>{savedExam.name}</p><p style={{ margin: '4px 0 0', fontSize: 14, fontWeight: 600, color: 'var(--rd-sub)' }}>{savedExam.count}문항 · {formatFileSize(savedExam.bytes)}</p>
                            </div>
                            {(savedExam.bytes||0)>20*1024*1024&&<p className="rd-alert" style={{ marginTop: 12 }}>큰 파일입니다. 모바일에서는 안정적인 연결에서 받아주세요.</p>}
                            <p className="rd-modal-text" style={{ fontSize: 15, marginTop: 14 }}>한글에서 열어 편집할 수 있는 HML 파일과 PDF 중에서 받으실 수 있어요. 보관함에서 추가 차감 없이 다시 받을 수 있습니다.</p>
                            <p className="rd-help">자료 보호를 위해 파일 내부에 회원 아이디(이메일)가 기록됩니다.</p>
                            <div className="rd-modal-actions">
                                <button className={`rd-btn ${answerIntent ? 'rd-btn-primary' : 'rd-btn-gray'} rd-btn-block`} disabled={!!examPdfStatus} onClick={async () => { try { await downloadExamPdf(savedExam.id, setExamPdfStatus); } catch (e: any) { showToast(e?.message || 'PDF를 받지 못했습니다.', 'error'); } setExamPdfStatus(''); }}>{examPdfStatus || 'PDF 받기'}</button>
                                <a className={`rd-btn ${answerIntent ? 'rd-btn-gray' : 'rd-btn-primary'} rd-btn-block`} href={`/api/storage/download?id=${savedExam.id}`} download onClick={() => window.setTimeout(() => setSavedExam(null), 400)}>시험지 파일 받기 (.hml)</a>
                                <button className="rd-btn rd-btn-gray rd-btn-block" onClick={() => setSavedExam(null)}>계속 출제하기</button>
                            </div>
                        </div>
                    </div>
                )}
                {showConfigModal && (
                    <ConfigModal
                        onDraftChange={(title,qpc)=>{setExamTitle(title);setQuestionsPerColumn(qpc);}}
                        initialTitle={examTitle}
                        initialQuestionsPerColumn={questionsPerColumn}
                        initialShowSource={showSource}
                        onClose={() => setShowConfigModal(false)}
                        onConfirm={handleConfigConfirm}
                        isGenerating={isGenerating}
                    />
                )}

                {showSaveModal && (
                    <SaveLocationModal
                        title={examTitle}
                        isSaving={isGenerating}
                        onClose={() => setShowSaveModal(false)}
                        onConfirm={handleSaveConfirm}
                    />
                )}

                {ladderTarget && <LadderModal target={ladderTarget} cartIds={cartIdSet} onClose={() => setLadderTarget(null)} onAdd={addLadder} />}
                {showPass && user && <PassModal context="exam" user={user} info={passInfo} from={passFrom} onClose={() => setShowPass(false)} onPaid={() => { setShowPass(false); void loadPass(); showToast('이용권이 시작되었습니다. 다시 저장을 눌러 주세요.', 'success'); }} />}
                {/* [10/11] AI 시험지 도우미 — 오른쪽 아래 캐릭터. 한 번 열면 닫아도 대화를 남긴다(숨기기만) */}
                <QbBuddy open={showChatModal} mood={buddyMood} onToggle={() => { setChatMounted(true); setShowChatModal(v => !v); }} />
                {chatMounted && (
                    <ChatGenModal
                        open={showChatModal}
                        onMood={setBuddyMood}
                        onClose={() => setShowChatModal(false)}
                        // 말로 요청할 땐 범위도 말로 정한다 — 왼쪽에서 골라 둔(또는 복원된) 자료로 좁히면
                        // '미적분I 정적분' 처럼 그 자료에 없는 단원을 못 찾아 되묻기만 했다(10/11 사장님 화면: 복원된 중동고 1개)
                        selectedDbIds={purchasedDbs.map((d: any) => d.id)}
                        cartIds={cart.map(q => q.id)}
                        excludedQuestionIds={excludedQuestionIds}
                        includeOffCurriculum={filterState?.includeOffCurriculum === true}
                        maxCart={MAX_CART_SIZE}
                        scopeLabel="전체 출제자료"
                        onApply={(newQuestions, replaceIds) => {
                            // 자동 출제와 같은 합치기 — 이 창이 직전에 담은 문항만 바꿔 끼우고, 직접 고른 문항은 그대로 둔다
                            const drop = new Set(replaceIds);
                            const newIds = new Set(newQuestions.map((q: any) => q.id));
                            const existing = cart.filter(c => !drop.has(c.id) && !newIds.has(c.id));
                            const kept = newQuestions.slice(0, Math.max(0, MAX_CART_SIZE - existing.length));
                            setCart([...existing, ...kept]);
                            setRecentOpen(false);
                            logQb('qb_autogen', `chat:${kept.length}`);
                            setViewMode('review');   // 안내는 대화창 안에 나온다 — 토스트를 또 띄우지 않는다
                            return kept.length;
                        }}
                    />
                )}
                {showAutoModal && (
                    <AutoGenModal
                        initialFilters={regenerateItem?.filters||filterState}
                        onClose={() => {setShowAutoModal(false);setRegenerateItem(null);}}
                        selectedDbs={(() => { const want = new Set<string>(regenerateItem?.dbIds || selectedDbIds); return purchasedDbs.filter(db => want.has(db.id)); })()}
                        excludedQuestionIds={regenerateItem?regenerateItem.ids:[...excludedQuestionIds, ...cart.map(q => q.id)]}
                        includeOffCurriculum={(regenerateItem?.filters||filterState)?.includeOffCurriculum === true}
                        maxCount={regenerateItem?MAX_CART_SIZE:Math.max(0, MAX_CART_SIZE - cart.length)}
                        sourceName={regenerateItem?.name}
                        initialCount={regenerateItem?.ids.length}
                        ignoreSavedDraft={!!regenerateItem}
                        onGenerate={(newQuestions,notice,typeCount) => {
                            setRecentOpen(false);
                            // 자동 출제는 서버가 돌려준 단원·유형·난이도 순서를 유지한다.
                            setSortKeys([]);sortBaseRef.current=null;
                            const typeNotice = typeCount !== undefined ? ` 유형 ${typeCount}가지에서 골랐어요.` : '';
                            if(regenerateItem){setSelectedDbIds(regenerateItem.dbIds);setFilterState(regenerateItem.filters);setFilterVersion(v=>v+1);setQuestionsPerColumn(regenerateItem.questionsPerColumn);setExamTitle(`${regenerateItem.name} 재출제`.slice(0,100));setEntryLabel(`${regenerateItem.name}과 같은 범위 · 이전 ${regenerateItem.ids.length}문항 제외`);setEntryFailure(false);setExcludedQuestionIds(regenerateItem.ids);setCart(newQuestions);setRegenerateItem(null);setViewMode('review');showToast((notice||`이전 문항과 겹치지 않는 ${newQuestions.length}문항을 담았습니다.`)+typeNotice);return;}
                            // [퍼널] 자동생성이 실제로 쓰이는지 기록이 없었다.
                            // '프리셋 10문항 원클릭' 을 새로 만들지 말지는 이 수를 보고 정한다 —
                            // 이미 '단원·난이도만 정하면 채워주는' 기능이 여기 있는데 안 쓰이는 것인지,
                            // 아예 이 버튼까지 못 오는 것인지 구분이 안 된다.
                            logQb('qb_autogen', `q:${newQuestions.length}`);
                            // 자동생성만 상한 없이 합치고 있었다. 장바구니 42개 + 생성 50개 = 92개가 되고,
                            // 저장 버튼을 눌러야 서버가 거절해 고른 것이 통째로 날아갔다(8/29 실패 1건).
                            const newIds = new Set(newQuestions.map((q: any) => q.id));
                            const existing = cart.filter(c => !newIds.has(c.id));
                            const room = MAX_CART_SIZE - existing.length;
                            const kept = newQuestions.slice(0, Math.max(0, room));
                            const dropped = newQuestions.length - kept.length;
                            setCart([...existing, ...kept]);
                            if (dropped > 0) {
                                showToast(`한 시험지 최대 ${MAX_CART_SIZE}문제라 ${kept.length}개만 담았습니다. (${dropped}개 제외)`, 'info');
                            }
                            setViewMode('review');showToast((notice||`${kept.length}문항을 담았습니다. 문항을 확인한 뒤 저장하세요.`)+typeNotice);
                        }}
                    />
                )}

                {similarTarget && (
                    <SimilarQuestionsModal
                        onClose={() => setSimilarTarget(null)}
                        baseQuestion={similarTarget}
                        cart={cart}
                        onToggleCart={
                            // review 모드: baseQuestion 바로 뒤에 삽입
                            // search 모드: 그냥 맨 뒤에 추가
                            viewMode === 'review'
                                ? (q: any) => handleAddSimilarAfter(similarTarget, q)
                                : toggleCart
                        }
                        onReplace={viewMode === 'review' ? handleSimilarReplace : undefined}
                        onViewSolution={(q: any) => setSolutionTarget(q)}
                    />
                )}

                {solutionTarget && (
                    <SolutionViewerModal
                        question={solutionTarget}
                        onClose={() => setSolutionTarget(null)}
                        onReport={user ? () => setReportQuestion(solutionTarget) : undefined}
                    />
                )}
                <ReportModal isOpen={!!reportQuestion} onClose={() => setReportQuestion(null)} user={user} kind="question"
                    examGroup={reportQuestion ? { key: `question:${reportQuestion.id}`, title: `${reportQuestion.school || ''} ${reportQuestion.year || reportQuestion.exam_year || ''}년 ${reportQuestion.grade || ''} ${reportQuestion.semester || ''} ${reportQuestion.subject || ''} ${reportQuestion.question_number ? `${reportQuestion.question_number}번` : ''}`.replace(/\s+/g, ' ').trim() } : null} />

            </div>

            <UploadModal
                isOpen={isUploadModalOpen}
                onClose={() => setIsUploadModalOpen(false)}
                user={user}
                regions={[]}
                districtsMap={{}}
                schoolsMap={{}}
            />

            {similarBase && (
                <DuplicateCheckModal
                    isOpen
                    title="비슷한 문제로 새 시험지"
                    sub={`「${similarBase.name}」의 각 문항과 비슷한 문제로 새 시험지를 만듭니다.`}
                    note="이미 낸 시험지를 함께 고르면 그 시험지에 쓴 문제는 빼고 찾습니다. 원본 시험지는 처음부터 골라 두었습니다."
                    confirmLabel="새 시험지 만들기"
                    skipLabel="취소"
                    preselected={[similarBase.id]}
                    allowEmpty
                    onClose={() => setSimilarBase(null)}
                    onCheck={(questionIds) => void buildSimilarExam(similarBase, questionIds)}
                />
            )}
            {showDuplicateModal && (
                <DuplicateCheckModal
                    isOpen={showDuplicateModal}
                    onClose={() => {
                        // 건너뛰기 → DuplicateModal 닫고 필터 사이드바 자동 열기
                        setShowDuplicateModal(false);
                        setShowStorageModal(false);
                        setShowMobileSidebar(true);
                    }}
                    onCheck={(questionIds: string[], examName: string) => {
                        setExcludedQuestionIds(prev => {
                            const combined = new Set([...prev, ...questionIds]);
                            return Array.from(combined);
                        });
                        setShowDuplicateModal(false);
                        setShowStorageModal(false);
                        setShowMobileSidebar(true);

                        if (questionIds.length > 0) {
                            showToast(`"${examName}"에 사용된 문제 ${questionIds.length}개를 검색에서 제외합니다.`, 'success');
                        } else {
                            showToast('선택한 시험지에 문제 데이터가 없습니다.', 'info');
                        }
                    }}
                />
            )}
        </div >

        {/* Toast 알림 UI */}
        {toastMessage && (
            <div className="rd rd-qb-toast">
                <span aria-hidden="true" className={`rd-qb-toast-dot${toastType === 'success' ? ' is-success' : toastType === 'error' ? ' is-error' : ''}`} />
                <span>{toastMessage}</span>
            </div>
        )}
        </>
    );
}
