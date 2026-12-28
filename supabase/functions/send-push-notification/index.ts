import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

type KeyMap = { default?: string };

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MAX_TOKENS_PER_CALL = 500;
const MAX_TOTAL_TOKENS = 5000;
const SEND_CONCURRENCY = 5;
const SEND_TIMEOUT_MS = 8000;

// Warm-worker in-memory cache for Google OAuth2 access token (~50 min TTL).
let cachedAccessToken: { token: string; expiresAtMs: number; clientEmail: string } | null = null;

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function getDefaultKey(envName: string, prefix: string): string | null {
  const raw = Deno.env.get(envName);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as KeyMap;
    const key = parsed.default;
    return typeof key === 'string' && key.startsWith(prefix) ? key : null;
  } catch {
    return null;
  }
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function getGoogleFcmAccessToken(clientEmail: string, privateKeyPem: string): Promise<string> {
  const nowMs = Date.now();
  if (
    cachedAccessToken &&
    cachedAccessToken.clientEmail === clientEmail &&
    cachedAccessToken.expiresAtMs > nowMs + 60_000
  ) {
    return cachedAccessToken.token;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(JSON.stringify({
    iss: clientEmail,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  }));
  const unsigned = `${header}.${claimSet}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(privateKeyPem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)),
  );
  const assertion = `${unsigned}.${base64UrlEncode(sig)}`;
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!tokenRes.ok) {
    throw new Error(`FCM OAuth token exchange failed (${tokenRes.status})`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!tokenJson.access_token) {
    throw new Error('FCM OAuth response missing access_token');
  }
  const ttlMs = Math.max(60, Number(tokenJson.expires_in || 3000) - 300) * 1000;
  cachedAccessToken = {
    token: tokenJson.access_token,
    expiresAtMs: nowMs + ttlMs,
    clientEmail,
  };
  return tokenJson.access_token;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const publishableKey =
    getDefaultKey('SUPABASE_PUBLISHABLE_KEYS', 'sb_publishable_') ||
    Deno.env.get('SUPABASE_ANON_KEY') ||
    '';
  const secretKey =
    getDefaultKey('SUPABASE_SECRET_KEYS', 'sb_secret_') ||
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
    '';

  if (!supabaseUrl || !publishableKey || !secretKey) {
    return json(500, { error: 'Server configuration is incomplete' });
  }

  const authorization = req.headers.get('Authorization') || '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    return json(401, { error: 'Authentication required' });
  }

  // Verify caller JWT using publishable/anon key (never trust client identity headers).
  const userClient = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userData.user) {
    return json(401, { error: 'Invalid or expired session' });
  }

  const admin = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  // Authoritative role check on profiles.platform_role (matches live schema & v4 Edge Functions).
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('platform_role')
    .eq('user_id', userData.user.id)
    .maybeSingle();

  if (profileError) {
    return json(500, { error: 'Could not verify administrator role' });
  }
  if (!profile || profile.platform_role !== 'platform_owner') {
    return json(403, { error: 'Platform owner permission required' });
  }

  let body: {
    scope?: 'store' | 'all';
    store_id?: string | null;
    title?: string;
    message?: string;
    kind?: 'reminder' | 'message' | 'system';
    route?: string;
    notification_id?: string;
  };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'Invalid JSON body' });
  }

  const scope = body.scope === 'all' ? 'all' : 'store';
  const targetStoreId = scope === 'store' ? String(body.store_id || '').trim() : null;
  const title = String(body.title || '').trim().slice(0, 120);
  const message = String(body.message || '').trim().slice(0, 500);
  const kind = body.kind === 'reminder' || body.kind === 'system' || body.kind === 'subscription_updated' ? body.kind : 'message';
  const route = String(body.route || 'notifications').trim().slice(0, 64);
  const providedId = body.notification_id ? String(body.notification_id).trim().slice(0, 80) : '';
  const notificationId = providedId || `${scope}-${targetStoreId || 'all'}-${Date.now()}`;

  if (!title || !message) {
    return json(400, { error: 'title and message are required' });
  }
  if (scope === 'store' && !targetStoreId) {
    return json(400, { error: 'store_id is required when scope=store' });
  }

  // Idempotency guard: prevent duplicate sends if caller explicitly retries same notification_id.
  if (providedId) {
    const { data: existingLog } = await admin
      .from('notification_delivery_logs')
      .select('id, status, sent_count, failed_count, deactivated_count')
      .eq('idempotency_key', providedId)
      .maybeSingle();
    if (existingLog) {
      return json(200, {
        ok: true,
        duplicate: true,
        configured: true,
        sent: Number(existingLog.sent_count || 0),
        failed: Number(existingLog.failed_count || 0),
        deactivated: Number(existingLog.deactivated_count || 0),
        status: existingLog.status || 'already_sent',
        message: 'Duplicate notification skipped (idempotency guard).',
      });
    }
  }

  // FCM service account secrets remain strictly server-side in Edge Function secrets.
  const fcmProjectId = Deno.env.get('FCM_PROJECT_ID') || '';
  const fcmClientEmail = Deno.env.get('FCM_CLIENT_EMAIL') || '';
  const fcmPrivateKey = Deno.env.get('FCM_PRIVATE_KEY') || '';
  if (!fcmProjectId || !fcmClientEmail || !fcmPrivateKey) {
    await admin.from('notification_delivery_logs').insert({
      scope,
      target_store_id: targetStoreId,
      title,
      total_tokens: 0,
      sent_count: 0,
      failed_count: 0,
      deactivated_count: 0,
      status: 'skipped_unconfigured',
      idempotency_key: providedId || null,
      created_by: userData.user.id,
    }).then(() => undefined, () => undefined);
    return json(200, {
      ok: true,
      configured: false,
      sent: 0,
      failed: 0,
      deactivated: 0,
      status: 'skipped_unconfigured',
      message: 'FCM secrets (FCM_PROJECT_ID, FCM_CLIENT_EMAIL, FCM_PRIVATE_KEY) are not configured on this project yet.',
    });
  }

  // Paginate across pages of 500 so broadcasts reach 1,000+ registered devices reliably.
  const activeTokens: Array<{ id: unknown; token: string; store_id: unknown; platform?: unknown }> = [];
  for (let offset = 0; offset < MAX_TOTAL_TOKENS; offset += MAX_TOKENS_PER_CALL) {
    let tokenQuery = admin
      .from('device_push_tokens')
      .select('id, token, store_id, platform')
      .eq('is_active', true)
      .order('id', { ascending: true })
      .range(offset, offset + MAX_TOKENS_PER_CALL - 1);
    if (scope === 'store' && targetStoreId) {
      tokenQuery = tokenQuery.eq('store_id', targetStoreId);
    }
    const { data: tokenRows, error: tokensError } = await tokenQuery;
    if (tokensError) {
      return json(500, { error: 'Failed to load registered device tokens' });
    }
    const pageRows = tokenRows || [];
    for (const row of pageRows) {
      if (typeof row.token === 'string' && row.token.trim().length > 10) {
        activeTokens.push(row as { id: unknown; token: string; store_id: unknown; platform?: unknown });
      }
    }
    if (pageRows.length < MAX_TOKENS_PER_CALL) break;
  }
  if (activeTokens.length === 0) {
    await admin.from('notification_delivery_logs').insert({
      scope,
      target_store_id: targetStoreId,
      title,
      total_tokens: 0,
      sent_count: 0,
      failed_count: 0,
      deactivated_count: 0,
      status: 'no_tokens',
      idempotency_key: providedId || null,
      created_by: userData.user.id,
    }).then(() => undefined, () => undefined);
    return json(200, {
      ok: true,
      configured: true,
      sent: 0,
      failed: 0,
      deactivated: 0,
      status: 'no_tokens',
      message: 'No active registered FCM device tokens found.',
    });
  }

  let accessToken: string;
  try {
    accessToken = await getGoogleFcmAccessToken(fcmClientEmail, fcmPrivateKey);
  } catch (err) {
    return json(502, { error: err instanceof Error ? err.message : 'Failed to authenticate with FCM' });
  }

  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcmProjectId)}/messages:send`;
  let sentCount = 0;
  let failedCount = 0;
  const invalidTokenIds: string[] = [];

  // Send in bounded concurrent batches inside a single Edge Function invocation.
  for (let i = 0; i < activeTokens.length; i += SEND_CONCURRENCY) {
    const batch = activeTokens.slice(i, i + SEND_CONCURRENCY);
    await Promise.all(
      batch.map(async (row) => {
        try {
          const res = await fetch(fcmUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              message: {
                token: row.token,
                notification: { title, body: message },
                data: {
                  kind,
                  route,
                  store_id: String(row.store_id || ''),
                  notification_id: notificationId,
                },
                android: {
                  priority: 'HIGH',
                  notification: {
                    channel_id: 'baqalaty_pro_general',
                    tag: notificationId,
                    sound: 'default',
                    default_sound: true,
                    default_vibrate_timings: true,
                    notification_priority: 'PRIORITY_HIGH',
                    visibility: 'PUBLIC',
                  },
                },
              },
            }),
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          });
          if (res.ok) {
            sentCount += 1;
            return;
          }
          failedCount += 1;
          const errText = await res.text().catch(() => '');
          if (
            res.status === 404 ||
            errText.includes('UNREGISTERED') ||
            errText.includes('SENDER_ID_MISMATCH') ||
            (res.status === 400 && errText.includes('INVALID_ARGUMENT'))
          ) {
            invalidTokenIds.push(String(row.id));
          }
        } catch {
          failedCount += 1;
        }
      }),
    );
  }

  if (invalidTokenIds.length > 0) {
    await admin
      .from('device_push_tokens')
      .update({ is_active: false })
      .in('id', invalidTokenIds);
  }

  const finalStatus =
    sentCount === activeTokens.length
      ? 'sent'
      : sentCount > 0
      ? 'partial'
      : 'failed';

  await admin.from('notification_delivery_logs').insert({
    scope,
    target_store_id: targetStoreId,
    title,
    total_tokens: activeTokens.length,
    sent_count: sentCount,
    failed_count: failedCount,
    deactivated_count: invalidTokenIds.length,
    status: finalStatus,
    idempotency_key: providedId || null,
    created_by: userData.user.id,
  }).then(() => undefined, () => undefined);

  return json(200, {
    ok: sentCount > 0 || failedCount === 0,
    configured: true,
    sent: sentCount,
    failed: failedCount,
    deactivated: invalidTokenIds.length,
    status: finalStatus,
  });
});
