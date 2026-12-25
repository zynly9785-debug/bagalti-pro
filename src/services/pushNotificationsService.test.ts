import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPushTokenRecord,
  DEFAULT_FCM_CHANNEL_ID,
  dispatchExternalPushNotification,
  getNativePushAvailability,
  initializeNativePushNotifications,
  normalizePushToken,
  resolvePushDeepLinkScreen,
} from './pushNotificationsService.ts';

test('normalizePushToken validates token length and trims whitespace', () => {
  assert.equal(normalizePushToken(''), null);
  assert.equal(normalizePushToken('short'), null);
  assert.equal(normalizePushToken('   fcm_valid_token_1234567890   '), 'fcm_valid_token_1234567890');
  assert.equal(normalizePushToken(null), null);
});

test('buildPushTokenRecord constructs strict active token payload without secrets', () => {
  const rec = buildPushTokenRecord({
    userId: 'user-uuid-1',
    storeId: 'store-uuid-1',
    token: 'fcm_device_token_abcdef1234567890',
    platform: 'android',
    appVersion: '1.4.7',
  });
  assert.equal(rec.user_id, 'user-uuid-1');
  assert.equal(rec.store_id, 'store-uuid-1');
  assert.equal(rec.platform, 'android');
  assert.equal(rec.is_active, true);
  assert.equal(rec.app_version, '1.4.7');
  assert.ok(Date.parse(rec.last_seen_at) > 0);
});

test('resolvePushDeepLinkScreen routes known notification targets safely', () => {
  assert.equal(resolvePushDeepLinkScreen({ route: 'subscription' }), 'settings');
  assert.equal(resolvePushDeepLinkScreen({ route: 'dashboard' }), 'dashboard');
  assert.equal(resolvePushDeepLinkScreen({ route: 'customers' }), 'customers');
  assert.equal(resolvePushDeepLinkScreen({ route: 'unknown' }), 'settings');
  assert.equal(resolvePushDeepLinkScreen(undefined), 'settings');
});

test('getNativePushAvailability, initializeNativePushNotifications, and dispatchExternalPushNotification degrade gracefully without native FCM/secrets', async () => {
  assert.equal(DEFAULT_FCM_CHANNEL_ID, 'baqalaty_pro_general');
  const dispose = await initializeNativePushNotifications({ localStoreId: 1 });
  assert.equal(typeof dispose, 'function');
  dispose();

  const availability = getNativePushAvailability();
  assert.equal(availability.supported, false);
  assert.ok(availability.reason.includes('FCM'));

  const result = await dispatchExternalPushNotification({
    scope: 'all',
    title: 'تحديث',
    message: 'رسالة تجريبية',
  });
  assert.equal(result.ok, false);
  assert.equal(result.configured, false);
  assert.equal(result.sent, 0);
});
