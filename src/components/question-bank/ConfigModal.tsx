'use client';

import React, { useState } from 'react';
import { X } from 'lucide-react';
import { DEFAULT_TEMPLATE_ID, templateDefaults, type ExamTemplate } from '@/lib/hml-v2/templates';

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
    questions?: { subject?: string | null; question_type?: string | null }[];
}

export default function ConfigModal({ onClose, onConfirm, isGenerating, initialTitle = '', initialQuestionsPerColumn = 2, initialShowSource = true, initialShowPoints = false, onDraftChange, templates = [], initialTemplate, questions = [] }: ConfigModalProps) {
    const [title, setTitle] = useState(initialTitle);
    const [questionsPerColumn, setQuestionsPerColumn] = useState(initialQuestionsPerColumn);
    const [showSource, setShowSource] = useState(initialShowSource);
    const [showPoints, setShowPoints] = useState(initialShowPoints);   // [12/23 대표] 배점 표시 — 기본 꺼짐

    const [templateId, setTemplateId] = useState(templates.some(t => t.id === initialTemplate?.id) ? initialTemplate!.id : DEFAULT_TEMPLATE_ID);
    // 양식마다 적은 값을 따로 기억한다(양식을 바꿨다 돌아와도 남는다). 처음 고를 때는 담은 문항에서 센 값으로 채운다.
    const [inputsById, setInputsById] = useState<Record<string, Record<string, string>>>(() => {
        const t = templates.find(x => x.id === initialTemplate?.id);
        return t ? { [t.id]: { ...templateDefaults(t, questions), ...initialTemplate!.inputs } } : {};
    });
    const template = templates.find(t => t.id === templateId);
    const inputs = inputsById[templateId] || {};
    const pickTemplate = (id: string) => {
        const t = templates.find(x => x.id === id);
        if (t && !inputsById[id]) setInputsById(p => ({ ...p, [id]: templateDefaults(t, questions) }));
        setTemplateId(id);
    };
    const setInput = (key: string, value: string) => setInputsById(p => ({ ...p, [templateId]: { ...(p[templateId] || {}), [key]: value } }));

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!title.trim()) return;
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
                            무료·시험지 1장권·시험대비권·강사 이용권 모두 보관함에 저장한 뒤 한글(HML)·PDF로 받을 수 있습니다.
                        </p>
                    </div>

                    {templates.length > 1 && (
                    <div className="rd-field">
                        <label className="rd-field-label">양식</label>
                        {templates.length <= 4 ? (
                        <div className="rd-seg">
                            {templates.map((t) => (
                                <button key={t.id} type="button" aria-pressed={templateId === t.id} onClick={() => pickTemplate(t.id)}>
                                    {t.name}
                                </button>
                            ))}
                        </div>
                        ) : (
                        <select aria-label="양식" className="rd-input" value={templateId} onChange={(e) => pickTemplate(e.target.value)}>
                            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                        )}
                        {template && <p className="rd-help">{template.desc}</p>}
                        {template && template.inputs.length > 0 && (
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
                        {template && template.inputs.length > 0 && (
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
                            {isGenerating ? '생성 중...' : '시험지 생성하기'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
