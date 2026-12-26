'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { createClient } from '@/utils/supabase/client';
import { ROLE_STORAGE_KEY } from '@/components/RoleOnboardingModal';

/**
 * [12/26 대표] 시험지 상세 「받기」 영역 — 제목 바로 아래 「학생·학부모 / 강사」 스위치 + 가로 카드 한 줄.
 * 예전엔 오른쪽 열에 카드 다섯 개가 세로로 쌓여(3,200px) 무엇이 무엇인지 알기 어려웠다.
 *   학생·학부모: 무료 PDF → 문제+해설 → 비슷한 기출 한 회분 → 유형 문제집
 *   강사:       시험지 만들기 → 문제+해설 → 무료 PDF → 비슷한 기출 한 회분
 * 카드는 한 번만 그리고 순서·숨김만 바꾼다(스위치를 눌러도 다시 불러오지 않는다).
 * 폰에서는 첫 카드만 펼쳐 두고 나머지는 이름·값 한 줄로 접는다(누르면 펼침).
 */
export type ExamWho = 'student' | 'teacher';
type Key = 'make' | 'free' | 'paid' | 'similar' | 'booklet';
const WHO_KEY = 'mathetf_exam_who';
const ORDER: Record<ExamWho, Key[]> = { student: ['free', 'paid', 'similar', 'booklet'], teacher: ['make', 'paid', 'free', 'similar'] };
const ALL: Key[] = ['make', 'free', 'paid', 'similar', 'booklet'];
const NAME: Record<Key, string> = { make: '시험지 만들기', free: '문제 전체 PDF', paid: '문제+해설 원본', similar: '비슷한 기출문제 한 회분', booklet: '우리 학교 유형 문제집' };
const UNITS_SLOT_ID = 'rd-xg-units';   // ExamDetailV2 가 BookletCard 에 같은 이름을 넘긴다

const ExamWhoContext = createContext<ExamWho>('student');
export const useExamWho = () => useContext(ExamWhoContext);

const log = (title: string) => { fetch('/api/log/feature', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ feature: 'exam_who', title }), keepalive: true }).catch(() => {}); };

// 강사로 저장된 방문자에게 학생 화면이 먼저 그려졌다가 바뀌지 않게(화면 튐·잘못 누름), React 가 붙기 전에 순서·숨김·강조를 맞춘다.
// 아래 구성 요소의 계산(ORDER.teacher, 첫 카드 = make)과 같은 값을 써야 한다. 스위치가 있을 때(data-sw)만 돈다.
const EARLY = `(function(){try{var g=document.getElementById('exam-get');if(!g||!g.hasAttribute('data-sw'))return;var w=localStorage.getItem('${WHO_KEY}');if(w!=='teacher'&&w!=='student')w=localStorage.getItem('${ROLE_STORAGE_KEY}')==='teacher'?'teacher':'student';if(w!=='teacher')return;g.setAttribute('data-who','teacher');var o={make:0,paid:1,free:2,similar:3};var a=g.querySelectorAll('.rd-xg-item');for(var i=0;i<a.length;i++){var e=a[i],k=e.getAttribute('data-k'),n=o[k];e.hidden=n===undefined;e.style.order=n===undefined?9:n;e.classList[k==='make'?'add':'remove']('is-primary');}var u=document.getElementById('${UNITS_SLOT_ID}');if(u)u.hidden=true;}catch(e){}})()`;

export default function ExamGet({ free, paid, similar, booklet, make, empty }: {
    free: ReactNode; paid: ReactNode; similar: ReactNode; booklet: ReactNode;
    make: { href: string; title: string; count: number | null } | null;
    empty: boolean;
}) {
    // 학생 쪽에 보일 카드가 하나도 없으면(문항 DB 만 있는 모의고사 행 등) 스위치 없이 「시험지 만들기」만 보여 준다
    const studentHas = !!(free || paid || similar || booklet);
    const hasSwitch = !!make && studentHas;
    const [who, setWho] = useState<ExamWho>(make && !studentHas ? 'teacher' : 'student');
    const [open, setOpen] = useState<Key | null>(null);

    // 기본값: 이 화면에서 고른 적 있으면 그대로 → 가입 때 밝힌 유형 → 회원 정보의 유형 → 학생·학부모
    useEffect(() => {
        if (!hasSwitch) return;
        let alive = true;
        try {
            const saved = localStorage.getItem(WHO_KEY);
            if (saved === 'teacher' || saved === 'student') { setWho(saved); return; }
            const role = localStorage.getItem(ROLE_STORAGE_KEY);
            if (role === 'teacher') { setWho('teacher'); return; }
            if (role) return;
        } catch { }
        const supabase = createClient();
        supabase.auth.getSession().then(async ({ data }) => {
            if (!data.session?.user) return;
            const { data: profile } = await supabase.from('profiles').select('persona').eq('id', data.session.user.id).maybeSingle();
            if (!alive || profile?.persona !== 'teacher') return;
            setWho('teacher');
            try { localStorage.setItem(WHO_KEY, 'teacher'); } catch { }   // 다음 방문부터는 처음부터 강사 쪽으로 그린다
        }).catch(() => { });
        return () => { alive = false; };
    }, [hasSwitch]);

    // 로그인하고 돌아왔거나(?download=free, ?material=) 팝업에서 「문제+해설」을 눌렀으면(#paid-materials) 그 카드를 펼치고 그 자리로 간다.
    // 같은 링크를 두 번째 누르면 hashchange 가 안 나므로 누르는 것 자체도 듣는다.
    useEffect(() => {
        const showPaid = () => {
            setOpen('paid');
            window.setTimeout(() => document.getElementById('paid-materials')?.scrollIntoView({ block: 'start' }), 120);
        };
        const q = new URLSearchParams(window.location.search);
        if (q.get('download') === 'free') setOpen('free');
        if (q.get('material')) setOpen('paid');
        const byHash = () => { if (window.location.hash === '#paid-materials') showPaid(); };
        const byClick = (e: MouseEvent) => { if ((e.target as Element | null)?.closest?.('a[href$="#paid-materials"]')) showPaid(); };
        byHash();
        window.addEventListener('hashchange', byHash);
        document.addEventListener('click', byClick);
        return () => { window.removeEventListener('hashchange', byHash); document.removeEventListener('click', byClick); };
    }, []);

    const pick = (next: ExamWho) => {
        if (next === who) return;
        // 문제집·비슷한 기출을 굽는 중에는 바꾸지 않는다(진행 표시가 가려진 채 화면이 넘어가지 않게)
        if (document.querySelector('#exam-get .rd-bk-prog')) return;
        setWho(next);
        setOpen(null);
        try { localStorage.setItem(WHO_KEY, next); } catch { }
        log(next);
    };

    const nodes: Record<Key, ReactNode> = {
        make: make && <div className="rd-get-card rd-xg-make">
            <p className="rd-get-kicker">문항으로 출제</p>
            <h2 className="rd-get-title">{make.title}</h2>
            <p className="rd-bk-desc">이 시험지의 문항에서 필요한 것만 골라 새 시험지로 만듭니다.</p>
            <p className="rd-get-price"><span>출제 화면으로 이동</span><b>{make.count ? `${make.count}문항` : '문항 출제'}</b></p>
            <span className="rd-get-sp" aria-hidden="true" />
            <Link href={make.href} className="rd-btn rd-btn-primary rd-btn-block">시험지 만들기</Link>
        </div>,
        free, paid, similar, booklet,
    };
    const order = !make ? ORDER.student : !studentHas ? (['make'] as Key[]) : ORDER[who];
    const primary = order.find(k => !!nodes[k]) || order[0];

    return <ExamWhoContext.Provider value={who}>
        <section id="exam-get" className="rd-wrap rd-xg" data-who={who} data-sw={hasSwitch ? '' : undefined} aria-label="자료 받기" suppressHydrationWarning>
            {hasSwitch && <div className="rd-xg-who-row">
                <div className="rd-xg-who" role="group" aria-label="누구에게 맞는 자료를 볼지">
                    <button type="button" data-w="student" aria-pressed={who === 'student'} onClick={() => pick('student')}>학생·학부모</button>
                    <button type="button" data-w="teacher" aria-pressed={who === 'teacher'} onClick={() => pick('teacher')}>강사</button>
                </div>
                <p className="rd-xg-hint"><span data-w="student">이 시험지 파일을 받으려는 분께 맞는 자료입니다.</span><span data-w="teacher">이 시험지 문항으로 수업 자료를 만들려는 분께 맞는 자료입니다.</span></p>
            </div>}

            <div className="rd-xg-cards">
                {ALL.map(k => {
                    const at = order.indexOf(k);
                    const isOpen = open === k;
                    return <div key={k} data-k={k} className={`rd-xg-item${primary === k ? ' is-primary' : ''}${isOpen ? ' is-open' : ''}`} style={{ order: at < 0 ? 9 : at }} hidden={at < 0} suppressHydrationWarning>
                        {nodes[k]}
                        <button type="button" className="rd-xg-toggle" aria-expanded={isOpen} aria-label={`${NAME[k]} ${isOpen ? '접기' : '펼치기'}`} onClick={() => setOpen(isOpen ? null : k)}><ChevronDown size={20} aria-hidden="true" /></button>
                    </div>;
                })}
                {/* 유형 문제집의 「단원 바꾸기」가 여기에 펼쳐진다(BookletCard 가 portal 로 채운다) */}
                <div id={UNITS_SLOT_ID} className="rd-xg-units" hidden={!order.includes('booklet')} suppressHydrationWarning />
            </div>
            {empty && <p className="rd-get-card is-zone rd-get-text">현재 이용할 수 있는 파일을 확인 중입니다.</p>}

            <p className="rd-xg-note">
                <span>결제한 자료는 바로 내려받고 30일간 이용합니다. <Link href="/guide#access">이용 범위 안내</Link></span>
                {hasSwitch && <span data-w="student">문항을 골라 시험지를 만들려면 <button type="button" onClick={() => pick('teacher')}>강사용 보기</button></span>}
                {hasSwitch && booklet && <span data-w="teacher">우리 학교 유형 문제집은 <button type="button" onClick={() => pick('student')}>학생·학부모용 보기</button></span>}
            </p>
            {hasSwitch && <script dangerouslySetInnerHTML={{ __html: EARLY }} />}
        </section>
    </ExamWhoContext.Provider>;
}
