import { db } from '../db/sqlite-simulation.ts';
import { supabase } from '../supabaseClient.ts';
import {
  buildDeletionWarningNotificationPayload,
  getInactivityDays,
  resolveEffectiveLastActiveMs,
} from '../utils/cloudBackupSchedule.ts';
import { sendCloudStoreNotification } from './notificationsService.ts';

export const INACTIVE_STORE_PURGE_SQL = `alter table public.stores
  add column if not exists last_active_at timestamptz not null default now(),
  add column if not exists deletion_warned_at timestamptz;
grant update (last_active_at, deletion_warned_at) on public.stores to authenticated;
grant delete on public.stores to authenticated;
drop policy if exists stores_delete_platform_owner on public.stores;
create policy stores_delete_platform_owner
  on public.stores for delete to authenticated
  using ((select private.is_platform_owner()));
create or replace function public.touch_store_activity(p_store_id uuid default null)
returns timestamptz language plpgsql security invoker set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_store_id uuid := p_store_id; v_now timestamptz := now();
begin
  if v_uid is null then raise exception 'Authentication required'; end if;
  if v_store_id is null then select s.id into v_store_id from public.stores s where s.owner_user_id = v_uid limit 1; end if;
  if v_store_id is null then return v_now; end if;
  update public.stores s set last_active_at = v_now, updated_at = v_now, deletion_warned_at = null
  where s.id = v_store_id and (s.owner_user_id = v_uid or (select private.is_store_member(v_store_id)));
  return v_now;
end; $$;
revoke all on function public.touch_store_activity(uuid) from public, anon;
grant execute on function public.touch_store_activity(uuid) to authenticated;
create or replace function public.admin_get_stores_activity()
returns table (store_id uuid, effective_last_active_at timestamptz, inactive_days integer, deletion_warned_at timestamptz)
language plpgsql security invoker set search_path = '' as $$
begin
  if not (select private.is_platform_owner()) then raise exception 'Platform owner permission required'; end if;
  return query select s.id,
    greatest(coalesce(s.last_active_at, s.created_at), coalesce(s.updated_at, s.created_at), s.created_at,
      coalesce((select max(sr.updated_at) from public.sync_records sr where sr.store_id = s.id), s.created_at),
      coalesce((select max(cb.created_at) from public.cloud_backups cb where cb.store_id = s.id), s.created_at)),
    greatest(0, floor(extract(epoch from (now() - greatest(coalesce(s.last_active_at, s.created_at), coalesce(s.updated_at, s.created_at), s.created_at,
      coalesce((select max(sr.updated_at) from public.sync_records sr where sr.store_id = s.id), s.created_at),
      coalesce((select max(cb.created_at) from public.cloud_backups cb where cb.store_id = s.id), s.created_at)))) / 86400)::integer),
    s.deletion_warned_at
  from public.stores s;
end; $$;
revoke all on function public.admin_get_stores_activity() from public, anon;
grant execute on function public.admin_get_stores_activity() to authenticated;
create or replace function public.admin_mark_store_deletion_warned(p_store_id uuid)
returns timestamptz language plpgsql security invoker set search_path = '' as $$
declare v_now timestamptz := now();
begin
  if not (select private.is_platform_owner()) then raise exception 'Platform owner permission required'; end if;
  update public.stores set deletion_warned_at = v_now where id = p_store_id;
  return v_now;
end; $$;
revoke all on function public.admin_mark_store_deletion_warned(uuid) from public, anon;
grant execute on function public.admin_mark_store_deletion_warned(uuid) to authenticated;
create or replace function public.admin_purge_inactive_store_data(p_store_id uuid, p_confirm boolean default false)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_store public.stores%rowtype; v_eff timestamptz; v_days integer;
begin
  if not (select private.is_platform_owner()) then raise exception 'Platform owner permission required'; end if;
  if coalesce(p_confirm, false) is not true then raise exception 'Owner confirmation is required'; end if;
  select * into v_store from public.stores s where s.id = p_store_id for update;
  if not found then raise exception 'Store not found'; end if;
  v_eff := greatest(coalesce(v_store.last_active_at, v_store.created_at), coalesce(v_store.updated_at, v_store.created_at), v_store.created_at,
    coalesce((select max(sr.updated_at) from public.sync_records sr where sr.store_id = p_store_id), v_store.created_at),
    coalesce((select max(cb.created_at) from public.cloud_backups cb where cb.store_id = p_store_id), v_store.created_at));
  v_days := greatest(0, floor(extract(epoch from (now() - v_eff)) / 86400)::integer);
  if v_days < 365 then raise exception 'Store has not reached 365 days of inactivity'; end if;
  delete from public.stores where id = p_store_id;
  return jsonb_build_object('ok', true, 'deleted_store_id', p_store_id, 'inactive_days', v_days);
end; $$;
revoke all on function public.admin_purge_inactive_store_data(uuid, boolean) from public, anon;
grant execute on function public.admin_purge_inactive_store_data(uuid, boolean) to authenticated;
notify pgrst, 'reload schema';`;

export interface StoreActivitySummary {
  store_id: string;
  effective_last_active_at: string;
  inactive_days: number;
  deletion_warned_at: string | null;
}

export async function touchCloudStoreActivity(cloudStoreId?: string | null): Promise<void> {
  if (!supabase || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
  const targetStoreId = cloudStoreId || db.getSharedPreferences().cloud_store_id || null;
  if (!targetStoreId) return;

  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return;

  const rpcRes = await supabase.rpc('touch_store_activity', { p_store_id: targetStoreId });
  if (!rpcRes.error) return;

  // Graceful fallback if migration isn't applied yet: update updated_at directly
  await supabase
    .from('stores')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', targetStoreId);
}

export async function fetchCloudStoresActivityMap(
  stores: Array<{ id: string; created_at: string; updated_at?: string; last_active_at?: string; deletion_warned_at?: string | null }>,
): Promise<Map<string, StoreActivitySummary>> {
  const result = new Map<string, StoreActivitySummary>();
  const fallbackFill = () => {
    for (const s of stores) {
      const effectiveMs = resolveEffectiveLastActiveMs([s.last_active_at, s.updated_at, s.created_at]) || Date.now();
      result.set(s.id, {
        store_id: s.id,
        effective_last_active_at: new Date(effectiveMs).toISOString(),
        inactive_days: getInactivityDays(effectiveMs),
        deletion_warned_at: s.deletion_warned_at || null,
      });
    }
    return result;
  };

  if (!supabase) return fallbackFill();

  const { data, error } = await supabase.rpc('admin_get_stores_activity');
  if (!error && Array.isArray(data)) {
    for (const row of data as Array<Record<string, unknown>>) {
      const storeId = String(row.store_id || '');
      if (!storeId) continue;
      result.set(storeId, {
        store_id: storeId,
        effective_last_active_at: String(row.effective_last_active_at || new Date().toISOString()),
        inactive_days: Number(row.inactive_days || 0),
        deletion_warned_at: row.deletion_warned_at ? String(row.deletion_warned_at) : null,
      });
    }
    for (const s of stores) {
      if (!result.has(s.id)) {
        const effectiveMs = resolveEffectiveLastActiveMs([s.last_active_at, s.updated_at, s.created_at]) || Date.now();
        result.set(s.id, {
          store_id: s.id,
          effective_last_active_at: new Date(effectiveMs).toISOString(),
          inactive_days: getInactivityDays(effectiveMs),
          deletion_warned_at: s.deletion_warned_at || null,
        });
      }
    }
    return result;
  }

  return fallbackFill();
}

export async function sendInactivityDeletionWarningNotification(params: {
  cloudStoreId: string;
  storeName: string;
  ownerName?: string;
  storePhone?: string;
  inactiveDays: number;
}): Promise<{ warnedAt: string }> {
  const payload = buildDeletionWarningNotificationPayload({
    storeName: params.storeName,
    ownerName: params.ownerName,
    inactiveDays: params.inactiveDays,
  });

  await sendCloudStoreNotification({
    cloudStoreId: params.cloudStoreId,
    storePhone: params.storePhone,
    title: payload.title,
    message: payload.message,
    kind: payload.kind,
    sender: payload.sender,
  });

  const warnedAt = new Date().toISOString();
  if (supabase) {
    const rpcRes = await supabase.rpc('admin_mark_store_deletion_warned', {
      p_store_id: params.cloudStoreId,
    });
    if (rpcRes.error) {
      await supabase
        .from('stores')
        .update({ deletion_warned_at: warnedAt })
        .eq('id', params.cloudStoreId);
    }
  }

  return { warnedAt };
}

export async function purgeInactiveCloudStore(params: {
  cloudStoreId: string;
  confirm: boolean;
}): Promise<{ ok: boolean; authUserDeleted: boolean; needsSqlSetup?: boolean; message: string }> {
  if (!params.confirm) {
    throw new Error('يلزم تأكيد مالك التطبيق صراحةً قبل حذف بيانات المتجر من Supabase.');
  }
  if (!supabase) {
    throw new Error('الاتصال السحابي غير مهيأ.');
  }

  // Prefer Edge Function so both store data AND Supabase Auth user/profile are deleted cleanly
  const fnRes = await supabase.functions.invoke('admin-purge-inactive-store', {
    body: { store_id: params.cloudStoreId, confirm: true },
  });

  if (!fnRes.error && fnRes.data?.ok) {
    return {
      ok: true,
      authUserDeleted: Boolean(fnRes.data.auth_user_deleted),
      message: 'تم حذف جميع بيانات المتجر وحسابه من Supabase بنجاح.',
    };
  }

  // Fallback to SQL RPC (deletes store row + cascades sync_records, cloud_backups, notifications, memberships, events)
  const rpcRes = await supabase.rpc('admin_purge_inactive_store_data', {
    p_store_id: params.cloudStoreId,
    p_confirm: true,
  });

  if (!rpcRes.error) {
    return {
      ok: true,
      authUserDeleted: false,
      message: 'تم حذف جميع بيانات المتجر وسجلاته السحابية من قاعدة Supabase بنجاح.',
    };
  }

  const rpcMsg = String(rpcRes.error.message || '').toLowerCase();
  const isMissingRpc =
    rpcRes.error.code === 'PGRST202' ||
    rpcRes.error.code === '42883' ||
    rpcMsg.includes('does not exist') ||
    rpcMsg.includes('could not find the function');

  if (isMissingRpc) {
    const directDel = await supabase.from('stores').delete().eq('id', params.cloudStoreId);
    if (!directDel.error) {
      return {
        ok: true,
        authUserDeleted: false,
        message: 'تم حذف بيانات المتجر من Supabase بنجاح.',
      };
    }
    return {
      ok: false,
      authUserDeleted: false,
      needsSqlSetup: true,
      message:
        'تعذر حذف المتجر لعدم تثبيت دالة/سياسة حذف الحسابات الخاملة (admin_purge_inactive_store_data) في Supabase. انسخ كود SQL ونفّذه في SQL Editor.',
    };
  }

  throw new Error(rpcRes.error.message || 'تعذر حذف بيانات المتجر من Supabase.');
}
