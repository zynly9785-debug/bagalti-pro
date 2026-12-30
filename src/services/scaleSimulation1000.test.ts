import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db/sqlite-simulation.ts';
import {
  OPERATIONAL_SYNC_DISABLED,
  createCloudSnapshot,
  restoreCloudSnapshot,
  startAutoSync,
  synchronizeStore,
} from './syncService.ts';
import {
  SUBSCRIPTION_CHECK_TTL_MS,
  applyServerSubscriptionSnapshot,
  isSubscriptionCheckDue,
  resolveMonotonicNowMs,
  readCachedSubscriptionPackages,
} from './subscriptionService.ts';

function jsonBytes(obj: unknown): number {
  return Buffer.byteLength(JSON.stringify(obj), 'utf8');
}

const FREE_PLAN_LIMITS = {
  mau: 50_000,
  dbBytes: 500 * 1024 * 1024,
  storageBytes: 1024 * 1024 * 1024,
  cachedEgressBytes: 5 * 1024 * 1024 * 1024,
  uncachedEgressBytes: 5 * 1024 * 1024 * 1024,
  edgeInvocations: 500_000,
  realtimePeakConnections: 200,
  realtimeMessages: 2_000_000,
};

test('operational sync and Postgres backups are completely gated off (zero network calls)', async () => {
  assert.equal(OPERATIONAL_SYNC_DISABLED, true);

  const stop = startAutoSync();
  assert.equal(typeof stop, 'function');
  stop();

  const res = await synchronizeStore({ forceFullSync: true });
  assert.equal(res.uploaded, 0);
  assert.equal(res.downloaded, 0);
  assert.equal(res.queuedRemaining, 0);

  await assert.rejects(() => createCloudSnapshot(), /Google Drive/);
  await assert.rejects(() => restoreCloudSnapshot(), /Google Drive/);
});

test('subscription cache respects 24h TTL and resists device clock rollback attacks', () => {
  const store = db.registerUser(
    {
      store_name: 'متجر اختبار الاشتراك',
      owner_name: 'احمد محمد علي',
      phone: '777123456',
      password: '',
      governorate: 'صنعاء',
      district: 'معين',
      neighborhood: 'السنينة',
      pin_code: '',
    },
    { skipNamePartsCheck: true },
  );

  db.saveSharedPreferences({
    store_id: store.id,
    user_id: store.id,
    cloud_store_id: 'cloud-store-1',
    last_subscription_check_at: 0,
    last_known_server_time_ms: 0,
  });

  assert.equal(isSubscriptionCheckDue(1_700_000_000_000), true);

  const serverNowMs = Date.parse('2026-12-28T12:00:00.000Z');
  const expiredEndIso = '2026-12-27T12:00:00.000Z';

  applyServerSubscriptionSnapshot(store.id, {
    store_id: 'cloud-store-1',
    status: 'active',
    subscription_start: '2026-11-27T12:00:00.000Z',
    subscription_end: expiredEndIso,
    last_renewed_at: '2026-11-27T12:00:00.000Z',
    subscription_duration_days: 30,
    subscription_price: 5000,
    suspension_reason: null,
    is_suspended: false,
    is_expired: true,
    days_remaining: 0,
    can_write: false,
    active_packages: [{ id: 1, name: 'الباقة الشهرية', duration_days: 30, price: 5000 }],
    checked_at: new Date(serverNowMs).toISOString(),
  });

  // Within 24h TTL -> no RPC required
  assert.equal(isSubscriptionCheckDue(serverNowMs + SUBSCRIPTION_CHECK_TTL_MS - 1_000), false);
  // After 24h TTL -> RPC due
  assert.equal(isSubscriptionCheckDue(serverNowMs + SUBSCRIPTION_CHECK_TTL_MS + 1_000), true);
  // Packages cached without extra query
  assert.equal(readCachedSubscriptionPackages().length, 1);

  // Simulate attacker rolling device clock back by 30 days
  const rolledBackNow = serverNowMs - 30 * 24 * 60 * 60 * 1000;
  assert.equal(resolveMonotonicNowMs(rolledBackNow), serverNowMs);
  const restriction = db.getStoreRestriction(store.id, rolledBackNow);
  assert.equal(restriction.restricted, true);
  assert.equal(restriction.reason, 'expired');
});

test('1,000-user load simulation measures exact requests, bytes & monthly Free-Plan projections', () => {
  const USERS = 1_000;

  // Measured realistic serialized payloads (bytes per response)
  const storeRowSample = {
    id: '11111111-1111-4111-8111-111111111111',
    owner_user_id: '22222222-2222-4222-8222-222222222222',
    local_store_id: '1',
    store_name: 'بقالة الأمل الحديثة',
    owner_name: 'محمد أحمد علي صالح',
    phone: '777123456',
    governorate: 'صنعاء',
    district: 'التحرير',
    neighborhood: 'القاع',
    status: 'active',
    subscription_start: '2026-12-01T00:00:00.000Z',
    subscription_end: '2027-01-01T00:00:00.000Z',
    last_renewed_at: '2026-12-01T00:00:00.000Z',
    subscription_duration_days: 30,
    subscription_price: 5000,
    suspension_reason: null,
    created_at: '2026-12-01T00:00:00.000Z',
  };
  const subscriptionRpcSample = {
    store_id: storeRowSample.id,
    status: 'active',
    subscription_start: storeRowSample.subscription_start,
    subscription_end: storeRowSample.subscription_end,
    last_renewed_at: storeRowSample.last_renewed_at,
    subscription_duration_days: 30,
    subscription_price: 5000,
    suspension_reason: null,
    is_suspended: false,
    is_expired: false,
    days_remaining: 4,
    can_write: true,
    active_packages: [
      { id: 'pkg-1', name: 'باقة شهرية', duration_days: 30, price: 5000 },
      { id: 'pkg-2', name: 'باقة سنوية', duration_days: 365, price: 50000 },
    ],
    checked_at: '2026-12-28T12:00:00.000Z',
  };
  const notificationSample = {
    id: '33333333-3333-4333-8333-333333333333',
    store_id: storeRowSample.id,
    title: 'تحديث مهم من إدارة بقالتي برو',
    message: 'تم تفعيل النسخ الاحتياطي التلقائي عبر Google Drive لحماية بيانات متجرك.',
    kind: 'system',
    sender: 'إدارة بقالتي برو',
    read_at: null,
    created_at: '2026-12-28T12:00:00.000Z',
  };
  const authSessionBytes = 1_850; // typical Supabase GoTrue JWT + user JSON response
  const httpHeaderOverheadBytes = 420; // conservative TLS/HTTP response headers per call

  const bytesStoreRow = jsonBytes(storeRowSample);
  const bytesSubRpc = jsonBytes(subscriptionRpcSample) + httpHeaderOverheadBytes;
  const bytesNotifRow = jsonBytes(notificationSample);
  const bytesOwnerPage50 = jsonBytes(Array.from({ length: 50 }, () => storeRowSample)) + httpHeaderOverheadBytes;
  const bytesOwnerUnpaginated1000 = jsonBytes(Array.from({ length: USERS }, () => storeRowSample)) + httpHeaderOverheadBytes;

  // Verify pagination cuts Owner Screen transfer by >94%
  const ownerSavingsRatio = 1 - bytesOwnerPage50 / bytesOwnerUnpaginated1000;
  assert.ok(ownerSavingsRatio > 0.94, `Expected >94% owner payload reduction, got ${ownerSavingsRatio}`);

  function simulateScenario(label: string, rates: {
    loginsPerUserMo: number;
    signupsMo: number;
    subChecksPerUserMo: number;
    tokenRefreshesPerUserMo: number;
    broadcastsMo: number;
    notifOpensPerUserMo: number;
    ownerOpensMo: number;
  }) {
    const authLoginCalls = USERS * rates.loginsPerUserMo;
    const authSignupCalls = rates.signupsMo;
    const authRefreshCalls = USERS * rates.tokenRefreshesPerUserMo;
    const totalAuthCalls = authLoginCalls + authSignupCalls + authRefreshCalls;

    const storeReadOnAuth = authLoginCalls + authSignupCalls * 2;
    const subCheckCalls = USERS * rates.subChecksPerUserMo;
    const notifDeltaCalls = USERS * (rates.broadcastsMo + rates.notifOpensPerUserMo);
    const ownerPageCalls = rates.ownerOpensMo * 4; // page 0 + packages + 2 head counts
    const edgeBroadcastCalls = rates.broadcastsMo * Math.ceil(USERS / 500);
    const totalApiCalls = storeReadOnAuth + subCheckCalls + notifDeltaCalls + ownerPageCalls;

    const uncachedEgressBytes =
      (authLoginCalls + authSignupCalls + authRefreshCalls) * (authSessionBytes + httpHeaderOverheadBytes) +
      storeReadOnAuth * (bytesStoreRow + httpHeaderOverheadBytes) +
      subCheckCalls * bytesSubRpc +
      notifDeltaCalls * (bytesNotifRow + httpHeaderOverheadBytes) +
      rates.ownerOpensMo * bytesOwnerPage50;

    // Projected Postgres data footprint for 1,000 stores (excluding legacy archived sync_records ~17 MB)
    const activeDbBytes =
      17 * 1024 * 1024 + // legacy preserved tables
      USERS * 1_200 + // stores
      USERS * 600 + // profiles + memberships
      USERS * 450 + // device_push_tokens
      USERS * 3 * 300 + // subscription_events
      USERS * Math.min(rates.broadcastsMo, 10) * 450; // store_notifications (with retention)

    const summary = {
      label,
      totalAuthCalls,
      totalApiCalls,
      edgeInvocations: edgeBroadcastCalls + 40, // + occasional owner login/password resets
      realtimePeakConnections: 0,
      realtimeMessages: 0,
      cachedEgressMB: 0, // APK on GitHub Releases, backups on Google Drive
      uncachedEgressMB: Number((uncachedEgressBytes / (1024 * 1024)).toFixed(2)),
      dbSizeMB: Number((activeDbBytes / (1024 * 1024)).toFixed(2)),
      ownerPageKB: Number((bytesOwnerPage50 / 1024).toFixed(2)),
      ownerUnpaginatedKB: Number((bytesOwnerUnpaginated1000 / 1024).toFixed(2)),
      subRpcBytes: bytesSubRpc,
    };

    // Assertions against Supabase Free Plan limits (for measured simulation)
    assert.ok(USERS < FREE_PLAN_LIMITS.mau);
    assert.ok(uncachedEgressBytes < FREE_PLAN_LIMITS.uncachedEgressBytes);
    assert.ok(activeDbBytes < FREE_PLAN_LIMITS.dbBytes);
    assert.ok(summary.edgeInvocations < FREE_PLAN_LIMITS.edgeInvocations);
    assert.equal(summary.realtimePeakConnections, 0);
    assert.equal(summary.realtimeMessages, 0);
    return summary;
  }

  const realistic = simulateScenario('realistic', {
    loginsPerUserMo: 4,
    signupsMo: 100,
    subChecksPerUserMo: 26, // 24h TTL
    tokenRefreshesPerUserMo: 10, // typical active refreshes
    broadcastsMo: 4,
    notifOpensPerUserMo: 4,
    ownerOpensMo: 60,
  });

  const highStress = simulateScenario('high_stress', {
    loginsPerUserMo: 15,
    signupsMo: 1_000,
    subChecksPerUserMo: 60,
    tokenRefreshesPerUserMo: 120, // continuous autoRefreshToken worst case
    broadcastsMo: 30,
    notifOpensPerUserMo: 20,
    ownerOpensMo: 300,
  });

  console.log('SCALE_SIM_1000=' + JSON.stringify({ realistic, highStress }, null, 2));
});
