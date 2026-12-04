-- Inactive store tracking (1 year / 365 days), pre-deletion warning, and owner-confirmed purge

alter table public.stores
  add column if not exists last_active_at timestamptz not null default now(),
  add column if not exists deletion_warned_at timestamptz;

update public.stores s
set last_active_at = greatest(
  coalesce(s.last_active_at, s.created_at),
  coalesce(s.updated_at, s.created_at),
  s.created_at,
  coalesce((select max(sr.updated_at) from public.sync_records sr where sr.store_id = s.id), s.created_at),
  coalesce((select max(cb.created_at) from public.cloud_backups cb where cb.store_id = s.id), s.created_at)
);

create index if not exists stores_last_active_idx on public.stores(last_active_at);

grant update (last_active_at, deletion_warned_at) on public.stores to authenticated;
grant delete on public.stores to authenticated;

drop policy if exists stores_delete_platform_owner on public.stores;
create policy stores_delete_platform_owner
  on public.stores for delete to authenticated
  using ((select private.is_platform_owner()));

create or replace function public.touch_store_activity(p_store_id uuid default null)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_store_id uuid := p_store_id;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if v_store_id is null then
    select s.id into v_store_id
    from public.stores s
    where s.owner_user_id = v_uid
    limit 1;
  end if;

  if v_store_id is null then
    return v_now;
  end if;

  update public.stores s
  set last_active_at = v_now,
      updated_at = v_now,
      deletion_warned_at = null
  where s.id = v_store_id
    and (s.owner_user_id = v_uid or (select private.is_store_member(v_store_id)));

  return v_now;
end;
$$;

revoke all on function public.touch_store_activity(uuid) from public, anon;
grant execute on function public.touch_store_activity(uuid) to authenticated;

create or replace function public.admin_get_stores_activity()
returns table (
  store_id uuid,
  effective_last_active_at timestamptz,
  inactive_days integer,
  deletion_warned_at timestamptz
)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not (select private.is_platform_owner()) then
    raise exception 'Platform owner permission required';
  end if;

  return query
  select
    s.id as store_id,
    greatest(
      coalesce(s.last_active_at, s.created_at),
      coalesce(s.updated_at, s.created_at),
      s.created_at,
      coalesce((select max(sr.updated_at) from public.sync_records sr where sr.store_id = s.id), s.created_at),
      coalesce((select max(cb.created_at) from public.cloud_backups cb where cb.store_id = s.id), s.created_at)
    ) as effective_last_active_at,
    greatest(
      0,
      floor(
        extract(
          epoch from (
            now() - greatest(
              coalesce(s.last_active_at, s.created_at),
              coalesce(s.updated_at, s.created_at),
              s.created_at,
              coalesce((select max(sr.updated_at) from public.sync_records sr where sr.store_id = s.id), s.created_at),
              coalesce((select max(cb.created_at) from public.cloud_backups cb where cb.store_id = s.id), s.created_at)
            )
          )
        ) / 86400
      )::integer
    ) as inactive_days,
    s.deletion_warned_at
  from public.stores s;
end;
$$;

revoke all on function public.admin_get_stores_activity() from public, anon;
grant execute on function public.admin_get_stores_activity() to authenticated;

create or replace function public.admin_mark_store_deletion_warned(p_store_id uuid)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := now();
begin
  if not (select private.is_platform_owner()) then
    raise exception 'Platform owner permission required';
  end if;

  update public.stores
  set deletion_warned_at = v_now
  where id = p_store_id;

  if not found then
    raise exception 'Store not found';
  end if;

  return v_now;
end;
$$;

revoke all on function public.admin_mark_store_deletion_warned(uuid) from public, anon;
grant execute on function public.admin_mark_store_deletion_warned(uuid) to authenticated;

create or replace function public.admin_purge_inactive_store_data(
  p_store_id uuid,
  p_confirm boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_store public.stores%rowtype;
  v_effective_last_active timestamptz;
  v_inactive_days integer;
begin
  if not (select private.is_platform_owner()) then
    raise exception 'Platform owner permission required';
  end if;
  if coalesce(p_confirm, false) is not true then
    raise exception 'Owner confirmation is required before deleting store data';
  end if;

  select * into v_store from public.stores s where s.id = p_store_id for update;
  if not found then
    raise exception 'Store not found';
  end if;

  v_effective_last_active := greatest(
    coalesce(v_store.last_active_at, v_store.created_at),
    coalesce(v_store.updated_at, v_store.created_at),
    v_store.created_at,
    coalesce((select max(sr.updated_at) from public.sync_records sr where sr.store_id = p_store_id), v_store.created_at),
    coalesce((select max(cb.created_at) from public.cloud_backups cb where cb.store_id = p_store_id), v_store.created_at)
  );

  v_inactive_days := greatest(
    0,
    floor(extract(epoch from (now() - v_effective_last_active)) / 86400)::integer
  );

  if v_inactive_days < 365 then
    raise exception 'Store has not reached 365 days of inactivity';
  end if;

  delete from public.stores where id = p_store_id;

  return jsonb_build_object(
    'ok', true,
    'deleted_store_id', p_store_id,
    'store_name', v_store.store_name,
    'inactive_days', v_inactive_days
  );
end;
$$;

revoke all on function public.admin_purge_inactive_store_data(uuid, boolean) from public, anon;
grant execute on function public.admin_purge_inactive_store_data(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';
