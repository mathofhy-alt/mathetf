import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/utils/supabase/server-admin';
import { createClient } from '@/utils/supabase/server';

export async function GET(req: NextRequest) {
    const supabase = createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const type = searchParams.get('type'); // e.g. personal_db
    const search = searchParams.get('search'); // name filter

    // [12/22] 시험지 한 장의 문항 id 목록만 — 보관함 검색 결과에서 「비슷한 문제로」를 누를 때(검색 응답에는 문항 기록을 싣지 않는다)
    const questionIdsOf = searchParams.get('questionIdsOf');
    if (questionIdsOf) {
        const { data: one, error: oneError } = await supabase
            .from('user_items')
            .select('id, question_ids:details->question_ids')
            .eq('user_id', user.id).eq('type', 'saved_exam').eq('id', questionIdsOf).maybeSingle();
        if (oneError) return NextResponse.json({ error: oneError.message }, { status: 500 });
        return NextResponse.json({ question_ids: Array.isArray((one as any)?.question_ids) ? (one as any).question_ids : [] });
    }

    let query = supabase
        .from('user_items')
        .select('id, name, type, reference_id, folder_id, created_at')
        .eq('user_id', user.id);

    if (type) query = query.eq('type', type);
    if (search) query = query.ilike('name', `%${search}%`);

    query = query.order('name', { ascending: true }).limit(200);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ items: data || [] });
}

export async function POST(req: NextRequest) {
    const supabase = createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { folderId, type, referenceId, name } = body;

    // 시험지 생성은 차감·파일·증거를 함께 확정하는 save RPC만 담당한다.
    // 폴더 이동/이름 변경은 아래 PATCH가 기존 항목을 갱신한다.
    if (type === 'saved_exam') return NextResponse.json({ error: '시험지 만들기에서 저장해 주세요.' }, { status: 403 });

    // Validation
    if (!folderId || !type || !referenceId) {
        return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const { data, error } = await supabase
        .from('user_items')
        .insert({
            user_id: user.id,
            folder_id: folderId,
            type,
            reference_id: referenceId,
            name // Optional override
        })
        .select()
        .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ data });
}

export async function DELETE(req: NextRequest) {
    const supabase = createClient();
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    // [12/22] 여러 장 한 번에 삭제 — ?ids=a,b,c (옮기기 PATCH·폴더 삭제와 같은 묶음 방식).
    //   전에는 화면이 시험지마다 요청을 하나씩 보내 20장이면 서버 함수 20개·왕복 120번이 돌았다. 한 장 삭제(?id=)는 아래 그대로.
    if (!id && searchParams.get('ids')) {
        const ids = Array.from(new Set((searchParams.get('ids') || '').split(',').map(s => s.trim()).filter(Boolean))).slice(0, 100);
        if (!ids.length) return NextResponse.json({ error: 'ID is required' }, { status: 400 });
        try {
            // 본인 것만 조회·삭제한다(user_id 조건을 조회와 삭제 양쪽에 건다)
            const { data: found, error: fetchError } = await supabase
                .from('user_items')
                .select('id, type, reference_id, name')
                .in('id', ids)
                .eq('user_id', user.id);
            if (fetchError) throw fetchError;
            const items = found || [];
            if (!items.length) return NextResponse.json({ error: 'Item not found or access denied', deleted: [], failed: ids }, { status: 404 });

            // 저장소 파일 정리 — 실패해도 경고만 하고 행 삭제는 진행한다(한 장 삭제와 같은 규칙)
            const exams = items.filter((i: any) => i.type === 'saved_exam' && i.reference_id);
            if (exams.length) {
                const { error: storageError } = await supabase.storage.from('exams')
                    .remove(exams.flatMap((e: any) => [`${user.id}/${e.reference_id}.hml`, `${user.id}/${e.reference_id}.json`]));
                await createAdminClient().storage.from('exams')
                    .remove(exams.flatMap((e: any) => [`locked/${user.id}/${e.reference_id}.hml`, `locked/${user.id}/${e.reference_id}.json`])).catch(() => null);
                if (storageError) console.warn('[StorageCleanup] Storage removal warning:', storageError.message);
            }

            const { data: gone, error: dbError } = await supabase
                .from('user_items')
                .delete()
                .in('id', items.map((i: any) => i.id))
                .eq('user_id', user.id)
                .select('id');
            if (dbError) throw dbError;
            const deleted = new Set((gone || []).map((g: any) => g.id));

            // 삭제 감사 로그 — 시험지마다 한 줄(best-effort)
            try {
                const rows = items.filter((i: any) => deleted.has(i.id)).map((i: any) => ({
                    user_id: user.id, item_type: i.type, item_id: i.id,
                    item_name: i.name ?? null, reference_id: i.reference_id ?? null,
                    reason: 'user_delete_item',
                }));
                if (rows.length) await supabase.from('deletion_audit').insert(rows);
            } catch (e) { console.warn('[DeletionAudit] item log failed:', (e as any)?.message); }

            return NextResponse.json({ success: true, deleted: Array.from(deleted), failed: ids.filter(x => !deleted.has(x)) });
        } catch (e: any) {
            console.error('[StorageCleanup] Fatal Error during bulk deletion:', e);
            return NextResponse.json({ error: e.message, deleted: [], failed: ids }, { status: 500 });
        }
    }

    if (!id) return NextResponse.json({ error: 'ID is required' }, { status: 400 });

    try {
        // 1. Get item info first to know the type and reference_id
        const { data: item, error: fetchError } = await supabase
            .from('user_items')
            .select('type, reference_id, name')
            .eq('id', id)
            .eq('user_id', user.id)
            .single();

        if (fetchError || !item) {
            return NextResponse.json({ error: 'Item not found or access denied' }, { status: 404 });
        }

        // 2. If it's a saved_exam, delete files from Storage
        if (item.type === 'saved_exam' && item.reference_id) {
            console.log(`[StorageCleanup] Deleting files for exam: ${item.reference_id}`);
            const hmlPath = `${user.id}/${item.reference_id}.hml`;
            const jsonPath = `${user.id}/${item.reference_id}.json`;

            const { error: storageError } = await supabase.storage
                .from('exams')
                .remove([hmlPath, jsonPath]);
            await createAdminClient().storage.from('exams').remove([`locked/${user.id}/${item.reference_id}.hml`, `locked/${user.id}/${item.reference_id}.json`]).catch(() => null);

            if (storageError) {
                console.warn('[StorageCleanup] Storage removal warning:', storageError.message);
                // We proceed to delete the DB record anyway to avoid stale entries
            } else {
                console.log('[StorageCleanup] Storage files deleted successfully');
            }
        }

        // 3. Finalize: Delete DB Record
        const { error: dbError } = await supabase
            .from('user_items')
            .delete()
            .eq('id', id)
            .eq('user_id', user.id);

        if (dbError) throw dbError;

        // 삭제 감사 로그 (best-effort: 실패해도 삭제 처리는 정상)
        try {
            await supabase.from('deletion_audit').insert({
                user_id: user.id,
                item_type: item.type,
                item_id: id,
                item_name: (item as any).name ?? null,
                reference_id: item.reference_id ?? null,
                reason: 'user_delete_item'
            });
        } catch (e) { console.warn('[DeletionAudit] item log failed:', (e as any)?.message); }

        return NextResponse.json({ success: true });

    } catch (e: any) {
        console.error('[StorageCleanup] Fatal Error during deletion:', e);
        return NextResponse.json({ error: e.message }, { status: 500 });
    }
}

export async function PATCH(req: NextRequest) {
    const supabase = createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { id, name, folderId } = body;
    // [11/12] 여러 개 한 번에 옮기기 — { ids: [...], folderId }. 예전엔 한 개씩 PATCH 해야 했다.
    const ids: string[] | null = Array.isArray(body.ids) ? body.ids.filter((x: any) => typeof x === 'string').slice(0, 500) : null;

    if (!id && !ids?.length) return NextResponse.json({ error: 'ID is required' }, { status: 400 });

    const updateData: any = {};
    if (name) updateData.name = name;
    if (folderId !== undefined) {
        const target = folderId === 'root' || folderId === null ? null : String(folderId);
        // 옮길 곳이 내 폴더인지 확인(남의 폴더 id 나 가상 폴더로 옮기지 못하게)
        if (target) {
            const { data: f } = await supabase.from('folders').select('id').eq('id', target).eq('user_id', user.id).maybeSingle();
            if (!f) return NextResponse.json({ error: '옮길 폴더를 찾을 수 없습니다' }, { status: 400 });
        }
        updateData.folder_id = target;
    }
    if (!Object.keys(updateData).length) return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });

    if (ids?.length) {
        if (updateData.name) return NextResponse.json({ error: '이름은 한 개씩 바꿀 수 있습니다' }, { status: 400 });
        const { data, error } = await supabase.from('user_items').update(updateData).in('id', ids).eq('user_id', user.id).select('id');
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ moved: (data || []).length });
    }

    const { data, error } = await supabase
        .from('user_items')
        .update(updateData)
        .eq('id', id)
        .eq('user_id', user.id)
        .select()
        .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ data });
}
