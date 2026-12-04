import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

const INACTIVE_PURGE_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const authorization = request.headers.get('Authorization') || '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return json(401, { error: 'Authentication required' });

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json(500, { error: 'Server configuration is incomplete' });
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser(token);
  if (authError || !authData.user) return json(401, { error: 'Invalid session' });

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('platform_role')
    .eq('user_id', authData.user.id)
    .maybeSingle();
  if (profileError) return json(500, { error: 'Could not verify administrator role' });
  if (profile?.platform_role !== 'platform_owner') {
    return json(403, { error: 'Platform owner permission required' });
  }

  let payload: { store_id?: unknown; confirm?: unknown };
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: 'Invalid request body' });
  }

  const storeId = typeof payload.store_id === 'string' ? payload.store_id : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storeId)) {
    return json(400, { error: 'Invalid store identifier' });
  }
  if (payload.confirm !== true) {
    return json(400, { error: 'Owner confirmation is required' });
  }

  const { data: store, error: storeErr } = await admin
    .from('stores')
    .select('id,owner_user_id,store_name,created_at,updated_at,last_active_at')
    .eq('id', storeId)
    .maybeSingle();
  if (storeErr) return json(500, { error: 'Could not load target store' });
  if (!store) return json(404, { error: 'Store not found' });

  const [latestSync, latestBackup] = await Promise.all([
    admin
      .from('sync_records')
      .select('updated_at')
      .eq('store_id', storeId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from('cloud_backups')
      .select('created_at')
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const candidates = [
    store.last_active_at,
    store.updated_at,
    store.created_at,
    latestSync.data?.updated_at,
    latestBackup.data?.created_at,
  ]
    .map((v) => (v ? Date.parse(String(v)) : NaN))
    .filter((ms) => Number.isFinite(ms));

  const effectiveLastActiveMs = candidates.length ? Math.max(...candidates) : Date.now();
  const inactiveDays = Math.max(0, Math.floor((Date.now() - effectiveLastActiveMs) / DAY_MS));

  if (inactiveDays < INACTIVE_PURGE_DAYS) {
    return json(409, {
      error: `Store has only been inactive for ${inactiveDays} days (requires ${INACTIVE_PURGE_DAYS}+ days).`,
    });
  }

  const { error: deleteStoreErr } = await admin.from('stores').delete().eq('id', storeId);
  if (deleteStoreErr) {
    return json(500, { error: deleteStoreErr.message || 'Failed to delete store records' });
  }

  let authDeleted = false;
  if (store.owner_user_id && store.owner_user_id !== authData.user.id) {
    await admin.from('profiles').delete().eq('user_id', store.owner_user_id);
    const { error: authDelErr } = await admin.auth.admin.deleteUser(store.owner_user_id);
    if (!authDelErr) {
      authDeleted = true;
    }
  }

  return json(200, {
    ok: true,
    deleted_store_id: storeId,
    store_name: store.store_name,
    inactive_days: inactiveDays,
    auth_user_deleted: authDeleted,
  });
});
