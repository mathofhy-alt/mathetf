'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Files } from 'lucide-react';
import { createClient } from '@/utils/supabase/client';
import BookletProgress, { type BookletWait } from '@/components/BookletProgress';
import { bookletShort } from '@/lib/booklet/config';

// [12/14 대표] 시험지 상세 「비슷한 기출문제 한 회분」(학생용, 1,000원).
// 이 시험의 문항마다 가장 비슷한 다른 학교 기출을 한 문제씩 골라 같은 순서로 묶은 PDF. 처음 누른 사람 때 굽고, 그 뒤로는 저장된 책으로 간다.
// skeleton: 불러오는 동안 같은 크기의 빈 카드로 자리를 잡아 둔다(카드가 늦게 붙으며 줄이 출렁이지 않게). 자료가 없으면 사라진다.
export default function SimilarCard({ examId, school, skeleton = false }: { examId: string; school: string; skeleton?: boolean }) {
  const router = useRouter();
  const [info, setInfo] = useState<{ n: number; total: number; price: number } | null>(null);
  const [wait, setWait] = useState<BookletWait | null>(null);   // 굽는 동안의 진행 표시(없으면 버튼)
  const [notice, setNotice] = useState('');
  const [loaded, setLoaded] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    fetch(`/api/booklet?exam=${encodeURIComponent(examId)}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (alive.current && d?.n > 0) setInfo(d); })
      .catch(() => {})
      .finally(() => { if (alive.current) setLoaded(true); });
    return () => { alive.current = false; };
  }, [examId]);

  if (!info) return skeleton && !loaded ? <div className="rd-get-card is-zone rd-xg-skel" aria-hidden="true" /> : null;
  const short = bookletShort(school);

  const make = async () => {
    if (wait) return;
    setNotice('');
    const { data: { session } } = await createClient().auth.getSession();
    if (!session) { router.push(`/login?next=${encodeURIComponent(`/exam/${examId}`)}`); return; }
    setWait({ phase: 'prep' });
    try {
      let res = await fetch('/api/booklet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'similar', examId }) });
      let state = await res.json();
      if (!res.ok) throw new Error(state?.error || '잠시 후 다시 시도해 주세요.');
      // 처음 만드는 시험지면 굽는 동안 기다린다(보통 1분 안쪽). 5분이 넘으면 멈추고 안내한다.
      for (let i = 0; state.status !== 'ready' && i < 200; i++) {
        if (state.status === 'error') throw new Error('문제를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
        if (!alive.current) return;
        setWait(state.status === 'pending' ? { phase: 'queue', ahead: state.ahead || 0 } : { phase: 'work', prog: state.progress });
        await new Promise(r => setTimeout(r, 1500));
        res = await fetch(`/api/booklet?id=${state.id}`);
        state = await res.json();
        if (!res.ok) throw new Error(state?.error || '잠시 후 다시 시도해 주세요.');
      }
      if (state.status !== 'ready' || !state.slug) throw new Error('만드는 데 시간이 걸리고 있습니다. 잠시 후 다시 눌러 주세요.');
      setWait({ phase: 'done' });
      await new Promise(r => setTimeout(r, 700));   // 100% 를 잠깐 보여 주고 넘어간다
      if (!alive.current) return;
      router.push(`/store/${state.slug}`);
    } catch (e: any) {
      setNotice(e?.message || '잠시 후 다시 시도해 주세요.');
      setWait(null);
    }
  };

  return <div className="rd-get-card is-zone rd-bk rd-sim">
    <p className="rd-get-kicker">이 시험 한 번 더</p>
    <h2 className="rd-get-title">비슷한 기출문제 한 회분</h2>
    <p className="rd-bk-desc">문항마다 가장 비슷한 다른 학교 기출을 한 문제씩 골랐습니다. {short} 시험과 같은 순서이고 빠른 정답과 해설이 들어 있습니다.</p>
    <p className="rd-bk-sum rd-get-price"><span>{info.n}문항 한 회분</span><b>{info.price.toLocaleString()}원</b></p>
    <span className="rd-get-sp" aria-hidden="true" />
    {notice && <p role="alert" className="rd-op-error">{notice}</p>}
    {wait ? <BookletProgress wait={wait} noun="문제를" />
      : <button type="button" onClick={make} className="rd-cart-btn"><Files size={18} aria-hidden="true" />비슷한 문제 보러 가기</button>}
    <p className="rd-get-foot">{wait ? <>다 되면 미리보기 화면으로 넘어갑니다.<br />나갔다 와도 이어집니다.</> : '다음 화면에서 미리보기를 확인하고 결제합니다.'}</p>
  </div>;
}
