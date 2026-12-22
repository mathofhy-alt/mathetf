'use client';

import React, { useMemo, useState, useRef } from 'react';
import dynamic from 'next/dynamic';
// [12/22] katex 본체·hwp-to-latex 는 QuestionRendererHml 청크로 옮김(이 파일은 캡쳐 그림 길만). CSS(gzip 3.5KB)는 수식이 깨져 보이지 않게 여기 그대로 둔다
import 'katex/dist/katex.min.css';
import LazyImage from './QuestionLazyImage';
// [12/22] HML 본문은 cleanXml 이 있고 캡쳐가 없을 때만 그린다 — 그때 처음 청크를 받는다(받는 동안 회색 자리 표시)
// [12/22] 배포 뒤 옛 탭에서 청크를 못 받으면(404) 화면 전체가 오류로 넘어가지 않게 그 카드에만 안내 한 줄을 그린다
const HmlChunkFallback = (_props: { cleanXml: string, extractedImages: Map<string, string> }) => (
    <div className="p-4 text-center text-sm text-gray-500">문항을 불러오지 못했습니다. 새로고침해 주세요.</div>
);
const QuestionRendererHml = dynamic(() => import('./QuestionRendererHml').catch(() => ({ default: HmlChunkFallback })), {
    ssr: false,
    loading: () => <div className="h-24 w-full animate-pulse rounded bg-gray-100" />,
});
// [12/22] 기본값 [] 는 렌더마다 새 배열이라 useMemo 가 매번 깨졌다 — 모듈 상수 하나로
const EMPTY_IMAGES: any[] = [];
// [12/22] Buffer.from(base64).toString('utf-8') 대신 — Buffer 대체 코드가 브라우저 번들에 실리지 않게(URL 안전 문자·공백도 Buffer 처럼 받아 준다)
function decodeBase64Utf8(b64: string): string {
    // [12/22] 깨진 자료도 Buffer 처럼 읽을 수 있는 데까지 — 첫 '=' 에서 멈추고, 4로 나눠 1 남으면(atob 예외) 마지막 한 글자를 버린다
    let clean = b64.split('=')[0].replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
    if (clean.length % 4 === 1) clean = clean.slice(0, -1);
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
}
// html2canvas 는 다운로드(캡쳐) 시에만 동적 import → 초기 번들에서 제외 (~180KB)

interface QuestionRendererProps {
    loadError?: boolean;
    onRetry?: () => void;
    xmlContent: string;
    showDownloadAction?: boolean;
    fileName?: string;
    /** External images from DB if available */
    externalImages?: any[];
    /** Callback for deleting a manual capture image */
    onDeleteCapture?: (imageId: string, imageUrl: string) => void;
    /** Whether to show question part or solution part */
    displayMode?: 'question' | 'solution';
    /** Custom class name for the container */
    className?: string;
}

const QuestionRenderer: React.FC<QuestionRendererProps> = ({
    xmlContent,
    loadError = false,
    onRetry,
    showDownloadAction = true,
    fileName = 'question',
    externalImages: externalImagesProp,
    onDeleteCapture,
    displayMode = 'question',
    className = ''
}) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const [images, setImages] = useState<Map<string, string>>(new Map());
    // [12/22] 빈 배열·null 은 같은 상수로 — 호출처가 `x || []` 로 매번 새 배열을 넘겨도 메모가 유지된다
    const externalImages: any[] = externalImagesProp && externalImagesProp.length > 0 ? externalImagesProp : EMPTY_IMAGES;
    // [12/22] onRetry·onDeleteCapture 는 호출처가 렌더마다 새 함수를 넘긴다 — ref 로 받아 useMemo 의존에서 빼고(있고 없음만 본다) 누를 때 최신 것을 부른다
    const onRetryRef = useRef(onRetry);
    onRetryRef.current = onRetry;
    const onDeleteCaptureRef = useRef(onDeleteCapture);
    onDeleteCaptureRef.current = onDeleteCapture;
    const hasRetry = !!onRetry;
    const hasDeleteCapture = !!onDeleteCapture;

    // 1. Parse content and extract binaries
    const { cleanXml, extractedImages } = useMemo(() => {
        if (!xmlContent) return { cleanXml: '', extractedImages: new Map() };

        let xml = xmlContent;
        const imgMap = new Map<string, string>();

        // Extract Binary Metadata (Legacy Comment or New Processing Instruction)
        const stowawayMatch = xml.match(/<!-- ANTIGRAVITY_BINARIES: ([\s\S]*?) -->/);
        const piMatch = xml.match(/<\?antigravity-binaries data="([\s\S]*?)"\?>/);

        if (piMatch) {
            try {
                const decoded = decodeBase64Utf8(piMatch[1]);
                const binaries = JSON.parse(decoded);
                if (Array.isArray(binaries)) {
                    binaries.forEach((b: any) => {
                        const mime = b.type === 'jpg' ? 'jpeg' : b.type;
                        imgMap.set(b.id, `data:image/${mime};base64,${b.data}`);
                    });
                }
            } catch (e) {
                console.error("Failed to parse PI binaries", e);
            }
            xml = xml.replace(piMatch[0], '');
        } else if (stowawayMatch) {
            try {
                const binaries = JSON.parse(stowawayMatch[1]);
                if (Array.isArray(binaries)) {
                    binaries.forEach((b: any) => {
                        const mime = b.type === 'jpg' ? 'jpeg' : b.type;
                        imgMap.set(b.id, `data:image/${mime};base64,${b.data}`);
                    });
                }
            } catch (e) {
                console.error("Failed to parse Comment binaries", e);
            }
            xml = xml.replace(stowawayMatch[0], '');
        }

        // Merge with externalImages from Props (Support both Base64 and Lazy Loading via API)
        if (externalImages && externalImages.length > 0) {
            externalImages.forEach(img => {
                const binId = img.original_bin_id;
                let format = img.format || 'jpg';
                if (format === 'svg') format = 'svg+xml';

                if (binId) {
                    if (img.data && img.data !== '') {
                        if (img.data.startsWith('http')) {
                            // Support Direct URLs (Manual Captures)
                            imgMap.set(binId, img.data);
                        } else {
                            // Base64 data if available
                            imgMap.set(binId, `data:image/${format};base64,${img.data}`);
                        }
                    } else if (img.id) {
                        // LAZY LOADING: Indicate that data is available via API ID
                        // This special prefix will be handled in the render phase
                        imgMap.set(binId, `LAZY_ID:${img.id}:${format}`);
                    } else if (img.storage_path) {
                        imgMap.set(binId, img.storage_path);
                    }
                }
            });
        }

        // [FEATURE] Hide Endnotes (Answers)
        // Remove <ENDNOTE>...</ENDNOTE> blocks
        // HWPML uses <ENDNOTE> ... </ENDNOTE> or <hp:endNote> ... </hp:endNote>
        xml = xml.replace(/<(?:[a-zA-Z0-9]+:)?ENDNOTE\b[\s\S]*?<\/(?:[a-zA-Z0-9]+:)?ENDNOTE>/gi, '');

        return { cleanXml: xml, extractedImages: imgMap };
    }, [xmlContent, externalImages]);   // [12/22] externalImages 를 읽는데 의존에 없어, 그림이 늦게 오면 옛 값으로 남을 수 있었다

    // 2. Render Logic
    const renderedContent = useMemo(() => {
        // [STRATEGY] Filter Manual Captures by Display Mode
        const manualCaps = externalImages.filter((img: any) => {
            if (displayMode === 'solution') {
                return img.original_bin_id?.startsWith('MANUAL_S_') || img.original_bin_id?.startsWith('AUTO_S_');
            } else {
                // Question mode: Show MANUAL_Q_, AUTO_Q_ or legacy MANUAL_ (excluding S)
                return img.original_bin_id?.startsWith('MANUAL_Q_') || img.original_bin_id?.startsWith('AUTO_Q_') ||
                    (img.original_bin_id?.startsWith('MANUAL_') && !img.original_bin_id?.startsWith('MANUAL_S_'));
            }
        });

        if (manualCaps.length > 0) {
            return (
                <div className="flex flex-col items-center gap-6 py-2 bg-white">
                    {manualCaps.map((img, i) => {
                        const hasData = img.data && img.data !== '';
                        return (
                            <div key={i} className="w-full flex flex-col items-center relative group/img">
                                {hasData ? (
                                    <img
                                        src={img.data}
                                        alt={`${displayMode} capture`}
                                        loading="lazy"
                                        decoding="async"
                                        className={`w-full h-auto object-contain rounded-xl ${displayMode === 'solution' ? '' : 'ring-4 ring-brand-500/5'}`}
                                    />
                                ) : (
                                    <LazyImage
                                        lazyInfo={`LAZY_ID:${img.id}:${img.format || 'png'}`}
                                        alt={`${displayMode} capture`}
                                        className={`w-full h-auto object-contain rounded-xl ${displayMode === 'solution' ? '' : 'ring-4 ring-brand-500/5'}`}
                                    />
                                )}
                                {hasDeleteCapture && (
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            if (confirm(`이 ${displayMode === 'solution' ? '해설' : '문제'} 이미지를 삭제하시겠습니까?`)) {
                                                onDeleteCaptureRef.current?.(img.id, img.data);
                                            }
                                        }}
                                        className="absolute top-4 right-4 bg-red-500 text-white p-2 rounded-full opacity-0 group-hover/img:opacity-100 transition-opacity shadow-lg hover:bg-red-600 z-10"
                                        title="이미지 삭제"
                                    >
                                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                        </svg>
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
            );
        }

        // If in solution mode and no caps, show empty
        if (displayMode === 'solution') {
            return (
                <div className="py-12 bg-gray-50/50 rounded-xl border-2 border-dashed border-gray-200 flex flex-col items-center justify-center text-gray-400">
                    <span className="text-4xl mb-2">📒</span>
                    {hasDeleteCapture ? <>
                        <p className="font-bold text-sm">등록된 해설 이미지가 없습니다.</p>
                        <p className="text-xs">우측의 [해설 캡쳐] 버튼을 사용해 등록해 주세요.</p>
                    </> : <>
                        {/* [11/15] 회원에게 운영자용 안내(「해설 캡쳐 버튼으로 등록」)가 보였다 — 해설은 강사 이용권 전용(imageAccess.canSeeSolutions) */}
                        <p className="font-bold text-sm text-slate-600">해설은 강사 이용권으로 볼 수 있어요.</p>
                        <p className="text-xs mt-1">이용권이 있는데도 보이지 않으면 아직 해설이 등록되지 않은 문항입니다.</p>
                        <a href="/mypage?pass=1" className="mt-3 rounded-lg bg-[#1B7E7A] px-3 py-1.5 text-xs font-bold text-white">이용권 보기</a>
                    </>}
                </div>
            );
        }

        if (!cleanXml) return <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-5 text-center text-sm text-slate-600" data-question-unavailable="true">
            <p className="font-semibold">{loadError ? '문항 이미지를 불러오지 못했습니다.' : process.env.NEXT_PUBLIC_LOCAL_PREVIEW === '1' && process.env.NEXT_PUBLIC_REVIEW_ORIGINALS !== '1' ? '이 문항의 원본은 검토 환경에 없습니다.' : '문항 미리보기가 준비되지 않았습니다.'}</p>
            {loadError && hasRetry ? <button type="button" className="mt-3 rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold" onClick={e => { e.stopPropagation(); onRetryRef.current?.(); }}>다시 불러오기</button>
                : process.env.NEXT_PUBLIC_LOCAL_PREVIEW === '1' && process.env.NEXT_PUBLIC_REVIEW_ORIGINALS !== '1' ? <a className="mt-3 inline-block underline underline-offset-4" href="/question-bank?demo=1&origin=question-bank" onClick={e => e.stopPropagation()}>실제 기출 5문항 보기 →</a>
                : <p className="mt-2 text-xs">다른 문항을 선택해 주세요.</p>}
        </div>;

        // V28: Prioritize Whole-Question High-Fidelity Capture (Legacy/Auto)
        if (extractedImages.has('WHOLE_QUESTION_V28')) {
            const src = extractedImages.get('WHOLE_QUESTION_V28')!;
            if (src.startsWith('LAZY_ID:')) {
                return (
                    <div className="flex flex-col items-center py-2 bg-white">
                        <LazyImage
                            lazyInfo={src}
                            alt="High Fidelity Question Capture"
                            className="w-full rounded shadow-md border"
                        />
                        <div className="mt-4 w-full h-[1px] bg-gray-100" />
                    </div>
                );
            }
            return (
                <div className="flex flex-col items-center py-2 bg-white">
                    <img
                        src={src}
                        alt="High Fidelity Question Capture"
                        className="w-full rounded shadow-md border"
                    />
                    <div className="mt-4 w-full h-[1px] bg-gray-100" />
                    {/* Removed Visual Engine label */}
                </div>
            );
        }

        // [12/22] HML 본문(파싱·표·수식)은 별도 청크 — 이 길을 타는 화면(관리자·예상문제·프린트변형)에서만 받는다
        return <QuestionRendererHml cleanXml={cleanXml} extractedImages={extractedImages} />;
    }, [cleanXml, extractedImages, externalImages, hasDeleteCapture, displayMode, loadError, hasRetry]);

    const handleDownload = async () => {
        if (!containerRef.current) return;
        try {
            const html2canvas = (await import('html2canvas')).default;
            const canvas = await html2canvas(containerRef.current, {
                useCORS: true,
                scale: 2,
                backgroundColor: '#ffffff'
            } as any);
            const url = canvas.toDataURL('image/png');
            const a = document.createElement('a');
            a.href = url;
            a.download = `${fileName}.png`;
            a.click();
        } catch (e) {
            console.error("Capture failed", e);
            alert("이미지 저장 실패");
        }
    };

    return (
        <div className="relative group">
            <div
                ref={containerRef}
                className={`bg-white p-2 border rounded shadow-sm max-w-full overflow-x-auto text-2xl font-medium ${className}`}
            >
                {renderedContent}
            </div>

            {showDownloadAction && (
                <button
                    onClick={handleDownload}
                    className="absolute top-2 right-2 bg-brand-600 text-white p-1.5 rounded opacity-0 group-hover:opacity-100 transition-opacity shadow-lg z-10"
                    title="이미지로 저장"
                >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                </button>
            )}
        </div>
    );
}

// [12/22] React.memo — 화면 상태(토스트·제목 입력·창 여닫기)가 바뀔 때마다 카드 50장이 다시 돌던 것.
//   onRetry 는 호출처가 렌더마다 새 화살표 함수를 넘겨서 있고 없음만 비교한다(이 화면의 onRetry 는 문항 id 와 상태 설정 함수만 써서 옛 함수여도 동작이 같다).
//   onDeleteCapture(관리자) 등 나머지는 값 그대로 비교한다. 빈 그림 배열끼리는 같은 것으로 본다.
const sameImages = (a?: any[], b?: any[]) => a === b || (!(a && a.length) && !(b && b.length));
export default React.memo(QuestionRenderer, (a, b) =>
    a.xmlContent === b.xmlContent &&
    a.loadError === b.loadError &&
    a.showDownloadAction === b.showDownloadAction &&
    a.fileName === b.fileName &&
    a.displayMode === b.displayMode &&
    a.className === b.className &&
    a.onDeleteCapture === b.onDeleteCapture &&
    !!a.onRetry === !!b.onRetry &&
    sameImages(a.externalImages, b.externalImages));

