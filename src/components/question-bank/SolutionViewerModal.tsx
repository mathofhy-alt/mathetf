
'use client';

import React, { useEffect, useState } from 'react';
import { X, Loader2, AlertTriangle } from 'lucide-react';
import QuestionRenderer from '@/components/QuestionRenderer';

interface SolutionViewerModalProps {
    onClose: () => void;
    question: any;
    /** [10/16] 해설을 보다가 틀린 곳을 찾으면 바로 제보 */
    onReport?: () => void;
}

// [12/22] 해설 그림 짧은 기억(문항 id → 받은 시각·그림). 화면을 새로 열면 비워진다.
const RECENT_MS = 5 * 60 * 1000, RECENT_MAX = 40;
const recent = new Map<string, { at: number; images: any[] }>();

export default function SolutionViewerModal({ onClose, question, onReport }: SolutionViewerModalProps) {
    // [2026-10-02] 해설 캡쳐는 로그인한 사람에게만 내려온다(lib/questions/imageAccess).
    // 비로그인 때 담아 둔 문항은 해설 없이 보관돼 있을 수 있으니, 열 때마다 이 문항 이미지를 새로 받는다.
    const [images, setImages] = useState<any[] | null>(null);
    useEffect(() => {
        if (!question?.id) return;
        let alive = true;
        // [12/22] 방금(5분 안) 서버에서 받은 해설 그림이 있으면 다시 요청하지 않는다 — 같은 문항 해설을 닫았다 다시 열 때마다 왕복하던 것.
        //   카드에 실려 온 그림(question.question_images)은 쓰지 않고, 처음 열 때는 지금처럼 서버에 묻는다(해설 권한은 서버가 판단).
        const hit = recent.get(question.id);
        if (hit && Date.now() - hit.at < RECENT_MS) { setImages(hit.images); return; }
        setImages(null);
        fetch('/api/questions/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [question.id] }) })
            .then(r => r.json())
            .then(j => {
                const got: any[] | null = j?.success ? (j.images?.[question.id] || []) : null;
                // 해설 캡쳐가 들어 있는 성공 응답만 기억한다 — 「해설 없음」은 이용권을 방금 산 회원이 다시 열 때 새로 받아야 한다
                if (got && got.some(i => /^(MANUAL|AUTO)_S_/.test(String(i?.original_bin_id || '')))) {
                    recent.set(question.id, { at: Date.now(), images: got });
                    if (recent.size > RECENT_MAX) recent.delete(recent.keys().next().value as string);
                }
                if (alive) setImages(got ?? (question.question_images || []));
            })
            .catch(() => { if (alive) setImages(question.question_images || []); });
        return () => { alive = false; };
    }, [question]);

    if (!question) return null;

    return (
        <div role="dialog" aria-modal="true" aria-label="문항 해설" className="rd rd-overlay" onWheel={(e) => e.stopPropagation()} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
            {/* [10/7] 문항 상세보기 창과 같은 너비(720)·같은 모양 */}
            <div className="rd-modal rd-modal-flush" style={{ maxWidth: 720 }}>
                <div className="rd-sheet-handle" />
                {/* Header */}
                <div className="rd-modal-band rd-modal-head">
                    <div style={{ minWidth: 0 }}>
                        <h2 className="rd-modal-title">해설 보기</h2>
                        <p className="rd-modal-sub">
                            {question.school} {question.year||question.exam_year} #{question.question_number || '?'}
                        </p>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                        {onReport && <button type="button" onClick={onReport} className="question-action" aria-label="이 문항 오류 제보">
                            <AlertTriangle size={12} /> 오류 제보
                        </button>}
                        <button
                            aria-label="해설 닫기" onClick={onClose}
                            className="rd-modal-x"
                        >
                            <X size={20} />
                        </button>
                    </div>
                </div>

                {/* Body */}
                <div data-modal-scroll style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '0 20px 20px' }}>
                    <div className="rd-qview">
                        {images === null ? (
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '40px 0', fontSize: 15, color: 'var(--rd-sub)' }}><Loader2 size={18} className="animate-spin" />해설을 불러오는 중</div>
                        ) : (
                            <QuestionRenderer
                                xmlContent=""
                                externalImages={images}
                                displayMode="solution"
                                showDownloadAction={false}
                                className="border-none shadow-none p-0"
                            />
                        )}
                    </div>
                </div>
            </div>
        </div>
    );

}

