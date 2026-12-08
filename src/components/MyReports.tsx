'use client';

import { useEffect, useState } from 'react';
import { Calendar, MessageSquare, Camera, Coins, Download } from 'lucide-react';

/**
 * 마이페이지 '내 요청' 탭 — 내가 올린 원본 제보와 운영자 안내 (10/7, 개인DB 요청과 같은 모양).
 * 안내문은 관리자 화면(/admin/raw-uploads)에서 적는다. 데이터는 GET /api/original-report?mine=1 (본인 것만).
 */
export default function MyReports({ onOpenPurchases }: { onOpenPurchases?: () => void }) {
    const [rows, setRows] = useState<any[] | null>(null);
    const [error, setError] = useState('');
    // [10/22] 신청이 수백 건인 회원(느티 선생님 300여 건)은 목록이 늦게 그려지며 아래 칸을 한참 밀어내, 휴대폰에서 화면이 휙 바뀌는 것처럼 보였다 — 처음엔 10건만
    const [shown, setShown] = useState(10);
    // [12/9 대표] 서버가 50건씩 나눠 준다(전에는 1,000건에서 잘렸다) — 「더 보기」가 받아 둔 것을 다 쓰면 다음 묶음을 받는다
    const [total, setTotal] = useState(0);
    const [next, setNext] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const load = async (offset: number) => {
        const r = await fetch(`/api/original-report?mine=1&offset=${offset}`, { cache: 'no-store' });
        const j = await r.json(); if (!r.ok) throw new Error(j.error || '불러오지 못했습니다.');
        setRows(prev => { const have = new Set((prev || []).map(x => x.id)); return [...(prev || []), ...(j.reports || []).filter((x: any) => !have.has(x.id))]; });
        setTotal(j.total || 0); setNext(typeof j.next === 'number' ? j.next : null);
    };
    useEffect(() => { load(0).catch(e => setError(e.message || '불러오지 못했습니다.')); }, []);
    const more = async () => {
        if (busy) return;
        if (rows && shown + 20 > rows.length && next !== null) {
            setBusy(true);
            try { await load(next); } catch { setBusy(false); return; }   // 못 받으면 그대로 두고 다시 누르게
            setBusy(false);
        }
        setShown(n => n + 20);
    };
    if (error) return <div className="rd-my-empty is-error" role="alert"><p>{error}</p></div>;
    if (!rows) return <div className="rd-my-empty" role="status"><p className="rd-my-muted">불러오는 중…</p></div>;
    if (rows.length === 0) return (
        <div className="rd-my-empty">
            <span className="rd-my-empty-icon"><Camera size={28} /></span>
            <p>무료 타이핑 신청 내역이 없습니다.</p>
            <small>화면 위쪽 ‘무료 타이핑’ 버튼으로 시험지 사진을 보내면, 완성된 한글 파일을 여기에서 받을 수 있어요.</small>
        </div>
    );
    return (
        <ul className="rd-my-list rd-my-reqs">
            {rows.slice(0, shown).map(row => (
                <li key={row.id} className="rd-my-req">
                    <div className="rd-my-req-head">
                        <div className="rd-my-req-main">
                            <p className="rd-my-req-date"><Calendar size={14} />{new Date(row.created_at).toLocaleString('ko-KR')} 신청</p>
                            <p className="rd-my-title">{row.title} <small className="rd-my-muted">· 사진 {row.count}장</small></p>
                            {row.note && <p className="rd-my-req-note">내가 남긴 메모: {row.note}</p>}
                        </div>
                        {row.rejected ? <span className="rd-my-status is-no">반려</span>
                            : row.typed?.status === 'ready' ? <span className="rd-my-status is-done">타이핑 완료</span>
                            : row.reward ? <span className="rd-my-status is-done"><Coins size={13} /> 채택 +{Number(row.reward).toLocaleString()}P</span>
                            : <span className="rd-my-status is-wait">검토 중</span>}
                    </div>
                    {row.admin_reply ? (
                        <div className="rd-my-reply">
                            <p className="rd-my-reply-head">
                                <MessageSquare size={15} /> 운영자 안내
                                {row.replied_at && <span>{new Date(row.replied_at).toLocaleDateString('ko-KR')}</span>}
                            </p>
                            <p className="rd-my-reply-body">{row.admin_reply}</p>
                        </div>
                    ) : !row.reward && !row.rejected && <p className="rd-my-req-wait">운영자가 확인 중입니다. 채택되면 한글 파일과 포인트를 드려요.</p>}
                    {row.rejected && <p className="rd-my-req-wait">이 시험은 다시 신청하실 수 있어요.</p>}
                    {/* [10/8] 무료 타이핑 — 채택되면 판매용 한글 파일이 0원 구매로 들어간다 → 구매 내역에서 받기. [10/15] 기간 없음(30일 제한은 결제 자료만) */}
                    {row.typed?.status === 'ready' && <div className="rd-my-typed">
                        <p className="rd-my-reply-head"><Download size={15} /> 한글 파일이 준비됐어요</p>
                        <p className="rd-my-typed-sub">{row.typed.title} · 구매 내역에서 기간 없이 받을 수 있어요</p>
                        {onOpenPurchases && <button type="button" className="rd-btn rd-btn-primary rd-my-typed-btn" onClick={onOpenPurchases}><Download size={16} aria-hidden="true" /> 구매 내역에서 받기</button>}
                    </div>}
                    {row.typed?.status === 'working' && <p className="rd-my-req-wait">채택됐어요. 한글 파일로 타이핑하는 중이에요 — 완성되면 여기와 구매 내역에서 받을 수 있어요.</p>}
                </li>
            ))}
            {(rows.length > shown || next !== null) && <li className="rd-my-more"><button type="button" className="rd-btn rd-btn-block" disabled={busy} onClick={more}>{busy ? '불러오는 중…' : `더 보기 (${Math.max(Math.max(total, rows.length) - Math.min(shown, rows.length), 1).toLocaleString()}건 남음)`}</button></li>}
        </ul>
    );
}
