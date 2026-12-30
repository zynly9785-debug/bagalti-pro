import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { db } from '../db/sqlite-simulation.ts';
import { supabase } from '../supabaseClient.ts';
import type { StoreNotification } from '../types/index.ts';

export const DEFAULT_FCM_CHANNEL_ID = 'baqalaty_pro_general';
const LAST_FCM_TOKEN_STORAGE_KEY = 'baqalaty_last_fcm_token';
const MAX_SEEN_NOTIFICATIONS = 200;

interface LocalAlertNativePlugin {
  showNotification(options: {
    id: string;
    title: string;
    body: string;
    route?: string;
    kind?: string;
  }): Promise<{ shown: boolean; reason?: string; id?: number }>;
  getNotificationStatus(): Promise<{
    enabled: boolean;
    permissionGranted: boolean;
    channelImportance: number;
    channelEnabled: boolean;
    soundEnabled: boolean;
  }>;
  openNotificationSettings(): Promise<void>;
}

const LocalAlert = registerPlugin<LocalAlertNativePlugin>('LocalAlert');

const seenNotificationKeys = new Set<string>();

export function buildNotificationDedupKey(params: {
  id?: string | number | null;
  title?: string | null;
  body?: string | null;
}): string {
  const explicitId = params.id !== undefined && params.id !== null ? String(params.id).trim() : '';
  if (explicitId) return `id:${explicitId}`;
  return `msg:${String(params.title || '').trim()}|${String(params.body || '').trim()}`;
}

export function shouldShowNotificationOnce(key: string): boolean {
  if (!key || seenNotificationKeys.has(key)) return false;
  seenNotificationKeys.add(key);
  if (seenNotificationKeys.size > MAX_SEEN_NOTIFICATIONS) {
    const first = seenNotificationKeys.values().next().value;
    if (first) seenNotificationKeys.delete(first);
  }
  return true;
}

export function resetSeenNotificationsForTests(): void {
  seenNotificationKeys.clear();
}

function cacheLastPushToken(token: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_FCM_TOKEN_STORAGE_KEY, token);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function getCachedLastPushToken(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return normalizePushToken(localStorage.getItem(LAST_FCM_TOKEN_STORAGE_KEY));
  } catch {
    return null;
  }
}

export type PushDispatchResult = {
  ok: boolean;
  configured: boolean;
  sent: number;
  failed: number;
  deactivated: number;
  status?: string;
  message?: string;
};

export function normalizePushToken(rawToken: unknown): string | null {
  if (typeof rawToken !== 'string') return null;
  const trimmed = rawToken.trim();
  if (trimmed.length < 16 || trimmed.length > 4096) return null;
  return trimmed;
}

export function buildPushTokenRecord(params: {
  userId: string;
  storeId: string;
  token: string;
  platform?: 'android' | 'ios' | 'web';
  appVersion?: string;
}) {
  const validToken = normalizePushToken(params.token);
  if (!validToken) {
    throw new Error('رمز الإشعارات غير صالح.');
  }
  const platform =
    params.platform ||
    (Capacitor.getPlatform() === 'ios' ? 'ios' : Capacitor.isNativePlatform() ? 'android' : 'web');
  return {
    user_id: params.userId,
    store_id: params.storeId,
    platform,
    token: validToken,
    app_version: params.appVersion || '',
    is_active: true,
    last_seen_at: new Date().toISOString(),
  };
}

export function resolvePushDeepLinkScreen(data: Record<string, unknown> | undefined | null): string {
  const route = typeof data?.route === 'string' ? data.route.trim().toLowerCase() : '';
  if (route === 'subscription') return 'settings';
  if (route === 'dashboard') return 'dashboard';
  if (route === 'customers') return 'customers';
  return 'settings';
}

export async function registerDevicePushToken(params: {
  token: string;
  cloudStoreId?: string;
  appVersion?: string;
}): Promise<{ saved: boolean; reason?: string }> {
  const validToken = normalizePushToken(params.token);
  if (!validToken) return { saved: false, reason: 'invalid_token' };
  cacheLastPushToken(validToken);

  if (!supabase || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { saved: false, reason: 'offline_or_unconfigured' };
  }
  const prefs = db.getSharedPreferences();
  const storeId = params.cloudStoreId || prefs.cloud_store_id;
  if (!storeId) return { saved: false, reason: 'missing_store_id' };

  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return { saved: false, reason: 'unauthenticated' };

  const record = buildPushTokenRecord({
    userId,
    storeId,
    token: validToken,
    appVersion: params.appVersion,
  });

  const tokenSignature = `${userId}:${storeId}:${validToken.slice(-24)}:${params.appVersion || ''}`;
  const syncedAt = Number(prefs.push_token_synced_at || 0);
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  if (prefs.push_token_synced_hash === tokenSignature && syncedAt > 0 && Date.now() - syncedAt < SEVEN_DAYS_MS) {
    return { saved: true, reason: 'cached_unchanged' };
  }

  const { error } = await supabase
    .from('device_push_tokens')
    .upsert(record, { onConflict: 'user_id,token' });
  if (error) {
    return { saved: false, reason: error.message };
  }
  db.saveSharedPreferences({
    push_token_synced_hash: tokenSignature,
    push_token_synced_at: Date.now(),
  });
  return { saved: true };
}

export async function deactivateDevicePushToken(token: string): Promise<void> {
  const validToken = normalizePushToken(token);
  if (!validToken || !supabase) return;
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return;
  await supabase
    .from('device_push_tokens')
    .update({ is_active: false })
    .eq('user_id', userId)
    .eq('token', validToken);
}

/**
 * Triggers the server-side FCM HTTP v1 Edge Function.
 * Never throws on unconfigured FCM secrets so in-app store_notifications remain resilient.
 */
export async function dispatchExternalPushNotification(params: {
  scope: 'store' | 'all';
  storeId?: string | null;
  title: string;
  message: string;
  kind?: StoreNotification['kind'];
  route?: string;
  notificationId?: string | number | null;
}): Promise<PushDispatchResult> {
  if (!supabase || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return {
      ok: false,
      configured: false,
      sent: 0,
      failed: 0,
      deactivated: 0,
      message: 'لا يوجد اتصال بالإنترنت لإرسال إشعار FCM الخارجي.',
    };
  }
  try {
    const { data, error } = await supabase.functions.invoke('send-push-notification', {
      body: {
        scope: params.scope,
        store_id: params.scope === 'store' ? params.storeId || null : null,
        title: params.title.trim(),
        message: params.message.trim(),
        kind: params.kind || 'message',
        route: params.route || 'notifications',
        notification_id: params.notificationId ? String(params.notificationId) : undefined,
      },
    });
    if (error) {
      return {
        ok: false,
        configured: false,
        sent: 0,
        failed: 0,
        deactivated: 0,
        message: error.message || 'تعذر استدعاء خدمة الإشعارات الخارجية.',
      };
    }
    const payload = (data || {}) as Partial<PushDispatchResult>;
    return {
      ok: Boolean(payload.ok),
      configured: Boolean(payload.configured),
      sent: Number(payload.sent || 0),
      failed: Number(payload.failed || 0),
      deactivated: Number(payload.deactivated || 0),
      status: payload.status,
      message: payload.message,
    };
  } catch (err) {
    return {
      ok: false,
      configured: false,
      sent: 0,
      failed: 0,
      deactivated: 0,
      message: err instanceof Error ? err.message : 'تعذر إرسال الإشعار الخارجي.',
    };
  }
}

export async function getOsNotificationStatus(): Promise<{
  supported: boolean;
  enabled: boolean;
  channelEnabled: boolean;
  soundEnabled: boolean;
  channelImportance: number;
}> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') {
    return { supported: false, enabled: false, channelEnabled: false, soundEnabled: false, channelImportance: -1 };
  }
  try {
    const status = await LocalAlert.getNotificationStatus();
    return { supported: true, ...status };
  } catch {
    return { supported: false, enabled: false, channelEnabled: false, soundEnabled: false, channelImportance: -1 };
  }
}

export async function openOsNotificationSettings(): Promise<void> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
  await LocalAlert.openNotificationSettings();
}

export function getNativePushAvailability(): {
  supported: boolean;
  reason: string;
} {
  if (!Capacitor.isNativePlatform()) {
    return {
      supported: false,
      reason: 'إشعارات الخلفية الخارجية (FCM) تعمل على تطبيق Android المثبّت عند تفعيل google-services.json ومفاتيح الخادم.',
    };
  }
  const hasPlugin = Capacitor.isPluginAvailable('PushNotifications');
  if (!hasPlugin) {
    return {
      supported: false,
      reason: 'إضافة PushNotifications الأصلية وملف google-services.json غير مضافَين في هذه النسخة بعد؛ الإشعارات داخل التطبيق تعمل بشكل كامل.',
    };
  }
  return {
    supported: true,
    reason: 'البنية الأصلية لإشعارات FCM جاهزة.',
  };
}

export interface InitializeNativePushOptions {
  cloudStoreId?: string;
  localStoreId?: number;
  appVersion?: string;
  onNavigate?: (screen: string) => void;
  onNotificationReceived?: (payload: {
    title?: string;
    body?: string;
    data?: Record<string, unknown>;
  }) => void;
}

/**
 * Initializes Firebase Cloud Messaging (FCM) via @capacitor/push-notifications.
 * Displays a real Android tray notification with sound/vibration even while foregrounded,
 * deduplicates by notification_id, and re-registers cached tokens on login/store change.
 */
export async function initializeNativePushNotifications(
  options: InitializeNativePushOptions = {},
): Promise<() => void> {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('PushNotifications')) {
    return () => {};
  }

  let disposed = false;
  const handles: PluginListenerHandle[] = [];

  const cleanup = () => {
    disposed = true;
    while (handles.length > 0) {
      const handle = handles.pop();
      void handle?.remove().catch(() => undefined);
    }
  };

  try {
    let permissionStatus = await PushNotifications.checkPermissions();
    if (permissionStatus.receive === 'prompt' || permissionStatus.receive === 'prompt-with-rationale') {
      permissionStatus = await PushNotifications.requestPermissions();
    }
    if (permissionStatus.receive !== 'granted' || disposed) {
      return cleanup;
    }

    if (Capacitor.getPlatform() === 'android') {
      await PushNotifications.createChannel({
        id: DEFAULT_FCM_CHANNEL_ID,
        name: 'إشعارات بقالتي برو',
        description: 'رسائل وتنبيهات الإدارة والاشتراك والديون',
        importance: 4,
        visibility: 1,
        sound: 'default',
        vibration: true,
      }).catch(() => undefined);
    }

    if (disposed) return cleanup;

    // Immediately re-register cached token if user signed in after previous mount.
    const cachedToken = getCachedLastPushToken();
    if (cachedToken && options.cloudStoreId) {
      void registerDevicePushToken({
        token: cachedToken,
        cloudStoreId: options.cloudStoreId,
        appVersion: options.appVersion,
      }).catch(() => undefined);
    }

    const regHandle = await PushNotifications.addListener('registration', (token) => {
      if (disposed) return;
      void registerDevicePushToken({
        token: token.value,
        cloudStoreId: options.cloudStoreId,
        appVersion: options.appVersion,
      }).catch(() => undefined);
    });
    handles.push(regHandle);

    const regErrHandle = await PushNotifications.addListener('registrationError', () => {
      // Avoid crashing or leaking device details if FCM is not configured in a dev build.
    });
    handles.push(regErrHandle);

    const receivedHandle = await PushNotifications.addListener('pushNotificationReceived', (notification) => {
      if (disposed) return;
      const data =
        notification.data && typeof notification.data === 'object'
          ? (notification.data as Record<string, unknown>)
          : undefined;
      const dedupKey = buildNotificationDedupKey({
        id: (data?.notification_id as string | undefined) || notification.id,
        title: notification.title,
        body: notification.body,
      });
      if (shouldShowNotificationOnce(dedupKey)) {
        if (Capacitor.getPlatform() === 'android') {
          void LocalAlert.showNotification({
            id: dedupKey,
            title: notification.title || 'بقالتي برو',
            body: notification.body || '',
            route: typeof data?.route === 'string' ? data.route : 'notifications',
            kind: typeof data?.kind === 'string' ? data.kind : 'message',
          }).catch(() => undefined);
        }
        options.onNotificationReceived?.({
          title: notification.title,
          body: notification.body,
          data,
        });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('bagalati:notifications-changed', {
            detail: { storeId: options.localStoreId },
          }),
        );
      }
    });
    handles.push(receivedHandle);

    const actionHandle = await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
      if (disposed) return;
      const data =
        action.notification.data && typeof action.notification.data === 'object'
          ? (action.notification.data as Record<string, unknown>)
          : undefined;
      const dedupKey = buildNotificationDedupKey({
        id: (data?.notification_id as string | undefined) || action.notification.id,
        title: action.notification.title,
        body: action.notification.body,
      });
      shouldShowNotificationOnce(dedupKey);
      options.onNotificationReceived?.({
        title: action.notification.title,
        body: action.notification.body,
        data,
      });
      options.onNavigate?.(resolvePushDeepLinkScreen(data));
    });
    handles.push(actionHandle);

    if (disposed) {
      cleanup();
      return cleanup;
    }

    await PushNotifications.register();
    return cleanup;
  } catch {
    cleanup();
    return () => {};
  }
}
