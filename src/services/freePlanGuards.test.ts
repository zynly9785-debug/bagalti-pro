import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

test('send-push-notification hardened against role bugs and Free-Plan abuse', () => {
  const src = fs.readFileSync(path.join(root, 'supabase/functions/send-push-notification/index.ts'), 'utf8');
  assert.doesNotMatch(src, /from\('user_roles'\)/, 'Must not query non-existent user_roles table');
  assert.match(src, /from\('profiles'\)/, 'Must verify role via profiles table');
  assert.match(src, /platform_role !== 'platform_owner'/, 'Must enforce platform_owner role');
  assert.match(src, /SUPABASE_PUBLISHABLE_KEYS/, 'Must support modern publishable key map');
  assert.match(src, /SUPABASE_SECRET_KEYS/, 'Must support modern secret key map');
  assert.match(src, /cachedAccessToken/, 'Must cache Google OAuth2 access token');
  assert.match(src, /idempotency_key/, 'Must guard duplicate sends via idempotency_key');
  assert.match(src, /SEND_CONCURRENCY/, 'Must send with bounded concurrency');
  assert.match(src, /MAX_TOKENS_PER_CALL/, 'Must cap token query size');
});

test('security hardening migration preserves Auth/subscriptions while closing P0 holes', () => {
  const sql = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261228100000_security_hardening_and_subscription_guard.sql'),
    'utf8',
  );
  assert.match(sql, /revoke update \(platform_role\) on public\.profiles from authenticated/i);
  assert.match(sql, /trg_guard_profile_role_change/i);
  assert.match(sql, /revoke update \(\s*status,\s*subscription_end,\s*subscription_price,\s*suspension_reason/is);
  assert.match(sql, /create or replace function public\.admin_update_store_subscription/i);
  assert.match(sql, /create or replace function public\.get_my_store_subscription_status/i);
  assert.match(sql, /can_write/i);
  assert.match(sql, /active_packages/i);
  assert.match(sql, /revoke truncate, references, trigger on all tables in schema public from authenticated, anon/i);
  assert.match(sql, /revoke execute on function private\.is_platform_owner\(\) from public, anon/i);
  assert.match(sql, /'customer_credit_transaction'/);
  assert.match(sql, /idx_subscription_packages_name_active/i);
});

test('syncService and notificationsService eliminate wasteful polling & Cached Egress', () => {
  const syncSrc = fs.readFileSync(path.join(root, 'src/services/syncService.ts'), 'utf8');
  assert.match(syncSrc, /\.gt\('updated_at', lastCursor\)/, 'Must use strict gt cursor');
  assert.match(syncSrc, /localTs > lastCursor/, 'Must only upload strictly newer local rows');
  assert.doesNotMatch(syncSrc, /finally\s*\{\s*await syncCloudStoreNotifications/, 'Must not poll notifications on failed sync');

  const notifSrc = fs.readFileSync(path.join(root, 'src/services/notificationsService.ts'), 'utf8');
  assert.match(notifSrc, /NOTIFICATIONS_MIN_INTERVAL_MS/, 'Must throttle background notification fetches');
  assert.match(notifSrc, /\.limit\(50\)/, 'Must bound notification query size');
  assert.doesNotMatch(notifSrc, /table:\s*'subscription_packages'/, 'Must not subscribe unfiltered to subscription_packages');

  const appRules = fs.readFileSync(path.join(root, 'src/utils/appRules.ts'), 'utf8');
  assert.doesNotMatch(appRules, /storage\/v1\/object\/public\/APK/, 'Must not link APK from Supabase Storage');
});
