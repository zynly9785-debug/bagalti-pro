import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

test('send-push-notification hardened and paginated for 1,000+ devices', () => {
  const src = fs.readFileSync(path.join(root, 'supabase/functions/send-push-notification/index.ts'), 'utf8');
  assert.doesNotMatch(src, /from\('user_roles'\)/, 'Must not query non-existent user_roles table');
  assert.match(src, /from\('profiles'\)/, 'Must verify role via profiles table');
  assert.match(src, /platform_role !== 'platform_owner'/, 'Must enforce platform_owner role');
  assert.match(src, /SUPABASE_PUBLISHABLE_KEYS/, 'Must support modern publishable key map');
  assert.match(src, /SUPABASE_SECRET_KEYS/, 'Must support modern secret key map');
  assert.match(src, /cachedAccessToken/, 'Must cache Google OAuth2 access token');
  assert.match(src, /idempotency_key/, 'Must guard duplicate sends via idempotency_key');
  assert.match(src, /SEND_CONCURRENCY/, 'Must send with bounded concurrency');
  assert.match(src, /MAX_TOTAL_TOKENS/, 'Must paginate beyond 500 tokens');
  assert.match(src, /\.range\(offset, offset \+ MAX_TOKENS_PER_CALL - 1\)/, 'Must paginate token batches cleanly');
});

test('security hardening migration preserves Auth/subscriptions while closing P0 holes', () => {
  const sql = fs.readFileSync(
    path.join(root, 'supabase/migrations/20261228100000_security_hardening_and_subscription_guard.sql'),
    'utf8',
  );
  assert.match(sql, /revoke update on public\.profiles from authenticated, anon/i);
  assert.match(sql, /grant update \(phone, display_name, updated_at\) on public\.profiles to authenticated/i);
  assert.match(sql, /trg_guard_profile_role_change/i);
  assert.match(sql, /revoke update on public\.stores from authenticated, anon/i);
  assert.match(sql, /create or replace function public\.admin_update_store_subscription/i);
  assert.match(sql, /create or replace function public\.get_my_store_subscription_status/i);
  assert.match(sql, /revoke truncate, references, trigger on all tables in schema public from authenticated, anon/i);
  assert.match(sql, /'customer_credit_transaction'/);
});

test('Local-First architecture disables operational sync, DB backups & permanent Realtime', () => {
  const syncSrc = fs.readFileSync(path.join(root, 'src/services/syncService.ts'), 'utf8');
  assert.match(syncSrc, /export const OPERATIONAL_SYNC_DISABLED = true;/, 'Operational sync must be disabled');
  assert.match(syncSrc, /\.gt\('updated_at', lastCursor\)/, 'Legacy fallback must keep strict gt cursor');

  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  assert.doesNotMatch(appSrc, /startAutoSync\(/, 'App must not start 60s auto-sync');
  assert.match(appSrc, /verifyStoreSubscription\(/, 'App must check subscription via TTL cache');
  assert.match(appSrc, /googleDriveBackup\.triggerBackgroundSyncIfNeeded\(/, 'Google Drive backup must remain intact');

  const notifSrc = fs.readFileSync(path.join(root, 'src/services/notificationsService.ts'), 'utf8');
  assert.match(notifSrc, /NOTIFICATIONS_MIN_INTERVAL_MS = 5 \* 60_000/, 'Must enforce 5m notification cooldown');
  assert.match(notifSrc, /\.limit\(20\)/, 'Must cap delta notification query to 20 rows');
  assert.doesNotMatch(notifSrc, /\.channel\(/, 'Must not open permanent Realtime WebSocket channels');

  const ownerSrc = fs.readFileSync(path.join(root, 'src/components/simulator/screens/CloudOwnerScreen.tsx'), 'utf8');
  assert.match(ownerSrc, /STORES_PAGE_SIZE = 50/, 'Owner screen must paginate stores');
  assert.match(ownerSrc, /\.range\(from, to\)/, 'Owner screen must use range pagination');

  const appRules = fs.readFileSync(path.join(root, 'src/utils/appRules.ts'), 'utf8');
  assert.doesNotMatch(appRules, /storage\/v1\/object\/public\/APK/, 'Must not link APK from Supabase Storage');
});
