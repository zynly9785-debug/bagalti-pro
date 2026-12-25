/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Capacitor, registerPlugin } from '@capacitor/core';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_DRIVE_ROOT_FOLDER = 'بقالتي برو';
export const GOOGLE_DRIVE_BACKUPS_FOLDER = 'النسخ الاحتياطية';

export interface NativeDriveFolderIds {
  rootFolderId: string;
  backupsFolderId: string;
  storeFolderId: string;
}

export interface NativeDriveFileInfo {
  fileId: string;
  name: string;
  sizeBytes: number;
  modifiedTime: string;
  md5Checksum?: string;
  sha256Checksum?: string;
  description?: string;
  appProperties?: Record<string, string>;
}

export interface NativeDriveConnectionStatus {
  available: boolean;
  connected: boolean;
  email: string | null;
  storeKey: string | null;
  rootFolderId: string | null;
  backupsFolderId: string | null;
  storeFolderId: string | null;
  lastBackgroundSyncAt: string | null;
  lastBackgroundError: string | null;
  needsInteractiveAuth: boolean;
}

export interface GoogleDriveBackupPluginInterface {
  getStatus(): Promise<NativeDriveConnectionStatus>;
  connect(options: { storeKey: string; switchAccount?: boolean }): Promise<NativeDriveConnectionStatus>;
  disconnect(): Promise<{ disconnected: boolean }>;
  ensureFolders(options: {
    rootName: string;
    backupsName: string;
    storeKey: string;
  }): Promise<NativeDriveFolderIds>;
  uploadSnapshotAtomic(options: {
    storeFolderId: string;
    fileName: string;
    content: string;
    sha256: string;
    appProperties?: Record<string, string>;
  }): Promise<NativeDriveFileInfo & { verified: boolean; verifiedSha256: string }>;
  listFiles(options: { storeFolderId: string }): Promise<{ files: NativeDriveFileInfo[] }>;
  downloadFile(options: { fileId: string }): Promise<{ content: string; sizeBytes: number; name: string }>;
  stageAndScheduleBackgroundSync(options: {
    storeFolderId: string;
    fileName: string;
    content: string;
    sha256: string;
    appProperties?: Record<string, string>;
  }): Promise<{ scheduled: boolean; workId: string }>;
}

const nativePlugin = registerPlugin<GoogleDriveBackupPluginInterface>('GoogleDriveBackup');

export function isNativeGoogleDriveAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function getGoogleDrivePlugin(): GoogleDriveBackupPluginInterface {
  return nativePlugin;
}

export const WEB_UNAVAILABLE_MESSAGE =
  'ربط Google Drive الأصلي يعمل على تطبيق Android (مع OAuth الرسمي لـ com.baqalatypro.pos). في معاينة الويب يمكنك فحص الواجهة وحالة النسخ المحلية فقط.';
