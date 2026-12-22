'use client';

import React, { useEffect, useState, useRef } from 'react';

// [12/22] QuestionRenderer 에서 떼어 냄 — 캡쳐 길(가벼운 겉 부품)과 HML 본문 청크가 같이 쓴다. 내용은 그대로.
export default function LazyImage({ lazyInfo, alt, className, style }: { lazyInfo: string, alt?: string, className?: string, style?: React.CSSProperties }) {
    const [dataUri, setDataUri] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);
    const [inView, setInView] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    // 화면에 보일 때만 로딩 시작
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const observer = new IntersectionObserver(
            ([entry]) => { if (entry.isIntersecting) { setInView(true); observer.disconnect(); } },
            { rootMargin: '200px' }
        );
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (!inView) return;
        const [, id, format] = lazyInfo.split(':');
        (async () => {
            try {
                const res = await fetch(`/api/admin/questions/images/${id}`);
                const json = await res.json();
                if (json.success && json.data) {
                    if (json.data.startsWith('http')) {
                        setDataUri(json.data);
                    } else {
                        setDataUri(`data:image/${format === 'svg' ? 'svg+xml' : format};base64,${json.data}`);
                    }
                } else {
                    setError(true);
                }
            } catch {
                setError(true);
            } finally {
                setLoading(false);
            }
        })();
    }, [inView, lazyInfo]);

    if (!inView || loading) return <div ref={ref} className="inline-block w-full h-24 bg-gray-100 animate-pulse rounded align-middle" />;
    if (error || !dataUri) return <span ref={ref} className="text-xs text-red-400">Image load error</span>;

    return <img ref={ref as any} src={dataUri} alt={alt} className={className} style={style} />;
}
