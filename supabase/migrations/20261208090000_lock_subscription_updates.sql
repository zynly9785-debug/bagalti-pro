-- Prevent authenticated clients from writing subscription fields directly.
-- Subscription changes remain available only through the owner-checked RPC below.
revoke update (status, subscription_end, subscription_price, suspension_reason)
  on public.stores from authenticated;
revoke insert on public.subscription_events from authenticated;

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
  if (select auth.uid()) is null or not (select private.is_platform_owner()) then
    raise exception 'Platform owner permission required';
  end if;
  if p_status not in ('active','suspended') then raise exception 'Invalid store status'; end if;
  if p_subscription_end is null or p_subscription_price is null or p_subscription_price < 0 then
    raise exception 'Invalid subscription values';
  end if;
  if p_action not in ('activated','extended','reset','suspended','unsuspended','payment_recorded','profile_updated') then
    raise exception 'Invalid subscription action';
  end if;

  select s.subscription_end into v_previous_end
    from public.stores s where s.id = p_store_id for update;
  if not found then raise exception 'Store not found'; end if;

  update public.stores
  set subscription_end = p_subscription_end,
      subscription_price = p_subscription_price,
      status = p_status,
      suspension_reason = case when p_status = 'active' then null else coalesce(p_suspension_reason,'') end,
      updated_at = now()
  where id = p_store_id;

  insert into public.subscription_events(store_id,actor_user_id,action,previous_end,new_end,days_changed,amount,note)
  values (p_store_id,(select auth.uid()),p_action,v_previous_end,p_subscription_end,
          round(extract(epoch from (p_subscription_end-v_previous_end))/86400)::integer,
          p_subscription_price,coalesce(p_note,''));
end;
$$;

revoke all on function public.admin_update_store_subscription(uuid,timestamptz,numeric,text,text,text,text) from public,anon;
grant execute on function public.admin_update_store_subscription(uuid,timestamptz,numeric,text,text,text,text) to authenticated;
