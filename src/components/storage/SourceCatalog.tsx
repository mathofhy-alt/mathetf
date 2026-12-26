"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Lock, Search, X } from 'lucide-react';
import type { UserItem } from '@/types/storage';
import { sourceCategory, sourceCategories, type SourceCategory } from '@/lib/questions/source-category';
import MockGrid from './MockGrid';

/**
 * 출제 자료 고르기(10/7 다시 짬). 예전엔 고1학년 › … 폴더를 파고 들어가야 해서 '너무 불편'(사용자).
 * · 내신: 학교 이름 검색, 또는 지역 → 구·군 단추로 좁혀 학교별 회차를 눌러 담는다(원본 제보 창과 같은 순서).
 * · 사관/경대: '2025학년도 사관학교' 묶음에 과목을 담는다(지역 없음 — 자료의 지역 값은 의미 없다).
 * · 전국연합: '2024년 고3 11월 수능' 묶음에 과목을 담는다.
 * 부모(page.tsx)와 주고받는 것은 예전과 같다: onItemSelect(한 개 토글) · onGroupSelect(여러 개) · onGetViewItems(보이는 목록).
 */
const REGION_ORDER = ['서울', '경기', '인천', '부산', '대구', '광주', '대전', '울산', '세종', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주'];
const TERMS = [
    { id: '1-중간', label: '1학기 중간' }, { id: '1-기말', label: '1학기 기말' },
    { id: '2-중간', label: '2학기 중간' }, { id: '2-기말', label: '2학기 기말' },
];
const termOf = (d: any) => `${d.semester || ''}-${String(d.exam_type || '').includes('중간') ? '중간' : String(d.exam_type || '').includes('기말') ? '기말' : ''}`;
const shortType = (t: string) => (t.includes('중간') ? '중간' : t.includes('기말') ? '기말' : t);
const nationalName = (school: string) => (school === '수능' ? '수능' : school === '평가원' ? '평가원 모의평가' : '전국연합 학력평가');

const TAB_LABEL: Partial<Record<SourceCategory, string>> = { special: '사관·경찰대', national: '모의고사·수능' };

type Group = { key: string; title: string; sub: string; sort: string; items: UserItem[] };

export default function SourceCatalog({ items, selectedIds, onItemSelect, onGroupSelect, onGetViewItems, cart, cartIds, onToggleQuestion, onAddQuestions, naesinLocked, onNaesinLocked }: {
    items: UserItem[]; selectedIds: string[];
    onItemSelect: (item: UserItem) => void;
    onGroupSelect: (items: UserItem[], select: boolean) => void;
    onGetViewItems: (items: UserItem[]) => void;
    // [10/11] 모의고사·사관경대 표에서 번호로 바로 담기 — 장바구니는 부모(page.tsx)가 가진다
    cart?: any[]; cartIds?: Set<string>;
    onToggleQuestion?: (q: any) => void; onAddQuestions?: (qs: any[]) => number | void;
    // [12/26 대표] 내신 = 이용권 전용 — 이용권이 없으면 내신 탭은 비활성화로 보이고, 누르면 이용권 창을 연다
    naesinLocked?: boolean; onNaesinLocked?: () => void;
}) {
    const [category, setCategory] = useState<SourceCategory>(naesinLocked ? 'national' : 'school');
    useEffect(() => { if (naesinLocked) setCategory(c => c === 'school' ? 'national' : c); }, [naesinLocked]);   // 이용권 정보가 창보다 늦게 오는 경우
    const [search, setSearch] = useState('');
    const [region, setRegion] = useState('');
    const [district, setDistrict] = useState('');
    const [grade, setGrade] = useState('');
    const [year, setYear] = useState('');
    const [term, setTerm] = useState('');
    const [month, setMonth] = useState('');
    const [subject, setSubject] = useState('');
    const [open, setOpen] = useState<Set<string>>(new Set());
    // [10/25 대표] 내 개인DB — 교재가 다 펼쳐져 있고 칩이 커서 스크롤이 길었다 → 교재는 접어 두고(한 권이면 펼침), 단원은 한 줄에 작은 칩
    const [openBooks, setOpenBooks] = useState<Set<string>>(new Set());
    const selected = useMemo(() => new Set(selectedIds), [selectedIds]);

    const byCat = useMemo(() => Object.fromEntries(sourceCategories.map(c =>
        [c.id, items.filter(item => sourceCategory(item.details || {}) === c.id)])) as Record<SourceCategory, UserItem[]>, [items]);
    // '내 개인DB' 칸은 전용 DB 가 있는 회원에게만 보이고, 있으면 처음에 그 칸을 연다 (10/6)
    const tabs = sourceCategories.filter(c => c.id !== 'mine' || byCat.mine.length > 0);
    const openedMine = useRef(false);
    useEffect(() => {
        if (!openedMine.current && byCat.mine.length > 0) { openedMine.current = true; setCategory('mine'); }
    }, [byCat.mine.length]);

    const pool = byCat[category];
    const isSchool = category === 'school';
    const isNational = category === 'national';
    const uniq = (list: UserItem[], f: (d: any) => any) => Array.from(new Set(list.map(i => f(i.details || {})).filter(v => v !== undefined && v !== null && v !== '')));
    // [12/22] 거르기 칸의 선택지(학년·연도·월·과목)는 탭이 바뀔 때만 다시 뽑는다 — 그릴 때마다 탭 목록(내신 6천여 개)을 8번쯤 훑었다(창이 닫혀 있어도 부모가 다시 그리면 같이 돈다)
    const facets = useMemo(() => ({
        grade: uniq(pool, d => d.grade).sort((a, b) => a - b),
        year: uniq(pool, d => d.exam_year).sort((a, b) => b - a),
        month: uniq(pool, d => d.semester).sort((a, b) => a - b),
        subject: uniq(pool, d => d.subject).sort((a, b) => String(a).localeCompare(String(b), 'ko')),
    }), // eslint-disable-next-line react-hooks/exhaustive-deps
        [pool]);

    // 지역·구군을 뺀 나머지 조건(학년·연도·시험·월·과목·검색어)
    const matchesRest = (item: UserItem, words: string[]) => {
        const d = item.details || {};
        if (grade && String(d.grade) !== grade) return false;
        if (year && String(d.exam_year) !== year) return false;
        if (term && termOf(d) !== term) return false;
        if (month && String(d.semester) !== month) return false;
        if (subject && d.subject !== subject) return false;
        const hay = `${item.name || ''} ${d.school || ''} ${isSchool ? `${d.region || ''} ${d.district || ''}` : ''}`.toLocaleLowerCase();
        return words.every(w => hay.includes(w));
    };
    const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const restPool = useMemo(() => pool.filter(i => matchesRest(i, words)), // eslint-disable-next-line react-hooks/exhaustive-deps
        [pool, search, grade, year, term, month, subject]);

    // 내신은 검색어가 없으면 지역 → 구·군을 먼저 고르게 한다(330개 학교 목록을 통째로 내밀지 않는다)
    const browsing = isSchool && !words.length;
    const regionCounts = useMemo(() => {
        const m = new Map<string, Set<string>>();
        for (const i of restPool) { const d = i.details || {}; if (!d.region) continue; (m.get(d.region) || m.set(d.region, new Set()).get(d.region)!).add(d.school); }
        return Array.from(m, ([r, s]) => ({ r, n: s.size })).sort((a, b) => (REGION_ORDER.indexOf(a.r) + 1 || 99) - (REGION_ORDER.indexOf(b.r) + 1 || 99));
    }, [restPool]);
    const districtCounts = useMemo(() => {
        const m = new Map<string, Set<string>>();
        for (const i of restPool) { const d = i.details || {}; if (d.region !== region || !d.district) continue; (m.get(d.district) || m.set(d.district, new Set()).get(d.district)!).add(d.school); }
        return Array.from(m, ([r, s]) => ({ r, n: s.size })).sort((a, b) => a.r.localeCompare(b.r, 'ko'));
    }, [restPool, region]);
    // [10/7] 시험 범위로 한 번에 담기 — 회원 시험지 570개 중 36%가 학교 5곳 이상, 29%가 자료 21개 이상을 담았다.
    //   학교보다 '학년·학기·시험 범위'로 모으는 사람이 셋 중 하나라, 지역보다 앞에 둔다.
    const rangeMode = browsing && !region && !!grade && !!term;
    const ranges = useMemo(() => {
        const m = new Map<string, { grade: number; term: string; n: number; schools: Set<string> }>();
        for (const i of pool) {
            const d = i.details || {};
            const t = termOf(d);
            if (!d.grade || !TERMS.some(x => x.id === t)) continue;
            if (year && String(d.exam_year) !== year) continue;
            if (subject && d.subject !== subject) continue;
            const k = `${d.grade}|${t}`;
            if (!m.has(k)) m.set(k, { grade: d.grade, term: t, n: 0, schools: new Set() });
            const r = m.get(k)!; r.n++; r.schools.add(d.school);
        }
        return Array.from(m.values()).sort((a, b) => a.grade - b.grade || TERMS.findIndex(x => x.id === a.term) - TERMS.findIndex(x => x.id === b.term));
    }, [pool, year, subject]);
    const termLabel = (t: string) => TERMS.find(x => x.id === t)?.label || t;
    const showList = !browsing || rangeMode || !!district || district === '*';

    const visible = useMemo(() => restPool.filter(i => {
        if (!isSchool || words.length || rangeMode) return true;
        const d = i.details || {};
        if (region && d.region !== region) return false;
        if (district && district !== '*' && d.district !== district) return false;
        return !!region;
    }), [restPool, isSchool, words.length, region, district, rangeMode]);

    const groups: Group[] = useMemo(() => {
        const map = new Map<string, Group>();
        for (const item of visible) {
            const d = item.details || {};
            let key: string, title: string, sub = '', sort: string;
            // 교재 폴더(10/7): '교재 > 단원 > 스텝' — 단원이 한 묶음, 스텝이 칸. 교재 머리줄은 목록에서 따로 그린다.
            if (d.private && Array.isArray(d.path) && d.path.length) {
                const unit = d.path.length > 1 ? d.path[0] : '';
                key = `${d.book}|${unit}`; title = unit || d.book; sub = d.book; sort = `${d.book}|${unit}`;
            }
            else if (d.private) { key = 'mine'; title = '내 개인DB'; sort = '0'; }
            else if (category === 'special') { key = `${d.school}|${d.exam_year}`; title = `${d.exam_year}학년도 ${d.school}`; sort = `${9999 - (d.exam_year || 0)}|${d.school}`; }
            else if (isNational) {
                key = `${d.exam_year}|${d.grade}|${d.semester}|${d.school}`;
                title = `${d.exam_year}년 고${d.grade} ${d.semester}월 ${nationalName(d.school)}`;
                sort = `${9999 - (d.exam_year || 0)}|${99 - (d.grade || 0)}|${99 - (d.semester || 0)}`;
            } else {
                key = `${d.school}|${d.region || ''}|${d.district || ''}`; title = d.school || '기타';
                sub = [d.region, d.district].filter(Boolean).join(' '); sort = title;
            }
            if (!map.has(key)) map.set(key, { key, title, sub, sort, items: [] });
            map.get(key)!.items.push(item);
        }
        const out = Array.from(map.values());
        for (const g of out) g.items.sort((a, b) => {
            const x = a.details || {}, y = b.details || {};
            return (y.exam_year || 0) - (x.exam_year || 0) || (x.grade || 0) - (y.grade || 0) || (x.semester || 0) - (y.semester || 0) || TERMS.findIndex(t => t.id === termOf(x)) - TERMS.findIndex(t => t.id === termOf(y)) || String(x.subject || '').localeCompare(String(y.subject || ''), 'ko');
        });
        return out.sort((a, b) => a.sort.localeCompare(b.sort, 'ko'));
    }, [visible, category, isNational]);

    // 칩(회차) 이름 — 묶음 제목에 이미 있는 말은 빼고 남는 것만
    const chipLabel = (item: UserItem): [string, string] => {
        const d = item.details || {};
        if (d.private && Array.isArray(d.path) && d.path.length) return [d.path.length > 1 ? d.path.slice(1).join(' › ') : d.path[0], d.question_count ? `${d.question_count}문항` : ''];
        if (d.private || !d.exam_year) return [(item.name || '').replace(/\s*\[[^\]]*\]\s*$/, ''), ''];
        if (!isSchool) return [d.subject === '전과정' ? '전 범위' : (d.subject || '수학'), ''];
        return [`${d.exam_year} ${d.grade ? `${d.grade}학년 ` : ''}${d.semester ? `${d.semester}학기 ` : ''}${shortType(String(d.exam_type || ''))}`.replace(/\s+/g, ' ').trim(), d.subject || ''];
    };

    // [10/8] 내신 첫 화면(지역 고르기 전)은 목록을 펼치지 않아 visible 이 비어 있다 → 아래 '전체 선택'이 아무것도 못 골랐다.
    //   부모에는 그때 조건(학년·연도·과목 등)에 맞는 내신 전체를 넘긴다. 목록 그리기는 그대로 visible.
    const selectable = isSchool && browsing && !region && !rangeMode ? restPool : visible;
    const report = useRef(onGetViewItems);
    report.current = onGetViewItems;
    useEffect(() => { report.current(selectable); }, [selectable]);

    const extraFiltered = !!(grade || year || term || month || subject);
    const resetAll = () => { setSearch(''); setRegion(''); setDistrict(''); setGrade(''); setYear(''); setTerm(''); setMonth(''); setSubject(''); setOpen(new Set()); };
    const chosen = useMemo(() => items.filter(i => selected.has(i.id)), [items, selected]);
    const visibleSelected = visible.filter(i => selected.has(i.id)).length;
    const autoOpen = groups.length <= 6;
    const toggleOpen = (key: string) => setOpen(prev => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n; });
    const chosenLabel = (i: UserItem) => {
        const d = i.details || {};
        if (sourceCategory(d) === 'school') return `${String(d.school || '').replace(/고등학교$/, '고')} ${chipLabel(i)[0]}`;
        if (sourceCategory(d) === 'national') return `${d.exam_year} 고${d.grade} ${d.semester}월 ${d.subject === '전과정' ? '' : d.subject || ''}`.trim();
        if (sourceCategory(d) === 'special') return `${d.exam_year} ${String(d.school || '').replace(/학교$/, '')} ${d.subject || ''}`.trim();
        if (d.private && Array.isArray(d.path)) return `${d.book} ${d.path.join(' ')}`;
        return (i.name || '').replace(/\s*\[[^\]]*\]\s*$/, '');
    };
    // 교재 머리줄(내 개인DB) — 교재마다 묶음 수·문항 수와 '교재 전체 담기'
    const books = useMemo(() => {
        const m = new Map<string, UserItem[]>();
        for (const i of visible) { const d = i.details || {}; if (d.private && d.book) (m.get(d.book) || m.set(d.book, []).get(d.book)!).push(i); }
        return m;
    }, [visible]);

    // [10/11] 탭 숫자는 '자료 묶음 수' 대신 쓰는 사람이 궁금한 것 — 학교 수·연도 범위
    const yearSpan = (list: UserItem[]) => { const ys = list.map(i => Number(i.details?.exam_year)).filter(Boolean); return ys.length ? `${Math.min(...ys)}–${Math.max(...ys)}` : ''; };
    const tabSub = (id: SourceCategory) => {
        const list = byCat[id];
        if (id === 'school') return `학교 ${new Set(list.map(i => i.details?.school)).size}곳 · ${yearSpan(list)}`;
        if (id === 'special') return `${new Set(list.map(i => i.details?.exam_year)).size}개년 · ${yearSpan(list)}`;
        if (id === 'national') return yearSpan(list);
        return `${list.length}묶음`;
    };
    // [12/22] 탭 아래 요약(학교 수·연도 범위)도 자료 목록이 바뀔 때만 계산한다
    const tabSubs = useMemo(() => Object.fromEntries(sourceCategories.map(c => [c.id, tabSub(c.id)])) as Record<SourceCategory, string>, // eslint-disable-next-line react-hooks/exhaustive-deps
        [byCat]);
    const gridMode = category === 'national' || category === 'special';
    // 고른 자료: 회차 칩을 늘어놓지 않고 분류별 한 줄로 — 칩 580개가 가로로 밀려 무엇을 골랐는지 안 보였다(사용자 캡처 10/11)
    const chosenByCat = sourceCategories.map(c => ({ c, n: chosen.filter(i => sourceCategory(i.details || {}) === c.id) })).filter(x => x.n.length);
    const [showChosen, setShowChosen] = useState(false);
    // '번호로 바로 찾기'에 다른 탭 시험(모의고사 탭에서 '사관 …')을 적으면 그 탭으로 넘어가 이어서 찾는다
    const [pendingQuery, setPendingQuery] = useState('');

    return <section className="rd-cat" aria-label="출제 자료 고르기">
        <div className="rd-seg rd-cat-tabs" role="group" aria-label="자료 종류">
            {tabs.map(c => naesinLocked && c.id === 'school'
                ? <button key={c.id} type="button" aria-pressed={false} aria-disabled="true" className="is-locked" title="내신 문제는 이용권 회원 전용입니다" onClick={() => onNaesinLocked?.()}>
                    {TAB_LABEL[c.id] || c.label}<small><Lock size={11} aria-hidden="true" />이용권 전용</small>
                </button>
                : <button key={c.id} type="button" aria-pressed={category === c.id}
                onClick={() => { setCategory(c.id); resetAll(); setPendingQuery(''); }}>
                {TAB_LABEL[c.id] || c.label}<small>{tabSubs[c.id]}</small>
            </button>)}
        </div>

        {!gridMode && <div className="rd-cat-search">
            <Search size={18} aria-hidden="true" />
            <input aria-label="자료 찾기" placeholder={isSchool ? '학교 이름으로 찾기' : category === 'mine' ? '단원 이름으로 찾기 (예: 인수분해)' : '연도나 과목으로 찾기 (예: 2024 미적분)'} value={search} onChange={e => setSearch(e.target.value)} autoComplete="off" />
            {search && <button type="button" aria-label="검색어 지우기" onClick={() => setSearch('')}><X size={16} /></button>}
        </div>}

        {!gridMode && <div className="rd-cat-filters" role="group" aria-label="거르기">
            {facets.grade.length > 1 && <select aria-label="학년" value={grade} onChange={e => setGrade(e.target.value)}>
                <option value="">모든 학년</option>{facets.grade.map(g => <option key={g} value={String(g)}>{isSchool ? `${g}학년` : `고${g}`}</option>)}
            </select>}
            {facets.year.length > 0 && <select aria-label="연도" value={year} onChange={e => setYear(e.target.value)}>
                <option value="">모든 연도</option>{facets.year.map(y => <option key={y} value={String(y)}>{y}년</option>)}
            </select>}
            {isSchool && <select aria-label="시험" value={term} onChange={e => setTerm(e.target.value)}>
                <option value="">모든 시험</option>{TERMS.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>}
            {isNational && <select aria-label="월" value={month} onChange={e => setMonth(e.target.value)}>
                <option value="">모든 달</option>{facets.month.map(m => <option key={m} value={String(m)}>{m}월</option>)}
            </select>}
            {facets.subject.length > 1 && <select aria-label="과목" value={subject} onChange={e => setSubject(e.target.value)}>
                <option value="">모든 과목</option>{facets.subject.map(s => <option key={s} value={s}>{s}</option>)}
            </select>}
            {extraFiltered && <button type="button" className="rd-cat-reset" onClick={() => { setGrade(''); setYear(''); setTerm(''); setMonth(''); setSubject(''); }}>조건 지우기</button>}
        </div>}

        {/* [10/25 대표] 처음 하나를 고르는 순간 이 줄이 생기며 목록이 아래로 밀렸다("사용자들은 극혐") → 늘 자리를 잡아 두고 내용만 바꾼다 */}
        <div className={`rd-cat-chosen ${showChosen && chosen.length ? 'is-open' : ''} ${chosen.length ? '' : 'is-empty'}`} aria-label="검색 범위로 고른 자료" aria-live="polite">
            <span>검색 범위 {chosen.length}개</span>
            <p>{chosen.length ? chosenByCat.map(x => `${TAB_LABEL[x.c.id] || x.c.label} ${x.n.length}`).join(' · ') : '아래에서 자료를 고르면 여기에 모입니다'}</p>
            {chosen.length > 0 && <>
                <button type="button" className="rd-cat-clear" onClick={() => setShowChosen(v => !v)} aria-expanded={showChosen}>{showChosen ? '접기' : '펼쳐 보기'}</button>
                <button type="button" className="rd-cat-clear" onClick={() => onGroupSelect(chosen, false)}>모두 빼기</button>
            </>}
            {showChosen && chosen.length > 0 && <div>{chosen.slice(0, 60).map(i => <button key={i.id} type="button" onClick={() => onItemSelect(i)} title="빼기">
                {chosenLabel(i)}<X size={13} aria-hidden="true" />
            </button>)}{chosen.length > 60 && <em>외 {chosen.length - 60}개</em>}</div>}
        </div>

        {gridMode && <MockGrid key={`${category}|${pendingQuery}`} kind={category as 'national' | 'special'} pool={pool}
            selectedIds={selected} onGroupSelect={onGroupSelect}
            cart={cart} cartIds={cartIds} onToggleQuestion={onToggleQuestion} onAddQuestions={onAddQuestions}
            initialQuery={pendingQuery || undefined}
            onOtherKind={(k, text) => { setCategory(k); setPendingQuery(text); }} />}

        {/* 내신: 지역 → 구·군 */}
        {!gridMode && browsing && (region || rangeMode) && <nav className="rd-cat-crumb" aria-label="지역">
            <button type="button" onClick={() => { setRegion(''); setDistrict(''); setGrade(''); setTerm(''); }} aria-current={!region && !rangeMode ? 'true' : undefined}>처음으로</button>
            {rangeMode && <><ChevronRight size={14} aria-hidden="true" /><span aria-current="true">전국 {grade}학년 {termLabel(term)}</span></>}
            {region && <><ChevronRight size={14} aria-hidden="true" /><button type="button" onClick={() => setDistrict('')} aria-current={region && !district ? 'true' : undefined}>{region}</button></>}
            {district && <><ChevronRight size={14} aria-hidden="true" /><span aria-current="true">{district === '*' ? `${region} 전체` : district}</span></>}
        </nav>}

        {gridMode ? null : browsing && !region && !rangeMode ? <div className="rd-cat-list">
            <p className="rd-cat-sec"><b>시험 범위로 한 번에 담기</b><small>범위를 고르면 전국 학교의 그 시험 회차가 모입니다{year ? ` (${year}년)` : ''}</small></p>
            <div className="rd-cat-places is-range">
                {ranges.map(r => <button key={`${r.grade}|${r.term}`} type="button" onClick={() => { setGrade(String(r.grade)); setTerm(r.term); }}>
                    <b>{r.grade}학년 {termLabel(r.term)}</b><small>학교 {r.schools.size}곳, 회차 {r.n}개</small>
                </button>)}
            </div>
            <p className="rd-cat-sec"><b>지역으로 학교 찾기</b></p>
            <div className="rd-cat-places">
                {regionCounts.map(({ r, n }) => <button key={r} type="button" onClick={() => setRegion(r)}><b>{r}</b><small>{n}개 학교</small></button>)}
            </div>
        </div>
        : browsing && region && !district ? <div className="rd-cat-list"><div className="rd-cat-places">
            <button type="button" className="is-all" onClick={() => setDistrict('*')}><b>{region} 전체</b><small>{regionCounts.find(x => x.r === region)?.n || 0}개 학교</small></button>
            {districtCounts.map(({ r, n }) => <button key={r} type="button" onClick={() => setDistrict(r)}><b>{r}</b><small>{n}개 학교</small></button>)}
        </div></div>
        : showList && <>
            <div className={`rd-cat-bar ${rangeMode ? 'is-range' : ''}`}>
                <p role="status">{rangeMode ? <><b>전국 {grade}학년 {termLabel(term)}{year ? `, ${year}년` : ''}{subject ? `, ${subject}` : ''}</b> 학교 {groups.length}곳, 회차 {visible.length}개</> : <>자료 {visible.length}개{isSchool ? `, ${groups.length}개 학교` : ''}</>}</p>
                {visible.length > 0 && visible.length <= 1500 && (isSchool ? (words.length || district || extraFiltered) : true) && (visibleSelected === visible.length
                    ? <button type="button" onClick={() => onGroupSelect(visible, false)}>{rangeMode ? '이 범위 모두 빼기' : '보이는 자료 모두 빼기'}</button>
                    : <button type="button" onClick={() => onGroupSelect(visible.filter(i => !selected.has(i.id)), true)}>{rangeMode ? `이 범위 ${visible.length}개 모두 담기` : `보이는 자료 ${visible.length}개 모두 담기`}</button>)}
            </div>
            {category === 'mine' && groups.length > 0 ? <div className="rd-cat-list rd-mine">
                {Array.from(new Set(groups.map(g => g.sub || g.title))).map(book => {
                    const units = groups.filter(g => (g.sub || g.title) === book);
                    const list = units.flatMap(g => g.items);
                    const picked = list.filter(i => selected.has(i.id)).length;
                    const isOpenBook = words.length > 0 || openBooks.has(book) || units.length && new Set(groups.map(g => g.sub || g.title)).size === 1;
                    const toggleBook = () => setOpenBooks(prev => { const n = new Set(prev); n.has(book) ? n.delete(book) : n.add(book); return n; });
                    return <div key={book} className={`rd-mine-book ${picked ? 'has-pick' : ''}`}>
                        <div className="rd-mine-head">
                            <button type="button" className="rd-mine-name" aria-expanded={!!isOpenBook} onClick={toggleBook}>
                                {isOpenBook ? <ChevronDown size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
                                <span className="rd-mine-txt"><b>{book}</b>
                                    <small>{units.length}단원 · {list.reduce((n, i) => n + (i.details?.question_count || 0), 0).toLocaleString()}문항{picked > 0 ? ` · ${picked}개 고름` : ''}</small></span>
                            </button>
                            <button type="button" className={`rd-cat-all ${picked === list.length ? 'is-on' : ''}`} onClick={() => onGroupSelect(picked === list.length ? list : list.filter(i => !selected.has(i.id)), picked !== list.length)}>
                                {picked === list.length ? '교재 모두 빼기' : '교재 전체 담기'}
                            </button>
                        </div>
                        {isOpenBook && <div className="rd-mine-units">{units.map(g => {
                            const n = g.items.filter(i => selected.has(i.id)).length, all = n === g.items.length;
                            return <div key={g.key} className="rd-mine-unit">
                                <span className="rd-mine-uname">{g.title === book ? '전체' : g.title}</span>
                                <div className="rd-mine-chips">
                                    {g.items.map(i => {
                                        const on = selected.has(i.id);
                                        const [label] = chipLabel(i);
                                        return <button key={i.id} type="button" role="checkbox" aria-checked={on} className={`rd-mine-chip ${on ? 'is-on' : ''}`} onClick={() => onItemSelect(i)}>
                                            {on && <Check size={12} strokeWidth={3} aria-hidden="true" />}{label}{i.details?.question_count ? <small>{i.details.question_count}</small> : null}
                                        </button>;
                                    })}
                                    {g.items.length > 1 && <button type="button" className={`rd-mine-chip is-all ${all ? 'is-on' : ''}`} onClick={() => onGroupSelect(all ? g.items : g.items.filter(i => !selected.has(i.id)), !all)}>{all ? '모두 빼기' : '모두'}</button>}
                                </div>
                            </div>;
                        })}</div>}
                    </div>;
                })}
            </div>
            : <div className="rd-cat-list">
                {groups.length === 0 ? <p className="rd-cat-empty">조건에 맞는 자료가 없습니다. 검색어나 거르기 조건을 바꿔 보세요.</p>
                    : groups.map((g, gi) => {
                        const book = category === 'mine' && g.sub && books.has(g.sub) && g.sub !== groups[gi - 1]?.sub ? g.sub : '';
                        const bookItems = book ? books.get(book)! : [];
                        const bookPicked = bookItems.filter(i => selected.has(i.id)).length;
                        const bookHead = book && <div className="rd-cat-book">
                            <p><b>{book}</b><small>{bookItems.length}묶음 · {bookItems.reduce((n, i) => n + (i.details?.question_count || 0), 0).toLocaleString()}문항{bookPicked ? ` · ${bookPicked}개 고름` : ''}</small></p>
                            <button type="button" className={`rd-cat-all ${bookPicked === bookItems.length ? 'is-on' : ''}`} onClick={() => onGroupSelect(bookPicked === bookItems.length ? bookItems : bookItems.filter(i => !selected.has(i.id)), bookPicked !== bookItems.length)}>
                                {bookPicked === bookItems.length ? '교재 모두 빼기' : '교재 전체 담기'}
                            </button>
                        </div>;
                        const isOpen = autoOpen || !isSchool || open.has(g.key);
                        const n = g.items.filter(i => selected.has(i.id)).length;
                        const all = n === g.items.length;
                        return <div key={g.key} style={{ display: 'contents' }}>{bookHead}<div className={`rd-cat-school ${n ? 'has-pick' : ''}`}>
                            <div className="rd-cat-head">
                                <button type="button" className="rd-cat-name" aria-expanded={isOpen} onClick={() => isSchool && toggleOpen(g.key)} style={isSchool ? undefined : { cursor: 'default' }}>
                                    {isSchool && (isOpen ? <ChevronDown size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />)}
                                    <b>{g.title}</b>{g.sub && !(browsing && district && district !== '*') && <small>{g.sub}</small>}
                                    <span className="rd-cat-count">{n ? `${n}/${g.items.length}개 고름` : `${g.items.length}개`}</span>
                                </button>
                                {g.items.length > 1 && <button type="button" className={`rd-cat-all ${all ? 'is-on' : ''}`} onClick={() => onGroupSelect(all ? g.items : g.items.filter(i => !selected.has(i.id)), !all)}>
                                    {all ? '모두 빼기' : '모두 담기'}
                                </button>}
                            </div>
                            {isOpen && <div className={`rd-cat-exams ${isSchool ? '' : 'is-compact'}`}>
                                {g.items.map(i => {
                                    const on = selected.has(i.id);
                                    const [label, small] = chipLabel(i);
                                    return <button key={i.id} type="button" role="checkbox" aria-checked={on} className={`rd-cat-exam ${on ? 'is-on' : ''}`} onClick={() => onItemSelect(i)}>
                                        <span className="rd-cat-box" aria-hidden="true">{on && <Check size={13} strokeWidth={3} />}</span>
                                        <span>{label}{small && <small>{small}</small>}</span>
                                    </button>;
                                })}
                            </div>}
                        </div></div>;
                    })}
            </div>}
        </>}
    </section>;
}
