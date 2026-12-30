/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_OFFICIAL_DOWNLOAD_URL,
  UPDATE_CACHE_KEY,
  UPDATE_CACHE_TTL_MS,
  checkAppUpdate,
  isAllowedOfficialDownloadUrl,
  parseAndValidateUpdateConfig,
  readCachedUpdateState,
  type UpdateStorageAdapter,
} from './appUpdateService.ts';

function createMemoryStorage(): UpdateStorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    configVersion: 1,
    enabled: true,
    forceUpdate: true,
    latestVersionCode: 105,
    minimumVersionCode: 100,
    downloadUrl: DEFAULT_OFFICIAL_DOWNLOAD_URL,
    message: 'يتوفر تحديث جديد إلزامي.',
    releaseNotes: 'تحسينات مهمة.',
    ...overrides,
  };
}

function mockFetch(status: number, body: string): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  })) as unknown as typeof fetch;
}

test('URL validation accepts only official HTTPS domains and rejects untrusted/HTTP/credential URLs', () => {
  assert.equal(isAllowedOfficialDownloadUrl(DEFAULT_OFFICIAL_DOWNLOAD_URL), true);
  assert.equal(
    isAllowedOfficialDownloadUrl('https://github.com/zynly9785-debug/bagalti-pro/releases/download/v1.5.0/baqalaty.apk'),
    true,
  );
  assert.equal(isAllowedOfficialDownloadUrl('https://zynly9785-debug.github.io/bagalti-pro/'), true);

  // Reject unsafe or unrelated URLs
  assert.equal(isAllowedOfficialDownloadUrl('http://github.com/zynly9785-debug/bagalti-pro/releases/latest/download/baqalaty.apk'), false);
  assert.equal(isAllowedOfficialDownloadUrl('https://evil.example.com/baqalaty.apk'), false);
  assert.equal(isAllowedOfficialDownloadUrl('https://github.com/other-user/other-repo/releases/latest/download/app.apk'), false);
  assert.equal(isAllowedOfficialDownloadUrl('https://user:pass@github.com/zynly9785-debug/bagalti-pro/releases/latest/download/baqalaty.apk'), false);
  assert.equal(isAllowedOfficialDownloadUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedOfficialDownloadUrl(''), false);
});

test('Config validation rejects malformed, missing, untrusted, and contradictory configs', () => {
  assert.ok(parseAndValidateUpdateConfig(makeConfig()));
  assert.equal(parseAndValidateUpdateConfig(null), null);
  assert.equal(parseAndValidateUpdateConfig([]), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ configVersion: 2 })), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ enabled: 'yes' })), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ forceUpdate: 1 })), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ latestVersionCode: 0 })), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ minimumVersionCode: -5 })), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ minimumVersionCode: 106, latestVersionCode: 105 })), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ downloadUrl: 'https://evil.example.com/x.apk' })), null);
  assert.equal(parseAndValidateUpdateConfig(makeConfig({ downloadUrl: 'http://github.com/zynly9785-debug/bagalti-pro/releases/latest/download/baqalaty.apk' })), null);
});

test('Decision 1-5: allowed, optional, forced, disabled, and custom download URL', async () => {
  const storage = createMemoryStorage();

  // Current version equals latest -> allow
  const upToDate = await checkAppUpdate({
    getInstalledVersionCode: async () => 105,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig())),
    storage,
    isOnline: () => true,
  });
  assert.equal(upToDate.status, 'allow');

  // Below minimum with forceUpdate=true -> force
  const forced = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig({
      downloadUrl: 'https://github.com/zynly9785-debug/bagalti-pro/releases/download/v1.5.0/baqalaty.apk',
    }))),
    storage,
    isOnline: () => true,
  });
  assert.equal(forced.status, 'force');
  assert.equal(
    forced.config.downloadUrl,
    'https://github.com/zynly9785-debug/bagalti-pro/releases/download/v1.5.0/baqalaty.apk',
  );

  // Below minimum with forceUpdate=false -> optional (user keeps working)
  const optional = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig({ forceUpdate: false }))),
    storage,
    isOnline: () => true,
  });
  assert.equal(optional.status, 'optional');

  // Disabled system -> allow even if older version
  const disabled = await checkAppUpdate({
    getInstalledVersionCode: async () => 50,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig({ enabled: false, forceUpdate: true }))),
    storage,
    isOnline: () => true,
  });
  assert.equal(disabled.status, 'allow');
  assert.equal(disabled.reason, 'disabled');
});

test('Offline-First & Retry & Persisted Block: offline never breaks unblocked app, never clears confirmed block', async () => {
  const storage = createMemoryStorage();
  const t0 = 1_700_000_000_000;

  // 1) Offline with NO cache -> safe allow (never lock out merchant)
  const coldOffline = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    storage,
    isOnline: () => false,
    now: () => t0,
  });
  assert.equal(coldOffline.status, 'allow');

  // 2) Corrupt JSON or HTTP 500 with NO prior block -> safe allow
  const corrupt = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    fetchFn: mockFetch(200, '{broken json'),
    storage,
    isOnline: () => true,
    now: () => t0,
  });
  assert.equal(corrupt.status, 'allow');
  assert.equal(corrupt.reason, 'invalid_config');

  const timeoutErr = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    fetchFn: (async () => {
      throw new Error('network dropped');
    }) as unknown as typeof fetch,
    storage,
    isOnline: () => true,
    now: () => t0,
  });
  assert.equal(timeoutErr.status, 'allow');
  assert.equal(timeoutErr.reason, 'fetch_failed');

  // 3) Online check confirms version 98 IS blocked
  const blocked = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig({ minimumVersionCode: 100, forceUpdate: true }))),
    storage,
    isOnline: () => true,
    now: () => t0,
  });
  assert.equal(blocked.status, 'force');
  assert.equal(readCachedUpdateState(storage)?.blockedVersionCode, 98);

  // 4) User turns off internet & reopens app (even after cache TTL expires!) -> STILL blocked
  const offlineAfterBlock = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    storage,
    isOnline: () => false,
    now: () => t0 + UPDATE_CACHE_TTL_MS * 5,
  });
  assert.equal(offlineAfterBlock.status, 'force');
  assert.equal(offlineAfterBlock.source, 'persisted_block');

  // 5) User installs updated APK (version 105) even offline? Allowed once newer config OR online check passes;
  //    online check against same config clears persisted block cleanly
  const upgradedOnline = await checkAppUpdate({
    getInstalledVersionCode: async () => 105,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig({ minimumVersionCode: 100, forceUpdate: true }))),
    storage,
    isOnline: () => true,
    now: () => t0 + UPDATE_CACHE_TTL_MS * 6,
  });
  assert.equal(upgradedOnline.status, 'allow');
  assert.equal(readCachedUpdateState(storage)?.blockedVersionCode, null);

  // 6) Verify cache uses isolated key only (never touches SQLite or SharedPreferences)
  assert.ok(storage.data.has(UPDATE_CACHE_KEY));
  assert.equal(storage.data.size, 1);

  // 7) Remote retry turns forceUpdate off -> user is unblocked immediately
  await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig({ minimumVersionCode: 100, forceUpdate: true }))),
    storage,
    isOnline: () => true,
    now: () => t0 + 1000,
  });
  const unblockedOnRetry = await checkAppUpdate({
    getInstalledVersionCode: async () => 98,
    fetchFn: mockFetch(200, JSON.stringify(makeConfig({ minimumVersionCode: 100, forceUpdate: false }))),
    storage,
    isOnline: () => true,
    now: () => t0 + 2000,
  });
  assert.equal(unblockedOnRetry.status, 'optional');
  assert.equal(readCachedUpdateState(storage)?.blockedVersionCode, null);
});
