"use client";

import { MATERIAL_COLUMNS, navigateMaterialDownload } from '@/lib/material-columns';
import Header from "@/components/Header";
import React, { useState, useEffect } from 'react';
import { createClient } from '@/utils/supabase/client';
import { User } from '@supabase/supabase-js';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FileItem } from '@/lib/data';
import { Download, FileText, ArrowLeft, Trash2, Database, Settings, MessageSquare } from 'lucide-react';
import MarketingSettings from '@/components/MarketingSettings';
import PasswordSettings from '@/components/PasswordSettings';
import WithdrawSettings from '@/components/WithdrawSettings';
import { PdfFileIcon, HwpFileIcon } from '@/components/FileIcons';
import { deletePurchase } from './actions';
import MyDbRequests from '@/components/MyDbRequests';
import MyReports from '@/components/MyReports';
import MySuggestions from '@/components/MySuggestions';
import PrintBundles from '@/components/PrintBundles';
import { STORAGE_HREF } from '@/lib/storageLink';
import PassModal, { passLine, type PassInfo } from '@/components/question-bank/PassModal';
import { paywallOn } from '@/lib/qbPassConfig';

// 무료 타이핑으로 받은 한글 파일(lib/typedGrant 가 payment_id 'typing-<제보 id>' 로 넣는다)
const isTypingGrant = (p: any) => String(p?.payment_id || '').startsWith('typing-');

export default function MyPage() {
    const [user, setUser] = useState<User | null>(null);
    const [activeTab, setActiveTab] = useState<'purchases' | 'requests' | 'settings'>('purchases');
    // ?tab=requests 로 들어오면 '내 요청' 탭을 연다(안내 링크용, 10/6)
    useEffect(() => {
        if (new URLSearchParams(window.location.search).get('tab') === 'requests') setActiveTab('requests');
    }, []);
    const [loading, setLoading] = useState(true);
    const [purchases, setPurchases] = useState<any[]>([]);
    const [earnedPoints, setEarnedPoints] = useState(0);
    // [10/7] 시험지 만들기 이용권
    const [passInfo, setPassInfo] = useState<PassInfo | null>(null);
    const [showPass, setShowPass] = useState(false);
    // [11/15] 마이페이지에서 이용권을 산 뒤 창만 닫혀 다음 할 일을 몰랐다(29,000원 결제 후 시험지 0장) — 바로 가기를 띄운다
    const [justPaid, setJustPaid] = useState(false);
    const loadPass = () => fetch('/api/qb-pass', { cache: 'no-store' }).then(r => r.json()).then(j => setPassInfo(j.loggedIn && !j.error ? j : null)).catch(() => {});
    useEffect(() => { void loadPass(); try { if (new URLSearchParams(window.location.search).get('pass') && paywallOn()) setShowPass(true); } catch { } }, []);
    const [purchaseTab, setPurchaseTab] = useState<'material' | 'db'>('material');
    const [reloadKey, setReloadKey] = useState(0);

    // Edit Modal State

    // School Data State

    const router = useRouter();
    const supabase = createClient();

    useEffect(() => {
        const init = async () => {
            const { data: { user } } = await supabase.auth.getUser();
            if (!user) {
                router.push('/login');
                return;
            }
            setUser(user);

            // [10/21 Clarity] 마이페이지 '로딩중' 동안의 반응 없는 클릭 — 포인트·옛 구매·새 구매를 하나씩 기다리던 것을 한 번에
            const [{ data: profile }, { data: purchaseDataOld }, { data: allPurchasesNew }, { data: hiddenPurchases }] = await Promise.all([
                supabase.from('profiles').select('earned_points').eq('id', user.id).single(),
                // Fetch Purchases (Old Point System)
                supabase
                    .from('purchases')
                    .select(`
                    *,
                    exam:exam_materials(${MATERIAL_COLUMNS})
                `)
                    .eq('user_id', user.id)
                    .order('created_at', { ascending: false }),
                // Fetch New Cart Purchases
                supabase
                    .from('purchased_items')
                    .select('*')
                    .eq('user_id', user.id)
                    .not('item_type', 'in', '(QB_PASS,QB_ONCE,QB_EXAM,QB_SHEET)')   // 이용권은 위 '시험지 만들기' 칸에 따로(10/7) — 목록에서 지우면 기간이 사라진다
                    .order('created_at', { ascending: false }),
                supabase.from('purchase_list_hides').select('purchase_id').eq('user_id', user.id),
            ]);
            const hiddenIds = new Set((hiddenPurchases || []).map((p: any) => p.purchase_id));
            const purchaseDataNew = (allPurchasesNew || []).filter((p: any) => !hiddenIds.has(p.id));
            if (profile) {
                setEarnedPoints(profile.earned_points || 0);
            }

            let finalPurchases = (purchaseDataOld || []).filter((p: any) => !hiddenIds.has(p.id));
            
            if (purchaseDataNew && purchaseDataNew.length > 0) {
                const itemIds = purchaseDataNew.map((p: any) => p.item_id);
                // uuid 변환 불가 에러를 피하기 위해 itemIds 중 uuid 형식만 필터링
                const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                const validUuids = itemIds.filter((id: string) => uuidRegex.test(id));
                
                let exams: any[] = [];
                if (validUuids.length > 0) {
                    const { data } = await supabase.from('exam_materials').select(MATERIAL_COLUMNS).in('id', validUuids);
                    if (data) exams = data;
                }
                
                const examMap: Record<string, any> = {};
                exams.forEach((e: any) => examMap[e.id] = e);

                const newMappedPurchases = purchaseDataNew.map((p: any) => ({
                    id: p.id,
                    user_id: p.user_id,
                    created_at: p.created_at,
                    payment_id: p.payment_id,   // [10/15] 무료 타이핑(typing-) 판별 — 기간 제한 없음
                    item_type: p.item_type,
                    price: p.price_paid,
                    exam_id: p.item_id,
                    exam: examMap[p.item_id] || {
                        id: p.item_id,
                        title: p.title,
                        // [11/17] 서점 책은 PDF 로 받는 책 — 자료 탭에 두고 기간 없이 받는다(개인DB 책이면 받기 경로가 안내)
                        file_type: p.item_type === 'STORE_BOOK' ? 'PDF' : p.item_type.includes('MOCK_EXAM') ? 'PDF' : p.item_type.includes('HWP') ? 'HWP' : 'DB',
                        content_type: p.item_type === 'STORE_BOOK' ? '책' : p.item_type.includes('MOCK_EXAM') ? '문제' : p.item_type.includes('HWP') ? '자료' : '개인DB',
                        school: p.item_type === 'STORE_BOOK' ? (String(p.title || '').includes('유형 문제집') ? '서점 · 학교별 유형 문제집' : String(p.title || '').includes('비슷한 기출문제') ? '서점 · 비슷한 기출문제' : '서점 · 변형 문제집') : '자료',
                        exam_year: new Date().getFullYear(),
                        grade: '-',
                        semester: '-',
                        exam_type: '-'
                    }
                }));

                finalPurchases = [...finalPurchases, ...newMappedPurchases].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
            }

            setPurchases(finalPurchases);

            // [10/6] '내 자료 관리'(예전 판매자 화면) 제거 — 회원은 자료를 올려 팔지 않는다(원본 제보만).


            setLoading(false);
        };

        // [10/21] 학교 목록 전체(2,408행, 세 번 왕복)를 매번 읽던 fetchSchoolData 삭제 — 없앤 '내 자료 관리' 화면의 남은 코드, 화면에서 안 쓴다
        init();
    }, [router, supabase, reloadKey]);   // reloadKey: 무료 타이핑 파일이 막 들어왔을 때 구매 내역을 다시 읽는다(10/8)

    const handleDownload = (purchase: any) => {
        if (purchase.item_type === 'STORE_BOOK') { window.location.href = `/api/store/download?book=${purchase.exam_id}`; return; }
        navigateMaterialDownload(purchase.exam_id || purchase.exam?.id);
    };

    const handleDeletePurchase = async (purchaseId: string) => {
        if (!confirm('구매 목록에서 이 내역을 숨기시겠습니까?')) return;

        try {
            const result = await deletePurchase(purchaseId);

            if (!result.success) {
                alert(result.message || '숨기기 실패');
                return;
            }

            alert('구매 목록에서 숨겼습니다.');
            // Refresh List locally
            setPurchases(prev => prev.filter(p => p.id !== purchaseId));

        } catch (error) {
            console.error('Purchase delete error:', error);
            alert('내역을 숨기는 중 오류가 발생했습니다.');
        }
    };




    if (loading) return (
        <div className="rd rd-x rd-my">
            <Header />
            <p className="rd-my-loading" role="status">로딩중...</p>
        </div>
    );

    const adminDownload = user?.email === 'mathofhy@naver.com';
    const isDbPurchase = (p: any) => p.exam?.file_type === 'DB' || p.exam?.content_type === '개인DB';
    const materialCount = purchases.filter(p => !isDbPurchase(p)).length;
    const dbCount = purchases.filter(p => isDbPurchase(p)).length;
    const shownPurchases = purchases.filter(p => (purchaseTab === 'db' ? isDbPurchase(p) : !isDbPurchase(p)));

    return (
        <div className="rd rd-x rd-my">
            <Header />
            <section className="rd-wrap rd-x-top rd-my-top">
                <Link href="/" className="rd-x-back" aria-label="홈으로"><ArrowLeft size={18} /> 홈</Link>
                <div className="rd-my-head">
                    <h1 className="rd-x-h1 rd-my-h1">나의 수학 서재.</h1>
                    {user && passInfo && !(passInfo.unlimited && !passInfo.passUntil) && (
                        <div className="rd-my-points rd-my-pass">
                            <span>이용권</span>
                            <b>{passLine(passInfo)}</b>
                            <button type="button" className="rd-btn rd-btn-primary" onClick={() => setShowPass(true)}>{passInfo.passUntil ? '기간 늘리기' : '이용권 보기'}</button>
                            {(passInfo.passUntil || passInfo.examUntil || passInfo.sheetLeft > 0) && <a href="/question-bank" className="rd-btn rd-btn-primary">시험지 만들기</a>}
                        </div>
                    )}
                    {justPaid && (
                        <div className="rd-my-points rd-my-pass" role="status">
                            <span>결제 완료</span>
                            <b>이용권이 적용됐어요. 이제 문항을 골라 시험지를 만들어 보세요.</b>
                            <a href="/question-bank" className="rd-btn rd-btn-primary">시험지 만들기 시작</a>
                        </div>
                    )}
                    {user && (
                        /* [11/12 대표] 만든 시험지는 시험지 만들기 화면의 보관함에 있다 — 마이페이지에서 바로 그 폴더 창으로 */
                        <div className="rd-my-points">
                            <span>내가 만든 시험지</span>
                            <a href={STORAGE_HREF} className="rd-btn rd-btn-primary">내 시험지 보관함</a>
                        </div>
                    )}
                    {user && (
                        <div className="rd-my-points">
                            <span>결제에 사용 가능한 포인트</span>
                            <b>{earnedPoints.toLocaleString()} P</b>
                        </div>
                    )}
                </div>
            </section>

            {showPass && user && <PassModal user={user} info={passInfo} from="mypage" onClose={() => setShowPass(false)} onPaid={() => { setShowPass(false); setJustPaid(true); void loadPass(); }} />}
            <main className="rd-wrap rd-my-main">
                <div className="rd-seg rd-my-tabs" role="group" aria-label="마이페이지 메뉴">
                    <button type="button" aria-pressed={activeTab === 'purchases'} onClick={() => setActiveTab('purchases')}>
                        <FileText size={16} aria-hidden /> 구매 내역
                    </button>
                    <button type="button" aria-pressed={activeTab === 'requests'} onClick={() => setActiveTab('requests')}>
                        <MessageSquare size={16} aria-hidden /> 내 요청
                    </button>
                    {/* [수신설정] 2026-09-05 배포한 마케팅 동의문이 "마이페이지 > 설정에서" 끄라고
                        안내하는데 그 화면이 없었다. 법이 요구하는 '수신 거부 방법'이기도 하다. */}
                    <button type="button" aria-pressed={activeTab === 'settings'} onClick={() => setActiveTab('settings')}>
                        <Settings size={16} aria-hidden /> 설정
                    </button>
                </div>

                <div className="rd-my-panel">
                    {/* [10/7] 내 요청 = 원본 제보 + 개인DB 요청 — 둘 다 운영자 안내가 붙는다 */}
                    {activeTab === 'requests' && <div className="rd-my-stack">
                        {/* [10/22] 개인DB 요청(대개 몇 건)을 위로 — 아래에 두면 무료 타이핑 목록이 늦게 그려지며 밀어내 휴대폰에서 읽기 어려웠다(느티 선생님 문의) */}
                        <section className="rd-my-reqsec" aria-labelledby="my-dbreq-h"><h2 id="my-dbreq-h" className="rd-my-sec-title">개인DB 요청</h2><MyDbRequests /></section>
                        <section className="rd-my-reqsec" aria-labelledby="my-reports-h"><h2 id="my-reports-h" className="rd-my-sec-title">무료 타이핑</h2><MyReports onOpenPurchases={() => { setReloadKey(k => k + 1); setActiveTab('purchases'); setPurchaseTab('material'); window.scrollTo({ top: 0, behavior: 'smooth' }); }} /></section>
                        <section className="rd-my-reqsec" aria-labelledby="my-sugg-h"><h2 id="my-sugg-h" className="rd-my-sec-title">건의·의견</h2><MySuggestions /></section>
                    </div>}

                    {activeTab === 'settings' && (
                        <div className="rd-my-stack">
                            <MarketingSettings />
                            <PasswordSettings />
                            <WithdrawSettings />
                        </div>
                    )}

                    {activeTab === 'purchases' && (
                        <div className="rd-my-stack">
                            <PrintBundles />
                            {/* Sub-tabs for Purchases */}
                            <div className="rd-seg rd-seg-inline rd-my-sub" role="group" aria-label="구매 내역 종류">
                                <button type="button" aria-pressed={purchaseTab === 'material'} onClick={() => setPurchaseTab('material')}>
                                    문항 자료 <b>{materialCount}</b>
                                </button>
                                <button type="button" aria-pressed={purchaseTab === 'db'} onClick={() => setPurchaseTab('db')}>
                                    개인DB 소스 <b>{dbCount}</b>
                                </button>
                            </div>

                            {shownPurchases.length === 0 ? (
                                <div className="rd-my-empty">
                                    <span className="rd-my-empty-icon">
                                        {purchaseTab === 'db' ? <Database size={28} /> : <FileText size={28} />}
                                    </span>
                                    <p>{purchaseTab === 'db' ? '구매한 개인DB 자료가 없습니다.' : '구매한 문항 자료가 없습니다.'}</p>
                                    <a href="/#catalog" className="rd-btn rd-btn-primary">출제자료 살펴보기</a>
                                </div>
                            ) : (
                                <ul className="rd-my-list">
                                    {shownPurchases.map(p => {
                                        const file = p.exam;
                                        if (!file) return null;
                                        const isDb = file.file_type === 'DB' || file.content_type === '개인DB';
                                        // [10/21 Clarity] 줄(학교·제목·아이콘)을 누르는 반응 없는 클릭이 가장 많았다 — 줄 전체를 누르면 받기(만료·개인DB 제외)
                                        const rowDownload = !isDb && (p.item_type === 'STORE_BOOK' || adminDownload || isTypingGrant(p) || Math.floor((Date.now() - new Date(p.created_at).getTime()) / 86400000) < 30);
                                        return (
                                            <li key={p.id} className={`rd-my-item${rowDownload ? ' is-clickable' : ''}`}
                                                {...(rowDownload ? { role: 'button', tabIndex: 0, title: '눌러서 받기',
                                                    onClick: (e: React.MouseEvent) => { if ((e.target as HTMLElement).closest('button, a')) return; handleDownload(p); },
                                                    onKeyDown: (e: React.KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); handleDownload(p); } } } : {})}>
                                                <span className={`rd-my-ficon${isDb ? ' is-db' : ''}`}>
                                                    {file.file_type === 'PDF' ? <PdfFileIcon size={26} /> : (file.file_type === 'DB' ? <Database size={22} /> : <HwpFileIcon size={26} />)}
                                                </span>
                                                <div className="rd-my-info">
                                                    <p className="rd-my-meta">
                                                        <span className="rd-my-school">{file.school}</span>
                                                        {p.item_type !== 'STORE_BOOK' && <span>{file.exam_year}년 {file.grade}학년 {file.semester}학기 {file.exam_type}</span>}
                                                    </p>
                                                    <p className="rd-my-title">{file.title}</p>
                                                    <p className="rd-my-facts">
                                                        <span>구매일: {new Date(p.created_at).toLocaleDateString()}</span>
                                                        {file.subject && <span>{file.subject}</span>}
                                                        <span>{p.item_type === 'STORE_BOOK' ? `${p.price?.toLocaleString()}원 · 포인트 포함` : `-${p.price?.toLocaleString()}P`}</span>
                                                    </p>
                                                </div>
                                                <div className="rd-my-actions">
                                                    {p.item_type === 'STORE_BOOK' ? (
                                                        <div className="rd-my-act">
                                                            <a href={`/api/store/download?book=${p.exam_id}`} className="rd-btn rd-my-dl"><Download size={18} /> PDF 받기</a>
                                                            <span className="rd-my-act-note">구매한 책 · 기간 없음</span>
                                                        </div>
                                                    ) : isDb ? (
                                                        <div className="rd-my-act">
                                                            <span className="rd-my-dbtag"><Database size={14} /> DB 소스용</span>
                                                            <Link href="/question-bank" className="rd-my-act-note rd-my-act-link">
                                                                시험지 만들기에서 문항 추출
                                                            </Link>
                                                        </div>
                                                    ) : (
                                                        (() => {
                                                            const typing = isTypingGrant(p);
                                                            const purchaseDate = new Date(p.created_at);
                                                            const now = new Date();
                                                            const diffTime = now.getTime() - purchaseDate.getTime();
                                                            const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
                                                            const daysLeft = Math.max(0, 30 - diffDays);
                                                            const isExpired = !adminDownload && !typing && daysLeft === 0;

                                                            return (
                                                                <div className="rd-my-act">
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleDownload(p)}
                                                                        disabled={isExpired}
                                                                        className="rd-btn rd-my-dl"
                                                                    >
                                                                        <Download size={18} /> 다운로드
                                                                    </button>
                                                                    {typing ? (
                                                                        <span className="rd-my-act-note">무료 타이핑 · 기간 없음</span>
                                                                    ) : isExpired ? (
                                                                        <span className="rd-my-act-note is-bad">다운로드 기간 만료</span>
                                                                    ) : (
                                                                        <span className="rd-my-act-note">{daysLeft}일 남음</span>
                                                                    )}
                                                                </div>
                                                            );
                                                        })()
                                                    )}
                                                    {p.item_type !== 'STORE_BOOK' && <button
                                                        type="button"
                                                        onClick={() => handleDeletePurchase(p.id)}
                                                        className="rd-my-del"
                                                        title="구매 내역 숨기기"
                                                        aria-label="구매 내역 숨기기"
                                                    >
                                                        <Trash2 size={18} />
                                                    </button>}
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
}
