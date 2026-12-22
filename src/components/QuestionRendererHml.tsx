'use client';

// [12/22] QuestionRenderer 의 HML 본문 길(DOMParser 파싱·표·수식)만 떼어 낸 파일.
//   시험지출제·유사·사다리·해설 창은 캡쳐 그림만 그려서 이 코드를 쓰지 않는다 — katex(gzip 약 76KB)·hwp-to-latex 를
//   그 화면 번들에서 빼려고 QuestionRenderer 가 next/dynamic 으로 필요할 때만 불러온다(관리자·예상문제·프린트변형).
//   내용은 옮기기만 했고 바꾸지 않았다. katex CSS 는 QuestionRenderer.tsx 에 그대로 둔다(늦게 붙어 수식이 깨져 보이는 것 방지).
import React, { useMemo, useState } from 'react';
import katex from 'katex';
import { convertHwpEqToLatex } from '@/lib/hwp-to-latex';
import LazyImage from './QuestionLazyImage';

export default function QuestionRendererHml({ cleanXml, extractedImages }: { cleanXml: string, extractedImages: Map<string, string> }) {
    const content = useMemo(() => {
        try {
            const parser = new DOMParser();
            // Wrap to ensure validity
            const doc = parser.parseFromString(`<root>${cleanXml}</root>`, "text/xml");

            // We iterate ONLY root-level paragraphs to prevent redundant rendering of nested table content
            const root = doc.documentElement;
            const rootElements = Array.from(root.children).filter(el => {
                const name = el.nodeName.toUpperCase().replace('HP:', '');
                return ['P', 'TABLE', 'TABLE', 'PICTURE', 'EQUATION'].includes(name);
            });

            if (rootElements.length === 0 && root.childNodes.length > 0) {
                // If no recognized elements but has content, might be a single text run or weird structure
                // Fallback: render everything as a generic block
                rootElements.push(...Array.from(root.children));
            }

            if (rootElements.length === 0) {
                return (
                    <div className="text-gray-500 italic p-4 border border-dashed rounded text-center">
                        표시할 내용이 없습니다. (HML 구조 확인 필요)
                    </div>
                );
            }

            const elements = rootElements.map((el, idx) => {
                const name = el.nodeName.toUpperCase().replace('HP:', '');
                const nodes = Array.from(el.childNodes);
                const role = (el as Element).getAttribute('data-hml-style') || '';
                const align = (el as Element).getAttribute('data-hml-align');
                const isBox = role.startsWith('BOX_');

                let className = "mb-2 leading-relaxed text-gray-900 min-h-[1.5em] break-words";
                if (isBox) {
                    className += " border-2 border-slate-300 bg-slate-50 p-4 my-4 rounded-md shadow-inner font-medium text-slate-800";
                    if (role === 'BOX_BOGI') className += " bg-gray-50 border-gray-400";
                    if (role === 'BOX_JOKUN') className += " bg-brand-50/30 border-brand-200 dotted";
                }

                const style: React.CSSProperties = {};
                if (align) {
                    if (align === 'Center') style.textAlign = 'center';
                    else if (align === 'Right') style.textAlign = 'right';
                    else if (align === 'Justify') style.textAlign = 'justify';
                }

                // If it's a TABLE, handle it specially even if at root
                if (name === 'TABLE') {
                    return <TextRun key={idx} node={el} extractedImages={extractedImages} />;
                }

                return (
                    <div key={idx} className={className} style={style}>
                        {nodes.map((node, nIdx) => {
                            const nName = node.nodeName.toUpperCase().replace('HP:', '');
                            if (node.nodeType === 3 || nName === 'TEXT' || nName === 'RUN' || nName === 'T') {
                                return <TextRun key={nIdx} node={node} extractedImages={extractedImages} />;
                            }
                            return <TextRunInner key={nIdx} node={node} extractedImages={extractedImages} />;
                        })}
                    </div>
                );
            });

            return (
                <>
                    {elements}
                </>
            );

        } catch (e) {
            console.error("Render Error", e);
            return <div className="text-red-500">렌더링 중 오류가 발생했습니다.</div>;
        }
    }, [cleanXml, extractedImages]);
    return <>{content}</>;
}

// Subcomponent to handle Text/Equation/Image nodes recursively
function TextRun({ node, extractedImages }: { node: ChildNode, extractedImages: Map<string, string> }) {
    const children = Array.from(node.childNodes);
    const elements: JSX.Element[] = [];

    const processChild = (child: ChildNode, i: number) => {
        const cName = child.nodeName.toUpperCase().replace('HP:', '');

        if (child.nodeType === 3) {
            let text = child.textContent || '';
            text = text.replace(/(수식|그림|표)입니다\.?\s*/g, '').replace(/\[(수식|그림|표)\]\s*/g, '');
            if (text) elements.push(<React.Fragment key={i}>{text}</React.Fragment>);
        }
        else if (cName === 'T' || cName === 'TEXT' || cName === 'CHAR') {
            let text = child.textContent || '';
            text = text.replace(/(수식|그림|표)입니다\.?\s*/g, '').replace(/\[(수식|그림|표)\]\s*/g, '');
            if (text) elements.push(<React.Fragment key={i}>{text}</React.Fragment>);
        }
        else if (cName === 'EQUATION') {
            elements.push(<EquationRenderer key={i} node={child as Element} extractedImages={extractedImages} />);
        }
        else if (cName === 'PICTURE' || cName === 'hp:pic') {
            const imageNode = Array.from((child as Element).getElementsByTagName('*'))
                .find(n => n.nodeName === 'IMAGE' || n.nodeName === 'hp:img' || n.nodeName === 'hp:binData');

            if (imageNode) {
                const binId = (imageNode as Element).getAttribute('BinItem') ||
                    (imageNode as Element).getAttribute('BinData') ||
                    (imageNode as Element).getAttribute('hp:binData') ||
                    imageNode.textContent;

                if (binId && extractedImages.has(binId)) {
                    const src = extractedImages.get(binId)!;
                    if (src.startsWith('LAZY_ID:')) {
                        elements.push(
                            <LazyImage
                                key={i}
                                lazyInfo={src}
                                alt="Visual Content"
                                className="inline-block w-full my-2 rounded shadow-sm align-middle"
                            />
                        );
                    } else {
                        elements.push(
                            <img
                                key={i}
                                src={src}
                                alt="Visual Content"
                                className="inline-block w-full my-2 rounded shadow-sm align-middle"
                            />
                        );
                    }
                }
            }
        }
        else if (cName === 'TABLE' || cName === 'hp:table') {
            const rows = Array.from((child as Element).getElementsByTagName('ROW').length > 0 ? (child as Element).getElementsByTagName('ROW') : (child as Element).getElementsByTagName('hp:tr'));
            if (rows.length === 0) {
                const allRows = Array.from((child as Element).getElementsByTagName('*')).filter(n => n.nodeName === 'ROW' || n.nodeName === 'hp:tr');
                rows.push(...(allRows as Element[]));
            }
            const width = (child as Element).getAttribute('Width') || 'auto';
            elements.push(
                <table key={i} className="border-collapse my-2" style={{ width: width !== 'auto' ? '100%' : 'auto' }}>
                    <tbody>
                        {rows.map((rowNode, rIdx) => {
                            const cells = Array.from((rowNode as Element).getElementsByTagName('CELL').length > 0 ? (rowNode as Element).getElementsByTagName('CELL') : (rowNode as Element).getElementsByTagName('hp:tc'));
                            return (
                                <tr key={rIdx}>
                                    {cells.map((cellNode, cIdx) => {
                                        const cell = cellNode as Element;
                                        const colSpan = parseInt(cell.getAttribute('ColSpan') || '1');
                                        const rowSpan = parseInt(cell.getAttribute('RowSpan') || '1');
                                        const cellStyle: React.CSSProperties = { border: '1px solid #94a3b8', padding: '4px', verticalAlign: 'top', minWidth: '20px' };

                                        const borderXmlBase64 = cell.getAttribute('data-hml-border-xml');
                                        if (borderXmlBase64) {
                                            try {
                                                const borderXml = atob(borderXmlBase64);
                                                const bp = new DOMParser();
                                                const bDoc = bp.parseFromString(borderXml, "text/xml");
                                                cellStyle.border = 'none';
                                                ['Top', 'Bottom', 'Left', 'Right'].forEach(side => {
                                                    const node = bDoc.getElementsByTagName(side.toUpperCase() + 'BORDER')[0];
                                                    if (node) {
                                                        const type = node.getAttribute('Type');
                                                        const widthStr = node.getAttribute('Width');
                                                        const colorNum = node.getAttribute('Color');
                                                        const mapping: any = { 'None': 'none', 'Solid': 'solid', 'Dot': 'dotted', 'Dash': 'dashed', 'Double': 'double' };
                                                        const style = mapping[type || 'Solid'] || 'solid';
                                                        let width = '1px';
                                                        if (widthStr && widthStr.includes('mm')) width = widthStr;
                                                        else if (widthStr) width = `${parseInt(widthStr) / 100}px`;
                                                        let color = '#94a3b8';
                                                        if (colorNum) {
                                                            const num = parseInt(colorNum);
                                                            color = `rgb(${num & 0xFF},${(num >> 8) & 0xFF},${(num >> 16) & 0xFF})`;
                                                        }
                                                        (cellStyle as any)[`border${side}`] = `${width} ${style} ${color}`;
                                                    }
                                                });
                                            } catch (e) { }
                                        }

                                        const pNodes = Array.from(cell.getElementsByTagName('P').length > 0 ? cell.getElementsByTagName('P') : cell.getElementsByTagName('hp:p'));
                                        return (
                                            <td key={cIdx} style={cellStyle} colSpan={colSpan} rowSpan={rowSpan}>
                                                {pNodes.map((p, pIdx) => (
                                                    <div key={pIdx} className="min-h-[1em]">
                                                        {Array.from(p.childNodes).map((node, nodeIdx) => (
                                                            <TextRunInner key={nodeIdx} node={node} extractedImages={extractedImages} />
                                                        ))}
                                                    </div>
                                                ))}
                                            </td>
                                        );
                                    })}
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            );
        }
        else if (cName === 'hp:ctrl' || cName === 'RUN') {
            Array.from(child.childNodes).forEach((cc, cci) => processChild(cc, i * 100 + cci));
        }
    };

    children.forEach((child, i) => processChild(child, i));
    return <>{elements}</>;
};

/**
 * Unified Equation Renderer
 * Always prioritize SVG (MathJax Vector) if available via mathId.
 */
function EquationRenderer({ node, extractedImages }: { node: Element, extractedImages: Map<string, string> }) {
    const [renderError, setRenderError] = useState(false);
    const mathId = node.getAttribute('data-hml-math-id');
    const scriptNode = Array.from(node.childNodes).find(n => {
        const name = n.nodeName.toUpperCase().replace('HP:', '');
        return name === 'SCRIPT';
    });

    let script = (scriptNode?.textContent || node.textContent || '').trim();
    script = script.replace(/(수식|그림|표)입니다\.?\s*/g, '').replace(/\[(수식|그림|표)\]\s*/g, '').trim();

    if (!script) return null;
    const latex = convertHwpEqToLatex(script);

    // 1. Try pre-rendered SVG (PRIORITIZE data-uri over storage_path)
    if (mathId && extractedImages.has(mathId) && !renderError) {
        const src = extractedImages.get(mathId)!;
        if (src.startsWith('LAZY_ID:')) {
            return (
                <LazyImage
                    lazyInfo={src}
                    alt="Equation"
                    className="inline-block mx-0.5 align-middle max-h-[2.5em] w-auto h-auto scale-[1.25] origin-center"
                    style={{ verticalAlign: '-0.25em' }}
                />
            );
        }
        return (
            <img
                src={src}
                alt="Equation"
                onError={() => {
                    console.warn(`SVG load failed for ${mathId}, falling back to KaTeX.`);
                    setRenderError(true);
                }}
                title={`수식 (V22): ${latex}\n원본: ${script}`}
                className="inline-block mx-0.5 align-middle max-h-[2.5em] w-auto h-auto scale-[1.25] origin-center"
                style={{ verticalAlign: '-0.25em' }}
            />
        );
    }

    // 2. Fallback to LaTeX (KaTeX) - High Reliability
    try {
        const html = katex.renderToString(latex, { throwOnError: true, displayMode: false });
        return (
            <span
                dangerouslySetInnerHTML={{ __html: html }}
                title={`수식 (KaTeX Fallback): ${latex}\n원본: ${script}`}
                className="inline-block mx-1 align-middle scale-[1.15] origin-center font-medium"
                style={{ verticalAlign: '-0.15em', fontWeight: 600 }}
            />
        );
    } catch (e) {
        console.error("Equation Render Fatal Error:", latex, e);
        return <code className="bg-red-50 text-red-500 border border-red-200 px-1 rounded">{latex}</code>;
    }
}

function TextRunInner({ node, extractedImages }: { node: ChildNode, extractedImages: Map<string, string> }) {
    const nName = node.nodeName.toUpperCase().replace('HP:', '');
    if (nName === 'TEXT' || nName === 'RUN' || nName === 'T' || nName === 'CHAR') {
        return <TextRun node={node} extractedImages={extractedImages} />;
    }
    if (nName === 'EQUATION') {
        return <EquationRenderer node={node as Element} extractedImages={extractedImages} />;
    }
    return null;
}
