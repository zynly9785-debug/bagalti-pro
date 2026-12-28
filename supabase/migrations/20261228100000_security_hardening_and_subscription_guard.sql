-- Non-destructive security hardening, subscription enforcement, and Free-Plan performance migration
-- Preserves all Auth/identity tables, Edge Functions, subscription management RPCs, and existing data.
-- Safe to run multiple times (fully idempotent).

-- ============================================================================
-- 1. P0: Prevent authenticated users from escalating profiles.platform_role
-- ============================================================================
revoke update on public.profiles from authenticated, anon;
revoke update (platform_role) on public.profiles from authenticated;
grant update (phone, display_name, updated_at) on public.profiles to authenticated;
revoke insert on public.profiles from authenticated, anon;
revoke truncate, references, trigger on table public.profiles from authenticated, anon;
revoke delete on public.profiles from authenticated;

create or replace function private.guard_profile_role_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.platform_role is distinct from old.platform_role then
    if coalesce(auth.role(), '') <> 'service_role'
       and current_user not in ('postgres', 'supabase_admin')
       and not (select private.is_platform_owner()) then
      raise exception 'Only platform administrators can modify platform_role';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_profile_role_change on public.profiles;
create trigger trg_guard_profile_role_change
  before update on public.profiles
  for each row
  execute function private.guard_profile_role_change();

-- ============================================================================
-- 2. P0: Lock subscription columns on public.stores & harden subscription RPC
-- ============================================================================
alter table public.stores
  add column if not exists subscription_start timestamptz,
  add column if not exists last_renewed_at timestamptz,
  add column if not exists subscription_duration_days integer;

update public.stores
set subscription_start = coalesce(subscription_start, created_at)
where subscription_start is null;

update public.stores
set subscription_duration_days = greatest(
  1,
  round(extract(epoch from (subscription_end - coalesce(subscription_start, created_at))) / 86400)::integer
)
where subscription_duration_days is null
  and subscription_end is not null;

revoke update (
  status,
  subscription_end,
  subscription_price,
  suspension_reason,
  subscription_start,
  last_renewed_at,
  subscription_duration_days
) on public.stores from authenticated;

revoke insert, update, delete on public.subscription_events from authenticated;
revoke update on public.stores from authenticated, anon;
grant update (store_name, owner_name, phone, governorate, district, neighborhood, updated_at) on public.stores to authenticated;
revoke delete on public.stores from authenticated, anon;
revoke insert on public.stores from anon;

create or replace function public.set_default_store_subscription_start()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.subscription_start is null then
    new.subscription_start := coalesce(new.created_at, now());
  end if;
  if new.subscription_duration_days is null and new.subscription_end is not null then
    new.subscription_duration_days := greatest(
      1,
      round(extract(epoch from (new.subscription_end - new.subscription_start)) / 86400)::integer
    );
  end if;
  return new;
end;
$$;

drop trigger if exists trg_stores_default_subscription_start on public.stores;
create trigger trg_stores_default_subscription_start
  before insert on public.stores
  for each row
  execute function public.set_default_store_subscription_start();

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
  v_created_at timestamptz;
  v_sub_start timestamptz;
  v_days_changed integer;
begin
  if (select auth.uid()) is null or not (select private.is_platform_owner()) then
    raise exception 'Platform owner permission required';
  end if;
  if p_status not in ('active', 'suspended') then
    raise exception 'Invalid store status';
  end if;
  if p_subscription_end is null or p_subscription_price is null or p_subscription_price < 0 then
    raise exception 'Invalid subscription values';
  end if;
  if p_action not in ('activated','extended','reset','suspended','unsuspended','payment_recorded','profile_updated') then
    raise exception 'Invalid subscription action';
  end if;

  select s.subscription_end, s.created_at, s.subscription_start
    into v_previous_end, v_created_at, v_sub_start
  from public.stores s
  where s.id = p_store_id
  for update;

  if not found then
    raise exception 'Store not found';
  end if;

  v_days_changed := round(extract(epoch from (p_subscription_end - v_previous_end)) / 86400)::integer;

  update public.stores
  set subscription_start = coalesce(v_sub_start, v_created_at),
      subscription_end = p_subscription_end,
      subscription_price = p_subscription_price,
      status = p_status,
      suspension_reason = case when p_status = 'active' then null else coalesce(p_suspension_reason, '') end,
      last_renewed_at = case when p_action in ('activated', 'extended', 'reset', 'payment_recorded') then now() else last_renewed_at end,
      subscription_duration_days = case
        when p_action in ('activated', 'extended', 'reset')
          then greatest(1, round(extract(epoch from (p_subscription_end - coalesce(v_sub_start, v_created_at))) / 86400)::integer)
        else subscription_duration_days
      end,
      updated_at = now()
  where id = p_store_id;

  insert into public.subscription_events(
    store_id, actor_user_id, action, previous_end, new_end, days_changed, amount, note
  ) values (
    p_store_id, (select auth.uid()), p_action, v_previous_end, p_subscription_end,
    v_days_changed, p_subscription_price, coalesce(p_note, '')
  );
end;
$$;

revoke all on function public.admin_update_store_subscription(uuid,timestamptz,numeric,text,text,text,text) from public, anon;
grant execute on function public.admin_update_store_subscription(uuid,timestamptz,numeric,text,text,text,text) to authenticated;

-- Authoritative backend subscription status/dates/package/permission verification RPC
create or replace function public.get_my_store_subscription_status(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store record;
  v_is_expired boolean;
  v_is_suspended boolean;
  v_days_remaining integer;
  v_active_packages jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;
  if not (select private.is_store_member(p_store_id))
     and not exists (select 1 from public.stores s where s.id = p_store_id and s.owner_user_id = (select auth.uid()))
     and not (select private.is_platform_owner()) then
    raise exception 'Store access denied';
  end if;

  select
    s.id,
    s.status,
    s.subscription_start,
    s.subscription_end,
    s.last_renewed_at,
    s.subscription_duration_days,
    s.subscription_price,
    s.suspension_reason
  into v_store
  from public.stores s
  where s.id = p_store_id;

  if not found then
    raise exception 'Store not found';
  end if;

  v_is_suspended := (v_store.status = 'suspended');
  v_is_expired := (v_store.subscription_end is not null and v_store.subscription_end < now());
  v_days_remaining := case
    when v_store.subscription_end is null then null
    else greatest(0, ceil(extract(epoch from (v_store.subscription_end - now())) / 86400)::integer)
  end;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', sp.id,
        'name', sp.name,
        'duration_days', sp.duration_days,
        'price', sp.price
      )
      order by sp.created_at desc
    ),
    '[]'::jsonb
  )
  into v_active_packages
  from public.subscription_packages sp
  where sp.is_active = true
    and sp.name not like '__BAGALATI_ADMIN_MSG__%';

  return jsonb_build_object(
    'store_id', v_store.id,
    'status', v_store.status,
    'subscription_start', v_store.subscription_start,
    'subscription_end', v_store.subscription_end,
    'last_renewed_at', v_store.last_renewed_at,
    'subscription_duration_days', v_store.subscription_duration_days,
    'subscription_price', v_store.subscription_price,
    'suspension_reason', v_store.suspension_reason,
    'is_suspended', v_is_suspended,
    'is_expired', v_is_expired,
    'days_remaining', v_days_remaining,
    'can_write', (not v_is_suspended and not v_is_expired),
    'active_packages', v_active_packages,
    'checked_at', now()
  );
end;
$$;

revoke all on function public.get_my_store_subscription_status(uuid) from public, anon;
grant execute on function public.get_my_store_subscription_status(uuid) to authenticated;

-- ============================================================================
-- 3. P0: Revoke TRUNCATE / REFERENCES / TRIGGER & tighten private.* EXECUTE
-- ============================================================================
revoke truncate, references, trigger on all tables in schema public from authenticated, anon;
revoke delete on public.admin_security_events from authenticated;

revoke execute on function private.handle_new_auth_user() from public, anon, authenticated;
revoke execute on function private.is_platform_owner() from public, anon;
revoke execute on function private.is_store_member(uuid) from public, anon;
grant execute on function private.is_platform_owner() to authenticated;
grant execute on function private.is_store_member(uuid) to authenticated;
revoke execute on function private.guard_profile_role_change() from public, anon, authenticated;

-- ============================================================================
-- 4. P1: Include 'customer_credit_transaction' in sync_records_entity_check
-- ============================================================================
alter table public.sync_records
  drop constraint if exists sync_records_entity_check;

alter table public.sync_records
  add constraint sync_records_entity_check
  check (entity in (
    'product','customer','sale','sale_item','return','expense','quick_product','store_preferences',
    'customer_payment','customer_ledger','customer_payment_plan','customer_communication','customer_merge',
    'drawer_shift','customer_credit_transaction'
  ));

-- ============================================================================
-- 5. P2: Indexes for Free-Plan efficiency & removing duplicate SELECT policy
-- ============================================================================
create index if not exists idx_subscription_packages_name_active
  on public.subscription_packages(name, is_active, created_at desc);

create index if not exists idx_admin_security_events_actor
  on public.admin_security_events(actor_user_id);

create index if not exists idx_admin_security_events_store
  on public.admin_security_events(store_id);

create index if not exists idx_cloud_backups_created_by
  on public.cloud_backups(created_by);

create index if not exists idx_store_memberships_user
  on public.store_memberships(user_id);

create index if not exists idx_subscription_events_actor
  on public.subscription_events(actor_user_id);

do $$
begin
  if exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'stores' and policyname = 'stores_select_owner_or_member_or_admin'
  ) and exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'stores' and policyname = 'stores_select_member_or_admin'
  ) then
    drop policy stores_select_member_or_admin on public.stores;
  end if;
end $$;

-- Tighten store_notifications UPDATE privilege to read_at column only if table exists
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'store_notifications'
  ) then
    revoke update on public.store_notifications from authenticated, anon;
    grant update (read_at) on public.store_notifications to authenticated;
  end if;
end $$;

-- Add idempotency key to notification_delivery_logs if present
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'notification_delivery_logs'
  ) then
    alter table public.notification_delivery_logs
      add column if not exists idempotency_key text;
    create unique index if not exists idx_notification_delivery_logs_idem
      on public.notification_delivery_logs(idempotency_key)
      where idempotency_key is not null;
  end if;
end $$;

notify pgrst, 'reload schema';
