/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Capacitor, registerPlugin } from '@capacitor/core';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_DRIVE_ROOT_FOLDER = 'بقالتي برو';
export const GOOGLE_DRIVE_BACKUPS_FOLDER = 'النسخ الاحتياطية';

export interface NativeAlternateStoreFolder {
  storeKey: string;
  folderId: string;
}

export interface NativeDriveFolderIds {
  rootFolderId: string;
  backupsFolderId: string;
  storeFolderId: string;
  resolvedStoreKey?: string;
  duplicateFolderCount?: number;
  wasRecreated?: boolean;
  alternateStoreFolders?: NativeAlternateStoreFolder[];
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
  lastFileId?: string | null;
  lastFolderId?: string | null;
  lastFileName?: string | null;
  lastUploadAt?: string | null;
  lastRestoreAt?: string | null;
  lastHttpStatus?: number;
  lastFileCount?: number;
  lastPendingCount?: number;
  lastIntegrityResult?: string | null;
  lastWorkerSyncedSeq?: number;
  lastWorkerUploadedFileName?: string | null;
  needsInteractiveAuth: boolean;
}

export interface NativeDriveDiagnosticPatch {
  lastFileId?: string;
  lastFolderId?: string;
  lastFileName?: string;
  lastUploadAt?: string;
  lastRestoreAt?: string;
  lastIntegrityResult?: string;
  lastError?: string;
  lastFileCount?: number;
  lastPendingCount?: number;
}

export interface NativePickedBackupFile {
  fileName: string;
  sizeBytes: number;
  content: string;
  wasCompressed?: boolean;
  rawSizeBytes?: number;
  uri?: string;
}

export interface GoogleDriveBackupPluginInterface {
  getStatus(): Promise<NativeDriveConnectionStatus>;
  connect(options: { storeKey: string; switchAccount?: boolean }): Promise<NativeDriveConnectionStatus>;
  disconnect(): Promise<{ disconnected: boolean }>;
  ensureFolders(options: {
    rootName: string;
    backupsName: string;
    storeKey: string;
    preferredStoreFolderId?: string | null;
    alternateStoreKeys?: string[];
    forceRefresh?: boolean;
  }): Promise<NativeDriveFolderIds>;
  uploadSnapshotAtomic(options: {
    storeFolderId: string;
    fileName: string;
    content?: string;
    base64?: string;
    encoding?: 'utf8' | 'gzip';
    contentType?: string;
    sha256: string;
    appProperties?: Record<string, string>;
  }): Promise<NativeDriveFileInfo & { verified: boolean; verifiedSha256: string; compressed?: boolean }>;
  deleteFile?(options: { fileId: string }): Promise<{ deleted: boolean; fileId: string }>;
  listFiles(options: { storeFolderId: string }): Promise<{
    files: NativeDriveFileInfo[];
    totalCount?: number;
    folderValid?: boolean;
    nextPageChecked?: boolean;
  }>;
  downloadFile(options: { fileId: string }): Promise<{ content: string; sizeBytes: number; rawSizeBytes?: number; wasCompressed?: boolean; name: string }>;
  pickBackupFileFromDrive?(): Promise<NativePickedBackupFile>;
  stageAndScheduleBackgroundSync(options: {
    storeFolderId: string;
    fileName: string;
    content?: string;
    base64?: string;
    encoding?: 'utf8' | 'gzip';
    contentType?: string;
    sha256: string;
    syncedSeq?: number;
    pendingCount?: number;
    appProperties?: Record<string, string>;
  }): Promise<{ scheduled: boolean; workId: string }>;
  recordDiagnostic?(patch: NativeDriveDiagnosticPatch): Promise<NativeDriveConnectionStatus>;
}

const nativePlugin = registerPlugin<GoogleDriveBackupPluginInterface>('GoogleDriveBackup');

export function isNativeGoogleDriveAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function getGoogleDrivePlugin(): GoogleDriveBackupPluginInterface {
  return nativePlugin;
}

export const WEB_UNAVAILABLE_MESSAGE =
  'ربط Google Drive متاح داخل تطبيق أندرويد الرسمي فقط. في معاينة الويب يمكنك فحص الواجهة وحالة النسخ المحلية فقط.';
