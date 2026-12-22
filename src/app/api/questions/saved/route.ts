import {NextRequest,NextResponse} from 'next/server';
import {createClient} from '@/utils/supabase/server';
import {SAVED_EXAM_LIMIT} from '@/lib/config';
import {createAdminClient} from '@/utils/supabase/server-admin';
import {passUntilFrom} from '@/lib/qbPass';
import {QB_LIMITS,QB_PASS} from '@/lib/qbPassConfig';
export const dynamic='force-dynamic';
const ADMIN_EMAIL='mathofhy@naver.com';
// [12/22] 보관함 한도(20/50)만 정하면 되는데 passStatus 전체(조회 7번 안팎: 남은 횟수·특가·최근 접속자 수…)를 돌았다. 같은 진입에서 이용권 화면도 passStatus 를 따로 부른다.
//   한도에 쓰는 것은 「운영자거나 강사 이용권 기간 중인가」뿐이라 강사 이용권 구매 기록만 읽는다(qbPass.passUnlimited 와 같은 읽기).
//   ⚠ passStatus 의 admin·passUntil 계산을 바꾸면 여기도 같이 바꿀 것. 읽기 실패는 전처럼 기본 한도.
async function passSavedLimit(user:{id:string;email?:string|null}):Promise<boolean>{
 if(user.email===ADMIN_EMAIL)return true;
 const sb=createAdminClient();const buys:any[]=[];
 for(let from=0;;from+=1000){
  const {data,error}=await sb.from('purchased_items').select('*').eq('user_id',user.id).eq('item_type',QB_PASS.itemType).order('id').range(from,from+999);
  if(error)throw new Error('이용 기록을 확인하지 못했습니다.');
  buys.push(...(data||[]));
  if((data||[]).length<1000)break;
 }
 const until=passUntilFrom(buys);
 return !!until&&until.getTime()>Date.now();
}
export async function GET(req:NextRequest){
 const sb=createClient();const {data:{user}}=await sb.auth.getUser();
 if(!user)return NextResponse.json({items:[],count:0,limit:SAVED_EXAM_LIMIT},{status:401});
 const id=req.nextUrl.searchParams.get('id');
 // [12/22] 최근 3장 목록은 문항 수·파일 크기만 쓴다 — details 를 통째로 읽으면 「전체 자료」로 저장한 시험지는 한 줄이 최대 368KB 였다. 불러오기(?id=)는 전처럼 전부 읽는다.
 let query:any=sb.from('user_items').select(id?'id,name,details,reference_id,created_at':'id,name,reference_id,created_at,d_question_count:details->question_count,d_file_bytes:details->file_bytes',{count:'exact'}).eq('user_id',user.id).eq('type','saved_exam').order('created_at',{ascending:false});
 if(id)query=query.eq('id',id);
 // [12/22] 이용권 확인을 목록 조회와 동시에 시작한다(전에는 목록 뒤에 차례로)
 const passTask=passSavedLimit(user).catch(()=>false);
 const {data,error,count}=await query.limit(id?1:3);
 if(error)return NextResponse.json({error:'최근 시험지를 불러오지 못했습니다.'},{status:503});
 try {
 const items=await Promise.all((data||[]).map(async (item:any)=>{
  let details=id?(item.details||{}):{question_count:item.d_question_count,file_bytes:item.d_file_bytes};
  if(id&&!Array.isArray(details.question_ids)){
   const result=await sb.storage.from('exams').download(`${user.id}/${item.reference_id}.json`);
   if(result.error||!result.data)throw new Error('편집 정보를 읽지 못했습니다.');details=JSON.parse(await result.data.text());
  }
  return {id:item.id,name:item.name,createdAt:item.created_at,count:details.question_count||0,bytes:details.file_bytes||null,
   ...(id?{ids:(details.question_ids||[]).slice(0,50),dbIds:details.source_db_ids||[],filters:details.filters||null,questionsPerColumn:details.questions_per_column||2}: {})};
 }));
 // [10/8] 이용권이면 보관함 50개
 const pass=await passTask;
 return NextResponse.json({items,count:count||0,limit:pass?QB_LIMITS.pass.saved:SAVED_EXAM_LIMIT});
 }catch{return NextResponse.json({error:'편집 정보를 불러오지 못했습니다.'},{status:503});}
}
