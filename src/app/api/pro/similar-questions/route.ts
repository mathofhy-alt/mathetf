
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { isPersonalDbFree } from '@/lib/config';
import { canSeeSolutions } from '@/lib/questions/imageAccess';
import { loadCardImages } from '@/lib/questions/cardImages';

/**
 * GET /api/pro/similar-questions?id={questionId}&limit={limit}&basis={statement|solution}
 *
 * 유사도 기준이 둘이다.
 *  - solution(기본, 기존 동작): questions.embedding — content_xml 전체를 임베딩한 값인데
 *    HML 파서가 미주(해설)를 문항에 함께 담아 실측 약 75%가 해설이다. 사실상 '풀이 유사'.
 *  - statement: questions.embedding_statement — 해설(ENDNOTE)을 뺀 발문만의 임베딩. '문제 유사'.
 *
 * ⚠ statement 를 골랐는데 원본에 발문 임베딩이 아직 없으면(백필 미완) solution 으로 폴백하고
 *   응답에 basis 를 실어 알려준다. 화면이 빈 채로 남는 것보다 낫다.
 */
export async function GET(req: NextRequest) {
    const supabase = createClient();

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    // [12/22] 상한 20 — 전에는 요청이 정한 만큼(limit=500 도) 그대로 돌려줬다
    const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '5') || 5, 1), 20);
    const threshold = parseFloat(searchParams.get('threshold') || '0.5');
    const basisParam = searchParams.get('basis') === 'statement' ? 'statement' : 'solution';

    if (!id) {
        return NextResponse.json({ success: false, error: 'Missing question ID' }, { status: 400 });
    }

    try {
        // [성능 2026-10-01] 미리 계산한 유사문항(question_similar)을 먼저 본다.
        // 실측: 누를 때마다 하던 벡터 검색이 0.5~3.7초 → 표 조회 2번(~0.1초).
        // 표에 없는 문항(방금 등록된 문항, 표가 아직 없는 환경)은 아래 예전 벡터 검색으로 간다.
        //
        // [10/13 유사문항 품질] 50문항×상위5 를 강사 기준으로 채점(쓸 만한가 O/△): 발문 유사도 순서 56% → 아래 합산 점수 65%.
        //   ① 두 기준(발문·풀이) 목록을 합치고  점수 = 발문유사 + 풀이유사 − 0.02×난이도차 + 0.03×개념태그 겹침
        //      (발문·풀이 유사도만으론 '같은 단원 다른 풀이'를 못 가르고, 태그·난이도가 그걸 조금 가른다 — 459쌍 실측)
        //   ② 똑같은 문제(가형·나형 중복 출제, 학교가 평가원 문제를 그대로 낸 것)는 뺀다 — 본문+수식이 같으면 같은 문제
        //   ③ 변형 회차 짝([id, 1, 'variant'], scripts/inject_variant_pairs.py)은 단원·임계값과 상관없이 맨 위
        //   basis=solution 을 고르면 풀이 유사도에 같은 유형 가산을 적용한다(화면의 '풀이 유사' 토글).
        const admin = createAdminClient();
        // [12/22] log=1 = 「유사 창을 실제로 열었다」는 기록만 남기는 가벼운 갈래(로그인 확인 → 1행 기록 → 끝).
        //   화면의 미리 받기(버튼에 올리기만 해도 나감)는 nolog=1 로 기록하지 않고, 창이 열릴 때 이 요청을 한 번 보낸다.
        if (searchParams.get('log') === '1') {
            const { data: who, error: whoError } = await supabase.auth.getUser();
            if (whoError || !who?.user) return NextResponse.json({success:false,error:'로그인 후 유사 문항을 찾아볼 수 있습니다.'},{status:401});
            await admin.from('similar_click_log').insert({ question_id: id }).then(() => null, () => null);
            return NextResponse.json({ success: true, logged: true });
        }
        // [12/22] meta=1&img=1 = 카드 그림 정보도 이 응답에 같이(아래 images). 해설 캡쳐 권한 확인은 첫 조회와 동시에 돌게 미리 시작해 둔다(실패하면 false).
        const metaOnly = searchParams.get('meta') === '1';
        const wantImages = searchParams.get('img') === '1';
        const solutionsAllowed: Promise<boolean> = !metaOnly || wantImages ? canSeeSolutions() : Promise.resolve(false);
        //   [10/14 재정렬] basis='rerank' = 후보 20개를 LLM(Haiku)이 발문·해설을 읽고 다시 줄 세운 결과(scripts/similar_rerank_*.py).
        //   개발 40사례 실측 상위5 적합 108→130/200. 있으면 그 순서를 맨 앞에 쓰고, 없으면 아래 합산 점수 그대로.
        //   유사 버튼 클릭은 similar_click_log 에 남겨 재정렬 우선순위로 쓴다(표가 아직 없으면 실패해도 무시).
        //   [12/5] question_ext_class = 확장 후보(재정렬 70~89점)를 코덱스가 원본과 비교한 분류 [[후보id, kind, level, change], ...]
        const [authRes, preRes, extRes] = await Promise.all([
            supabase.auth.getUser(),
            admin.from('question_similar').select('basis, neighbors').eq('question_id', id).in('basis', ['statement', 'solution', 'rerank']),
            admin.from('question_ext_class').select('items').eq('question_id', id).maybeSingle(),
        ]);
        const user = authRes.data?.user;
        if (authRes.error || !user) {
            return NextResponse.json({success:false,error:'로그인 후 유사 문항을 찾아볼 수 있습니다.'},{status:401});
        }
        // [12/4] 클릭 기록은 로그인 확인 뒤에 — 전에는 비로그인 요청도 기록돼 재정렬 우선순위를 부풀릴 수 있었다
        // [12/22] nolog=1(유사문항 자동추가) 은 버튼 클릭이 아니므로 남기지 않는다 — 문항 수만큼 기록돼 우선순위를 부풀렸다
        // [12/22] 기록은 여기서 시작만 하고 아래 후보 조회와 동시에 돌린다(전에는 이 1행을 다 쓴 뒤에야 조회를 시작했다).
        //   응답 전에 반드시 기다린다(아래 await logDone) — 기다리지 않으면 버셀에서 응답 뒤 끊겨 기록이 유실된다.
        const logDone: Promise<null> = searchParams.get('nolog') === '1' ? Promise.resolve(null)
            : Promise.resolve(admin.from('similar_click_log').insert({ question_id: id }).then(() => null, () => null));
        const isAdmin = user.email === 'mathofhy@naver.com';
        let precomputed: any[] | null = null;
        // [12/4 대표] 쌍둥이 문항(같은 구조, 수치만 다름) / 확장 문항(같은 원리, 새 설정) 두 탭.
        //   재정렬 점수 90+ = 쌍둥이(채점 기준이 「숫자·좌표만 바꾼 변형 90~100」), 그 아래 = 확장. 변형 회차 짝은 확장 맨 위.
        //   재정렬 전 문항은 나누지 않는다 — 숫자 지운 문장 비교는 재정렬 판정과 최대 68%만 맞아(12/4 1,810쌍) 쓸 수 없었다.
        let hasRerank = false;
        type Nb = [string, number] | [string, number, string];
        const lists: Record<string, Nb[]> = {};
        for (const r of (preRes.data || []) as any[]) lists[r.basis] = Array.isArray(r.neighbors) ? r.neighbors : [];
        const stmt = lists.statement || [], sol = lists.solution || [];
        const combined = basisParam === 'statement' && stmt.length > 0;
        const main: Nb[] = combined ? stmt : (lists[basisParam] || []);
        if (!preRes.error && (main.length > 0 || (combined && sol.length > 0))) {
            const variantIds = new Set<string>([...stmt, ...sol].filter(p => p[2] === 'variant').map(p => p[0]));
            const simS = new Map(stmt.map(([q, s]) => [q, Number(s)])), simO = new Map(sol.map(([q, s]) => [q, Number(s)]));
            const rr = combined ? (lists.rerank || []) : [];
            const rrScore = new Map(rr.map(([q, s]) => [q, Number(s)]));
            hasRerank = rr.length > 0;
            // [12/5] 확장 분류 — 코덱스가 「다름」·「그대로」로 본 후보는 확장 탭에서 빼고, 분류된 카드에 원본 대비 난이도·바꾼 방식을 붙인다.
            //   분류는 확장 상위 10개(같은 단원 70~89점)만 했으므로 11위 이하 후보는 딱지 없이 그대로 둔다(「전체」 칸에만 잡힘).
            //   재정렬을 다시 저장·삭제하면 DB 트리거가 그 문항 분류를 지운다(마이그레이션 20261205) → 낡은 분류가 새 후보를 가리지 않는다.
            type Ext = { kind: string; level: string; change: string };
            const extCls = new Map<string, Ext>();
            for (const it of (Array.isArray(extRes.data?.items) ? extRes.data!.items : []) as any[]) {
                if (Array.isArray(it) && typeof it[0] === 'string') extCls.set(it[0], { kind: String(it[1]), level: String(it[2]), change: String(it[3] || '') });
            }
            const allCandIds = Array.from(new Set((combined ? [...rr, ...stmt, ...sol] : main).map(p => p[0])));
            // [12/22] 유사 창(split=1)이고 재정렬이 있으면 결과에 나갈 수 있는 것은 쌍둥이·확장 = 「재정렬 목록 + 변형 짝」뿐이다.
            //   발문·풀이 목록에만 있는 후보(band 'other')는 아래 split 에서 전부 버려지므로 그 글(요청당 평균 58KB 중 약 2/3)을 읽지 않는다.
            //   재정렬·변형 후보의 점수(5 이상·9)는 그 밖 후보(최대 약 3)보다 항상 높아 순서·중복 제거 결과가 같다. 유형 가산(question_types)도 그 밖 후보에만 붙으므로 읽지 않는다.
            const narrowIds = searchParams.get('split') === '1' && rr.length > 0
                ? Array.from(new Set([...rr.map(p => p[0]), ...variantIds])) : null;
            const SEL = 'id, school, grade, year, semester, subject, unit, question_number, key_concepts, difficulty, source_db_id, question_type, is_off_curriculum, plain_text, equation_scripts';
            // 후보 id 목록 하나로 결과 목록을 만든다. 원본·후보 조회가 실패하면 null(= 실시간 검색으로).
            const build = async (candIds: string[], withTypes: boolean): Promise<any[] | null> => {
            const [{ data: srcRow }, { data: rows, error: rowsError }, { data: typeRows }] = await Promise.all([
                admin.from('questions').select('unit, difficulty, key_concepts, plain_text, equation_scripts').eq('id', id).maybeSingle(),
                candIds.length ? admin.from('questions').select(SEL).in('id', candIds).eq('work_status', 'sorted')
                    : Promise.resolve({ data: [] as any[], error: null }),
                candIds.length && withTypes ? admin.from('question_types').select('question_id, unit, code').in('question_id', [id, ...candIds])
                    .then(({ data, error }) => ({ data: error ? [] : (data || []) }), () => ({ data: [] }))
                    : Promise.resolve({ data: [] as any[] }),
                logDone,   // [12/22] 클릭 기록을 이 조회들과 같이 기다린다
            ]);
            let list: any[] | null = null;
            if (srcRow && !rowsError) {
                const sig = (r: any) => `${String(r.plain_text || '').replace(/\s|[①②③④⑤]/g, '')}|${(Array.isArray(r.equation_scripts) ? r.equation_scripts.join(' ') : String(r.equation_scripts || '')).replace(/\s/g, '')}`;
                const tagsOf = (r: any): Set<string> => {
                    const t = r.key_concepts; let arr: string[] = [];
                    if (Array.isArray(t)) arr = t.map(String);
                    else if (typeof t === 'string') arr = t.match(/#[^'",\]]+/g) || [];
                    return new Set(arr.map(x => x.trim()));
                };
                const srcSig = sig(srcRow), srcTags = tagsOf(srcRow), srcDiff = Number(srcRow.difficulty) || 5;
                const floorS = stmt.length ? Math.min(...stmt.map(p => Number(p[1]))) - 0.01 : 0.85;
                const floorO = sol.length ? Math.min(...sol.map(p => Number(p[1]))) - 0.01 : 0.85;
                const byId = new Map((rows || []).map((r: any) => [r.id, r]));
                const typesById = new Map(typeRows.map(t => [t.question_id, t]));
                const srcType = typesById.get(id);
                const scored: any[] = [];
                for (const qid of candIds) {
                    const r = byId.get(qid); if (!r) continue;
                    const isVariant = variantIds.has(qid);
                    if (!isVariant && srcRow.unit && r.unit !== srcRow.unit) continue;
                    const ss = simS.get(qid) ?? floorS, so = simO.get(qid) ?? floorO;
                    const shown = combined ? Math.max(ss, so) : (simS.get(qid) ?? so);
                    if (!isVariant && shown <= 1 - threshold) continue;
                    if (!isVariant && srcSig.length > 1 && sig(r) === srcSig) continue;   // ② 같은 문제
                    let tagHit = 0; for (const t of tagsOf(r)) if (srcTags.has(t)) tagHit++;
                    const rrs = rrScore.get(qid);
                    const candidateType = typesById.get(qid);
                    // [10/19 같은 유형 우선] 40문항×20후보 실측 상위5 적합 108→130/200: 같은 (unit, code)에 +1 (적합률 같은 유형 75%, 다른 유형 14%).
                    const typeBonus = srcType?.unit != null && srcType.code != null
                        && candidateType?.unit === srcType.unit && candidateType?.code === srcType.code ? 1 : 0;
                    const score = isVariant ? 9 : rrs !== undefined ? 5 + rrs / 100   // 재정렬된 후보는 합산 점수(최대 약 2.1)보다 항상 위
                        : (combined
                        ? ss + so - 0.02 * Math.abs((Number(r.difficulty) || 5) - srcDiff) + 0.03 * tagHit
                        : shown) + typeBonus;
                    // 확장은 변형 짝과 재정렬 70~89점(「원리·흐름은 같고 설정이 바뀐 응용」)만. 70점 미만(핵심 추론이 다름)·재정렬 밖 후보는 탭에 안 낸다(12/4 검토 — 확장 상위 10개에 60점 이하가 섞인 문항 44%).
                    let band = isVariant ? 'ext' : rrs === undefined ? 'other' : rrs >= 90 ? 'twin' : rrs >= 70 ? 'ext' : 'other';
                    const ext = band === 'ext' ? extCls.get(qid) : undefined;
                    if (band === 'ext' && !isVariant && (ext?.kind === 'diff' || ext?.kind === 'same')) band = 'other';
                    scored.push({ r, score, shown, isVariant, band, ext });
                }
                scored.sort((a, b) => b.score - a.score);
                const seen = new Set<string>(); list = [];
                for (const x of scored) {
                    const k = sig(x.r); if (k.length > 1 && seen.has(k)) continue; seen.add(k);   // ② 후보끼리 같은 문제
                    const { plain_text, equation_scripts, ...pub } = x.r;   // 발문 텍스트는 응답에 싣지 않는다(스크래핑 우려)
                    list.push({ ...pub, similarity: x.shown, band: x.band, ...(x.isVariant ? { relation: 'variant' } : {}), ...(x.ext && x.band === 'ext' ? { ext: x.ext } : {}) });
                }
            }
            return list;
            };
            let built = await build(narrowIds ?? allCandIds, !narrowIds);
            // 줄인 후보가 전부 걸러졌으면(드묾) 예전 후보 전체로 다시 계산한다 — 「실시간 검색으로 넘길지」 판정을 줄이기 전과 똑같이 하려고
            if (narrowIds && built && built.length === 0 && allCandIds.length > narrowIds.length) built = await build(allCandIds, true);
            // 계산 뒤 단원이 바뀌는 등으로 저장된 목록이 전부 걸러졌으면 실시간 검색으로 넘긴다
            precomputed = built && built.length === 0 && allCandIds.length > 0 ? null : built;
        }
        await logDone;   // [12/22] 미리 계산이 없는 갈래에서도 응답 전에 기록을 끝낸다

        // 예전 경로에서만 원본 임베딩을 읽는다(벡터 2개 ≈ 40KB 라 미리계산 경로에선 안 읽는다)
        const source = precomputed ? null : (await admin.from('questions').select('embedding, embedding_statement, unit').eq('id', id).single()).data;   // [10/8] 회원 권한 문항 읽기 봉쇄 — 서버 권한(임베딩은 응답에 안 나감)
        if (!precomputed && !source) {
            return NextResponse.json({ success: false, error: '원본 문항을 찾을 수 없습니다. 다른 문항을 선택해주세요.' }, { status: 404 });
        }

        // 발문 임베딩이 아직 없는 문항은 기존 기준으로 되돌린다(백필 진행 중에도 화면이 살아 있게).
        const basis: 'statement' | 'solution' = precomputed ? basisParam :
            basisParam === 'statement' && source!.embedding_statement ? 'statement' : 'solution';
        const queryEmbedding = precomputed ? null : basis === 'statement' ? source!.embedding_statement : source!.embedding;

        if (!precomputed && !queryEmbedding) {
            return NextResponse.json({
                success: false,
                error: process.env.NEXT_PUBLIC_LOCAL_PREVIEW === '1' ? '검토 화면에는 유사문항 추천 결과가 포함되지 않았습니다. 실제 기출 선택·저장·같은 범위 재출제를 이용할 수 있습니다.' : '이 문항의 유사문항 검색 자료가 아직 준비되지 않았습니다. 다른 문항을 선택하거나 같은 범위로 자동 출제해주세요.'
            }, { status: 400 });
        }

        // 2. 구매 DB 목록 — metadataFilter(유료모드 전용)에만 쓰임.
        // [성능] 무료모드/어드민은 필터를 안 거치므로 조회 자체를 생략 (왕복 1회 절약).
        let purchasedDbs: any[] = [];

        if (!isAdmin && !isPersonalDbFree()) {
            // [PAID MODE] 구매한 DB만 허용
            const { data: purchases, error: purchaseError } = await supabase
                .from('purchases')
                .select(`
                    exam_materials!inner (
                        id, title, school, grade, semester, exam_type, subject, file_type, content_type
                    )
                `)
                .eq('user_id', user.id);

            if (purchaseError) {
                console.error("Purchase Fetch Error:", purchaseError);
                return NextResponse.json({ success: false, error: '이용 가능한 출제 자료를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.' }, { status: 500 });
            }

            const dbPurchases = purchases?.filter((p: any) =>
                p.exam_materials.file_type === 'DB' ||
                p.exam_materials.content_type === '개인DB'
            ) || [];
            purchasedDbs = dbPurchases.map((p: any) => p.exam_materials);
        }

        // 구매한 DB의 exam_materials ID 목록 → RPC에 전달해 DB 레벨에서 필터링
        // 무료 모드/어드민은 null (전체 허용), 유료 모드는 구매한 DB ID 목록
        const allowedBinIds = (isAdmin || isPersonalDbFree())
            ? null
            : (purchasedDbs.length > 0 ? purchasedDbs.map((db: any) => db.id) : null);

        if (!isAdmin && !isPersonalDbFree() && purchasedDbs.length === 0) {
            return NextResponse.json({ success: false, error: '구매한 DB가 없습니다.', data: [] });
        }

        // 3. Perform Vector Search via RPC (구매한 DB 범위 안에서만 검색) — 미리계산이 없을 때만
        let similarQuestions: any[] | null = precomputed;
        if (!precomputed) {
            const { data, error: searchError } = await admin   // [10/8] 두 RPC 모두 sorted 만 돌려준다
                .rpc(basis === 'statement' ? 'match_questions_statement' : 'match_questions', {
                    query_embedding: queryEmbedding,
                    match_threshold: 1 - threshold,
                    match_count: limit * 5, // 여유있게 limit의 5배만 가져오면 충분
                    filter_exclude_id: id,
                    target_unit: source!.unit,
                    allowed_bin_ids: allowedBinIds // ★ DB 레벨 필터링
                });
            if (searchError) throw searchError;
            // [12/22] 발문 글(plain_text)은 응답에 싣지 않는다 — 미리 계산 갈래는 이미 빼는데 이 갈래만 그대로 나갔다(화면은 쓰지 않는다)
            similarQuestions = (data || []).map(({ plain_text, ...pub }: any) => { void plain_text; return pub; });
        }

        // 4. Filter results based on purchased DB metadata
        const metadataFilter = (q: any) => {
            return purchasedDbs.some((db: any) => {
                // School Check (Flexible match exactly like the new sync logic)
                const qName = (q.school || '').replace(/고등학교|고/g, '');
                const dbName = (db.school || '').replace(/고등학교|고/g, '');
                if (qName !== dbName) return false;

                // Grade Mapping & Check
                let dbGrade = String(db.grade);
                if (dbGrade && !dbGrade.startsWith('고') && ['1', '2', '3'].includes(dbGrade)) {
                    dbGrade = `고${dbGrade}`;
                }
                if (q.grade && q.grade !== dbGrade) return false;

                // Year Mapping & Check
                let dbYear = String(db.exam_year || db.year || '');
                if (!dbYear && db.title) {
                    const match = db.title.match(/20[0-9]{2}/);
                    if (match) dbYear = match[0];
                }
                if (dbYear && q.year && String(q.year) !== dbYear) return false;

                // Semester/ExamType Mapping
                if (db.semester && db.exam_type) {
                    const semNum = String(db.semester).replace(/[^0-9]/g, '');
                    const typeShort = db.exam_type.includes('중간') ? '중간' : (db.exam_type.includes('기말') ? '기말' : '');
                    if (semNum && typeShort) {
                        const expectedSem = `${semNum}학기${typeShort}`;
                        if (q.semester && q.semester !== expectedSem) return false;
                    }
                }

                // Subject Check
                if (db.subject && q.subject !== db.subject) return false;

                return true;
            });
        };

        let results = similarQuestions || [];

        // [버그수정] 구매 필터는 JS(metadataFilter)에서 적용한다.
        // questions 테이블엔 exam_materials 와 연결되는 컬럼이 없어 DB 레벨 필터(allowed_bin_ids)가
        // 불가능했고(존재하지 않는 컬럼 참조로 유료모드에서 RPC가 터지는 잠복 버그),
        // match_questions 는 인덱스 경로로 단일화 + 필터는 여기서 수행.
        if (!isAdmin && !isPersonalDbFree()) {
            results = results.filter(metadataFilter);
        }

        // Filter by Unit (Strict matching as requested previously) — 미리계산 경로는 위에서 이미 걸렀다
        if (source?.unit) {
            results = results.filter((q: any) => q.unit === source.unit);
        }

        // [12/4] split=1(유사 창): 재정렬된 문항이면 쌍둥이·확장을 각각 limit 개까지. 그 밖(자동추가 limit=1·재정렬 전)은 예전처럼 앞에서 limit 개.
        const split = searchParams.get('split') === '1' && !!precomputed && hasRerank;
        if (split) {
            results = [...results.filter((q: any) => q.band === 'twin').slice(0, limit), ...results.filter((q: any) => q.band === 'ext').slice(0, limit)];
        } else {
            results = results.slice(0, limit);
        }
        // 실시간 검색(RPC) 결과에는 semester 가 없다 — 카드 출처 줄(「1학기 중간」)용으로 한 번 더 읽어 붙인다
        if (!precomputed && results.length > 0) {
            const { data: sems } = await admin.from('questions').select('id, semester').in('id', results.map((q: any) => q.id));
            const semOf = new Map((sems || []).map((s: any) => [s.id, s.semester]));
            results = results.map((q: any) => ({ ...q, semester: q.semester ?? semOf.get(q.id) ?? null }));
        }

        // [성능] meta=1 이면 이미지를 싣지 않고 즉시 반환 (모달이 카드 먼저 띄우고
        // 이미지는 /api/questions/images 로 따로 받음 → 스피너 시간 단축)
        if (metaOnly) {
            // [12/22] img=1 이면 카드 그림 정보를 같이 싣는다 — 전에는 화면이 이 응답을 받은 뒤 /api/questions/images 로 한 번 더 왕복했다(검색은 12/5 에 합쳤다).
            //   규칙은 그 라우트와 같은 함수(loadCardImages: 비공개 차단·해설 권한). 실패하거나 2초를 넘기면 싣지 않고, 화면이 예전처럼 따로 받는다.
            let images: Record<string, any[]> | null = null;
            if (wantImages && results.length > 0) {
                try {
                    images = await Promise.race([
                        loadCardImages(admin, results.map((q: any) => String(q.id)), { withSolutions: solutionsAllowed }),
                        new Promise<null>(resolve => setTimeout(() => resolve(null), 2000)),
                    ]);
                } catch (e) { console.error('[similar-questions] images:', (e as Error)?.message); }
            }
            results = results.map((q: any) => ({ ...q, question_images: null }));
            return NextResponse.json({ success: true, data: results, basis, split, ...(images ? { images } : {}) });
        }

        // 5. RPC 결과를 그대로 사용, question_images만 별도 조회 후 merge
        //    (기존: questions 전체 재조회 + question_images JOIN → DB 왕복 2회)
        //    (개선: question_images만 조회 → DB 왕복 1회 감소, 전송 데이터 대폭 감소)
        if (results.length > 0) {
            const resultIds = results.map((r: any) => r.id);
            const similarityMap = Object.fromEntries(
                results.map((r: any) => [r.id, r.similarity])
            );

            // [보안 12/22] 그림은 검색·그림 API 와 같은 규칙으로 거른다(loadCardImages).
            //   전에는 select('*') 그대로 돌려줘 이용권 없는 회원도 해설 캡쳐 주소와 한글 원본 그림을 받을 수 있었다.
            const imagesMap = await loadCardImages(admin, resultIds, { withSolutions: solutionsAllowed });   // [12/22] 권한 확인은 위에서 미리 시작해 둔 것

            // RPC 결과 순서 유지하면서 similarity + images 병합
            const rpcResults = results;
            results = resultIds
                .map((rid: string) => {
                    const q = rpcResults.find((r: any) => r.id === rid);
                    if (!q) return null;
                    return {
                        ...q,
                        question_images: imagesMap[rid] || [],
                        similarity: similarityMap[rid]
                    };
                })
                .filter(Boolean);
        }


        return NextResponse.json({
            success: true,
            data: results,
            basis,
            split
        });

    } catch (e: any) {
        console.error("Similarity Search Error:", e);
        return NextResponse.json({ success: false, error: e.message }, { status: 500 });
    }
}
