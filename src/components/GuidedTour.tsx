"use client";
import React, { useEffect, useState, useCallback } from 'react';
import dynamic from 'next/dynamic';

// react-joyride 는 SSR 불가 → 클라이언트에서만 로드. (데스크탑 전용)
const Joyride: any = dynamic(() => import('react-joyride').then((m: any) => m.default || m), { ssr: false });

export interface TourStep {
    target: string;
    title: string;
    body: string;
    advanceOn?: 'click' | 'next';
    placement?: 'top' | 'bottom' | 'left' | 'right' | 'center' | 'auto';
}

interface Props {
    steps: TourStep[];
    run: boolean;
    onClose: () => void;
    onStepChange?: (index: number) => void; // 단계 바뀔 때(모바일 사이드바 여닫기 등)
}

/** 브랜드 톤 커스텀 말풍선 (데스크탑 joyride) */
function TourTooltip(props: any) {
    const { index, size, step, backProps, closeProps, primaryProps, skipProps, tooltipProps, isLastStep } = props;
    return (
        <div {...tooltipProps} className="rd rd-tour-card">
            <div className="rd-tour-head">
                <span className="rd-tour-step">
                    STEP {index + 1} / {size}
                </span>
                <button {...closeProps} aria-label="닫기" className="rd-tour-x">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
                </button>
            </div>
            {step.title && <h3 className="rd-tour-title">{step.title}</h3>}
            <p className="rd-tour-body">{step.content}</p>
            <div className="rd-tour-dots">
                {Array.from({ length: size }).map((_, i) => (
                    <span key={i} className={i === index ? 'is-on' : ''} />
                ))}
            </div>
            <div className="rd-tour-foot">
                <button {...skipProps} className="rd-tour-skip">그만보기</button>
                <div>
                    {index > 0 && <button {...backProps} className="rd-btn rd-btn-gray">이전</button>}
                    <button {...primaryProps} className="rd-btn rd-btn-primary">
                        {isLastStep ? '완료' : '다음'}
                    </button>
                </div>
            </div>
        </div>
    );
}

export default function GuidedTour({ steps, run, onClose, onStepChange }: Props) {
    const [index, setIndex] = useState(0);
    const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);
    const [rect, setRect] = useState<DOMRect | null>(null);

    useEffect(() => {
        if (run) { setIndex(0); onStepChange?.(0); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [run]);

    useEffect(() => {
        const onResize = () => setIsMobile(window.innerWidth < 768);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);

    // 모바일 스포트라이트: 현재 단계 타겟 위치 측정 (사이드바 열림 등 DOM 변화 반영 위해 지연·재측정)
    useEffect(() => {
        if (!(run && isMobile) || steps.length === 0) return;
        const measure = () => {
            const s = steps[Math.min(index, steps.length - 1)];
            const el = s && (document.querySelector(s.target) as HTMLElement | null);
            if (!el) { setRect(null); return; }
            try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { }
            setRect(el.getBoundingClientRect());
        };
        const t1 = setTimeout(measure, 380);
        const t2 = setTimeout(measure, 760);
        const onMove = () => {
            const s = steps[Math.min(index, steps.length - 1)];
            const el = s && (document.querySelector(s.target) as HTMLElement | null);
            if (el) setRect(el.getBoundingClientRect());
        };
        window.addEventListener('resize', onMove);
        window.addEventListener('scroll', onMove, true);
        return () => { clearTimeout(t1); clearTimeout(t2); window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true); };
    }, [run, isMobile, index, steps]);

    const go = (n: number) => { setIndex(n); onStepChange?.(n); };

    // ===== 모바일: 직접 만든 스포트라이트 + 하단 고정 카드 =====
    if (run && isMobile && steps.length > 0) {
        const i = Math.min(index, steps.length - 1);
        const step = steps[i];
        const isLast = i >= steps.length - 1;
        const pad = 8;
        // 타겟이 화면 아래쪽이면 카드를 위로 올려 가리지 않게
        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
        const cardAtTop = !!rect && (rect.top + rect.height / 2) > vh * 0.52;
        return (
            <div className="fixed inset-0 z-[10000]" role="dialog" aria-modal="true" style={{ background: 'transparent' }}>
                {rect ? (
                    <div style={{
                        position: 'fixed',
                        top: Math.max(0, rect.top - pad), left: Math.max(0, rect.left - pad),
                        width: rect.width + pad * 2, height: rect.height + pad * 2,
                        borderRadius: 14,
                        boxShadow: '0 0 0 9999px rgba(23,32,44,0.62)',
                        border: '2px solid #3AADA9',
                        pointerEvents: 'none',
                        transition: 'top .25s ease, left .25s ease, width .25s ease, height .25s ease',
                    }} />
                ) : (
                    <div className="absolute inset-0" style={{ background: 'rgba(23,32,44,0.62)' }} />
                )}
                <div className={`absolute left-0 right-0 ${cardAtTop ? 'top-0' : 'bottom-0'} p-3`} style={cardAtTop ? { paddingTop: 'max(12px, env(safe-area-inset-top))' } : { paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
                    <div className="rd rd-tour-card" style={{ margin: '0 auto', width: '100%', maxWidth: 384 }}>
                        <div className="rd-tour-head">
                            <span className="rd-tour-step">
                                STEP {i + 1} / {steps.length}
                            </span>
                            <button onClick={onClose} aria-label="닫기" className="rd-tour-x">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
                            </button>
                        </div>
                        {step.title && <h3 className="rd-tour-title">{step.title}</h3>}
                        <p className="rd-tour-body">{step.body}</p>
                        <div className="rd-tour-dots">
                            {steps.map((_, k) => (
                                <span key={k} className={k === i ? 'is-on' : ''} />
                            ))}
                        </div>
                        <div className="rd-tour-foot">
                            <button onClick={onClose} className="rd-tour-skip">그만보기</button>
                            <div>
                                {i > 0 && <button onClick={() => go(i - 1)} className="rd-btn rd-btn-gray">이전</button>}
                                <button onClick={() => (isLast ? onClose() : go(i + 1))} className="rd-btn rd-btn-primary">
                                    {isLast ? '완료' : '다음'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    // [12/22] 투어를 돌리지 않으면 아무것도 그리지 않는다 — 전에는 run=false 여도 <Joyride> 를 그려서
    //   로그인한 진입마다(데스크톱·모바일 모두) react-joyride 청크를 받았다. 투어를 켜는 순간(「화면 안내」·?tour=1) 처음 받는다.
    if (!run || steps.length === 0) return null;

    // ===== 데스크탑: react-joyride 스포트라이트 =====
    const joyrideSteps = steps.map((s) => ({
        target: s.target,
        title: s.title,
        content: s.body,
        placement: s.placement || 'auto',
        disableBeacon: true,
        spotlightClicks: false,
    } as any));

    return (
        <Joyride
            steps={joyrideSteps}
            run={run && index < steps.length}
            stepIndex={Math.min(index, Math.max(0, steps.length - 1))}
            continuous
            disableOverlayClose
            showSkipButton
            scrollToFirstStep
            spotlightPadding={8}
            tooltipComponent={TourTooltip}
            floaterProps={{ disableAnimation: false }}
            styles={{ options: { overlayColor: 'rgba(23, 32, 44, 0.55)', primaryColor: '#1B7E7A', zIndex: 10000 }, spotlight: { borderRadius: 14 } }}
            callback={(data: any) => {
                const { action, status, type } = data;
                if (status === 'finished' || status === 'skipped' || action === 'close') { onClose(); return; }
                if (type === 'step:after') {
                    if (action === 'next') go(index + 1);
                    else if (action === 'prev') go(Math.max(0, index - 1));
                }
            }}
        />
    );
}
