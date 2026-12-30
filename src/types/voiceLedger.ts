/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Types for Baqalaty Pro Smart Voice Ledger (دفتر التسجيلات الصوتية الذكي).
 * Kept strictly separate from existing Backup/DatabaseState types so existing
 * Google Drive backup format and Supabase/Firebase schemas remain untouched.
 */

import type { PaymentMethod, PaymentSplit } from './index.ts';

export type VoiceRecordingCategory =
  | 'sales'
  | 'purchases'
  | 'debts'
  | 'collections'
  | 'expenses'
  | 'notes'
  | 'uncategorized';

export const VOICE_CATEGORY_LABELS_AR: Record<VoiceRecordingCategory, string> = {
  sales: 'مبيعات',
  purchases: 'مشتريات',
  debts: 'ديون',
  collections: 'تحصيلات',
  expenses: 'مصروفات',
  notes: 'ملاحظات',
  uncategorized: 'غير مصنف',
};

export type VoiceRecordingStatus =
  | 'recording'
  | 'paused'
  | 'completed'
  | 'interrupted'
  | 'corrupted';

export type VoiceTranscriptionStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'needs_retry';

export const VOICE_TRANSCRIPTION_STATUS_AR: Record<VoiceTranscriptionStatus, string> = {
  pending: 'في انتظار التحويل',
  processing: 'جارٍ التحويل',
  completed: 'اكتمل التحويل',
  failed: 'فشل التحويل',
  needs_retry: 'يحتاج إلى إعادة المحاولة',
};

export type VoiceOperationType =
  | 'sale'
  | 'purchase'
  | 'debt'
  | 'collection'
  | 'expense'
  | 'withdrawal'
  | 'note';

export const VOICE_OPERATION_LABELS_AR: Record<VoiceOperationType, string> = {
  sale: 'بيع',
  purchase: 'شراء',
  debt: 'دين',
  collection: 'تحصيل',
  expense: 'مصروف',
  withdrawal: 'سحب شخصي',
  note: 'ملاحظة',
};

export type VoiceDraftStatus =
  | 'new'
  | 'needs_review'
  | 'editing'
  | 'needs_data'
  | 'conflict'
  | 'ready'
  | 'approved'
  | 'cancelled';

export const VOICE_DRAFT_STATUS_AR: Record<VoiceDraftStatus, string> = {
  new: 'جديدة',
  needs_review: 'تحتاج إلى مراجعة',
  editing: 'قيد التعديل',
  needs_data: 'تحتاج إلى استكمال بيانات',
  conflict: 'بها تعارض',
  ready: 'جاهزة للاعتماد',
  approved: 'معتمدة',
  cancelled: 'ملغاة',
};

export type VoiceFieldConfidence =
  | 'confirmed'
  | 'likely'
  | 'unknown'
  | 'needs_review';

export const VOICE_FIELD_CONFIDENCE_AR: Record<VoiceFieldConfidence, string> = {
  confirmed: 'مؤكد من النص',
  likely: 'محتمل',
  unknown: 'غير معروف',
  needs_review: 'يحتاج إلى مراجعة',
};

export type VoiceFieldConfidenceMap = Partial<Record<
  | 'operation_type'
  | 'customer'
  | 'supplier'
  | 'product'
  | 'quantity'
  | 'unit'
  | 'unit_price'
  | 'discount'
  | 'paid_amount'
  | 'payment_method'
  | 'category'
  | 'date',
  VoiceFieldConfidence
>>;

export interface VoiceMatchCandidate {
  id: number;
  name: string;
  extra?: string;
}

export interface VoiceDraftItem {
  product_id: number | null;
  product_name_raw: string;
  product_name_matched: string;
  quantity: number | null;
  unit: string;
  unit_price: number | null;
  cost_price: number | null;
  subtotal: number;
  product_candidates: VoiceMatchCandidate[];
}

export interface VoiceDraftValidationIssue {
  code: string;
  field: string;
  severity: 'error' | 'warning';
  message_ar: string;
}

export type VoiceOperationSubtype =
  | 'cash_sale'
  | 'credit_sale'
  | 'partial_sale'
  | 'old_debt_collection'
  | 'partial_settlement'
  | 'full_settlement'
  | 'purchase_supply'
  | 'supplier_payment'
  | 'customer_return'
  | 'supplier_return'
  | 'discount_adjustment'
  | 'customer_refund'
  | 'operating_expense'
  | 'personal_withdrawal'
  | 'cash_deposit'
  | 'drawer_variance';

export const VOICE_OPERATION_SUBTYPE_AR: Record<VoiceOperationSubtype, string> = {
  cash_sale: 'بيع نقدي',
  credit_sale: 'بيع آجل',
  partial_sale: 'بيع بدفع جزئي',
  old_debt_collection: 'تحصيل دين سابق',
  partial_settlement: 'سداد جزئي',
  full_settlement: 'سداد كامل وتصفية',
  purchase_supply: 'توريد / شراء بضاعة',
  supplier_payment: 'سداد مورد',
  customer_return: 'مرتجع من عميل',
  supplier_return: 'مرتجع لمورد',
  discount_adjustment: 'خصم معتمد',
  customer_refund: 'إرجاع مبلغ لعميل',
  operating_expense: 'مصروف تشغيلي',
  personal_withdrawal: 'سحب شخصي',
  cash_deposit: 'إيداع في الصندوق',
  drawer_variance: 'فرق / عجز أو زيادة الصندوق',
};

export interface VoiceDraft {
  id: string;
  store_id: number;
  recording_id: string;
  idempotency_key: string;
  operation_type: VoiceOperationType;
  operation_subtype?: VoiceOperationSubtype | null;
  source_snippet: string;
  segment_index: number;
  /** Matched or raw party details */
  customer_id: number | null;
  customer_name_raw: string;
  customer_name_matched: string;
  customer_candidates: VoiceMatchCandidate[];
  supplier_id?: string | null;
  supplier_name: string;
  supplier_candidates?: Array<{ id: string; name: string; extra?: string }>;
  /** Product / line details (primary item mirrored on top-level for single-line ops) */
  product_id: number | null;
  product_name_raw: string;
  product_name_matched: string;
  product_candidates: VoiceMatchCandidate[];
  items?: VoiceDraftItem[];
  quantity: number | null;
  unit: string;
  original_unit?: string;
  applied_conversion_factor?: number | null;
  unit_price: number | null;
  cost_price: number | null;
  /** Expense / withdrawal / debt category & description */
  category: string;
  description: string;
  /** Financial calculations (always recomputed by accounting math engine, never trusted from LLM alone) */
  subtotal_amount: number;
  discount_amount: number;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  payment_method: PaymentMethod;
  payment_splits?: PaymentSplit[];
  date: string; // YYYY-MM-DD
  notes: string;
  /** Confidence, ambiguity & memory traceability */
  field_confidence: VoiceFieldConfidenceMap;
  unresolved_fields?: string[];
  unknown_terms_detected?: string[];
  used_memory_term_ids?: string[];
  validation_issues: VoiceDraftValidationIssue[];
  status: VoiceDraftStatus;
  /** Approval linkage (for strict duplicate prevention & traceability) */
  approved_at: string | null;
  approved_record_type: 'sale' | 'free_invoice' | 'payment' | 'expense' | 'purchase_stock' | 'note' | null;
  approved_record_id: string | number | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

export interface VoiceRecording {
  id: string;
  store_id: number;
  title: string;
  date: string; // YYYY-MM-DD
  started_at: string; // ISO
  ended_at: string | null; // ISO
  duration_ms: number;
  file_size_bytes: number;
  file_path: string;
  mime_type: string;
  category: VoiceRecordingCategory;
  recording_status: VoiceRecordingStatus;
  transcription_status: VoiceTranscriptionStatus;
  original_transcript: string;
  edited_transcript: string;
  transcript_error: string | null;
  extraction_error: string | null;
  draft_count: number;
  approved_count: number;
  pending_review_count: number;
  created_at: string;
  updated_at: string;
  /** True when the audio blob exists locally in browser IndexedDB (web preview mode). */
  has_web_audio?: boolean;
  /** Original internal path retained for audit/fallback after migrating to public MediaStore. */
  legacy_file_path?: string;
  /** Human-visible storage path (e.g. التخزين الداخلي/Music/بقالتي برو/التسجيلات الصوتية/...). */
  display_path?: string;
  storage_location?: 'mediastore' | 'public_legacy' | 'internal_fallback' | 'idb';
  /** Tracks 2-day inspection cycle and 5-day retention after all drafts are approved. */
  last_analyzed_at?: string | null;
  all_approved_at?: string | null;
  local_audio_deleted?: boolean;
  drive_audio_status?: 'not_uploaded' | 'uploaded' | 'deleted' | 'delete_failed';
}

export interface VoiceAuditLogEntry {
  id: string;
  store_id: number;
  recording_id: string;
  draft_id: string | null;
  action: 'field_edit' | 'transcript_edit' | 'reanalyze' | 'approve' | 'cancel' | 'delete_recording' | 'status_change';
  field: string;
  old_value: string;
  new_value: string;
  created_at: string;
}

export interface VoiceLedgerSettings {
  audio_quality: 'low' | 'medium' | 'high';
  audio_format: 'm4a' | 'webm' | 'wav';
  default_category: VoiceRecordingCategory;
  naming_pattern: 'auto_datetime' | 'auto_sequence';
  auto_delete_approved_days: number | null; // null = never delete. Unprocessed recordings are NEVER auto-deleted.
  auto_process_after_stop: boolean;
  extract_multiple_operations: boolean;
  keep_original_transcript: boolean;
  keep_audio_after_approval: boolean;
  /** Mandatory safety invariant — ALWAYS true, cannot be disabled in UI or code. */
  require_manual_approval: true;
  selected_stt_model_id: string;
  selected_llm_model_id: string;
}

export const DEFAULT_VOICE_SETTINGS: VoiceLedgerSettings = {
  audio_quality: 'medium',
  audio_format: 'm4a',
  default_category: 'uncategorized',
  naming_pattern: 'auto_datetime',
  auto_delete_approved_days: null,
  auto_process_after_stop: false,
  extract_multiple_operations: true,
  keep_original_transcript: true,
  keep_audio_after_approval: true,
  require_manual_approval: true,
  selected_stt_model_id: 'whisper-tiny-q5',
  selected_llm_model_id: 'rule-engine-yemeni-v1',
};

export interface VoiceAiModelSpec {
  id: string;
  name_ar: string;
  role: 'stt' | 'llm';
  engine: 'whisper_cpp' | 'llama_cpp' | 'builtin_offline_rules';
  version: string;
  size_bytes: number;
  recommended_ram_gb: number;
  download_url: string | null;
  sha256: string | null;
  file_name: string | null;
  license?: string;
  description_ar: string;
  builtin?: boolean;
}

export type VoiceModelState =
  | 'not_installed'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'installed'
  | 'corrupted'
  | 'failed';

export interface VoiceModelRuntimeStatus {
  model_id: string;
  state: VoiceModelState;
  progress_percent: number;
  downloaded_bytes: number;
  total_bytes: number;
  error_ar: string | null;
  verified_sha256: boolean;
  updated_at: string;
}

export interface VoiceDeviceCapabilities {
  platform: 'android' | 'web';
  total_ram_mb: number | null;
  available_ram_mb: number | null;
  free_storage_mb: number | null;
  has_microphone_permission: boolean;
  native_whisper_runtime_linked: boolean;
  native_whisper_version?: string;
  native_llama_runtime_linked: boolean;
  native_llama_version?: string;
  public_audio_path?: string;
  supports_pause_resume: boolean;
  supports_background_recording: boolean;
}
