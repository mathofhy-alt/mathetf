"use client";
// [12/25 대표] Dev Story 목록 — 새 기능과 사용법을 개발자가 직접 적는 곳(공지사항 옆 탭)
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { User } from '@supabase/supabase-js';
import { FileText, PenLine, Sparkles, Zap, BookOpen } from 'lucide-react';
import { createClient } from '@/utils/supabase/client';
import Header from './Header';
import { DS_ADMIN, DS_CATEGORIES, DS_MARK, dsDate, toDsPost, type DsCategory, type DsPost } from '@/lib/devstory';

export const dsTagClass = (c: DsCategory) => c === '새 기능' ? 'rd-bd-tag is-accent' : c === '더 좋아졌어요' ? 'rd-bd-tag rd-ds-blue' : 'rd-bd-tag';
export const DsIcon = ({ c, size }: { c: DsCategory; size: number }) => c === '새 기능' ? <Sparkles size={size} aria-hidden /> : c === '더 좋아졌어요' ? <Zap size={size} aria-hidden /> : <BookOpen size={size} aria-hidden />;

export function BoardTabs({ current }: { current: 'notice' | 'devstory' | 'suggestion' }) {
    return <nav className="rd-bd-tabs" aria-label="게시판">
        <Link href="/notice" aria-current={current === 'notice' ? 'page' : undefined}>공지사항</Link>
        <Link href="/devstory" aria-current={current === 'devstory' ? 'page' : undefined}>Dev Story<span className="rd-ds-new">NEW</span></Link>
        <Link href="/suggestion" aria-current={current === 'suggestion' ? 'page' : undefined}>건의사항</Link>
    </nav>;
}

export default function DevStoryBoard() {
    const supabase = useMemo(() => createClient(), []);
    const [posts, setPosts] = useState<DsPost[]>([]);
    const [user, setUser] = useState<User | null>(null);
    const [filter, setFilter] = useState<'전체' | DsCategory>('전체');
    const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let alive = true; setState('loading');
        supabase.auth.getUser().then(a => { if (alive) setUser(a.data.user); }).catch(() => { if (alive) setUser(null); });
        (async () => {
            try {
                const { data, error } = await supabase.from('notices').select('id,title,content,created_at').like('content', `${DS_MARK}%`).order('created_at', { ascending: false });
                if (error) throw error;
                if (alive) { setPosts((data || []).map(toDsPost).filter((p): p is DsPost => !!p)); setState('ready'); }
            } catch { if (alive) setState('error'); }
        })();
        return () => { alive = false; };
    }, [retry, supabase]);
    const admin = user?.email === DS_ADMIN;
    // 초안은 운영자에게만 보인다
    const visible = posts.filter(p => (admin || !p.draft) && (filter === '전체' || p.category === filter));
    const [first, ...rest] = visible;
    const tags = (p: DsPost) => <>
        <span className={dsTagClass(p.category)}>{p.category}</span>
        {p.topic && <span className="rd-bd-tag">{p.topic}</span>}
        {p.draft && <span className="rd-bd-tag rd-ds-draft">초안 · 운영자만 보임</span>}
    </>;
    return <div className="rd rd-x rd-bd"><Header user={user} />
        <section className="rd-wrap rd-x-top rd-bd-top">
            <BoardTabs current="devstory" />
            <div className="rd-bd-head">
                <div className="rd-bd-head-txt">
                    <h1 className="rd-x-h1 rd-bd-h1">만들고, 고치고, 알려드립니다.</h1>
                    <p className="rd-lead">수학ETF에 새로 생긴 기능과 그 사용법을 개발자가 직접 적습니다.</p>
                </div>
                {admin && <Link className="rd-btn rd-btn-primary rd-bd-write" href="/notice/write?board=devstory"><PenLine size={18} />글 쓰기</Link>}
            </div>
        </section>
        <section className="rd-wrap rd-bd-main rd-ds-main" aria-label="Dev Story 목록">
            <div className="rd-ds-filters" role="group" aria-label="분류">
                {(['전체', ...DS_CATEGORIES] as const).map(c => <button key={c} type="button" className="rd-ds-chip" aria-pressed={filter === c} onClick={() => setFilter(c)}>{c}</button>)}
            </div>
            {state === 'loading' ? <div className="rd-bd-empty" role="status"><p>글을 불러오고 있습니다.</p></div>
                : state === 'error' ? <div className="rd-bd-empty" role="alert"><FileText size={32} aria-hidden /><h3>목록을 불러오지 못했습니다.</h3><button className="rd-btn rd-btn-gray" onClick={() => setRetry(n => n + 1)}>다시 불러오기</button></div>
                    : !first ? <div className="rd-bd-empty"><FileText size={32} aria-hidden /><h3>{filter === '전체' ? '첫 글을 준비하고 있습니다.' : `「${filter}」 글이 아직 없습니다.`}</h3><p>새 기능이 나오면 이곳에 사용법과 함께 적어 두겠습니다.</p>{filter !== '전체' && <button className="rd-btn rd-btn-gray" onClick={() => setFilter('전체')}>전체 글 보기</button>}</div>
                        : <>
                            <Link href={`/devstory/${first.id}`} className="rd-ds-feat">
                                <div className={first.image ? 'rd-ds-shot' : 'rd-ds-shot is-icon'}>{first.image ? <img src={first.image} alt="" /> : <DsIcon c={first.category} size={56} />}</div>
                                <div className="rd-ds-feat-txt">
                                    <div className="rd-ds-tags">{tags(first)}</div>
                                    <h2>{first.title}</h2>
                                    {first.summary && <p>{first.summary}</p>}
                                    <p className="rd-bd-meta"><span>{dsDate(first.created_at)}</span><span>읽는 데 {first.minutes}분</span></p>
                                </div>
                            </Link>
                            {rest.length > 0 && <ul className="rd-bd-list rd-ds-list">{rest.map(p => <li key={p.id}><Link href={`/devstory/${p.id}`} className="rd-bd-row">
                                <div className="rd-bd-row-txt">
                                    <div className="rd-ds-tags">{tags(p)}</div>
                                    <h3>{p.title}</h3>
                                    {p.summary && <p className="rd-ds-sum">{p.summary}</p>}
                                    <p className="rd-bd-meta"><span>{dsDate(p.created_at)}</span></p>
                                </div>
                                <div className={p.image ? 'rd-ds-thumb' : 'rd-ds-thumb is-icon'}>{p.image ? <img src={p.image} alt="" loading="lazy" /> : <DsIcon c={p.category} size={28} />}</div>
                            </Link></li>)}</ul>}
                        </>}
            <div className="rd-bd-links">
                <Link href="/suggestion/write" className="rd-link">의견 남기러 가기</Link>
                <Link href="/guide" className="rd-link">이용 가이드</Link>
            </div>
        </section>
    </div>;
}
