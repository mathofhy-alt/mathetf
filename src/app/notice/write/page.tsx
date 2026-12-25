"use client";

import Header from "@/components/Header";
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/utils/supabase/client';
import { ArrowLeft } from 'lucide-react';
import { DS_CATEGORIES, buildDs, parseDs, type DsCategory } from '@/lib/devstory';

export default function NoticeWritePage() {
    const [title, setTitle] = useState('');
    const [content, setContent] = useState('');
    const [submitting, setSubmitting] = useState(false);

    const router = useRouter();
    const supabase = createClient();

    // [10/27 대표] ?edit=<공지 id> 면 그 공지를 불러와 고친다
    const [editId, setEditId] = useState<string | null>(null);

    // [12/25 대표] Dev Story 글도 이 화면에서 쓴다(?board=devstory 또는 Dev Story 글 수정)
    const [ds, setDs] = useState(false);
    const [category, setCategory] = useState<DsCategory>('새 기능');
    const [topic, setTopic] = useState('');
    const [summary, setSummary] = useState('');
    const [linkUrl, setLinkUrl] = useState('');
    const [linkLabel, setLinkLabel] = useState('');
    const [draft, setDraft] = useState(true);
    const back = ds ? '/devstory' : '/notice';
    const name = ds ? 'Dev Story' : '공지사항';

    // 진입 가드: 관리자가 아니면 폼 작성 전에 돌려보냄 (제출 후 튕기며 입력 소실되던 것 방지)
    useEffect(() => {
        supabase.auth.getUser().then(async ({ data: { user } }) => {
            if (!user || user.email !== 'mathofhy@naver.com') {
                alert('관리자만 작성할 수 있습니다.');
                router.replace('/notice');
                return;
            }
            const qs = new URLSearchParams(window.location.search);
            if (qs.get('board') === 'devstory') setDs(true);
            const eid = qs.get('edit');
            if (eid) {
                const { data } = await supabase.from('notices').select('id, title, content').eq('id', eid).single();
                if (data) {
                    setEditId(data.id); setTitle(data.title || '');
                    const p = parseDs(data.content || '');
                    if (p) {
                        setDs(true); setContent(p.body); setCategory(p.meta.category); setTopic(p.meta.topic); setSummary(p.meta.summary);
                        setLinkUrl(p.meta.linkUrl); setLinkLabel(p.meta.linkLabel); setDraft(p.meta.draft);
                    } else setContent(data.content || '');
                }
            }
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!title.trim() || !content.trim()) return alert('제목과 내용을 입력해주세요.');

        setSubmitting(true);

        try {
            const { data: { user } } = await supabase.auth.getUser();
            if (!user || user.email !== 'mathofhy@naver.com') {
                alert('관리자만 작성할 수 있습니다.');
                router.push('/notice');
                return;
            }

            const body = ds ? buildDs({ category, topic, summary, linkUrl, linkLabel, draft }, content) : content;
            const { error } = editId
                ? await supabase.from('notices').update({ title, content: body }).eq('id', editId)
                : await supabase.from('notices').insert({ title, content: body, author_id: user.id });

            if (error) throw error;

            alert(editId ? `${name} 글을 수정했습니다.` : ds ? (draft ? '초안으로 저장했습니다. 운영자에게만 보입니다.' : 'Dev Story 글이 등록되었습니다.') : '공지사항이 등록되었습니다.');
            router.push(editId ? `${back}/${editId}` : back);
        } catch (error: any) {
            console.error(error);
            alert('등록 실패: ' + error.message);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="rd rd-x rd-bd">
            <Header />
            <section className="rd-wrap rd-x-top rd-bd-read">
                <Link href={back} className="rd-x-back"><ArrowLeft size={18} /> {name}</Link>
                <h1 className="rd-x-h1 rd-bd-form-h1">{editId ? `${name} 수정` : `${name} 등록`}</h1>

                <form onSubmit={handleSubmit} className="rd-bd-form">
                    <div className="rd-bd-field">
                        <label htmlFor="notice-title" className="rd-bd-label">제목</label>
                        <input
                            id="notice-title"
                            type="text"
                            value={title}
                            onChange={e => setTitle(e.target.value)}
                            className="rd-input"
                            placeholder="제목을 입력하세요"
                        />
                    </div>

                    {ds && <>
                        <div className="rd-bd-field">
                            <label htmlFor="ds-category" className="rd-bd-label">분류</label>
                            <select id="ds-category" className="rd-input" value={category} onChange={e => setCategory(e.target.value as DsCategory)}>
                                {DS_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>
                        </div>
                        <div className="rd-bd-field">
                            <label htmlFor="ds-topic" className="rd-bd-label">어느 기능인가요</label>
                            <input id="ds-topic" type="text" className="rd-input" value={topic} onChange={e => setTopic(e.target.value)} placeholder="예: 유형 문제집, 시험지 출제" />
                        </div>
                        <div className="rd-bd-field">
                            <label htmlFor="ds-summary" className="rd-bd-label">한 줄 요약</label>
                            <input id="ds-summary" type="text" className="rd-input" value={summary} onChange={e => setSummary(e.target.value)} placeholder="목록과 글 맨 위에 보입니다" />
                        </div>
                        <div className="rd-bd-field">
                            <label htmlFor="ds-link" className="rd-bd-label">바로 가기 (없으면 비워 두세요)</label>
                            <input id="ds-link" type="text" className="rd-input" value={linkUrl} onChange={e => setLinkUrl(e.target.value)} placeholder="주소 — 예: /booklet" />
                            <input aria-label="바로 가기 단추 글자" type="text" className="rd-input" value={linkLabel} onChange={e => setLinkLabel(e.target.value)} placeholder="단추 글자 — 예: 유형 문제집 만들기" />
                        </div>
                        <label className="rd-bd-notify"><input type="checkbox" checked={draft} onChange={e => setDraft(e.target.checked)} /><span>초안으로 두기 — 켜 두면 운영자에게만 보입니다. 끄고 저장하면 모두에게 공개됩니다.</span></label>
                    </>}

                    <div className="rd-bd-field">
                        <label htmlFor="notice-content" className="rd-bd-label">내용</label>
                        {ds && <p className="rd-bd-hint">「## 」로 시작하면 소제목, 「1. 」「2. 」로 시작하는 줄은 번호 단계, **글자**는 굵게, 그림 주소만 적은 줄은 그림으로 보입니다.</p>}
                        <textarea
                            id="notice-content"
                            value={content}
                            onChange={e => setContent(e.target.value)}
                            className="rd-input rd-bd-textarea"
                            placeholder="내용을 입력하세요"
                        />
                    </div>

                    <div className="rd-bd-actions">
                        <Link href={back} className="rd-btn rd-btn-gray">
                            취소
                        </Link>
                        <button
                            type="submit"
                            disabled={submitting}
                            className="rd-btn rd-btn-primary"
                        >
                            {submitting ? '저장 중...' : editId ? '수정하기' : '등록하기'}
                        </button>
                    </div>
                </form>
            </section>
        </div>
    );
}
