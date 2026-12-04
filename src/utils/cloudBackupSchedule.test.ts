import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THREE_TIMES_DAILY_INTERVAL_MS,
  INACTIVE_PURGE_DAYS,
  buildDeletionWarningNotificationPayload,
  getCloudBackupIntervalMs,
  getInactivityDays,
  getNextCloudBackupAt,
  isCloudBackupDue,
  isDeletionWarningNotification,
  isStoreInactiveOneYear,
  stripDeletionWarningMarker,
} from './cloudBackupSchedule.ts';

test('3 times daily backup schedule runs every 8 hours', () => {
  assert.equal(getCloudBackupIntervalMs('three_times_daily'), THREE_TIMES_DAILY_INTERVAL_MS);
  assert.equal(THREE_TIMES_DAILY_INTERVAL_MS, 8 * 60 * 60 * 1000);
  assert.equal(getCloudBackupIntervalMs('manual'), null);
  assert.equal(getCloudBackupIntervalMs('shift_close'), null);

  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  assert.equal(isCloudBackupDue('three_times_daily', undefined, now), true);

  const sevenHoursAgo = new Date(now - 7 * 60 * 60 * 1000).toISOString();
  assert.equal(isCloudBackupDue('three_times_daily', sevenHoursAgo, now), false);

  const eightHoursAgo = new Date(now - 8 * 60 * 60 * 1000).toISOString();
  assert.equal(isCloudBackupDue('three_times_daily', eightHoursAgo, now), true);

  const nextIso = getNextCloudBackupAt('three_times_daily', sevenHoursAgo, now);
  assert.equal(nextIso, new Date(now + 60 * 60 * 1000).toISOString());
});

test('daily and weekly backup intervals enforce 24h and 7d checks', () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  const twentyHoursAgo = new Date(now - 20 * 60 * 60 * 1000).toISOString();
  const twentyFiveHoursAgo = new Date(now - 25 * 60 * 60 * 1000).toISOString();
  const sixDaysAgo = new Date(now - 6 * 24 * 60 * 60 * 1000).toISOString();
  const eightDaysAgo = new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString();

  assert.equal(isCloudBackupDue('daily', twentyHoursAgo, now), false);
  assert.equal(isCloudBackupDue('daily', twentyFiveHoursAgo, now), true);
  assert.equal(isCloudBackupDue('weekly', sixDaysAgo, now), false);
  assert.equal(isCloudBackupDue('weekly', eightDaysAgo, now), true);
});

test('1-year inactivity detection and deletion warning payload work accurately', () => {
  const now = Date.UTC(2026, 10, 30, 12, 0, 0);
  const days364 = new Date(now - 364 * 24 * 60 * 60 * 1000).toISOString();
  const days365 = new Date(now - INACTIVE_PURGE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const days400 = new Date(now - 400 * 24 * 60 * 60 * 1000).toISOString();

  assert.equal(getInactivityDays(days364, now), 364);
  assert.equal(isStoreInactiveOneYear(days364, now), false);
  assert.equal(isStoreInactiveOneYear(days365, now), true);
  assert.equal(getInactivityDays(days400, now), 400);
  assert.equal(isStoreInactiveOneYear(days400, now), true);

  const payload = buildDeletionWarningNotificationPayload({
    storeName: 'بقالة الخير',
    ownerName: 'أحمد صالح',
    inactiveDays: 380,
  });
  assert.equal(isDeletionWarningNotification(payload), true);
  assert.ok(payload.message.includes('380'));
  assert.ok(payload.message.includes('تجديد الاشتراك'));
  assert.equal(stripDeletionWarningMarker(payload.message).includes('[DELETION_WARNING_1Y]'), false);
});
