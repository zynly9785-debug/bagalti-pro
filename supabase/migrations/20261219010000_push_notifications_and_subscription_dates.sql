-- Non-destructive migration:
-- 1) Authoritative subscription start/renewal date columns on public.stores
-- 2) FCM device push tokens & delivery logs with strict RLS
-- 3) Incremental sync index on sync_records & per-store storage usage RPC

-- 1. Subscription lifecycle dates (single source of truth)
alter table public.stores
  add column if not exists subscription_start timestamptz,
  add column if not exists last_renewed_at timestamptz,
  add column if not exists subscription_duration_days integer;

-- Backfill subscription_start ONLY where null; never overwrite existing dates.
update public.stores
set subscription_start = coalesce(subscription_start, created_at)
where subscription_start is null;

-- Backfill default duration from original window where null.
update public.stores
set subscription_duration_days = greatest(
  1,
  round(extract(epoch from (subscription_end - coalesce(subscription_start, created_at))) / 86400)::integer
)
where subscription_duration_days is null
  and subscription_end is not null;

-- Lock new subscription columns from direct client updates.
revoke update (subscription_start, last_renewed_at, subscription_duration_days)
  on public.stores from authenticated;

-- Ensure new stores always initialize subscription_start from created_at.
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

-- Preserve exact signature of admin_update_store_subscription while never overwriting subscription_start.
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
  if p_status not in ('active','suspended') then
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
  set subscription_start = coalesce(v_sub_start, v_created_at, now()),
      subscription_end = p_subscription_end,
      last_renewed_at = case
        when p_action in ('activated','extended','payment_recorded','reset') then now()
        else last_renewed_at
      end,
      subscription_duration_days = case
        when p_action in ('activated','extended','reset') then
          greatest(1, round(extract(epoch from (p_subscription_end - coalesce(v_sub_start, v_created_at, now()))) / 86400)::integer)
        else subscription_duration_days
      end,
      subscription_price = p_subscription_price,
      status = p_status,
      suspension_reason = case when p_status = 'active' then null else coalesce(p_suspension_reason,'') end,
      updated_at = now()
  where id = p_store_id;

  insert into public.subscription_events(store_id,actor_user_id,action,previous_end,new_end,days_changed,amount,note)
  values (
    p_store_id,
    (select auth.uid()),
    p_action,
    v_previous_end,
    p_subscription_end,
    v_days_changed,
    p_subscription_price,
    coalesce(p_note,'')
  );
end;
$$;

revoke all on function public.admin_update_store_subscription(uuid,timestamptz,numeric,text,text,text,text) from public,anon;
grant execute on function public.admin_update_store_subscription(uuid,timestamptz,numeric,text,text,text,text) to authenticated;

-- 2. Device Push Notification Tokens (FCM)
create table if not exists public.device_push_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  platform text not null check (platform in ('android', 'ios', 'web')) default 'android',
  token text not null,
  app_version text not null default '',
  is_active boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (user_id, token)
);

create index if not exists device_push_tokens_store_active_idx
  on public.device_push_tokens(store_id, is_active)
  where is_active = true;

create index if not exists device_push_tokens_user_idx
  on public.device_push_tokens(user_id);

alter table public.device_push_tokens enable row level security;
revoke all on public.device_push_tokens from anon;
grant select, insert, update, delete on public.device_push_tokens to authenticated;

drop policy if exists "users manage own push tokens" on public.device_push_tokens;
create policy "users manage own push tokens"
  on public.device_push_tokens for all to authenticated
  using (user_id = (select auth.uid()) or (select private.is_platform_owner()))
  with check (
    user_id = (select auth.uid())
    and exists (
      select 1 from public.stores s
      where s.id = device_push_tokens.store_id
        and (s.owner_user_id = (select auth.uid()) or (select private.is_store_member(s.id)))
    )
  );

-- 3. Push Notification Delivery Logs (server/owner audited summaries)
create table if not exists public.notification_delivery_logs (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('store', 'all')),
  target_store_id uuid references public.stores(id) on delete set null,
  title text not null,
  total_tokens integer not null default 0,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  deactivated_count integer not null default 0,
  provider text not null default 'fcm_v1',
  status text not null check (status in ('sent', 'partial', 'skipped_unconfigured', 'no_tokens', 'failed')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists notification_delivery_logs_created_idx
  on public.notification_delivery_logs(created_at desc);

alter table public.notification_delivery_logs enable row level security;
revoke all on public.notification_delivery_logs from anon;
grant select on public.notification_delivery_logs to authenticated;

drop policy if exists "platform owner reads push delivery logs" on public.notification_delivery_logs;
create policy "platform owner reads push delivery logs"
  on public.notification_delivery_logs for select to authenticated
  using ((select private.is_platform_owner()));

-- 4. Incremental sync index & per-store storage usage RPC
create index if not exists sync_records_store_updated_idx
  on public.sync_records(store_id, updated_at asc);

create or replace function public.get_store_storage_usage(p_store_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_sync_rows bigint := 0;
  v_sync_bytes bigint := 0;
  v_backup_rows bigint := 0;
  v_backup_bytes bigint := 0;
  v_notifications bigint := 0;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if not (
    exists (select 1 from public.stores s where s.id = p_store_id and s.owner_user_id = v_uid)
    or (select private.is_store_member(p_store_id))
    or (select private.is_platform_owner())
  ) then
    raise exception 'Access denied for store';
  end if;

  select count(*), coalesce(sum(pg_column_size(r.record_data)), 0)
    into v_sync_rows, v_sync_bytes
    from public.sync_records r
    where r.store_id = p_store_id;

  select count(*), coalesce(sum(pg_column_size(b.payload)), 0)
    into v_backup_rows, v_backup_bytes
    from public.cloud_backups b
    where b.store_id = p_store_id;

  select count(*)
    into v_notifications
    from public.store_notifications n
    where n.store_id = p_store_id;

  return jsonb_build_object(
    'store_id', p_store_id,
    'sync_rows', v_sync_rows,
    'sync_bytes', v_sync_bytes,
    'backup_rows', v_backup_rows,
    'backup_bytes', v_backup_bytes,
    'notification_rows', v_notifications,
    'total_bytes', v_sync_bytes + v_backup_bytes
  );
end;
$$;

revoke all on function public.get_store_storage_usage(uuid) from public, anon;
grant execute on function public.get_store_storage_usage(uuid) to authenticated;

notify pgrst, 'reload schema';
