'use client';

import { useEffect, useState } from 'react';

export default function ClientReleaseGuard() {
    const [stale, setStale] = useState(false);
    useEffect(() => {
        const release = process.env.NEXT_PUBLIC_CLIENT_RELEASE || '20261108-download-v2';
        let active = true;
        const check = async () => {
            if (document.visibilityState === 'hidden') return;
            try {
                const response = await fetch('/api/client-release', { cache: 'no-store' });
                if (!response.ok) return;
                const data = await response.json();
                if (active && typeof data.release === 'string' && data.release !== release) setStale(true);
            } catch { /* A temporary offline state does not invalidate the page. */ }
        };
        void check();
        const timer = window.setInterval(check, 60_000);
        // [12/22] 탭으로 돌아오면 visibilitychange 와 focus 가 연달아 나서 같은 확인이 2번 나갔다 — 2초 안의 두 번째는 건너뛴다(복귀 즉시 확인·60초 주기는 그대로)
        let lastResume = 0;
        // [12/22] 숨길 때도 visibilitychange 가 난다 — 그때 시각을 찍으면 2초 안에 돌아온 복귀 확인을 건너뛰므로 숨김은 세지 않는다
        const resume = () => { if (document.visibilityState === 'hidden') return; if (Date.now() - lastResume < 2000) return; lastResume = Date.now(); void check(); };
        document.addEventListener('visibilitychange', resume);
        window.addEventListener('focus', resume);
        return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('focus', resume); };
    }, []);
    if (!stale) return null;
    return <div role="dialog" aria-modal="true" aria-label="사이트 업데이트 안내" style={{ position:'fixed', inset:0, zIndex:2147483647, background:'rgba(15,23,42,.9)', display:'grid', placeItems:'center', padding:24 }}>
        <div style={{ background:'white', color:'#0f172a', borderRadius:16, padding:28, maxWidth:420, lineHeight:1.7 }}>
            <h2>사이트가 업데이트되었습니다.</h2>
            <p>다운로드와 등록을 계속하시려면 새로고침해 주세요. 작성 중인 내용은 먼저 복사해 보관해 주세요.</p>
            <button autoFocus onClick={() => window.location.reload()} style={{ background:'#1d4ed8', color:'white', padding:'10px 18px', borderRadius:8 }}>새로고침</button>
        </div>
    </div>;
}
