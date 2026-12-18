'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BookOpen } from 'lucide-react';
import { createClient } from '@/utils/supabase/client';
import BookletProgress, { type BookletWait } from '@/components/BookletProgress';
import { BOOKLET_MIN_QUESTIONS, BOOKLET_PRICE_PER_QUESTION, bookletShort, bookletUnitLabel } from '@/lib/booklet/config';

type Unit = { unit: string; n: number; low: number; high: number };

// [12/14 대표] 시험지 상세 「우리 학교 유형 문제집」(학생용). 이 학교가 최근 4개년에 낸 문제를 단원·유형별로 묶은 PDF.
// 단원을 고르면 그 구성으로 책을 굽고(처음 한 번, 1분 안쪽) 서점 책 화면으로 넘어가 결제한다. 같은 구성은 다음부터 바로 넘어간다.
// brief: 결제 결과 팝업용 — 이 시험의 단원만 먼저 보이고 나머지는 「다른 단원도 고르기」로 편다.
export default function BookletCard({ examId, school, grade, examUnits, brief = false }: { examId: string; school: string; grade: string | number; examUnits: string[]; brief?: boolean }) {
  const router = useRouter();
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [wait, setWait] = useState<BookletWait | null>(null);   // 굽는 동안의 진행 표시(없으면 버튼)
  const [notice, setNotice] = useState('');
  const [showAll, setShowAll] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    fetch(`/api/booklet?school=${encodeURIComponent(school)}&grade=${encodeURIComponent(String(grade))}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        if (!alive.current || !d?.units?.length) return;
        setUnits(d.units);
        const mine = d.units.filter((u: Unit) => examUnits.includes(u.unit)).map((u: Unit) => u.unit);
        setPicked(mine.length ? mine : d.units.map((u: Unit) => u.unit));
      }).catch(() => {});
    return () => { alive.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [school, grade, examUnits.join(',')]);

  if (!units) return null;
  const total = units.filter(u => picked.includes(u.unit)).reduce((s, u) => s + u.n, 0);
  if (units.reduce((s, u) => s + u.n, 0) < BOOKLET_MIN_QUESTIONS) return null;
  const short = bookletShort(school);
  const mine = units.filter(u => examUnits.includes(u.unit));
  const shown = brief && !showAll && mine.length ? mine : units;
  const toggle = (unit: string) => setPicked(p => p.includes(unit) ? p.filter(u => u !== unit) : [...p, unit]);

  const make = async () => {
    if (wait || total < BOOKLET_MIN_QUESTIONS) return;
    setNotice('');
    const { data: { session } } = await createClient().auth.getSession();
    if (!session) { router.push(`/login?next=${encodeURIComponent(`/exam/${examId}`)}`); return; }
    setWait({ phase: 'prep' });
    try {
      let res = await fetch('/api/booklet', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ school, grade, units: picked }) });
      let state = await res.json();
      if (!res.ok) throw new Error(state?.error || '잠시 후 다시 시도해 주세요.');
      // 처음 만드는 구성이면 굽는 동안 기다린다(보통 1분 안쪽). 5분이 넘으면 멈추고 안내한다.
      for (let i = 0; state.status !== 'ready' && i < 200; i++) {
        if (state.status === 'error') throw new Error('문제집을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
        if (!alive.current) return;
        setWait(state.status === 'pending' ? { phase: 'queue', ahead: state.ahead || 0 } : { phase: 'work', prog: state.progress });
        await new Promise(r => setTimeout(r, 1500));
        res = await fetch(`/api/booklet?id=${state.id}`);
        state = await res.json();
        if (!res.ok) throw new Error(state?.error || '잠시 후 다시 시도해 주세요.');
      }
      if (state.status !== 'ready' || !state.slug) throw new Error('문제집을 만드는 데 시간이 걸리고 있습니다. 잠시 후 다시 눌러 주세요.');
      setWait({ phase: 'done' });
      await new Promise(r => setTimeout(r, 700));   // 100% 를 잠깐 보여 주고 넘어간다
      if (!alive.current) return;
      router.push(`/store/${state.slug}`);
    } catch (e: any) {
      setNotice(e?.message || '잠시 후 다시 시도해 주세요.');
      setWait(null);
    }
  };

  return <div className="rd-get-card is-zone rd-bk">
    <p className="rd-get-kicker">{short} 시험 대비</p>
    <h2 className="rd-get-title">우리 학교 유형 문제집</h2>
    <p className="rd-bk-desc">{short}가 최근 4년 동안 낸 문제를 단원·유형별로 묶었습니다. 빠른 정답과 해설이 들어 있습니다.</p>
    <fieldset className="rd-fmt" disabled={!!wait}>
      <legend className="sr-only">단원 고르기</legend>
      {shown.map(u => <label key={u.unit} className={`rd-fmt-opt ${picked.includes(u.unit) ? 'is-on' : ''}`}>
        <span><input type="checkbox" checked={picked.includes(u.unit)} onChange={() => toggle(u.unit)} />{bookletUnitLabel(u.unit)}</span>
        <b>{u.n}문항</b>
      </label>)}
    </fieldset>
    {shown.length < units.length && <button type="button" className="rd-bk-more" disabled={!!wait} onClick={() => setShowAll(true)}>다른 단원도 고르기 ({units.length - shown.length}개)</button>}
    <p className="rd-bk-sum"><span>{total}문항 × {BOOKLET_PRICE_PER_QUESTION}원</span><b>{(total * BOOKLET_PRICE_PER_QUESTION).toLocaleString()}원</b></p>
    {notice && <p role="alert" className="rd-op-error">{notice}</p>}
    {wait ? <BookletProgress wait={wait} noun="문제집을" />
      : <button type="button" onClick={make} disabled={total < BOOKLET_MIN_QUESTIONS} className="rd-cart-btn"><BookOpen size={18} aria-hidden="true" />{total < BOOKLET_MIN_QUESTIONS ? `${BOOKLET_MIN_QUESTIONS}문항 이상 골라 주세요` : '문제집 보러 가기'}</button>}
    <p className="rd-get-foot">{wait ? <>다 되면 미리보기 화면으로 넘어갑니다.<br />나갔다 와도 이어집니다.</> : '다음 화면에서 미리보기를 확인하고 결제합니다.'}</p>
  </div>;
}
