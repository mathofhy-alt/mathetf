'use client';

import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import BookletCard from '@/components/BookletCard';
import { bookletShort } from '@/lib/booklet/config';

type School = { school: string; place: string };
type Subject = { label: string; old: string; n: number };

// [12/19 대표] 우리 학교 유형 문제집 찾기 — 학교 검색 → 과목 → 단원(BookletCard).
// 학년으로 가르지 않는다: 자사고처럼 진도가 학년과 안 맞는 학교가 있어, 그 학교 전 학년 기출을 과목(단원 이름)으로만 묶는다.
// 학교는 주소의 # 뒤에 둔다(/booklet#진선여자고등학교). 쿼리 주소를 만들지 않아 검색엔진 중복 주소가 생기지 않는다.
export default function BookletFinder() {
  const [q, setQ] = useState('');
  const [list, setList] = useState<School[] | null>(null);
  const [school, setSchool] = useState('');
  const [subjects, setSubjects] = useState<Subject[] | null>(null);
  const [subj, setSubj] = useState<Subject | null>(null);
  const seq = useRef(0);

  const choose = (name: string, fromHash = false) => {
    setSchool(name); setQ(name); setList(null); setSubjects(null); setSubj(null);
    if (!fromHash) history.replaceState(null, '', `#${encodeURIComponent(name)}`);
    const mine = ++seq.current;
    fetch(`/api/booklet?school=${encodeURIComponent(name)}`).then(r => r.ok ? r.json() : null).catch(() => null)
      .then(d => {
        if (mine !== seq.current) return;
        const ok = (d?.subjects || []) as Subject[];
        setSubjects(ok);
        if (ok.length === 1) setSubj(ok[0]);
      });
  };

  useEffect(() => {
    const name = decodeURIComponent(window.location.hash.slice(1)).trim();
    if (name) choose(name, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const word = q.trim();
    if (word.length < 2 || word === school) { setList(null); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      fetch(`/api/booklet?q=${encodeURIComponent(word)}`).then(r => r.ok ? r.json() : null)
        .then(d => { if (mine === seq.current) setList(d?.schools || []); }).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [q, school]);

  return <div className="rd-bkf-box">
    <label className="rd-bkf-search">
      <Search size={20} aria-hidden="true" />
      <input value={q} onChange={e => { setQ(e.target.value); if (school) { setSchool(''); setSubjects(null); setSubj(null); } }}
        placeholder="학교 이름을 입력해 주세요" aria-label="학교 이름" autoComplete="off" />
    </label>
    {list && <ul className="rd-bkf-list" role="listbox" aria-label="학교 목록">
      {list.map(s => <li key={s.school}><button type="button" onClick={() => choose(s.school)}><b>{s.school}</b><span>{s.place}</span></button></li>)}
      {!list.length && <li className="rd-bkf-empty">아직 문제집을 만들 수 있는 고등학교 중에 없습니다. 학교 이름을 다시 확인해 주세요.</li>}
    </ul>}
    {school && !subjects && <p className="rd-bkf-wait" role="status">{bookletShort(school)} 기출 문항을 세는 중입니다…</p>}
    {school && subjects && !subjects.length && <p className="rd-bkf-wait" role="status">{bookletShort(school)}는 아직 문제집으로 묶을 문항이 모자랍니다.</p>}
    {school && subjects && subjects.length > 0 && <>
      <div className="rd-bkf-grades" role="group" aria-label="과목 고르기">
        {subjects.map(x => <button key={x.label} type="button" aria-pressed={subj?.label === x.label} className={subj?.label === x.label ? 'is-on' : ''} onClick={() => setSubj(x)}>
          <b>{x.label}{x.old && <em> ({x.old})</em>}</b><span>기출 {x.n}문항</span>
        </button>)}
      </div>
      {subj ? <BookletCard key={`${school}|${subj.label}`} examId="" school={school} examUnits={NONE} startEmpty subject={subj.label} where="menu" loginNext={`/booklet#${encodeURIComponent(school)}`} />
        : <p className="rd-bkf-wait">과목을 골라 주세요.</p>}
    </>}
  </div>;
}
const NONE: string[] = [];
