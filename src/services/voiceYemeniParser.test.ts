/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive Unit Tests, Accounting Invariant Tests & Yemeni Dialect Benchmark
 * for Smart Voice Ledger (دفتر التسجيلات الصوتية الذكي).
 *
 * Runs completely in-memory with zero modification to real store data.
 */

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractVoiceDraftsFromTranscript,
  normalizeArabicText,
  parseArabicNumberPhrase,
  splitMultiOperationTranscript,
  validateStructuredLlmPayload,
} from './voiceYemeniParser.ts';
import {
  calculateVoiceDraftTotals,
  validateVoiceDraft,
} from '../utils/voiceAccountingMath.ts';
import {
  approveVoiceDraftAtomically,
  deleteVoiceRecording,
  getVoiceDrafts,
  getVoiceSettings,
  runOfflineExtractionForRecording,
  saveVoiceSettings,
  updateVoiceDraftFields,
  upsertVoiceRecording,
} from './voiceLedgerStore.ts';
import { runOfflineExtractorSelfTest } from './voiceAiEngine.ts';
import { db } from '../db/sqlite-simulation.ts';
import type { Customer, Product } from '../types/index.ts';

const SAMPLE_PRODUCTS: Product[] = [
  { id: 1, store_id: 1, name: 'زيت', barcode: '', unit_type: 'كرتون', cost_price: 2000, sale_price: 2400, quantity: 40, min_stock: 5, is_active: 1 },
  { id: 2, store_id: 1, name: 'سكر', barcode: '', unit_type: 'قطعة', cost_price: 850, sale_price: 1000, quantity: 50, min_stock: 5, is_active: 1 },
  { id: 3, store_id: 1, name: 'دقيق', barcode: '', unit_type: 'قطعة', cost_price: 12000, sale_price: 13500, quantity: 10, min_stock: 2, is_active: 1 },
  { id: 4, store_id: 1, name: 'حليب نيدو', barcode: '', unit_type: 'قطعة', cost_price: 1800, sale_price: 2200, quantity: 20, min_stock: 3, is_active: 1 },
  { id: 5, store_id: 1, name: 'حليب المراعي', barcode: '', unit_type: 'قطعة', cost_price: 400, sale_price: 500, quantity: 30, min_stock: 5, is_active: 1 },
  { id: 6, store_id: 1, name: 'شاي', barcode: '', unit_type: 'كرتون', cost_price: 3000, sale_price: 3500, quantity: 5, min_stock: 2, is_active: 1 },
  { id: 7, store_id: 1, name: 'أرز بسمتي', barcode: '', unit_type: 'قطعة', cost_price: 15000, sale_price: 17000, quantity: 12, min_stock: 2, is_active: 1 },
];

const SAMPLE_CUSTOMERS: Customer[] = [
  { id: 1, store_id: 1, name: 'أحمد', phone: '', total_debt: 2000, credit_limit: 50000 },
  { id: 2, store_id: 1, name: 'محمد', phone: '', total_debt: 5000, credit_limit: 50000 },
  { id: 3, store_id: 1, name: 'علي الصنعاني', phone: '', total_debt: 3000, credit_limit: 50000 },
  { id: 4, store_id: 1, name: 'علي الحضرمي', phone: '', total_debt: 1000, credit_limit: 50000 },
  { id: 5, store_id: 1, name: 'سالم', phone: '', total_debt: 49500, credit_limit: 50000 },
];

const INITIAL_DB_BACKUP = db.getRawState();
after(() => {
  db.restoreFromRawState(INITIAL_DB_BACKUP);
});

describe('Arabic & Yemeni Number Normalization', () => {
  it('normalizes eastern digits and diacritics', () => {
    assert.equal(normalizeArabicText('٢٥٠٠ رِيالْ'), '2500 ريال');
  });

  it('parses spoken compound Arabic numbers accurately', () => {
    assert.equal(parseArabicNumberPhrase('ثلاثة'), 3);
    assert.equal(parseArabicNumberPhrase('ألفين وأربعمائة'), 2400);
    assert.equal(parseArabicNumberPhrase('ألفين واربعمية'), 2400);
    assert.equal(parseArabicNumberPhrase('خمسمائة'), 500);
    assert.equal(parseArabicNumberPhrase('خمسمية'), 500);
    assert.equal(parseArabicNumberPhrase('ألف'), 1000);
    assert.equal(parseArabicNumberPhrase('عشرة آلاف'), 10000);
    assert.equal(parseArabicNumberPhrase('نص'), 0.5);
    assert.equal(parseArabicNumberPhrase('ربع'), 0.25);
    assert.equal(parseArabicNumberPhrase('٣ كراتين'), 3);
  });
});

describe('Multi-Operation Extraction', () => {
  it('extracts the exact 3-operation Yemeni example from the spec with zero math errors', () => {
    const transcript =
      'بعت لأحمد ثلاثة كراتين زيت، الكرتون بألفين وأربعمائة ريال نقداً، وبعدها أخذ محمد كيسين سكر بألف ريال للكيس على الحساب، ودفعت خمسمائة ريال أجرة نقل';

    const drafts = extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 'rec-3op',
      transcript,
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      date: '2026-12-30',
    });

    assert.equal(drafts.length, 3, 'Must split into exactly 3 independent drafts');

    // Op 1: Cash sale to Ahmed
    assert.equal(drafts[0].operation_type, 'sale');
    assert.equal(drafts[0].customer_id, 1);
    assert.equal(drafts[0].product_id, 1);
    assert.equal(drafts[0].quantity, 3);
    assert.equal(drafts[0].unit_price, 2400);
    assert.equal(drafts[0].total_amount, 7200);
    assert.equal(drafts[0].paid_amount, 7200);
    assert.equal(drafts[0].remaining_amount, 0);
    assert.equal(drafts[0].payment_method, 'نقداً');
    assert.equal(drafts[0].status, 'ready');

    // Op 2: Credit sale to Mohammed (dual unit كيسين!)
    assert.equal(drafts[1].operation_type, 'sale');
    assert.equal(drafts[1].customer_id, 2);
    assert.equal(drafts[1].product_id, 2);
    assert.equal(drafts[1].quantity, 2);
    assert.equal(drafts[1].unit_price, 1000);
    assert.equal(drafts[1].total_amount, 2000);
    assert.equal(drafts[1].paid_amount, 0);
    assert.equal(drafts[1].remaining_amount, 2000);
    assert.equal(drafts[1].payment_method, 'آجل');
    assert.equal(drafts[1].status, 'ready');

    // Op 3: Transport expense
    assert.equal(drafts[2].operation_type, 'expense');
    assert.equal(drafts[2].total_amount, 500);
    assert.equal(drafts[2].paid_amount, 500);
    assert.equal(drafts[2].status, 'ready');
  });

  it('extracts a 5-operation recording into 5 separate editable drafts', () => {
    const transcript =
      'بعت لأحمد كرتون زيت بألفين وأربعمائة نقداً، واشتريت خمسة أكياس سكر بثمانمائة ريال للكيس، وبعدها استلمت من محمد ألف ريال من حسابه، ودفعت ثلاثمائة ريال كهرباء، وسحبت ألف ريال مصروف شخصي';

    const segments = splitMultiOperationTranscript(transcript);
    assert.equal(segments.length, 5);

    const drafts = extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 'rec-5op',
      transcript,
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      date: '2026-12-30',
    });

    assert.equal(drafts.length, 5);
    assert.deepEqual(
      drafts.map((d) => d.operation_type),
      ['sale', 'purchase', 'collection', 'expense', 'withdrawal'],
    );
  });

  it('handles debt and note operation types too (all 7 types covered)', () => {
    const drafts = extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 'rec-debt-note',
      transcript: 'سجل على أحمد دين ألفين ريال، وملاحظة تذكير طلب دقيق بكرة',
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      date: '2026-12-30',
    });

    assert.equal(drafts.length, 2);
    assert.equal(drafts[0].operation_type, 'debt');
    assert.equal(drafts[0].customer_id, 1);
    assert.equal(drafts[0].total_amount, 2000);
    assert.equal(drafts[1].operation_type, 'note');
  });
});

describe('Strict Entity Matching (Never Auto-Guess)', () => {
  it('flags ambiguous product/customer matches as needs_review with candidates list', () => {
    const drafts = extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 'rec-ambig',
      transcript: 'بعت لعلي علبتين حليب بألف ريال نقداً',
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      date: '2026-12-30',
    });

    assert.equal(drafts.length, 1);
    // Both 'علي الصنعاني' and 'علي الحضرمي' match 'علي' -> MUST NOT auto-pick!
    assert.equal(drafts[0].customer_id, null);
    assert.ok(drafts[0].customer_candidates.length >= 2);
    // Both 'حليب نيدو' and 'حليب المراعي' match 'حليب' -> MUST NOT auto-pick!
    assert.equal(drafts[0].product_id, null);
    assert.ok(drafts[0].product_candidates.length >= 2);
    assert.notEqual(drafts[0].status, 'ready');
  });

  it('never invents an unknown product', () => {
    const drafts = extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 'rec-unknown',
      transcript: 'بعت لأحمد كرتون عصير مانجو نادر بألف ريال نقداً',
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      date: '2026-12-30',
    });

    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].product_id, null);
    assert.equal(drafts[0].status, 'needs_data');
  });
});

describe('Accounting Math & Validation Guards', () => {
  it('flags insufficient stock and credit-limit overflow as conflicts', () => {
    const [stockDraft] = extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 'rec-stock',
      transcript: 'بعت لأحمد عشرة كراتين شاي بثلاثة آلاف نقداً',
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      date: '2026-12-30',
    });
    const stockEval = validateVoiceDraft(stockDraft, {
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      allowNegativeStock: false,
      blockCreditOverLimit: true,
    });
    assert.equal(stockEval.canApprove, false);
    assert.equal(stockEval.computedStatus, 'conflict');

    const [creditDraft] = extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 'rec-credit',
      transcript: 'بعت لسالم كيس دقيق بألفين ريال على الحساب',
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      date: '2026-12-30',
    });
    const creditEval = validateVoiceDraft(creditDraft, {
      products: SAMPLE_PRODUCTS,
      customers: SAMPLE_CUSTOMERS,
      allowNegativeStock: false,
      blockCreditOverLimit: true,
    });
    assert.equal(creditEval.canApprove, false);
    assert.ok(creditEval.issues.some((i) => i.code === 'CREDIT_LIMIT_EXCEEDED'));
  });

  it('recalculates exact totals when discounts or mixed payments change', () => {
    const totals = calculateVoiceDraftTotals({
      operation_type: 'sale',
      quantity: 3,
      unit_price: 2400,
      cost_price: 2000,
      discount_amount: 200,
      total_amount: 99999, // stale value must be ignored
      paid_amount: 5000,
      payment_method: 'دفع مختلط',
    });
    assert.equal(totals.subtotal_amount, 7200);
    assert.equal(totals.total_amount, 7000);
    assert.equal(totals.paid_amount, 5000);
    assert.equal(totals.remaining_amount, 2000);
  });

  it('validates future local LLM JSON payload strictly', () => {
    const bad = validateStructuredLlmPayload({
      operations: [{ operation_type: 'hack', source_snippet: 'x', total_amount: -50 }],
    });
    assert.equal(bad.valid, false);
    const good = validateStructuredLlmPayload({
      operations: [{ operation_type: 'expense', source_snippet: 'دفعت 500 نقل', total_amount: 500, payment_method: 'نقداً' }],
    });
    assert.equal(good.valid, true);
  });
});

describe('Atomic Approval, Idempotency & Data Isolation', () => {
  it('guarantees zero DB mutation before approval, blocks double-approve, updates weighted-average cost on purchase, and keeps approved records when recording is deleted', async () => {
    const storeId = 1;
    // Ensure manual approval setting can NEVER be disabled
    saveVoiceSettings(storeId, { require_manual_approval: false as unknown as true });
    assert.equal(getVoiceSettings(storeId).require_manual_approval, true);

    // Seed isolated products/customer for test inside in-memory DB (restored in after())
    const prod = db.insertProduct({
      store_id: storeId,
      name: 'زيت اختبار صوتي',
      barcode: 'VOICE-TEST-OIL',
      unit_type: 'كرتون',
      cost_price: 2000,
      sale_price: 2400,
      quantity: 10,
      min_stock: 2,
      is_active: 1,
    });
    const cust = db.insertCustomer(storeId, 'عميل اختبار صوتي', '777000111', 0, { credit_limit: 100000 });

    const salesBefore = db.getActiveSales(storeId).length;
    const expBefore = db.getExpenses(storeId).length;

    const recId = `test_rec_${Date.now()}`;
    upsertVoiceRecording({
      id: recId,
      store_id: storeId,
      title: 'تسجيل اختباري',
      date: '2026-12-30',
      started_at: new Date().toISOString(),
      ended_at: new Date().toISOString(),
      duration_ms: 5000,
      file_size_bytes: 1024,
      file_path: '',
      mime_type: 'text/plain',
      category: 'uncategorized',
      recording_status: 'completed',
      transcription_status: 'completed',
      original_transcript: 'بعت لعميل اختبار صوتي كرتونين زيت اختبار صوتي بألفين وأربعمائة نقداً، واشتريت عشرة كراتين زيت اختبار صوتي بألفين ومئتين، ودفعت خمسمائة ريال نقل',
      edited_transcript: 'بعت لعميل اختبار صوتي كرتونين زيت اختبار صوتي بألفين وأربعمائة نقداً، واشتريت عشرة كراتين زيت اختبار صوتي بألفين ومئتين، ودفعت خمسمائة ريال نقل',
      transcript_error: null,
      extraction_error: null,
      draft_count: 0,
      approved_count: 0,
      pending_review_count: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const drafts = runOfflineExtractionForRecording(storeId, recId);
    assert.equal(drafts.length, 3);

    // BEFORE APPROVAL: DB must be 100% unchanged!
    assert.equal(db.getActiveSales(storeId).length, salesBefore);
    assert.equal(db.getExpenses(storeId).length, expBefore);
    assert.equal(db.getProducts(storeId).find((p) => p.id === prod.id)?.quantity, 10);

    // Edit draft 1 note & confirm unit price (auditable, still no DB mutation)
    const editedSale = updateVoiceDraftFields(storeId, drafts[0].id, {
      notes: 'مراجعة قبل الاعتماد',
      customer_id: cust.id,
      product_id: prod.id,
      unit_price: 2400,
      unresolved_fields: [],
    });
    assert.equal(editedSale.notes, 'مراجعة قبل الاعتماد');
    assert.equal(db.getActiveSales(storeId).length, salesBefore);

    // Approve Sale atomically
    const saleApproval = await approveVoiceDraftAtomically(storeId, drafts[0].id);
    assert.equal(saleApproval.recordType, 'sale');
    assert.equal(db.getActiveSales(storeId).length, salesBefore + 1);
    assert.equal(db.getProducts(storeId).find((p) => p.id === prod.id)?.quantity, 8);

    // Double-approve MUST be rejected!
    await assert.rejects(() => approveVoiceDraftAtomically(storeId, drafts[0].id));
    assert.equal(db.getActiveSales(storeId).length, salesBefore + 1);

    // Approve Purchase -> MUST update stock (+10 -> 18) and weighted-average cost ((8*2000 + 10*2200)/18 = 2111.11)
    // and MUST NOT add an operating expense!
    const expBeforePurchase = db.getExpenses(storeId).length;
    updateVoiceDraftFields(storeId, drafts[1].id, {
      product_id: prod.id,
      quantity: 10,
      cost_price: 2200,
      unit_price: 2200,
      unresolved_fields: [],
    });
    const purApproval = await approveVoiceDraftAtomically(storeId, drafts[1].id);
    assert.equal(purApproval.recordType, 'purchase_stock');
    const updatedProd = db.getProducts(storeId).find((p) => p.id === prod.id)!;
    assert.equal(updatedProd.quantity, 18);
    assert.equal(updatedProd.cost_price, 2111.11);
    assert.equal(db.getExpenses(storeId).length, expBeforePurchase);

    // Approve Expense
    const expApproval = await approveVoiceDraftAtomically(storeId, drafts[2].id);
    assert.equal(expApproval.recordType, 'expense');
    assert.equal(db.getExpenses(storeId).length, expBefore + 1);

    // Re-analyzing after approval MUST NOT duplicate approved drafts
    const reanalyzed = runOfflineExtractionForRecording(storeId, recId);
    assert.equal(reanalyzed.filter((d) => d.status === 'approved').length, 3);

    // Deleting the recording MUST keep approved accounting records intact!
    const delRes = await deleteVoiceRecording(storeId, recId);
    assert.equal(delRes.keptApprovedDrafts, 3);
    assert.equal(db.getActiveSales(storeId).length, salesBefore + 1);
    assert.equal(db.getExpenses(storeId).length, expBefore + 1);
    assert.equal(getVoiceDrafts(storeId, recId).filter((d) => d.status === 'approved').length, 3);
  });

  it('passes built-in offline self-test cleanly', () => {
    const res = runOfflineExtractorSelfTest();
    assert.equal(res.ok, true);
    assert.equal(res.passedCount, res.sampleCount);
  });
});

describe('Yemeni Dialect Extraction Benchmark (Measured)', () => {
  it('measures exact offline accuracy across realistic Yemeni shop utterances', () => {
    const cases = [
      {
        text: 'بعت لأحمد ثلاثة كراتين زيت الكرتون بألفين وأربعمائة ريال نقداً',
        op: 'sale', productId: 1, qty: 3, total: 7200,
      },
      {
        text: 'أخذ محمد كيسين سكر بألف ريال للكيس على الحساب',
        op: 'sale', productId: 2, qty: 2, total: 2000,
      },
      {
        text: 'اشتريت أربعة أكياس دقيق باثنا عشر ألف للكيس',
        op: 'purchase', productId: 3, qty: 4, total: 48000,
      },
      {
        text: 'استلمت من أحمد ألفين ريال من حسابه',
        op: 'collection', productId: null, qty: null, total: 2000,
      },
      {
        text: 'دفعت خمسمائة ريال أجرة نقل',
        op: 'expense', productId: null, qty: null, total: 500,
      },
      {
        text: 'دفعت ثلاثة آلاف ريال فاتورة كهرباء',
        op: 'expense', productId: null, qty: null, total: 3000,
      },
      {
        text: 'سحبت ألف ريال مصروف شخصي',
        op: 'withdrawal', productId: null, qty: null, total: 1000,
      },
      {
        text: 'سجل على محمد دين ألف وخمسمائة ريال',
        op: 'debt', productId: null, qty: null, total: 1500,
      },
      {
        text: 'بعت كرتون شاي بثلاثة آلاف وخمسمائة نقداً',
        op: 'sale', productId: 6, qty: 1, total: 3500,
      },
      {
        text: 'ملاحظة تذكير طلب أرز بسمتي من المورد بكرة',
        op: 'note', productId: null, qty: null, total: 0,
      },
    ];

    let opCorrect = 0;
    let numCorrect = 0;
    let prodTotal = 0;
    let prodCorrect = 0;
    let needsManualEdit = 0;
    const t0 = performance.now();

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const [d] = extractVoiceDraftsFromTranscript({
        storeId: 1,
        recordingId: `bench-${i}`,
        transcript: c.text,
        products: SAMPLE_PRODUCTS,
        customers: SAMPLE_CUSTOMERS,
        date: '2026-12-30',
      });
      if (d?.operation_type === c.op) opCorrect++;
      const totalOk = c.total === 0 ? true : Math.abs((d?.total_amount ?? -1) - c.total) < 0.01;
      const qtyOk = c.qty === null ? true : d?.quantity === c.qty;
      if (totalOk && qtyOk) numCorrect++;
      if (c.productId !== null) {
        prodTotal++;
        if (d?.product_id === c.productId) prodCorrect++;
      }
      if (!d || d.status !== 'ready') needsManualEdit++;
    }

    const avgMs = (performance.now() - t0) / cases.length;
    console.log('\n=== YEMENI DIALECT BENCHMARK SUMMARY ===');
    console.log(`Utterances: ${cases.length}`);
    console.log(`Operation-type accuracy: ${opCorrect}/${cases.length} (${Math.round((opCorrect * 100) / cases.length)}%)`);
    console.log(`Number/total accuracy: ${numCorrect}/${cases.length} (${Math.round((numCorrect * 100) / cases.length)}%)`);
    console.log(`Product accuracy: ${prodCorrect}/${prodTotal} (${Math.round((prodCorrect * 100) / prodTotal)}%)`);
    console.log(`Drafts needing manual edit: ${needsManualEdit}/${cases.length} (${Math.round((needsManualEdit * 100) / cases.length)}%)`);
    console.log(`Avg extraction time: ${avgMs.toFixed(2)} ms/utterance`);
    console.log('========================================\n');

    assert.ok(opCorrect >= 9, `Expected >= 90% op-type accuracy, got ${opCorrect}/${cases.length}`);
    assert.ok(numCorrect >= 8, `Expected >= 80% number accuracy, got ${numCorrect}/${cases.length}`);
    assert.ok(prodCorrect >= prodTotal - 1, `Expected high product accuracy, got ${prodCorrect}/${prodTotal}`);
  });
});
