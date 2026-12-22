'use client';

import dynamic from 'next/dynamic';
import { useEffect } from 'react';

// [12/22] 시험지 만들기 화면의 「닫혀 있을 때는 그리지 않는 창」을 첫 화면 묶음에서 뺐다(next/dynamic, ssr:false).
//   전에는 올리기·사다리·유사·자동 출제·도우미·저장 위치·보관함 탐색기·출제 자료 창 코드가 전부 첫 진입 때 내려왔다.
//   창 코드는 처음 열 때 한 번 받는다. 자주 여는 창은 page.tsx 가 미리 받아 둔다(preload*).
//   받기에 실패하면(배포 직후 옛 탭 등) 한 번 더 시도하고, 그래도 안 되면 화면이 죽지 않게 빈 창으로 두고 알린다.

export const QB_CHUNK_FAILED = 'qb-chunk-failed';

function ChunkFailed() {
    useEffect(() => { window.dispatchEvent(new Event(QB_CHUNK_FAILED)); }, []);
    return null;
}

// [12/22] 두 번 다 못 받았을 때 대신 그릴 빈 창
//   (형은 never 로 둬 각 창의 props 형이 그대로 남게 한다 — 실제로는 props 를 쓰지 않는 빈 컴포넌트를 돌려준다)
const failed = (() => ({ default: ChunkFailed })) as unknown as () => never;

const loadUpload = () => import('@/components/UploadModal');
const loadReport = () => import('@/components/ReportModal');
const loadLadder = () => import('@/components/question-bank/LadderModal');
const loadSimilar = () => import('@/components/question-bank/SimilarQuestionsModal');
const loadAutoGen = () => import('@/components/question-bank/AutoGenModal');
const loadChatGen = () => import('@/components/question-bank/ChatGenModal');
const loadPass = () => import('@/components/question-bank/PassModal');
const loadSaveLocation = () => import('@/components/storage/SaveLocationModal');
const loadFolderExplorer = () => import('@/components/storage/FolderExplorer');
const loadSourceCatalog = () => import('@/components/storage/SourceCatalog');

// [12/22] 저장소의 다른 dynamic 사용처와 같은 꼴(화살표 함수 안에 import() 를 직접)로 둔다 — 감싼 로더를 넘기는 꼴은 빌드로 확인되지 않았다
export const LazyUploadModal = dynamic(() => import('@/components/UploadModal').catch(() => import('@/components/UploadModal')).catch(failed), { ssr: false });
export const LazyReportModal = dynamic(() => import('@/components/ReportModal').catch(() => import('@/components/ReportModal')).catch(failed), { ssr: false });
export const LazyLadderModal = dynamic(() => import('@/components/question-bank/LadderModal').catch(() => import('@/components/question-bank/LadderModal')).catch(failed), { ssr: false });
export const LazySimilarQuestionsModal = dynamic(() => import('@/components/question-bank/SimilarQuestionsModal').catch(() => import('@/components/question-bank/SimilarQuestionsModal')).catch(failed), { ssr: false });
export const LazyAutoGenModal = dynamic(() => import('@/components/question-bank/AutoGenModal').catch(() => import('@/components/question-bank/AutoGenModal')).catch(failed), { ssr: false });
export const LazyChatGenModal = dynamic(() => import('@/components/question-bank/ChatGenModal').catch(() => import('@/components/question-bank/ChatGenModal')).catch(failed), { ssr: false });
export const LazyPassModal = dynamic(() => import('@/components/question-bank/PassModal').catch(() => import('@/components/question-bank/PassModal')).catch(failed), { ssr: false });
export const LazySaveLocationModal = dynamic(() => import('@/components/storage/SaveLocationModal').catch(() => import('@/components/storage/SaveLocationModal')).catch(failed), { ssr: false });
export const LazyFolderExplorer = dynamic(() => import('@/components/storage/FolderExplorer').catch(() => import('@/components/storage/FolderExplorer')).catch(failed), { ssr: false });
export const LazySourceCatalog = dynamic(() => import('@/components/storage/SourceCatalog').catch(() => import('@/components/storage/SourceCatalog')).catch(failed), { ssr: false });

const quiet = (p: Promise<unknown>) => { p.catch(() => { /* 미리 받기 실패는 조용히 — 열 때 다시 받는다 */ }); };

/** 「유사」 단추에 올리거나 누르기 시작할 때 */
export const preloadSimilarModal = () => quiet(loadSimilar());
/** 「최종 생성」을 눌러 설정 창이 뜰 때 — 다음 단계인 저장 위치 창과, 무료 횟수가 끝났을 때 뜨는 이용권 창 */
export const preloadSaveFlow = () => { quiet(loadSaveLocation()); quiet(loadPass()); };
/** 진입 뒤 한가할 때 — 「출제 자료」·「만든 시험지」 창은 누르자마자 떠야 한다(프리페치 즉시 표시) */
export const preloadStorageDialogs = () => { quiet(loadSourceCatalog()); quiet(loadFolderExplorer()); };
/** 진입 뒤 한가할 때 — 자동 출제·AI 도우미·사다리 */
export const preloadGenerators = () => { quiet(loadAutoGen()); quiet(loadChatGen()); quiet(loadLadder()); };
