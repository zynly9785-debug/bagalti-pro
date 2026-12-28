import { db } from '../db/sqlite-simulation.ts';
import { supabase } from '../supabaseClient.ts';
import type { SubscriptionPackage } from '../types/index.ts';

export const SUBSCRIPTION_CHECK_TTL_MS = 24 * 60 * 60 * 1000;
export const PACKAGES_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export type ServerSubscriptionSnapshot = {
  store_id: string;
  status: 'active' | 'suspended';
  subscription_start: string | null;
  subscription_end: string | null;
  last_renewed_at: string | null;
  subscription_duration_days: number | null;
  subscription_price: number;
  suspension_reason: string | null;
  is_suspended: boolean;
  is_expired: boolean;
  days_remaining: number | null;
  can_write: boolean;
  active_packages: Array<{
    id: string | number;
    name: string;
    duration_days: number;
    price: number;
    description?: string;
  }>;
  checked_at: string;
};

export type VerifySubscriptionResult = {
  checked: boolean;
  source: 'server_rpc' | 'cache_ttl' | 'offline' | 'unconfigured';
  status?: 'active' | 'suspended';
  canWrite?: boolean;
  isExpired?: boolean;
  daysRemaining?: number | null;
  error?: string;
};

/**
 * Returns effective timestamp preventing device clock rollback from reopening expired subscriptions.
 */
export function resolveMonotonicNowMs(deviceNowMs = Date.now()): number {
  const serverFloor = Number(db.getSharedPreferences().last_known_server_time_ms || 0);
  if (Number.isFinite(serverFloor) && serverFloor > deviceNowMs) {
    return serverFloor;
  }
  return deviceNowMs;
}

export function isSubscriptionCheckDue(nowMs = Date.now()): boolean {
  const prefs = db.getSharedPreferences();
  if (!prefs.cloud_store_id) return false;
  const lastCheck = Number(prefs.last_subscription_check_at || 0);
  if (!Number.isFinite(lastCheck) || lastCheck <= 0) return true;
  const effectiveNow = resolveMonotonicNowMs(nowMs);
  return effectiveNow - lastCheck >= SUBSCRIPTION_CHECK_TTL_MS;
}

export function readCachedSubscriptionPackages(): SubscriptionPackage[] {
  const raw = db.getSharedPreferences().subscription_packages_cache_json;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p) => p && typeof p.name === 'string')
      .map((p, idx) => ({
        id: Number(p.id) || idx + 1,
        name: String(p.name),
        duration_days: Number(p.duration_days) || 30,
        price: Number(p.price) || 0,
        description: String(p.description || ''),
        is_active: 1 as const,
      }));
  } catch {
    return [];
  }
}

export function saveCachedSubscriptionPackages(
  packages: Array<{ id?: string | number; name: string; duration_days: number; price: number; description?: string }>,
  cachedAtMs = Date.now(),
): void {
  const normalized = packages.map((p, idx) => ({
    id: Number(p.id) || idx + 1,
    name: String(p.name),
    duration_days: Number(p.duration_days) || 30,
    price: Number(p.price) || 0,
    description: String(p.description || ''),
    is_active: 1 as const,
  }));
  db.saveSharedPreferences({
    subscription_packages_cache_json: JSON.stringify(normalized),
    subscription_packages_cached_at: cachedAtMs,
  });
}

export function applyServerSubscriptionSnapshot(localStoreId: number, snapshot: ServerSubscriptionSnapshot): void {
  const serverTimeMs = Date.parse(snapshot.checked_at || '');
  const prevServerFloor = Number(db.getSharedPreferences().last_known_server_time_ms || 0);
  const nextServerFloor = Number.isFinite(serverTimeMs) && serverTimeMs > 0
    ? Math.max(prevServerFloor, serverTimeMs)
    : Math.max(prevServerFloor, Date.now());

  const userUpdates: Record<string, unknown> = {
    status: snapshot.status === 'suspended' ? 'suspended' : 'active',
    suspension_reason: snapshot.suspension_reason ?? null,
    subscription_price: Number(snapshot.subscription_price) || 0,
  };
  if (snapshot.subscription_start) {
    const startMs = Date.parse(snapshot.subscription_start);
    if (Number.isFinite(startMs) && startMs > 0) userUpdates.subscription_start = startMs;
  }
  if (snapshot.subscription_end) {
    const endMs = Date.parse(snapshot.subscription_end);
    if (Number.isFinite(endMs) && endMs > 0) userUpdates.subscription_end = endMs;
  }
  if (snapshot.last_renewed_at !== undefined) {
    userUpdates.last_renewed_at = snapshot.last_renewed_at;
  }
  if (snapshot.subscription_duration_days !== undefined) {
    userUpdates.subscription_duration_days = snapshot.subscription_duration_days;
  }

  db.updateUserProfile(localStoreId, userUpdates);
  db.saveSharedPreferences({
    status: snapshot.status === 'suspended' ? 'suspended' : 'active',
    is_suspended_flag: snapshot.status === 'suspended',
    last_subscription_check_at: nextServerFloor,
    last_known_server_time_ms: nextServerFloor,
  });

  if (Array.isArray(snapshot.active_packages) && snapshot.active_packages.length > 0) {
    saveCachedSubscriptionPackages(snapshot.active_packages, nextServerFloor);
  }
}

let activeCheck: Promise<VerifySubscriptionResult> | null = null;

/**
 * Checks store subscription status against authoritative Supabase RPC with 24h TTL caching.
 * Safe offline: preserves last verified server state and applies monotonic clock guard.
 */
export async function verifyStoreSubscription(
  localStoreId: number,
  options?: { force?: boolean },
): Promise<VerifySubscriptionResult> {
  const prefs = db.getSharedPreferences();
  const cloudStoreId = prefs.cloud_store_id;
  if (!supabase || !cloudStoreId) {
    return { checked: false, source: 'unconfigured' };
  }
  if (!options?.force && !isSubscriptionCheckDue()) {
    const restriction = db.getStoreRestriction(localStoreId);
    return {
      checked: false,
      source: 'cache_ttl',
      status: prefs.status,
      canWrite: !restriction.restricted,
      isExpired: restriction.reason === 'expired',
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const restriction = db.getStoreRestriction(localStoreId);
    return {
      checked: false,
      source: 'offline',
      status: prefs.status,
      canWrite: !restriction.restricted,
      isExpired: restriction.reason === 'expired',
    };
  }
  if (activeCheck) return activeCheck;

  activeCheck = (async (): Promise<VerifySubscriptionResult> => {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        return { checked: false, source: 'unconfigured' };
      }
      const { data, error } = await supabase.rpc('get_my_store_subscription_status', {
        p_store_id: cloudStoreId,
      });
      if (error || !data || typeof data !== 'object') {
        const restriction = db.getStoreRestriction(localStoreId);
        return {
          checked: false,
          source: 'offline',
          status: prefs.status,
          canWrite: !restriction.restricted,
          error: error?.message,
        };
      }
      const snapshot = data as ServerSubscriptionSnapshot;
      applyServerSubscriptionSnapshot(localStoreId, snapshot);
      return {
        checked: true,
        source: 'server_rpc',
        status: snapshot.status,
        canWrite: Boolean(snapshot.can_write),
        isExpired: Boolean(snapshot.is_expired),
        daysRemaining: snapshot.days_remaining,
      };
    } catch (err) {
      const restriction = db.getStoreRestriction(localStoreId);
      return {
        checked: false,
        source: 'offline',
        status: prefs.status,
        canWrite: !restriction.restricted,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      activeCheck = null;
    }
  })();

  return activeCheck;
}

/**
 * Returns subscription packages from 24h local cache; only queries Supabase when cache is stale or forced.
 */
export async function getCachedOrFetchSubscriptionPackages(options?: {
  force?: boolean;
  relayPrefix?: string;
}): Promise<SubscriptionPackage[]> {
  const cached = readCachedSubscriptionPackages();
  const cachedAt = Number(db.getSharedPreferences().subscription_packages_cached_at || 0);
  const fresh = cached.length > 0 && cachedAt > 0 && resolveMonotonicNowMs() - cachedAt < PACKAGES_CACHE_TTL_MS;
  if (!options?.force && fresh) return cached;

  if (!supabase || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return cached.length > 0 ? cached : db.getSubscriptionPackages().filter((pkg) => pkg.is_active === 1);
  }
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) {
    return cached.length > 0 ? cached : db.getSubscriptionPackages().filter((pkg) => pkg.is_active === 1);
  }
  const relayPrefix = options?.relayPrefix || '__BAGALATI_ADMIN_MSG__';
  const { data, error } = await supabase
    .from('subscription_packages')
    .select('id,name,duration_days,price,description,is_active')
    .eq('is_active', true)
    .not('name', 'like', `${relayPrefix}%`)
    .limit(20);

  if (error || !Array.isArray(data)) {
    return cached.length > 0 ? cached : db.getSubscriptionPackages().filter((pkg) => pkg.is_active === 1);
  }
  const visible = data.filter((pkg) => !String(pkg.name || '').startsWith(relayPrefix));
  if (visible.length > 0) {
    saveCachedSubscriptionPackages(visible);
    return readCachedSubscriptionPackages();
  }
  return cached.length > 0 ? cached : db.getSubscriptionPackages().filter((pkg) => pkg.is_active === 1);
}
