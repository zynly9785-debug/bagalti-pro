/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Unit & Integration Test Suite for Phase 2:
 * Yemeni Commercial Brain & Store-Isolated Learning Memory
 * (Sections 27, 28, 29, 31, 32 of engineering spec).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractVoiceDraftsFromTranscript,
  parseArabicNumberPhrase,
} from './voiceYemeniParser.ts';
import {
  deleteCustomerAlias,
  deleteProductAlias,
  deleteSupplierAlias,
  evaluateAudioCleanupPolicy,
  loadStoreVoiceMemory,
  recordUnknownTerms,
  resetStoreVoiceMemory,
  setProductAliasConfidence,
  syncStoreIndexIncremental,
  upsertCustomTerm,
  upsertCustomerAlias,
  upsertProductAlias,
  upsertProductUnitRule,
  upsertSupplierAlias,
} from './voiceStoreMemory.ts';
import { getLexiconStats, YEMENI_UNITS } from '../data/yemeniCommercialLexicon.ts';
import { validateVoiceDraft } from '../utils/voiceAccountingMath.ts';
import type { Customer, Product } from '../types/index.ts';
import type { VoiceRecording } from '../types/voiceLedger.ts';

function makeProduct(overrides: Partial<Product> & { id: number; store_id: number; name: string }): Product {
  return {
    barcode: '',
    unit_type: 'كرتون',
    cost_price: 2000,
    sale_price: 2400,
    quantity: 20,
    min_stock: 2,
    is_active: 1,
    ...overrides,
  };
}

function makeCustomer(overrides: Partial<Customer> & { id: number; store_id: number; name: string }): Customer {
  return {
    phone: '777000000',
    total_debt: 1000,
    status: 'active',
    credit_limit: 50000,
    allow_credit_override: false,
    ...overrides,
  };
}

const STORE_1_PRODUCTS: Product[] = [
  makeProduct({ id: 1, store_id: 1, name: 'زيت نباتي 1 لتر أزرق', unit_type: 'كرتون', cost_price: 2000, sale_price: 2400, quantity: 30 }),
  makeProduct({ id: 2, store_id: 1, name: 'سكر السعيد', unit_type: 'كرتون', cost_price: 900, sale_price: 1000, quantity: 25 }),
  makeProduct({ id: 3, store_id: 1, name: 'تايد كبير 3 كيلو', unit_type: 'كرتون', cost_price: 3000, sale_price: 3500, quantity: 10 }),
  makeProduct({ id: 4, store_id: 1, name: 'تايد صغير 500 جرام', unit_type: 'قطعة', cost_price: 400, sale_price: 500, quantity: 40 }),
  makeProduct({ id: 5, store_id: 1, name: 'بيبسي علب', unit_type: 'كرتون', cost_price: 1800, sale_price: 2100, quantity: 15 }),
  makeProduct({ id: 6, store_id: 1, name: 'إندومي شعيرية', unit_type: 'كرتون', cost_price: 1200, sale_price: 1500, quantity: 12 }),
];

const STORE_2_PRODUCTS: Product[] = [
  makeProduct({ id: 101, store_id: 2, name: 'زيت ذرة أحمر عائلي', unit_type: 'كرتون', cost_price: 2500, sale_price: 2900, quantity: 10 }),
];

const STORE_1_CUSTOMERS: Customer[] = [
  makeCustomer({ id: 11, store_id: 1, name: 'أحمد صالح', phone: '777111111', total_debt: 4000 }),
  makeCustomer({ id: 12, store_id: 1, name: 'أحمد ناصر', phone: '777222222', total_debt: 2000 }),
  makeCustomer({ id: 13, store_id: 1, name: 'محمد علي', phone: '777333333', total_debt: 5000 }),
];

const STORE_2_CUSTOMERS: Customer[] = [
  makeCustomer({ id: 201, store_id: 2, name: 'خالد سيف', phone: '733999999', total_debt: 0 }),
];

// --- 1. Yemeni Numbers (Section 10) ---
test('Yemeni compound, fraction, and subtractive numbers parse accurately', () => {
  assert.equal(parseArabicNumberPhrase('نص ألف'), 500);
  assert.equal(parseArabicNumberPhrase('نصف ألف'), 500);
  assert.equal(parseArabicNumberPhrase('ألف ونص'), 1500);
  assert.equal(parseArabicNumberPhrase('ألفين ونص'), 2500);
  assert.equal(parseArabicNumberPhrase('ربع ألف'), 250);
  assert.equal(parseArabicNumberPhrase('مئتين وخمسين'), 250);
  assert.equal(parseArabicNumberPhrase('ثلاثة آلاف ومئتين'), 3200);
  assert.equal(parseArabicNumberPhrase('عشرة آلاف إلا مئة'), 9900);
  assert.equal(parseArabicNumberPhrase('خمسة آلاف إلا خمسمائة'), 4500);
  assert.equal(parseArabicNumberPhrase('مئة ألف'), 100000);
});

// --- 2. Lexicon & Units (Sections 3–9) ---
test('Lexicon includes Yemeni units and NEVER hardcodes carton=24', () => {
  const stats = getLexiconStats();
  assert.ok(stats.salesPhrases >= 30);
  assert.ok(stats.purchasePhrases >= 25);
  assert.ok(stats.debtCollectionPhrases >= 20);
  assert.ok(stats.expenseWithdrawalDepositPhrases >= 20);
  assert.ok(stats.brands >= 12);
  assert.ok(stats.units >= 24);
  for (const u of YEMENI_UNITS) {
    assert.ok(!('defaultFactor' in u), `Unit ${u.canonical} must not have a hardcoded defaultFactor`);
  }

  // Without a product-specific rule in store memory, applied_conversion_factor MUST remain null!
  const drafts = extractVoiceDraftsFromTranscript({
    storeId: 9001,
    recordingId: 'r_no_factor',
    transcript: 'بعت كرتونين زيت نباتي 1 لتر أزرق الكرتون بألفين وأربعمائة نقداً',
    products: STORE_1_PRODUCTS,
    customers: STORE_1_CUSTOMERS,
  });
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].applied_conversion_factor, null);
});

const withStoreProducts = (list: Product[], storeId: number): Product[] =>
  list.map((p) => ({ ...p, store_id: storeId }));
const withStoreCustomers = (list: Customer[], storeId: number): Customer[] =>
  list.map((c) => ({ ...c, store_id: storeId }));

// --- 3. Dialect Operations & Subtypes (Section 27) ---
test('Distinguishes Yemeni sale/credit/purchase/supplier-payment/collection/return/expense/withdrawal/deposit', () => {
  const storeId = 1;
  resetStoreVoiceMemory(storeId);

  // Cash sale
  const cashSale = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r1',
    transcript: 'بعت كرتونين بيبسي علب الكرتون بألفين ومئة كاش',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(cashSale.operation_type, 'sale');
  assert.equal(cashSale.operation_subtype, 'cash_sale');
  assert.equal(cashSale.payment_method, 'نقداً');
  assert.equal(cashSale.total_amount, 4200);

  // Credit sale with contextual "أخذ" (NOT purchase!)
  const creditSale = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r2',
    transcript: 'أخذ أحمد صالح كرتونين زيت نباتي 1 لتر أزرق على الحساب الكرتون بألفين وأربعمائة',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(creditSale.operation_type, 'sale');
  assert.equal(creditSale.operation_subtype, 'credit_sale');
  assert.equal(creditSale.payment_method, 'آجل');
  assert.equal(creditSale.customer_id, 11);

  // Purchase with remaining balance (does NOT invent payment method!)
  const purchase = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r3',
    transcript: 'اشتريت من التاجر بعشرة آلاف وباقي له خمسة آلاف',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(purchase.operation_type, 'purchase');
  assert.equal(purchase.total_amount, 10000);
  assert.equal(purchase.remaining_amount, 5000);
  assert.equal(purchase.paid_amount, 5000);
  assert.equal(purchase.field_confidence.payment_method, 'needs_review');

  // Supplier payment (MUST NOT be misclassified as purchase or operating expense!)
  const supPay = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r4',
    transcript: 'دفعت للمورد الصنعاني خمسة آلاف ريال',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(supPay.operation_subtype, 'supplier_payment');
  assert.notEqual(supPay.operation_type, 'purchase');
  assert.notEqual(supPay.operation_type, 'expense');

  // Old debt collection
  const coll = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r5',
    transcript: 'محمد علي صفى حسابه ودفع خمسة آلاف',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(coll.operation_type, 'collection');
  assert.equal(coll.operation_subtype, 'full_settlement');
  assert.equal(coll.customer_id, 13);
  assert.equal(coll.total_amount, 5000);

  // Return (never treated as sale!)
  const ret = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r6',
    transcript: 'رجع لي البضاعة',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(ret.operation_subtype, 'customer_return');
  assert.ok((ret.unresolved_fields || []).includes('original_sale_ref'));

  // Expense vs personal withdrawal vs deposit
  const exp = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r7',
    transcript: 'صرفت خمسمائة ريال أجرة نقل',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(exp.operation_type, 'expense');
  assert.equal(exp.operation_subtype, 'operating_expense');

  const wd = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r8',
    transcript: 'سحبت ألفين حق البيت',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(wd.operation_type, 'withdrawal');
  assert.equal(wd.operation_subtype, 'personal_withdrawal');

  const dep = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r9',
    transcript: 'أودعت عشرة آلاف دخل الصندوق',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.equal(dep.operation_subtype, 'cash_deposit');
  assert.notEqual(dep.operation_type, 'expense');

  // Multi-operation sentence from Section 20
  const multi = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'r10',
    transcript: 'بعت لأحمد صالح ثلاثة كراتين زيت نباتي 1 لتر أزرق، ومحمد علي أخذ كيسين سكر السعيد على الحساب، ودفعت خمسمائة ريال أجرة نقل',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  });
  assert.equal(multi.length, 3);
  assert.equal(multi[0].operation_type, 'sale');
  assert.equal(multi[1].operation_type, 'sale');
  assert.equal(multi[1].payment_method, 'آجل');
  assert.equal(multi[2].operation_type, 'expense');
});

// --- 4. Brand Variant Ambiguity & Multi-Customer Ambiguity (Sections 8, 14, 18) ---
test('Brand variants and duplicate customer names NEVER auto-guess the first match', () => {
  const storeId = 9003;
  const prods = withStoreProducts(STORE_1_PRODUCTS, storeId);
  const custs = withStoreCustomers(STORE_1_CUSTOMERS, storeId);

  // "تيد" variant matches BOTH "تايد كبير" and "تايد صغير" -> MUST require user selection!
  const tide = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'rb1',
    transcript: 'بعت كرتون تيد بثلاثة آلاف',
    products: prods, customers: custs,
  })[0];
  assert.equal(tide.product_id, null);
  assert.equal(tide.field_confidence.product, 'needs_review');
  assert.ok(tide.product_candidates.length >= 2);

  // "أحمد" matches BOTH "أحمد صالح" and "أحمد ناصر" -> MUST ask user!
  const ahmed = extractVoiceDraftsFromTranscript({
    storeId, recordingId: 'rb2',
    transcript: 'أخذ أحمد كرتونين زيت نباتي 1 لتر أزرق على الحساب',
    products: prods, customers: custs,
  })[0];
  assert.equal(ahmed.customer_id, null);
  assert.ok(ahmed.customer_candidates.length >= 2);
});

// --- 5. Ambiguous Phrases Demand Clarification (Section 18) ---
test('Ambiguous phrases block auto-approval and ask for clarification', () => {
  const amb1 = extractVoiceDraftsFromTranscript({
    storeId: 9004, recordingId: 'ra1',
    transcript: 'أخذ محمد خمسة بثلاثة آلاف',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.ok((amb1.unresolved_fields || []).includes('unit'));
  assert.ok((amb1.unresolved_fields || []).includes('price_type'));
  const val1 = validateVoiceDraft(amb1, { products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS });
  assert.equal(val1.canApprove, false);

  const amb2 = extractVoiceDraftsFromTranscript({
    storeId: 9004, recordingId: 'ra2',
    transcript: 'دفعت له ألفين',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.ok((amb2.unresolved_fields || []).includes('purpose'));
  const val2 = validateVoiceDraft(amb2, { products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS });
  assert.equal(val2.canApprove, false);

  const amb3 = extractVoiceDraftsFromTranscript({
    storeId: 9004, recordingId: 'ra3',
    transcript: 'أخذ من الصندوق ألفين',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
  })[0];
  assert.ok((amb3.unresolved_fields || []).includes('reason'));
  const val3 = validateVoiceDraft(amb3, { products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS });
  assert.equal(val3.canApprove, false);
});

// --- 6. Store-Isolated Learning Memory — ALL 10 Requirements (Section 28) ---
test('Store memory learns, recalls, persists, edits, deletes, resets safely, and strictly isolates stores', () => {
  const s1 = 1;
  const s2 = 2;
  resetStoreVoiceMemory(s1);
  resetStoreVoiceMemory(s2);

  // 1. Learn product alias + product-specific unit rule (12, NOT 24!) for Store 1
  upsertProductAlias(s1, {
    alias: 'الزيت الأزرق',
    product_id: 1,
    product_name: 'زيت نباتي 1 لتر أزرق',
    unit_name: 'كرتون',
    factor_to_base: 12,
    confidence: 'manual_confirmed',
  });
  // Learn customer alias for Store 1
  upsertCustomerAlias(s1, {
    alias: 'أبو محمد',
    customer_id: 11,
    customer_name: 'أحمد صالح',
    confidence: 'manual_confirmed',
  });
  // Learn supplier alias for Store 1
  upsertSupplierAlias(s1, {
    alias: 'التاجر أبو علي',
    supplier_name: 'مؤسسة الصنعاني للجملة',
    confidence: 'manual_confirmed',
  });
  // Learn custom term for Store 1
  upsertCustomTerm(s1, {
    term: 'تصفية الدفتر',
    meaning_ar: 'تحصيل دين سابق',
    operation_type: 'collection',
    confidence: 'manual_confirmed',
  });

  // 2 & 3. Recall in next recording after fresh loadStoreVoiceMemory (simulates restart)
  const mem1 = loadStoreVoiceMemory(s1);
  const d1 = extractVoiceDraftsFromTranscript({
    storeId: s1, recordingId: 'rm1',
    transcript: 'بعت لأبو محمد كرتونين الزيت الأزرق الكرتون بألفين وأربعمائة على الحساب',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
    storeMemory: mem1,
  })[0];
  assert.equal(d1.product_id, 1);
  assert.equal(d1.customer_id, 11);
  assert.equal(d1.applied_conversion_factor, 12); // custom factor, NOT 24!
  assert.ok((d1.used_memory_term_ids || []).length >= 2);

  const dSup = extractVoiceDraftsFromTranscript({
    storeId: s1, recordingId: 'rm_sup',
    transcript: 'اشتريت من التاجر أبو علي كرتون الزيت الأزرق بألفين',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
    storeMemory: mem1,
  })[0];
  assert.equal(dSup.operation_type, 'purchase');
  assert.equal(dSup.supplier_name, 'مؤسسة الصنعاني للجملة');
  assert.ok(dSup.supplier_id);

  // 4. STRICT CROSS-STORE ISOLATION: Store 2 MUST NOT see Store 1's aliases or factors!
  const mem2 = loadStoreVoiceMemory(s2);
  assert.equal(mem2.product_aliases.length, 0);
  assert.equal(mem2.customer_aliases.length, 0);
  assert.equal(mem2.supplier_aliases.length, 0);
  const d2 = extractVoiceDraftsFromTranscript({
    storeId: s2, recordingId: 'rm2',
    transcript: 'بعت لأبو محمد كرتونين الزيت الأزرق الكرتون بألفين وأربعمائة',
    products: STORE_2_PRODUCTS, customers: STORE_2_CUSTOMERS,
    // Even if someone mistakenly passes Store 1's memory object for Store 2, parser MUST ignore it!
    storeMemory: mem1,
  })[0];
  assert.equal(d2.product_id, null);
  assert.equal(d2.customer_id, null);
  assert.equal(d2.applied_conversion_factor, null);

  // 5. Unconfirmed ('new' / 'suggested') alias MUST NOT auto-select product!
  upsertProductAlias(s1, {
    alias: 'الكرتون الغامض',
    product_id: 2,
    product_name: 'سكر السعيد',
    confidence: 'suggested',
  });
  const unconfDraft = extractVoiceDraftsFromTranscript({
    storeId: s1, recordingId: 'rm_unc',
    transcript: 'بعت كرتون الكرتون الغامض بألف',
    products: STORE_1_PRODUCTS, customers: STORE_1_CUSTOMERS,
    storeMemory: loadStoreVoiceMemory(s1),
  })[0];
  assert.equal(unconfDraft.product_id, null);
  assert.equal(unconfDraft.field_confidence.product, 'needs_review');

  // 6, 7, 8, 9. Edit/confirm/delete terms cleanly
  const aliasId = loadStoreVoiceMemory(s1).product_aliases.find((a) => a.alias === 'الكرتون الغامض')!.id;
  setProductAliasConfidence(s1, aliasId, 'rejected');
  assert.equal(loadStoreVoiceMemory(s1).product_aliases.find((a) => a.id === aliasId)?.confidence, 'rejected');
  deleteProductAlias(s1, aliasId);
  assert.ok(!loadStoreVoiceMemory(s1).product_aliases.some((a) => a.id === aliasId));

  const custAliasId = loadStoreVoiceMemory(s1).customer_aliases[0].id;
  deleteCustomerAlias(s1, custAliasId);
  assert.equal(loadStoreVoiceMemory(s1).customer_aliases.length, 0);

  const supAliasId = loadStoreVoiceMemory(s1).supplier_aliases[0].id;
  deleteSupplierAlias(s1, supAliasId);
  assert.equal(loadStoreVoiceMemory(s1).supplier_aliases.length, 0);

  // 10. Reset ONLY clears memory; external product/customer arrays remain untouched!
  const beforeProdCount = STORE_1_PRODUCTS.length;
  recordUnknownTerms(s1, [{ term: 'شدة', snippet: 'بعت له شدة' }]);
  upsertProductUnitRule(s1, 1, 'زيت نباتي 1 لتر أزرق', 'شدة', 6);
  resetStoreVoiceMemory(s1);
  const afterReset = loadStoreVoiceMemory(s1);
  assert.equal(afterReset.product_aliases.length, 0);
  assert.equal(Object.keys(afterReset.product_unit_rules).length, 0);
  assert.equal(afterReset.unknown_terms.length, 0);
  assert.equal(STORE_1_PRODUCTS.length, beforeProdCount);
});

// --- 7. Incremental Store Index Update (Section 25) ---
test('Incremental index only updates changed/new items without rebuilding unchanged ones', () => {
  const storeId = 9201;
  resetStoreVoiceMemory(storeId);
  const prods = withStoreProducts(STORE_1_PRODUCTS, storeId);
  const custs = withStoreCustomers(STORE_1_CUSTOMERS, storeId);

  const first = syncStoreIndexIncremental(storeId, prods, custs);
  assert.equal(first.addedOrUpdated, prods.length + custs.length);

  // Second sync with zero changes -> 0 delta!
  const second = syncStoreIndexIncremental(storeId, prods, custs);
  assert.equal(second.addedOrUpdated, 0);
  assert.equal(second.removed, 0);

  // Add 1 product -> delta is strictly 1!
  const extended = [...STORE_1_PRODUCTS, makeProduct({ id: 99, store_id: storeId, name: 'عسل سدر' })];
  const third = syncStoreIndexIncremental(storeId, extended.map((p) => ({ ...p, store_id: storeId })), STORE_1_CUSTOMERS.map((c) => ({ ...c, store_id: storeId })));
  assert.ok(third.addedOrUpdated >= 1);
});

// --- 8. Audio Retention / Cleanup Policy (Section 32) ---
test('Audio cleanup protects pending recordings and surfaces only approved >=5-day recordings', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  const dayMs = 24 * 60 * 60 * 1000;
  const baseRec: VoiceRecording = {
    id: 'r', store_id: 1, title: 't', date: '2026-12-20',
    started_at: new Date(now - 6 * dayMs).toISOString(),
    ended_at: new Date(now - 6 * dayMs).toISOString(),
    duration_ms: 5000, file_size_bytes: 20480, file_path: 'a.m4a', mime_type: 'audio/mp4',
    category: 'sales', recording_status: 'completed', transcription_status: 'completed',
    original_transcript: 'x', edited_transcript: 'x', transcript_error: null, extraction_error: null,
    draft_count: 1, approved_count: 1, pending_review_count: 0,
    created_at: new Date(now - 6 * dayMs).toISOString(),
    updated_at: new Date(now - 6 * dayMs).toISOString(),
    last_analyzed_at: new Date(now - 3 * dayMs).toISOString(),
    all_approved_at: new Date(now - 6 * dayMs).toISOString(),
  };

  const recs: VoiceRecording[] = [
    // Eligible: all approved 6 days ago
    { ...baseRec, id: 'eligible_6d' },
    // NOT eligible: approved only 3 days ago (retention = 5 days!)
    { ...baseRec, id: 'recent_3d', all_approved_at: new Date(now - 3 * dayMs).toISOString() },
    // PROTECTED: still has 1 pending draft even though 10 days old!
    { ...baseRec, id: 'pending_10d', pending_review_count: 1, all_approved_at: null, created_at: new Date(now - 10 * dayMs).toISOString() },
  ];

  const report = evaluateAudioCleanupPolicy(recs, now);
  assert.deepEqual(report.eligibleForDeletion.map((r) => r.id), ['eligible_6d']);
  assert.equal(report.protectedWithPendingDrafts, 1);
  assert.equal(report.dueForInspection.length, 2); // eligible_6d + recent_3d analyzed >= 2 days ago
});

// --- 9. Performance Benchmark (Section 31) ---
test('Parser + store memory extraction benchmark stays well under 5ms/utterance', () => {
  const storeId = 9301;
  resetStoreVoiceMemory(storeId);
  upsertProductAlias(storeId, {
    alias: 'الزيت الأزرق',
    product_id: 1,
    product_name: 'زيت نباتي 1 لتر أزرق',
    unit_name: 'كرتون',
    factor_to_base: 12,
    confidence: 'manual_confirmed',
  });
  const mem = loadStoreVoiceMemory(storeId);
  const utterances = [
    'بعت لأحمد صالح كرتونين الزيت الأزرق الكرتون بألفين وأربعمائة على الحساب',
    'أخذ محمد علي كيسين سكر السعيد الكيس بألف كاش',
    'اشتريت من التاجر بعشرة آلاف وباقي له خمسة آلاف',
    'صرفت خمسمائة ريال أجرة نقل',
    'سحبت ألفين حق البيت',
  ];

  const t0 = performance.now();
  const iterations = 100;
  for (let i = 0; i < iterations; i++) {
    for (const u of utterances) {
      extractVoiceDraftsFromTranscript({
        storeId, recordingId: `perf_${i}`,
        transcript: u,
        products: STORE_1_PRODUCTS,
        customers: STORE_1_CUSTOMERS,
        storeMemory: mem,
      });
    }
  }
  const elapsedMs = performance.now() - t0;
  const avgMs = elapsedMs / (iterations * utterances.length);
  console.log(`[BENCH] ${(iterations * utterances.length)} utterances parsed in ${elapsedMs.toFixed(1)}ms (avg ${avgMs.toFixed(3)} ms/utterance)`);
  assert.ok(avgMs < 5, `Expected avg < 5ms, got ${avgMs.toFixed(3)}ms`);
});
