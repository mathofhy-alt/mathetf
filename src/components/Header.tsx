"use client";

import PdfLimitModal from '@/components/PdfLimitModal';
import { paywallOn } from '@/lib/qbPassConfig';
import { STORAGE_HREF, openStorageHere } from '@/lib/storageLink';
import { bookletEnabled } from '@/lib/booklet/config';
import { storeEnabled } from '@/lib/store/config';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { createClient } from '@/utils/supabase/client';
import { User } from '@supabase/supabase-js';
import { Upload, User as UserIcon, ShoppingCart, Menu, X, LogOut, ChevronDown, Camera, Database } from 'lucide-react';
import dynamic from 'next/dynamic';

// [2026-10-05] 회원 원본 시험지 제보 — 눌렀을 때만 불러온다
const OriginalReportModal = dynamic(() => import('@/components/OriginalReportModal'), { ssr: false });
const DbRequestModal = dynamic(() => import('@/components/DbRequestModal'), { ssr: false });

import { useRouter, usePathname } from 'next/navigation';
import { useCart } from '@/components/providers/CartProvider';
import { REPORT_REWARD_LABEL } from '@/lib/report-reward';


interface HeaderProps {
    user?: User | null;
    purchasedPoints?: number;
    earnedPoints?: number;
    onUploadClick?: () => void;
    hideUploadButton?: boolean;
}

export default function Header({ user: propUser, purchasedPoints: propPurchased, earnedPoints: propEarned, onUploadClick, hideUploadButton }: HeaderProps) {
    const [user, setUser] = useState<User | null>(propUser || null);
    const [purchasedPoints, setPurchasedPoints] = useState(propPurchased || 0);
    const [earnedPoints, setEarnedPoints] = useState(propEarned || 0);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const supabase = createClient();
    const router = useRouter();
    const pathname = usePathname();
    let activePath=pathname;try{activePath=decodeURIComponent(pathname);}catch{}
    activePath=activePath.replace(/^\/mock(?=\/|$)/,'/모의고사');
    const [authNext,setAuthNext] = useState('');
    useEffect(()=>{const query=new URLSearchParams(window.location.search);if(pathname==='/question-bank')query.set('resume','1');setAuthNext(encodeURIComponent(pathname+(query.toString()?'?'+query.toString():'')));},[pathname]);

    const { cartCount } = useCart();
    const isAdmin = user?.email === 'mathofhy@naver.com';

    useEffect(()=>{if(!mobileMenuOpen)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape'){setMobileMenuOpen(false);document.querySelector<HTMLButtonElement>('[aria-controls="mobile-navigation"]')?.focus();}};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close);},[mobileMenuOpen]);
    // Close mobile menu on route change
    useEffect(() => {
        setMobileMenuOpen(false);
    }, [pathname]);

    useEffect(() => {
        if (propUser !== undefined) setUser(propUser);
    }, [propUser]);

    useEffect(() => {
        if (propPurchased !== undefined) setPurchasedPoints(propPurchased);
    }, [propPurchased]);

    useEffect(() => {
        if (propEarned !== undefined) setEarnedPoints(propEarned);
    }, [propEarned]);

    // Self-fetch if props are missing (for sub-pages)
    useEffect(() => {
        const init = async () => {
            if (propUser === undefined) {
                const { data: { user } } = await supabase.auth.getUser();
                setUser(user);
                if (user && propPurchased === undefined) {
                    fetchPoints(user.id);
                }
            } else if (propUser && propPurchased === undefined) {
                // [10/6] 예전엔 state 의 user 로 확인했는데, 공지·건의사항처럼 페이지가 user 를 null → 로그인 정보로
                //   늦게 넘기면 이 시점 state 가 아직 null 이라 포인트를 안 불러 0 으로 보였다(사용자 지적). 받은 값으로 부른다.
                fetchPoints(propUser.id);
            }
        };
        init();
    }, [propUser, propPurchased, supabase]);

    const fetchPoints = async (userId: string) => {
        const { data } = await supabase.from('profiles').select('purchased_points, earned_points').eq('id', userId).single();
        if (data) {
            setPurchasedPoints(data.purchased_points || 0);
            setEarnedPoints(data.earned_points || 0);
        }
    };

    // [2026-10-05] 원본 시험지 제보: 로그인 회원 누구나. 비로그인은 로그인 후 돌아오게.
    //   다른 화면(학교 페이지 등)에서도 window.dispatchEvent(new Event('open-original-report')) 로 열 수 있다.
    const [reportOpen, setReportOpen] = useState(false);
    const [reportSchool, setReportSchool] = useState<string | undefined>(undefined);   // 학교 페이지에서 열면 그 학교 코드
    const [reportBulk, setReportBulk] = useState(false);   // [10/13] 결제 화면 '원본으로 이용권' — 여러 회차 한꺼번에 모드로 연다
    const openReport = (code?: string, bulk?: boolean) => { if (!user) { router.push(`/login?next=${authNext}`); return; } setReportSchool(code); setReportBulk(!!bulk); setReportOpen(true); setMobileMenuOpen(false); };
    // [10/6] 개인DB 요청 — 회원이 개인DB로 만들고 싶은 자료(시중 교재 등)를 운영자에게 보낸다
    const [dbRequestOpen, setDbRequestOpen] = useState(false);
    const [accountOpen, setAccountOpen] = useState(false);
    const accountRef = React.useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!accountOpen) return;
        const onDown = (e: MouseEvent) => { if (accountRef.current && !accountRef.current.contains(e.target as Node)) setAccountOpen(false); };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAccountOpen(false); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
    }, [accountOpen]);
    useEffect(() => { setAccountOpen(false); }, [pathname]);
    const openDbRequest = () => { if (!user) { router.push(`/login?next=${authNext}`); return; } setDbRequestOpen(true); setMobileMenuOpen(false); };
    useEffect(() => { const h = (e: Event) => openReport((e as CustomEvent).detail?.code, (e as CustomEvent).detail?.bulk); window.addEventListener('open-original-report', h); return () => window.removeEventListener('open-original-report', h); });
    // [10/7] 홈 설명 칸의 '개인DB 요청하기' 버튼도 같은 창을 연다
    useEffect(() => { const h = () => openDbRequest(); window.addEventListener('open-db-request', h); return () => window.removeEventListener('open-db-request', h); });

    const handleDefaultUploadClick = () => {
        if (onUploadClick) {
            onUploadClick();
        } else {
            router.push('/');
        }
    };

    // [10/17] 홈에서 '내신기출'을 누르면 같은 홈으로 가서 아무 변화가 없었다(Clarity 헛클릭 7회/3일) → 아래 '전국 학교 기출' 목록으로 내려 준다
    const toCatalog = (e: React.MouseEvent, href: string) => {
        if (href !== '/' || pathname !== '/') return;
        const el = document.getElementById('catalog');
        if (!el) return;
        e.preventDefault();
        // 모바일 메뉴가 펼쳐진 채로 위치를 재면 메뉴가 닫히며 그 높이만큼 지나친다(390px 실측 744px) → 닫힌 뒤에 스크롤
        setMobileMenuOpen(false);
        window.setTimeout(() => {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            el.focus({ preventScroll: true });
        }, 60);
    };

    type NavChild = { href: string; label: string; badge?: string; desc?: string };
    type NavItem = { href: string; label: string; badge?: string; children?: NavChild[] };
    const navItems: NavItem[] = [
        // [12/19 대표] 학생용 유형 문제집을 내신기출 아래에(시험지 만들기 아래 세 개와 같은 모양).
        bookletEnabled() || isAdmin ? { href: '/', label: '내신기출', children: [
            { href: '/', label: '내신기출', desc: '학교별 기출 시험지 찾기' },
            { href: '/booklet', label: '우리 학교 유형 문제집', desc: '우리 학교 4년 기출을 단원·유형별 PDF로' },
        ] } : { href: '/', label: '내신기출' },
        ...(storeEnabled() || isAdmin ? [{ href: '/store', label: '서점' }] : []),
        {
            // [2026-09-08] '시험지 출제' 자식을 뺐다 — 부모와 같은 /question-bank 라 한 화면에
            //   같은 곳으로 가는 링크가 두 줄이었다(외부 감사 지적). 부모는 데스크톱·모바일 모두
            //   실제 Link 라 도달성 손실은 없다.
            // [10/7] 펼침 메뉴에 '시험지 만들기'도 넣고 한 줄 설명을 붙인다 — 아래 두 개만 메뉴처럼 보이고
            //   정작 시험지 만들기는 제목처럼 보였다(사용자). 설명이 있어 같은 곳 링크 두 줄과는 구분된다.
            href: '/question-bank', label: '시험지 만들기', children: [
                { href: '/question-bank', label: '시험지 만들기', desc: '기출 문항을 골라 한글 파일로' },
                { href: '/predict', label: '예상문제 뽑기', desc: '학교·시험 범위로 예상문제 세트' },
                { href: '/print-transform', label: '학교프린트 변형', desc: '프린트 문제와 같은 유형의 기출 찾기' },
            ]
        },
        {
            href: '/모의고사', label: '모의고사', badge: 'NEW', children: [
                { href: '/모의고사', label: '모의고사 전체', desc: '전국연합·평가원·수능·입학시험' },
                { href: '/모의고사/전국연합', label: '전국연합학력평가', desc: '고1~고3 회차별' },
                { href: '/모의고사/경찰대', label: '경찰대', desc: '입학시험 수학' },
                { href: '/모의고사/사관학교', label: '사관학교', desc: '입학시험 수학' },
            ]
        },
        { href: '/notice', label: '공지사항' },
        { href: '/suggestion', label: '건의사항' },
    ];

    return (
        <>
            <PdfLimitModal />
            <header className="site-header rd rd-header sticky top-0 z-50">
                <div className="rd-header-bar">
                    {/* Logo */}
                    <div className="flex items-center gap-6 min-w-0">
                        <Link href="/" className="flex items-center gap-2 shrink-0">
                            <Image src="/icon.svg" alt="" width={32} height={32} className="h-8 w-8 shrink-0" />
                            <span className="rd-logo-text">수학ETF</span>
                        </Link>
                        {/* Desktop Nav */}
                        <nav className="rd-nav hidden lg:flex" aria-label="주 메뉴">
                            {navItems.map(item => item.children ? (
                                <div key={item.href} className="relative group">
                                    <Link href={item.href} aria-current={(item.href==='/'?pathname==='/':activePath.startsWith(item.href))?'page':undefined} className="rd-nav-link">
                                        {item.label}
                                        
                                        <ChevronDown size={14} className="rd-nav-caret" aria-hidden="true" />
                                    </Link>
                                    {/* 드롭다운 (호버) — pt-1 로 트리거와 패널 사이 틈 없이 연결 */}
                                    <div className="absolute left-0 top-full pt-2 opacity-0 invisible translate-y-1 group-hover:opacity-100 group-hover:visible group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:visible group-focus-within:translate-y-0 transition-all duration-150 z-50">
                                        <div className="rd-dropdown">
                                            {item.children.map(c => (
                                                <Link key={c.href + c.label} href={c.href} className={`rd-dropdown-link ${c.desc ? 'has-desc' : ''}`}>
                                                    <span>{c.label}</span>
                                                    {c.desc && <small>{c.desc}</small>}
                                                </Link>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <Link key={item.href} href={item.href} onClick={e => toCatalog(e, item.href)} aria-current={(item.href==='/'?pathname==='/':activePath.startsWith(item.href))?'page':undefined} className="rd-nav-link">
                                    {item.label}
                                    
                                </Link>
                            ))}
                            {/* 사용법 안내 */}
                            <a href="/guide" className="rd-nav-link">사용법</a>
                            {isAdmin && (
                                <Link href="/admin/inventory" className="px-2 py-2 text-purple-600 hover:text-purple-700 transition-colors flex items-center gap-1">🎯 현황판</Link>
                            )}
                        </nav>
                    </div>

                    {/* Right Side */}
                    <div className="rd-header-right">
                        {/* Upload button - show only if logged in, desktop only */}
                        {/* 자료등록은 이제 사용자가 쓰지 않는다(운영자가 스크립트로 등록). 일반 계정에선
                            유튜브 '사용법' 버튼과 맞닿아 겹쳐 보이기까지 해서 관리자에게만 남긴다. */}
                        {user && isAdmin && !hideUploadButton && (
                            <button onClick={handleDefaultUploadClick} className="hidden lg:flex px-4 py-1.5 bg-brand-600 text-white rounded text-sm font-medium hover:bg-brand-700 items-center gap-2 whitespace-nowrap">
                                <Upload size={14} /> 자료등록
                            </button>
                        )}

                        {/* 원본 시험지 제보 (회원 누구나) — 운영자는 아래 자료등록을 쓴다 */}
                        {!isAdmin && (
                            <button type="button" onClick={() => openReport()} title="무료 타이핑" aria-label="무료 타이핑" className="rd-feature-btn hidden lg:inline-flex">
                                {/* 1400px 아래에선 아이콘만 — 두 버튼이 메뉴(사용법)를 덮었다(10/6 1024·1280 실측) */}
                                <Camera size={16} aria-hidden="true" /> <span className="hidden min-[1200px]:inline">무료 타이핑</span>
                            </button>
                        )}
                        {!isAdmin && (
                            <button type="button" onClick={openDbRequest} title="개인DB 요청" aria-label="개인DB 요청" className="rd-feature-btn hidden lg:inline-flex">
                                <Database size={16} aria-hidden="true" /> <span className="hidden min-[1200px]:inline">개인DB 요청</span>
                            </button>
                        )}

                        {/* Shopping Cart Icon */}
                        {user && (
                            <Link aria-label="장바구니" href="/cart" className="rd-icon-btn relative">
                                <ShoppingCart size={20} />
                                {cartCount > 0 && (
                                    <span className="rd-cart-count">
                                        {cartCount}
                                    </span>
                                )}
                            </Link>
                        )}

                        {/* Desktop: User Info or Login */}
                        {user ? (
                            /* 10/7 — 포인트·마이페이지·로그아웃을 계정 버튼 하나로 묶는다(펼침 메뉴) */
                            <div ref={accountRef} className="relative hidden lg:block">
                                <button type="button" className="rd-account-btn" aria-haspopup="menu" aria-expanded={accountOpen} onClick={() => setAccountOpen(v => !v)}>
                                    <span className="rd-account-ava" aria-hidden="true"><UserIcon size={16} /></span>
                                    <span className="hidden xl:inline">내 계정</span>
                                    <ChevronDown size={14} className="rd-nav-caret" aria-hidden="true" />
                                </button>
                                {accountOpen && (
                                    <div className="rd-dropdown rd-account-menu" role="menu">
                                        <div className="rd-account-points">
                                            <span>내 수익 포인트</span>
                                            <b>{earnedPoints.toLocaleString()} P</b>
                                        </div>
                                        <Link href="/mypage" role="menuitem" className="rd-dropdown-link" onClick={() => setAccountOpen(false)}>마이페이지</Link>
                                        {/* [11/12 대표] 만든 시험지 보관함 — 누르면 시험지 만들기에서 보관함 폴더 창이 바로 열린다(개념의힘 선생님 건의) */}
                                        <Link href={STORAGE_HREF} role="menuitem" className="rd-dropdown-link" onClick={(e) => { setAccountOpen(false); openStorageHere(e); }}>내 시험지 보관함</Link>
                                        <Link href="/cart" role="menuitem" className="rd-dropdown-link" onClick={() => setAccountOpen(false)}>장바구니</Link>
                                        {/* [10/7] 이용권 사는 곳이 늘 보이게(사용자: '이용권 사는 곳이 안 보인다') */}
                                        {paywallOn() && <Link href="/mypage?pass=1" role="menuitem" className="rd-dropdown-link" onClick={() => setAccountOpen(false)}>이용권</Link>}
                                        <div className="rd-m-divider" />
                                        <button type="button" role="menuitem" className="rd-dropdown-link rd-account-out" onClick={() => supabase.auth.signOut().then(() => window.location.reload())}>로그아웃</button>
                                    </div>
                                )}
                            </div>
                        ) : (
                            !mobileMenuOpen && !['/login', '/signup'].includes(pathname) && (
                                <div className="hidden lg:flex items-center gap-2">
                                    <Link href={`/login?next=${authNext}`} className="rd-nav-link">로그인</Link>
                                    <Link href={`/signup?next=${authNext}`} className="rd-start">무료로 시작</Link>
                                </div>
                            )
                        )}

                        {/* 비로그인 모바일: 무료 시작 버튼 상시 노출 */}
                        {!user && !mobileMenuOpen && !['login', 'signup'].some(p => pathname.includes(p)) && (
                            <Link
                                href={`/signup?next=${authNext}`}
                                className="rd-start lg:hidden"
                            >
                                무료로 시작
                            </Link>
                        )}

                        {/* Hamburger Button - Mobile Only */}
                        <button
                            className="rd-icon-btn lg:hidden"
                            onClick={() => setMobileMenuOpen(prev => !prev)}
                            aria-label={mobileMenuOpen?'메뉴 닫기':'메뉴 열기'} aria-controls="mobile-navigation" aria-expanded={mobileMenuOpen}
                        >
                            {mobileMenuOpen ? <X size={22} /> : <Menu size={22} />}
                        </button>
                    </div>
                </div>

                {/* Mobile Menu Dropdown */}
                <div id="mobile-navigation" hidden={!mobileMenuOpen} className={`mobile-navigation lg:hidden transition-all duration-300 ease-in-out ${mobileMenuOpen ? 'max-h-[calc(100dvh-60px)] overflow-y-auto opacity-100' : 'max-h-0 overflow-hidden opacity-0'}`}>
                    <div className="rd-mobile-menu">
                        {/* Nav Links */}
                        {navItems.map(item => (
                            <div key={item.href}>
                                <Link
                                    href={item.href} onClick={e => toCatalog(e, item.href)} aria-current={(item.href==='/'?pathname==='/':activePath.startsWith(item.href))?'page':undefined}
                                    className={`rd-m-link ${pathname === item.href ? 'is-on' : ''}`}
                                >
                                    {item.label}
                                    
                                </Link>
                                {item.children && (
                                    <div className="rd-m-sub">
                                        {item.children.filter(c => c.href !== item.href).map(c => (   /* 폰은 부모 줄이 이미 같은 곳 링크 */
                                            <Link
                                                key={c.href}
                                                href={c.href}
                                                className={`rd-m-link rd-m-small ${pathname === c.href ? 'is-on' : ''}`}
                                            >
                                                {c.label}
                                                
                                            </Link>
                                        ))}
                                    </div>
                                )}
                            </div>
                        ))}
                        {/* 사용법 안내 */}
                        <a href="/guide"
                            onClick={() => setMobileMenuOpen(false)}
                            className="rd-m-link">
                            사용법 가이드
                        </a>
                        {isAdmin && (
                            <Link href="/admin/inventory" className="block py-3 px-4 rounded-xl text-sm font-bold text-purple-600 hover:bg-purple-50">
                                🎯 현황판
                            </Link>
                        )}
                        {!isAdmin && (
                            <button type="button" onClick={() => openReport()} className="rd-m-link rd-m-btn">
                                <Camera size={20} /> 무료 타이핑 신청
                                <span className="rd-m-note">한글 파일 + {REPORT_REWARD_LABEL}</span>
                            </button>
                        )}
                        {!isAdmin && (
                            <button type="button" onClick={openDbRequest} className="rd-m-link rd-m-btn">
                                <Database size={20} /> 개인DB 요청
                            </button>
                        )}

                        {/* Divider */}
                        <div className="rd-m-divider" />

                        {/* User Section */}
                        {user ? (
                            <>
                                {isAdmin && !hideUploadButton && (
                                    <button
                                        onClick={() => { handleDefaultUploadClick(); setMobileMenuOpen(false); }}
                                        className="w-full py-3 px-4 bg-brand-600 text-white rounded-xl text-sm font-bold flex items-center gap-2 justify-center hover:bg-brand-700 transition-colors"
                                    >
                                        <Upload size={14} /> 자료등록
                                    </button>
                                )}
                                <Link href="/mypage" className="rd-m-link">
                                    <div className="w-8 h-8 bg-slate-100 rounded-full flex items-center justify-center">
                                        <UserIcon size={15} className="text-slate-500" />
                                    </div>
                                    <div>
                                        <div className="text-xs text-slate-400">{user.email}</div>
                                        <div className="text-sm font-bold text-slate-700">마이페이지 · {earnedPoints.toLocaleString()}P</div>
                                    </div>
                                </Link>
                                <Link href={STORAGE_HREF} className="rd-m-link" onClick={(e) => { setMobileMenuOpen(false); openStorageHere(e); }}>내 시험지 보관함</Link>
                                {paywallOn() && <Link href="/mypage?pass=1" className="rd-m-link">이용권</Link>}
                                <button onClick={()=>supabase.auth.signOut().then(()=>window.location.reload())} className="rd-m-link rd-m-btn"><LogOut size={17}/>로그아웃</button>
                            </>
                        ) : (
                            !['/login', '/signup'].includes(pathname) && (
                                <div className="rd-m-auth">
                                    <Link href={`/login?next=${authNext}`} className="rd-m-auth-btn">로그인</Link>
                                    <Link href={`/signup?next=${authNext}`} className="rd-m-auth-btn is-primary">회원가입</Link>
                                </div>
                            )
                        )}
                    </div>
                </div>
            </header>
            {dbRequestOpen && <DbRequestModal open={dbRequestOpen} onClose={() => setDbRequestOpen(false)} />}
            {reportOpen && <OriginalReportModal open={reportOpen} initialCode={reportSchool} initialBulk={reportBulk} onClose={() => setReportOpen(false)} />}
        </>
    );
}
