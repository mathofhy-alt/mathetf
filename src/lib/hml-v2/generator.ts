import { createHash } from 'node:crypto';
import { escapeXml } from './validate';
/**
 * HML V2 Generator (Surgical String Splicing Implementation)
 * 
 * Strategy: Perform string-level replacement of {{CONTENT_HERE}} 
 * and surgical insertion of binary data into HEAD/TAIL.
 * This ensures no DOM transformation or namespace corruption occurs to the template.
 */

import { DOMParser, XMLSerializer } from 'xmldom';
import * as fs from 'fs';
import * as path from 'path';
import type { GenerateResult, DbQuestionImage, QuestionWithImages } from './types';

export function generateHmlFromTemplate(
    templateContent: string,
    questionsWithImages: QuestionWithImages[],
    options?: { title?: string; date?: string; questionsPerColumn?: number; extraLinesPerQuestion?: number; fields?: Record<string, string>;
        // [12/24] 학교 양식 — 지면이 기본 양식과 다를 때의 단 용량(줄)과 문항 높이 배율(단이 좁으면 문항이 길어진다)
        layout?: { page1Lines: number; columnLines: number; lineScale?: number } }
): GenerateResult {

    console.log(`[HML-V2 Surgical Generator] Processing ${questionsWithImages.length} questions`);

    // [METADATA INJECTION] Replace {{TITLE}} and {{DATE}}
    if (options) {
        if (options.title) {
            // Simple replaceAll equivalent
            templateContent = templateContent.split('{{TITLE}}').join(escapeXml(options.title));
            templateContent = templateContent.replace(/<TITLE>[\s\S]*?<\/TITLE>/, () => `<TITLE>${escapeXml(options.title!)}</TITLE>`);
            console.log(`[HML-V2 Generator] Injected Title: ${options.title}`);
        }
        if (options.date) {
            templateContent = templateContent.split('{{DATE}}').join(escapeXml(options.date));
            console.log(`[HML-V2 Generator] Injected Date: ${options.date}`);
        }
        // [12/24] 양식별 입력 — {{KEY}} 자리에 값을 끼운다(templates.ts templateFields). 기본 양식은 fields 가 없어 그대로다.
        if (options.fields) {
            for (const [k, v] of Object.entries(options.fields)) templateContent = templateContent.split(`{{${k}}}`).join(escapeXml(v));
        }
    }



    // [V47] LAYOUT COMPATIBILITY PATCH
    // The template often has ApplyNextspacingOfLastPara="false", which ignores paragraph bottom margins
    // when they are at the end of a container (like our invisible table cells).
    if (templateContent.includes('ApplyNextspacingOfLastPara="false"')) {
        console.log(`[HML-V2] V47 Patch: Enabling ApplyNextspacingOfLastPara (Global) to allow question spacing.`);
        templateContent = templateContent.replace(/ApplyNextspacingOfLastPara="false"/g, 'ApplyNextspacingOfLastPara="true"');
    }

    const normalize = (s: string) => s.replace(/\s+/g, '').toLowerCase();

    // [V35] ROBUST STYLE DETECTION
    let styleIdToApply = "";
    let targetParaId = "";
    let targetCharId = "";
    let normalParaId = "";

    // [V52] DOM-BASED INJECTION FOR ROBUSTNESS
    const serializer = new XMLSerializer();
    const parser = new DOMParser();
    const templateDoc = parser.parseFromString(templateContent, 'text/xml');

    const validStyles = {
        ParaShape: new Set<string>(),
        CharShape: new Set<string>(),
        Style: new Set<string>(),
        StyleNames: new Map<string, string>(), // Name -> ID
        NormalizedStyleNames: new Map<string, string>(), // Normalized Name -> ID
        StyleParaShapes: new Map<string, string>(), // StyleID -> ParaShapeID
        StyleCharShapes: new Map<string, string>(), // StyleID -> CharShapeID
        BorderFills: new Map<string, string>(), // XML Hash -> ID
        BorderFillIds: new Set<string>(),
        InjectedBorders: [] as { id: string; xml: string }[],
        nextBorderId: 100 // Managed pointer for new IDs
    };

    try {
        const stylesRaw = templateDoc.getElementsByTagName('STYLE');
        const styleEls: { id: string; name: string; ps: string; cs: string; engName?: string; el: Element }[] = [];
        for (let i = 0; i < stylesRaw.length; i++) {
            const el = stylesRaw[i];
            styleEls.push({
                id: el.getAttribute('Id') || '',
                name: el.getAttribute('Name') || '',
                ps: el.getAttribute('ParaShape') || '',
                cs: el.getAttribute('CharShape') || '',
                engName: el.getAttribute('EngName') || '',
                el: el
            });
        }

        const nameKeywords = "(문제|문항|Question|Item|문항_스타일)";
        const normalStyle = styleEls.find(s => s.engName === 'Normal')
            || styleEls.find(s => s.name === '바탕글' || s.name === 'Normal') || styleEls[0];
        const questionStyle = styleEls.find(s => normalize(s.name) === normalize('문항_스타일1'))
            || styleEls.find(s => new RegExp(nameKeywords, "i").test(s.name)) || normalStyle;

        normalParaId = normalStyle.ps;
        styleIdToApply = questionStyle.id;
        targetParaId = questionStyle.ps;
        targetCharId = questionStyle.cs;

        console.log(`[HML-V2] V53 DOM Audit: NormalPS=${normalParaId}, QuestionPS=${targetParaId} (Style ${styleIdToApply})`);

        const mappingTable = templateDoc.getElementsByTagName('MAPPINGTABLE')[0];

        // [V57] COLLECT MAPPINGS EARLY (Before injection) so Glue IDs can inherit base shapes correctly
        if (mappingTable) {
            const collect = (tagName: string, set: Set<string>, nameMap?: Map<string, string>, styleParaMap?: Map<string, string>, styleCharMap?: Map<string, string>) => {
                const elements = mappingTable.getElementsByTagName(tagName);
                for (let i = 0; i < elements.length; i++) {
                    const id = elements[i].getAttribute('Id');
                    const name = elements[i].getAttribute('Name');
                    const paraShape = elements[i].getAttribute('ParaShape');
                    const charShape = elements[i].getAttribute('CharShape');
                    if (id) {
                        set.add(id);
                        if (name && nameMap) {
                            nameMap.set(name, id);
                            validStyles.NormalizedStyleNames.set(normalize(name), id);
                            // console.log(`[HML-V2 STYLE-DB] Style: "${name}" (ID: ${id})`);
                        }
                        if (tagName === 'STYLE' && styleParaMap && paraShape) {
                            styleParaMap.set(id, paraShape);
                        }
                        if (tagName === 'STYLE' && styleCharMap && charShape) {
                            styleCharMap.set(id, charShape);
                        }
                    }
                }
            };
            collect('PARASHAPE', validStyles.ParaShape);
            collect('CHARSHAPE', validStyles.CharShape);
            collect('STYLE', validStyles.Style, validStyles.StyleNames, validStyles.StyleParaShapes, validStyles.StyleCharShapes);
            // [FIX ENDNOTE INVISIBLE] CharShape "14"(흰색/1pt)는 MAPPINGTABLE에 없어도 항상 허용
            validStyles.CharShape.add('14');

            // Collect existing BorderFills to reuse them
            const bfs = mappingTable.getElementsByTagName('BORDERFILL');
            for (let i = 0; i < bfs.length; i++) {
                const bf = bfs[i];
                const id = bf.getAttribute('Id');
                if (id) {
                    const idVal = parseInt(id, 10);
                    if (idVal >= validStyles.nextBorderId) validStyles.nextBorderId = idVal + 1;

                    const cloned = bf.cloneNode(true) as Element;
                    cloned.removeAttribute('Id');
                    const xml = serializer.serializeToString(cloned);
                    validStyles.BorderFills.set(xml, id);
                    validStyles.BorderFillIds.add(id);
                }
            }
        }

        if (mappingTable && targetParaId) {
            const getParaXML = (pid: string) => {
                const list = templateDoc.getElementsByTagName('PARASHAPELIST')[0];
                const paras = (list ? (list as any).getElementsByTagName('PARASHAPE') : []) as any[];
                for (let i = 0; i < paras.length; i++) {
                    if (paras[i].getAttribute('Id') === pid) return paras[i];
                }
                return null;
            };

            const qParaSource = getParaXML(targetParaId);
            const nParaSource = getParaXML(normalParaId) || qParaSource;

            if (qParaSource && nParaSource) {
                const psList = templateDoc.getElementsByTagName('PARASHAPELIST')[0];
                const styleList = templateDoc.getElementsByTagName('STYLELIST')[0];

                const existingPS = (psList ? Array.from(psList.getElementsByTagName('PARASHAPE')) : []) as any[];
                const existingStyles = (styleList ? Array.from(styleList.getElementsByTagName('STYLE')) : []) as any[];

                // [V53/V54] Allocate SEQUENTIAL IDs from the highest existing ones
                const maxPsId = Math.max(...existingPS.map(p => parseInt(p.getAttribute('Id') || '0', 10)));
                const gluePsId = (maxPsId + 1).toString();
                const gutterPsId = (maxPsId + 2).toString();
                const glueChoicePsId = (maxPsId + 3).toString();

                const maxStyleId = Math.max(...existingStyles.map(s => parseInt(s.getAttribute('Id') || '0', 10)));
                const glueStyleId = (maxStyleId + 1).toString();
                const glueStyleName = 'Glued_Question_Style';

                console.log(`[HML-V2] V54 Sequential IDs: PS_Glue=${gluePsId}, PS_Gutter=${gutterPsId}, PS_ChoiceGlue=${glueChoicePsId}, STYLE_Glue=${glueStyleId}`);

                // --- 1. Glue ParaShape (Question) ---
                const psGlue = qParaSource.cloneNode(true) as Element;
                psGlue.setAttribute('Id', gluePsId);
                psGlue.setAttribute('KeepWithNext', 'true');
                psList.appendChild(psGlue);
                validStyles.ParaShape.add(gluePsId);

                // --- 2. Gutter ParaShape (250pt FIXED) ---
                const psGutter = nParaSource.cloneNode(true) as Element;
                psGutter.setAttribute('Id', gutterPsId);
                psGutter.setAttribute('KeepTogether', 'true');
                psGutter.setAttribute('HeadingType', 'None');
                psGutter.setAttribute('Heading', '0');

                let margin = psGutter.getElementsByTagName('PARAMARGIN')[0];
                if (!margin) {
                    margin = templateDoc.createElement('PARAMARGIN');
                    psGutter.insertBefore(margin, psGutter.firstChild);
                }
                margin.setAttribute('LineSpacingType', 'Fixed');
                margin.setAttribute('LineSpacing', '15000'); // [LAYOUT V2] 150pt 풀이 공간 (단당 2문제 고정 레이아웃)

                psList.appendChild(psGutter);
                validStyles.ParaShape.add(gutterPsId);

                // --- 3. Glue ParaShape (Choice) [V54] ---
                const choiceStyleId = validStyles.StyleNames.get('3선지') || normalStyle.id;
                const choicePsId = validStyles.StyleParaShapes.get(choiceStyleId) || normalParaId;
                const choiceParaSource = getParaXML(choicePsId) || nParaSource;
                if (choiceParaSource) {
                    const psChoiceGlue = choiceParaSource.cloneNode(true) as Element;
                    psChoiceGlue.setAttribute('Id', glueChoicePsId);
                    psChoiceGlue.setAttribute('KeepWithNext', 'true');
                    psList.appendChild(psChoiceGlue);
                    validStyles.ParaShape.add(glueChoicePsId);
                }

                // Update Counts
                psList.setAttribute('Count', (existingPS.length + 3).toString());

                // --- 4. Glue Style (Question) [V58: Font Change] ---
                const styleGlue = questionStyle.el.cloneNode(true) as Element;
                styleGlue.setAttribute('Id', glueStyleId);
                styleGlue.setAttribute('ParaShape', gluePsId);
                styleGlue.setAttribute('Name', glueStyleName);

                // Glue changes paragraph layout only; typography comes from the named template style.
                const targetCsId = questionStyle.cs;
                styleGlue.setAttribute('CharShape', targetCsId);

                styleList.appendChild(styleGlue);
                styleList.setAttribute('Count', (existingStyles.length + 1).toString());

                validStyles.Style.add(glueStyleId);
                validStyles.StyleNames.set(glueStyleName, glueStyleId);
                validStyles.StyleParaShapes.set(glueStyleId, gluePsId);
                if (targetCsId) validStyles.StyleCharShapes.set(glueStyleId, targetCsId);

                // Export IDs for paragraph loops
                (validStyles as any).glueStyleId = glueStyleId;
                (validStyles as any).gluePsId = gluePsId;
                (validStyles as any).glueCharShape = targetCsId; // [V58.1] Store for text sanitization
                (validStyles as any).gutterPsId = gutterPsId;
                (validStyles as any).glueChoicePsId = glueChoicePsId;
                (validStyles as any).glueStyleName = glueStyleName;
            }
        }
    } catch (e) {
        console.error(`[HML-V2] V53 DOM injection error:`, e);
    }

    // [V52] Re-serialize templateContent AFTER injections
    templateContent = serializer.serializeToString(templateDoc);



    // 0. Extract Box Patterns from Template
    // templateDoc is already parsed at the top
    const boxPatterns: Record<string, string> = {};
    const tables = Array.from(templateDoc.getElementsByTagName('TABLE'));
    const patternsToRemove: string[] = []; // Store InstIds of tables to remove

    for (const table of tables) {
        const ps = Array.from(table.getElementsByTagName('P'));
        let role = '';

        for (const p of ps) {
            const pText = (p.textContent || '').replace(/\s+/g, '').toLowerCase(); // Normalize whitespace and case
            if (pText.includes('보기박스')) { role = 'BOX_BOGI'; break; }
            if (pText.includes('조건박스')) { role = 'BOX_JOKUN'; break; }
            if (pText.includes('미주박스') || pText.includes('해설박스') || pText.includes('정답박스') || pText.includes('해설') || pText.includes('정답')) {
                role = 'BOX_MIJU'; break;
            }
            if (pText.includes('박스안')) { role = 'BOX_INNER'; break; }
        }

        if (role) {

            // Store the pattern
            boxPatterns[role] = serializer.serializeToString(table);

            // Find InstId for Surgical Removal
            // We search for SHAPEOBJECT specifically to get the InstId
            const so = table.getElementsByTagName('SHAPEOBJECT')[0];
            const instId = so ? so.getAttribute('InstId') : table.getAttribute('InstId');

            if (instId) {
                patternsToRemove.push(instId);
            } else {
                // Fallback: search for any InstId in the table's XML if not found via DOM
                const tableXml = serializer.serializeToString(table);
                const instMatch = tableXml.match(/InstId="(\d+)"/);
                if (instMatch) {
                    patternsToRemove.push(instMatch[1]);
                }
            }
        }
    }

    // [12/24] 단이 좁은 양식 — 상자 견본이 단 폭보다 넓으면 단 안에 들어가게 줄인다.
    //   기본 양식의 비율(단 31041 에 상자 29320·미주 29852)을 그대로 쓴다. 넓을 때만 줄이므로 기본 양식은 그대로다.
    const colWidth = templateColumnWidth(templateContent);
    if (colWidth > 0) {
        for (const role of Object.keys(boxPatterns)) {
            const target = Math.floor(colWidth * (role === 'BOX_MIJU' ? 29852 : 29320) / 31041);
            boxPatterns[role] = shrinkBoxPattern(boxPatterns[role], target, parser, serializer);
        }
    }

    // 1. Surgical Removal of Box Patterns from String (Before content injection)
    let cleanedTemplate = templateContent;
    for (const instId of patternsToRemove) {
        cleanedTemplate = removeTableByInstId(cleanedTemplate, instId);
    }

    // 박스 견본을 지우고 남은 빈 문단/단 나눔은 문서 내용이 아니다.
    // 특히 템플릿 끝의 ColumnBreak 두 개가 미주의 시작 단을 밀어내지 않게 한다.
    const cleanedDoc = parser.parseFromString(cleanedTemplate, 'text/xml');
    for (const section of Array.from(cleanedDoc.getElementsByTagName('SECTION'))) {
        if (!(section.textContent || '').includes('{{CONTENT_HERE}}')) continue;
        removeTrailingEmptyParagraphs(section);
        // 머리 장식은 보존하고 문제 자리 바로 앞의 빈 자리 문단만 제거한다.
        const anchorP = directElements(section, 'P').find(p => (p.textContent || '').includes('{{CONTENT_HERE}}'));
        if (anchorP) {
            let previous = anchorP.previousSibling;
            while (previous) {
                const nextPrevious = previous.previousSibling;
                if ((previous.nodeType === 3 && !(previous.textContent || '').trim())
                    || (previous.nodeType === 1 && isEmptyParagraph(previous as Element))) {
                    section.removeChild(previous);
                } else break;
                previous = nextPrevious;
            }
        }
    }
    cleanedTemplate = serializer.serializeToString(cleanedDoc);


    // 3. Build Full Content XML (Using DOM construction for each question)
    let combinedContentXmlFull = '';
    const allImages: { originalId: string; newId: number; image: DbQuestionImage }[] = [];
    const imageHashMap = new Map<string, string>(); // Hash -> NewID (String) - To detect dupes
    let nextImageId = 5000; // Start high to avoid collision
    let nextInstId = 3000000;

    const getStyleId = (targetName: string) => {
        const normTarget = normalize(targetName);
        if (validStyles.StyleNames.has(targetName)) return validStyles.StyleNames.get(targetName)!;
        const normMatch = validStyles.NormalizedStyleNames.get(normTarget);
        if (normMatch) return normMatch;

        return '';
    };


    const existingBins = templateDoc.getElementsByTagName('BINDATA');
    for (let i = 0; i < existingBins.length; i++) {
        const id = parseInt(existingBins[i].getAttribute('Id') || '0', 10);
        if (id >= nextImageId) nextImageId = id + 1;
    }

    // ═══════════════════════════════════════════════════════════
    // [LAYOUT V3] 동적 단 레이아웃 — Pre-scan & Bin Packing
    // ═══════════════════════════════════════════════════════════
    // [2026-08-30] 30 → 45. 한글 COM 으로 실제 조판해서 잰 값이다(추정 아님).
    //
    // 측정 방법: 생성기로 HML 을 만들고 → 한글 COM(HWPFrame.HwpObject)으로 열어 PDF 저장 →
    //   PyMuPDF 로 문항별 시작 y ~ 내용 끝 y 를 재서 실제 높이(pt)를 얻었다.
    //   배명고 2025 2학기중간 수학II(18문항) + 양정고 2026 1학기중간 기하(19문항) = 37문항.
    //   (scratch_measure_gen.ts + scratch_hwp2pdf.py 로 재현 가능)
    //
    // 알아낸 것:
    //   - 생성 결과는 **1단** 이다. 코드가 말하는 '단' 은 실제로 '페이지' 이고,
    //     한 줄 13.7pt · 페이지 가용 47줄 → COLUMN_LINES 46 은 맞는 값이었다.
    //   - 캡쳐(폭 1054px 고정) 높이 ÷ 실제 줄 수 = **중앙값 53px/줄** (범위 46~70).
    //   - 상수별 과소평가(=넘칠 위험) 건수 / 총 줄수 (실제 390줄):
    //       30 → 0건 / 713줄 (1.8배 과대)   45 → 0건 / 482줄   48 → 1건   54 → 15건   67 → 넘침 발생
    //   → **45 가 과소평가 0건이면서 가장 타이트하다.** 30 대비 줄 수 32% 감소.
    //
    // ⚠ 캡쳐 폭(1054px)·템플릿 지면·글꼴이 바뀌면 다시 재야 한다. 위 두 스크립트로 재현하면 된다.
    const PIXELS_PER_LINE = 30;
    // [2026-08-31] 43/46 → 51/53 (사용자 실측값).
    // 1쪽은 제목·날짜 머리말이 자리를 먹어 2쪽 이후보다 2줄 적다.
    // 이 값이 바뀌면 한 줄의 높이도 바뀐다 — 본문 702pt ÷ 53줄 = 13.25pt/줄.
    // layout_lines(실측 줄 수)도 같은 기준으로 다시 계산해 넣었다(scratch_write_heights.py).
    const COLUMN_LINES_PAGE1 = options?.layout?.page1Lines || 51;
    const COLUMN_LINES_DEFAULT = options?.layout?.columnLines || 53;
    const LINE_SCALE = options?.layout?.lineScale || 1;
    // [2026-08-31] 3 → 4. 한 쪽 46줄 가정에서 한 줄은 15.25pt 였는데
    // 51/53 으로 바뀌며 한 줄이 13.25pt 가 됐다. 줄 단위 여유값들이 그대로면
    // 물리적으로 13% 쪼그라든다. 같은 여백이 되도록 줄 수를 올린다(3×15.25 ≈ 4×13.25).
    const MIN_GUTTER_LINES = 4;
    const DEFAULT_QUESTION_LINES = 15;

    // Pre-scan: 각 문제의 MANUAL_Q_ 캡쳐 이미지에서 줄 수 계산
    const questionLineHeights: number[] = [];
    for (const qwi of questionsWithImages) {
        let lines = DEFAULT_QUESTION_LINES;


        // [버그수정] 이미지는 qwi.images 에 들어있음 (qwi.question.question_images 는 항상 undefined였음).
        // 이전엔 이 사전스캔이 늘 폴백(기본 15줄)으로 떨어져 '열당 문제 수/여백' 레이아웃이 무력화됐음.
        const manualImage = qwi.images?.find(
            (img: DbQuestionImage) => img.original_bin_id?.startsWith('MANUAL_Q_') || img.original_bin_id?.startsWith('AUTO_Q_')
        );

        // [2026-08-30] 실측값이 있으면 그것을 쓴다. 추정(캡쳐높이 ÷ 상수)은 폴백이다.
        //
        // 캡쳐 높이로 줄 수를 추정하던 방식은 원리적으로 안 맞는다.
        // 문항 200개를 한글 COM 으로 실제 조판해 재 보니 픽셀당 줄 수가 19~73px/줄로
        // 3.8배까지 벌어졌다(중앙 52). 어떤 상수를 골라도 한쪽은 틀린다 —
        //   작게 잡으면 과소평가 → 계획보다 실제가 커서 문항이 두 쪽에 걸쳐 잘린다
        //   크게 잡으면 과대평가 → 안 잘리는 대신 지면을 40% 낭비한다
        // 상수를 30·45·67 로 바꿔 봐도 잘림 건수가 그대로였던 이유가 이것이다.
        //
        // layout_lines 는 한글로 실제 조판해 잰 값이다(questions 테이블, 한 쪽 = 46줄 기준).
        // NULL 이면(새로 들어온 문항) 예전 추정으로 조용히 되돌아간다.
        // 다시 재려면: python scratch_measure_heights.py all 50 → scratch_write_heights.py
        const measuredLines = (qwi.question as { layout_lines?: number | null }).layout_lines;
        // [11/11] 출처 줄처럼 문항 위에 덧붙인 줄은 실측·추정에 없으므로 더한다(빼먹으면 단이 넘쳐 문항이 잘린다)
        const extra = (options?.extraLinesPerQuestion || 0) + (Number((qwi.question as { extra_lines?: number }).extra_lines) || 0);
        if (typeof measuredLines === 'number' && measuredLines > 0) {
            questionLineHeights.push(measuredLines + extra);
            continue;
        }

        if (manualImage && manualImage.data) {
            try {
                const pixelHeight = getImagePixelHeight(manualImage.data);
                if (pixelHeight > 0) {
                    lines = Math.ceil(pixelHeight / PIXELS_PER_LINE);
                    console.log(`[LAYOUT V3] Q "${qwi.question.id}": ${pixelHeight}px → ${lines} lines`);
                } else {
                    console.warn(`[LAYOUT V3] pixelHeight=0 for Q "${qwi.question.id}", using default`);
                }
            } catch (e) {
                console.warn(`[LAYOUT V3] Failed to extract height for Q "${qwi.question.id}", using default ${DEFAULT_QUESTION_LINES}`, e);
            }
        } else if (manualImage && !manualImage.data) {
            console.warn(`[LAYOUT V3] MANUAL_Q_ found but NO DATA for Q "${qwi.question.id}"`);
        } else {
            console.log(`[LAYOUT V3] Q "${qwi.question.id}": No MANUAL_Q_ capture, using default ${DEFAULT_QUESTION_LINES} lines`);
        }
        questionLineHeights.push(lines + extra);
    }


    if (LINE_SCALE !== 1) for (let i = 0; i < questionLineHeights.length; i++) questionLineHeights[i] = Math.ceil(questionLineHeights[i] * LINE_SCALE);

    // Bin Packing: 단 배치 계산 (고정 N개 배치)
    const qpc = options?.questionsPerColumn || 2;
    console.log(`[LAYOUT V3] questionsPerColumn=${qpc}`);
    const layoutPlan = packColumns(questionLineHeights, COLUMN_LINES_PAGE1, COLUMN_LINES_DEFAULT, MIN_GUTTER_LINES, qpc);
    console.log(`[LAYOUT V3] Packing result:`, layoutPlan.map((p, i) => `Q${i+1}: gutter=${p.gutterLines}, break=${p.colBreakAfter}`).join(' | '));

    let qIndex = 0;
    const allEndnotes: Element[] = []; // [NEW] Collect all endnotes for final restoration
    const replaceNestedBoxes = (container: Element, skipTopLevel = false) => {
        const nestedTables = Array.from(container.getElementsByTagName('TABLE')).reverse();
        for (const table of nestedTables) {
            if (skipTopLevel && table.parentNode === container) continue;
            // Preserve the original explanation boxes inside native endnotes.
            let ancestor = table.parentNode;
            while (ancestor && ancestor !== container && !/^(hp:)?endnote$/i.test(ancestor.nodeName)) {
                ancestor = ancestor.parentNode;
            }
            if (ancestor && /^(hp:)?endnote$/i.test(ancestor.nodeName)) continue;
            const role = boxRoleOf(table);
            if (!boxPatterns[role]) continue;
            const xml = wrapInBoxPattern([table], role, boxPatterns, serializer, parser, nextInstId++, validStyles);
            table.parentNode?.replaceChild(parser.parseFromString(xml, 'text/xml').documentElement, table);
        }
    };

    for (const qwi of questionsWithImages) {
        qIndex++;
        let cleanContent = qwi.question.content_xml
            .replace(/<(?:hp:)?COLBREAK[^>]*?>/gi, '')
            .replace(/ColumnBreak\s*=\s*"true"/gi, '')
            .replace(/ColumnBreak\s*=\s*"1"/gi, '')
            .replace(/PageBreak\s*=\s*"true"/gi, '')
            // [10/8] '새 번호로 시작'(NEWNUM) 제거 — 시중교재(쎈)는 단원 파일마다 미주 번호를 115·1210 처럼 이어 붙이려고
            //   각 단원 첫 문항에 넣어 두었다. 시험지에 섞이면 그 문항부터 번호가 115, 116… 으로 튄다(사용자 걱정, 실측 확인).
            //   시험지 안에서 번호를 새로 시작할 일은 없으므로 종류와 상관없이 지운다(일반 기출 문항에는 원래 없음).
            .replace(/<(?:hp:)?NEWNUM\b[^>]*?\/>/gi, '')
            .replace(/<(?:hp:)?NEWNUM\b[^>]*?>[\s\S]*?<\/(?:hp:)?NEWNUM>/gi, '')
            .replace(/<TEXT\s+CharShape="[^"]*"(\s[^>]*)?>(<ENDNOTE>|<hp:ENDNOTE>)/gi,
                (match: string) => match.replace(/CharShape="[^"]*"/, 'CharShape="14"'));

        const qDoc = parser.parseFromString(`<WRAP>${cleanContent}</WRAP>`, 'text/xml');
        const root = qDoc.documentElement;
        // 원본의 선행 빈 줄도 단 첫 줄로 옮기지 않는다.
        while (root.firstChild && ((root.firstChild.nodeType === 3 && !(root.firstChild.textContent || '').trim())
            || (root.firstChild.nodeType === 1 && isEmptyParagraph(root.firstChild as Element)))) {
            root.removeChild(root.firstChild);
        }

        // [FIX V15] IMMEDIATE ENDNOTE ACCUMULATION (Before any mutations)
        // [FIX V19] Robust tag search to handle potential namespaces like hp:ENDNOTE
        const findEndnotes = (parent: Element): Element[] => {
            const results: Element[] = [];
            const tags = ['ENDNOTE', 'hp:ENDNOTE', 'hp:endnote', 'endnote'];
            for (const tag of tags) {
                const found = Array.from(parent.getElementsByTagName(tag));
                results.push(...found);
            }
            // Filter unique by reference just in case
            return Array.from(new Set(results));
        };

        const endnotesInQ = findEndnotes(root);
        const endnoteClones: Element[] = [];   // 아래에서 그림 번호를 바꿀 때 이 사본도 같이 바꾼다(10/7)
        if (endnotesInQ.length > 0) {
            for (const en of endnotesInQ) {
                const clone = en.cloneNode(true) as Element;
                endnoteClones.push(clone);
                allEndnotes.push(clone);
            }
        }

        if (qIndex === questionsWithImages.length && allEndnotes.length > 0) {
            removeTrailingEmptyParagraphs(root);
        }

        // [V30] PRESERVE PARSER HINTS
        // [V30] ROBUST PARAGRAPH DETECTION
        const allPs = root.getElementsByTagName('P');
        // [V31] Top-level Paras Only (Exclude nested ones in tables)
        const topPs = Array.from(allPs).filter(p => p.parentNode === root);
        // A paragraph is 'visual' if it has text OR images/tables/equations.
        const isVisualPara = (p: Element) => {
            if (p.textContent && p.textContent.trim().length > 0) return true;
            // Check for children that aren't TEXT (e.g. IMAGE, PICTURE, EQUATION, TABLE)
            const children = Array.from(p.childNodes);
            for (const child of children) {
                const nodeName = child.nodeName.toUpperCase();
                if (['IMAGE', 'PICTURE', 'EQUATION', 'TABLE', 'DRAWINGOBJECT', 'SHAPEOBJECT'].includes(nodeName)) return true;
                // Also check inside children if they are wrappers
                if (child.nodeType === 1) { // Element
                    const el = child as Element;
                    if (el.getElementsByTagName('EQUATION').length > 0) return true;
                    if (el.getElementsByTagName('PICTURE').length > 0) return true;
                    if (el.getElementsByTagName('TABLE').length > 0) return true;
                }
            }
            return false;
        };

        const questionPs = topPs.filter((p: any) => p.getAttribute('data-hml-style') === 'QUESTION');
        let firstVisualP: Element | null = null;

        if (questionPs.length > 0) {
            firstVisualP = questionPs[0];
        } else {
            for (let i = 0; i < topPs.length; i++) {
                const p = topPs[i] as Element;
                if (isVisualPara(p)) {
                    firstVisualP = p;
                    break;
                }
            }
            if (!firstVisualP && topPs.length > 0) firstVisualP = topPs[0] as Element;
        }

        if (firstVisualP) {
            // Preserve semantic roles until recursive styling, so nested boxes and notes
            // can override the question typography without inheriting school formatting.
            for (const p of topPs) {
                const role = p.getAttribute('data-hml-style');
                if (!role || (p === firstVisualP && !role.startsWith('BOX_'))) {
                    p.setAttribute('data-hml-style', 'QUESTION');
                }
            }

            // [FIX V6] Cleanup V5/V4 attempts
            // removed NewList="false" (ineffective)

            // Strategy: Find first text node in this visual paragraph
            const textNodesInP = Array.from(firstVisualP.getElementsByTagName('TEXT'));
            let targetTextNode: any = null;
            for (let k = 0; k < textNodesInP.length; k++) {
                if (textNodesInP[k].textContent && textNodesInP[k].textContent.trim().length > 0) {
                    targetTextNode = textNodesInP[k];
                    break;
                }
            }

            // If the paragraph has text content but no TEXT nodes (rare), create one
            if (!targetTextNode) {
                targetTextNode = qDoc.createElement('TEXT');
                // No longer setting CharShape here, it's done in the loop above
                firstVisualP.appendChild(targetTextNode);
            }

            // [V29] REMOVED FORCED NUMBERING & STRIPPING
            // User requested removal of "forcedly put numbers".
            // We now rely on the original content_xml tags and text.


            console.log(`[HML-V2 Generator] V29: Forced Numbering Injected REMOVED for Q${qIndex}`);

            // [V47] Redundant Number Stripping
            // Targeted removal of hardcoded numbering prefixes (e.g. 1), 1., (1))
            // This prevents "1 1) ..." when auto-numbering style is active.
            try {
                const queryTextNodes = firstVisualP.getElementsByTagName('TEXT');
                if (queryTextNodes.length > 0) {
                    const firstT = queryTextNodes[0];
                    if (firstT.firstChild && firstT.firstChild.nodeType === 3) { // 3 = TEXT_NODE
                        const originalText = firstT.firstChild.nodeValue || '';
                        const cleanedText = originalText.replace(/^\s*\d+[\s.)]*\s*/, '');
                        if (cleanedText !== originalText) {
                            console.log(`[HML-V2] V47 Number Strip: "${originalText.substring(0, 10)}..." -> "${cleanedText.substring(0, 10)}..."`);
                            firstT.firstChild.nodeValue = cleanedText;
                        }
                    }
                }
            } catch (e) {
                console.warn(`[HML-V2] V47 Number Strip Failed for Q${qIndex}`, e);
            }

        } else {
            console.warn(`[HML-V2 Generator] No visual paragraph found for Q${qIndex}. Cannot apply manual numbering.`);
        }

        // Remap images for this question with Deduplication
        const remap = new Map<string, number>();
        const imageToIndexMap = new Map<any, number>(); // Stores 1-based index for BinItem refs

        // [DUAL-MODE STRATEGY]
        // Mode A: "Image Mode" (Optimized)
        // If a Question Manual Capture (MANUAL_Q_) exists, we usage it EXCLUSIVELY.
        // We generate a simple XML wrapping this image and discard the complex Text/Equation/SVG mess.
        // This guarantees Small Size + Perfect Visibility.

        // Mode B: "Text Mode" (Safe)
        // If no Manual Capture, we preserve the original XML and ALL images (including SVGs).
        // We DO NOT attempt to swap or filter, as equation linking is implicit and fragile.

        let heroQuestionImg: DbQuestionImage | null = null;

        // 2. Process Images based on Mode
        for (const img of qwi.images) {
            // Mode A: If Hero exists, skip everything else
            if (heroQuestionImg && img !== heroQuestionImg) {
                continue;
            }

            // [2026-10-06] 캡쳐(MANUAL_/AUTO_ — 카드 표시용 문제·해설 그림)는 파일에 넣지 않는다.
            //   본문은 원본 그림 번호(original_bin_id)만 참조하므로 캡쳐는 어디서도 안 쓰이는데,
            //   예전엔 전부 BINDATA 로 들어가 회원 시험지 10개 실측 파일 용량의 약 47%를 차지했다.
            //   문제 캡쳐는 위 사전스캔(줄 높이 추정)에서만 쓰고, 그건 qwi.images 를 그대로 본다.
            if (/^(MANUAL|AUTO)_/.test(img.original_bin_id || '')) continue;

            // Mode B: Keep everything (Standard processing)

            let newId: number;
            const imgData = img.data || '';

            // [FIX] Deduplication Re-Enabled
            // base64의 처음 100자 + 길이를 key로 사용하여 메모리 효율 최적화
            const isValidData = imgData.length > 100;
            const dedupKey = isValidData ? createHash('sha256').update(String(img.format)+'|'+String(img.compressed)+'|'+imgData.replace(/^data:[^,]*,/, '').replace(/\s/g, '')).digest('hex') : '';
            if (isValidData && imageHashMap.has(dedupKey)) {
                newId = parseInt(imageHashMap.get(dedupKey)!, 10);
            } else {
                const listIndex = allImages.length + 1;
                newId = listIndex;

                allImages.push({ originalId: img.original_bin_id, newId, image: img });

                if (isValidData) {
                    imageHashMap.set(dedupKey, String(newId));
                }
            }

            // Store the 1-based INDEX (which is newId) for this exact image object reference
            imageToIndexMap.set(img, newId);

            // Remap is NOT used here anymore, we build it locally per question
        }

        // Create a lookup for NewID -> Image Metadata
        const newIdToImage = new Map<number, DbQuestionImage>();
        for (const item of allImages) {
            newIdToImage.set(item.newId, item.image);
        }

        let questionXml = '';

        if (false) { // [FORCE TEXT MODE] User requests full text + endnotes
            // ... Code removed for conciseness as it was conditioned 'false' ...
        } else {
            // --- MODE B: TEXT MODE (SAFE) ---


            // Revert to Standard DOM Processing (Box Wrapping, etc.)

            const finalNodes: string[] = [];
            let currentGroup: any[] = [];
            let currentRole = '';

            // (Keep existing DOM traversal logic but remove the image processing part needed for swap)
            // Actually, we can keep the image processor for safety (to ensure attributes), but no swapping/filtering.

            // [FIX] Build LOCAL REMAP for this specific question
            // Maps original_bin_id -> 1-based List Index (for BinItem attribute)
            const localRemap = new Map<string, number>();
            for (const img of qwi.images) {
                const idx = imageToIndexMap.get(img);
                if (idx) {
                    localRemap.set(img.original_bin_id, idx);
                }
            }


            // Helper to process Image Nodes (PICTURE, IMAGE) for attributes ONLY
            const processImageNode = (el: Element) => {
                // Check BinItem, BinData, data-hml-bin-id
                const attrNames = ['BinItem', 'BinData', 'data-hml-bin-id'];
                let oldId = '';
                let targetAttr = '';

                for (const name of attrNames) {
                    if (el.hasAttribute(name)) {
                        oldId = el.getAttribute(name)!;
                        targetAttr = name;
                        break;
                    }
                }

                if (oldId && localRemap.has(oldId)) {
                    const newIndex = localRemap.get(oldId)!;

                    // 1. Update ID to the 1-based INDEX
                    el.setAttribute('BinItem', String(newIndex));
                    if (targetAttr !== 'BinItem') {
                        el.removeAttribute(targetAttr);
                    }

                    // 2. Fix Format Attributes (Vital for SVG->PNG Swap)
                    const realNewId = newIndex;
                    const imgInfo = newIdToImage.get(realNewId);
                    if (imgInfo) {
                        const fmt = (imgInfo.format || 'jpg').toLowerCase();
                        const ext = fmt === 'jpeg' ? 'jpg' : fmt;

                        // Hancom expects specific Format strings
                        if (el.tagName === 'PICTURE' || el.tagName === 'IMAGE') {
                            el.setAttribute('Format', ext);
                            el.setAttribute('Ext', `.${ext}`);
                        }
                    }
                } else if (oldId) {
                    // [FIX] Broken Link Protection: Image missing from DB?
                    // Force to "0" to show Red X. Avoids Zombie Fallback.
                    el.setAttribute(targetAttr, "0");
                }


                // Mandatory Hancom Attributes
                if (el.tagName === 'IMAGE') {
                    if (!el.hasAttribute('Effect')) el.setAttribute('Effect', 'RealPic');
                    if (!el.hasAttribute('Alpha')) el.setAttribute('Alpha', '0');
                    if (!el.hasAttribute('Bright')) el.setAttribute('Bright', '0');
                    if (!el.hasAttribute('Contrast')) el.setAttribute('Contrast', '0');
                }
                if (el.tagName === 'PICTURE') {
                    if (!el.hasAttribute('TreatAsChar')) el.setAttribute('TreatAsChar', 'true');
                }
            };

            // [V47] ColumnBreak/PageBreak REMOVAL
            // User requested to remove forced breaks ONLY during exam generation.
            const stripBreaks = (node: Element) => {
                // xmldom doesn't support querySelectorAll. Use getElementsByTagName("*")
                const allElements = Array.from(node.getElementsByTagName('*'));
                let count = 0;
                allElements.forEach(elNode => {
                    const el = elNode as Element;
                    if (el.getAttribute('ColumnBreak') === 'true' || el.getAttribute('ColumnBreak') === '1') {
                        el.removeAttribute('ColumnBreak');
                        count++;
                    }
                    if (el.getAttribute('PageBreak') === 'true') {
                        el.removeAttribute('PageBreak');
                        count++;
                    }
                });
                // Also check the element itself
                if (node.getAttribute('ColumnBreak') === 'true' || node.getAttribute('ColumnBreak') === '1') {
                    node.removeAttribute('ColumnBreak');
                    count++;
                }
                if (node.getAttribute('PageBreak') === 'true') {
                    node.removeAttribute('PageBreak');
                    count++;
                }
                if (count > 0) console.log(`[HML-V2] V47: Stripped ${count} forced breaks from Q${qIndex}`);
            };
            stripBreaks(root);

            // [2026-10-07] 미주(해설) 사본의 그림 번호도 바꾼다.
            //   사본은 위에서 그림 번호를 바꾸기 '전에' 떠 두었기 때문에 원래 번호(예: 8·9)가 그대로 남았다.
            //   두 번째 회차 문항부터 번호가 어긋나, 범위를 넘으면 저장 실패('그림 연결이 누락'),
            //   범위 안이면 해설에 다른 문항 그림이 들어갔다(개포고+풍문고 2문항으로 재현).
            for (const en of endnoteClones) {
                const enImages = en.getElementsByTagName('IMAGE');
                const enPictures = en.getElementsByTagName('PICTURE');
                for (let i = 0; i < enImages.length; i++) processImageNode(enImages[i]);
                for (let i = 0; i < enPictures.length; i++) processImageNode(enPictures[i]);
            }

            // 발문 P/TEXT 안의 박스도 최상위 박스와 같은 템플릿 규칙을 적용한다.
            // 안쪽부터 바꾸므로 박스 내용에 들어 있는 실제 표는 그대로 보존된다.
            replaceNestedBoxes(root, true);

            const children = Array.from(root.childNodes);
            for (const child of children) {
                // console.log(`[HML-V2 DEBUG]   - Node: ${child.nodeName}`);
                if (child.nodeType !== 1) continue;
                const el = child as Element;

                // [NEW] Process Images Recursively in this Element
                // This handles images inside P/TEXT/CHAR structures
                const images = el.getElementsByTagName('IMAGE');
                const pictures = el.getElementsByTagName('PICTURE');
                for (let i = 0; i < images.length; i++) processImageNode(images[i]);
                for (let i = 0; i < pictures.length; i++) processImageNode(pictures[i]);

                const role = el.getAttribute('data-hml-style') || '';
                const isBoxRole = role.startsWith('BOX_');

                if (isBoxRole) {
                    if (role === currentRole) {
                        currentGroup.push(el);
                    } else {
                        // Flush previous group
                        if (currentRole.startsWith('BOX_')) {
                            // console.log(`[HML-V2 Surgical Generator] Flushing box group for role: ${currentRole} (Size: ${currentGroup.length})`);
                            finalNodes.push(wrapInBoxPattern(currentGroup, currentRole, boxPatterns, serializer, parser, nextInstId++, validStyles));
                        } else {
                            // This case shouldn't really happen with current logic as non-boxes aren't in groups
                            currentGroup.forEach(node => {
                                sanitizeNodeStyles(node, validStyles, serializer, undefined, 'QUESTION');
                                finalNodes.push(serializer.serializeToString(node));
                            });
                        }
                        currentGroup = [el];
                        currentRole = role;
                    }
                } else {
                    // Not a box role (P, ENDNOTE, TABLE, etc.)
                    // 1. Flush any active BOX group
                    if (currentRole.startsWith('BOX_')) {
                        finalNodes.push(wrapInBoxPattern(currentGroup, currentRole, boxPatterns, serializer, parser, nextInstId++, validStyles));
                        currentGroup = [];
                        currentRole = '';
                    }

                    // 2. Process and Serialize the node
                    sanitizeNodeStyles(el, validStyles, serializer, undefined, 'QUESTION');
                    finalNodes.push(serializer.serializeToString(el));
                }
            }
            // Last flush
            if (currentRole.startsWith('BOX_')) {
                finalNodes.push(wrapInBoxPattern(currentGroup, currentRole, boxPatterns, serializer, parser, nextInstId++, validStyles));
            }
            const questionRoot = parser.parseFromString(`<WRAP>${finalNodes.join('\n')}</WRAP>`, 'text/xml').documentElement;
            if (layoutPlan[qIndex - 2]?.colBreakAfter) {
                // 다음 문제의 실제 첫 문단이 단 넘김을 소유한다.
                let first = Array.from(questionRoot.childNodes).find(n => n.nodeType === 1) as Element | undefined;
                if (first && first.tagName !== 'P') {
                    const p = questionRoot.ownerDocument.createElement('P');
                    p.setAttribute('Style', '0');
                    p.setAttribute('ParaShape', normalParaId || '0');
                    const text = questionRoot.ownerDocument.createElement('TEXT');
                    text.setAttribute('CharShape', targetCharId || '0');
                    questionRoot.insertBefore(p, first);
                    p.appendChild(text);
                    text.appendChild(first);
                    first = p;
                }
                first?.setAttribute('ColumnBreak', 'true');
            }
            const plan = layoutPlan[qIndex - 1];
            if (plan?.colBreakAfter) removeTrailingEmptyParagraphs(questionRoot);
            // [12/24] 학교 양식 — 문항에 저장된 표(옛 상자 포함)가 단보다 넓으면 단 안으로 줄인다. 기본 양식은 건드리지 않는다.
            if (options?.layout && colWidth > 0) {
                const maxTable = Math.floor(colWidth * 29852 / 31041);
                for (const t of Array.from(questionRoot.getElementsByTagName('TABLE')) as Element[]) fitTableWidth(t, maxTable);
            }
            questionXml = Array.from(questionRoot.childNodes).map(n => serializer.serializeToString(n)).join('');

            // [V47] Advanced Layout: Gutter Protection (150pt + KeepTogether)
            // We apply ParaShape 9998 (KeepTogether, 150pt margin) to the VERY LAST paragraph of the question block.

            combinedContentXmlFull += questionXml;

            // [LAYOUT V3] 동적 단 레이아웃 — 패킹 결과 적용
            const isLastQuestion = qIndex === questionsWithImages.length;
            // 해설 앞 여백은 PageBreak가 만든다. 빈 풀이 문단이 다음 단/쪽으로 넘치지 않게 한다.
            if (plan && !plan.colBreakAfter && !(isLastQuestion && allEndnotes.length > 0)) {
                const gutterCount = Math.max(1, plan.gutterLines);
                const emptyLine = `<P Style="0" ParaShape="0"><TEXT CharShape="0"></TEXT></P>`;
                combinedContentXmlFull += '\n' + Array(gutterCount).fill(emptyLine).join('\n') + '\n';
                console.log(`[LAYOUT V3] Q${qIndex}: gutter=${gutterCount}줄`);
            }


        }
    }

    // [FIX V12] ENDNOTE RESTORATION (Miju Box)
    // If we accumulated endnotes and have a BOX_MIJU template pattern, inject it now.

    // [12/24] 양식의 「문항 뒤 덧붙임」(예: 학교 시험지 마지막 장 맺음 상자)이 들어갈 자리 — 마지막 문항 뒤, 「정답 및 해설」 앞
    const afterQuestionsAt = combinedContentXmlFull.length;

    if (allEndnotes.length > 0) {
        // Keep the native ENDNOTE controls and the direct SECTION/BOX_MIJU structure.
        // A single page break starts explanations in the first column of the next page.
        const headingStyle = getStyleId('박스안') || getStyleId('문항_스타일1') || '0';
        const headingPara = validStyles.StyleParaShapes.get(headingStyle) || '0';
        const headingChar = validStyles.StyleCharShapes.get(headingStyle) || '0';
        combinedContentXmlFull += `<P PageBreak="true" ColumnBreak="false" ParaShape="${headingPara}" Style="${headingStyle}"><TEXT CharShape="${headingChar}"><CHAR>정답 및 해설</CHAR></TEXT></P>`;
        if (boxPatterns['BOX_MIJU']) {
            console.log(`[HML-V2 Generator] V19: Restoring ${allEndnotes.length} endnotes into BOX_MIJU pattern.`);

            const styleId = getStyleId('박스안') || getStyleId('문항_스타일1') || '0';
            const paraShapeId = validStyles.StyleParaShapes.get(styleId) || '0';
            console.log(`[HML-V2 restored] Using StyleID: ${styleId}, ParaShapeID: ${paraShapeId} for endnotes.`);
            const workingDoc = parser.parseFromString('<root/>', 'text/xml');

            const finalizedEndnotePs: Element[] = [];

            console.log(`[HML-V2 RESTORE] Starting endnote restoration for ${allEndnotes.length} notes.`);

            for (let enIdx = 0; enIdx < allEndnotes.length; enIdx++) {
                const en = allEndnotes[enIdx];
                const numberStr = `${enIdx + 1}. `;
                const paras = Array.from(en.getElementsByTagName('P'));

                for (let pIdx = 0; pIdx < paras.length; pIdx++) {
                    const p = paras[pIdx].cloneNode(true) as Element;
                    p.setAttribute('Style', styleId);
                    p.setAttribute('ParaShape', paraShapeId);

                    if (pIdx === 0) {
                        let tNode = p.getElementsByTagName('TEXT')[0];
                        if (!tNode) {
                            tNode = workingDoc.createElement('TEXT');
                            tNode.setAttribute('CharShape', validStyles.StyleCharShapes.get(styleId) || targetCharId || '0');
                            p.appendChild(tNode);
                        }
                        // Insert number at the very beginning of the TEXT node
                        const newNumNode = workingDoc.createTextNode(numberStr);
                        if (tNode.firstChild) {
                            tNode.insertBefore(newNumNode, tNode.firstChild);
                        } else {
                            tNode.appendChild(newNumNode);
                        }
                    }
                    finalizedEndnotePs.push(p);
                }
            }

            if (finalizedEndnotePs.length > 0) {
                const mijuBoxXml = wrapInBoxPattern(
                    finalizedEndnotePs,
                    'BOX_MIJU',
                    boxPatterns,
                    serializer,
                    parser,
                    nextInstId++,
                    validStyles
                );
                combinedContentXmlFull += mijuBoxXml;
            }
        } else {
            console.log(`[HML-V2 Generator] V19: BOX_MIJU pattern NOT found/empty. Appending raw endnotes as fallback. `);
            const styleId = getStyleId('박스안') || getStyleId('문항_스타일1') || '0';
            const paraShapeId = validStyles.StyleParaShapes.get(styleId) || '0';
            console.log(`[HML-V2 restored-fallback] Using StyleID: ${styleId}, ParaShapeID: ${paraShapeId} for endnote fallback.`);
            const workingDoc = parser.parseFromString('<root/>', 'text/xml');

            allEndnotes.forEach((en, idx) => {
                const numberStr = `${idx + 1}. `;
                const innerPs = Array.from(en.getElementsByTagName('P'));

                if (innerPs.length > 0) {
                    innerPs.forEach((p, pIdx) => {
                        const clonedP = p.cloneNode(true) as Element;
                        clonedP.setAttribute('Style', styleId);
                        clonedP.setAttribute('ParaShape', paraShapeId);
                        if (pIdx === 0) {
                            let tNode = clonedP.getElementsByTagName('TEXT')[0];
                            if (!tNode) {
                                tNode = workingDoc.createElement('TEXT');
                                tNode.setAttribute('CharShape', validStyles.StyleCharShapes.get(styleId) || targetCharId || '0');
                                clonedP.appendChild(tNode);
                            }
                            const newNumNode = workingDoc.createTextNode(numberStr);
                            if (tNode.firstChild) {
                                tNode.insertBefore(newNumNode, tNode.firstChild);
                            } else {
                                tNode.appendChild(newNumNode);
                            }
                        }
                        sanitizeNodeStyles(clonedP, validStyles, serializer, undefined, 'BOX_MIJU');
                        const pXml = serializer.serializeToString(clonedP);
                        combinedContentXmlFull += pXml;
                    });
                } else {
                    // Raw text or empty? Preserve anyway.
                    const text = en.textContent || '';
                    const fallbackP = `<P ParaShape="${paraShapeId}" Style="${styleId}"><TEXT CharShape="${validStyles.StyleCharShapes.get(styleId) || targetCharId || '0'}">${numberStr}${escapeXml(text)}</TEXT></P>`;
                    combinedContentXmlFull += fallbackP;
                }
            });
        }
    }

    // 2. Surgical Injection of NEW BORDERFILLs into Header
    if (validStyles.InjectedBorders.length > 0) {
        let injectedXml = '';
        for (const { id, xml } of validStyles.InjectedBorders) {
            // Re-insert the generated Id into the XML
            // And ensure no duplicate xmlns namespaces which Hancom hates
            const cleanXml = xml.replace(/\sxmlns(:[a-z0-9]+)?="[^"]*"/gi, '');
            const bfWithId = cleanXml.replace('<BORDERFILL', `<BORDERFILL Id="${id}"`);
            injectedXml += bfWithId;
        }

        if (cleanedTemplate.includes('<BORDERFILLLIST')) {
            cleanedTemplate = cleanedTemplate.replace(/<BORDERFILLLIST Count="(\d+)"([^>]*?)>/, (match, count, rest) => {
                const newCount = parseInt(count, 10) + validStyles.InjectedBorders.length;
                return `<BORDERFILLLIST Count="${newCount}"${rest}>`;
            });
            cleanedTemplate = cleanedTemplate.replace('</BORDERFILLLIST>', `${injectedXml}</BORDERFILLLIST>`);
        }
    }

    // [FIX V15] Inject ENDNOTEPR into Header if missing
    // Hancom requires this tag to render endnote content.
    if (allEndnotes.length > 0 && !cleanedTemplate.includes('<ENDNOTEPR')) {
        const endnotePr = `<ENDNOTEPR AutoNum="true" StartNum="1" Numbering="Arabic" />`;
        if (cleanedTemplate.includes('</DOCSETTING>')) {
            cleanedTemplate = cleanedTemplate.replace('</DOCSETTING>', `${endnotePr}</DOCSETTING>`);
        } else if (cleanedTemplate.includes('<HEAD>')) {
            cleanedTemplate = cleanedTemplate.replace('<HEAD>', `<HEAD><DOCSETTING>${endnotePr}</DOCSETTING>`);
        }
    }

    // 2. Surgical String Replacement of Anchor
    let currentHml = cleanedTemplate;
    const anchor = '{{CONTENT_HERE}}';

    if (!currentHml.includes(anchor)) {
        console.warn(`[HML-V2 Surgical Generator] Anchor "${anchor}" NOT found in template!`);
    }

    // [12/24] 양식에 {{AFTER_QUESTIONS_BEGIN}} … {{AFTER_QUESTIONS_END}} 문단으로 감싼 덩어리가 있으면 양식에서 떼어 마지막 문항 바로 뒤에 넣는다.
    //   표시가 없는 양식(수학ETF양식)은 아무것도 달라지지 않는다.
    {
        const mark = (name: string) => new RegExp(`<P[^>]*>\\s*<TEXT[^>]*>\\s*(?:<CHAR>\\s*)?{{${name}}}(?:\\s*</CHAR>)?\\s*</TEXT>\\s*</P>`, 'i');
        const b = currentHml.match(mark('AFTER_QUESTIONS_BEGIN'));
        const e = currentHml.match(mark('AFTER_QUESTIONS_END'));
        if (b && e && b.index! < e.index!) {
            const block = currentHml.slice(b.index! + b[0].length, e.index!);
            currentHml = currentHml.slice(0, b.index!) + currentHml.slice(e.index! + e[0].length);
            combinedContentXmlFull = combinedContentXmlFull.slice(0, afterQuestionsAt) + block + combinedContentXmlFull.slice(afterQuestionsAt);
        }
    }

    // Try to replace the entire containing paragraph first (Safe Mode)
    // This handles cases where {{CONTENT_HERE}} is inside <P><TEXT><CHAR>...</CHAR></TEXT></P>
    // We want to replace the whole P tag with our content P tags.
    // --- FINAL ASSEMBLY: ZOMBIE IMAGE FILTERING (HYBRID STRATEGY ACTIVE) ---
    // Strategy:
    // 1. Non-SVG Images: ALWAYS KEEP (Protects User Captures)
    // 2. SVG Images: STRICT USAGE CHECK (Removes Math Bloat)

    let usedImages = allImages; // [FIX] DISABLE FILTERING to preserve 1-based indexing for BinItem references

    console.log(`[HML-V2 FINAL-OPTIMIZED] Filtered Images: ${allImages.length} -> ${usedImages.length}`);

    // SAFETY NET: If we filtered out ALL images but we started with some, something is critical.
    if (usedImages.length === 0 && allImages.length > 0) {
        console.warn('[HML-V2 ZOMBIE FILTER] WARNING: All images were filtered out! Reverting to SAFE MODE.');
        usedImages = allImages;
    }

    if (!combinedContentXmlFull.trim()) {
        combinedContentXmlFull = '<P><TEXT>No Content</TEXT></P>';
    }

    // [10/21] 미주 번호를 문항 순서대로 다시 매긴다. 10/18~21에 구운 시험지는 번호가 해설 상자 캡션 안에 있어
    //   한글이 열 때 다시 매기지 않는다(저장된 원래 시험지 번호가 그대로 — 4번 자리에 '12)'). 저장값을 맞춰 두면 어느 구조든 맞다.
    {
        let endnoteNo = 0;
        combinedContentXmlFull = combinedContentXmlFull.replace(/<AUTONUM\b[^>]*>/g, (tag) =>
            /NumberType="Endnote"/i.test(tag) ? tag.replace(/Number="\d+"/, `Number="${++endnoteNo}"`) : tag);
    }

    // [FIX V53] Robust Anchor Replacement (Greedy Regex to prevent nesting)
    // Matches the entire wrapping paragraph containing {{CONTENT_HERE}}
    const anchorRegex = /<P[^>]*>\s*<TEXT[^>]*>\s*(?:<CHAR>\s*)?{{CONTENT_HERE}}(?:\s*<\/CHAR>)?\s*<\/TEXT>\s*<\/P>/i;

    let replaced = false;
    currentHml = currentHml.replace(anchorRegex, (match) => {
        if (!replaced) {
            replaced = true;
            console.log(`[HML-V2] V53: Replaced wrapping anchor paragraph with question content.`);
            return combinedContentXmlFull;
        }
        return match;
    });

    if (!replaced && currentHml.includes('{{CONTENT_HERE}}')) {
        const splitParts = currentHml.split('{{CONTENT_HERE}}');
        currentHml = splitParts[0] + combinedContentXmlFull + splitParts.slice(1).join('{{CONTENT_HERE}}');
        console.log(`[HML-V2] V34: Replaced anchor using literal search.`);
        replaced = true;
    }

    if (!replaced) {
        console.warn('[HML-V2 Surgical Generator] Anchor "{{CONTENT_HERE}}" NOT found in template! Injecting at end of SECTION.');
        // Fallback: Inject before </SECTION>
        const secEnd = currentHml.lastIndexOf('</SECTION>');
        if (secEnd !== -1) {
            currentHml = currentHml.substring(0, secEnd) + combinedContentXmlFull + currentHml.substring(secEnd);
        }
    }

    // Construct BINDATA LIST & STORAGE
    let binDataList = '';
    let binDataStorage = '';

    for (const item of usedImages) {
        const img = item.image;
        const newId = item.newId;

        const format = (img.format || 'png').toLowerCase();
        const type = 'Embedding';

        binDataList += `<BINITEM BinData="${newId}" Format="${format}" Type="${type}"/>`;

        const compressAttr = img.compressed ? 'Compress="true"' : '';
        const sizeAttr = `Size="${img.size_bytes || (img as any).image_size || 0}"`;

        let base64 = img.data || '';
        if (base64.startsWith('data:')) base64 = base64.split(',')[1] || base64;
        const cleanBase64 = base64.replace(/[^A-Za-z0-9+/=]/g, '');
        const wrappedBase64 = cleanBase64.match(/.{1,76}/g)?.join('\r\n') || cleanBase64;

        binDataStorage += `<BINDATA Id="${newId}" ${sizeAttr} ${compressAttr} Encoding="Base64" Type="${type}">${wrappedBase64}</BINDATA>`;
    }

    // [CRITICAL FIX] PURGE TEMPLATE BINARIES

    if (usedImages.length >= 0) { // Always update even if 0 images (to clear template)

        // 1. [FIX V35] Place BINDATALIST AFTER MAPPINGTABLE (as a sibling)
        const newBinDataListTag = `<BINDATALIST Count="${usedImages.length}">${binDataList}</BINDATALIST>`;

        if (currentHml.includes('<BINDATALIST')) {
            // Replace existing BINDATALIST
            currentHml = currentHml.replace(/<BINDATALIST[^>]*>[\s\S]*?<\/BINDATALIST>/, newBinDataListTag);
        } else if (currentHml.includes('</MAPPINGTABLE>')) {
            // [FIX V39] Inject INSIDE MAPPINGTABLE (Must be a child of MAPPINGTABLE)
            currentHml = currentHml.replace('</MAPPINGTABLE>', `${newBinDataListTag}</MAPPINGTABLE>`);
        } else {
            // Create MAPPINGTABLE if missing (unlikely for a valid template)
            const headTagMatch = currentHml.match(/<HEAD[^>]*?>/);
            if (headTagMatch) {
                const headTag = headTagMatch[0];
                currentHml = currentHml.replace(headTag, `${headTag}<MAPPINGTABLE>${newBinDataListTag}</MAPPINGTABLE>`);
            }
        }

        // 2. Purge & Update BINDATASTORAGE
        const newStorageTag = `<BINDATASTORAGE Count="${usedImages.length}">${binDataStorage}</BINDATASTORAGE>`;

        if (currentHml.includes('<BINDATASTORAGE')) {
            currentHml = currentHml.replace(/<BINDATASTORAGE[^>]*>[\s\S]*?<\/BINDATASTORAGE>/, newStorageTag);
        } else {
            // Inject at end of BODY (TAIL) or before </DOC>
            const tailMatch = currentHml.match(/<TAIL[^>]*?>/);
            if (tailMatch) {
                currentHml = currentHml.replace(/<\/TAIL>/, `${newStorageTag}</TAIL>`);
            } else {
                // Create TAIL before /DOC
                const docEnd = currentHml.lastIndexOf('</HWPML>'); // or </DOC> depending on root
                if (docEnd !== -1) {
                    currentHml = currentHml.substring(0, docEnd) + `<TAIL>${newStorageTag}</TAIL>` + currentHml.substring(docEnd);
                }
            }
        }

        // 5. Update Global Metadata (Picture counts) - ROBUST INJECTION
        if (allImages.length > 0) {
            const totalPics = allImages.length + 10; // Padding for safety

            // Update or Inject Picture count in DOCSETTING
            if (currentHml.includes('<DOCSETTING')) {
                if (currentHml.match(/<DOCSETTING[^>]*?Picture="/)) {
                    currentHml = currentHml.replace(/(<DOCSETTING[^>]*?Picture=")(\d+)(")/g, (match, start, count, end) => {
                        return `${start}${parseInt(count, 10) + totalPics}${end}`;
                    });
                } else {
                    // Inject attribute if missing
                    currentHml = currentHml.replace('<DOCSETTING', `<DOCSETTING Picture="${totalPics}"`);
                }
            }

            // Update or Inject Picture count in BEGINNUMBER
            if (currentHml.includes('<BEGINNUMBER')) {
                if (currentHml.match(/<BEGINNUMBER[^>]*?Picture="/)) {
                    currentHml = currentHml.replace(/(<BEGINNUMBER[^>]*?Picture=")(\d+)(")/g, (match, start, count, end) => {
                        return `${start}${parseInt(count, 10) + totalPics}${end}`;
                    });
                } else {
                    currentHml = currentHml.replace('<BEGINNUMBER', `<BEGINNUMBER Picture="${totalPics}"`);
                }
            }
        }
    } // This is the closing brace for `if (usedImages.length >= 0)`

    return {
        hmlContent: currentHml,
        questionCount: questionsWithImages.length,
        imageCount: allImages.length
    };
}


function sanitizeNodeStyles(node: any, validSets: {
    ParaShape: Set<string>;
    CharShape: Set<string>;
    Style: Set<string>;
    StyleNames: Map<string, string>;
    StyleParaShapes: Map<string, string>;
    StyleCharShapes: Map<string, string>;
    BorderFills: Map<string, string>;
    BorderFillIds: Set<string>;
    InjectedBorders: { id: string; xml: string }[];
    nextBorderId: number;
}, serializer: any, forcedCs?: string, inheritedRole?: string) {
    if (node.nodeType !== 1) return;

    const checkAndStrip = (attr: string, set: Set<string>) => {
        const val = node.getAttribute(attr);
        if (val && !set.has(val)) {
            node.removeAttribute(attr);
        }
    };

    // Equations carry their own typography; do not rewrite their attributes or children.
    if (node.tagName === 'EQUATION') return;

    const ownRole = node.getAttribute('data-hml-style') || '';
    // Box content (including nested data tables) uses 박스안; template labels
    // have their own style so narrow title cells retain their original layout.
    // Native endnote bodies follow the same rule as the restored explanation box.
    const role = /^(hp:)?endnote$/i.test(node.tagName) ? 'BOX_MIJU'
        : inheritedRole?.startsWith('BOX_') ? inheritedRole
        : ownRole || inheritedRole;
    if (node.tagName === 'P') {
        const isTemplateLabel = role?.startsWith('BOX_')
            && node.getAttribute('Style') === validSets.StyleNames.get('박스제목');
        const targetStyleName = isTemplateLabel ? '박스제목'
            : role?.startsWith('BOX_') ? '박스안'
            : role === 'CHOICE' ? '3선지'
            : role === 'QUESTION' ? '문항_스타일1' : '';
        const targetId = validSets.StyleNames.get(targetStyleName);
        if (targetId) {
            node.setAttribute('Style', targetId);
            const targetPara = role === 'QUESTION'
                ? (validSets as any).gluePsId || validSets.StyleParaShapes.get(targetId)
                : validSets.StyleParaShapes.get(targetId);
            if (targetPara) node.setAttribute('ParaShape', targetPara);
            forcedCs = validSets.StyleCharShapes.get(targetId);
        }
        node.removeAttribute('data-hml-orig-style');
    }

    // Only the native endnote reference is invisible, not its body text.
    if (node.tagName === 'TEXT') {
        const hasDirectEndnote = Array.from(node.childNodes || []).some(
            (n: any) => /^(hp:)?endnote$/i.test(n.nodeName)
        );
        if (hasDirectEndnote) {
            node.setAttribute('CharShape', '14'); // Existing white 1pt reference shape.
        } else if (forcedCs) {
            node.setAttribute('CharShape', forcedCs);
        }
    }

    checkAndStrip('ParaShape', validSets.ParaShape);
    checkAndStrip('CharShape', validSets.CharShape);
    checkAndStrip('Style', validSets.Style);
    checkAndStrip('BorderFill', validSets.BorderFillIds);
    checkAndStrip('BorderFillId', validSets.BorderFillIds);

    // NEW: Handle Rich Border Preservation
    const encodedBfXml = node.getAttribute('data-hml-border-xml');
    if (encodedBfXml) {
        node.removeAttribute('data-hml-border-xml');
        try {
            const bfXml = Buffer.from(encodedBfXml, 'base64').toString('utf-8');
            let targetId = validSets.BorderFills.get(bfXml);

            if (!targetId) {
                // Not in template, create new one if not already injected
                const existingInjected = validSets.InjectedBorders.find(b => b.xml === bfXml);
                if (existingInjected) {
                    targetId = existingInjected.id;
                } else {
                    // Assign NEW Id
                    const newId = String(validSets.nextBorderId++);
                    targetId = newId;
                    validSets.InjectedBorders.push({ id: newId, xml: bfXml });
                    // IMPORTANT: Update registry so same XML in same reassembly uses same Id
                    validSets.BorderFills.set(bfXml, targetId);
                    validSets.BorderFillIds.add(targetId);
                }
            }
            // Hancom HML uses BorderFillId for CHARSHAPE and BorderFill for others
            if (node.tagName === 'CHARSHAPE') {
                node.setAttribute('BorderFillId', targetId);
            } else {
                node.setAttribute('BorderFill', targetId);
            }
        } catch (e) {
            console.warn('[HML-V2 Generator] Failed to decode border XML', e);
        }
    }

    // Fallback Border: ONLY if no original border metadata exists AND no ID is current assigned
    if (node.tagName === 'TABLE' || node.tagName === 'CELL') {
        const hasId = node.getAttribute('BorderFill') || node.getAttribute('BorderFillId');
        const hasMetadata = node.getAttribute('data-hml-border-xml');

        if (!hasId && !hasMetadata) {
            // Find a solid border in template (usually Id 5 in this template)
            let fallbackId = validSets.StyleNames.get('기본스타일_보더') || '5';
            if (!validSets.BorderFillIds.has(fallbackId)) {
                fallbackId = Array.from(validSets.BorderFillIds)[0] || '1';
            }
            node.setAttribute('BorderFill', fallbackId);
        }
    }

    // Repair PICTURE structure (Nuclear Reconstruction)
    if (node.tagName === 'PICTURE') {
        repairPictureStructure(node as Element, serializer);
    }

    for (let i = 0; i < node.childNodes.length; i++) {
        sanitizeNodeStyles(node.childNodes[i], validSets, serializer, forcedCs, role);
    }
}

function repairPictureStructure(pic: Element, serializer: any) {
    // 1. Ensure IMAGE is a direct child
    // Search deep for IMAGE and move it up if needed.
    const images = pic.getElementsByTagName('IMAGE');
    if (images.length > 0) {
        const img = images[0];
        if (img.parentNode !== pic) {
            img.parentNode?.removeChild(img);
            pic.appendChild(img);
        }

        // Ensure IMAGE has attributes matching Control File
        if (!img.getAttribute('Effect')) img.setAttribute('Effect', 'RealPic');
        if (!img.getAttribute('Alpha')) img.setAttribute('Alpha', '0');

        // 2. Ensure SHAPEOBJECT exists
        let so = pic.getElementsByTagName('SHAPEOBJECT')[0];
        if (!so) {
            so = pic.ownerDocument.createElement('SHAPEOBJECT');
            // Useful attributes from Control File
            so.setAttribute('InstId', String(Math.floor(Math.random() * 100000000) + 2000000000));
            so.setAttribute('Lock', 'false');
            so.setAttribute('NumberingType', 'Figure');
            so.setAttribute('ZOrder', '0');
            pic.insertBefore(so, pic.firstChild); // Should be first
        }

        // 3. Ensure SIZE exists inside SHAPEOBJECT
        let size = so.getElementsByTagName('SIZE')[0];
        if (!size) {
            size = pic.ownerDocument.createElement('SIZE');
            size.setAttribute('Width', '17700'); // ~50mm
            size.setAttribute('Height', '12960'); // ~36mm
            size.setAttribute('WidthRelTo', 'Absolute');
            size.setAttribute('HeightRelTo', 'Absolute');
            size.setAttribute('Protect', 'false');
            so.appendChild(size);
        }

        // 4. Ensure POSITION exists inside SHAPEOBJECT (Contains TreatAsChar)
        let pos = so.getElementsByTagName('POSITION')[0];
        if (!pos) {
            pos = pic.ownerDocument.createElement('POSITION');
            pos.setAttribute('TreatAsChar', 'true'); // CRITICAL
            pos.setAttribute('HorzAlign', 'Left');
            pos.setAttribute('VertAlign', 'Top');
            pos.setAttribute('HorzRelTo', 'Column');
            pos.setAttribute('VertRelTo', 'Para');
            pos.setAttribute('FlowWithText', 'true');
            pos.setAttribute('AllowOverlap', 'false');
            so.appendChild(pos);
        } else {
            // Force TreatAsChar if it exists but is false
            pos.setAttribute('TreatAsChar', 'true');
        }

        // Remove TreatAsChar from PICTURE if present (It belongs in POSITION)
        if (pic.hasAttribute('TreatAsChar')) {
            pic.removeAttribute('TreatAsChar');
        }

        // 5. Ensure SHAPECOMPONENT exists (Sibling of SHAPEOBJECT in Control File)
        let sc = pic.getElementsByTagName('SHAPECOMPONENT')[0];
        if (!sc) {
            sc = pic.ownerDocument.createElement('SHAPECOMPONENT');
            sc.setAttribute('InstID', String(Math.floor(Math.random() * 1000000000)));
            sc.setAttribute('OriWidth', '17700');
            sc.setAttribute('OriHeight', '12960');
            sc.setAttribute('XPos', '0');
            sc.setAttribute('YPos', '0');
            sc.setAttribute('GroupLevel', '0');
            // Insert after SHAPEOBJECT
            if (so.nextSibling) {
                pic.insertBefore(sc, so.nextSibling);
            } else {
                pic.appendChild(sc);
            }
        }

        // 6. Ensure IMAGERECT exists (Sibling)
        let rect = pic.getElementsByTagName('IMAGERECT')[0];
        if (!rect) {
            rect = pic.ownerDocument.createElement('IMAGERECT');
            rect.setAttribute('X0', '0');
            rect.setAttribute('Y0', '0');
            rect.setAttribute('X1', '17700');
            rect.setAttribute('Y1', '0');
            rect.setAttribute('X2', '17700');
            rect.setAttribute('Y2', '12960');
            rect.setAttribute('X3', '0');
            rect.setAttribute('Y3', '12960');

            if (sc.nextSibling) {
                pic.insertBefore(rect, sc.nextSibling);
            } else {
                pic.appendChild(rect);
            }
        }

        // 7. Ensure IMAGECLIP exists (Sibling)
        let clip = pic.getElementsByTagName('IMAGECLIP')[0];
        if (!clip) {
            clip = pic.ownerDocument.createElement('IMAGECLIP');
            clip.setAttribute('Top', '0');
            clip.setAttribute('Left', '0');
            clip.setAttribute('Right', '17700'); // Should match width usually, or larger
            clip.setAttribute('Bottom', '12960');

            // Insert after IMAGERECT
            if (rect.nextSibling) {
                pic.insertBefore(clip, rect.nextSibling);
            } else {
                pic.appendChild(clip);
            }
        }
    }
}

// 본문 한 단의 폭(HWPUNIT). 못 읽으면 0.
function templateColumnWidth(xml: string): number {
    const num = (tag: string, key: string) => {
        const t = xml.match(new RegExp(`<${tag}\\b[^>]*>`));
        const v = t?.[0].match(new RegExp(`\\b${key}="(-?\\d+)"`));
        return v ? Number(v[1]) : NaN;
    };
    const landscape = /<PAGEDEF\b[^>]*Landscape="1"/.test(xml);
    const w = landscape ? num('PAGEDEF', 'Height') : num('PAGEDEF', 'Width');
    const l = num('PAGEMARGIN', 'Left'), r = num('PAGEMARGIN', 'Right');
    // 첫 쪽 머리 표 때문에 1단 정의가 먼저 나오는 양식이 있다 — 단 수가 가장 많은 정의(문제가 실리는 단)를 쓴다.
    let n = 1, gap = 0;
    for (const m of xml.matchAll(/<COLDEF\b[^>]*>/g)) {
        const c = Number(m[0].match(/\bCount="(\d+)"/)?.[1] || 1);
        if (c > n) { n = c; gap = Number(m[0].match(/\bSameGap="(-?\d+)"/)?.[1] || 0); }
    }
    const col = Math.floor((w - l - r - gap * (n - 1)) / n);
    return Number.isFinite(col) && col > 0 ? col : 0;
}

// 표의 바깥 폭이 target 보다 넓으면 target 에 맞춘다.
//   한 칸짜리 줄은 그 칸을, 세 칸짜리 줄(왼쪽 선·제목·오른쪽 선)은 양옆 칸을 줄여 제목 칸이 좁아지지 않게 한다. 그 밖은 같은 비율로.
function fitTableWidth(table: Element, target: number): void {
    const size = directElements(table, 'SHAPEOBJECT')[0]?.getElementsByTagName('SIZE')[0];
    const width = Number(size?.getAttribute('Width') || 0);
    if (!size || !width || width <= target) return;
    const delta = width - target;
    for (const row of directElements(table, 'ROW')) {
        const cells = directElements(row, 'CELL');
        const w = cells.map(c => Number(c.getAttribute('Width') || 0));
        const sum = w.reduce((a, b) => a + b, 0);
        if (!sum) continue;
        const cut = delta * sum / width;   // 병합으로 줄의 합이 표 폭과 다를 때를 대비
        if (cells.length === 3 && w[0] - cut / 2 > 300 && w[2] - cut / 2 > 300) {
            cells[0].setAttribute('Width', String(Math.floor(w[0] - cut / 2)));
            cells[2].setAttribute('Width', String(Math.floor(w[2] - cut / 2)));
        } else {
            cells.forEach((c, i) => c.setAttribute('Width', String(Math.floor(w[i] * (sum - cut) / sum))));
        }
    }
    size.setAttribute('Width', String(target));
}

const BOX_TITLE_MIN = 4921;   // 기본 양식의 「<보 기>」 제목 칸 폭 — 이보다 좁으면 제목이 두 줄로 꺾인다

function shrinkBoxPattern(patternXml: string, target: number, parser: any, serializer: any): string {
    const doc = parser.parseFromString(patternXml, 'text/xml');
    const table = doc.documentElement as Element;
    const size = directElements(table, 'SHAPEOBJECT')[0]?.getElementsByTagName('SIZE')[0];
    const before = Number(size?.getAttribute('Width') || 0);
    let changed = false;
    if (before > target) { fitTableWidth(table, target); changed = true; }
    // 제목 칸(세 칸짜리 줄의 가운데)이 좁아져 있으면 양옆에서 덜어 되돌린다
    for (const row of directElements(table, 'ROW')) {
        const cells = directElements(row, 'CELL');
        if (cells.length !== 3 || !(cells[1].textContent || '').trim()) continue;
        const w = cells.map(c => Number(c.getAttribute('Width') || 0));
        const need = BOX_TITLE_MIN - w[1];
        if (need <= 0 || w[0] - need / 2 < 300 || w[2] - need / 2 < 300) continue;
        cells[0].setAttribute('Width', String(w[0] - Math.ceil(need / 2)));
        cells[2].setAttribute('Width', String(w[2] - Math.floor(need / 2)));
        cells[1].setAttribute('Width', String(BOX_TITLE_MIN));
        changed = true;
    }
    return changed ? serializer.serializeToString(table) : patternXml;   // 안 바꿀 때는 글자 하나도 안 건드린다
}

function isEmptyParagraph(node: Element): boolean {
    return node.tagName === 'P' && !(node.textContent || '').trim()
        && !Array.from(node.getElementsByTagName('*')).some(el => !['TEXT', 'CHAR'].includes(el.tagName));
}

function removeTrailingEmptyParagraphs(container: Element): void {
    while (container.lastChild) {
        const last = container.lastChild;
        if (last.nodeType === 3 && !(last.textContent || '').trim()) {
            container.removeChild(last);
        } else if (last.nodeType === 1 && isEmptyParagraph(last as Element)) {
            container.removeChild(last);
        } else {
            break;
        }
    }
}

function directElements(node: Element, tagName: string): Element[] {
    return Array.from(node.childNodes).filter(
        (child): child is Element => child.nodeType === 1 && child.nodeName === tagName);
}

function getBoxParagraphs(container: Element): Element[] {
    const paralist = directElements(container, 'PARALIST')[0];
    return directElements(paralist || container, 'P');
}

const boxTitles: Record<string, string[]> = {
    BOX_BOGI: ['보기'],
    BOX_JOKUN: ['조건'],
    BOX_MIJU: ['미주', '해설', '정답', '정답및해설'],
    BOX_INNER: ['박스안'],
};

// [11/22] 파싱 때 박스 종류가 잘못 붙은 표(중산고 2024 2중간 7번: '<보 기>' 제목 칸이 있는 3×3 표가 BOX_JOKUN)는
//   제목 칸을 알아보지 못해 내용이 통째로 빠졌다. 직계 칸에 다른 박스의 제목이 있으면 그 종류로 본다.
function boxRoleOf(table: Element): string {
    const role = table.getAttribute('data-hml-style') || '';
    if (role !== 'BOX_BOGI' && role !== 'BOX_JOKUN') return role;
    const cells = directElements(table, 'ROW').flatMap(row => directElements(row, 'CELL'));
    if (cells.length < 2 || cells.some(c => isBoxTitle(c, role))) return role;
    const other = role === 'BOX_BOGI' ? 'BOX_JOKUN' : 'BOX_BOGI';
    return cells.some(c => isBoxTitle(c, other)) ? other : role;
}

function isBoxTitle(node: Element, role: string): boolean {
    if (hasBoxObjects(node)) return false;
    const text = (node.textContent || '').replace(/[\s<>〈〉《》\[\]【】()（）]/g, '');
    return (boxTitles[role] || []).includes(text);
}

function hasBoxObjects(node: Element): boolean {
    return ['TABLE', 'EQUATION', 'PICTURE', 'IMAGE', 'DRAWINGOBJECT'].some(
        tag => node.getElementsByTagName(tag).length > 0);
}

function extractBoxContent(table: Element, role: string): Element[] {
    // 직계 칸만 조사한다. 내용 속 증감표/대응표의 칸과 문단은 여기서 펼치지 않는다.
    const cells = directElements(table, 'ROW').flatMap(row => directElements(row, 'CELL'));
    if (cells.length === 1) return getBoxParagraphs(cells[0]);
    const titleCells = cells.filter(cell => isBoxTitle(cell, role));
    const contentCells = cells.filter(cell => !isBoxTitle(cell, role)
        && ((cell.textContent || '').trim() || hasBoxObjects(cell)));
    const hasDecoration = cells.length > titleCells.length + contentCells.length;
    const columns = Number(table.getAttribute('ColCount'));
    const fullWidthContent = columns > 0 && contentCells.every(
        cell => Number(cell.getAttribute('ColSpan') || '1') === columns);

    // 박스 틀 판정: 독립된 제목 칸 + 단일 내용 칸(또는 전폭 내용 행들),
    // 혹은 빈 장식 칸 + 전폭 내용 행들만 펼친다. 여러 열에 값이 든 표는
    // BOX_* 힌트가 있어도 실제 데이터 표로 보아 표째 보존한다(테두리 유무로 판정하지 않음).
    const isFrame = contentCells.length > 0 && (
        (titleCells.length > 0 && (contentCells.length === 1 || fullWidthContent))
        || (hasDecoration && fullWidthContent));
    return isFrame ? contentCells.flatMap(cell => getBoxParagraphs(cell)) : [table];
}

function wrapInBoxPattern(elements: any[], role: string, boxPatterns: Record<string, string>, serializer: any, parser: any, nextInstId: number, validSets: any): string {
    const patternXml = boxPatterns[role];
    if (!patternXml) {
        console.warn(`[HML-V2 Generator] No pattern found for role: ${role}`);
        return elements.map(el => {
            sanitizeNodeStyles(el, validSets, serializer, undefined, role);
            return serializer.serializeToString(el);
        }).join('\n');
    }

    try {
        const patternDoc = parser.parseFromString(patternXml, 'text/xml');
        const table = patternDoc.documentElement;

        // Update InstId for uniqueness
        table.setAttribute('data-hml-style', role);
        table.setAttribute('InstId', String(nextInstId));
        directElements(table, 'SHAPEOBJECT')[0]?.setAttribute('InstId', String(nextInstId));

        const cells = Array.from(table.getElementsByTagName('CELL')) as Element[];
        for (const cell of cells) {
            const pElem = cell.getElementsByTagName('P')[0];
            const text = (pElem?.textContent || '').trim();

            if (['보기박스', '조건박스', '미주박스', '해설박스', '정답박스', '박스안'].includes(text)) {
                // Find PARALIST to append content to
                const paralist = cell.getElementsByTagName('PARALIST')[0];
                if (paralist) {
                    // Clear the placeholder paragraphs but keep PARALIST and CELLMARGIN
                    while (paralist.firstChild) paralist.removeChild(paralist.firstChild);

                    // 1. Extract content to manifest
                    const contentToAppend: Element[] = [];
                    for (let k = 0; k < elements.length; k++) {
                        const el = elements[k];
                        const tagName = (el.tagName || '').toUpperCase();
                        if (tagName === 'TABLE') {
                            contentToAppend.push(...extractBoxContent(el, role));
                        } else {
                            contentToAppend.push(el);
                        }
                    }

                    // 2. Title Deduplication on the flattened content
                    const templateHasTitle = cells.some(c => isBoxTitle(c, role));

                    // 3. Append and Sanitize
                    for (let k = 0; k < contentToAppend.length; k++) {
                        const nodeToAppend = contentToAppend[k];
                        // 제목과 정확히 일치하는 문단만 제외한다. '보기'가 포함된 본문은 보존한다.
                        if (templateHasTitle && isBoxTitle(nodeToAppend, role)) continue;

                        // If it's a paragraph from a box, and it doesn't have its own role, give it the box role
                        if (nodeToAppend.tagName === 'P' && !nodeToAppend.hasAttribute('data-hml-style')) {
                            nodeToAppend.setAttribute('data-hml-style', role);
                        }

                        sanitizeNodeStyles(nodeToAppend, validSets, serializer);

                        nodeToAppend.removeAttribute('data-hml-style');
                        nodeToAppend.removeAttribute('data-hml-orig-style');
                        paralist.appendChild(nodeToAppend);
                    }
                }
                break;
            }
        }

        // Include template title/decorative paragraphs and all nested table paragraphs.
        sanitizeNodeStyles(table, validSets, serializer, undefined, role);
        return serializer.serializeToString(table);
    } catch (e) {
        console.error(`[HML-V2 Generator] Failed to wrap in box pattern for role ${role}`, e);
        return elements.map(el => serializer.serializeToString(el)).join('\n');
    }
}

export function generateHmlFile(
    templateContent: string,
    questions: any[],
    imagesByQuestion: Map<string, DbQuestionImage[]>,
    options?: { title?: string; date?: string }
): GenerateResult {
    const questionsWithImages: QuestionWithImages[] = questions.map(q => ({
        question: q,
        images: imagesByQuestion.get(q.id) || []
    }));
    return generateHmlFromTemplate(templateContent, questionsWithImages, options);
}


export function generateHmlV2(questionsWithImages: QuestionWithImages[]): GenerateResult {
    throw new Error('Use generateHmlFromTemplate');
}

function removeTableByInstId(hml: string, instId: string): string {
    // 1. Find the InstId location
    const instIdMarker = `InstId="${instId}"`;
    const instIdIdx = hml.indexOf(instIdMarker);
    if (instIdIdx === -1) {
        console.warn(`[HML-V2 Surgical Generator] Could not find InstId="${instId}" to remove table.`);
        return hml;
    }

    // 2. Scan BACKWARDS to find the opening <TABLE> tag that contains this InstId
    let tableStartIdx = -1;
    let searchPos = instIdIdx;

    while (true) {
        const openIdx = hml.lastIndexOf('<TABLE', searchPos);
        if (openIdx === -1) break; // Not found?

        const closeIdx = hml.indexOf('</TABLE>', openIdx);
        // If the table closes *before* our InstId, it's a sibling. Keep searching back.
        if (closeIdx !== -1 && closeIdx < instIdIdx) {
            searchPos = openIdx - 1;
            continue;
        }

        // Found it! This TABLE opens before InstId and doesn't close before it.
        tableStartIdx = openIdx;
        break;
    }

    if (tableStartIdx === -1) {
        console.warn(`[HML-V2 Surgical Generator] Could not find opening <TABLE> for InstId="${instId}".`);
        return hml;
    }

    // 3. Scan FORWARDS to find the matching </TABLE>
    // We need to handle nesting of <TABLE> ... </TABLE>
    let nesting = 0;
    let scanPos = tableStartIdx + '<TABLE'.length;
    let tableEndIdx = -1;

    while (scanPos < hml.length) {
        const nextOpen = hml.indexOf('<TABLE', scanPos);
        const nextClose = hml.indexOf('</TABLE>', scanPos);

        if (nextClose === -1) break; // Error: Unclosed table

        if (nextOpen !== -1 && nextOpen < nextClose) {
            // Nested table opens
            nesting++;
            scanPos = nextOpen + '<TABLE'.length;
        } else {
            // Table closes
            if (nesting > 0) {
                nesting--;
                scanPos = nextClose + '</TABLE>'.length;
            } else {
                // Determine the end of </TABLE>
                tableEndIdx = nextClose + '</TABLE>'.length;
                break;
            }
        }
    }

    if (tableEndIdx !== -1) {
        console.log(`[HML-V2 Surgical Generator] Surgically removing TABLE for InstId="${instId}" (Range: ${tableStartIdx}-${tableEndIdx})`);
        // Also remove following newline/whitespace if possible to leave clean XML
        let cutStart = tableStartIdx;
        let cutEnd = tableEndIdx;

        return hml.substring(0, cutStart) + hml.substring(cutEnd);
    }

    return hml;
}

// ═══════════════════════════════════════════════════════════
// [LAYOUT V3] 유틸리티 함수
// ═══════════════════════════════════════════════════════════

/**
 * base64 인코딩된 이미지 데이터에서 픽셀 높이를 추출한다.
 * PNG: IHDR 청크의 height 필드 (bytes 20-23, big-endian)
 * JPEG: SOF0/SOF2 마커의 height 필드
 * WebP: RIFF 컨테이너 내 VP8/VP8L/VP8X 청크
 */
function getImagePixelHeight(base64Data: string): number {
    // data:image/png;base64, 접두사 제거
    const cleanBase64 = base64Data.replace(/^data:image\/[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');

    if (buffer.length < 24) return 0;

    // PNG 감지: 시그니처 137 80 78 71 (\x89PNG)
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) {
        // IHDR: offset 16 = width(4B), offset 20 = height(4B), big-endian
        const height = buffer.readUInt32BE(20);
        return height;
    }

    // JPEG 감지: SOI 마커 0xFF 0xD8
    if (buffer[0] === 0xFF && buffer[1] === 0xD8) {
        let offset = 2;
        while (offset < buffer.length - 10) {
            if (buffer[offset] !== 0xFF) { offset++; continue; }
            const marker = buffer[offset + 1];
            // SOF0 (0xC0), SOF1 (0xC1), SOF2 (0xC2) — 이미지 프레임 마커
            if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
                // offset+2 = length(2B), offset+4 = precision(1B), offset+5 = height(2B)
                const height = buffer.readUInt16BE(offset + 5);
                return height;
            }
            // 다른 마커 → 길이 읽고 건너뛰기
            if (offset + 3 < buffer.length) {
                const segLen = buffer.readUInt16BE(offset + 2);
                offset += 2 + segLen;
            } else {
                break;
            }
        }
    }

    // WebP 감지: "RIFF" + size + "WEBP"
    if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
        buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) {
        
        const chunkType = buffer.toString('ascii', 12, 16);
        
        // VP8X (Extended): canvas size at offset 24-29
        if (chunkType === 'VP8X' && buffer.length >= 30) {
            const height = (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16)) + 1;
            return height;
        }
        
        // VP8L (Lossless): dimensions at offset 21-24
        if (chunkType === 'VP8L' && buffer.length >= 25) {
            if (buffer[21] === 0x2F) {
                const bits = buffer.readUInt32LE(22);
                const height = ((bits >> 14) & 0x3FFF) + 1;
                return height;
            }
        }
        
        // VP8 (Lossy): find start code 0x9D 0x01 0x2A
        if (chunkType === 'VP8 ' && buffer.length >= 30) {
            for (let i = 20; i < Math.min(buffer.length - 6, 40); i++) {
                if (buffer[i] === 0x9D && buffer[i+1] === 0x01 && buffer[i+2] === 0x2A) {
                    const height = buffer.readUInt16LE(i + 5) & 0x3FFF;
                    return height;
                }
            }
        }
    }

    return 0; // 알 수 없는 포맷
}


/**
 * 그리디 빈 패킹으로 문제들을 단(column)에 배치한다.
 * @param questionLines 각 문제의 줄 수 배열
 * @param page1Lines 첫 페이지 단 높이 (줄 수)
 * @param defaultLines 2페이지 이후 단 높이 (줄 수)
 * @param minGutter 문제 사이 최소 풀이 여백 (줄 수)
 * @returns 각 문제에 대한 { gutterLines, colBreakAfter } 배열
 */
function packColumns(
    questionLines: number[],
    page1Lines: number,
    defaultLines: number,
    minGutter: number,
    questionsPerColumn: number = 2
): { gutterLines: number; colBreakAfter: boolean }[] {
    if (questionLines.length === 0) return [];

    // 단(column) 구조: 각 단에 들어갈 문제 인덱스들
    const columns: { questionIndices: number[]; capacity: number }[] = [];

    const getColumnCapacity = (colIdx: number) => {
        // 첫 2개 단 (= 페이지 1)은 page1Lines, 이후는 defaultLines
        return colIdx < 2 ? page1Lines : defaultLines;
    };

    // [회귀 복원 2026-08-30] questionsPerColumn 은 '고정' 이 아니라 '상한' 이다.
    //
    // fca3b6b9(6/1 19:18) 에서 높이 기반 패킹(안 들어가면 다음 단으로)을 구현했는데,
    // 3시간 뒤 2d97f974(6/1 22:43) '열당 문제 수 선택' 을 넣으면서 usedLines·capacity 비교가
    // 통째로 지워지고 무조건 N개씩 자르는 고정 분할이 됐다.
    // 그 결과 실측(4개 회차): 한 단 1문제 2% · **2문제 26%** · 3문제 51% 의 단이 용량을 넘겼다.
    // (양정고 2026 1학기중간 기하는 2문제 설정에서 10단 중 6단이 넘침)
    // 넘치면 한글이 다음 단으로 흘리는데 코드가 그 뒤에 ColBreak 를 또 넣어 빈 단이 생긴다.
    //
    // → 두 조건을 함께 본다: ①N개를 채웠거나 ②높이가 안 맞으면 다음 단으로.
    //   사용자가 고른 수는 지켜지되(넘지 않음), 큰 문항이 걸린 단만 한 개 적게 들어간다.
    let colIdx = 0;
    let cur = { questionIndices: [] as number[], capacity: getColumnCapacity(0), usedLines: 0 };
    const flush = () => {
        if (cur.questionIndices.length === 0) return;
        columns.push({ questionIndices: [...cur.questionIndices], capacity: cur.capacity });
        colIdx++;
        cur = { questionIndices: [], capacity: getColumnCapacity(colIdx), usedLines: 0 };
    };
    for (let i = 0; i < questionLines.length; i++) {
        const needed = questionLines[i] + minGutter;
        const full = cur.questionIndices.length >= questionsPerColumn;
        const tooTall = cur.questionIndices.length > 0 && cur.usedLines + needed > cur.capacity;
        if (full || tooTall) flush();
        cur.questionIndices.push(i);
        cur.usedLines += needed;
    }
    flush();

    console.log(`[LAYOUT V3] Total columns: ${columns.length}, distribution: ${columns.map(c => c.questionIndices.length).join(', ')}`);

    // 결과 배열 생성: 각 문제에 대한 gutter + colBreak 결정
    const result: { gutterLines: number; colBreakAfter: boolean }[] = new Array(questionLines.length);

    for (const col of columns) {
        const indices = col.questionIndices;
        const totalQuestionLines = indices.reduce((sum, idx) => sum + questionLines[idx], 0);

        // [2026-08-31] 단 끝에 2줄만 남긴다(사용자 지시).
        //
        // 여유를 아예 0 으로 뒀다가 **쪽의 1/3 이 백지**가 됐다(영동고 22문항 실측:
        // 열당1 39쪽 중 17쪽, 열당2 23쪽 중 9쪽, 열당3 19쪽 중 6쪽이 빈 쪽).
        // 여백이 단 용량을 정확히 채우도록 계산되는데 실제 조판에서 아주 조금 넘치고,
        // 넘친 여백(빈 문단뿐)이 다음 쪽으로 흘러 백지가 된 뒤 우리 단나눔이 또 들어간다.
        //
        // ⚠ 여유는 대증요법이다. 진짜 원인은 실측이 '잉크 범위'(첫 글자~마지막 글자)라
        //    문항마다 조금씩 작게 잡히는 것이다. 그걸 고치면 여유 없이도 맞는다.
        const SAFETY_LINES = 2;
        const remainingSpace = Math.max(0, col.capacity - SAFETY_LINES - totalQuestionLines);
        const gutterPerQuestion = Math.floor(remainingSpace / indices.length);
        const extraGutter = remainingSpace - gutterPerQuestion * indices.length; // 나머지 줄은 앞 문제에 1줄씩 추가

        const isLastColumn = (col === columns[columns.length - 1]);

        for (let j = 0; j < indices.length; j++) {
            const qIdx = indices[j];
            const isLastInColumn = (j === indices.length - 1);
            const gutter = gutterPerQuestion + (j < extraGutter ? 1 : 0);

            // [2026-08-31] 여백 상한(MAX_GUTTER)을 없앴다.
            //
            // 8/30 에 내가 임의로 넣은 값이다("15줄은 너무 넓다"고 혼자 판단). 사용자 지시가 아니었고,
            // 설계 의도와 어긋난다. 의도는 이것이다 —
            //   단 용량에서 문항 높이 합을 뺀 나머지를 문항 사이에 **전부 나눠 넣는다**.
            //   예) 1단 51줄에 3·4·5줄짜리 3문항 → 남는 39줄을 나눠 문항당 12~13줄.
            // 상한을 두면 남는 줄이 단 아래에 빈 공간으로 버려져 지면만 낭비된다.
            //
            // 풀이 여백의 넓이는 사용자가 '열당 문제 수' 로 조절한다. 그게 그 설정의 의미다.
            const finalGutter = Math.max(minGutter, gutter);

            // [2026-08-31] 이미 넘친 단 뒤에는 단나눔을 넣지 않는다 — 빈 쪽이 생긴다.
            //
            // 한 쪽(46줄)보다 큰 문항이 실측 15,096개 중 65개(0.4%) 있다. 최대 98줄이다.
            // 그런 문항은 물리적으로 한 쪽에 못 들어가서 한글이 알아서 다음 쪽으로 흘린다.
            // 그런데 우리가 그 뒤에 ColumnBreak 를 또 넣으면 한글은 이미 넘어간 쪽에서
            // 한 번 더 끊어 **빈 쪽**을 만든다(실측: 문항 15가 51줄일 때 8·9쪽이 통째로 비었다).
            // 넘친 단은 한글이 이미 쪽을 넘겼으니 우리가 끊을 필요가 없다.
            const columnOverflows = totalQuestionLines >= col.capacity;

            result[qIdx] = {
                gutterLines: finalGutter,
                // 마지막 단의 마지막 문제는 ColBreak 불필요
                colBreakAfter: isLastInColumn && !isLastColumn && !columnOverflows
            };
        }
    }

    return result;
}
