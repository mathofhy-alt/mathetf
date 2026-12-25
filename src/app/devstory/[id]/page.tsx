"use client";
// [12/25 대표] Dev Story 글 한 편 — 한 줄 요약 → 본문(소제목·번호 단계·화면 그림) → 바로 가기
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import { createClient } from '@/utils/supabase/client';
import Header from '@/components/Header';
import { dsTagClass } from '@/components/DevStoryBoard';
import { DS_ADMIN, DS_MARK, dsBlocks, dsDate, toDsPost, type DsPost } from '@/lib/devstory';

// **굵게** 만 지원한다
const rich = (text: string): ReactNode[] => text.split(/(\*\*[^*]+\*\*)/).map((s, i) => s.startsWith('**') && s.endsWith('**') && s.length > 4 ? <b key={i}>{s.slice(2, -2)}</b> : <span key={i}>{s}</span>);

export default function DevStoryReadPage() {
    const id = useParams()?.id as string;
    const router = useRouter();
    const supabase = useMemo(() => createClient(), []);
    const [post, setPost] = useState<DsPost | null>(null);
    const [older, setOlder] = useState<{ id: string; title: string } | null>(null);
    const [loading, setLoading] = useState(true);
    const [admin, setAdmin] = useState(false);

    useEffect(() => {
        if (!id) return;
        let alive = true;
        (async () => {
            const [{ data }, auth] = await Promise.all([
                supabase.from('notices').select('id,title,content,created_at').eq('id', id).maybeSingle(),
                supabase.auth.getUser().catch(() => null),
            ]);
            const isAdmin = auth?.data.user?.email === DS_ADMIN;
            const p = data ? toDsPost(data) : null;
            // 초안은 운영자만 본다
            const shown = p && (!p.draft || isAdmin) ? p : null;
            let prev: { id: string; title: string } | null = null;
            if (shown) {
                const { data: rows } = await supabase.from('notices').select('id,title,content,created_at').like('content', `${DS_MARK}%`).lt('created_at', shown.created_at).order('created_at', { ascending: false }).limit(5);
                const o = (rows || []).map(toDsPost).find(x => x && (isAdmin || !x.draft));
                if (o) prev = { id: o.id, title: o.title };
            }
            if (alive) { setPost(shown); setOlder(prev); setAdmin(isAdmin); setLoading(false); }
        })();
        return () => { alive = false; };
    }, [id, supabase]);

    const remove = async () => {
        if (!confirm('이 글을 삭제할까요? 되돌릴 수 없습니다.')) return;
        const { error } = await supabase.from('notices').delete().eq('id', id);
        if (error) { alert('삭제하지 못했습니다: ' + error.message); return; }
        router.push('/devstory');
    };

    const shell = (msg: string) => <div className="rd rd-x rd-bd"><Header /><p className="rd-bd-status" role="status">{msg}</p></div>;
    if (loading) return shell('불러오는 중입니다.');
    if (!post) return shell('글을 찾을 수 없습니다.');

    return <div className="rd rd-x rd-bd"><Header />
        <article className="rd-wrap rd-x-top rd-bd-read rd-ds-read">
            <Link href="/devstory" className="rd-x-back"><ArrowLeft size={18} /> Dev Story</Link>
            <div className="rd-ds-tags">
                <span className={dsTagClass(post.category)}>{post.category}</span>
                {post.topic && <span className="rd-bd-tag">{post.topic}</span>}
                {post.draft && <span className="rd-bd-tag rd-ds-draft">초안 · 운영자만 보임</span>}
            </div>
            <h1 className="rd-bd-title">{post.title}</h1>
            <p className="rd-bd-meta"><span>{dsDate(post.created_at)}</span><span>읽는 데 {post.minutes}분</span></p>
            {post.summary && <div className="rd-ds-summary">{post.summary}</div>}
            <div className="rd-ds-body">
                {dsBlocks(post.body).map((b, i) => b.t === 'h' ? <h2 key={i}>{b.text}</h2>
                    : b.t === 'img' ? <img key={i} src={b.src} alt="" loading="lazy" />
                        : b.t === 'steps' ? <ol key={i} className="rd-ds-steps" start={b.start} style={{ counterReset: `ds ${b.start - 1}` }}>{b.items.map((s, j) => <li key={j}><span>{rich(s)}</span></li>)}</ol>
                            : <p key={i}>{rich(b.text)}</p>)}
            </div>
            {post.linkUrl && <div className="rd-ds-cta">
                <div><b>지금 써 보기</b><span>읽은 그대로 바로 해 볼 수 있습니다.</span></div>
                <Link href={post.linkUrl}>{post.linkLabel || '바로 가기'}<ChevronRight size={18} aria-hidden /></Link>
            </div>}
            <div className="rd-ds-next">
                {older ? <Link href={`/devstory/${older.id}`}><ChevronLeft size={18} aria-hidden /><span>이전 글: {older.title}</span></Link> : <span />}
                <Link href="/suggestion/write"><span>의견 남기기</span><ChevronRight size={18} aria-hidden /></Link>
            </div>
            <div className="rd-bd-foot">
                <Link href="/devstory" className="rd-btn rd-btn-gray">목록으로</Link>
                {admin && <>
                    <Link href={`/notice/write?edit=${post.id}`} className="rd-btn rd-btn-tint">수정</Link>
                    <button type="button" onClick={remove} className="rd-btn rd-btn-gray">삭제</button>
                </>}
            </div>
        </article>
    </div>;
}
