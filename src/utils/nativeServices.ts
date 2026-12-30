import { Capacitor } from '@capacitor/core';
import { NativeBiometric, AccessControl } from '@capgo/capacitor-native-biometric';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import JSZip from 'jszip';
import { db, type DatabaseState } from '../db/sqlite-simulation.ts';
import { createIntegrityBackupEnvelope } from '../services/backupIntegrity.ts';

const BIOMETRIC_SERVER = 'com.baqalatypro.pos.login';
export async function isBiometricReady(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  try { return (await NativeBiometric.isAvailable()).isAvailable; } catch { return false; }
}
export async function saveBiometricCredentials(phone: string, password: string): Promise<void> {
  const available = await NativeBiometric.isAvailable();
  if (!available.isAvailable) throw new Error('لا توجد بصمة/مصادقة حيوية مسجلة على هذا الهاتف.');
  // setCredentials shows the enrollment/authentication prompt itself. Do not call
  // verifyIdentity first: that caused two consecutive prompts on Android.
  await NativeBiometric.setCredentials({
    username: phone,
    password,
    server: BIOMETRIC_SERVER,
    accessControl: AccessControl.BIOMETRY_ANY,
    title: 'تفعيل الدخول ببصمة الهاتف',
    negativeButtonText: 'إلغاء',
    maxAttempts: 3,
  });
}
export async function loginWithBiometrics(): Promise<{ username: string; password: string }> {
  // The secure read performs one BiometricPrompt cryptographically bound to the key.
  return NativeBiometric.getSecureCredentials({
    server: BIOMETRIC_SERVER,
    title: 'الدخول إلى بقالتي برو',
    subtitle: 'استخدم بصمة الهاتف للدخول',
    negativeButtonText: 'استخدام كلمة المرور',
    maxAttempts: 3,
  });
}
export async function clearBiometricCredentials(): Promise<void> {
  if (Capacitor.isNativePlatform()) await NativeBiometric.deleteCredentials({ server: BIOMETRIC_SERVER }).catch(() => undefined);
}

function fileDateStamp() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}
export function buildSanitizedBackupSnapshot(): Record<string, unknown> {
  const snapshot = JSON.parse(JSON.stringify(db.getRawState())) as Record<string, unknown>;
  if (Array.isArray(snapshot.users)) {
    snapshot.users = snapshot.users.map((value) => {
      if (!value || typeof value !== 'object') return value;
      const { password: _password, pin_code: _pinCode, ...safeUser } = value as Record<string, unknown>;
      return safeUser;
    });
  }
  return snapshot;
}

export async function createLocalBackup(storeId: number): Promise<string> {
  const snapshot = buildSanitizedBackupSnapshot() as unknown as DatabaseState;
  const prefs = db.getSharedPreferences();
  const envelope = await createIntegrityBackupEnvelope({
    state: snapshot,
    store_id: storeId,
    user_id: prefs.user_id || storeId,
    device_id: prefs.sync_device_id || 'local-device',
  });
  const zip = new JSZip();
  zip.file(
    'grocery_pos_database.json',
    JSON.stringify({ ...envelope, version: envelope.schemaVersion, storeId }, null, 2),
  );
  const base64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const name = `بقالتي برو/نسخة_${fileDateStamp()}.zip`;
  if (Capacitor.isNativePlatform()) {
    await Filesystem.writeFile({ path: name, data: base64, directory: Directory.Documents, recursive: true });
    return `تم حفظ النسخة في مجلد مستندات التطبيق باسم ${name.split('/').pop()} (ملف ZIP غير مشفر؛ احفظه في مكان آمن)`;
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name.split('/').pop()!; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return `تم تنزيل النسخة الاحتياطية باسم ${name.split('/').pop()} (ملف ZIP غير مشفر؛ احفظه في مكان آمن)`;
}

export type OfflineShareOutcome = 'shared' | 'copied' | 'downloaded';

export function downloadTextFileOffline(filename: string, text: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') {
    return false;
  }
  const safeName = (filename || 'document').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60) || 'document';
  const blob = new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName.endsWith('.txt') ? safeName : `${safeName}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return true;
}

export async function copyTextOffline(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand copy
    }
  }
  if (typeof document !== 'undefined') {
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    try {
      const copied = document.execCommand('copy');
      document.body.removeChild(field);
      if (copied) return true;
    } catch {
      document.body.removeChild(field);
    }
  }
  return false;
}

export async function shareTextEverywhere(title: string, text: string): Promise<OfflineShareOutcome> {
  if (Capacitor.isNativePlatform()) {
    try {
      await Share.share({ title, text, dialogTitle: 'مشاركة عبر الجهاز (بدون إنترنت)' });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
    }
  }

  if (await copyTextOffline(text)) {
    return 'copied';
  }

  if (downloadTextFileOffline(`${title || 'مستند-بقالتي-برو'}.txt`, text)) {
    return 'downloaded';
  }

  throw new Error('تعذر النسخ أو حفظ الملف على هذا المتصفح');
}

export function formatShareOutcomeToast(outcome: OfflineShareOutcome, subject = 'المستند'): string {
  if (outcome === 'shared') {
    return `تمت مشاركة ${subject} عبر الجهاز بدون إنترنت.`;
  }
  if (outcome === 'downloaded') {
    return `تم حفظ ${subject} كملف نصي على الجهاز للمشاركة بدون إنترنت.`;
  }
  return `تم نسخ ${subject} للمشاركة الفورية بدون إنترنت.`;
}

export async function shareBackupEverywhere(storeId: number): Promise<void> {
  const snapshot = buildSanitizedBackupSnapshot();
  const zip = new JSZip();
  zip.file('grocery_pos_database.json', JSON.stringify({ app: 'بقالتي برو', version: 1, createdAt: new Date().toISOString(), storeId, credentialsExcluded: true, data: snapshot }, null, 2));
  const base64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  if (!Capacitor.isNativePlatform()) { await createLocalBackup(storeId); return; }
  const name = `بقالتي برو/نسخة_${fileDateStamp()}.zip`;
  const result = await Filesystem.writeFile({ path: name, data: base64, directory: Directory.Cache, recursive: true });
  await Share.share({ title: 'نسخة بقالتي برو الاحتياطية', text: `نسخة بيانات المتجر ${storeId}`, files: [result.uri], dialogTitle: 'إرسال النسخة الاحتياطية' });
}
