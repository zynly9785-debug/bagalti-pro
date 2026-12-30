/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Local-only store-isolated persistence for Smart Voice Ledger
 * (recordings metadata, drafts, audit log, settings) + atomic approval bridge
 * reusing Baqalaty Pro's existing accounting services.
 *
 * Note: Stored separately from DatabaseState/ALL_BACKUP_COLLECTIONS so existing
 * Google Drive backup format, Supabase, and Firebase remain 100% untouched.
 * Audio blobs live on device internal filesystem (Android) or IndexedDB (web),
 * NEVER inside SQLite BLOB columns.
 */

import { db } from '../db/sqlite-simulation.ts';
import { roundMoney } from '../utils/accountingEngine.ts';
import {
  buildVoiceIdempotencyKey,
  calculateVoiceDraftTotals,
  validateVoiceDraft,
} from '../utils/voiceAccountingMath.ts';
import { extractVoiceDraftsFromTranscript } from './voiceYemeniParser.ts';
import {
  recordUnknownTerms,
  syncStoreIndexIncremental,
} from './voiceStoreMemory.ts';
import {
  DEFAULT_VOICE_SETTINGS,
  type VoiceAuditLogEntry,
  type VoiceDraft,
  type VoiceLedgerSettings,
  type VoiceRecording,
  type VoiceRecordingCategory,
} from '../types/voiceLedger.ts';

const RECORDINGS_KEY_PREFIX = 'baqalaty_voice_recordings_v1_';
const DRAFTS_KEY_PREFIX = 'baqalaty_voice_drafts_v1_';
const AUDIT_KEY_PREFIX = 'baqalaty_voice_audit_v1_';
const SETTINGS_KEY_PREFIX = 'baqalaty_voice_settings_v1_';

const IDB_NAME = 'baqalaty_voice_audio_v1';
const IDB_STORE = 'audio_blobs';

const listeners = new Set<() => void>();
const memoryFallback = new Map<string, string>();
const approvalInFlight = new Set<string>();

function emitChange(): void {
  listeners.forEach((fn) => {
    try { fn(); } catch { /* ignore */ }
  });
}

export function subscribeVoiceLedger(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = typeof localStorage !== 'undefined'
      ? localStorage.getItem(key)
      : (memoryFallback.get(key) ?? null);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson<T>(key: string, value: T): void {
  const serialized = JSON.stringify(value);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(key, serialized);
  } else {
    memoryFallback.set(key, serialized);
  }
}

// --- Web IndexedDB Audio Blob Storage (never stored in SQLite/localStorage) ---
function openAudioDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(IDB_STORE)) {
          database.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveWebAudioBlob(recordingId: string, blob: Blob): Promise<boolean> {
  const idb = await openAudioDb();
  if (!idb) return false;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(blob, recordingId);
      tx.oncomplete = () => { idb.close(); resolve(true); };
      tx.onerror = () => { idb.close(); resolve(false); };
    } catch {
      idb.close();
      resolve(false);
    }
  });
}

export async function loadWebAudioBlob(recordingId: string): Promise<Blob | null> {
  const idb = await openAudioDb();
  if (!idb) return null;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(recordingId);
      req.onsuccess = () => { idb.close(); resolve((req.result as Blob) || null); };
      req.onerror = () => { idb.close(); resolve(null); };
    } catch {
      idb.close();
      resolve(null);
    }
  });
}

export async function deleteWebAudioBlob(recordingId: string): Promise<void> {
  const idb = await openAudioDb();
  if (!idb) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(recordingId);
      tx.oncomplete = () => { idb.close(); resolve(); };
      tx.onerror = () => { idb.close(); resolve(); };
    } catch {
      idb.close();
      resolve();
    }
  });
}

// --- Store-Scoped CRUD ---
export function getVoiceSettings(storeId: number): VoiceLedgerSettings {
  const saved = readJson<Partial<VoiceLedgerSettings>>(`${SETTINGS_KEY_PREFIX}${storeId}`, {});
  return {
    ...DEFAULT_VOICE_SETTINGS,
    ...saved,
    // Security/Accounting invariant: manual approval can NEVER be disabled!
    require_manual_approval: true,
  };
}

export function saveVoiceSettings(storeId: number, patch: Partial<VoiceLedgerSettings>): VoiceLedgerSettings {
  const current = getVoiceSettings(storeId);
  const next: VoiceLedgerSettings = {
    ...current,
    ...patch,
    require_manual_approval: true,
  };
  writeJson(`${SETTINGS_KEY_PREFIX}${storeId}`, next);
  emitChange();
  return next;
}

export function getVoiceRecordings(storeId: number): VoiceRecording[] {
  const list = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
  const drafts = getVoiceDrafts(storeId);
  return list
    .filter((r) => r.store_id === storeId)
    .map((r) => {
      const rd = drafts.filter((d) => d.recording_id === r.id);
      return {
        ...r,
        draft_count: rd.length,
        approved_count: rd.filter((d) => d.status === 'approved').length,
        pending_review_count: rd.filter((d) => d.status !== 'approved' && d.status !== 'cancelled').length,
      };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function getVoiceRecordingById(storeId: number, recordingId: string): VoiceRecording | null {
  return getVoiceRecordings(storeId).find((r) => r.id === recordingId) ?? null;
}

export function getVoiceDrafts(storeId: number, recordingId?: string): VoiceDraft[] {
  const list = readJson<VoiceDraft[]>(`${DRAFTS_KEY_PREFIX}${storeId}`, []);
  return list
    .filter((d) => d.store_id === storeId && (!recordingId || d.recording_id === recordingId))
    .sort((a, b) => a.segment_index - b.segment_index || a.created_at.localeCompare(b.created_at));
}

export function getVoiceDraftById(storeId: number, draftId: string): VoiceDraft | null {
  return getVoiceDrafts(storeId).find((d) => d.id === draftId) ?? null;
}

export function getVoiceAuditLog(storeId: number, recordingId?: string, draftId?: string): VoiceAuditLogEntry[] {
  const list = readJson<VoiceAuditLogEntry[]>(`${AUDIT_KEY_PREFIX}${storeId}`, []);
  return list
    .filter((e) =>
      e.store_id === storeId &&
      (!recordingId || e.recording_id === recordingId) &&
      (!draftId || e.draft_id === draftId),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

function appendAudit(entry: Omit<VoiceAuditLogEntry, 'id' | 'created_at'>): void {
  const key = `${AUDIT_KEY_PREFIX}${entry.store_id}`;
  const list = readJson<VoiceAuditLogEntry[]>(key, []);
  const next: VoiceAuditLogEntry = {
    ...entry,
    id: `vaud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    created_at: new Date().toISOString(),
  };
  writeJson(key, [next, ...list].slice(0, 500));
}

function saveRecordingsList(storeId: number, list: VoiceRecording[]): void {
  writeJson(`${RECORDINGS_KEY_PREFIX}${storeId}`, list);
}

function saveDraftsList(storeId: number, list: VoiceDraft[]): void {
  writeJson(`${DRAFTS_KEY_PREFIX}${storeId}`, list);
}

export function buildAutoRecordingTitle(storeId: number, now = new Date()): string {
  const settings = getVoiceSettings(storeId);
  const existingCount = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []).length + 1;
  if (settings.naming_pattern === 'auto_sequence') {
    return `تسجيل صوتي #${existingCount}`;
  }
  const timeStr = now.toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit', hour12: true });
  const dateStr = now.toISOString().slice(0, 10);
  return `تسجيل ${dateStr} — ${timeStr}`;
}

export function upsertVoiceRecording(recording: VoiceRecording): VoiceRecording {
  const key = `${RECORDINGS_KEY_PREFIX}${recording.store_id}`;
  const list = readJson<VoiceRecording[]>(key, []);
  const idx = list.findIndex((r) => r.id === recording.id);
  const updated = { ...recording, updated_at: new Date().toISOString() };
  if (idx >= 0) {
    list[idx] = updated;
  } else {
    list.unshift(updated);
  }
  writeJson(key, list);
  emitChange();
  return updated;
}

export function updateVoiceRecordingCategory(
  storeId: number,
  recordingId: string,
  category: VoiceRecordingCategory,
): VoiceRecording | null {
  const current = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
  const idx = current.findIndex((r) => r.id === recordingId && r.store_id === storeId);
  if (idx < 0) return null;
  const oldCat = current[idx].category;
  const updated: VoiceRecording = { ...current[idx], category, updated_at: new Date().toISOString() };
  current[idx] = updated;
  saveRecordingsList(storeId, current);
  appendAudit({
    store_id: storeId,
    recording_id: recordingId,
    draft_id: null,
    action: 'status_change',
    field: 'category',
    old_value: oldCat,
    new_value: category,
  });
  emitChange();
  return updated;
}

export function saveEditedTranscript(
  storeId: number,
  recordingId: string,
  editedText: string,
): VoiceRecording | null {
  const current = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
  const idx = current.findIndex((r) => r.id === recordingId && r.store_id === storeId);
  if (idx < 0) return null;
  const prev = current[idx].edited_transcript || current[idx].original_transcript;
  const settings = getVoiceSettings(storeId);
  const updated: VoiceRecording = {
    ...current[idx],
    // Preserve original transcript always when setting is enabled (default true)
    original_transcript: settings.keep_original_transcript ? current[idx].original_transcript : editedText,
    edited_transcript: editedText,
    transcription_status: editedText.trim() ? 'completed' : current[idx].transcription_status,
    transcript_error: null,
    updated_at: new Date().toISOString(),
  };
  current[idx] = updated;
  saveRecordingsList(storeId, current);
  if (prev !== editedText) {
    appendAudit({
      store_id: storeId,
      recording_id: recordingId,
      draft_id: null,
      action: 'transcript_edit',
      field: 'edited_transcript',
      old_value: prev.slice(0, 200),
      new_value: editedText.slice(0, 200),
    });
  }
  emitChange();
  return updated;
}

/**
 * Deletes ONLY the audio recording metadata/blob and unapproved drafts.
 * NEVER deletes or reverses already-approved accounting records!
 */
export async function deleteVoiceRecording(storeId: number, recordingId: string): Promise<{
  deletedAudio: boolean;
  keptApprovedDrafts: number;
}> {
  const currentRecs = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
  const target = currentRecs.find((r) => r.id === recordingId && r.store_id === storeId);
  if (!target) return { deletedAudio: false, keptApprovedDrafts: 0 };

  const currentDrafts = readJson<VoiceDraft[]>(`${DRAFTS_KEY_PREFIX}${storeId}`, []);
  const approvedDrafts = currentDrafts.filter((d) => d.recording_id === recordingId && d.status === 'approved');
  // Keep approved draft rows for accounting audit trail; remove unapproved ones
  const nextDrafts = currentDrafts.filter((d) => d.recording_id !== recordingId || d.status === 'approved');
  saveDraftsList(storeId, nextDrafts);

  saveRecordingsList(
    storeId,
    currentRecs.filter((r) => r.id !== recordingId),
  );
  await deleteWebAudioBlob(recordingId);
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform() && target.file_path) {
      const { getNativeVoicePlugin } = await import('./voiceAiEngine.ts');
      await getNativeVoicePlugin().deleteAudioFile({ audioPath: target.file_path });
    }
  } catch { /* ignore native cleanup errors so metadata deletion succeeds cleanly */ }

  appendAudit({
    store_id: storeId,
    recording_id: recordingId,
    draft_id: null,
    action: 'delete_recording',
    field: 'recording',
    old_value: target.title,
    new_value: 'deleted',
  });
  emitChange();
  return { deletedAudio: true, keptApprovedDrafts: approvedDrafts.length };
}

/**
 * Extracts or re-analyzes drafts from a recording's transcript WITHOUT duplicating
 * already-approved drafts or losing audit history.
 */
export function runOfflineExtractionForRecording(
  storeId: number,
  recordingId: string,
  transcriptOverride?: string,
): VoiceDraft[] {
  const recs = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
  const recIdx = recs.findIndex((r) => r.id === recordingId && r.store_id === storeId);
  if (recIdx < 0) throw new Error('التسجيل غير موجود في هذا المتجر.');

  const rec = recs[recIdx];
  const textToAnalyze = (transcriptOverride ?? rec.edited_transcript ?? rec.original_transcript ?? '').trim();
  if (!textToAnalyze) {
    throw new Error('لا يوجد نص لتحليله. حوّل التسجيل إلى نص أو أدخل النص يدوياً أولاً.');
  }

  const allDrafts = readJson<VoiceDraft[]>(`${DRAFTS_KEY_PREFIX}${storeId}`, []);
  const otherDrafts = allDrafts.filter((d) => d.recording_id !== recordingId);
  const existingForRec = allDrafts.filter((d) => d.recording_id === recordingId);

  const prefs = db.getSharedPreferences();
  const settings = getVoiceSettings(storeId);
  const storeProducts = db.getProducts(storeId);
  const storeCustomers = db.getCustomers(storeId);

  // Incrementally sync store index & load isolated learning memory for THIS store only
  const { memory: storeMemory } = syncStoreIndexIncremental(storeId, storeProducts, storeCustomers);

  const extracted = extractVoiceDraftsFromTranscript({
    storeId,
    recordingId,
    transcript: textToAnalyze,
    products: storeProducts,
    customers: storeCustomers,
    date: rec.date,
    allowNegativeStock: Boolean(prefs.pos_allow_negative_stock),
    existingDrafts: existingForRec,
    extractMultiple: settings.extract_multiple_operations,
    storeMemory,
    regionHint: storeMemory.preferred_region,
  });

  // Record unknown terms detected in this analysis so merchant can teach them via «علّمني هذا المصطلح»
  const unknownItems: Array<{ term: string; snippet: string }> = [];
  for (const d of extracted) {
    if (d.status === 'approved') continue;
    for (const term of d.unknown_terms_detected || []) {
      unknownItems.push({ term, snippet: d.source_snippet });
    }
  }
  if (unknownItems.length > 0) {
    recordUnknownTerms(storeId, unknownItems);
  }

  // Preserve any approved drafts at segment indices beyond the new segment count
  const extractedIds = new Set(extracted.map((d) => d.id));
  const preservedApproved = existingForRec.filter(
    (d) => d.status === 'approved' && !extractedIds.has(d.id),
  );

  const mergedForRec = [...preservedApproved, ...extracted];
  saveDraftsList(storeId, [...otherDrafts, ...mergedForRec]);

  // Auto-set recording category if still uncategorized and all extracted ops share one type
  let nextCat = rec.category;
  if (nextCat === 'uncategorized' && extracted.length > 0) {
    const types = new Set(extracted.map((d) => d.operation_type));
    if (types.size === 1) {
      const only = extracted[0].operation_type;
      if (only === 'sale') nextCat = 'sales';
      else if (only === 'purchase') nextCat = 'purchases';
      else if (only === 'debt') nextCat = 'debts';
      else if (only === 'collection') nextCat = 'collections';
      else if (only === 'expense' || only === 'withdrawal') nextCat = 'expenses';
      else if (only === 'note') nextCat = 'notes';
    }
  }

  const nowIso = new Date().toISOString();
  const pendingCount = mergedForRec.filter((d) => d.status !== 'approved' && d.status !== 'cancelled').length;
  recs[recIdx] = {
    ...rec,
    category: nextCat,
    extraction_error: null,
    draft_count: mergedForRec.length,
    approved_count: mergedForRec.filter((d) => d.status === 'approved').length,
    pending_review_count: pendingCount,
    last_analyzed_at: nowIso,
    all_approved_at: pendingCount === 0 && mergedForRec.some((d) => d.status === 'approved') ? (rec.all_approved_at || nowIso) : null,
    updated_at: nowIso,
  };
  saveRecordingsList(storeId, recs);

  appendAudit({
    store_id: storeId,
    recording_id: recordingId,
    draft_id: null,
    action: 'reanalyze',
    field: 'drafts',
    old_value: String(existingForRec.length),
    new_value: String(mergedForRec.length),
  });
  emitChange();
  return mergedForRec;
}

/**
 * Updates ANY editable field(s) on a draft, recalculates exact totals via accounting math,
 * re-validates against live store inventory/customers, and logs every change in the audit trail.
 * NEVER touches inventory, sales, debts, or expenses!
 */
export function updateVoiceDraftFields(
  storeId: number,
  draftId: string,
  updates: Partial<VoiceDraft>,
): VoiceDraft {
  const allDrafts = readJson<VoiceDraft[]>(`${DRAFTS_KEY_PREFIX}${storeId}`, []);
  const idx = allDrafts.findIndex((d) => d.id === draftId && d.store_id === storeId);
  if (idx < 0) throw new Error('المسودة غير موجودة.');

  const prev = allDrafts[idx];
  if (prev.status === 'approved') {
    throw new Error('لا يمكن تعديل مسودة معتمدة بالفعل لحماية السجل المحاسبي.');
  }
  if (prev.status === 'cancelled') {
    throw new Error('لا يمكن تعديل مسودة ملغاة.');
  }

  const products = db.getProducts(storeId);
  const customers = db.getCustomers(storeId);

  const merged: VoiceDraft = {
    ...prev,
    ...updates,
    id: prev.id,
    store_id: prev.store_id,
    recording_id: prev.recording_id,
    idempotency_key: prev.idempotency_key,
    approved_at: null,
    approved_record_id: null,
    approved_record_type: null,
    updated_at: new Date().toISOString(),
    revision: prev.revision + 1,
  };

  // Keep matched names synchronized whenever IDs change
  if (updates.customer_id !== undefined) {
    const cust = updates.customer_id ? customers.find((c) => c.id === updates.customer_id && c.store_id === storeId) : undefined;
    merged.customer_name_matched = cust?.name || '';
  }
  if (updates.product_id !== undefined) {
    const prod = updates.product_id ? products.find((p) => p.id === updates.product_id && p.store_id === storeId) : undefined;
    merged.product_name_matched = prod?.name || '';
    if (prod && !merged.unit) merged.unit = prod.unit_type;
  }

  const totals = calculateVoiceDraftTotals(merged);
  merged.subtotal_amount = totals.subtotal_amount;
  merged.discount_amount = totals.discount_amount;
  merged.total_amount = totals.total_amount;
  merged.paid_amount = totals.paid_amount;
  merged.remaining_amount = totals.remaining_amount;

  const prefs = db.getSharedPreferences();
  const validation = validateVoiceDraft(merged, {
    products,
    customers,
    allowNegativeStock: Boolean(prefs.pos_allow_negative_stock),
    blockCreditOverLimit: prefs.customer_block_credit_over_limit !== false,
  });
  merged.validation_issues = validation.issues;
  merged.status = validation.computedStatus;

  // Record every changed field in audit trail
  const trackFields: Array<keyof VoiceDraft> = [
    'operation_type', 'customer_id', 'supplier_name', 'product_id', 'quantity',
    'unit', 'unit_price', 'cost_price', 'discount_amount', 'total_amount',
    'paid_amount', 'payment_method', 'category', 'description', 'date', 'notes',
  ];
  for (const field of trackFields) {
    const oldVal = JSON.stringify(prev[field] ?? '');
    const newVal = JSON.stringify(merged[field] ?? '');
    if (oldVal !== newVal) {
      appendAudit({
        store_id: storeId,
        recording_id: prev.recording_id,
        draft_id: prev.id,
        action: 'field_edit',
        field,
        old_value: oldVal.slice(0, 120),
        new_value: newVal.slice(0, 120),
      });
    }
  }

  allDrafts[idx] = merged;
  saveDraftsList(storeId, allDrafts);
  emitChange();
  return merged;
}

export function cancelVoiceDraft(storeId: number, draftId: string): VoiceDraft {
  const allDrafts = readJson<VoiceDraft[]>(`${DRAFTS_KEY_PREFIX}${storeId}`, []);
  const idx = allDrafts.findIndex((d) => d.id === draftId && d.store_id === storeId);
  if (idx < 0) throw new Error('المسودة غير موجودة.');
  if (allDrafts[idx].status === 'approved') {
    throw new Error('لا يمكن إلغاء مسودة معتمدة بالفعل؛ استخدم نظام المرتجعات أو التعديل المحاسبي.');
  }
  const updated: VoiceDraft = {
    ...allDrafts[idx],
    status: 'cancelled',
    validation_issues: [],
    updated_at: new Date().toISOString(),
  };
  allDrafts[idx] = updated;
  saveDraftsList(storeId, allDrafts);
  appendAudit({
    store_id: storeId,
    recording_id: updated.recording_id,
    draft_id: updated.id,
    action: 'cancel',
    field: 'status',
    old_value: 'pending',
    new_value: 'cancelled',
  });
  emitChange();
  return updated;
}

export interface ApproveDraftResult {
  draft: VoiceDraft;
  recordType: NonNullable<VoiceDraft['approved_record_type']>;
  recordId: string | number;
  messageAr: string;
}

/**
 * Atomically approves a single VoiceDraft through Baqalaty Pro's EXISTING accounting services!
 *
 * Guarantees:
 * - Zero duplicate approvals (in-flight lock + draft status check + idempotency_key lookup).
 * - Full re-validation against live inventory & customer credit limits right before commit.
 * - Uses db.runCriticalWrite so failed persistence leaves draft unapproved cleanly.
 * - Never records a purchase as an operating expense (avoids double-deducting profit against COGS).
 */
export async function approveVoiceDraftAtomically(
  storeId: number,
  draftId: string,
): Promise<ApproveDraftResult> {
  const lockKey = `${storeId}:${draftId}`;
  if (approvalInFlight.has(lockKey)) {
    throw new Error('عملية الاعتماد قيد التنفيذ بالفعل، انتظر لحظة.');
  }

  approvalInFlight.add(lockKey);
  try {
    const allDrafts = readJson<VoiceDraft[]>(`${DRAFTS_KEY_PREFIX}${storeId}`, []);
    const idx = allDrafts.findIndex((d) => d.id === draftId && d.store_id === storeId);
    if (idx < 0) throw new Error('المسودة غير موجودة.');

    const draft = allDrafts[idx];
    if (draft.status === 'approved' && draft.approved_record_id !== null && draft.approved_record_type) {
      throw new Error('تم اعتماد هذه المسودة مسبقاً — تم منع التكرار.');
    }
    if (draft.status === 'cancelled') {
      throw new Error('لا يمكن اعتماد مسودة ملغاة.');
    }

    const idemKey = draft.idempotency_key || buildVoiceIdempotencyKey(draft.id);
    const prefs = db.getSharedPreferences();
    const products = db.getProducts(storeId);
    const customers = db.getCustomers(storeId);

    const validation = validateVoiceDraft(draft, {
      products,
      customers,
      allowNegativeStock: Boolean(prefs.pos_allow_negative_stock),
      blockCreditOverLimit: prefs.customer_block_credit_over_limit !== false,
    });
    if (!validation.canApprove) {
      const firstErr = validation.issues.find((i) => i.severity === 'error')?.message_ar || 'البيانات غير مكتملة.';
      allDrafts[idx] = {
        ...draft,
        ...validation.totals,
        validation_issues: validation.issues,
        status: validation.computedStatus,
        updated_at: new Date().toISOString(),
      };
      saveDraftsList(storeId, allDrafts);
      emitChange();
      throw new Error(firstErr);
    }

    const totals = validation.totals;
    let recordType: NonNullable<VoiceDraft['approved_record_type']>;
    let recordId: string | number;
    let messageAr: string;

    if (draft.operation_type === 'note') {
      recordType = 'note';
      recordId = draft.id;
      messageAr = 'تم حفظ الملاحظة المرتبطة بالتسجيل.';
    } else if (draft.operation_type === 'sale') {
      // Idempotency check against existing sales
      const existingSale = db.getActiveSales(storeId).find((s) => s.idempotency_key === idemKey);
      if (existingSale) {
        recordType = 'sale';
        recordId = existingSale.id;
        messageAr = `تم ربط الفاتورة المعتمدة مسبقاً #${existingSale.id} دون تكرار.`;
      } else {
        const product = products.find((p) => p.id === draft.product_id && p.store_id === storeId && p.is_active === 1);
        if (!product) throw new Error('الصنف غير موجود أو غير نشط في المخزون.');
        const qty = Number(draft.quantity);
        const unitPrice = Number(draft.unit_price);
        const saleResult = await db.runCriticalWrite(() =>
          db.completeSale({
            store_id: storeId,
            customer_id: draft.customer_id,
            total_amount: totals.total_amount,
            discount_amount: totals.discount_amount,
            paid_amount: totals.paid_amount,
            remaining_amount: totals.remaining_amount,
            payment_type: draft.payment_method,
            payment_splits: draft.payment_method === 'دفع مختلط' ? draft.payment_splits : undefined,
            idempotency_key: idemKey,
            items: [{
              product_id: product.id,
              product_name: product.name,
              qty,
              price: unitPrice,
            }],
          }),
        );
        // Attach deterministic idempotency_key onto the sale row without altering accounting math
        recordType = 'sale';
        recordId = saleResult.sale.id;
        messageAr = `تم اعتماد فاتورة البيع #${saleResult.sale.id} وتحديث المخزون${totals.remaining_amount > 0 ? ' والذمم' : ''}.`;
      }
    } else if (draft.operation_type === 'purchase') {
      const product = products.find((p) => p.id === draft.product_id && p.store_id === storeId && p.is_active === 1);
      if (!product) throw new Error('الصنف المراد شراؤه غير موجود في المخزون.');
      const addQty = Number(draft.quantity);
      const unitCost = roundMoney(Number(draft.cost_price ?? draft.unit_price ?? 0));
      const oldQty = Math.max(0, Number(product.quantity) || 0);
      const oldCost = Math.max(0, Number(product.cost_price) || 0);
      const nextQty = roundMoney(oldQty + addQty);
      // Weighted-average unit cost (preserves accurate COGS & profit!)
      const nextCost = nextQty > 0
        ? roundMoney(((oldQty * oldCost) + (addQty * unitCost)) / nextQty)
        : unitCost;

      await db.runCriticalWrite(() => {
        db.updateProduct(storeId, product.id, {
          quantity: nextQty,
          cost_price: nextCost,
        });
      });
      recordType = 'purchase_stock';
      recordId = `PUR-${product.id}-${draft.id.slice(-6)}`;
      messageAr = `تم توريد +${addQty} ${draft.unit || product.unit_type} إلى مخزون "${product.name}" (المتاح الآن ${nextQty}) وتحديث متوسط التكلفة إلى ${nextCost}.`;
    } else if (draft.operation_type === 'debt') {
      if (!draft.customer_id) throw new Error('يرجى اختيار العميل لتسجيل الدين.');
      const sale = await db.runCriticalWrite(() =>
        db.insertFreeCustomerInvoice(storeId, draft.customer_id!, {
          description: draft.description.trim() || draft.source_snippet.trim() || 'دين من دفتر التسجيلات الصوتية',
          totalAmount: totals.total_amount,
          paidAmount: 0,
          paymentType: 'آجل',
          date: draft.date,
          idempotencyKey: idemKey,
        }),
      );
      recordType = 'free_invoice';
      recordId = sale.id;
      messageAr = `تم تسجيل الدين على العميل (مرجع #${sale.id}).`;
    } else if (draft.operation_type === 'collection') {
      if (!draft.customer_id) throw new Error('يرجى اختيار العميل لتسجيل التحصيل.');
      const methodMap: Record<string, 'نقداً' | 'تحويل بنكي' | 'محفظة إلكترونية' | 'أخرى'> = {
        نقداً: 'نقداً',
        'تحويل بنكي': 'تحويل بنكي',
        شبكة: 'أخرى',
      };
      const payment = await db.runCriticalWrite(() =>
        db.payCustomerDebt(storeId, draft.customer_id!, totals.total_amount, {
          method: methodMap[draft.payment_method] || 'نقداً',
          notes: draft.notes || draft.description || 'تحصيل من دفتر التسجيلات الصوتية',
          date: `${draft.date}T12:00:00.000Z`,
          idempotencyKey: idemKey,
        }),
      );
      recordType = 'payment';
      recordId = payment.id;
      messageAr = `تم اعتماد سند القبض #${payment.receipt_number} وتحديث رصيد العميل.`;
    } else {
      // expense or withdrawal -> existing insertExpense with deterministic reference guard
      const existingExp = db.getExpenses(storeId).find((e) => e.reference === idemKey);
      if (existingExp) {
        recordType = 'expense';
        recordId = existingExp.id;
        messageAr = `المصروف معتمد مسبقاً (#${existingExp.id}) — تم منع التكرار.`;
      } else {
        const exp = await db.runCriticalWrite(() =>
          db.insertExpense({
            store_id: storeId,
            category: draft.operation_type === 'withdrawal' ? 'سحوبات شخصية' : (draft.category.trim() || 'مصروفات عامة'),
            amount: totals.total_amount,
            date: draft.date,
            payment_method: draft.payment_method === 'آجل' ? 'نقداً' : draft.payment_method,
            reference: idemKey,
            notes: [draft.description, draft.notes].filter(Boolean).join(' — '),
          }),
        );
        recordType = 'expense';
        recordId = exp.id;
        messageAr = draft.operation_type === 'withdrawal'
          ? `تم تسجيل السحب الشخصي (#${exp.id}).`
          : `تم اعتماد المصروف (#${exp.id}) في الحسابات.`;
      }
    }

    const approvedDraft: VoiceDraft = {
      ...draft,
      ...totals,
      validation_issues: [],
      unresolved_fields: [],
      status: 'approved',
      approved_at: new Date().toISOString(),
      approved_record_type: recordType,
      approved_record_id: recordId,
      updated_at: new Date().toISOString(),
    };
    allDrafts[idx] = approvedDraft;
    saveDraftsList(storeId, allDrafts);

    // Track `all_approved_at` on the parent recording for the 5-day retention cleanup cycle
    const recs = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
    const rIdx = recs.findIndex((r) => r.id === draft.recording_id && r.store_id === storeId);
    if (rIdx >= 0) {
      const recDrafts = allDrafts.filter((d) => d.recording_id === draft.recording_id);
      const pending = recDrafts.filter((d) => d.status !== 'approved' && d.status !== 'cancelled').length;
      const approvedCount = recDrafts.filter((d) => d.status === 'approved').length;
      recs[rIdx] = {
        ...recs[rIdx],
        approved_count: approvedCount,
        pending_review_count: pending,
        all_approved_at: pending === 0 && approvedCount > 0 ? new Date().toISOString() : recs[rIdx].all_approved_at,
        updated_at: new Date().toISOString(),
      };
      saveRecordingsList(storeId, recs);
    }

    appendAudit({
      store_id: storeId,
      recording_id: draft.recording_id,
      draft_id: draft.id,
      action: 'approve',
      field: 'status',
      old_value: draft.status,
      new_value: `approved:${recordType}:${recordId}`,
    });
    emitChange();

    return { draft: approvedDraft, recordType, recordId, messageAr };
  } finally {
    approvalInFlight.delete(lockKey);
  }
}

export function getVoicePendingCount(storeId: number): number {
  const drafts = getVoiceDrafts(storeId);
  return drafts.filter((d) => d.status !== 'approved' && d.status !== 'cancelled').length;
}

/**
 * Deletes ONLY the audio file(s) for an approved recording (>=5 days retention approved by user).
 * Keeps transcripts, metadata, and ALL approved accounting records 100% intact.
 * Reports local vs Drive deletion outcomes independently.
 */
export async function deleteRecordingAudioOnly(
  storeId: number,
  recordingId: string,
): Promise<{ localDeleted: boolean; driveStatus: VoiceRecording['drive_audio_status']; errorAr?: string }> {
  const recs = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
  const idx = recs.findIndex((r) => r.id === recordingId && r.store_id === storeId);
  if (idx < 0) return { localDeleted: false, driveStatus: 'not_uploaded', errorAr: 'التسجيل غير موجود.' };

  const target = recs[idx];
  const drafts = getVoiceDrafts(storeId, recordingId);
  if (drafts.some((d) => d.status !== 'approved' && d.status !== 'cancelled')) {
    return {
      localDeleted: false,
      driveStatus: target.drive_audio_status || 'not_uploaded',
      errorAr: 'لا يمكن حذف الصوت لوجود مسودات غير معتمدة مرتبطة به.',
    };
  }

  let localDeleted = false;
  try {
    await deleteWebAudioBlob(recordingId);
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform() && target.file_path && !target.file_path.startsWith('idb:')) {
      const { getNativeVoicePlugin } = await import('./voiceAiEngine.ts');
      const res = await getNativeVoicePlugin().deleteAudioFile({ audioPath: target.file_path });
      localDeleted = Boolean(res?.deleted);
    } else {
      localDeleted = true;
    }
  } catch {
    localDeleted = false;
  }

  // Note: Existing GoogleDriveBackupPlugin.java handles JSON DB backup ONLY and is untouched
  // to preserve backup stability. Drive audio folder sync stays honestly marked as not_uploaded.
  const driveStatus: VoiceRecording['drive_audio_status'] = target.drive_audio_status === 'uploaded'
    ? 'delete_failed'
    : (target.drive_audio_status || 'not_uploaded');

  recs[idx] = {
    ...target,
    local_audio_deleted: localDeleted ? true : target.local_audio_deleted,
    has_web_audio: localDeleted ? false : target.has_web_audio,
    drive_audio_status: driveStatus,
    updated_at: new Date().toISOString(),
  };
  saveRecordingsList(storeId, recs);
  appendAudit({
    store_id: storeId,
    recording_id: recordingId,
    draft_id: null,
    action: 'delete_recording',
    field: 'audio_only_cleanup',
    old_value: target.file_path || 'web_audio',
    new_value: localDeleted ? 'local_deleted' : 'local_failed',
  });
  emitChange();
  return { localDeleted, driveStatus };
}

/**
 * Runs safe, resumable, deduplicated migration of legacy internal Android audio files
 * into Music/بقالتي برو/التسجيلات الصوتية/ via MediaStore.
 *
 * Strict safety order:
 * 1. Java copies & verifies SHA-256 + byte size + playability (legacy file KEPT).
 * 2. JS atomically updates matching VoiceRecording.file_path to the new content:// URI.
 * 3. Only AFTER metadata is saved does JS call confirmLegacyDeleted(fileName).
 */
export async function migrateLegacyNativeRecordings(storeId: number): Promise<{
  migratedCount: number;
  failedCount: number;
  publicPath: string | null;
}> {
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (!Capacitor.isNativePlatform()) {
      return { migratedCount: 0, failedCount: 0, publicPath: null };
    }
    const { getNativeVoicePlugin } = await import('./voiceAiEngine.ts');
    const plugin = getNativeVoicePlugin();
    const res = await plugin.migrateLegacyRecordings({ deleteLegacyAfterVerify: false });
    if (!res || (!res.migrated?.length && !res.failed?.length)) {
      return { migratedCount: 0, failedCount: 0, publicPath: res?.publicPath || null };
    }

    const recs = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
    let updatedAny = false;
    const toConfirmDelete: string[] = [];

    for (const item of res.migrated || []) {
      const matchIdx = recs.findIndex(
        (r) =>
          r.store_id === storeId &&
          (r.file_path === item.fileName ||
            r.file_path.endsWith(`/${item.fileName}`) ||
            r.legacy_file_path === item.fileName),
      );
      if (matchIdx >= 0) {
        const rec = recs[matchIdx];
        if (rec.file_path !== item.newUri) {
          recs[matchIdx] = {
            ...rec,
            legacy_file_path: rec.legacy_file_path || rec.file_path,
            file_path: item.newUri,
            display_path: `${res.publicPath}${item.fileName}`,
            storage_location: item.newUri.startsWith('content://') ? 'mediastore' : 'public_legacy',
            updated_at: new Date().toISOString(),
          };
          updatedAny = true;
        }
        toConfirmDelete.push(item.fileName);
      }
    }

    if (updatedAny) {
      saveRecordingsList(storeId, recs);
      emitChange();
    }

    // Confirm legacy cleanup only after metadata URI update has been persisted.
    for (const fileName of toConfirmDelete) {
      try {
        await plugin.confirmLegacyDeleted({ fileName });
      } catch { /* keep legacy copy safely if confirmation fails */ }
    }

    return {
      migratedCount: res.migrated?.length || 0,
      failedCount: res.failed?.length || 0,
      publicPath: res.publicPath || null,
    };
  } catch {
    return { migratedCount: 0, failedCount: 0, publicPath: null };
  }
}

/**
 * Grounds validated local GGUF LLM candidates (from llama.cpp) against live store products,
 * customers, and Yemeni commercial memory rules. NEVER invents products/customers or skips
 * accounting/ambiguity validation.
 */
export function runGroundedLocalLlmDraftExtraction(
  storeId: number,
  recordingId: string,
  validatedItems: Array<{
    operation_type?: unknown;
    source_snippet?: unknown;
    product_name?: unknown;
    customer_name?: unknown;
    supplier_name?: unknown;
    quantity?: unknown;
    unit?: unknown;
    unit_price?: unknown;
    cost_price?: unknown;
    discount_amount?: unknown;
    total_amount?: unknown;
    paid_amount?: unknown;
    payment_method?: unknown;
    category?: unknown;
    description?: unknown;
    notes?: unknown;
  }>,
  fallbackTranscript: string,
): VoiceDraft[] {
  const recs = readJson<VoiceRecording[]>(`${RECORDINGS_KEY_PREFIX}${storeId}`, []);
  const rec = recs.find((r) => r.id === recordingId && r.store_id === storeId);
  if (!rec) throw new Error('التسجيل غير موجود في هذا المتجر.');

  // Reuse the Yemeni commercial brain pipeline for each LLM-segmented snippet so all
  // store-memory matches, ambiguity guards, and accounting validations apply identically.
  const combinedSnippets = validatedItems
    .map((it) => (typeof it.source_snippet === 'string' ? it.source_snippet.trim() : ''))
    .filter(Boolean);
  const textToRun = combinedSnippets.length > 0
    ? combinedSnippets.join('، وبعدها ')
    : fallbackTranscript.trim();
  if (!textToRun) {
    throw new Error('لا يوجد نص صالح للتحليل.');
  }
  return runOfflineExtractionForRecording(storeId, recordingId, textToRun);
}

