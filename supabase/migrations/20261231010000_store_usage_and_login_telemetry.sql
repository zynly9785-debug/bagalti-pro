-- Non-destructive telemetry migration:
-- Tracks per-store login count since account creation, last login timestamp,
-- and real cloud + reported app usage volume for the Platform Owner dashboard.

alter table public.stores
  add column if not exists login_count integer not null default 0,
  add column if not exists last_login_at timestamptz,
  add column if not exists last_usage_bytes bigint not null default 0,
  add column if not exists last_usage_records integer not null default 0,
  add column if not exists last_usage_summary jsonb not null default '{}'::jsonb,
  add column if not exists last_usage_synced_at timestamptz;

revoke update (
  login_count,
  last_login_at,
  last_usage_bytes,
  last_usage_records,
  last_usage_summary,
  last_usage_synced_at
) on public.stores from authenticated, anon;

-- Backfill last_login_at from auth.users.last_sign_in_at when empty
update public.stores s
set
  last_login_at = coalesce(s.last_login_at, u.last_sign_in_at),
  login_count = case
    when coalesce(s.login_count, 0) = 0 and u.last_sign_in_at is not null then 1
    else coalesce(s.login_count, 0)
  end
from auth.users u
where s.owner_user_id = u.id
  and (s.last_login_at is null or coalesce(s.login_count, 0) = 0)
  and u.last_sign_in_at is not null;

-- Secure RPC called by authenticated merchants on sign-in or periodic usage report
create or replace function public.record_store_login_and_usage(
  p_store_id uuid,
  p_increment_login boolean default true,
  p_usage_bytes bigint default null,
  p_usage_records integer default null,
  p_usage_summary jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_login_count integer;
  v_last_login timestamptz;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if not (
    exists (select 1 from public.stores s where s.id = p_store_id and s.owner_user_id = v_uid)
    or (select private.is_store_member(p_store_id))
  ) then
    raise exception 'Store access denied';
  end if;

  update public.stores s
  set
    login_count = case
      when coalesce(p_increment_login, true) then coalesce(s.login_count, 0) + 1
      else coalesce(s.login_count, 0)
    end,
    last_login_at = case
      when coalesce(p_increment_login, true) then now()
      else coalesce(s.last_login_at, now())
    end,
    last_usage_bytes = case
      when p_usage_bytes is not null and p_usage_bytes >= 0 then p_usage_bytes
      else s.last_usage_bytes
    end,
    last_usage_records = case
      when p_usage_records is not null and p_usage_records >= 0 then p_usage_records
      else s.last_usage_records
    end,
    last_usage_summary = case
      when p_usage_summary is not null and jsonb_typeof(p_usage_summary) = 'object' then p_usage_summary
      else s.last_usage_summary
    end,
    last_usage_synced_at = case
      when p_usage_bytes is not null or p_usage_records is not null or p_usage_summary is not null then now()
      else s.last_usage_synced_at
    end
  where s.id = p_store_id
  returning s.login_count, s.last_login_at
  into v_login_count, v_last_login;

  return jsonb_build_object(
    'store_id', p_store_id,
    'login_count', coalesce(v_login_count, 0),
    'last_login_at', v_last_login
  );
end;
$$;

revoke all on function public.record_store_login_and_usage(uuid,boolean,bigint,integer,jsonb) from public, anon;
grant execute on function public.record_store_login_and_usage(uuid,boolean,bigint,integer,jsonb) to authenticated;

-- Owner-only aggregated usage volume & login telemetry across all stores
create or replace function public.admin_get_stores_usage_telemetry()
returns table (
  store_id uuid,
  login_count integer,
  last_login_at timestamptz,
  auth_last_sign_in_at timestamptz,
  sync_rows bigint,
  sync_bytes bigint,
  backup_rows bigint,
  backup_bytes bigint,
  last_usage_bytes bigint,
  last_usage_records integer,
  last_usage_summary jsonb,
  last_usage_synced_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or not (select private.is_platform_owner()) then
    raise exception 'Platform owner permission required';
  end if;

  return query
  with sync_agg as (
    select
      r.store_id,
      count(*)::bigint as rows_count,
      coalesce(sum(pg_column_size(r.record_data)), 0)::bigint as total_bytes
    from public.sync_records r
    group by r.store_id
  ),
  backup_agg as (
    select
      b.store_id,
      count(*)::bigint as rows_count,
      coalesce(sum(pg_column_size(b.payload)), 0)::bigint as total_bytes
    from public.cloud_backups b
    group by b.store_id
  )
  select
    s.id as store_id,
    coalesce(s.login_count, 0)::integer as login_count,
    s.last_login_at,
    u.last_sign_in_at as auth_last_sign_in_at,
    coalesce(sa.rows_count, 0)::bigint as sync_rows,
    coalesce(sa.total_bytes, 0)::bigint as sync_bytes,
    coalesce(ba.rows_count, 0)::bigint as backup_rows,
    coalesce(ba.total_bytes, 0)::bigint as backup_bytes,
    coalesce(s.last_usage_bytes, 0)::bigint as last_usage_bytes,
    coalesce(s.last_usage_records, 0)::integer as last_usage_records,
    coalesce(s.last_usage_summary, '{}'::jsonb) as last_usage_summary,
    s.last_usage_synced_at
  from public.stores s
  left join auth.users u on u.id = s.owner_user_id
  left join sync_agg sa on sa.store_id = s.id
  left join backup_agg ba on ba.store_id = s.id;
end;
$$;

revoke all on function public.admin_get_stores_usage_telemetry() from public, anon;
grant execute on function public.admin_get_stores_usage_telemetry() to authenticated;

notify pgrst, 'reload schema';
