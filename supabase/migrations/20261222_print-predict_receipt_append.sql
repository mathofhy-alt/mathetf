-- [12/22] 프린트 변형: 영수증 「덧붙이기」 (적용 전에도 코드가 옛 방식으로 돈다 — 적용하면 자른 문제를 동시에 2개씩 찾는다)
--
-- 지금: 자른 문제 하나를 찾을 때마다 「앞 영수증의 문항 + 이번 문항」으로 새 영수증 행을 만든다(src/app/api/print/match/route.ts).
--       앞 영수증을 다음 요청에 넘겨야 해서 화면이 문제를 한 번에 하나씩만 찾는다(10문제면 1분 넘게).
-- 바꿈: 첫 문제에서 만든 영수증 한 행에, 뒤 문제들이 찾은 문항 id 를 합친다. 요청끼리 순서가 필요 없어져 동시에 돌릴 수 있다.
--
-- 안전장치
--  - id · user_id · kind='print' 가 모두 맞는 행만 고친다(남의 영수증·예상문제 영수증에는 붙지 않는다). 없으면 false.
--  - 행을 잠그고(for update) 읽은 뒤 합치므로 동시에 불러도 문항이 빠지지 않는다.
--  - 문항은 늘기만 한다(빼지 않음) → create_plan_bundle 의 `p_ids <@ question_ids`, 내려받기 재검증(assertJobReceipt)은 그대로 통과.
--  - 서버(service_role)만 부를 수 있다.
-- 기존 함수·표는 건드리지 않는다. 되돌리기: drop function public.append_print_receipt(uuid, uuid, uuid[]);
--   ⚠ 되돌릴 때 순서: 함수를 그냥 남겨 두거나, 화면의 동시 수를 1 로 낸 배포(PrintTransformClient.tsx pumpSlots)가 나간 뒤에 drop 한다.
--     동시 찾기가 도는 중에 drop 하면 요청마다 새 영수증이 따로 생겨, 고른 문항이 받기에서 「발급 영수증에 없는 문항」 403 이 난다.
-- 적용 직후 5~10문제를 잘라 걸린 시간·실패 수·DB 부하를 잰다(적용이 동시 찾기를 켜는 스위치다).

create or replace function public.append_print_receipt(p_id uuid, p_user uuid, p_ids uuid[])
returns boolean
language plpgsql
set search_path = public
as $$
declare
  cur uuid[];
begin
  select r.question_ids into cur
    from public.bundle_selections r
   where r.id = p_id and r.user_id = p_user and r.kind = 'print'
     for update;
  if not found then
    return false;
  end if;
  if p_ids is null or cardinality(p_ids) = 0 then
    return true;
  end if;
  -- 앞에 있던 순서를 지키며 중복 없이 합친다(옛 방식의 [...new Set([...앞, ...이번])] 과 같은 결과)
  update public.bundle_selections r
     set question_ids = (
       select coalesce(array_agg(s.x order by s.first_at), '{}'::uuid[])
         from (
           select u.x, min(u.ord) as first_at
             from unnest(cur || p_ids) with ordinality as u(x, ord)
            where u.x is not null
            group by u.x
         ) s
     )
   where r.id = p_id and r.user_id = p_user and r.kind = 'print';
  return true;
end;
$$;

revoke all on function public.append_print_receipt(uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.append_print_receipt(uuid, uuid, uuid[]) to service_role;

notify pgrst, 'reload schema';
