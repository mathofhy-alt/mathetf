'use client';

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

export type QbToastType = 'success' | 'error' | 'info';
export type QbToastHandle = { show: (msg: string, type?: QbToastType) => void };

// [12/22] 토스트 문구를 페이지 상태에서 떼어 냈다 — 전에는 토스트가 뜨고 사라질 때마다(3.5초 뒤 포함) 2,700줄짜리 페이지 전체가 다시 그려졌다.
//   모양·문구·3.5초는 그대로다.
const QbToast = forwardRef<QbToastHandle>(function QbToast(_props, ref) {
    const [message, setMessage] = useState('');
    const [type, setType] = useState<QbToastType>('info');
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useImperativeHandle(ref, () => ({
        show(msg, t = 'info') {
            setMessage(msg);
            setType(t);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setMessage(''), 3500);
        },
    }), []);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
    if (!message) return null;
    return (
        <div className="rd rd-qb-toast">
            <span aria-hidden="true" className={`rd-qb-toast-dot${type === 'success' ? ' is-success' : type === 'error' ? ' is-error' : ''}`} />
            <span>{message}</span>
        </div>
    );
});

export default QbToast;
