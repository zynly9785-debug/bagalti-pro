import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import JSZip from 'jszip';
import { db, type DatabaseOperationEvent, type DatabaseState } from '../db/sqlite-simulation.ts';
import {
  DAILY_BACKUP_FILE_PREFIX,
  DAILY_BACKUP_FOLDER,
  mergeBackupSnapshotsWithoutDuplicates,
  msUntilNextLocalMidnight,
  parseBackupJsonText,
  recomputeDailySummary,
  upsertDailyOperation,
  getDailyBackupFileName,
  getDailyBackupRelativePath,
  getLocalDateKey,
  type BackupSnapshotInput,
  type DailyBackupFilePayload,
  type DailyBackupSummary,
  type DailyOperationRecord,
} from '../utils/dailyBackupMerge.ts';

const WEB_ARCHIVE_DB = 'BaqalatyDailyBackupDB';
const WEB_ARCHIVE_STORE = 'daily_files';
const WEB_ARCHIVE_FALLBACK_KEY = 'baqalaty_daily_backups_v1';
const META_STORAGE_KEY = 'baqalaty_daily_backup_meta_v1';

export interface DailyBackupFileInfo {
  fileName: string;
  relativePath: string;
  date: string;
  updatedAt: string;
  operationsCount: number;
  summary: DailyBackupSummary;
  source: 'native' | 'web';
}

export interface DailyBackupStatus {
  folderName: string;
  todayDate: string;
  todayFileName: string;
  lastSyncedAt: string | null;
  lastOperationTitle: string | null;
  todayOperationsCount: number;
  todaySummary: DailyBackupSummary;
  files: DailyBackupFileInfo[];
  isNativeStorage: boolean;
}

export interface LocalRestoreSummary {
  filesRestored: number;
  datesCovered: string[];
  productsCount: number;
  customersCount: number;
  salesCount: number;
  paymentsCount: number;
  expensesCount: number;
  returnsCount: number;
  reportsCount: number;
}

const EMPTY_SUMMARY: DailyBackupSummary = {
  invoices_count: 0,
  invoices_total: 0,
  returns_count: 0,
  returns_total: 0,
  receipt_vouchers_count: 0,
  receipt_vouchers_total: 0,
  expense_vouchers_count: 0,
  expense_vouchers_total: 0,
  reports_count: 0,
};

let writeQueue: Promise<unknown> = Promise.resolve();
const statusListeners = new Set<(status: DailyBackupStatus) => void>();

let currentStatus: DailyBackupStatus = {
  folderName: DAILY_BACKUP_FOLDER,
  todayDate: getLocalDateKey(),
  todayFileName: getDailyBackupFileName(getLocalDateKey()),
  lastSyncedAt: null,
  lastOperationTitle: null,
  todayOperationsCount: 0,
  todaySummary: { ...EMPTY_SUMMARY },
  files: [],
  isNativeStorage: Capacitor.isNativePlatform(),
};

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => undefined);
  return run;
}

function notifyStatusListeners(): void {
  for (const listener of statusListeners) {
    try {
      listener(currentStatus);
    } catch {
      // Ignore UI subscriber errors
    }
  }
}

function loadMeta(): { lastDate?: string; lastSyncedAt?: string; lastOperationTitle?: string } {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(META_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as { lastDate?: string; lastSyncedAt?: string; lastOperationTitle?: string }) : {};
  } catch {
    return {};
  }
}

function saveMeta(meta: { lastDate?: string; lastSyncedAt?: string; lastOperationTitle?: string }): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // ignore storage quota errors
  }
}

function cloneSnapshot(state: DatabaseState): DatabaseState {
  try {
    const cleanUsers = (state.users || []).map((u) => ({ ...u, password: '' }));
    return JSON.parse(JSON.stringify({ ...state, users: cleanUsers })) as DatabaseState;
  } catch {
    return state;
  }
}

// --- Web IndexedDB / localStorage mirror ---
function openWebBackupDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(WEB_ARCHIVE_DB, 1);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(WEB_ARCHIVE_STORE)) {
          database.createObjectStore(WEB_ARCHIVE_STORE, { keyPath: 'fileName' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readLocalFallbackMap(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(WEB_ARCHIVE_FALLBACK_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeLocalFallbackMap(map: Record<string, string>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(WEB_ARCHIVE_FALLBACK_KEY, JSON.stringify(map));
  } catch {
    // Fallback if storage is full: keep only the newest 14 daily files in localStorage mirror
    try {
      const keys = Object.keys(map).sort().slice(-14);
      const trimmed: Record<string, string> = {};
      for (const k of keys) trimmed[k] = map[k];
      localStorage.setItem(WEB_ARCHIVE_FALLBACK_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore
    }
  }
}

async function readWebFile(fileName: string): Promise<string | null> {
  const idb = await openWebBackupDb();
  if (idb) {
    const found = await new Promise<string | null>((resolve) => {
      try {
        const tx = idb.transaction(WEB_ARCHIVE_STORE, 'readonly');
        const store = tx.objectStore(WEB_ARCHIVE_STORE);
        const req = store.get(fileName);
        req.onsuccess = () => {
          const val = req.result as { fileName: string; content: string } | undefined;
          resolve(val?.content ?? null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    idb.close();
    if (found !== null) return found;
  }
  const map = readLocalFallbackMap();
  return map[fileName] ?? null;
}

async function writeWebFile(fileName: string, content: string): Promise<void> {
  const idb = await openWebBackupDb();
  if (idb) {
    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(WEB_ARCHIVE_STORE, 'readwrite');
        const store = tx.objectStore(WEB_ARCHIVE_STORE);
        store.put({ fileName, content });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    idb.close();
    return;
  }
  const map = readLocalFallbackMap();
  map[fileName] = content;
  writeLocalFallbackMap(map);
}

async function listWebFiles(): Promise<Array<{ fileName: string; content: string }>> {
  const result = new Map<string, string>();
  const fallback = readLocalFallbackMap();
  for (const [k, v] of Object.entries(fallback)) {
    result.set(k, v);
  }
  const idb = await openWebBackupDb();
  if (idb) {
    const entries = await new Promise<Array<{ fileName: string; content: string }>>((resolve) => {
      try {
        const tx = idb.transaction(WEB_ARCHIVE_STORE, 'readonly');
        const store = tx.objectStore(WEB_ARCHIVE_STORE);
        const req = store.getAll();
        req.onsuccess = () => resolve((req.result as Array<{ fileName: string; content: string }>) || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    idb.close();
    for (const item of entries) {
      if (item?.fileName && item?.content) {
        result.set(item.fileName, item.content);
      }
    }
  }
  return Array.from(result.entries()).map(([fileName, content]) => ({ fileName, content }));
}

// --- Native Capacitor Filesystem (Documents/بقالتي برو/) ---
async function readNativeDailyFile(dateKey: string): Promise<string | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const res = await Filesystem.readFile({
      path: getDailyBackupRelativePath(dateKey),
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
    });
    return typeof res.data === 'string' ? res.data : null;
  } catch {
    return null;
  }
}

async function writeNativeDailyFile(dateKey: string, content: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await Filesystem.mkdir({
      path: DAILY_BACKUP_FOLDER,
      directory: Directory.Documents,
      recursive: true,
    }).catch(() => undefined);
    await Filesystem.writeFile({
      path: getDailyBackupRelativePath(dateKey),
      data: content,
      directory: Directory.Documents,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  } catch {
    // Fallback mirror in web DB still persists even if external Documents permission is restricted
  }
}

async function loadPayloadForDate(dateKey: string): Promise<DailyBackupFilePayload | null> {
  const fileName = getDailyBackupFileName(dateKey);
  const nativeRaw = await readNativeDailyFile(dateKey);
  const webRaw = nativeRaw ? null : await readWebFile(fileName);
  const raw = nativeRaw || webRaw;
  if (!raw) return null;
  try {
    const parsed = parseBackupJsonText(raw, fileName);
    if (parsed.dailyPayload) return parsed.dailyPayload;
  } catch {
    // ignore corrupt partial read
  }
  return null;
}

async function savePayloadForDate(payload: DailyBackupFilePayload): Promise<void> {
  const fileName = getDailyBackupFileName(payload.date);
  const serialized = JSON.stringify(payload, null, 2);
  await writeNativeDailyFile(payload.date, serialized);
  await writeWebFile(fileName, serialized);
}

function buildFreshDailyPayload(
  dateKey: string,
  storeId: number,
  source: DailyBackupFilePayload['rollover_source'],
  existing?: DailyBackupFilePayload | null,
): DailyBackupFilePayload {
  const nowIso = new Date().toISOString();
  const operations = existing?.daily_operations || [];
  return {
    app: 'بقالتي برو',
    schema_version: 2,
    date: dateKey,
    store_id: storeId,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    rollover_source: source,
    daily_operations: operations,
    daily_summary: recomputeDailySummary(operations),
    database_snapshot: cloneSnapshot(db.getRawState()),
  };
}

function updateCachedStatusFromPayload(payload: DailyBackupFilePayload, lastTitle?: string | null): void {
  const filesMap = new Map<string, DailyBackupFileInfo>(
    currentStatus.files.map((f) => [f.fileName, f]),
  );
  const fileName = getDailyBackupFileName(payload.date);
  filesMap.set(fileName, {
    fileName,
    relativePath: getDailyBackupRelativePath(payload.date),
    date: payload.date,
    updatedAt: payload.updated_at,
    operationsCount: payload.daily_operations.length,
    summary: payload.daily_summary,
    source: Capacitor.isNativePlatform() ? 'native' : 'web',
  });

  const sortedFiles = Array.from(filesMap.values()).sort((a, b) => b.date.localeCompare(a.date));
  const title = lastTitle !== undefined ? lastTitle : currentStatus.lastOperationTitle;

  currentStatus = {
    folderName: DAILY_BACKUP_FOLDER,
    todayDate: payload.date,
    todayFileName: fileName,
    lastSyncedAt: payload.updated_at,
    lastOperationTitle: title,
    todayOperationsCount: payload.daily_operations.length,
    todaySummary: payload.daily_summary,
    files: sortedFiles,
    isNativeStorage: Capacitor.isNativePlatform(),
  };

  saveMeta({
    lastDate: payload.date,
    lastSyncedAt: payload.updated_at,
    lastOperationTitle: title || undefined,
  });

  notifyStatusListeners();
}

/**
 * Ensures today's daily backup file (`بقالتي برو/بقالتي_برو_YYYY-MM-DD.json`) exists.
 * - At 12:00 midnight or startup on a new day: creates today's file and copies all user data once.
 * - If today's file already exists: does NOT duplicate files or operations.
 */
export async function ensureTodayDailyBackup(
  storeId: number,
  source: DailyBackupFilePayload['rollover_source'] = 'startup',
): Promise<DailyBackupFilePayload> {
  return enqueueWrite(async () => {
    const todayKey = getLocalDateKey();
    const existing = await loadPayloadForDate(todayKey);

    if (existing) {
      // File already exists for today — only refresh snapshot when explicitly requested manually
      if (source === 'manual') {
        const refreshed = buildFreshDailyPayload(todayKey, storeId, 'manual', existing);
        await savePayloadForDate(refreshed);
        updateCachedStatusFromPayload(refreshed, 'تحديث يدوي لنسخة اليوم (بدون تكرار)');
        await refreshDailyBackupFilesList();
        return refreshed;
      }
      updateCachedStatusFromPayload(existing);
      return existing;
    }

    // New day (midnight 12:00 or first launch today): create today's file with ALL current user data
    const fresh = buildFreshDailyPayload(todayKey, storeId, source, null);
    await savePayloadForDate(fresh);
    const label =
      source === 'midnight'
        ? 'إنشاء ملف اليوم الجديد تلقائياً (12:00 منتصف الليل)'
        : 'نسخ بيانات اليوم الجديد تلقائياً';
    updateCachedStatusFromPayload(fresh, label);
    await refreshDailyBackupFilesList();
    return fresh;
  });
}

/**
 * Automatically records any completed invoice, return, receipt voucher, expense voucher,
 * report, or store data update into today's canonical daily file with ZERO duplicates.
 */
export async function recordAutoDailyOperation(event: DatabaseOperationEvent): Promise<DailyBackupFilePayload> {
  return enqueueWrite(async () => {
    const todayKey = getLocalDateKey();
    const existing = await loadPayloadForDate(todayKey);
    const base = existing || buildFreshDailyPayload(todayKey, event.store_id, 'operation', null);

    const nowIso = new Date().toISOString();
    const incomingOp: DailyOperationRecord = {
      op_key: event.op_key,
      type: event.type,
      title: event.title,
      reference: event.reference,
      amount: event.amount,
      store_id: event.store_id,
      created_at: event.created_at || nowIso,
      updated_at: nowIso,
      payload: event.payload,
    };

    const nextOps = upsertDailyOperation(base.daily_operations, incomingOp);
    const nextPayload: DailyBackupFilePayload = {
      ...base,
      store_id: event.store_id || base.store_id,
      updated_at: nowIso,
      rollover_source: existing ? base.rollover_source : 'operation',
      daily_operations: nextOps,
      daily_summary: recomputeDailySummary(nextOps),
      database_snapshot: cloneSnapshot(db.getRawState()),
    };

    await savePayloadForDate(nextPayload);
    updateCachedStatusFromPayload(nextPayload, event.title);
    return nextPayload;
  });
}

/**
 * Manual backup trigger: updates today's canonical daily file without creating duplicates.
 */
export async function runManualDailyBackup(storeId: number): Promise<DailyBackupFilePayload> {
  return ensureTodayDailyBackup(storeId, 'manual');
}

async function readAllRawBackupTextsFromStorage(): Promise<Array<{ fileName: string; rawText: string; source: 'native' | 'web' }>> {
  const byFileName = new Map<string, { fileName: string; rawText: string; source: 'native' | 'web' }>();

  // 1. Web IndexedDB / localStorage mirror
  const webEntries = await listWebFiles();
  for (const entry of webEntries) {
    if (!entry.fileName || !entry.content) continue;
    byFileName.set(entry.fileName, {
      fileName: entry.fileName,
      rawText: entry.content,
      source: 'web',
    });
  }

  // 2. Native Android Documents/بقالتي برو/ (overrides web mirror if present)
  if (Capacitor.isNativePlatform()) {
    try {
      const dir = await Filesystem.readdir({
        path: DAILY_BACKUP_FOLDER,
        directory: Directory.Documents,
      });
      for (const item of dir.files) {
        const name = typeof item === 'string' ? item : item.name;
        if (!name) continue;
        if (name.toLowerCase().endsWith('.json')) {
          try {
            const read = await Filesystem.readFile({
              path: `${DAILY_BACKUP_FOLDER}/${name}`,
              directory: Directory.Documents,
              encoding: Encoding.UTF8,
            });
            if (typeof read.data === 'string' && read.data.trim()) {
              byFileName.set(name, { fileName: name, rawText: read.data, source: 'native' });
            }
          } catch {
            // Skip unreadable entry
          }
        } else if (name.toLowerCase().endsWith('.zip')) {
          try {
            const read = await Filesystem.readFile({
              path: `${DAILY_BACKUP_FOLDER}/${name}`,
              directory: Directory.Documents,
            });
            if (typeof read.data === 'string' && read.data.trim()) {
              const zip = await JSZip.loadAsync(read.data, { base64: true });
              const entry = zip.file('grocery_pos_database.json');
              if (entry) {
                const jsonText = await entry.async('text');
                byFileName.set(name, { fileName: name, rawText: jsonText, source: 'native' });
              }
            }
          } catch {
            // Skip unreadable zip
          }
        }
      }
    } catch {
      // Directory may not exist yet before first backup
    }
  }

  return Array.from(byFileName.values());
}

export async function refreshDailyBackupFilesList(): Promise<DailyBackupFileInfo[]> {
  const entries = await readAllRawBackupTextsFromStorage();
  const files: DailyBackupFileInfo[] = [];

  for (const entry of entries) {
    try {
      const parsed = parseBackupJsonText(entry.rawText, entry.fileName);
      const date = parsed.dailyPayload?.date || parsed.snapshot.date || entry.fileName.match(/(\d{4}-\d{2}-\d{2})/)?.[1] || '';
      const updatedAt = parsed.dailyPayload?.updated_at || parsed.snapshot.updatedAt || '';
      const ops = parsed.dailyPayload?.daily_operations || [];
      const summary = parsed.dailyPayload?.daily_summary || recomputeDailySummary(ops);
      files.push({
        fileName: entry.fileName,
        relativePath: `${DAILY_BACKUP_FOLDER}/${entry.fileName}`,
        date,
        updatedAt,
        operationsCount: ops.length,
        summary,
        source: entry.source,
      });
    } catch {
      // Ignore malformed file
    }
  }

  files.sort((a, b) => b.date.localeCompare(a.date) || b.fileName.localeCompare(a.fileName));
  const todayKey = getLocalDateKey();
  const todayInfo = files.find((f) => f.date === todayKey);
  const meta = loadMeta();

  currentStatus = {
    folderName: DAILY_BACKUP_FOLDER,
    todayDate: todayKey,
    todayFileName: getDailyBackupFileName(todayKey),
    lastSyncedAt: todayInfo?.updatedAt || meta.lastSyncedAt || null,
    lastOperationTitle: meta.lastOperationTitle || null,
    todayOperationsCount: todayInfo?.operationsCount || 0,
    todaySummary: todayInfo?.summary || { ...EMPTY_SUMMARY },
    files,
    isNativeStorage: Capacitor.isNativePlatform(),
  };
  notifyStatusListeners();
  return files;
}

export function getDailyBackupStatus(): DailyBackupStatus {
  return currentStatus;
}

export function subscribeDailyBackupStatus(listener: (status: DailyBackupStatus) => void): () => void {
  statusListeners.add(listener);
  listener(currentStatus);
  return () => {
    statusListeners.delete(listener);
  };
}

/**
 * Restores ALL locally backed-up daily files from `بقالتي برو` chronologically with ZERO duplicates,
 * recovering any deleted products/customers/invoices/vouchers/reports intact.
 */
export async function restoreAllLocalDailyBackups(activeStoreId?: number): Promise<LocalRestoreSummary> {
  const entries = await readAllRawBackupTextsFromStorage();
  if (entries.length === 0) {
    throw new Error(`لا توجد ملفات نسخ احتياطي محلي في مجلد «${DAILY_BACKUP_FOLDER}» حتى الآن.`);
  }

  const snapshots: BackupSnapshotInput[] = [];
  const datesSet = new Set<string>();

  for (const entry of entries) {
    try {
      const parsed = parseBackupJsonText(entry.rawText, entry.fileName);
      snapshots.push(parsed.snapshot);
      if (parsed.snapshot.date) {
        datesSet.add(parsed.snapshot.date);
      }
    } catch {
      // Skip invalid JSON file
    }
  }

  if (snapshots.length === 0) {
    throw new Error('تعذرت قراءة ملفات النسخ الاحتياطي المحلي.');
  }

  const mergedState = mergeBackupSnapshotsWithoutDuplicates(db.getRawState(), snapshots);
  db.restoreFromRawState(mergedState);

  const prefs = db.getSharedPreferences();
  const resolvedStoreId =
    activeStoreId ||
    prefs.store_id ||
    mergedState.users[0]?.id ||
    1;

  // Ensure current user preferences point to valid restored store if previously cleared
  if (!prefs.store_id && mergedState.users.length > 0) {
    const firstUser = mergedState.users.find((u) => u.id === resolvedStoreId) || mergedState.users[0];
    db.saveSharedPreferences({
      user_id: firstUser.id,
      store_id: firstUser.id,
      last_phone: firstUser.phone,
      username: firstUser.owner_name,
    });
  }

  // Refresh today's canonical backup snapshot quietly without duplicating any operation
  await ensureTodayDailyBackup(resolvedStoreId, 'manual');

  const storeFilter = <T extends { store_id?: number }>(list: T[] | undefined) =>
    (list || []).filter((item) => item.store_id === undefined || item.store_id === resolvedStoreId);

  return {
    filesRestored: snapshots.length,
    datesCovered: Array.from(datesSet).sort(),
    productsCount: storeFilter(mergedState.products).length,
    customersCount: storeFilter(mergedState.customers).length,
    salesCount: storeFilter(mergedState.sales).length,
    paymentsCount: storeFilter(mergedState.customer_payments).length,
    expensesCount: storeFilter(mergedState.expenses).length,
    returnsCount: storeFilter(mergedState.returns).length,
    reportsCount: storeFilter(mergedState.drawer_close_reports).length,
  };
}

/**
 * Restores one or multiple user-selected .json / .zip backup files cleanly with ZERO duplicates.
 */
export async function restoreFromSelectedBackupFiles(
  files: FileList | File[],
  activeStoreId?: number,
): Promise<LocalRestoreSummary> {
  const fileArray = Array.from(files);
  if (fileArray.length === 0) {
    throw new Error('لم يتم اختيار أي ملف للاسترجاع.');
  }

  const snapshots: BackupSnapshotInput[] = [];
  const datesSet = new Set<string>();

  for (const file of fileArray) {
    const lowerName = file.name.toLowerCase();
    let rawJsonText = '';
    if (lowerName.endsWith('.json')) {
      rawJsonText = await file.text();
    } else if (lowerName.endsWith('.zip')) {
      const zip = await JSZip.loadAsync(file);
      const entry =
        zip.file('grocery_pos_database.json') ||
        zip.file(/\.json$/i)[0];
      if (!entry) {
        throw new Error(`الملف ${file.name} لا يحتوي قاعدة بيانات صالحة.`);
      }
      rawJsonText = await entry.async('text');
    } else {
      continue;
    }

    const parsed = parseBackupJsonText(rawJsonText, file.name);
    snapshots.push(parsed.snapshot);
    if (parsed.snapshot.date) {
      datesSet.add(parsed.snapshot.date);
    }
  }

  if (snapshots.length === 0) {
    throw new Error('لم يتم العثور على بيانات صالحة داخل الملفات المحددة.');
  }

  const mergedState = mergeBackupSnapshotsWithoutDuplicates(db.getRawState(), snapshots);
  db.restoreFromRawState(mergedState);

  const prefs = db.getSharedPreferences();
  const resolvedStoreId =
    activeStoreId ||
    prefs.store_id ||
    mergedState.users[0]?.id ||
    1;

  if (!prefs.store_id && mergedState.users.length > 0) {
    const firstUser = mergedState.users.find((u) => u.id === resolvedStoreId) || mergedState.users[0];
    db.saveSharedPreferences({
      user_id: firstUser.id,
      store_id: firstUser.id,
      last_phone: firstUser.phone,
      username: firstUser.owner_name,
    });
  }

  await ensureTodayDailyBackup(resolvedStoreId, 'manual');

  const storeFilter = <T extends { store_id?: number }>(list: T[] | undefined) =>
    (list || []).filter((item) => item.store_id === undefined || item.store_id === resolvedStoreId);

  return {
    filesRestored: snapshots.length,
    datesCovered: Array.from(datesSet).sort(),
    productsCount: storeFilter(mergedState.products).length,
    customersCount: storeFilter(mergedState.customers).length,
    salesCount: storeFilter(mergedState.sales).length,
    paymentsCount: storeFilter(mergedState.customer_payments).length,
    expensesCount: storeFilter(mergedState.expenses).length,
    returnsCount: storeFilter(mergedState.returns).length,
    reportsCount: storeFilter(mergedState.drawer_close_reports).length,
  };
}

/**
 * Downloads a canonical daily backup file (`بقالتي_برو_YYYY-MM-DD.json`) in browser preview
 * without creating duplicate files in storage.
 */
export async function downloadDailyBackupJson(dateKey: string): Promise<string> {
  const fileName = getDailyBackupFileName(dateKey);
  const existing = await loadPayloadForDate(dateKey);
  const content = existing
    ? JSON.stringify(existing, null, 2)
    : JSON.stringify(buildFreshDailyPayload(dateKey, db.getSharedPreferences().store_id || 1, 'manual', null), null, 2);

  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return fileName;
}

/**
 * Starts the automatic midnight (12:00 AM) daily backup scheduler + real-time transaction listener.
 * Returns a clean stop/unsubscribe function.
 */
export function startMidnightBackupScheduler(getStoreId: () => number): () => void {
  let stopped = false;
  let midnightTimer: ReturnType<typeof setTimeout> | null = null;
  let capListener: { remove: () => Promise<void> } | null = null;
  let lastKnownDate = getLocalDateKey();

  const checkDayRollover = (source: DailyBackupFilePayload['rollover_source']) => {
    if (stopped) return;
    const storeId = getStoreId();
    if (!storeId) return;
    const todayKey = getLocalDateKey();
    if (todayKey !== lastKnownDate || currentStatus.todayDate !== todayKey || currentStatus.files.length === 0) {
      lastKnownDate = todayKey;
      void ensureTodayDailyBackup(storeId, source);
    }
  };

  const scheduleNextMidnight = () => {
    if (stopped) return;
    if (midnightTimer !== null) clearTimeout(midnightTimer);
    const delayMs = msUntilNextLocalMidnight(new Date());
    midnightTimer = setTimeout(() => {
      if (stopped) return;
      lastKnownDate = getLocalDateKey();
      const storeId = getStoreId();
      if (storeId) {
        void ensureTodayDailyBackup(storeId, 'midnight');
      }
      scheduleNextMidnight();
    }, delayMs);
  };

  // 1. Ensure today's daily file exists right away on startup
  const initialStoreId = getStoreId();
  if (initialStoreId) {
    void ensureTodayDailyBackup(initialStoreId, 'startup').then(() => refreshDailyBackupFilesList());
  }

  // 2. Listen to every completed transaction (invoices, returns, receipt/expense vouchers, reports, edits)
  const unsubscribeDb = db.subscribeOperations((event) => {
    if (stopped) return;
    lastKnownDate = getLocalDateKey();
    void recordAutoDailyOperation(event);
  });

  // 3. Midnight timer + periodic/resume rollover checks (handles sleeping past 12:00 midnight)
  scheduleNextMidnight();
  const intervalGuard = setInterval(() => checkDayRollover('midnight'), 60_000);

  const onVisibilityOrFocus = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    checkDayRollover('resume');
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onVisibilityOrFocus);
  }
  if (Capacitor.isNativePlatform()) {
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) checkDayRollover('resume');
    }).then((handle) => {
      capListener = handle;
    });
  }

  return () => {
    stopped = true;
    unsubscribeDb();
    if (midnightTimer !== null) clearTimeout(midnightTimer);
    clearInterval(intervalGuard);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', onVisibilityOrFocus);
    }
    if (capListener) {
      void capListener.remove();
    }
  };
}

export { DAILY_BACKUP_FILE_PREFIX, DAILY_BACKUP_FOLDER, getLocalDateKey, getDailyBackupFileName };
