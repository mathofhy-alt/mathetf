'use client';

import { memo, useCallback, type DragEvent, type MutableRefObject } from 'react';
import { Trash2, FileText, Search, ChevronUp, ChevronDown, AlertTriangle } from 'lucide-react';
import QuestionRenderer from '@/components/QuestionRenderer';
import NaesinLock from './NaesinLock';
import { SUBJECT_UNITS, SUBJECTS_2015, SUBJECTS_2022 } from '@/lib/curriculum';

// [12/22] page.tsx 의 카드 한 장(검색 결과·검토 공용)을 그대로 옮겨 React.memo 로 감쌌다.
//   전에는 카드가 페이지 안 인라인 JSX 라서 카드 한 장 담기·토스트·제목 한 글자에도 불러온 카드 전부(50~수백 장)를 다시 그렸다.
//   이제 넘겨받는 값(문항·번호·담김·선택·끌기 표시)이 바뀐 카드만 다시 그린다. 모양·문구·누르는 동작은 옮기기 전과 같다.
//   on* 함수는 page.tsx 가 주소가 변하지 않게 감싸서 넘긴다(useStableHandler).

// A/B형·가/나형 회차는 같은 학년·월·번호를 공유해서 카드 라벨이 완전히 똑같아진다
// (2010 6월 가형 2번 = 나형 2번). 형은 source_db_id 끝토막에만 있으므로 그걸 꺼내 붙인다.
function examFormLabel(sourceDbId?: string | null): string {
    const m = /_([A-B가나])형$/.exec(sourceDbId || '');
    return m ? ` ${m[1]}형` : '';
}

export type QuestionCardProps = {
    q: any;
    idx: number;
    /** true = 검토 화면(담은 문항), false = 검색 결과 */
    review: boolean;
    inCart: boolean;
    /** 검토 화면에서 번호 뱃지로 고른 문항인가 */
    picked: boolean;
    /** 검토 화면 번호 — 유사문항은 「원본번호-순번」 */
    reviewLabel: string | number;
    /** 이 문항 뒤에 붙은 유사문항 수(검토 화면의 원본 문항만) */
    similarCount: number;
    dragging: boolean;
    /** 검토 화면의 마지막 카드인가(휴대폰 「아래로」 단추 막기) */
    isLast: boolean;
    isAdmin: boolean;
    unitMove?: { unit: string; subject: string; queued: boolean };
    moveOpen: boolean;
    moveSelRef: MutableRefObject<HTMLSelectElement | null>;
    onToggleCart: (q: any) => void;
    onTogglePick: (id: string) => void;
    onDragStart: (idx: number) => void;
    onDragOver: (e: DragEvent, idx: number) => void;
    onDragEnd: () => void;
    onMoveOpen: (id: string | null) => void;
    onMoveUnit: (q: any, value: string) => void;
    onLadder: (q: any) => void;
    onSimilar: (q: any) => void;
    onSimilarWarm: (q: any) => void;
    onReport: (q: any) => void;
    onSolution: (q: any) => void;
    onRetryImages: (id: string) => void;
    onMoveInCart: (idx: number, dir: -1 | 1) => void;
    /** [12/26 대표] 내신 = 이용권 전용 — 잠긴 문항(그림 대신 잠금 칸). 누르면 onLocked */
    locked?: boolean;
    onLocked?: () => void;
};

function QuestionCard({
    q, idx, review, inCart, picked, reviewLabel, similarCount, dragging, isLast, isAdmin, unitMove, moveOpen, moveSelRef,
    onToggleCart, onTogglePick, onDragStart, onDragOver, onDragEnd, onMoveOpen, onMoveUnit,
    onLadder, onSimilar, onSimilarWarm, onReport, onSolution, onRetryImages, onMoveInCart, locked, onLocked,
}: QuestionCardProps) {
    const viewMode: 'search' | 'review' = review ? 'review' : 'search';
    const isSimilarReview = viewMode === 'review' && !!q._similarOf;
    const retry = useCallback(() => onRetryImages(q.id), [onRetryImages, q.id]);

    return (
        <div
            role="checkbox"
            tabIndex={0}
            aria-label={`${idx+1}번 문항 ${viewMode==='search'?'담기':'선택'}`}
            aria-checked={viewMode==='search'?inCart:picked}
            onClick={(e) => {
                if ((e.target as HTMLElement).closest('button,a,input,label')) return;
                if(viewMode==='search')onToggleCart(q);
                else onTogglePick(q.id);
            }}
            onKeyDown={(e) => {
                if(e.target!==e.currentTarget||!['Enter',' '].includes(e.key))return;
                e.preventDefault();
                if(viewMode==='search')onToggleCart(q);
                else onTogglePick(q.id);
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
                onDragStart(idx);
            }}
            onDragOver={(e) => viewMode === 'review' && onDragOver(e, idx)}
            onDragEnd={() => viewMode === 'review' && onDragEnd()}
            className={`qb-card relative min-h-[450px] max-h-[780px] rounded-2xl shadow-sm border transition flex flex-col overflow-hidden group
                ${viewMode === 'review'
                    ? dragging
                        ? `opacity-40 scale-95 border-dashed ${isSimilarReview ? 'border-orange-200 border-l-4 border-l-orange-400' : 'border-[#1B7E7A]'}`
                        : picked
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
                            onTogglePick(q.id);
                        }}
                        className={`${isSimilarReview ? 'min-w-7 px-1.5 shrink-0' : 'w-7'} h-7 rounded-lg flex items-center justify-center font-black text-sm transition-colors select-none
                            ${viewMode === 'review' && !q._similarOf ? 'cursor-pointer' : ''}
                            ${isSimilarReview
                                ? `bg-orange-100 text-orange-800 ${picked ? 'ring-2 ring-[#1B7E7A]/50' : ''}`
                                : picked
                                ? 'bg-[#1B7E7A] text-white ring-2 ring-[#1B7E7A]/50'
                                : viewMode === 'review' ? 'bg-[#1B7E7A] text-white hover:bg-[#1B7E7A]' : 'bg-slate-200 text-slate-500'
                            }`}
                        title={viewMode === 'review' && !q._similarOf ? '클릭하여 선택' : ''}
                    >
                        {isSimilarReview ? reviewLabel : (viewMode==='search'?inCart:picked) ? '✓' : idx + 1}
                    </span>
                    {similarCount > 0 && (
                        <span className="max-w-full border border-orange-300 text-orange-700 text-[10px] px-2 py-0.5 rounded-md font-bold">
                            유사 {similarCount}개 ↓
                        </span>
                    )}
                    <span className={`bg-[#E8F6F5] text-[#1B7E7A] text-xs px-2 py-0.5 rounded-md font-bold ${viewMode === 'review' ? 'max-w-full' : ''}`}>
                        {q.unit || '단원 미정'}
                    </span>
                    {isAdmin && unitMove?.queued && (
                        <span className="bg-amber-50 text-amber-700 text-[10px] px-2 py-0.5 rounded-md font-bold border border-amber-200">
                            이동 대기: {unitMove.subject} {unitMove.unit}
                        </span>
                    )}
                    {/* [10/20] 운영자 전용 단원 옮기기 — 같은 과목 단원은 바로, 다른 과목은 이동 대기 */}
                    {/* [12/22] 누른 카드에만 목록을 그린다 — 전에는 카드마다 선택지 약 58개를 매 렌더 새로 만들었다 */}
                    {isAdmin && !moveOpen && (
                        <button type="button" data-no-drag="true"
                            onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onMoveOpen(q.id); }}
                            className="text-[10px] font-bold text-slate-500 border border-slate-200 rounded-md px-1 py-0.5 bg-white whitespace-nowrap">단원 옮기기</button>
                    )}
                    {isAdmin && moveOpen && (
                        <select
                            data-no-drag="true" aria-label="단원 옮기기" value="" autoFocus ref={moveSelRef}
                            onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
                            onBlur={() => onMoveOpen(null)}
                            onChange={e => { onMoveOpen(null); onMoveUnit(q, e.target.value); }}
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
                            onClick={(e) => { e.stopPropagation(); onLadder(q); }}
                            className="px-2 py-1 bg-[#1B7E7A] hover:bg-[#166B68] text-white rounded-md shadow-sm transition-all flex items-center gap-1 whitespace-nowrap"
                            title="이 문항까지 올라가는 사다리(기초→유형→목표)를 미리 보고 담습니다"
                        >
                            <span className="text-[11px] font-bold">수업 사다리</span>
                        </button>
                    )}
                    {viewMode === 'review' && (
                        <button
                            onClick={(e) => { e.stopPropagation(); onSimilar(q); }}
                            // [성능] 누르기 전(올림·터치 시작)에 유사문항 요청을 시작해 둔다 → 모달이 이어받음
                            onPointerEnter={() => onSimilarWarm(q)}
                            onPointerDown={() => onSimilarWarm(q)}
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
                            aria-label={`${idx+1}번 문항 삭제`} onClick={(e) => { e.stopPropagation(); onToggleCart(q); }}
                            className="p-1 hover:bg-red-50 text-slate-300 hover:text-red-500 rounded-md transition-all"
                        >
                            <Trash2 size={16} />
                        </button>
                    )}
                </div>
            </div>

            {/* Content */}
            <div className="p-3 bg-white flex-auto min-h-0 overflow-y-auto scrollbar-thin">
                {locked ? <NaesinLock onClick={onLocked} /> : q.question_images === null ? (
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
                        onRetry={retry}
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
                        <button onClick={(e) => { e.stopPropagation(); onMoveInCart(idx, -1); }} disabled={idx === 0} aria-label="위로" className="w-10 h-9 rounded-lg bg-white border border-slate-200 text-slate-600 disabled:opacity-30 flex items-center justify-center active:bg-slate-100"><ChevronUp size={16} /></button>
                        <button onClick={(e) => { e.stopPropagation(); onMoveInCart(idx, 1); }} disabled={isLast} aria-label="아래로" className="w-10 h-9 rounded-lg bg-white border border-slate-200 text-slate-600 disabled:opacity-30 flex items-center justify-center active:bg-slate-100"><ChevronDown size={16} /></button>
                    </div>
                )}
                {/* [10/7] 상세보기 버튼 제거 — 카드가 문제 전체를 보여 줘 같은 문제를 크게 띄우는 것뿐이었다(사용자) */}
                {/* [10/6] 검토 화면에서도 해설보기 — 예전엔 검색 화면에서만 보여 '해설보기가 어디 갔냐'(사용자) */}
                <div className="flex items-center gap-2 transition-opacity" data-no-drag="true">
                    <button
                        aria-label={`${idx+1}번 문항 오류 제보`} title="오류 제보"
                        className="question-action"
                        onClick={(e) => { e.stopPropagation(); onReport(q); }}
                    >
                        <AlertTriangle size={12} />
                        <span className="hidden sm:inline">오류</span>
                    </button>
                    <button
                        aria-label={`${idx+1}번 문항 해설보기`}
                        className="question-action"
                        onClick={(e) => { e.stopPropagation(); onSolution(q); }}
                    >
                        <FileText size={12} />
                        해설보기
                    </button>
                </div>
            </div>
        </div>
    );
}

export default memo(QuestionCard);
