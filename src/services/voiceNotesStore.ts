import { VoiceNoteCategory } from '../utils/voiceParser.ts';

export interface VoiceNoteRecord {
  id: string;
  store_id: number;
  title: string;
  transcript: string;
  category: VoiceNoteCategory;
  duration_sec: number;
  mime_type?: string;
  file_name?: string;
  has_audio: boolean;
  is_completed: boolean;
  linked_expense_id?: number;
  created_at: string;
  updated_at: string;
}

const META_KEY_PREFIX = 'baqalati_voice_notes_v1_store_';
const IDB_NAME = 'baqalati_voice_audio_v1';
const IDB_STORE = 'clips';
const IDB_VERSION = 1;

const memoryAudioStore = new Map<string, Blob>();

function getMetaKey(storeId: number): string {
  return `${META_KEY_PREFIX}${storeId}`;
}

export function loadVoiceNotes(storeId: number): VoiceNoteRecord[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(getMetaKey(storeId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is VoiceNoteRecord => Boolean(item && typeof item.id === 'string' && item.store_id === storeId))
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  } catch {
    return [];
  }
}

function persistVoiceNotes(storeId: number, notes: VoiceNoteRecord[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(getMetaKey(storeId), JSON.stringify(notes));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function openAudioDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveVoiceAudioBlob(id: string, blob: Blob): Promise<void> {
  memoryAudioStore.set(id, blob);
  const db = await openAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(blob, id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function getVoiceAudioBlob(id: string): Promise<Blob | null> {
  if (memoryAudioStore.has(id)) {
    return memoryAudioStore.get(id) ?? null;
  }
  const db = await openAudioDb();
  if (!db) return null;
  return new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => {
        db.close();
        const result = req.result instanceof Blob ? req.result : null;
        if (result) memoryAudioStore.set(id, result);
        resolve(result);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function deleteVoiceAudioBlob(id: string): Promise<void> {
  memoryAudioStore.delete(id);
  const db = await openAudioDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function createVoiceNote(
  note: VoiceNoteRecord,
  audioBlob?: Blob | null,
): Promise<VoiceNoteRecord[]> {
  if (audioBlob && audioBlob.size > 0) {
    await saveVoiceAudioBlob(note.id, audioBlob);
  }
  const current = loadVoiceNotes(note.store_id);
  const next = [note, ...current.filter((item) => item.id !== note.id)];
  persistVoiceNotes(note.store_id, next);
  return next;
}

export function updateVoiceNote(
  storeId: number,
  id: string,
  patch: Partial<Omit<VoiceNoteRecord, 'id' | 'store_id' | 'created_at'>>,
): VoiceNoteRecord[] {
  const current = loadVoiceNotes(storeId);
  const now = new Date().toISOString();
  const next = current.map((item) =>
    item.id === id ? { ...item, ...patch, updated_at: now } : item,
  );
  persistVoiceNotes(storeId, next);
  return next;
}

export async function deleteVoiceNote(storeId: number, id: string): Promise<VoiceNoteRecord[]> {
  await deleteVoiceAudioBlob(id);
  const current = loadVoiceNotes(storeId);
  const next = current.filter((item) => item.id !== id);
  persistVoiceNotes(storeId, next);
  return next;
}

export function createVoiceNoteId(storeId: number): string {
  return `vn_${storeId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}
