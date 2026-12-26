'use client';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { DEFAULT_TEMPLATE_ID, templateDefaults, type ExamTemplate, searchTemplates, recommendTemplate, templatePlace } from '@/lib/hml-v2/templateShared';

export type TemplateChoice = { id: string; inputs: Record<string, string> };

interface ConfigModalProps {
    onClose: () => void;
    onConfirm: (title: string, questionsPerColumn: number, showSource: boolean, showPoints: boolean, template: TemplateChoice) => void;
    isGenerating: boolean;
    onDraftChange?: (title:string, questionsPerColumn:number) => void;
    initialTitle?: string;
    initialQuestionsPerColumn?: number;
    initialShowSource?: boolean;
    initialShowPoints?: boolean;
    // [12/24 대표] 양식 선택 — 고를 수 있는 양식이 둘 이상일 때만 칸이 보인다
    templates?: ExamTemplate[];
    initialTemplate?: TemplateChoice;
    questions?: { subject?: string | null; question_type?: string | null; school?: string | null; region?: string | null; district?: string | null }[];
    // [12/26 대표] 학교 양식은 이용권 구매자만 — 지금 쓸 수 있는 이용권(강사 이용권·시험대비권·1장권). null = 없음, undefined = 아직 모름(서버가 다시 확인한다)
    schoolPass?: 'teacher' | 'exam' | 'sheet' | null;
    onNeedPass?: () => void;
}

export default function ConfigModal({ onClose, onConfirm, isGenerating, initialTitle = '', initialQuestionsPerColumn = 2, initialShowSource = true, initialShowPoints = false, onDraftChange, templates = [], initialTemplate, questions = [], schoolPass, onNeedPass }: ConfigModalProps) {
    const [title, setTitle] = useState(initialTitle);
    const [questionsPerColumn, setQuestionsPerColumn] = useState(initialQuestionsPerColumn);
    const [showSource, setShowSource] = useState(initialShowSource);
    const [showPoints, setShowPoints] = useState(initialShowPoints);   // [12/23 대표] 배점 표시 — 기본 꺼짐

    const [templateId, setTemplateId] = useState(templates.some(t => t.id === initialTemplate?.id) ? initialTemplate!.id : DEFAULT_TEMPLATE_ID);
    // 양식마다 적은 값을 따로 기억한다(양식을 바꿨다 돌아와도 남는다). 처음 고를 때는 담은 문항에서 센 값으로 채운다.
    const [inputsById, setInputsById] = useState<Record<string, Record<string, string>>>(() => {
        const t = templates.find(x => x.id === initialTemplate?.id);
        if (!t) return {};
        const counted = templateDefaults(t, questions), kept = { ...initialTemplate!.inputs };
        // 지난번에 적어 둔 문항 수가 지금 담은 문항 수와 안 맞으면(만들다 말고 문항을 넣고 뺀 경우) 다시 센 값을 쓴다
        if (kept.nChoice != null && Number(kept.nChoice) + Number(kept.nEssay) !== questions.length) { delete kept.nChoice; delete kept.nEssay; }
        return { [t.id]: { ...counted, ...kept } };
    });
    const template = templates.find(t => t.id === templateId);
    const inputs = inputsById[templateId] || {};
    const locked = !!template?.paidOnly && schoolPass === null;   // 학교 양식을 골랐는데 이용권이 없다
    const pickTemplate = (id: string) => {
        const t = templates.find(x => x.id === id);
        if (t && !inputsById[id]) setInputsById(p => ({ ...p, [id]: templateDefaults(t, questions) }));
        setTemplateId(id);
    };
    // [12/25 대표] 양식이 많으면(학교 수백 곳) 늘어놓지 않고 학교 이름으로 찾는다. 담은 문항의 학교 양식은 먼저 권한다.
    const [tplQuery, setTplQuery] = useState('');
    const tplHits = searchTemplates(templates, tplQuery);
    const recommended = recommendTemplate(templates, questions);
    const setInput = (key: string, value: string) => setInputsById(p => ({ ...p, [templateId]: { ...(p[templateId] || {}), [key]: value } }));

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!title.trim()) return;
        if (locked) { onNeedPass?.(); return; }
        onConfirm(title, questionsPerColumn, showSource, showPoints, { id: templateId, inputs });
    };

    return (
        <div role="dialog" aria-modal="true" aria-label="시험지 설정" className="rd rd-overlay">
            <div className="rd-modal rd-modal-sm">
                <div className="rd-sheet-handle" />
                <div className="rd-modal-head">
                    <h3 className="rd-modal-title">시험지 설정</h3>
                    <button
                        aria-label="시험지 설정 닫기" onClick={onClose}
                        disabled={isGenerating}
                        className="rd-modal-x"
                    >
                        <X size={20} />
                    </button>
                </div>

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                    <div className="rd-modal-body">
                    <div className="rd-field">
                        <label className="rd-field-label">
                            시험지 제목
                        </label>
                        <input
                            aria-label="시험지 제목" type="text"
                            maxLength={100}
                            value={title}
                            onChange={(e) => {setTitle(e.target.value);onDraftChange?.(e.target.value,questionsPerColumn);}}
                            placeholder="예: 공통수학2 기말고사 대비"
                            className="rd-input"
                            autoFocus
                        />
                        <p className="rd-help">
                            만든 시험지는 보관함에 저장한 뒤 한글(HML)·PDF로 받을 수 있습니다.
                        </p>
                    </div>

                    {templates.length > 1 && (
                    <div className="rd-field">
                        <label className="rd-field-label">양식{templates.length > 4 && <span className="rd-tpl-badge">학교 양식은 이용권 전용</span>}</label>
                        {templates.length <= 4 ? (
                        <div className="rd-seg">
                            {templates.map((t) => (
                                <button key={t.id} type="button" aria-pressed={templateId === t.id} onClick={() => pickTemplate(t.id)}>
                                    {t.name}
                                </button>
                            ))}
                        </div>
                        ) : (
                        <div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 14px', borderRadius: 14, background: 'var(--rd-tint)' }}>
                                <span style={{ minWidth: 0, fontWeight: 700 }}>{template?.name || '수학ETF 기본'}{template && templatePlace(template) && <span style={{ marginLeft: 8, fontSize: 13, fontWeight: 500, color: 'var(--rd-sub)' }}>{templatePlace(template)}</span>}</span>
                                {templateId !== DEFAULT_TEMPLATE_ID && <button type="button" className="rd-btn rd-btn-gray" style={{ minHeight: 36, padding: '0 12px', fontSize: 13, flex: 'none' }} onClick={() => pickTemplate(DEFAULT_TEMPLATE_ID)}>기본 양식으로</button>}
                            </div>
                            {recommended && recommended.id !== templateId && (
                                <button type="button" onClick={() => pickTemplate(recommended.id)} style={{ display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 8, padding: '10px 14px', border: '1px solid var(--rd-line)', borderRadius: 14, background: '#fff', font: 'inherit', fontSize: 14, textAlign: 'left', cursor: 'pointer' }}>
                                    <span>담은 문제의 학교 양식 <b>{recommended.name}</b>{templatePlace(recommended) && <span style={{ marginLeft: 6, color: 'var(--rd-sub)' }}>{templatePlace(recommended)}</span>}</span>
                                    <span style={{ flex: 'none', fontWeight: 700, color: 'var(--rd-ink)' }}>이 양식 쓰기</span>
                                </button>
                            )}
                            <input aria-label="학교 양식 찾기" type="search" className="rd-input" style={{ marginTop: 8 }} placeholder="학교 이름으로 양식 찾기 — 예: 경기고" value={tplQuery} onChange={(e) => setTplQuery(e.target.value)}
                                onKeyDown={(e) => {   // Enter 는 시험지를 만들지 않고 맨 위 결과를 고른다(이 칸은 설정 폼 안에 있다)
                                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                                    e.preventDefault();
                                    if (tplHits[0]) { pickTemplate(tplHits[0].id); setTplQuery(''); }
                                }} />
                            {tplQuery.trim() && (
                                <ul role="listbox" aria-label="찾은 양식" style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, border: '1px solid var(--rd-line)', borderRadius: 14, overflow: 'hidden' }}>
                                    {tplHits.length === 0 && <li style={{ padding: '12px 14px', fontSize: 14, color: 'var(--rd-sub)' }}>이 이름의 학교 양식은 아직 없습니다.</li>}
                                    {tplHits.map((t, i) => (
                                        <li key={t.id} style={i ? { borderTop: '1px solid var(--rd-line)' } : undefined}>
                                            <button type="button" role="option" aria-selected={t.id === templateId} onClick={() => { pickTemplate(t.id); setTplQuery(''); }} style={{ display: 'flex', width: '100%', justifyContent: 'space-between', gap: 10, padding: '12px 14px', border: 0, background: t.id === templateId ? 'var(--rd-tint)' : '#fff', font: 'inherit', fontSize: 15, textAlign: 'left', cursor: 'pointer' }}>
                                                <b>{t.name}</b><span style={{ fontSize: 13, color: 'var(--rd-sub)' }}>{templatePlace(t)}</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                        )}
                        {template && <p className="rd-help">{template.desc}</p>}
                        {locked && (
                            <div className="rd-tpl-lock" role="status">
                                <p><b>학교 양식은 이용권 회원 전용입니다.</b> 시험지 1장권·시험대비권·강사 이용권 중 하나가 있으면 바로 쓸 수 있습니다.</p>
                                <button type="button" className="rd-btn rd-btn-primary" onClick={() => onNeedPass?.()}>이용권 보기</button>
                            </div>
                        )}
                        {template?.paidOnly && (schoolPass === 'exam' || schoolPass === 'sheet') && (
                            <p className="rd-help">학교 양식 시험지는 {schoolPass === 'exam' ? '시험대비권 1건' : '시험지 1장권 1장'}을 씁니다.</p>
                        )}
                        {template && !locked && template.inputs.length > 0 && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10, marginTop: 10 }}>
                                {template.inputs.map((inp) => (
                                    <label key={inp.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                                        <span style={{ fontWeight: 600 }}>{inp.label}</span>
                                        {inp.kind === 'select' ? (
                                            <select aria-label={inp.label} className="rd-input" value={inputs[inp.key] || ''} onChange={(e) => setInput(inp.key, e.target.value)}>
                                                <option value="">비움</option>
                                                {inp.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                                            </select>
                                        ) : (
                                            <input aria-label={inp.label} type="text" inputMode={inp.numeric ? 'numeric' : undefined} className="rd-input" maxLength={inp.maxLength} placeholder={inp.placeholder}
                                                value={inputs[inp.key] || ''} onChange={(e) => setInput(inp.key, e.target.value)} />
                                        )}
                                    </label>
                                ))}
                            </div>
                        )}
                        {template && !locked && template.inputs.length > 0 && (
                            <p className="rd-help">
                                {template.subjectCodes && Object.keys(template.subjectCodes).length > 0 && <>과목코드: {Object.entries(template.subjectCodes).map(([s, c]) => `${s} ${c}`).join(' · ')}. </>}
                                비운 칸은 빈칸으로 찍혀 손으로 적을 수 있습니다.
                            </p>
                        )}
                    </div>
                    )}

                    <div className="rd-field">
                        <label className="rd-field-label">
                            열당 문제 수
                        </label>
                        <div className="rd-seg">
                            {[1, 2, 3].map((n) => (
                                <button
                                    key={n}
                                    type="button" aria-pressed={questionsPerColumn === n}
                                    onClick={() => {setQuestionsPerColumn(n);onDraftChange?.(title,n);}}
                                >
                                    {n}문제
                                </button>
                            ))}
                        </div>
                        <p className="rd-help">
                            한 열(단)에 배치할 문제 수를 선택하세요.
                        </p>
                    </div>

                    <div className="rd-field">
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                            <input
                                type="checkbox" aria-label="출처 표시"
                                checked={showSource}
                                onChange={(e) => setShowSource(e.target.checked)}
                                style={{ width: 18, height: 18, accentColor: '#497AB7' }}
                            />
                            <span className="rd-field-label" style={{ margin: 0 }}>출처 표시</span>
                        </label>
                        <p className="rd-help">
                            문제마다 바로 위에 출처를 한 줄로 넣습니다. 예: [출처] ○○고등학교 2025 2학기 기말 공통수학2 17번
                        </p>
                    </div>

                    <div className="rd-field">
                        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                            <input
                                type="checkbox" aria-label="배점 표시"
                                checked={showPoints}
                                onChange={(e) => setShowPoints(e.target.checked)}
                                style={{ width: 18, height: 18, accentColor: '#497AB7' }}
                            />
                            <span className="rd-field-label" style={{ margin: 0 }}>배점 표시</span>
                        </label>
                        <p className="rd-help">
                            원래 시험의 배점을 출처 뒤에 붙입니다. 예: [출처] ○○고등학교 2025 2학기 기말 공통수학2 17번 [4.0점]. 배점이 확인된 문제에만 표시됩니다.
                        </p>
                    </div>
                    </div>

                    <div className="rd-modal-foot">
                        <button
                            type="button"
                            aria-label="시험지 설정 닫기" onClick={onClose}
                            disabled={isGenerating}
                            className="rd-btn rd-btn-gray"
                        >
                            취소
                        </button>
                        <button
                            type="submit"
                            disabled={!title.trim() || isGenerating}
                            className="rd-btn rd-btn-primary"
                        >
                            {isGenerating ? '생성 중...' : locked ? '이용권 보고 만들기' : '시험지 생성하기'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
