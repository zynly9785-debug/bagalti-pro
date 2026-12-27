import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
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
  const nowSec = Math.floor(Date.now() / 1000);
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
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const assertion = `${unsigned}.${base64UrlEncode(sig)}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`FCM OAuth token exchange failed (${tokenRes.status})`);
  }
  const tokenJson = await tokenRes.json() as { access_token?: string };
  if (!tokenJson.access_token) {
    throw new Error('FCM OAuth response missing access_token');
  }
  return tokenJson.access_token;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' });

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const authHeader = req.headers.get('Authorization') || '';

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return json(500, { error: 'Server Supabase configuration is missing' });
  }
  if (!authHeader.startsWith('Bearer ')) {
    return json(401, { error: 'Missing Authorization header' });
  }

  // Verify caller identity and platform_owner role.
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return json(401, { error: 'Invalid or expired session' });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey);
  const { data: roleRow } = await admin
    .from('user_roles')
    .select('role')
    .eq('user_id', userData.user.id)
    .eq('role', 'platform_owner')
    .maybeSingle();

  if (!roleRow) {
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
  const title = String(body.title || '').trim();
  const message = String(body.message || '').trim();
  const kind = body.kind === 'reminder' || body.kind === 'system' ? body.kind : 'message';
  const route = String(body.route || 'notifications').trim();
  const notificationId = String(body.notification_id || `${scope}-${targetStoreId || 'all'}-${Date.now()}`).trim().slice(0, 80);

  if (!title || !message) {
    return json(400, { error: 'title and message are required' });
  }
  if (scope === 'store' && !targetStoreId) {
    return json(400, { error: 'store_id is required when scope=store' });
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
      created_by: userData.user.id,
    }).then(() => undefined, () => undefined);

    return json(200, {
      ok: true,
      configured: false,
      sent: 0,
      failed: 0,
      deactivated: 0,
      message: 'FCM secrets (FCM_PROJECT_ID, FCM_CLIENT_EMAIL, FCM_PRIVATE_KEY) are not configured on this project yet.',
    });
  }

  let tokenQuery = admin
    .from('device_push_tokens')
    .select('id, token, store_id, platform')
    .eq('is_active', true);

  if (scope === 'store' && targetStoreId) {
    tokenQuery = tokenQuery.eq('store_id', targetStoreId);
  }

  const { data: tokenRows, error: tokensError } = await tokenQuery;
  if (tokensError) {
    return json(500, { error: 'Failed to load registered device tokens' });
  }

  const activeTokens = (tokenRows || []).filter((row) => typeof row.token === 'string' && row.token.trim().length > 10);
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
      created_by: userData.user.id,
    }).then(() => undefined, () => undefined);

    return json(200, {
      ok: true,
      configured: true,
      sent: 0,
      failed: 0,
      deactivated: 0,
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

  for (const row of activeTokens) {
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
    });

    if (res.ok) {
      sentCount += 1;
      continue;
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
  }

  if (invalidTokenIds.length > 0) {
    await admin
      .from('device_push_tokens')
      .update({ is_active: false })
      .in('id', invalidTokenIds);
  }

  const status = sentCount === activeTokens.length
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
    status,
    created_by: userData.user.id,
  }).then(() => undefined, () => undefined);

  return json(200, {
    ok: true,
    configured: true,
    totalTokens: activeTokens.length,
    sent: sentCount,
    failed: failedCount,
    deactivated: invalidTokenIds.length,
    status,
  });
});
