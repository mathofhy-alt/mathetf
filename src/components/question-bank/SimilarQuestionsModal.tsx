
'use client';

import React, { useEffect, useRef, useState } from 'react';
import { X, Loader2, Plus, Check } from 'lucide-react';
import { DEFAULT_SIMILAR_BASIS, fetchSimilarImages, fetchSimilarMeta } from '@/lib/similarPrefetch';
import QuestionRenderer from '@/components/QuestionRenderer';

interface SimilarQuestionsModalProps {
    onClose: () => void;
    baseQuestion: any;
    cart: any[];
    onToggleCart: (question: any) => void;
    onReplace?: (oldQuestion: any, newQuestion: any) => void;
    onViewSolution?: (question: any) => void;
}

/** [12/4 대표] 탭 이름·설명 — 쌍둥이 = 재정렬 90점+(숫자·좌표만 바꾼 변형), 확장 = 그 아래(원리는 같고 설정이 바뀐 응용) */
const TABS = [
    { key: 'twin', label: '쌍둥이 문항', desc: '같은 구조, 수치만 다른 문항' },
    { key: 'ext', label: '확장 문항', desc: '같은 원리, 새로운 설정의 문항' },
] as const;
type TabKey = typeof TABS[number]['key'];

/** 카드 출처 한 줄 — 「2026 고2 1학기 중간 · 14번」 */
function sourceLine(q: any): string {
    const sem = String(q.semester || '').replace(/학기(중간|기말)/, '학기 $1');
    const head = [q.year, q.grade, sem].filter(Boolean).join(' ');
    return q.question_number ? `${head} · ${q.question_number}번` : head;
}

export default function SimilarQuestionsModal({ onClose, baseQuestion, cart, onToggleCart, onReplace, onViewSolution }: SimilarQuestionsModalProps) {
    const [questions, setQuestions] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    // 서버가 쌍둥이·확장으로 나눠 줬는지(재정렬된 문항만). 아니면 한 줄 목록.
    const [split, setSplit] = useState(false);
    const [tab, setTab] = useState<TabKey>('twin');
    const splitRef = useRef<HTMLDivElement>(null), listRef = useRef<HTMLDivElement>(null);
    const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({ twin: null, ext: null });
    // [12/4 검토] 탭을 바꾸면 목록을 맨 위부터 — 데스크톱은 목록이, 휴대폰(900px 이하)은 바깥 칸이 스크롤된다
    useEffect(() => {
        const list = listRef.current, outer = splitRef.current;
        if (list && list.scrollHeight > list.clientHeight) list.scrollTop = 0;
        if (list && outer && outer.scrollHeight > outer.clientHeight) {
            const gap = list.getBoundingClientRect().top - outer.getBoundingClientRect().top;
            if (gap < 0) outer.scrollTop += gap;
        }
    }, [tab]);
    const onTabKey = (e: React.KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
        e.preventDefault();
        const next: TabKey = e.key === 'Home' ? 'twin' : e.key === 'End' ? 'ext' : tab === 'twin' ? 'ext' : 'twin';
        setTab(next); tabRefs.current[next]?.focus();
    };
    // [유사 기준] 지금 임베딩(embedding)은 해설을 함께 담고 있어 실측 75%가 해설 = 사실상 '풀이 유사'.
    // 발문만의 임베딩(embedding_statement)을 따로 두어 사용자가 고르게 한다.
    const [basis, setBasis] = useState<'statement' | 'solution'>(DEFAULT_SIMILAR_BASIS);
    // 서버가 실제로 무엇을 썼는지 — 발문 임베딩이 없으면 풀이로 폴백한다.
    const [usedBasis, setUsedBasis] = useState<'statement' | 'solution' | null>(null);
    // [2단계 로딩 대응] 검색 직후엔 question_images 가 아직 안 와서(null) 원본이 비어 보일 수 있음
    // → 모달이 직접 이미지를 받아온다.
    const [baseImages, setBaseImages] = useState<any[] | null>(baseQuestion?.question_images ?? null);

    useEffect(() => {
        setBaseImages(baseQuestion?.question_images ?? null);
        if (baseQuestion?.id && baseQuestion.question_images == null) {
            fetch('/api/questions/images', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: [baseQuestion.id] }),
            })
                .then(r => r.json())
                .then(j => { if (j.success) setBaseImages(j.images?.[baseQuestion.id] || []); })
                .catch(() => setBaseImages([]));
        }
    }, [baseQuestion]);

    useEffect(() => {
        if (!baseQuestion?.id) return;

        const fetchSimilar = async () => {
            setLoading(true);
            setError(null);
            try {
                // [성능] meta=1: 이미지 없이 결과만 먼저 → 카드 즉시 표시, 스피너 최소화
                // [성능 2026-10-01] '유사' 버튼에 올렸을 때 시작해 둔 요청(similarPrefetch)이 있으면 그걸 이어받는다.
                const { ok, json: data } = await fetchSimilarMeta(baseQuestion.id, basis);
                if (!ok) {
                    throw new Error(data?.error || 'Failed to fetch similar questions');
                }
                if (data.success) {
                    setUsedBasis(data.basis ?? null);
                    const isSplit = data.split === true;
                    setSplit(isSplit);
                    // 처음엔 쌍둥이 탭 — 쌍둥이가 없으면 확장 탭으로 연다
                    if (isSplit) setTab((data.data || []).some((q: any) => q.band === 'twin') ? 'twin' : 'ext');
                    setQuestions(data.data);          // question_images: null → 카드는 스켈레톤으로 즉시
                    setLoading(false);
                    // 이미지는 한 번에 뒤따라 로드 (10개 ≤ API 상한 20)
                    const ids = (data.data || []).map((q: any) => q.id);
                    if (ids.length > 0) {
                        try {
                            const imgs = await fetchSimilarImages(ids).catch(() => ({} as Record<string, any[]>));
                            setQuestions(prev => prev.map(q => ({ ...q, question_images: imgs[q.id] || [] })));
                        } catch {
                            setQuestions(prev => prev.map(q => ({ ...q, question_images: q.question_images ?? [] })));
                        }
                    }
                } else {
                    throw new Error(data.error);
                }
            } catch (e: any) {
                console.error(e);
                setError(e.message);
                setLoading(false);
            }
        };

        fetchSimilar();
    }, [baseQuestion, basis]);

    const twinList = questions.filter(q => q.band === 'twin');
    const extList = questions.filter(q => q.band === 'ext');
    const shown = basis === 'statement' && split ? (tab === 'twin' ? twinList : extList) : questions;
    const counts: Record<TabKey, number> = { twin: twinList.length, ext: extList.length };

    return (
        <div role="dialog" aria-modal="true" aria-label="유사 문항 검색" className="rd rd-overlay">
            <div className="rd-modal rd-modal-flush rd-modal-xl">
                <div className="rd-sheet-handle" />
                {/* Header */}
                <div className="rd-modal-band rd-modal-head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 10px' }}>
                            <h2 className="rd-modal-title">유사 문항 검색</h2>
                            <span className="rd-tag rd-tag-ink">
                                {baseQuestion.school} {baseQuestion.exam_year}
                            </span>
                        </div>
                        <p className="rd-modal-sub">
                            {basis === 'statement'
                                ? '문제·풀이·개념을 함께 보고 숙제나 변형 연습으로 쓸 만한 문항을 고릅니다.'
                                : '풀이가 비슷한 문항을 찾습니다 — 해결 방법이 닮은 문제.'}
                        </p>
                        <div className="rd-simtab-row">
                            {basis === 'statement' ? (
                                // [12/4 대표] 쌍둥이·확장 두 탭 — 이름 아래 작은 설명. 재정렬 전 문항(split=false)은 탭 자리에 안내(같은 높이 — 화면이 흔들리지 않게).
                                !loading && !split ? (
                                    questions.length > 0
                                        ? <div className="rd-simtabs rd-simtabs-note">이 문항은 아직 쌍둥이·확장 구분 전이라 비슷한 순서대로 보여 드립니다.</div>
                                        : <span />
                                ) : (
                                    <div role="tablist" aria-label="유사 문항 종류" className="rd-simtabs" onKeyDown={onTabKey}>
                                        {TABS.map(t => (
                                            <button
                                                key={t.key}
                                                ref={el => { tabRefs.current[t.key] = el; }}
                                                type="button"
                                                role="tab"
                                                id={`simtab-${t.key}`}
                                                aria-controls="simtab-panel"
                                                aria-selected={tab === t.key}
                                                tabIndex={tab === t.key ? 0 : -1}
                                                onClick={() => setTab(t.key)}
                                                disabled={loading}
                                                className={`rd-simtab${tab === t.key ? ' is-on' : ''}`}
                                            >
                                                <span className="rd-simtab-name">
                                                    {t.label}
                                                    {!loading && <span className="rd-simtab-count">{counts[t.key]}</span>}
                                                </span>
                                                <span className="rd-simtab-desc">{t.desc}</span>
                                            </button>
                                        ))}
                                    </div>
                                )
                            ) : <span />}
                            <button
                                onClick={() => setBasis(basis === 'statement' ? 'solution' : 'statement')}
                                disabled={loading}
                                className="rd-btn rd-btn-sm rd-simtab-alt"
                            >
                                {basis === 'statement' ? '풀이 유사로 찾기' : '쌍둥이·확장 문항으로 돌아가기'}
                            </button>
                        </div>
                        {/* 발문 임베딩이 아직 없는 문항이면 서버가 풀이 기준으로 되돌린다. 조용히 속이지 않는다. */}
                        {basis === 'statement' && usedBasis === 'solution' && !loading && (
                            <p style={{ margin: '8px 0 0', fontSize: 13, fontWeight: 700, color: '#8A4B00' }}>
                                이 문항은 아직 발문 분석이 없어 풀이 유사로 찾았습니다.
                            </p>
                        )}
                    </div>
                    <button
                        onClick={onClose}
                        aria-label="닫기"
                        className="rd-modal-x"
                    >
                        <X size={22} />
                    </button>
                </div>

                {/* Body - Split View */}
                <div className="rd-similar-split" ref={splitRef}>
                    {/* Left Panel - Fixed Original Question */}
                    <div className="rd-similar-base">
                        <div style={{ padding: '16px 20px 0' }}>
                            <h3 className="rd-sec-title">원본 문제</h3>
                        </div>
                        <div data-modal-scroll className="custom-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 20px 20px' }}>
                            <div>
                                <QuestionRenderer
                                    xmlContent={baseQuestion.content_xml}
                                    externalImages={baseImages || undefined}
                                    showDownloadAction={false}
                                    className="border-none shadow-none p-0"
                                />
                            </div>
                        </div>
                    </div>

                    {/* Right Panel - Scrollable Similar Questions */}
                    <div data-modal-scroll className="rd-similar-list" ref={listRef}
                        {...(basis === 'statement' && split ? { role: 'tabpanel', id: 'simtab-panel', 'aria-labelledby': `simtab-${tab}` } : {})}>
                        {loading ? (
                            <div className="rd-empty">
                                <Loader2 size={36} className="animate-spin" style={{ color: 'var(--rd-ink)' }} />
                                <p style={{ margin: 0 }}>유사한 문제를 분석하고 있습니다...</p>
                            </div>
                        ) : error ? (
                            <div className="rd-empty">
                                <strong>오류가 발생했습니다</strong>
                                <p style={{ margin: 0, fontSize: 14 }}>{error}</p>
                            </div>
                        ) : questions.length === 0 ? (
                            <div className="rd-empty">
                                <strong>유사한 문제를 찾을 수 없습니다.</strong>
                                <p style={{ margin: 0, fontSize: 14 }}>임베딩 데이터가 생성되지 않았거나, 유사도가 낮은 경우일 수 있습니다.</p>
                            </div>
                        ) : shown.length === 0 ? (
                            <div className="rd-empty">
                                <strong>{tab === 'twin' ? '쌍둥이 문항이 없습니다.' : '확장 문항이 없습니다.'}</strong>
                                <p style={{ margin: 0, fontSize: 14 }}>{tab === 'twin' ? '확장 문항 탭에서 같은 원리의 문항을 볼 수 있습니다.' : '쌍둥이 문항 탭을 확인해 보세요.'}</p>
                            </div>
                        ) : (
                            <div className="rd-similar-grid">
                                {shown.map((q, idx) => {
                                    const inCart = !!cart.find(c => c.id === q.id);

                                    return (
                                        <div key={q.id} className="rd-similar-card">
                                            {/* Card Header for Similar Item */}
                                            <div className="rd-similar-card-head">
                                                <div style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
                                                    <span className="rd-tag">
                                                        #{idx + 1}
                                                    </span>
                                                    {q.relation === 'variant' && (
                                                        <span className="rd-tag rd-tag-ink" title="같은 회차의 변형 문항">변형</span>
                                                    )}
                                                    {/* [12/4] 유사도 % 대신 출처 한 줄 — 확장 탭에서도 96% 가 떠서 헷갈렸다 */}
                                                    <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                                        <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--rd-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                            {q.school}
                                                        </span>
                                                        {/* 좁은 카드에서 「· 14번」이 잘리지 않게 줄바꿈 허용(12/4 검토) */}
                                                        <span title={sourceLine(q)} style={{ fontSize: 12, fontWeight: 500, color: 'var(--rd-sub)', lineHeight: 1.35 }}>
                                                            {sourceLine(q)}
                                                        </span>
                                                    </span>
                                                </div>
                                                <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                                                    {onReplace && (
                                                        <button
                                                            onClick={() => onReplace(baseQuestion, q)}
                                                            className="rd-btn rd-btn-gray rd-btn-sm"
                                                        >
                                                            교체
                                                        </button>
                                                    )}
                                                    <button
                                                        onClick={() => onToggleCart(q)}
                                                        className={`rd-btn rd-btn-sm rd-btn-tint${inCart ? ' rd-btn-on' : ''}`}
                                                    >
                                                        {inCart ? (
                                                            <><Check size={15} /> 담김</>
                                                        ) : (
                                                            <><Plus size={15} /> 담기</>
                                                        )}
                                                    </button>
                                                </div>
                                            </div>

                                            {/* Question Content */}
                                            <div style={{ padding: 16, flex: 1, overflow: 'hidden', background: '#fff' }}>
                                                {q.question_images === null ? (
                                                    <div className="animate-pulse" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                                        <div style={{ height: 14, width: '75%', borderRadius: 8, background: 'var(--rd-panel)' }} />
                                                        <div style={{ height: 14, width: '100%', borderRadius: 8, background: 'var(--rd-panel)' }} />
                                                        <div style={{ height: 64, width: '100%', borderRadius: 10, background: 'var(--rd-panel)', marginTop: 4 }} />
                                                    </div>
                                                ) : (
                                                    <QuestionRenderer
                                                        xmlContent={q.content_xml}
                                                        externalImages={q.question_images}
                                                        showDownloadAction={false}
                                                        className="border-none shadow-none p-0 !text-sm"
                                                    />
                                                )}
                                            </div>

                                            {/* Card Footer - 해설보기 */}
                                            {onViewSolution && (
                                                <div style={{ padding: '10px 12px', borderTop: '1px solid var(--rd-line)', display: 'flex', justifyContent: 'flex-end' }}>
                                                    <button
                                                        onClick={() => onViewSolution(q)}
                                                        className="rd-btn rd-btn-gray rd-btn-sm"
                                                        style={{ minHeight: 36 }}
                                                    >
                                                        해설보기
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
