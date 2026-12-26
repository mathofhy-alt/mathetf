-- [12/26 대표] 내신 = 이용권 전용.
--   주 무료 2회를 없애고, 모의고사·사관·경찰대만 담은 시험지는 횟수 제한 없이 무료('open')로 저장한다.
--   내신이 한 문항이라도 있거나 학교 양식을 쓰면 시험대비권·시험지 1장권에서 뺀다.
--   규칙 전에 산 시험대비권·1장권이 살아 있는 회원은 그동안 내신도 주 무료 2회를 먼저 쓴다('free' — 서버가 정해 보낸다).
--
-- 옛 함수 save_plan_exam_item 은 그대로 둔다(운영 코드가 쓰는 중). 새 코드는 규칙이 켜진 뒤(NAESIN_RULE_START)에만 v2 를 부른다.
-- 옛 함수와 다른 점은 하나: 차감을 스스로 다시 정하지 않고 서버가 보낸 p_charge 를 그대로 따르되, 그 차감이 실제로 가능한지만 확인한다.
--   (옛 함수는 무료 횟수가 남으면 무조건 무료부터 썼다 — 학교 양식·내신에 이용권을 쓰게 할 수 없었다.)
-- 'open' 은 qb_usage 에 적지 않는다 — plan_usage 보기가 짝 없는 qb_usage 줄을 plan_free_exam 으로 세기 때문(옛 회원의 주 무료 횟수가 깎인다).

create or replace function public.save_plan_exam_item_v2(p_user_id uuid, p_folder_id uuid, p_name text, p_reference_id uuid, p_details jsonb, p_session_id uuid, p_track boolean, p_limit integer, p_charge text, p_email text, p_plan_limit integer, p_plan_since timestamp with time zone)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  result jsonb;
  used int;
  week_start timestamptz;
  purchase_id text;
  exam_purchase_id text;
begin
  if p_charge is null or p_charge not in ('open','free','exam','sheet','teacher') then raise exception 'INVALID_PLAN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,81108));
  if p_details->>'request_id' is not null then
    select r.result into result from public.qb_save_requests r
      where r.user_id=p_user_id and r.request_id=(p_details->>'request_id')::uuid;
    if found then
      if not exists (select 1 from public.qb_save_requests r where r.user_id=p_user_id
        and r.request_id=(p_details->>'request_id')::uuid and r.fingerprint=p_details->>'request_fingerprint')
        then raise exception 'REQUEST_MISMATCH'; end if;
      return result;
    end if;
  end if;
  if p_charge = 'teacher' then
    if cardinality(public.bundle_plan_purchases(p_user_id,'teacher',clock_timestamp()))=0
      and not exists(select 1 from auth.users a where a.id=p_user_id
        and to_jsonb(a)->>'email'='mathofhy@naver.com') then raise exception 'PLAN_LIMIT'; end if;
  elsif p_charge = 'free' then
    week_start := date_trunc('week',now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul';
    select count(*) into used from public.plan_usage
      where user_id=p_user_id and feature='plan_free_exam' and created_at>=week_start and created_at<=now();
    if used >= 2 then raise exception 'PLAN_LIMIT'; end if;
  elsif p_charge = 'exam' then
    exam_purchase_id := public.next_exam_purchase(p_user_id,now());
    if exam_purchase_id is null then raise exception 'PLAN_LIMIT'; end if;
  elsif p_charge = 'sheet' then
    select b.id::text into purchase_id from public.purchased_items b
      where b.user_id=p_user_id and b.item_type='QB_SHEET'
        and b.created_at<=now() and b.created_at+interval '30 days'>now()
        and not exists (select 1 from public.feature_usage u where u.qb_sheet_purchase_id=b.id::text)
      order by b.created_at,b.id limit 1;
    if not found then raise exception 'PLAN_LIMIT'; end if;
  end if;
  if coalesce((p_details->>'question_count')::int,0) not between 1 and
    (case when p_charge='teacher' then 100 else 50 end) then raise exception 'INVALID_QUESTIONS'; end if;
  result := public.save_exam_item(p_user_id,p_folder_id,p_name,p_reference_id,
    p_details || jsonb_build_object('plan',p_charge,'pdf_only',false,
      'redownload_until',now()+interval '30 days'),p_session_id,p_track,
    case when p_charge='teacher' then least(coalesce(p_limit,50),50) else 20 end);
  insert into public.feature_usage(user_id,user_email,feature,title,question_count,qb_sheet_purchase_id,qb_exam_purchase_id)
    values(p_user_id,p_email,'plan_'||p_charge||'_exam',result->>'id',
      (p_details->>'question_count')::int,purchase_id,exam_purchase_id);
  if p_charge <> 'open' then
    insert into public.qb_usage(user_id,exam_id) values(p_user_id,(result->>'id')::uuid);
  end if;
  insert into public.exam_save_proofs(item_id,user_id,reference_id,hml_path)
    values((result->>'id')::uuid,p_user_id,p_reference_id,p_details->>'hml_path');
  if p_details->>'request_id' is not null then
    insert into public.qb_save_requests(user_id,request_id,fingerprint,result)
      values(p_user_id,(p_details->>'request_id')::uuid,p_details->>'request_fingerprint',result);
  end if;
  return result;
end;
$function$;

revoke all on function public.save_plan_exam_item_v2(uuid,uuid,text,uuid,jsonb,uuid,boolean,integer,text,text,integer,timestamptz) from public,anon,authenticated;
grant execute on function public.save_plan_exam_item_v2(uuid,uuid,text,uuid,jsonb,uuid,boolean,integer,text,text,integer,timestamptz) to service_role;
