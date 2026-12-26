'use client';
import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import ExamOpinions, { type ExamOpinion } from '@/components/ExamOpinions';

/**
 * [12/26 대표] 시험지 상세의 이용자 의견 — 「자료 받기 / 의견」 탭을 없애고 시험 분석 아래 접는 한 줄로 옮겼다.
 * 의견 글은 접혀 있어도 DOM 에 남긴다(검색엔진에도 보이게 — 옛 탭과 같은 방식).
 * 로그인하고 돌아오면(#question-difficulty, #opinion-form) 펼친 채로 그 자리로 간다.
 */
export default function ExamOpinionFold({ examId, questionCount, initialOpinions }: { examId: string; questionCount: number; initialOpinions: ExamOpinion[] }) {
    const [open, setOpen] = useState(false);
    const [count, setCount] = useState(initialOpinions.length);
    const [writeRequest, setWriteRequest] = useState(0);

    useEffect(() => {
        const hash = window.location.hash;
        if (hash !== '#question-difficulty' && hash !== '#opinion-form') return;
        setOpen(true);
        if (hash === '#opinion-form') setWriteRequest(1);
        window.setTimeout(() => document.getElementById('exam-opinions')?.scrollIntoView({ block: 'start' }), 50);
    }, []);

    const toggle = () => {
        // 의견이 하나도 없으면 펼치면서 바로 쓰는 칸을 연다(로그인한 회원만 열린다)
        if (!open && count === 0) setWriteRequest(r => r + 1);
        setOpen(!open);
    };

    return <section id="exam-opinions" className={`rd-xf is-op${open ? ' is-open' : ''}`} aria-label="이용자 의견">
        <button type="button" className="rd-xf-head" aria-expanded={open} aria-controls="question-difficulty" onClick={toggle}>
            <span>어려웠던 문항이 있었나요?{count > 0 && <em>의견 {count}</em>}</span>
            <b>의견 +500P</b>
            <ChevronDown size={20} aria-hidden="true" />
        </button>
        <div id="question-difficulty" className="rd-xf-body" hidden={!open}>
            <ExamOpinions examId={examId} questionCount={questionCount} initialOpinions={initialOpinions} writeRequest={writeRequest} onCount={setCount} />
        </div>
    </section>;
}
