/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

export const UPDATE_CONFIG_URL =
  'https://zynly9785-debug.github.io/bagalti-pro/update-config.json';

export const DEFAULT_OFFICIAL_DOWNLOAD_URL =
  'https://github.com/zynly9785-debug/bagalti-pro/releases/latest/download/baqalaty.apk';

export const UPDATE_CACHE_KEY = 'baqalaty_update_config_cache_v1';
export const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const UPDATE_RESUME_MIN_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const UPDATE_FETCH_TIMEOUT_MS = 6000;

const ALLOWED_REPO_PREFIX_GITHUB = '/zynly9785-debug/bagalti-pro/';
const ALLOWED_REPO_PREFIX_PAGES = '/bagalti-pro/';
const ALLOWED_ASSET_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

export interface AppUpdateConfig {
  configVersion: 1;
  enabled: boolean;
  forceUpdate: boolean;
  latestVersionCode: number;
  minimumVersionCode: number;
  downloadUrl: string;
  message: string;
  releaseNotes: string;
}

export interface CachedUpdateState {
  config: AppUpdateConfig;
  cachedAt: number;
  /** Version code confirmed blocked by a previously validated remote force-update config. */
  blockedVersionCode: number | null;
}

export type AppUpdateDecision =
  | {
      status: 'allow';
      reason:
        | 'disabled'
        | 'up_to_date'
        | 'web_skip'
        | 'offline_no_cache'
        | 'invalid_config'
        | 'fetch_failed';
      installedVersionCode: number | null;
      config?: AppUpdateConfig;
    }
  | {
      status: 'optional';
      installedVersionCode: number;
      config: AppUpdateConfig;
      source: 'remote' | 'cache';
    }
  | {
      status: 'force';
      installedVersionCode: number;
      config: AppUpdateConfig;
      source: 'remote' | 'cache' | 'persisted_block';
    };

export interface UpdateStorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface CheckAppUpdateDeps {
  getInstalledVersionCode?: () => Promise<number | null>;
  fetchFn?: typeof fetch;
  storage?: UpdateStorageAdapter | null;
  isOnline?: () => boolean;
  now?: () => number;
  configUrl?: string;
  timeoutMs?: number;
}

const DEFAULT_MESSAGE_AR =
  'يتوفر إصدار جديد من التطبيق يحتوي على تحسينات مهمة وإصلاحات لضمان استقرار التطبيق وتوافقه مع الخدمات الحديثة.';

export function isAllowedOfficialDownloadUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase();
  if (host === 'github.com') {
    return (
      parsed.pathname.startsWith(ALLOWED_REPO_PREFIX_GITHUB) &&
      parsed.pathname.includes('/releases/')
    );
  }
  if (host === 'zynly9785-debug.github.io') {
    return parsed.pathname.startsWith(ALLOWED_REPO_PREFIX_PAGES);
  }
  return ALLOWED_ASSET_HOSTS.has(host);
}

function isPositiveInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value > 0
  );
}

export function parseAndValidateUpdateConfig(raw: unknown): AppUpdateConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (obj.configVersion !== 1) return null;
  if (typeof obj.enabled !== 'boolean') return null;
  if (typeof obj.forceUpdate !== 'boolean') return null;
  if (!isPositiveInteger(obj.latestVersionCode)) return null;
  if (!isPositiveInteger(obj.minimumVersionCode)) return null;

  // Reject contradictory configurations where minimum exceeds latest
  if (obj.minimumVersionCode > obj.latestVersionCode) return null;

  if (typeof obj.downloadUrl !== 'string' || !isAllowedOfficialDownloadUrl(obj.downloadUrl)) {
    return null;
  }

  const message =
    typeof obj.message === 'string' && obj.message.trim().length > 0
      ? obj.message.trim().slice(0, 600)
      : DEFAULT_MESSAGE_AR;

  const releaseNotes =
    typeof obj.releaseNotes === 'string'
      ? obj.releaseNotes.trim().slice(0, 800)
      : '';

  return {
    configVersion: 1,
    enabled: obj.enabled,
    forceUpdate: obj.forceUpdate,
    latestVersionCode: obj.latestVersionCode,
    minimumVersionCode: obj.minimumVersionCode,
    downloadUrl: obj.downloadUrl.trim(),
    message,
    releaseNotes,
  };
}

function getDefaultStorage(): UpdateStorageAdapter | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function readCachedUpdateState(
  storage: UpdateStorageAdapter | null,
): CachedUpdateState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UPDATE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const config = parseAndValidateUpdateConfig(parsed.config);
    if (!config) return null;
    if (typeof parsed.cachedAt !== 'number' || !Number.isFinite(parsed.cachedAt) || parsed.cachedAt <= 0) {
      return null;
    }
    const blockedVersionCode = isPositiveInteger(parsed.blockedVersionCode)
      ? parsed.blockedVersionCode
      : null;
    return {
      config,
      cachedAt: parsed.cachedAt,
      blockedVersionCode,
    };
  } catch {
    return null;
  }
}

export function writeCachedUpdateState(
  storage: UpdateStorageAdapter | null,
  state: CachedUpdateState,
): void {
  if (!storage) return;
  try {
    storage.setItem(UPDATE_CACHE_KEY, JSON.stringify(state));
  } catch {
    // Non-fatal: never crash or block app if storage quota is full
  }
}

export function evaluateUpdatePolicy(params: {
  installedVersionCode: number | null;
  remoteConfig: AppUpdateConfig | null;
  cachedState: CachedUpdateState | null;
  nowMs: number;
  fetchErrorReason?: 'offline_no_cache' | 'invalid_config' | 'fetch_failed';
}): { decision: AppUpdateDecision; nextCache?: CachedUpdateState } {
  const { installedVersionCode, remoteConfig, cachedState, nowMs } = params;

  if (!isPositiveInteger(installedVersionCode)) {
    return {
      decision: {
        status: 'allow',
        reason: 'web_skip',
        installedVersionCode: null,
        config: remoteConfig || undefined,
      },
    };
  }

  // Case A: Fresh validated config received from GitHub Pages
  if (remoteConfig) {
    if (!remoteConfig.enabled) {
      return {
        decision: {
          status: 'allow',
          reason: 'disabled',
          installedVersionCode,
          config: remoteConfig,
        },
        nextCache: { config: remoteConfig, cachedAt: nowMs, blockedVersionCode: null },
      };
    }

    if (installedVersionCode >= remoteConfig.minimumVersionCode) {
      const hasOptionalUpdate = installedVersionCode < remoteConfig.latestVersionCode;
      return {
        decision: hasOptionalUpdate
          ? {
              status: 'optional',
              installedVersionCode,
              config: remoteConfig,
              source: 'remote',
            }
          : {
              status: 'allow',
              reason: 'up_to_date',
              installedVersionCode,
              config: remoteConfig,
            },
        nextCache: { config: remoteConfig, cachedAt: nowMs, blockedVersionCode: null },
      };
    }

    // installedVersionCode < remoteConfig.minimumVersionCode
    if (remoteConfig.forceUpdate) {
      return {
        decision: {
          status: 'force',
          installedVersionCode,
          config: remoteConfig,
          source: 'remote',
        },
        nextCache: {
          config: remoteConfig,
          cachedAt: nowMs,
          blockedVersionCode: installedVersionCode,
        },
      };
    }

    return {
      decision: {
        status: 'optional',
        installedVersionCode,
        config: remoteConfig,
        source: 'remote',
      },
      nextCache: { config: remoteConfig, cachedAt: nowMs, blockedVersionCode: null },
    };
  }

  // Case B: Could not fetch fresh valid config (offline / timeout / bad JSON)
  // Critical rule: Going offline MUST NOT lift a previously confirmed force-update block
  if (
    cachedState &&
    cachedState.config.enabled &&
    cachedState.config.forceUpdate &&
    cachedState.blockedVersionCode === installedVersionCode &&
    installedVersionCode < cachedState.config.minimumVersionCode
  ) {
    return {
      decision: {
        status: 'force',
        installedVersionCode,
        config: cachedState.config,
        source: 'persisted_block',
      },
    };
  }

  // Non-expired cache can still show optional update, or force if matching valid unexpired rule
  if (cachedState && nowMs - cachedState.cachedAt <= UPDATE_CACHE_TTL_MS) {
    const cfg = cachedState.config;
    if (!cfg.enabled) {
      return {
        decision: {
          status: 'allow',
          reason: 'disabled',
          installedVersionCode,
          config: cfg,
        },
      };
    }
    if (installedVersionCode < cfg.minimumVersionCode && cfg.forceUpdate) {
      return {
        decision: {
          status: 'force',
          installedVersionCode,
          config: cfg,
          source: 'cache',
        },
      };
    }
    if (installedVersionCode < cfg.latestVersionCode) {
      return {
        decision: {
          status: 'optional',
          installedVersionCode,
          config: cfg,
          source: 'cache',
        },
      };
    }
  }

  // Offline-first safe fallback: never lock out a merchant due to temporary network/host failure
  return {
    decision: {
      status: 'allow',
      reason: params.fetchErrorReason || 'fetch_failed',
      installedVersionCode,
    },
  };
}

export async function readInstalledAndroidVersionCode(): Promise<number | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const info = await CapApp.getInfo();
    const parsed = Number.parseInt(String(info.build || '').trim(), 10);
    return isPositiveInteger(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function checkAppUpdate(deps: CheckAppUpdateDeps = {}): Promise<AppUpdateDecision> {
  const getInstalled = deps.getInstalledVersionCode || readInstalledAndroidVersionCode;
  const fetchFn = deps.fetchFn || (typeof fetch !== 'undefined' ? fetch : undefined);
  const storage = deps.storage !== undefined ? deps.storage : getDefaultStorage();
  const isOnline =
    deps.isOnline ||
    (() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));
  const nowMs = (deps.now || Date.now)();
  const configUrl = deps.configUrl || UPDATE_CONFIG_URL;
  const timeoutMs = deps.timeoutMs ?? UPDATE_FETCH_TIMEOUT_MS;

  const installedVersionCode = await getInstalled();
  if (!isPositiveInteger(installedVersionCode)) {
    return {
      status: 'allow',
      reason: 'web_skip',
      installedVersionCode: null,
    };
  }

  const cachedState = readCachedUpdateState(storage);

  if (!isOnline() || !fetchFn) {
    return evaluateUpdatePolicy({
      installedVersionCode,
      remoteConfig: null,
      cachedState,
      nowMs,
      fetchErrorReason: 'offline_no_cache',
    }).decision;
  }

  let remoteConfig: AppUpdateConfig | null = null;
  let fetchErrorReason: 'invalid_config' | 'fetch_failed' | undefined;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), timeoutMs)
    : null;

  try {
    const sep = configUrl.includes('?') ? '&' : '?';
    const url = `${configUrl}${sep}t=${nowMs}`;
    if (!url.startsWith('https://')) {
      fetchErrorReason = 'invalid_config';
    } else {
      const response = await fetchFn(url, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!response.ok) {
        fetchErrorReason = 'fetch_failed';
      } else {
        const rawText = await response.text();
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawText);
        } catch {
          parsedJson = null;
        }
        const validated = parseAndValidateUpdateConfig(parsedJson);
        if (!validated) {
          fetchErrorReason = 'invalid_config';
        } else {
          remoteConfig = validated;
        }
      }
    }
  } catch {
    fetchErrorReason = 'fetch_failed';
  } finally {
    if (timer) clearTimeout(timer);
  }

  const result = evaluateUpdatePolicy({
    installedVersionCode,
    remoteConfig,
    cachedState,
    nowMs,
    fetchErrorReason,
  });

  if (result.nextCache) {
    writeCachedUpdateState(storage, result.nextCache);
  }

  return result.decision;
}
