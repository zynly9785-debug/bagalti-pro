/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Store-Isolated Learning Memory for Baqalaty Pro Smart Voice Ledger
 * (ذاكرة المساعد الذكي المستقلة لكل متجر).
 *
 * Storage key: `baqalaty_voice_memory_v1_<storeId>`
 * Kept strictly separate from DatabaseState / ALL_BACKUP_COLLECTIONS / SQLite BLOBs
 * so existing Google Drive backups, Supabase, Firebase, and POS performance remain untouched.
 */

import type { Customer, Product } from '../types/index.ts';
import type { YemeniRegion } from '../data/yemeniCommercialLexicon.ts';
import type { VoiceOperationType, VoiceRecording } from '../types/voiceLedger.ts';

const MEMORY_KEY_PREFIX = 'baqalaty_voice_memory_v1_';

/** 7 confidence levels required by spec Section 17. */
export type VoiceMemoryConfidence =
  | 'new'
  | 'suggested'
  | 'first_confirm'
  | 'repeated_confirm'
  | 'manual_confirmed'
  | 'rejected'
  | 'corrected';

export const VOICE_MEMORY_CONFIDENCE_AR: Record<VoiceMemoryConfidence, string> = {
  new: 'مصطلح جديد',
  suggested: 'تفسير مقترح',
  first_confirm: 'تأكيد أول',
  repeated_confirm: 'تأكيد متكرر',
  manual_confirmed: 'مؤكد يدوياً',
  rejected: 'مرفوض',
  corrected: 'مصطلح مصحح',
};

/** Confidence levels allowed to be trusted during parsing (NEVER new / suggested / rejected!). */
export function isConfirmedMemoryConfidence(c: VoiceMemoryConfidence): boolean {
  return (
    c === 'first_confirm' ||
    c === 'repeated_confirm' ||
    c === 'manual_confirmed' ||
    c === 'corrected'
  );
}

/** Normalize Arabic text lightly for memory key comparison without importing parser (avoids cycles). */
export function normalizeMemoryKey(raw: string): string {
  return String(raw || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface VoiceUnitConversionRule {
  id: string;
  unit_name: string;
  normalized_unit: string;
  /** Number of base stock units inside 1 unit_name (e.g. 12 for a 12-pack carton). */
  factor_to_base: number;
  base_unit_name?: string;
  confidence: VoiceMemoryConfidence;
  updated_at: string;
}

export interface VoiceProductAlias {
  id: string;
  store_id: number;
  alias: string;
  normalized_alias: string;
  product_id: number;
  product_name_snapshot: string;
  /** Optional product-specific unit conversion rule tied strictly to this product. */
  unit_rule?: VoiceUnitConversionRule | null;
  confidence: VoiceMemoryConfidence;
  confirm_count: number;
  source: 'manual_teach' | 'draft_correction' | 'store_seed';
  created_at: string;
  updated_at: string;
}

export interface VoiceCustomerAlias {
  id: string;
  store_id: number;
  alias: string;
  normalized_alias: string;
  customer_id: number;
  customer_name_snapshot: string;
  confidence: VoiceMemoryConfidence;
  confirm_count: number;
  source: 'manual_teach' | 'draft_correction' | 'store_seed';
  created_at: string;
  updated_at: string;
}

export interface VoiceSupplierRecord {
  id: string;
  store_id: number;
  name: string;
  normalized_name: string;
  linked_product_ids: number[];
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface VoiceSupplierAlias {
  id: string;
  store_id: number;
  alias: string;
  normalized_alias: string;
  supplier_id: string;
  supplier_name_snapshot: string;
  confidence: VoiceMemoryConfidence;
  confirm_count: number;
  source: 'manual_teach' | 'draft_correction';
  created_at: string;
  updated_at: string;
}

export interface VoiceCustomTerm {
  id: string;
  store_id: number;
  term: string;
  normalized_term: string;
  meaning_ar: string;
  operation_type?: VoiceOperationType | null;
  category?: string;
  unit?: string;
  region?: YemeniRegion | null;
  confidence: VoiceMemoryConfidence;
  confirm_count: number;
  source: 'manual_teach' | 'draft_correction';
  created_at: string;
  updated_at: string;
}

export interface VoiceUnknownTerm {
  id: string;
  store_id: number;
  term: string;
  normalized_term: string;
  sample_snippet: string;
  occurrences: number;
  first_seen_at: string;
  last_seen_at: string;
  resolved: boolean;
  resolved_note?: string;
}

export interface VoiceLearningLogEntry {
  id: string;
  store_id: number;
  term: string;
  meaning_ar: string;
  target_type: 'product' | 'customer' | 'supplier' | 'unit' | 'term' | 'reset';
  source: 'manual_teach' | 'draft_correction' | 'store_seed' | 'user_edit' | 'user_confirm' | 'user_reject' | 'user_delete' | 'system_reset';
  manually_confirmed: boolean;
  corrected_later: boolean;
  created_at: string;
}

export interface VoiceIndexedEntity {
  id: string;
  signature: string;
  name: string;
  normalized: string;
  tokens: string[];
  extra?: string;
}

export interface VoiceIncrementalIndex {
  products: Record<number, VoiceIndexedEntity>;
  customers: Record<number, VoiceIndexedEntity>;
  suppliers: Record<string, VoiceIndexedEntity>;
  last_synced_at: string | null;
  last_delta_count: number;
}

export interface VoiceStoreMemory {
  version: 1;
  store_id: number;
  preferred_region: YemeniRegion | null;
  product_aliases: VoiceProductAlias[];
  /** Standalone per-product unit conversion rules keyed by product_id. */
  product_unit_rules: Record<number, VoiceUnitConversionRule[]>;
  customer_aliases: VoiceCustomerAlias[];
  suppliers: VoiceSupplierRecord[];
  supplier_aliases: VoiceSupplierAlias[];
  custom_terms: VoiceCustomTerm[];
  unknown_terms: VoiceUnknownTerm[];
  learning_log: VoiceLearningLogEntry[];
  incremental_index: VoiceIncrementalIndex;
  updated_at: string;
}

const memoryFallback = new Map<string, string>();
const listeners = new Set<() => void>();

function emitMemoryChange(): void {
  listeners.forEach((fn) => {
    try { fn(); } catch { /* ignore */ }
  });
}

export function subscribeVoiceMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function makeEmptyMemory(storeId: number): VoiceStoreMemory {
  return {
    version: 1,
    store_id: storeId,
    preferred_region: null,
    product_aliases: [],
    product_unit_rules: {},
    customer_aliases: [],
    suppliers: [],
    supplier_aliases: [],
    custom_terms: [],
    unknown_terms: [],
    learning_log: [],
    incremental_index: {
      products: {},
      customers: {},
      suppliers: {},
      last_synced_at: null,
      last_delta_count: 0,
    },
    updated_at: new Date().toISOString(),
  };
}

function readMemoryRaw(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key);
    return memoryFallback.get(key) ?? null;
  } catch {
    return memoryFallback.get(key) ?? null;
  }
}

function writeMemoryRaw(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
    else memoryFallback.set(key, value);
  } catch {
    memoryFallback.set(key, value);
  }
}

function memoryStorageKey(storeId: number): string {
  return `${MEMORY_KEY_PREFIX}${storeId}`;
}

export function loadStoreVoiceMemory(storeId: number): VoiceStoreMemory {
  const key = memoryStorageKey(storeId);
  const raw = readMemoryRaw(key);
  if (!raw) return makeEmptyMemory(storeId);
  try {
    const parsed = JSON.parse(raw) as Partial<VoiceStoreMemory>;
    // Strict store isolation guard: never return data belonging to a different store_id!
    if (parsed.store_id !== storeId) return makeEmptyMemory(storeId);
    const empty = makeEmptyMemory(storeId);
    return {
      ...empty,
      ...parsed,
      store_id: storeId,
      product_aliases: Array.isArray(parsed.product_aliases)
        ? parsed.product_aliases.filter((a) => a.store_id === storeId)
        : [],
      product_unit_rules: parsed.product_unit_rules && typeof parsed.product_unit_rules === 'object'
        ? parsed.product_unit_rules
        : {},
      customer_aliases: Array.isArray(parsed.customer_aliases)
        ? parsed.customer_aliases.filter((a) => a.store_id === storeId)
        : [],
      suppliers: Array.isArray(parsed.suppliers)
        ? parsed.suppliers.filter((s) => s.store_id === storeId)
        : [],
      supplier_aliases: Array.isArray(parsed.supplier_aliases)
        ? parsed.supplier_aliases.filter((a) => a.store_id === storeId)
        : [],
      custom_terms: Array.isArray(parsed.custom_terms)
        ? parsed.custom_terms.filter((t) => t.store_id === storeId)
        : [],
      unknown_terms: Array.isArray(parsed.unknown_terms)
        ? parsed.unknown_terms.filter((u) => u.store_id === storeId)
        : [],
      learning_log: Array.isArray(parsed.learning_log)
        ? parsed.learning_log.filter((l) => l.store_id === storeId)
        : [],
      incremental_index: parsed.incremental_index && typeof parsed.incremental_index === 'object'
        ? {
            products: parsed.incremental_index.products || {},
            customers: parsed.incremental_index.customers || {},
            suppliers: parsed.incremental_index.suppliers || {},
            last_synced_at: parsed.incremental_index.last_synced_at ?? null,
            last_delta_count: parsed.incremental_index.last_delta_count ?? 0,
          }
        : empty.incremental_index,
    };
  } catch {
    return makeEmptyMemory(storeId);
  }
}

function saveStoreVoiceMemory(mem: VoiceStoreMemory): VoiceStoreMemory {
  const next: VoiceStoreMemory = {
    ...mem,
    updated_at: new Date().toISOString(),
  };
  writeMemoryRaw(memoryStorageKey(mem.store_id), JSON.stringify(next));
  emitMemoryChange();
  return next;
}

function pushLog(
  mem: VoiceStoreMemory,
  entry: Omit<VoiceLearningLogEntry, 'id' | 'store_id' | 'created_at'>,
): void {
  mem.learning_log.unshift({
    ...entry,
    id: `vlog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    store_id: mem.store_id,
    created_at: new Date().toISOString(),
  });
  if (mem.learning_log.length > 300) {
    mem.learning_log = mem.learning_log.slice(0, 300);
  }
}

function makeTokens(norm: string): string[] {
  return Array.from(
    new Set(
      norm
        .split(/\s+/)
        .map((t) => t.replace(/^(لل|وال|بال|كال|فال|ال)/, ''))
        .filter((t) => t.length >= 2),
    ),
  );
}

/**
 * Incrementally synchronizes the store's products, customers, and suppliers into
 * the lightweight voice index WITHOUT rebuilding unchanged items.
 */
export function syncStoreIndexIncremental(
  storeId: number,
  products: Product[],
  customers: Customer[],
): { memory: VoiceStoreMemory; addedOrUpdated: number; removed: number } {
  const mem = loadStoreVoiceMemory(storeId);
  let addedOrUpdated = 0;
  let removed = 0;

  const storeProducts = products.filter((p) => p.store_id === storeId && p.is_active === 1);
  const seenProdIds = new Set<number>();
  for (const p of storeProducts) {
    seenProdIds.add(p.id);
    const sig = `${p.name}|${p.unit_type}|${p.barcode || ''}|${p.category || ''}|${p.base_units_per_sale_unit || ''}`;
    const existing = mem.incremental_index.products[p.id];
    if (!existing || existing.signature !== sig) {
      const norm = normalizeMemoryKey(p.name);
      mem.incremental_index.products[p.id] = {
        id: String(p.id),
        signature: sig,
        name: p.name,
        normalized: norm,
        tokens: makeTokens(norm),
        extra: `${p.unit_type}|${p.category || ''}`,
      };
      addedOrUpdated++;
    }
  }
  for (const rawId of Object.keys(mem.incremental_index.products)) {
    const id = Number(rawId);
    if (!seenProdIds.has(id)) {
      delete mem.incremental_index.products[id];
      removed++;
    }
  }

  const storeCustomers = customers.filter((c) => c.store_id === storeId && c.status !== 'archived');
  const seenCustIds = new Set<number>();
  for (const c of storeCustomers) {
    seenCustIds.add(c.id);
    const sig = `${c.name}|${c.phone || ''}|${c.status}`;
    const existing = mem.incremental_index.customers[c.id];
    if (!existing || existing.signature !== sig) {
      const norm = normalizeMemoryKey(c.name);
      mem.incremental_index.customers[c.id] = {
        id: String(c.id),
        signature: sig,
        name: c.name,
        normalized: norm,
        tokens: makeTokens(norm),
        extra: c.phone || '',
      };
      addedOrUpdated++;
    }
  }
  for (const rawId of Object.keys(mem.incremental_index.customers)) {
    const id = Number(rawId);
    if (!seenCustIds.has(id)) {
      delete mem.incremental_index.customers[id];
      removed++;
    }
  }

  // Keep supplier index aligned with local memory suppliers
  const seenSupIds = new Set<string>();
  for (const s of mem.suppliers) {
    seenSupIds.add(s.id);
    const sig = `${s.name}|${s.linked_product_ids.join(',')}`;
    const existing = mem.incremental_index.suppliers[s.id];
    if (!existing || existing.signature !== sig) {
      mem.incremental_index.suppliers[s.id] = {
        id: s.id,
        signature: sig,
        name: s.name,
        normalized: s.normalized_name,
        tokens: makeTokens(s.normalized_name),
      };
      addedOrUpdated++;
    }
  }
  for (const sid of Object.keys(mem.incremental_index.suppliers)) {
    if (!seenSupIds.has(sid)) {
      delete mem.incremental_index.suppliers[sid];
      removed++;
    }
  }

  mem.incremental_index.last_synced_at = new Date().toISOString();
  mem.incremental_index.last_delta_count = addedOrUpdated + removed;

  if (addedOrUpdated > 0 || removed > 0 || !mem.incremental_index.last_synced_at) {
    return { memory: saveStoreVoiceMemory(mem), addedOrUpdated, removed };
  }
  return { memory: mem, addedOrUpdated: 0, removed: 0 };
}

export function setStorePreferredRegion(storeId: number, region: YemeniRegion | null): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  mem.preferred_region = region;
  return saveStoreVoiceMemory(mem);
}

// --- Product Aliases & Per-Product Unit Conversion Rules ---
export function upsertProductAlias(
  storeId: number,
  input: {
    id?: string;
    alias: string;
    product_id: number;
    product_name: string;
    confidence?: VoiceMemoryConfidence;
    source?: VoiceProductAlias['source'];
    unit_name?: string;
    factor_to_base?: number;
    base_unit_name?: string;
  },
): VoiceStoreMemory {
  const alias = input.alias.trim();
  const normalized = normalizeMemoryKey(alias);
  if (!normalized) throw new Error('الاسم البديل فارغ.');
  const mem = loadStoreVoiceMemory(storeId);
  const now = new Date().toISOString();
  const conf: VoiceMemoryConfidence = input.confidence || 'manual_confirmed';

  const existingIdx = mem.product_aliases.findIndex(
    (a) => (input.id && a.id === input.id) || (a.normalized_alias === normalized && a.product_id === input.product_id),
  );

  let unitRule: VoiceUnitConversionRule | null = null;
  if (input.unit_name && typeof input.factor_to_base === 'number' && input.factor_to_base > 0) {
    unitRule = upsertProductUnitRuleInMem(mem, {
      product_id: input.product_id,
      unit_name: input.unit_name,
      factor_to_base: input.factor_to_base,
      base_unit_name: input.base_unit_name,
      confidence: conf,
    });
  }

  let correctedLater = false;
  if (existingIdx >= 0) {
    const prev = mem.product_aliases[existingIdx];
    correctedLater = prev.product_id !== input.product_id || prev.normalized_alias !== normalized;
    mem.product_aliases[existingIdx] = {
      ...prev,
      alias,
      normalized_alias: normalized,
      product_id: input.product_id,
      product_name_snapshot: input.product_name,
      unit_rule: unitRule ?? prev.unit_rule,
      confidence: correctedLater ? 'corrected' : conf,
      confirm_count: isConfirmedMemoryConfidence(conf) ? prev.confirm_count + 1 : prev.confirm_count,
      updated_at: now,
    };
  } else {
    mem.product_aliases.unshift({
      id: `vpa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      store_id: storeId,
      alias,
      normalized_alias: normalized,
      product_id: input.product_id,
      product_name_snapshot: input.product_name,
      unit_rule: unitRule,
      confidence: conf,
      confirm_count: isConfirmedMemoryConfidence(conf) ? 1 : 0,
      source: input.source || 'manual_teach',
      created_at: now,
      updated_at: now,
    });
  }

  resolveMatchingUnknown(mem, normalized, `منتج: ${input.product_name}`);
  pushLog(mem, {
    term: alias,
    meaning_ar: `المنتج: ${input.product_name}${unitRule ? ` (${unitRule.unit_name} = ${unitRule.factor_to_base})` : ''}`,
    target_type: 'product',
    source: input.source || 'manual_teach',
    manually_confirmed: conf === 'manual_confirmed',
    corrected_later: correctedLater,
  });
  return saveStoreVoiceMemory(mem);
}

function upsertProductUnitRuleInMem(
  mem: VoiceStoreMemory,
  input: {
    product_id: number;
    unit_name: string;
    factor_to_base: number;
    base_unit_name?: string;
    confidence: VoiceMemoryConfidence;
  },
): VoiceUnitConversionRule {
  const unitName = input.unit_name.trim();
  const normUnit = normalizeMemoryKey(unitName);
  const now = new Date().toISOString();
  const rules = mem.product_unit_rules[input.product_id] || [];
  const idx = rules.findIndex((r) => r.normalized_unit === normUnit);
  const rule: VoiceUnitConversionRule = {
    id: idx >= 0 ? rules[idx].id : `vur_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    unit_name: unitName,
    normalized_unit: normUnit,
    factor_to_base: input.factor_to_base,
    base_unit_name: input.base_unit_name,
    confidence: idx >= 0 && rules[idx].factor_to_base !== input.factor_to_base ? 'corrected' : input.confidence,
    updated_at: now,
  };
  if (idx >= 0) rules[idx] = rule;
  else rules.push(rule);
  mem.product_unit_rules[input.product_id] = rules;
  return rule;
}

export function upsertProductUnitRule(
  storeId: number,
  productId: number,
  productName: string,
  unitName: string,
  factorToBase: number,
  baseUnitName?: string,
  confidence: VoiceMemoryConfidence = 'manual_confirmed',
): VoiceStoreMemory {
  if (!unitName.trim() || !Number.isFinite(factorToBase) || factorToBase <= 0) {
    throw new Error('معامل التحويل يجب أن يكون رقماً أكبر من صفر.');
  }
  const mem = loadStoreVoiceMemory(storeId);
  const rule = upsertProductUnitRuleInMem(mem, {
    product_id: productId,
    unit_name: unitName,
    factor_to_base: factorToBase,
    base_unit_name: baseUnitName,
    confidence,
  });
  resolveMatchingUnknown(mem, rule.normalized_unit, `${unitName} = ${factorToBase} لـ ${productName}`);
  pushLog(mem, {
    term: `${unitName} (${productName})`,
    meaning_ar: `1 ${unitName} = ${factorToBase} ${baseUnitName || 'وحدة أساسية'}`,
    target_type: 'unit',
    source: 'manual_teach',
    manually_confirmed: confidence === 'manual_confirmed',
    corrected_later: rule.confidence === 'corrected',
  });
  return saveStoreVoiceMemory(mem);
}

export function getConfirmedUnitConversionFactor(
  mem: VoiceStoreMemory | undefined,
  productId: number | null,
  unitName: string,
): number | null {
  if (!mem || !productId || !unitName) return null;
  const normU = normalizeMemoryKey(unitName);
  const rules = mem.product_unit_rules[productId] || [];
  const hit = rules.find((r) => r.normalized_unit === normU && isConfirmedMemoryConfidence(r.confidence));
  return hit && hit.factor_to_base > 0 ? hit.factor_to_base : null;
}

export function deleteProductAlias(storeId: number, aliasId: string): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  const target = mem.product_aliases.find((a) => a.id === aliasId);
  mem.product_aliases = mem.product_aliases.filter((a) => a.id !== aliasId);
  if (target) {
    pushLog(mem, {
      term: target.alias,
      meaning_ar: `حذف ربط المنتج: ${target.product_name_snapshot}`,
      target_type: 'product',
      source: 'user_delete',
      manually_confirmed: true,
      corrected_later: false,
    });
  }
  return saveStoreVoiceMemory(mem);
}

export function setProductAliasConfidence(
  storeId: number,
  aliasId: string,
  confidence: VoiceMemoryConfidence,
): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  const item = mem.product_aliases.find((a) => a.id === aliasId);
  if (!item) return mem;
  item.confidence = confidence;
  if (isConfirmedMemoryConfidence(confidence)) item.confirm_count += 1;
  item.updated_at = new Date().toISOString();
  pushLog(mem, {
    term: item.alias,
    meaning_ar: `${VOICE_MEMORY_CONFIDENCE_AR[confidence]} (${item.product_name_snapshot})`,
    target_type: 'product',
    source: confidence === 'rejected' ? 'user_reject' : 'user_confirm',
    manually_confirmed: confidence === 'manual_confirmed',
    corrected_later: confidence === 'corrected',
  });
  return saveStoreVoiceMemory(mem);
}

// --- Customer Aliases ---
export function upsertCustomerAlias(
  storeId: number,
  input: {
    id?: string;
    alias: string;
    customer_id: number;
    customer_name: string;
    confidence?: VoiceMemoryConfidence;
    source?: VoiceCustomerAlias['source'];
  },
): VoiceStoreMemory {
  const alias = input.alias.trim();
  const normalized = normalizeMemoryKey(alias);
  if (!normalized) throw new Error('اللقب أو الاسم البديل فارغ.');
  const mem = loadStoreVoiceMemory(storeId);
  const now = new Date().toISOString();
  const conf: VoiceMemoryConfidence = input.confidence || 'manual_confirmed';
  const existingIdx = mem.customer_aliases.findIndex(
    (a) => (input.id && a.id === input.id) || (a.normalized_alias === normalized && a.customer_id === input.customer_id),
  );
  let correctedLater = false;
  if (existingIdx >= 0) {
    const prev = mem.customer_aliases[existingIdx];
    correctedLater = prev.customer_id !== input.customer_id || prev.normalized_alias !== normalized;
    mem.customer_aliases[existingIdx] = {
      ...prev,
      alias,
      normalized_alias: normalized,
      customer_id: input.customer_id,
      customer_name_snapshot: input.customer_name,
      confidence: correctedLater ? 'corrected' : conf,
      confirm_count: isConfirmedMemoryConfidence(conf) ? prev.confirm_count + 1 : prev.confirm_count,
      updated_at: now,
    };
  } else {
    mem.customer_aliases.unshift({
      id: `vca_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      store_id: storeId,
      alias,
      normalized_alias: normalized,
      customer_id: input.customer_id,
      customer_name_snapshot: input.customer_name,
      confidence: conf,
      confirm_count: isConfirmedMemoryConfidence(conf) ? 1 : 0,
      source: input.source || 'manual_teach',
      created_at: now,
      updated_at: now,
    });
  }
  resolveMatchingUnknown(mem, normalized, `عميل: ${input.customer_name}`);
  pushLog(mem, {
    term: alias,
    meaning_ar: `العميل: ${input.customer_name}`,
    target_type: 'customer',
    source: input.source || 'manual_teach',
    manually_confirmed: conf === 'manual_confirmed',
    corrected_later: correctedLater,
  });
  return saveStoreVoiceMemory(mem);
}

export function deleteCustomerAlias(storeId: number, aliasId: string): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  const target = mem.customer_aliases.find((a) => a.id === aliasId);
  mem.customer_aliases = mem.customer_aliases.filter((a) => a.id !== aliasId);
  if (target) {
    pushLog(mem, {
      term: target.alias,
      meaning_ar: `حذف ربط العميل: ${target.customer_name_snapshot}`,
      target_type: 'customer',
      source: 'user_delete',
      manually_confirmed: true,
      corrected_later: false,
    });
  }
  return saveStoreVoiceMemory(mem);
}

// --- Suppliers & Supplier Aliases (local memory only; never mutates DatabaseState!) ---
export function upsertSupplier(
  storeId: number,
  input: { id?: string; name: string; notes?: string; linked_product_ids?: number[] },
): { memory: VoiceStoreMemory; supplier: VoiceSupplierRecord } {
  const name = input.name.trim();
  const norm = normalizeMemoryKey(name);
  if (!norm) throw new Error('اسم المورد فارغ.');
  const mem = loadStoreVoiceMemory(storeId);
  const now = new Date().toISOString();
  const existing = mem.suppliers.find((s) => (input.id && s.id === input.id) || s.normalized_name === norm);
  let supplier: VoiceSupplierRecord;
  if (existing) {
    existing.name = name;
    existing.normalized_name = norm;
    if (input.notes !== undefined) existing.notes = input.notes;
    if (input.linked_product_ids) existing.linked_product_ids = input.linked_product_ids;
    existing.updated_at = now;
    supplier = existing;
  } else {
    supplier = {
      id: `vsup_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      store_id: storeId,
      name,
      normalized_name: norm,
      linked_product_ids: input.linked_product_ids || [],
      notes: input.notes || '',
      created_at: now,
      updated_at: now,
    };
    mem.suppliers.unshift(supplier);
  }
  mem.incremental_index.suppliers[supplier.id] = {
    id: supplier.id,
    signature: `${supplier.name}|${supplier.linked_product_ids.join(',')}`,
    name: supplier.name,
    normalized: norm,
    tokens: makeTokens(norm),
  };
  return { memory: saveStoreVoiceMemory(mem), supplier };
}

export function upsertSupplierAlias(
  storeId: number,
  input: {
    alias: string;
    supplier_name: string;
    supplier_id?: string;
    confidence?: VoiceMemoryConfidence;
    source?: VoiceSupplierAlias['source'];
  },
): VoiceStoreMemory {
  const alias = input.alias.trim();
  const normalized = normalizeMemoryKey(alias);
  if (!normalized) throw new Error('الاسم البديل للمورد فارغ.');
  const ensured = upsertSupplier(storeId, { id: input.supplier_id, name: input.supplier_name });
  const mem = loadStoreVoiceMemory(storeId);
  const now = new Date().toISOString();
  const conf: VoiceMemoryConfidence = input.confidence || 'manual_confirmed';
  const existingIdx = mem.supplier_aliases.findIndex(
    (a) => a.normalized_alias === normalized && a.supplier_id === ensured.supplier.id,
  );
  if (existingIdx >= 0) {
    mem.supplier_aliases[existingIdx] = {
      ...mem.supplier_aliases[existingIdx],
      alias,
      supplier_name_snapshot: ensured.supplier.name,
      confidence: conf,
      confirm_count: isConfirmedMemoryConfidence(conf)
        ? mem.supplier_aliases[existingIdx].confirm_count + 1
        : mem.supplier_aliases[existingIdx].confirm_count,
      updated_at: now,
    };
  } else {
    mem.supplier_aliases.unshift({
      id: `vsa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      store_id: storeId,
      alias,
      normalized_alias: normalized,
      supplier_id: ensured.supplier.id,
      supplier_name_snapshot: ensured.supplier.name,
      confidence: conf,
      confirm_count: isConfirmedMemoryConfidence(conf) ? 1 : 0,
      source: input.source || 'manual_teach',
      created_at: now,
      updated_at: now,
    });
  }
  resolveMatchingUnknown(mem, normalized, `مورد: ${ensured.supplier.name}`);
  pushLog(mem, {
    term: alias,
    meaning_ar: `المورد: ${ensured.supplier.name}`,
    target_type: 'supplier',
    source: input.source || 'manual_teach',
    manually_confirmed: conf === 'manual_confirmed',
    corrected_later: false,
  });
  return saveStoreVoiceMemory(mem);
}

export function deleteSupplierAlias(storeId: number, aliasId: string): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  const target = mem.supplier_aliases.find((a) => a.id === aliasId);
  mem.supplier_aliases = mem.supplier_aliases.filter((a) => a.id !== aliasId);
  if (target) {
    pushLog(mem, {
      term: target.alias,
      meaning_ar: `حذف ربط المورد: ${target.supplier_name_snapshot}`,
      target_type: 'supplier',
      source: 'user_delete',
      manually_confirmed: true,
      corrected_later: false,
    });
  }
  return saveStoreVoiceMemory(mem);
}

// --- Custom Commercial Terms ---
export function upsertCustomTerm(
  storeId: number,
  input: {
    id?: string;
    term: string;
    meaning_ar: string;
    operation_type?: VoiceOperationType | null;
    category?: string;
    unit?: string;
    region?: YemeniRegion | null;
    confidence?: VoiceMemoryConfidence;
    source?: VoiceCustomTerm['source'];
  },
): VoiceStoreMemory {
  const term = input.term.trim();
  const normalized = normalizeMemoryKey(term);
  if (!normalized) throw new Error('المصطلح فارغ.');
  const mem = loadStoreVoiceMemory(storeId);
  const now = new Date().toISOString();
  const conf: VoiceMemoryConfidence = input.confidence || 'manual_confirmed';
  const existingIdx = mem.custom_terms.findIndex(
    (t) => (input.id && t.id === input.id) || t.normalized_term === normalized,
  );
  let correctedLater = false;
  if (existingIdx >= 0) {
    const prev = mem.custom_terms[existingIdx];
    correctedLater = prev.meaning_ar !== input.meaning_ar || prev.operation_type !== input.operation_type;
    mem.custom_terms[existingIdx] = {
      ...prev,
      term,
      normalized_term: normalized,
      meaning_ar: input.meaning_ar.trim(),
      operation_type: input.operation_type ?? prev.operation_type ?? null,
      category: input.category ?? prev.category,
      unit: input.unit ?? prev.unit,
      region: input.region ?? prev.region ?? null,
      confidence: correctedLater ? 'corrected' : conf,
      confirm_count: isConfirmedMemoryConfidence(conf) ? prev.confirm_count + 1 : prev.confirm_count,
      updated_at: now,
    };
  } else {
    mem.custom_terms.unshift({
      id: `vct_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      store_id: storeId,
      term,
      normalized_term: normalized,
      meaning_ar: input.meaning_ar.trim(),
      operation_type: input.operation_type ?? null,
      category: input.category,
      unit: input.unit,
      region: input.region ?? mem.preferred_region ?? null,
      confidence: conf,
      confirm_count: isConfirmedMemoryConfidence(conf) ? 1 : 0,
      source: input.source || 'manual_teach',
      created_at: now,
      updated_at: now,
    });
  }
  resolveMatchingUnknown(mem, normalized, input.meaning_ar.trim());
  pushLog(mem, {
    term,
    meaning_ar: input.meaning_ar.trim(),
    target_type: 'term',
    source: input.source || 'manual_teach',
    manually_confirmed: conf === 'manual_confirmed',
    corrected_later: correctedLater,
  });
  return saveStoreVoiceMemory(mem);
}

export function deleteCustomTerm(storeId: number, termId: string): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  const target = mem.custom_terms.find((t) => t.id === termId);
  mem.custom_terms = mem.custom_terms.filter((t) => t.id !== termId);
  if (target) {
    pushLog(mem, {
      term: target.term,
      meaning_ar: `حذف المصطلح: ${target.meaning_ar}`,
      target_type: 'term',
      source: 'user_delete',
      manually_confirmed: true,
      corrected_later: false,
    });
  }
  return saveStoreVoiceMemory(mem);
}

export function setCustomTermConfidence(
  storeId: number,
  termId: string,
  confidence: VoiceMemoryConfidence,
): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  const item = mem.custom_terms.find((t) => t.id === termId);
  if (!item) return mem;
  item.confidence = confidence;
  if (isConfirmedMemoryConfidence(confidence)) item.confirm_count += 1;
  item.updated_at = new Date().toISOString();
  pushLog(mem, {
    term: item.term,
    meaning_ar: `${VOICE_MEMORY_CONFIDENCE_AR[confidence]} (${item.meaning_ar})`,
    target_type: 'term',
    source: confidence === 'rejected' ? 'user_reject' : 'user_confirm',
    manually_confirmed: confidence === 'manual_confirmed',
    corrected_later: confidence === 'corrected',
  });
  return saveStoreVoiceMemory(mem);
}

// --- Unknown Terms Tracking & «علّمني هذا المصطلح» ---
function resolveMatchingUnknown(mem: VoiceStoreMemory, normalized: string, note: string): void {
  for (const u of mem.unknown_terms) {
    if (u.normalized_term === normalized) {
      u.resolved = true;
      u.resolved_note = note;
    }
  }
}

export function recordUnknownTerms(
  storeId: number,
  items: Array<{ term: string; snippet: string }>,
): void {
  if (!items.length) return;
  const mem = loadStoreVoiceMemory(storeId);
  const now = new Date().toISOString();
  let changed = false;

  for (const it of items) {
    const clean = it.term.trim();
    const norm = normalizeMemoryKey(clean);
    if (!norm || norm.length < 2) continue;
    // Skip if already learned as confirmed alias/term
    const alreadyKnown =
      mem.product_aliases.some((a) => a.normalized_alias === norm && isConfirmedMemoryConfidence(a.confidence)) ||
      mem.customer_aliases.some((a) => a.normalized_alias === norm && isConfirmedMemoryConfidence(a.confidence)) ||
      mem.supplier_aliases.some((a) => a.normalized_alias === norm && isConfirmedMemoryConfidence(a.confidence)) ||
      mem.custom_terms.some((t) => t.normalized_term === norm && isConfirmedMemoryConfidence(t.confidence));
    if (alreadyKnown) continue;

    const existing = mem.unknown_terms.find((u) => u.normalized_term === norm);
    if (existing) {
      if (!existing.resolved) {
        existing.occurrences += 1;
        existing.last_seen_at = now;
        existing.sample_snippet = it.snippet.slice(0, 140);
        changed = true;
      }
    } else {
      mem.unknown_terms.unshift({
        id: `vunk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        store_id: storeId,
        term: clean,
        normalized_term: norm,
        sample_snippet: it.snippet.slice(0, 140),
        occurrences: 1,
        first_seen_at: now,
        last_seen_at: now,
        resolved: false,
      });
      changed = true;
    }
  }
  if (changed) {
    if (mem.unknown_terms.length > 150) {
      mem.unknown_terms = mem.unknown_terms.slice(0, 150);
    }
    saveStoreVoiceMemory(mem);
  }
}

export function deleteUnknownTerm(storeId: number, unknownId: string): VoiceStoreMemory {
  const mem = loadStoreVoiceMemory(storeId);
  mem.unknown_terms = mem.unknown_terms.filter((u) => u.id !== unknownId);
  return saveStoreVoiceMemory(mem);
}

/**
 * Safe learning from an explicit user draft correction (e.g. user picked the right product,
 * customer, or supplier for a raw spoken name and clicked save/approve with learning enabled).
 * Never overwrites temporary price/quantity edits as permanent rules!
 */
export function learnFromDraftCorrection(
  storeId: number,
  params: {
    rawProduct?: string;
    productId?: number | null;
    productName?: string;
    rawCustomer?: string;
    customerId?: number | null;
    customerName?: string;
    rawSupplier?: string;
    supplierName?: string;
    unitName?: string;
    factorToBase?: number;
    confidence?: VoiceMemoryConfidence;
  },
): void {
  const conf = params.confidence || 'first_confirm';
  if (params.rawProduct && params.productId && params.productName) {
    const rawNorm = normalizeMemoryKey(params.rawProduct);
    const prodNorm = normalizeMemoryKey(params.productName);
    if (rawNorm && rawNorm !== prodNorm) {
      upsertProductAlias(storeId, {
        alias: params.rawProduct,
        product_id: params.productId,
        product_name: params.productName,
        confidence: conf,
        source: 'draft_correction',
        unit_name: params.unitName,
        factor_to_base: params.factorToBase,
      });
    } else if (params.unitName && params.factorToBase && params.factorToBase > 0) {
      upsertProductUnitRule(storeId, params.productId, params.productName, params.unitName, params.factorToBase, undefined, conf);
    }
  }
  if (params.rawCustomer && params.customerId && params.customerName) {
    const rawNorm = normalizeMemoryKey(params.rawCustomer);
    const custNorm = normalizeMemoryKey(params.customerName);
    if (rawNorm && rawNorm !== custNorm) {
      upsertCustomerAlias(storeId, {
        alias: params.rawCustomer,
        customer_id: params.customerId,
        customer_name: params.customerName,
        confidence: conf,
        source: 'draft_correction',
      });
    }
  }
  if (params.rawSupplier && params.supplierName) {
    upsertSupplierAlias(storeId, {
      alias: params.rawSupplier,
      supplier_name: params.supplierName,
      confidence: conf,
      source: 'draft_correction',
    });
  }
}

/**
 * Resets ONLY this store's Voice Assistant learning memory.
 * NEVER touches store products, customers, sales, debts, expenses, or other stores' memory!
 */
export function resetStoreVoiceMemory(storeId: number): VoiceStoreMemory {
  const empty = makeEmptyMemory(storeId);
  pushLog(empty, {
    term: 'إعادة ضبط الذاكرة',
    meaning_ar: 'تم مسح ذاكرة المساعد الذكي لهذا المتجر فقط دون المساس ببيانات المتجر.',
    target_type: 'reset',
    source: 'system_reset',
    manually_confirmed: true,
    corrected_later: false,
  });
  return saveStoreVoiceMemory(empty);
}

/** Count unresolved unknown terms for subtle badge display in VoiceLedgerScreen. */
export function getUnresolvedUnknownTermsCount(storeId: number): number {
  return loadStoreVoiceMemory(storeId).unknown_terms.filter((u) => !u.resolved).length;
}

// --- Storage & Cleanup Policy (Section 32 of spec) ---
export const AUDIO_INSPECTION_CYCLE_DAYS = 2;
export const AUDIO_APPROVED_RETENTION_DAYS = 5;

export interface VoiceCleanupReport {
  /** Analyzed recordings due for the 2-day inspection review. */
  dueForInspection: VoiceRecording[];
  /** Approved-only recordings whose audio is >= 5 days old and eligible for user-approved deletion. */
  eligibleForDeletion: VoiceRecording[];
  /** Recordings protected because they still have unapproved drafts. */
  protectedWithPendingDrafts: number;
}

export function evaluateAudioCleanupPolicy(
  recordings: VoiceRecording[],
  nowMs = Date.now(),
): VoiceCleanupReport {
  const dayMs = 24 * 60 * 60 * 1000;
  const dueForInspection: VoiceRecording[] = [];
  const eligibleForDeletion: VoiceRecording[] = [];
  let protectedWithPendingDrafts = 0;

  for (const r of recordings) {
    const hasAudio = !r.local_audio_deleted && Boolean(r.has_web_audio || (r.file_path && !r.file_path.startsWith('idb:')));
    if (r.pending_review_count > 0) {
      if (hasAudio) protectedWithPendingDrafts++;
      continue;
    }

    const analyzedAtMs = r.last_analyzed_at ? Date.parse(r.last_analyzed_at) : NaN;
    if (Number.isFinite(analyzedAtMs) && nowMs - analyzedAtMs >= AUDIO_INSPECTION_CYCLE_DAYS * dayMs) {
      dueForInspection.push(r);
    }

    if (!hasAudio) continue;
    // Only recordings with >=1 approved draft and 0 pending drafts can ever be eligible after 5 full days!
    if (r.draft_count > 0 && r.approved_count > 0 && r.pending_review_count === 0) {
      const refIso = r.all_approved_at || r.updated_at || r.created_at;
      const refMs = Date.parse(refIso);
      if (Number.isFinite(refMs) && nowMs - refMs >= AUDIO_APPROVED_RETENTION_DAYS * dayMs) {
        eligibleForDeletion.push(r);
      }
    }
  }

  return { dueForInspection, eligibleForDeletion, protectedWithPendingDrafts };
}
