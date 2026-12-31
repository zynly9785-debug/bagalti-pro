/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  createVoiceNote,
  createVoiceNoteId,
  deleteVoiceNote,
  loadVoiceNotes,
  updateVoiceNote,
  type VoiceNoteRecord,
} from '../services/voiceNotesStore.ts';
import { classifyVoiceNote, formatDuration, type VoiceNoteCategory } from '../utils/voiceParser.ts';
import { db } from '../db/sqlite-simulation.ts';

export type RecorderStatus = 'idle' | 'recording' | 'paused' | 'saving';

export const MAX_RECORDING_SECONDS = 15 * 60; // 15 minutes safety cap

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

function selectSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const mime of PREFERRED_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function getFileExtensionForMime(mime: string): string {
  if (mime.includes('mp4')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  return 'webm';
}

function buildDefaultTitle(date = new Date()): string {
  const timeText = date.toLocaleTimeString('ar-YE', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `تسجيل وقت الزحمة • ${timeText}`;
}

function mapMicErrorMessage(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'تم رفض إذن الميكروفون. اسمح للتطبيق باستخدام الميكروفون من إعدادات المتصفح أو الهاتف ثم أعد المحاولة.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'لم يتم العثور على ميكروفون متصل بهذا الجهاز. يمكنك إضافة ملاحظة نصية سريعة بدلاً من ذلك.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'الميكروفون قيد الاستخدام من تطبيق آخر حالياً. أغلقه ثم حاول مجدداً.';
  }
  return 'تعذر بدء التسجيل الصوتي على هذا الجهاز. يمكنك إضافة ملاحظة نصية سريعة.';
}

interface VoiceRecorderContextType {
  storeId: number;
  status: RecorderStatus;
  elapsedSeconds: number;
  maxSeconds: number;
  error: string | null;
  notice: string | null;
  notes: VoiceNoteRecord[];
  pendingCount: number;
  isSupported: boolean;
  startRecording: () => Promise<boolean>;
  pauseRecording: () => void;
  resumeRecording: () => void;
  stopAndSaveRecording: () => Promise<VoiceNoteRecord | null>;
  cancelRecording: () => void;
  clearFeedback: () => void;
  refreshNotes: () => void;
  saveManualNote: (title: string, transcript: string, category?: VoiceNoteCategory) => Promise<void>;
  updateNoteDetails: (
    id: string,
    patch: Partial<Omit<VoiceNoteRecord, 'id' | 'store_id' | 'created_at'>>,
  ) => void;
  toggleNoteCompleted: (id: string) => void;
  removeNote: (id: string) => Promise<void>;
}

const VoiceRecorderContext = createContext<VoiceRecorderContextType | undefined>(undefined);

interface VoiceRecorderProviderProps {
  storeId?: number;
  children: React.ReactNode;
}

export const VoiceRecorderProvider: React.FC<VoiceRecorderProviderProps> = ({
  storeId,
  children,
}) => {
  const resolvedStoreId = storeId ?? (typeof window !== 'undefined' ? (db.getSharedPreferences().store_id || 1) : 1);
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [notes, setNotes] = useState<VoiceNoteRecord[]>(() => loadVoiceNotes(resolvedStoreId));

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeTypeRef = useRef<string>('');
  const storeIdRef = useRef<number>(resolvedStoreId);
  const elapsedRef = useRef<number>(0);
  const discardOnStopRef = useRef<boolean>(false);
  const savePromiseResolverRef = useRef<((record: VoiceNoteRecord | null) => void) | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  const isSupported =
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  useEffect(() => {
    storeIdRef.current = resolvedStoreId;
    setNotes(loadVoiceNotes(resolvedStoreId));
  }, [resolvedStoreId]);

  const showNotice = useCallback((message: string, durationMs = 4000) => {
    setNotice(message);
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, durationMs);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      });
      streamRef.current = null;
    }
  }, []);

  const refreshNotes = useCallback(() => {
    setNotes(loadVoiceNotes(storeIdRef.current));
  }, []);

  const stopAndSaveRecording = useCallback(async (): Promise<VoiceNoteRecord | null> => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      releaseStream();
      stopTimer();
      setStatus('idle');
      setElapsedSeconds(0);
      elapsedRef.current = 0;
      return null;
    }

    discardOnStopRef.current = false;
    stopTimer();
    setStatus('saving');

    return new Promise<VoiceNoteRecord | null>((resolve) => {
      savePromiseResolverRef.current = resolve;
      try {
        recorder.stop();
      } catch {
        releaseStream();
        recorderRef.current = null;
        setStatus('idle');
        setElapsedSeconds(0);
        elapsedRef.current = 0;
        savePromiseResolverRef.current = null;
        setError('تعذر إنهاء التسجيل وحفظه بشكل سليم.');
        resolve(null);
      }
    });
  }, [releaseStream, stopTimer]);

  const startTimer = useCallback(() => {
    stopTimer();
    timerRef.current = window.setInterval(() => {
      elapsedRef.current += 1;
      setElapsedSeconds(elapsedRef.current);
    }, 1000);
  }, [stopTimer]);

  // Safety auto-save at 15 minutes so device storage stays protected during peak rush
  useEffect(() => {
    if (status === 'recording' && elapsedSeconds >= MAX_RECORDING_SECONDS) {
      showNotice('تم الوصول للحد الأقصى (15 دقيقة) — جاري حفظ التسجيل تلقائياً…', 5000);
      void stopAndSaveRecording();
    }
  }, [elapsedSeconds, status, showNotice, stopAndSaveRecording]);

  // Cleanup microphone stream and timers only when the whole app unmounts
  useEffect(() => {
    return () => {
      stopTimer();
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
      }
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        discardOnStopRef.current = true;
        try {
          recorderRef.current.stop();
        } catch {
          // Ignore unmount stop errors
        }
      }
      releaseStream();
    };
  }, [releaseStream, stopTimer]);

  const startRecording = useCallback(async (): Promise<boolean> => {
    if (status === 'recording' || status === 'paused' || status === 'saving') {
      return false;
    }

    setError(null);
    if (!isSupported) {
      setError('هذا المتصفح لا يدعم التسجيل الصوتي المباشر. يمكنك كتابة ملاحظة سريعة بدلاً من ذلك.');
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = selectSupportedMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      streamRef.current = stream;
      recorderRef.current = recorder;
      chunksRef.current = [];
      mimeTypeRef.current = recorder.mimeType || preferredMime || 'audio/webm';
      elapsedRef.current = 0;
      discardOnStopRef.current = false;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const shouldDiscard = discardOnStopRef.current;
        const durationSec = Math.max(1, elapsedRef.current);
        const mimeType = mimeTypeRef.current || 'audio/webm';
        const chunks = chunksRef.current;
        const currentStoreId = storeIdRef.current;

        chunksRef.current = [];
        recorderRef.current = null;
        releaseStream();
        stopTimer();
        setElapsedSeconds(0);
        elapsedRef.current = 0;

        if (shouldDiscard) {
          setStatus('idle');
          showNotice('تم إلغاء التسجيل الصوتي.', 3000);
          if (savePromiseResolverRef.current) {
            savePromiseResolverRef.current(null);
            savePromiseResolverRef.current = null;
          }
          return;
        }

        const audioBlob = new Blob(chunks, { type: mimeType });
        const nowIso = new Date().toISOString();
        const id = createVoiceNoteId(currentStoreId);
        const record: VoiceNoteRecord = {
          id,
          store_id: currentStoreId,
          title: buildDefaultTitle(),
          transcript: '',
          category: 'general',
          duration_sec: durationSec,
          mime_type: mimeType,
          file_name: `${id}.${getFileExtensionForMime(mimeType)}`,
          has_audio: audioBlob.size > 0,
          is_completed: false,
          created_at: nowIso,
          updated_at: nowIso,
        };

        void createVoiceNote(record, audioBlob)
          .then((nextNotes) => {
            setNotes(nextNotes);
            setStatus('idle');
            showNotice(`تم حفظ التسجيل الصوتي (${formatDuration(durationSec)}) في «التسجيلات الصوتية».`, 4500);
            if (savePromiseResolverRef.current) {
              savePromiseResolverRef.current(record);
              savePromiseResolverRef.current = null;
            }
          })
          .catch(() => {
            setStatus('idle');
            setError('تم إيقاف التسجيل لكن تعذر حفظ المقطع الصوتي في الذاكرة المحلية.');
            if (savePromiseResolverRef.current) {
              savePromiseResolverRef.current(null);
              savePromiseResolverRef.current = null;
            }
          });
      };

      recorder.onerror = () => {
        setError('حدث خطأ أثناء التسجيل الصوتي. تم إيقاف المسجل بأمان.');
        releaseStream();
        stopTimer();
        setStatus('idle');
      };

      recorder.start(1000);
      setElapsedSeconds(0);
      setStatus('recording');
      startTimer();
      return true;
    } catch (err) {
      releaseStream();
      stopTimer();
      setStatus('idle');
      setError(mapMicErrorMessage(err));
      return false;
    }
  }, [isSupported, releaseStream, showNotice, startTimer, status, stopTimer]);

  const pauseRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;
    try {
      recorder.pause();
      stopTimer();
      setStatus('paused');
    } catch {
      setError('تعذر إيقاف التسجيل مؤقتاً على هذا الجهاز.');
    }
  }, [stopTimer]);

  const resumeRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'paused') return;
    try {
      recorder.resume();
      setStatus('recording');
      startTimer();
    } catch {
      setError('تعذر استئناف التسجيل الصوتي.');
    }
  }, [startTimer]);

  const cancelRecording = useCallback(() => {
    const recorder = recorderRef.current;
    discardOnStopRef.current = true;
    stopTimer();
    if (!recorder || recorder.state === 'inactive') {
      chunksRef.current = [];
      recorderRef.current = null;
      releaseStream();
      setElapsedSeconds(0);
      elapsedRef.current = 0;
      setStatus('idle');
      showNotice('تم إلغاء التسجيل الصوتي.', 3000);
      return;
    }
    try {
      recorder.stop();
    } catch {
      releaseStream();
      recorderRef.current = null;
      setStatus('idle');
      setElapsedSeconds(0);
      elapsedRef.current = 0;
    }
  }, [releaseStream, showNotice, stopTimer]);

  const saveManualNote = useCallback(
    async (title: string, transcript: string, category?: VoiceNoteCategory) => {
      const cleanTranscript = transcript.trim();
      const cleanTitle = title.trim() || buildDefaultTitle();
      if (!cleanTranscript && !title.trim()) return;
      const resolvedCategory = category || (cleanTranscript ? classifyVoiceNote(cleanTranscript) : 'general');
      const nowIso = new Date().toISOString();
      const currentStoreId = storeIdRef.current;
      const record: VoiceNoteRecord = {
        id: createVoiceNoteId(currentStoreId),
        store_id: currentStoreId,
        title: cleanTitle,
        transcript: cleanTranscript,
        category: resolvedCategory,
        duration_sec: 0,
        has_audio: false,
        is_completed: false,
        created_at: nowIso,
        updated_at: nowIso,
      };
      const nextNotes = await createVoiceNote(record, null);
      setNotes(nextNotes);
      showNotice('تم حفظ الملاحظة بنجاح.', 3000);
    },
    [showNotice],
  );

  const updateNoteDetails = useCallback(
    (id: string, patch: Partial<Omit<VoiceNoteRecord, 'id' | 'store_id' | 'created_at'>>) => {
      const next = updateVoiceNote(storeIdRef.current, id, patch);
      setNotes(next);
    },
    [],
  );

  const toggleNoteCompleted = useCallback(
    (id: string) => {
      const existing = loadVoiceNotes(storeIdRef.current).find((n) => n.id === id);
      if (!existing) return;
      const next = updateVoiceNote(storeIdRef.current, id, {
        is_completed: !existing.is_completed,
      });
      setNotes(next);
    },
    [],
  );

  const removeNote = useCallback(
    async (id: string) => {
      const next = await deleteVoiceNote(storeIdRef.current, id);
      setNotes(next);
      showNotice('تم حذف التسجيل.', 3000);
    },
    [showNotice],
  );

  const clearFeedback = useCallback(() => {
    setError(null);
    setNotice(null);
  }, []);

  const pendingCount = notes.filter((n) => !n.is_completed).length;

  return (
    <VoiceRecorderContext.Provider
      value={{
        storeId: resolvedStoreId,
        status,
        elapsedSeconds,
        maxSeconds: MAX_RECORDING_SECONDS,
        error,
        notice,
        notes,
        pendingCount,
        isSupported,
        startRecording,
        pauseRecording,
        resumeRecording,
        stopAndSaveRecording,
        cancelRecording,
        clearFeedback,
        refreshNotes,
        saveManualNote,
        updateNoteDetails,
        toggleNoteCompleted,
        removeNote,
      }}
    >
      {children}
    </VoiceRecorderContext.Provider>
  );
};

export function useVoiceRecorder(): VoiceRecorderContextType {
  const ctx = useContext(VoiceRecorderContext);
  if (!ctx) {
    throw new Error('useVoiceRecorder must be used within a VoiceRecorderProvider');
  }
  return ctx;
}
