
'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createClient } from '@/utils/supabase/client';
import { cachedExamTree, markStorageChanged, rememberExamTree } from './folderTreeCache';
import { FolderPlus, X, Check, Loader2 } from 'lucide-react';
import FolderTree from './FolderTree';
import InputModal from '../common/InputModal';
import type { Folder as FolderType } from '@/types/storage';

interface SaveLocationModalProps {
    onClose: () => void;
    onConfirm: (folderId: string | null) => void;
    title: string;
    isSaving: boolean;
}

export default function SaveLocationModal({ onClose, onConfirm, title, isSaving }: SaveLocationModalProps) {
    const [folders, setFolders] = useState<FolderType[]>([]);
    const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error,setError]=useState('');
    const [isInputModalOpen, setIsInputModalOpen] = useState(false);

    // [12/22] 전에는 창을 열 때마다 스피너를 보이며 폴더 나무(+쓰지도 않는 맨 바깥 시험지 목록)를 새로 받았다.
    //   이 탭에서 이미 받은 나무가 있으면 그것부터 그리고, 뒤에서 조용히 나무만(treeOnly) 한 번 갱신한다 — 지워진 폴더가 남아 있으면 저장이 실패하므로 갱신은 꼭 한다.
    const uidRef = useRef<string | null>(null);
    const editSeq = useRef(0);   // 이 창에서 폴더를 만든 횟수 — 그 전에 출발한 갱신 응답이 새 폴더를 지우지 않게 한다
    const loadedRef = useRef(false);   // [12/22 검토 반영] 나무 전체를 한 번이라도 받았나 — 받기 전의 한 줄짜리 목록을 「나무」로 기억하지 않게 한다
    const loadFolders=async(quiet=false)=>{
        if(!quiet){setLoading(true);setError('');}
        const seq=editSeq.current;
        try{
            const res=await fetch('/api/storage/folders?mode=all&folderType=exam&treeOnly=1');if(!res.ok)throw Error();
            const data=await res.json();
            // [12/22 검토 반영] 받는 도중에 이 창에서 폴더를 만들었으면 이 응답은 버리되 다시 받는다 — 버리기만 하면 기억한 나무가 없는 첫 저장에서 방금 만든 폴더 하나만 남았다
            if(seq!==editSeq.current){await loadFolders(quiet);return;}
            const list:FolderType[]=data.folders||[];
            loadedRef.current=true;
            setFolders(list);rememberExamTree(uidRef.current,list);
            setCurrentFolderId(c=>c&&!list.some(f=>f.id===c)?null:c);   // 고른 폴더가 그사이 지워졌으면 맨 바깥으로
        }catch{if(!quiet)setError('폴더 목록을 불러오지 못했습니다. 다시 불러오거나 기본 보관함에 저장하세요.');}
        finally{setLoading(false);}
    };
    useEffect(()=>{
        let alive=true;
        void (async()=>{
            let uid:string|null=null;
            try{uid=(await createClient().auth.getSession()).data.session?.user.id??null;}catch{}
            if(!alive)return;
            uidRef.current=uid;
            const hit=cachedExamTree(uid);
            if(hit){loadedRef.current=true;setFolders(hit);setLoading(false);}
            await loadFolders(!!hit);
        })();
        return()=>{alive=false;};
        // eslint-disable-next-line react-hooks/exhaustive-deps
    },[]);

    const handleCreateFolder = () => {
        setIsInputModalOpen(true);
    };

    const onConfirmCreateFolder = async (name: string) => {
        setIsInputModalOpen(false);
        try {
            const res = await fetch('/api/storage/folders', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name,
                    parentId: currentFolderId === null ? 'root' : currentFolderId,
                    folderType: 'exam'
                })
            });

            if (!res.ok) throw new Error('폴더 생성 실패');
            // [12/22] 만든 폴더는 서버가 돌려준 줄을 목록에 바로 붙인다 — 전에는 폴더 하나 만들 때마다 나무 전체를 다시 받았다(탐색기의 폴더 만들기와 같은 방식)
            const created = (await res.json().catch(() => null))?.data as FolderType | undefined;
            markStorageChanged();
            if (created?.id) {
                editSeq.current++;
                setFolders(p => { const next = p.some(f => f.id === created.id) ? p : [...p, created]; if (loadedRef.current) rememberExamTree(uidRef.current, next); return next; });
            } else await loadFolders(true);
        } catch (e) {
            setError('폴더를 만들지 못했습니다. 잠시 후 다시 시도해주세요.');
        }
    };

    const getCurrentFolderName = () => {
        if (currentFolderId === null) return '내 보관함 (최상위)';
        const f = folders.find(f => f.id === currentFolderId);
        return f ? f.name : '선택된 폴더';
    };

    return (
        <div role="dialog" aria-modal="true" aria-label="시험지 저장 위치" className="rd rd-overlay">
            <div className="rd-modal" style={{ height: 'min(620px, calc(100dvh - 32px))' }}>
                <div className="rd-sheet-handle" />
                <div className="rd-modal-head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <h3 className="rd-modal-title">저장 위치 선택</h3>
                        <p className="rd-modal-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            파일: {title}.hml
                        </p>
                    </div>
                    <button
                        aria-label="저장 위치 닫기" onClick={onClose}
                        disabled={isSaving}
                        className="rd-modal-x"
                    >
                        <X size={20} />
                    </button>
                </div>
                {error&&<p role="alert" className="rd-alert" style={{ marginTop: 14 }}>{error}<button onClick={()=>void loadFolders()}>다시 불러오기</button></p>}

                <div style={{ marginTop: 18, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--rd-sub)', minWidth: 0 }}>
                            현재 위치 <b style={{ color: 'var(--rd-text)', fontWeight: 700, marginLeft: 4 }}>{getCurrentFolderName()}</b>
                        </span>
                        <button
                            onClick={handleCreateFolder}
                            className="rd-btn rd-btn-tint rd-btn-sm"
                        >
                            <FolderPlus size={16} /> 새 폴더
                        </button>
                    </div>

                    <div className="rd-well" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 8 }}>
                        {loading ? (
                            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', color: 'var(--rd-icon)' }}>
                                <Loader2 className="animate-spin" />
                            </div>
                        ) : (
                            <FolderTree
                                folders={folders}
                                currentFolderId={currentFolderId}
                                onFolderSelect={setCurrentFolderId}
                            />
                        )}
                    </div>
                </div>

                <div className="rd-modal-foot">
                    <button
                        aria-label="저장 위치 닫기" onClick={onClose}
                        disabled={isSaving}
                        className="rd-btn rd-btn-gray"
                    >
                        취소
                    </button>
                    <button
                        onClick={() => onConfirm(currentFolderId)}
                        disabled={isSaving}
                        className="rd-btn rd-btn-primary"
                    >
                        {isSaving ? (
                            <>
                                <Loader2 size={18} className="animate-spin" /> 저장 중...
                            </>
                        ) : (
                            <>
                                <Check size={18} /> 여기에 저장
                            </>
                        )}
                    </button>
                </div>
            </div>
            {isInputModalOpen && (
                <InputModal
                    title="새 폴더 생성"
                    label="폴더 이름을 입력하세요"
                    icon="folder"
                    onClose={() => setIsInputModalOpen(false)}
                    onConfirm={onConfirmCreateFolder}
                />
            )}
        </div>
    );
}
