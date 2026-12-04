import type { SharedPreferences, StoreNotification } from '../types/index.ts';

export type CloudBackupFrequency = NonNullable<SharedPreferences['cloud_backup_frequency']>;

export const THREE_TIMES_DAILY_INTERVAL_MS = 8 * 60 * 60 * 1000; // 3 times every 24h
export const DAILY_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const WEEKLY_BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const INACTIVE_PURGE_DAYS = 365;
export const DELETION_WARNING_MARKER = '[DELETION_WARNING_1Y]';

export function getCloudBackupIntervalMs(frequency?: CloudBackupFrequency): number | null {
  switch (frequency) {
    case 'three_times_daily':
      return THREE_TIMES_DAILY_INTERVAL_MS;
    case 'daily':
      return DAILY_BACKUP_INTERVAL_MS;
    case 'weekly':
      return WEEKLY_BACKUP_INTERVAL_MS;
    default:
      return null;
  }
}

export function getCloudBackupFrequencyLabel(frequency?: CloudBackupFrequency): string {
  switch (frequency) {
    case 'three_times_daily':
      return '3 مرات في اليوم (كل 8 ساعات)';
    case 'daily':
      return 'يومياً تلقائياً (كل 24 ساعة)';
    case 'weekly':
      return 'أسبوعياً';
    case 'shift_close':
      return 'بعد كل إغلاق وردية';
    default:
      return 'متوقف (يدوي فقط)';
  }
}

export function isCloudBackupDue(
  frequency: CloudBackupFrequency | undefined,
  lastSnapshotAt: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  const intervalMs = getCloudBackupIntervalMs(frequency);
  if (!intervalMs) return false;
  if (!lastSnapshotAt) return true;
  const parsed = Date.parse(lastSnapshotAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed >= intervalMs;
}

export function getNextCloudBackupAt(
  frequency: CloudBackupFrequency | undefined,
  lastSnapshotAt: string | null | undefined,
  nowMs = Date.now(),
): string | null {
  const intervalMs = getCloudBackupIntervalMs(frequency);
  if (!intervalMs) return null;
  if (!lastSnapshotAt) return new Date(nowMs).toISOString();
  const parsed = Date.parse(lastSnapshotAt);
  if (!Number.isFinite(parsed)) return new Date(nowMs).toISOString();
  return new Date(Math.max(nowMs, parsed + intervalMs)).toISOString();
}

export function resolveEffectiveLastActiveMs(candidateDates: Array<string | number | null | undefined>): number | null {
  let maxMs: number | null = null;
  for (const val of candidateDates) {
    if (val === null || val === undefined || val === '') continue;
    const ms = typeof val === 'number' ? val : Date.parse(String(val));
    if (Number.isFinite(ms) && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs;
}

export function getInactivityDays(
  lastActive: string | number | null | undefined,
  nowMs = Date.now(),
): number {
  if (lastActive === null || lastActive === undefined || lastActive === '') return 0;
  const ms = typeof lastActive === 'number' ? lastActive : Date.parse(String(lastActive));
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.floor((nowMs - ms) / DAILY_BACKUP_INTERVAL_MS));
}

export function isStoreInactiveOneYear(
  lastActive: string | number | null | undefined,
  nowMs = Date.now(),
  thresholdDays = INACTIVE_PURGE_DAYS,
): boolean {
  return getInactivityDays(lastActive, nowMs) >= thresholdDays;
}

export function isDeletionWarningNotification(
  notification: Pick<StoreNotification, 'title' | 'message'>,
): boolean {
  const title = String(notification.title || '');
  const message = String(notification.message || '');
  return (
    message.includes(DELETION_WARNING_MARKER) ||
    title.includes('تنبيه حذف البيانات') ||
    (message.includes('سيتم حذف جميع بيانات') && message.includes('تجديد الاشتراك'))
  );
}

export function stripDeletionWarningMarker(message: string): string {
  return String(message || '').replace(DELETION_WARNING_MARKER, '').trim();
}

export function buildDeletionWarningNotificationPayload(params: {
  storeName: string;
  ownerName?: string;
  inactiveDays: number;
}): { title: string; message: string; kind: 'reminder'; sender: string } {
  const days = Math.max(INACTIVE_PURGE_DAYS, Math.floor(params.inactiveDays || INACTIVE_PURGE_DAYS));
  const greeting = params.ownerName?.trim() ? `مرحباً ${params.ownerName.trim()}، ` : 'مرحباً، ';
  return {
    title: 'تنبيه حذف البيانات لعدم الاستخدام (سنة)',
    message: `${greeting}نود تنبيهك بأن متجر "${params.storeName}" لم يستخدم تطبيق بقالتي برو منذ ${days} يوماً (أكثر من سنة)، وسيتم حذف جميع بياناته من الخادم السحابي (Supabase) بعد مراجعة مالك التطبيق. للحفاظ على بياناتك وعدم حذفها ومواصلة استخدام التطبيق، يرجى تجديد الاشتراك الآن من الزر أدناه. ${DELETION_WARNING_MARKER}`,
    kind: 'reminder',
    sender: 'إدارة بقالتي برو',
  };
}
