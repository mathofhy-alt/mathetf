'use client';

import { useEffect, useRef, useState } from 'react';

// [12/18 대표] 유형 문제집·비슷한 기출문제를 굽는 동안 버튼 자리에 보이는 진행 표시.
// 일꾼(tools/pdf_worker/booklet.py)이 booklet_jobs.progress 에 적은 값을 그대로 보여 준다.
//  - pct: 지금까지 끝난 만큼, hi: 지금 단계가 끝나면 닿는 값. 낱개로 세어지지 않는 단계에서는 hi 바로 앞까지 천천히 채운다(멈춘 것처럼 보이지 않게).
//  - 진행 값이 없으면(옛 일꾼) 퍼센트 없이 움직이는 막대만 보인다.
export type BookletProg = { pct: number; hi?: number; stage?: string; done?: number; total?: number };
export type BookletWait =
  | { phase: 'prep' }
  | { phase: 'queue'; ahead: number }
  | { phase: 'work'; prog?: BookletProg | null }
  | { phase: 'done' };

const STEP: Record<string, number> = { load: 1, img: 2, layout: 3, pdf: 4, pack: 4, save: 4, upload: 5 };

function stageLine(p: BookletProg) {
  const count = p.total ? ` (${Math.min(p.done || 0, p.total)}/${p.total}${p.stage === 'pack' ? '쪽' : ''})` : '';
  switch (p.stage) {
    case 'load': return '문항을 불러오는 중';
    case 'img': return `문제·해설 그림을 모으는 중${count}`;
    case 'layout': return '쪽을 짜는 중';
    case 'pdf': return 'PDF로 만드는 중';
    case 'pack': return `PDF를 다듬는 중${count}`;
    case 'save': return 'PDF를 저장하는 중';
    case 'upload': return '책 페이지를 준비하는 중';
    default: return '만드는 중';
  }
}

export default function BookletProgress({ wait, noun }: { wait: BookletWait; noun: string }) {
  const prog = wait.phase === 'work' ? wait.prog || null : null;
  const target = wait.phase === 'done' ? 100 : prog ? Math.max(0, Math.min(99, prog.pct)) : 0;
  const ceil = wait.phase === 'done' ? 100 : prog ? Math.max(target, Math.min(99, (prog.hi ?? prog.pct) - 1)) : 0;
  const [shown, setShown] = useState(0);
  const goal = useRef({ target, ceil });
  goal.current = { target, ceil };

  useEffect(() => {
    const t = setInterval(() => setShown(v => {
      const { target, ceil } = goal.current;
      if (v < target) return Math.min(target, v + Math.max(0.6, (target - v) * 0.25));   // 실제 값까지는 빠르게
      return v < ceil ? v + (ceil - v) * 0.012 : v;                                        // 그 뒤로는 단계 끝 앞까지 천천히
    }), 150);
    return () => clearInterval(t);
  }, []);

  const known = wait.phase === 'done' || !!prog;
  const pct = wait.phase === 'done' ? 100 : Math.floor(shown);
  const head = wait.phase === 'done' ? '다 됐습니다'
    : wait.phase === 'queue' ? (wait.ahead > 0 ? `앞에 ${wait.ahead}권이 있습니다` : '곧 만들기 시작합니다')
    : wait.phase === 'prep' ? `${noun} 준비하고 있습니다` : `${noun} 만들고 있습니다`;
  const line = wait.phase === 'done' ? '미리보기 화면으로 넘어갑니다'
    : wait.phase === 'queue' ? (wait.ahead > 0 ? '차례가 되면 바로 만들기 시작합니다' : '일꾼이 요청을 받는 중')
    : wait.phase === 'prep' ? '요청을 보내는 중'
    : prog ? stageLine(prog) : '1분쯤 걸립니다';
  const step = wait.phase === 'done' ? '완료' : prog?.stage && STEP[prog.stage] ? `${STEP[prog.stage]}/5 단계` : '';

  return <div className="rd-bk-prog" role="status" aria-live="polite">
    <div className="rd-bk-prog-top"><span>{head}</span>{known && <b>{pct}%</b>}</div>
    <div className={`rd-bk-prog-bar ${known ? '' : 'is-wait'}`} aria-hidden="true"><i style={known ? { width: `${pct}%` } : undefined} /></div>
    <div className="rd-bk-prog-sub"><span>{line}</span>{step && <span>{step}</span>}</div>
  </div>;
}
