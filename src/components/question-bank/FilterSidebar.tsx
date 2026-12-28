'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { ChevronDown, ChevronRight, Check } from 'lucide-react';
import { CONCEPT_MAP } from '@/lib/concept-map';
import { SUBJECT_UNITS, CURRICULA } from '@/lib/curriculum';

export interface FilterState {
    curriculum?: string;
    mockSlug?: string;
    units: string[];
    unitKeys?: string[];   // [10/21] '과목::단원' — 있으면 검색은 이것으로 과목까지 맞춰 거른다
    concepts: string[];
    types?: string[];      // [12/29] 고른 유형 — '과목::단원::코드'. 조건판은 단원 아래에 개념 태그 대신 유형 이름을 보여 준다
    difficulty: string[];
    // questionType removed
    subjects: string[]; // Keep for compatibility, though we prioritize units
    keywords: string[];
    // 옛 회차(2006~)에는 현행 교육과정에서 삭제된 내용이 섞여 있다. 기본은 숨김.
    includeOffCurriculum: boolean;
}

// ⚠ 이 목록에 없는 과목은 DB 에 문항이 있어도 트리 노드가 안 만들어져 필터에 안 뜬다.
//    (8/28 '기하' 63문항을 넣었는데 과목 필터에 안 보인 원인 — CURRICULA 만 고쳐선 부족했다)
const SUBJECT_ORDER = [
    '공통수학1', '공통수학2', '대수', '미적분I', '미적분II', '확률과통계', '기하',
    '수학(상)', '수학(하)', '수학I', '수학II', '미적분',
];

// 단원 목록 = curriculum.ts 단일 소스 (DB 단원명과 일치). 하드코딩 옛 이름 제거.
const UNIT_PRESETS: Record<string, string[]> = SUBJECT_UNITS;

interface UnitNode {
    name: string;
    concepts: string[];
    allConcepts?: string[];  // [12/22] 고른 자료에 실제로 있는 개념 전부(거르기 전). 가려진 태그라도 골라 둔 것은 계속 보여 주려고 둔다
    isExpanded: boolean;
    offCurriculum?: boolean; // 현행 교육과정에서 삭제된 단원 (구 회차에만 존재)
}

interface TreeNode {
    subject: string;
    unitNodes: UnitNode[];
    isExpanded: boolean;
}

interface FilterSidebarProps {
    initialFilters?: Partial<FilterState> | null;
    dbFilter?: any; // Legacy simple filter (optional)
    selectedDbIds?: string[]; // List of selected personal DBs
    purchasedDbs?: any[]; // Full DB objects to cross-reference IDs if needed
    onFilterChange: (filters: FilterState) => void;
}

// 초기 트리 = curriculum.ts 단원 목록(단일 소스) + CONCEPT_MAP 개념태그(있으면)
const buildDefaultTree = (): TreeNode[] => {
    return SUBJECT_ORDER.filter(sub => (UNIT_PRESETS[sub] || []).length > 0).map(sub => {
        const unitNodes: UnitNode[] = (UNIT_PRESETS[sub] || []).map((uName) => ({
            name: uName,
            concepts: (CONCEPT_MAP[sub] as Record<string, string[]> | undefined)?.[uName] || [],
            isExpanded: false
        }));
        return { subject: sub, unitNodes, isExpanded: false };
    }).filter(node => node.unitNodes.length > 0);
};

// [12/22] 단원 트리 기억을 컴포넌트 밖에 둔다 — 조건판은 진입·복원·최근 시험지 불러오기·모의 회차 해제 때 key 로 다시 마운트되는데,
//   그때마다 기억이 사라져 같은 자료 조합의 단원 목록을 다시 받았다. 탭을 오래 열어 둬도 옛 트리가 남지 않게 10분(서버 기억과 같은 시간)·30칸까지만.
const TREE_TTL_MS = 10 * 60_000;
const treeCache = new Map<string, { at: number; tree: TreeNode[] }>();
const cachedTree = (key: string): TreeNode[] | null => {
    const hit = treeCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > TREE_TTL_MS) { treeCache.delete(key); return null; }
    return hit.tree;
};
const rememberTree = (key: string, tree: TreeNode[]) => {
    treeCache.set(key, { at: Date.now(), tree });
    if (treeCache.size > 30) treeCache.delete(treeCache.keys().next().value as string);
};
const bareTag = (c: string) => c.replace(/^#/, '');
// [12/29] 유형 목록(단원 → 유형들)은 한 번 받아 컴포넌트 밖에 둔다 — 조건판이 다시 마운트돼도 또 받지 않는다
let typeDefsMemo: Record<string, { code: string; name: string; offcur: boolean }[]> | null = null;

export default function FilterSidebar({ selectedDbIds, purchasedDbs, onFilterChange, initialFilters }: FilterSidebarProps) {
    const [treeData, setTreeData] = useState<TreeNode[]>(() => buildDefaultTree());
    const [loadingUnits, setLoadingUnits] = useState(false);

    // Filter States
    const [selectedSubjects,setSelectedSubjects]=useState<string[]>(initialFilters?.subjects||[]);
    // [10/21] 단원은 '과목::단원' 으로 고른다 — 미적분I·미적분II·수학II 에 '도함수의활용'·'정적분의활용'이 같이 있어
    //   이름만으로 고르면 미적분I 을 눌러도 미적분II 가 반쯤 켜지고 검색에도 섞였다(대표 지적).
    //   옛 저장본(initialFilters.units)은 이름뿐이라 그대로 두고 모든 과목에 걸린다(isUnitOn 의 두 번째 조건).
    const [selectedUnits, setSelectedUnits] = useState<string[]>(initialFilters?.unitKeys || initialFilters?.units || []);
    // [12/29 대표] 단원 아래 목록은 개념 태그가 아니라 유형 이름이다. 태그는 더 보여 주지 않으므로, 예전에 저장된 태그 선택은 이어받지 않는다
    //   (화면에 안 보이는 조건이 검색에 남으면 풀 방법이 없다).
    const [selectedConcepts, setSelectedConcepts] = useState<string[]>([]);
    const [selectedTypes, setSelectedTypes] = useState<string[]>(initialFilters?.types || []);
    const [typeDefs, setTypeDefs] = useState<Record<string, { code: string; name: string; offcur: boolean }[]>>(() => typeDefsMemo || {});
    useEffect(() => {
        if (typeDefsMemo) return;
        let alive = true;
        fetch('/api/questions/type-defs').then(r => r.ok ? r.json() : null).then(j => {
            if (j?.success && j.data) { typeDefsMemo = j.data; if (alive) setTypeDefs(j.data); }
        }).catch(() => {});
        return () => { alive = false; };
    }, []);
    const typeKey = (subject: string, unit: string, code: string) => `${subject}::${unit}::${code}`;
    const [selectedDifficulty, setSelectedDifficulty] = useState<string[]>(initialFilters?.difficulty || []); // Strings "1".."10"
    const [keywordInput, setKeywordInput] = useState('');
    const [activeKeywords, setActiveKeywords] = useState<string[]>(initialFilters?.keywords || []);
    // selectedTypes removed
    // [교과외] 옛 회차의 폐지 단원(부등식의 영역·이중근호·이항연산 등) 포함 여부. 기본은 숨김.
    const [includeOffCurriculum, setIncludeOffCurriculum] = useState(initialFilters?.includeOffCurriculum === true);
    // 교육과정 선택 (기본: 현 교육과정 2022). 선택한 과정 과목만 표시.
    const [curriculum, setCurriculum] = useState<string>(initialFilters?.curriculum || '2022');
    const curSubjects = (CURRICULA.find(c => c.id === curriculum)?.subjects || []) as readonly string[];

    // [12/22] 트리가 바뀌면 골라 둔 개념 태그를 새 트리에 맞춘다.
    //   기본 트리의 태그는 '곱셈공식', 자료를 고른 트리(DB 값)의 태그는 '#곱셈공식' 꼴이라, 기본 트리에서 고른 태그는 자료를 고르면 체크가 풀려 보이는데
    //   검색 조건으로는 계속 나갔다(화면에서 풀 방법이 없었다). 같은 태그는 새 트리의 꼴로 바꿔 체크가 이어지게 하고,
    //   트리에 없는 태그는 빼지 않고 그대로 둔다(전과 같다 — 자동으로 빼면 자료를 바꿨다 되돌릴 때 고른 태그가 사라지고 결과가 0건에서 전부로 바뀐다). 검색에 나가는 값('#태그')은 같은 태그면 달라지지 않는다.
    const alignConcepts = (tree: TreeNode[]) => setSelectedConcepts(prev => {
        if (prev.length === 0) return prev;
        const inTree = new Map<string, string>();
        for (const n of tree) for (const u of n.unitNodes) for (const c of (u.allConcepts || u.concepts)) if (!inTree.has(bareTag(c))) inTree.set(bareTag(c), c);
        const next: string[] = [];
        for (const c of prev) {
            const v = inTree.get(bareTag(c)) ?? c;
            if (!next.includes(v)) next.push(v);
        }
        return next.length === prev.length && next.every((c, i) => c === prev[i]) ? prev : next;
    });

    // [12/22] 의존값으로 쓰는 id 묶음 글자는 목록이 바뀔 때만 만든다(전에는 렌더마다 join)
    const dbIdsKey = useMemo(() => selectedDbIds?.join(','), [selectedDbIds]);

    // Fetch Tree Data - DB 선택 시에만 필터링, 미선택 시 CONCEPT_MAP 기본 트리 사용
    useEffect(() => {
        // DB 미선택 → 즉시 기본 트리로 복원 (로딩 없음)
        if (!selectedDbIds || selectedDbIds.length === 0) {
            const tree = buildDefaultTree();
            setTreeData(tree);
            alignConcepts(tree);
            setLoadingUnits(false);
            return;
        }

        // [12/22] 자료를 연달아 누르면 누를 때마다 요청이 나가고, 늦게 온 옛 응답이 최신 선택을 덮을 수 있었다 → 0.3초 모아서 한 번, 앞 요청은 취소
        let alive = true;
        const ac = new AbortController();
        const fetchTree = async () => {
            // DB목록(purchasedDbs) 로드 전이면 대기 — 빈 트리 캐시 오염 방지 (로드되면 deps로 재호출)
            if (!purchasedDbs || purchasedDbs.length === 0) return;
            // 캐시 히트 → DB 조회 없이 즉시 반환
            const hit = cachedTree(cacheKey);
            if (hit) {
                setTreeData(hit);
                alignConcepts(hit);
                setLoadingUnits(false);
                return;
            }

            setLoadingUnits(true);
            let facetFailed = false;
            let gotRows = false;

            const skeleton: Record<string, Record<string, Set<string>>> = {};
            const unitTotal: Record<string, Record<string, number>> = {};        // 단원별 문항수
            const conceptCount: Record<string, Record<string, Record<string, number>>> = {}; // 단원별 개념 등장횟수
            const unitOff: Record<string, Record<string, boolean>> = {};          // 교과외 단원 표시
            SUBJECT_ORDER.forEach(sub => {
                skeleton[sub] = {}; unitTotal[sub] = {}; conceptCount[sub] = {}; unitOff[sub] = {};
                (UNIT_PRESETS[sub] || []).forEach(u => {
                    skeleton[sub][u] = new Set<string>();
                    unitTotal[sub][u] = 0; conceptCount[sub][u] = {};
                });
            });

            if (purchasedDbs) {
                const selectedIdSet = new Set(selectedDbIds);   // [12/5] includes 는 자료를 다 고르면 5,739 × 5,739 번 비교
                const selectedDbs = purchasedDbs.filter(d => selectedIdSet.has(d.id));

                if (selectedDbs.length > 0) {
                    // 필터 옵션(과목/단원/개념)은 서버(/api/questions/facets)에서 조회. (아래 fetch)
                    // [12/22] 여기서 고른 자료마다 조건 글자를 만들던 옛 코드(_unusedOrConditions)는 아무 데도 쓰이지 않아 지웠다. 범위 규칙은 서버(lib/questions/scope.ts)에만 있다.
                    // [12/22] 쓸 수 있는 자료를 전부 골랐으면 id 약 7천 개(278KB)를 올리지 않고 whole 표시만 보낸다(검색과 같은 방식 — 서버가 같은 목록으로 채운다)
                    const whole = selectedDbs.length === purchasedDbs.length;
                    const facetRes = await fetch('/api/questions/facets', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' }, signal: ac.signal,
                        body: JSON.stringify({ selectedDbs: whole ? [] : selectedDbs.map((db: any) => typeof db === 'string' ? db : db.id), whole, purchasedDbsCount: purchasedDbs?.length || 0, includeOffCurriculum, mockSlug:initialFilters?.mockSlug }),  // id 만 — 서버가 자료 목록에서 찾는다
                    });
                    const facetJson = await facetRes.json().catch(() => ({ data: [] }));
                    if (!alive) return;
                    if (!facetRes.ok) facetFailed = true;   // 실패한 응답으로 만든 트리는 기억하지 않는다(다음에 다시 받는다)
                    const data = facetJson?.data;
                    gotRows = Array.isArray(data) && data.length > 0;
                    // 전체(whole)로 물었는데 한 줄도 안 왔으면 정상 응답이 아니다(배포가 바뀌는 순간의 옛 서버는 whole 을 몰라 빈 목록을 준다) → 기억하지 않는다
                    if (whole && !gotRows) facetFailed = true;
                    if (data) {
                        data.forEach((q: any) => {
                            if (q.subject && q.unit) {
                                if (!skeleton[q.subject]) { skeleton[q.subject] = {}; unitTotal[q.subject] = {}; conceptCount[q.subject] = {}; unitOff[q.subject] = {}; }
                                if (!skeleton[q.subject][q.unit]) { skeleton[q.subject][q.unit] = new Set<string>(); unitTotal[q.subject][q.unit] = 0; conceptCount[q.subject][q.unit] = {}; }
                                // [12/22] 서버는 10/1 부터 문항별 줄이 아니라 (과목·단원·교과외)마다 한 줄 + 개념 이름 배열을 준다. 그런데 여기서는 줄 수를 문항 수로 세어
                                //   모든 개념이 1회가 되고, 아래 「5% 이상(최소 2회)」 규칙이 늘 헛돌아 가나다순 앞 8개만 보였다.
                                //   새 서버 함수(_v2)가 주는 total(단원 문항 수)·concept_counts(개념별 문항 수)가 있으면 그 숫자로 센다.
                                //   없으면(SQL 적용 전) 지금까지와 똑같이 센다 — 줄당 1.
                                const counts = typeof q.total === 'number' && q.concept_counts && typeof q.concept_counts === 'object' ? q.concept_counts as Record<string, unknown> : null;
                                unitTotal[q.subject][q.unit] += counts ? q.total : 1;
                                if (q.is_off_curriculum) unitOff[q.subject][q.unit] = true;
                                // 개념태그는 DB 실제 key_concepts 기준 + 등장횟수 집계 (빈도 필터로 교차개념 제거)
                                if (Array.isArray(q.key_concepts)) {
                                    q.key_concepts.forEach((tag: string) => {
                                        if (tag) {
                                            skeleton[q.subject][q.unit].add(tag);
                                            conceptCount[q.subject][q.unit][tag] = (conceptCount[q.subject][q.unit][tag] || 0) + (counts ? Number(counts[tag]) || 1 : 1);
                                        }
                                    });
                                }
                            }
                        });
                    }
                }
            }

            // Flatten to Array
            const newTree: TreeNode[] = SUBJECT_ORDER.map(sub => {
                const unitMap = skeleton[sub] || {};
                const unitNames = Object.keys(unitMap);
                const presetList = UNIT_PRESETS[sub] || [];

                unitNames.sort((a, b) => {
                    const idxA = presetList.indexOf(a);
                    const idxB = presetList.indexOf(b);
                    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
                    if (idxA !== -1) return -1;
                    if (idxB !== -1) return 1;
                    return a.localeCompare(b);
                });

                const unitNodes: UnitNode[] = unitNames.map(uName => {
                    const total = unitTotal[sub]?.[uName] || 0;
                    const counts = conceptCount[sub]?.[uName] || {};
                    // 그 단원에서 충분히(≥5%, 최소 2회) 나오는 개념만 → 융합문제의 교차개념 노이즈 제거
                    const threshold = Math.max(2, Math.ceil(total * 0.05));
                    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
                    let concepts = entries.filter(([, n]) => n >= threshold).map(([c]) => c);
                    // 임계 넘는 게 없으면(소수 문항 단원) 빈도 상위 일부라도 노출
                    if (concepts.length === 0 && entries.length > 0) concepts = entries.slice(0, 8).map(([c]) => c);
                    return { name: uName, concepts, allConcepts: Array.from(unitMap[uName] || []), isExpanded: false, offCurriculum: unitOff[sub]?.[uName] || false };
                });

                return {
                    subject: sub,
                    unitNodes,
                    isExpanded: false
                };
            }).filter(node => node.unitNodes.length > 0);

            // 캐시 저장 → 다음번 같은 DB 조합 선택 시 즉시 반환
            if (!alive) return;
            if (!facetFailed) rememberTree(cacheKey, newTree);
            setTreeData(newTree);
            // 제대로 받은 트리일 때만 골라 둔 태그의 꼴을 맞춘다
            if (!facetFailed && gotRows) alignConcepts(newTree);
            setLoadingUnits(false);
        };

        // 캐시 키: 선택된 DB ID 조합 (안정적 문자열) + 교과외 포함 여부(트리 내용이 달라짐) + 모의 회차 제한(기억이 마운트를 넘어 남으므로 열쇠에 넣는다)
        const cacheKey = [...selectedDbIds].sort().join(',') + (includeOffCurriculum ? '|off' : '') + (initialFilters?.mockSlug ? `|mock:${initialFilters.mockSlug}` : '');
        const cached = !!cachedTree(cacheKey);
        if (!cached && purchasedDbs && purchasedDbs.length > 0) setLoadingUnits(true);   // 0.3초 기다리는 동안 옛 트리를 새것처럼 보이지 않게
        const timer = setTimeout(() => { fetchTree().catch(() => { if (alive) setLoadingUnits(false); }); }, cached ? 0 : 300);
        return () => { alive = false; clearTimeout(timer); ac.abort(); };
        // purchasedDbs?.length 도 의존: DB목록이 늦게 로드돼도 facets 재호출(경쟁조건 수정)
        // includeOffCurriculum 도 의존: 켜고 끌 때 단원 트리가 즉시 바뀌어야 함
    }, [dbIdsKey, purchasedDbs?.length, includeOffCurriculum]);


    // Emit changes
    useEffect(() => {
        onFilterChange({
            units: Array.from(new Set(selectedUnits.map(k => k.includes('::') ? k.split('::')[1] : k))),
            unitKeys: selectedUnits.every(k => k.includes('::')) ? selectedUnits : undefined,
            concepts: selectedConcepts.map(c => c.startsWith('#') ? c : `#${c}`), // DB는 #태그 형식으로 저장
            types: selectedTypes,
            difficulty: selectedDifficulty,
            subjects: selectedSubjects,
            keywords: activeKeywords,
            includeOffCurriculum, curriculum, ...(initialFilters?.mockSlug?{mockSlug:initialFilters.mockSlug}:{}),
        });
    }, [selectedSubjects, selectedUnits, selectedConcepts, selectedTypes, selectedDifficulty, activeKeywords, includeOffCurriculum, curriculum]);

    const unitKey = (subject: string, unit: string) => `${subject}::${unit}`;
    const isUnitOn = (subject: string, unit: string) => selectedUnits.includes(unitKey(subject, unit)) || selectedUnits.includes(unit);
    const toggleUnit = (subject: string, unit: string) => {
        const k = unitKey(subject, unit);
        setSelectedUnits(isUnitOn(subject, unit) ? selectedUnits.filter(x => x !== k && x !== unit) : [...selectedUnits.filter(x => x !== unit), k]);
    };

    const toggleSelection = (list: string[], item: string, setList: (L: string[]) => void) => {
        if (list.includes(item)) {
            setList(list.filter(i => i !== item));
        } else {
            setList([...list, item]);
        }
    };

    // [10/8] 난이도는 범위로 고른다 — 4·10 을 누르면 머리말은 '4 ~ 10' 인데 검색은 4와 10만 찾고 버튼도 둘만 켜졌다.
    //   하나 고른 뒤 다른 칸을 누르면 그 사이를 채운다. 범위가 잡힌 뒤 누르면 그 칸부터 새로, 하나만 켜진 칸을 다시 누르면 해제.
    const pickDifficulty = (n: number) => {
        const nums = selectedDifficulty.map(Number);
        if (nums.length === 1 && nums[0] === n) return setSelectedDifficulty([]);
        if (nums.length !== 1) return setSelectedDifficulty([String(n)]);
        const [lo, hi] = [Math.min(nums[0], n), Math.max(nums[0], n)];
        setSelectedDifficulty(Array.from({ length: hi - lo + 1 }, (_, i) => String(lo + i)));
    };

    return (
        <div className="w-full min-w-0 bg-white flex flex-col md:h-full">
            {/* 헤더는 작게 — 이 자리를 크게 쓰면 아래 키워드 검색이 첫 화면 밖으로 밀린다 (9/4) */}
            {/* [10/7] '상세 필터' 머리줄은 뺐다 — 조건판이 스크롤 없이 한 화면에 들어가게(사용자 요청) */}
            <h2 className="sr-only">상세 필터</h2>

            <div className="flex-1 md:overflow-y-auto p-3 md:px-4 md:py-3 space-y-4">

                {/* 키워드 검색을 맨 위로 (9/4 사용자 지적) — 아래에 있으면 스크롤해야 보여서
                    "검색이라는 걸 할 수 있다"는 사실 자체가 전달되지 않았다. */}
                <div>
                    <h3 className="text-xs font-bold text-slate-500 uppercase mb-2">키워드 검색</h3>
                    <div className="space-y-2">
                        <input
                            type="text" aria-label="문항 키워드"
                            value={keywordInput}
                            onChange={(e) => setKeywordInput(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    const val = keywordInput.trim();
                                    if (val && !activeKeywords.includes(val)) {
                                        setActiveKeywords([...activeKeywords, val]);
                                        setKeywordInput('');
                                    }
                                }
                            }}
                            placeholder="예: 삼각함수 (Enter로 추가)" title="입력한 모든 단어가 포함된 문제만 검색됩니다."
                            className="w-full text-base md:text-sm p-2.5 md:p-2 border border-slate-200 rounded focus:ring-2 focus:ring-[#3AADA9] focus:border-[#3AADA9] outline-none"
                        />

                        {activeKeywords.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                                {activeKeywords.map(keyword => (
                                    <span
                                        key={keyword}
                                        onClick={() => setActiveKeywords(activeKeywords.filter(k => k !== keyword))}
                                        className="bg-[#E8F6F5] text-[#166B68] text-xs px-2 py-1 rounded border border-[#D9F0EE] cursor-pointer hover:bg-red-50 hover:text-red-600 hover:border-red-200 transition-colors flex items-center gap-1"
                                    >
                                        #{keyword}
                                        <Check size={10} className="opacity-50" />
                                    </span>
                                ))}
                            </div>
                        )}
                    </div>
                </div>

                {selectedSubjects.length>0&&<div className="text-sm">진입 과목: {selectedSubjects.join(', ')} <button className="underline" onClick={()=>setSelectedSubjects([])}>과목 제한 해제</button></div>}
                {/* 0. Subject / Unit Tree */}
                <div>
                    <h3 className="text-xs font-bold text-slate-500 uppercase mb-2">과목 및 단원</h3>
                    {/* 교육과정 선택 — 선택한 과정의 과목만 표시 (기본: 현 교육과정 2022) */}
                    <div className="flex gap-1 mb-2 bg-slate-100 p-0.5 rounded-lg">
                        {CURRICULA.map((c) => (
                            <button
                                key={c.id}
                                aria-pressed={curriculum===c.id} onClick={() => {setCurriculum(c.id);setSelectedSubjects([]);setSelectedUnits([]);setSelectedConcepts([]);setSelectedTypes([]);}}
                                className={`flex-1 text-[12px] md:text-[11px] font-bold py-1.5 rounded-md transition-colors ${curriculum === c.id ? 'bg-white text-[#1B7E7A] shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
                            >
                                {c.label.replace(' 교육과정', '')}
                            </button>
                        ))}
                    </div>
                    {/* [교과외] 옛 회차(2006~)에는 부등식의 영역·이중근호처럼 지금은 안 배우는 단원이 있다.
                        기본은 숨김이고, 켜면 '교과외' 표시와 함께 함께 검색된다. */}
                    <label className="flex items-center gap-2 mb-2 px-2 py-1.5 rounded-lg bg-amber-50 border border-amber-200 cursor-pointer" title="옛 기출의 부등식의 영역·이중근호 등 현행 과정에 없는 단원">
                        <button
                            type="button"
                            aria-label="교과외 문항 포함" aria-pressed={includeOffCurriculum} onClick={() => setIncludeOffCurriculum(v => !v)}
                            className={`mt-px w-5 h-5 md:w-3.5 md:h-3.5 shrink-0 border rounded flex items-center justify-center transition-colors ${includeOffCurriculum ? 'bg-amber-500 border-amber-500' : 'border-amber-300 bg-white'}`}
                        >
                            {includeOffCurriculum && <Check size={10} className="text-white" />}
                        </button>
                        <span className="text-[12px] md:text-[11px] leading-snug text-amber-900">
                            <b>교과외 문항 포함</b>
                            <span className="text-amber-700/80"> (옛 단원)</span>
                        </span>
                    </label>
                    <div className="space-y-1">
                        {loadingUnits && <div className="text-xs text-slate-400">로딩중...</div>}
                        {!loadingUnits && treeData.filter((n) => curSubjects.includes(n.subject)).length === 0 && (
                            <div className="text-xs text-slate-400">표시할 과목이 없습니다.</div>
                        )}
                        {curSubjects.map((subj) => treeData.find((n) => n.subject === subj)).filter((node): node is TreeNode => !!node).map((node) => {
                            // Subject selection logic
                            const allUnitsInNode = node.unitNodes.map(un => un.name);
                            const nodeKeys = allUnitsInNode.map(u => unitKey(node.subject, u));
                            const allUnitsSelected = allUnitsInNode.length > 0 && allUnitsInNode.every(u => isUnitOn(node.subject, u));
                            const someUnitsSelected = allUnitsInNode.some(u => isUnitOn(node.subject, u));

                            return (
                                <div key={node.subject} className="space-y-1">
                                    {/* Level 1: Subject Header */}
                                    <div className="flex items-center justify-between group py-1.5 md:py-0">
                                        <div className="flex items-center gap-2.5 md:gap-2">
                                            <button aria-label={`${node.subject} 전체 단원 선택`} aria-pressed={allUnitsSelected}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    if (allUnitsSelected) {
                                                        setSelectedUnits(prev => prev.filter(u => !nodeKeys.includes(u) && !allUnitsInNode.includes(u)));
                                                    } else {
                                                        const newUnits = new Set(selectedUnits.filter(u => !allUnitsInNode.includes(u)));
                                                        nodeKeys.forEach(k => newUnits.add(k));
                                                        setSelectedUnits(Array.from(newUnits));
                                                    }
                                                }}
                                                className={`w-6 h-6 md:w-4 md:h-4 border rounded flex items-center justify-center transition-colors ${allUnitsSelected ? 'bg-[#1B7E7A] border-[#1B7E7A]' :
                                                    someUnitsSelected ? 'bg-[#E8F6F5] border-[#6CC3BF]' : 'border-slate-300'
                                                    }`}
                                            >
                                                {allUnitsSelected && <Check size={12} className="text-white" />}
                                                {!allUnitsSelected && someUnitsSelected && <div className="w-2 h-2 bg-[#3AADA9] rounded-sm" />}
                                            </button>

                                            <button
                                                onClick={() => {
                                                    setTreeData(prev => prev.map(n => n.subject === node.subject ? { ...n, isExpanded: !n.isExpanded } : n));
                                                }}
                                                className="text-base md:text-sm font-bold text-slate-800 hover:text-[#1B7E7A] transition-colors"
                                            >
                                                {node.subject}
                                            </button>
                                        </div>

                                        <button aria-label={`${node.subject} 단원 펼치기`} aria-expanded={node.isExpanded}
                                            onClick={() => {
                                                setTreeData(prev => prev.map(n => n.subject === node.subject ? { ...n, isExpanded: !n.isExpanded } : n));
                                            }}
                                            className="text-slate-400 hover:text-[#3AADA9] p-2 -m-2 md:p-0 md:m-0"
                                        >
                                            {node.isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                                        </button>
                                    </div>

                                    {/* Level 2: Units List */}
                                    {node.isExpanded && (
                                        <div className="pl-4 space-y-1 border-l border-slate-100 ml-2 mt-1">
                                            {node.unitNodes.map(uNode => {
                                                const isUnitSelected = isUnitOn(node.subject, uNode.name);
                                                // [12/22] 거르기에 가려진 태그라도 골라 둔 것이면 같이 보여 준다 — 안 보이는 태그가 검색 조건에 남아 있으면 풀 방법이 없다
                                                // [12/29 대표] 단원 아래에는 유형 이름을 보여 준다(개념 태그 아님). 교과외 유형은 「교과외 문항 포함」을 켰거나 이미 골라 둔 것만
                                                const shownTypes = (typeDefs[uNode.name] || []).filter(t => !t.offcur || includeOffCurriculum || selectedTypes.includes(typeKey(node.subject, uNode.name, t.code)));

                                                return (
                                                    <div key={uNode.name} className="space-y-1">
                                                        <div className="flex items-center justify-between group py-1.5 md:py-0.5">
                                                            <div className="flex items-center gap-2">
                                                                <button
                                                                    onClick={() => {
                                                                        toggleUnit(node.subject, uNode.name);
                                                                    }}
                                                                    className={`w-5 h-5 md:w-3.5 md:h-3.5 border rounded flex items-center justify-center transition-colors ${isUnitSelected ? 'bg-[#3AADA9] border-[#3AADA9]' : 'border-slate-300'}`}
                                                                >
                                                                    {isUnitSelected && <Check size={10} className="text-white" />}
                                                                </button>
                                                                <button
                                                                    onClick={() => {
                                                                        setTreeData(prev => prev.map(n => n.subject === node.subject ? {
                                                                            ...n,
                                                                            unitNodes: n.unitNodes.map(un => un.name === uNode.name ? { ...un, isExpanded: !un.isExpanded } : un)
                                                                        } : n));
                                                                    }}
                                                                    className={`text-sm md:text-xs flex-1 text-left ${isUnitSelected ? 'text-[#166B68] font-bold' : 'text-slate-600'} hover:text-[#3AADA9] transition-colors`}
                                                                >
                                                                    {uNode.name}
                                                                    {uNode.offCurriculum && (
                                                                        <span className="ml-1 align-middle text-[9px] font-bold text-amber-700 bg-amber-100 border border-amber-200 px-1 py-px rounded">
                                                                            교과외
                                                                        </span>
                                                                    )}
                                                                </button>
                                                            </div>
                                                            {shownTypes.length > 0 && (
                                                                <button
                                                                    onClick={() => {
                                                                        setTreeData(prev => prev.map(n => n.subject === node.subject ? {
                                                                            ...n,
                                                                            unitNodes: n.unitNodes.map(un => un.name === uNode.name ? { ...un, isExpanded: !un.isExpanded } : un)
                                                                        } : n));
                                                                    }}
                                                                    className="text-slate-300 hover:text-[#6CC3BF]"
                                                                >
                                                                    {uNode.isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                                                </button>
                                                            )}
                                                        </div>

                                                        {/* Level 3: 유형 목록 */}
                                                        {uNode.isExpanded && shownTypes.length > 0 && (
                                                            <div className="pl-5 space-y-1 border-l border-slate-50 ml-1.5 mb-2">
                                                                {shownTypes.map(t => {
                                                                    const k = typeKey(node.subject, uNode.name, t.code);
                                                                    const on = selectedTypes.includes(k);
                                                                    return (
                                                                    <label key={k} className="flex items-center gap-2 cursor-pointer group py-0.5">
                                                                        <div className={`w-3 h-3 shrink-0 border rounded flex items-center justify-center transition-colors ${on ? 'bg-[#3AADA9] border-[#3AADA9]' : 'border-slate-200 group-hover:border-[#6CC3BF]'}`}>
                                                                            {on && <Check size={8} className="text-white" />}
                                                                        </div>
                                                                        <input
                                                                            type="checkbox"
                                                                            className="hidden"
                                                                            checked={on}
                                                                            onChange={() => toggleSelection(selectedTypes, k, setSelectedTypes)}
                                                                        />
                                                                        <span className={`text-[12px] md:text-[11px] ${on ? 'text-[#1B7E7A] font-medium' : 'text-slate-500'}`}>
                                                                            {t.name}{t.offcur && <span className="ml-1 text-[9px] font-bold text-amber-700">교과외</span>}
                                                                        </span>
                                                                    </label>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* 1. Difficulty (1-10) */}
                <div>
                    <h3 className="text-xs font-bold text-slate-500 uppercase mb-4 flex justify-between">
                        <span>난이도</span>
                        <span className="text-[#1B7E7A] font-normal">
                            {selectedDifficulty.length > 0 ? (
                                selectedDifficulty.length === 10 ? '전체' :
                                    selectedDifficulty.length === 1 ? selectedDifficulty[0] :
                                    `${Math.min(...selectedDifficulty.map(Number))} ~ ${Math.max(...selectedDifficulty.map(Number))}`
                            ) : '선택 안함'}
                        </span>
                    </h3>
                    <div className="grid grid-cols-5 gap-2 px-1">
                        {Array.from({ length: 10 }, (_, i) => i + 1).map(num => {
                            const strNum = num.toString();
                            const isSelected = selectedDifficulty.includes(strNum);
                            return (
                                <button
                                    key={num}
                                    onClick={() => pickDifficulty(num)}
                                    className={`h-8 text-xs rounded border transition-all font-bold ${isSelected
                                        ? 'bg-[#1B7E7A] text-white border-[#1B7E7A] shadow-sm'
                                        : 'bg-white text-slate-600 border-slate-200 hover:border-[#9ED8D4]'
                                        }`}
                                >
                                    {num}
                                </button>
                            );
                        })}
                    </div>
                </div>
            </div>
        </div>
    );
}
