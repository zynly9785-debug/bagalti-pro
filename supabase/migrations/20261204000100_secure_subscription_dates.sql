-- Keep subscription dates authoritative on the server. Merchants may edit store profile
-- fields, but only the platform-owner RPC can change subscription state or dates.

alter table public.stores
  add column if not exists subscription_start timestamptz;

-- Recover the earliest recorded activation/reset date where available. For legacy stores
-- without a subscription event, use the account creation date rather than the reinstall date.
update public.stores s
set subscription_start = coalesce(
  (
    select min(e.created_at)
    from public.subscription_events e
    where e.store_id = s.id
      and e.action in ('activated', 'reset')
  ),
  s.created_at
)
where s.subscription_start is null;

alter table public.stores
  alter column subscription_start set default now(),
  alter column subscription_start set not null;

-- Revoke direct merchant updates to subscription and status fields. The admin RPC below
-- is SECURITY DEFINER and verifies platform-owner authorization before changing them.
revoke update (status, subscription_end, subscription_price, suspension_reason, subscription_start)
  on public.stores from authenticated;

grant update (store_name, owner_name, phone, governorate, district, neighborhood)
  on public.stores to authenticated;

create or replace function public.admin_update_store_subscription(
  p_store_id uuid,
  p_subscription_end timestamptz,
  p_subscription_price numeric,
  p_status text,
  p_suspension_reason text default null,
  p_action text default 'extended',
  p_note text default ''
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous_end timestamptz;
begin
  if not private.is_platform_owner() then
    raise exception 'Platform owner permission required';
  end if;
  if p_status not in ('active', 'suspended') then
    raise exception 'Invalid store status';
  end if;
  if p_subscription_price < 0 then
    raise exception 'Subscription price cannot be negative';
  end if;

  select s.subscription_end
    into v_previous_end
    from public.stores s
    where s.id = p_store_id
    for update;
  if not found then
    raise exception 'Store not found';
  end if;

  update public.stores
     set subscription_start = case
           when p_action in ('activated', 'reset') or v_previous_end <= now() then now()
           else subscription_start
         end,
         subscription_end = p_subscription_end,
         subscription_price = p_subscription_price,
         status = p_status,
         suspension_reason = case
           when p_status = 'active' then null
           else coalesce(p_suspension_reason, '')
         end,
         updated_at = now()
   where id = p_store_id;

  insert into public.subscription_events (
    store_id, actor_user_id, action, previous_end, new_end, days_changed, amount, note
  ) values (
    p_store_id,
    (select auth.uid()),
    p_action,
    v_previous_end,
    p_subscription_end,
    round(extract(epoch from (p_subscription_end - v_previous_end)) / 86400)::integer,
    p_subscription_price,
    coalesce(p_note, '')
  );
end;
$$;

revoke all on function public.admin_update_store_subscription(uuid, timestamptz, numeric, text, text, text, text)
  from public, anon;
grant execute on function public.admin_update_store_subscription(uuid, timestamptz, numeric, text, text, text, text)
  to authenticated;
