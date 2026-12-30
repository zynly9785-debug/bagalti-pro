import test from 'node:test';
import assert from 'node:assert/strict';
import {
  coerceLegacyTimeString,
  executeSafeRestore,
  verifyBackupIntegrity,
} from './backupIntegrity.ts';
import {
  compareReportSnapshots,
  runAccountingAuditChecks,
  snapshotReports,
} from './accountingAudit.ts';
import {
  buildDriveDailyEnvelope,
  verifyDriveEnvelopeIntegrity,
} from './googleDriveBackupService.ts';
import {
  applyConflictResolution,
  mergeDriveSnapshotsSafely,
} from './googleDriveMergeEngine.ts';
import { mergeSanitizedRestoreState } from './dailyLocalSyncService.ts';
import {
  compressAndVerifyJsonBackup,
  decodeBackupPayloadToJson,
} from '../utils/backupCompression.ts';
import { SQLiteDatabaseHelper, type DatabaseState } from '../db/sqlite-simulation.ts';

function makeBaseState(storeId = 1): DatabaseState {
  return {
    users: [
      {
        id: storeId,
        store_name: `متجر ${storeId}`,
        owner_name: 'محمد أحمد علي سالم',
        phone: `77100000${storeId}`,
        password: '',
        pin_code: '1234',
        governorate: 'صنعاء',
        district: 'التحرير',
        neighborhood: 'الروضة',
        role: 'merchant',
        status: 'active',
        subscription_start: 1700000000000,
        subscription_end: 1900000000000,
        created_at: '2026-12-01T08:00:00.000Z',
      },
    ],
    products: [
      {
        id: 1,
        store_id: storeId,
        name: 'سكر أبيض',
        barcode: '100001',
        unit_type: 'قطعة',
        cost_price: 800,
        sale_price: 1000,
        quantity: 20,
        min_stock: 5,
        is_active: 1,
      },
    ],
    customers: [
      {
        id: 1,
        store_id: storeId,
        name: 'سعيد علي',
        phone: '777111222',
        total_debt: 500,
        opening_balance: 0,
      },
    ],
    sales: [
      {
        id: 101,
        sync_id: 'sale-sync-101',
        store_id: storeId,
        customer_id: 1,
        customer_name: 'سعيد علي',
        total_amount: 1000,
        discount_amount: 0,
        paid_amount: 500,
        remaining_amount: 500,
        payment_type: 'آجل',
        created_at: '2026-12-20T10:00:00.000Z',
      },
    ],
    sale_items: [
      {
        id: 1,
        sync_id: 'item-sync-1',
        sale_id: 101,
        product_id: 1,
        product_name: 'سكر أبيض',
        qty: 1,
        price: 1000,
        cost_price_at_sale: 800,
      },
    ],
    returns: [],
    subscription_packages: [],
    parked_sales: [],
    expenses: [],
    customer_payments: [
      {
        id: 1,
        store_id: storeId,
        customer_id: 1,
        amount: 500,
        method: 'نقداً',
        receipt_number: 'R-1',
        created_at: '2026-12-20T10:05:00.000Z',
      },
    ],
    customer_ledger: [
      {
        id: 1,
        store_id: storeId,
        customer_id: 1,
        date: '2026-12-20T10:00:00.000Z',
        reference: 'INV-101',
        description: 'فاتورة آجل',
        debit: 1000,
        credit: 0,
        kind: 'invoice',
        source_id: 101,
      },
      {
        id: 2,
        store_id: storeId,
        customer_id: 1,
        date: '2026-12-20T10:05:00.000Z',
        reference: 'R-1',
        description: 'دفعة',
        debit: 0,
        credit: 500,
        kind: 'payment',
        source_id: 1,
      },
    ],
    customer_payment_plans: [],
    customer_communications: [],
    customer_merge_records: [],
    drawer_shifts: [
      {
        id: 1,
        store_id: storeId,
        operator_name: 'محمد',
        opening_amount: 1000,
        opening_at: '2026-12-20T08:00:00.000Z',
        status: 'open',
      },
    ],
    quick_products: [{ store_id: storeId, product_id: 1 }],
    share_outbox: [],
    store_notifications: [],
    drawer_close_reports: [],
    sync_tombstones: [],
  };
}

test('T-A-1: coerceLegacyTimeString converts ar-YE digits, bidi marks, and ص/م to ISO UTC', () => {
  assert.equal(coerceLegacyTimeString('١٠:١٥ ص', '2026-12-20'), '2026-12-20T10:15:00.000Z');
  assert.equal(coerceLegacyTimeString('٠٢:٣٠ م', '2026-12-20'), '2026-12-20T14:30:00.000Z');
  assert.equal(coerceLegacyTimeString('١٢:٠٠ ص', '2026-12-20'), '2026-12-20T00:00:00.000Z');
  assert.equal(coerceLegacyTimeString('\u200F٠٢/\u200F٠٣/\u200F٢٠٢٦، ١٠:١٥ م'), '2026-03-02T22:15:00.000Z');
  assert.equal(coerceLegacyTimeString('not-a-time'), null);
});

test('T-A-2: verifyDriveEnvelopeIntegrity accepts legacy ar-YE timestamps in sales & parked_sales', async () => {
  const state = makeBaseState(1);
  state.sales[0].created_at = '\u200F٠٢/\u200F٠٣/\u200F٢٠٢٦، ٠٩:٤٥ ص';
  state.parked_sales = [
    {
      id: 'p1',
      store_id: 1,
      cart: [],
      discount: 0,
      created_at: '١١:٢٠ م',
    },
  ];
  const { envelope } = await buildDriveDailyEnvelope({
    state,
    storeId: 1,
    userId: 1,
    deviceId: 'dev-a',
    storeKey: 'store_local_1',
    dateKey: '2026-12-27',
    dayEvents: [],
    lastDeviceSeq: 1,
    isInitialHistoricalSnapshot: true,
  });
  const check = await verifyDriveEnvelopeIntegrity(envelope, 1);
  assert.equal(check.valid, true, check.errors.join(' | '));
  assert.ok(check.warnings.some((w) => w.includes('وقت محلي قديم')));
});

test('T-A-3: verifyDriveEnvelopeIntegrity downgrades orphan historical refs to warnings + orphanOperations', async () => {
  const state = makeBaseState(1);
  state.sale_items.push({ id: 2, sale_id: 9999, product_id: 8888, product_name: 'صنف محذوف', qty: 1, price: 200 });
  state.sales[0].customer_id = 7777;
  state.customer_payments!.push({
    id: 2,
    store_id: 1,
    customer_id: 7777,
    amount: 100,
    method: 'نقداً',
    receipt_number: 'R-ORPH',
    created_at: '2026-12-20T12:00:00.000Z',
  });
  state.customer_ledger!.push({
    id: 3,
    store_id: 1,
    customer_id: 7777,
    date: '2026-12-20T12:00:00.000Z',
    reference: 'OLD',
    description: 'قيد يتيم',
    debit: 100,
    credit: 0,
    kind: 'invoice',
  });
  state.returns.push({
    id: 1,
    store_id: 1,
    sale_id: 9999,
    customer_id: 7777,
    qty: 1,
    amount: 50,
    type: 'invoice',
    product_id: 1,
    created_at: '2026-12-20T13:00:00.000Z',
  });

  // Strict default mode MUST still reject broken relationships
  const strictCheck = await verifyBackupIntegrity(state, { expectedStoreId: 1 });
  assert.equal(strictCheck.valid, false);

  // Drive envelope mode accepts with structured warnings & orphanOperations (zero data loss)
  const { envelope } = await buildDriveDailyEnvelope({
    state,
    storeId: 1,
    userId: 1,
    deviceId: 'dev-a',
    storeKey: 'store_local_1',
    dateKey: '2026-12-27',
    dayEvents: [],
    lastDeviceSeq: 1,
    isInitialHistoricalSnapshot: true,
  });
  const driveCheck = await verifyDriveEnvelopeIntegrity(envelope, 1);
  assert.equal(driveCheck.valid, true, driveCheck.errors.join(' | '));
  assert.ok((driveCheck.orphanOperations?.length || 0) >= 4);
});

test('T-A-4: free invoices set is_free_invoice=true and pass A-2 without warnings; unannotated missing-items sale warns only', () => {
  const helper = new SQLiteDatabaseHelper();
  const storeId = 1;
  helper.restoreFromRawState(makeBaseState(storeId));
  const freeCustSale = helper.insertFreeCustomerInvoice(storeId, 1, {
    description: 'توصيل طلبية',
    totalAmount: 500,
    paidAmount: 0,
    paymentType: 'آجل',
  });
  assert.equal(freeCustSale.is_free_invoice, true);

  const freePos = helper.insertFreePosInvoice(storeId, {
    details: 'خدمة تغليف',
    amount: 300,
    paymentType: 'نقداً',
  });
  assert.equal(freePos.sale.is_free_invoice, true);

  const state = helper.getRawState();
  const cleanAudit = runAccountingAuditChecks(state);
  assert.equal(cleanAudit.warnings.filter((w) => w.code === 'A-2' && w.record_id === String(freeCustSale.id)).length, 0);

  // Inject an unannotated sale missing items -> warning + orphanOperations (never rejected)
  state.sales.push({
    id: 950,
    store_id: storeId,
    customer_id: null,
    total_amount: 400,
    paid_amount: 400,
    remaining_amount: 0,
    payment_type: 'نقداً',
    notes: '',
    created_at: '2026-12-21T10:00:00.000Z',
  });
  const anomalyAudit = runAccountingAuditChecks(state);
  assert.ok(anomalyAudit.warnings.some((w) => w.code === 'A-2' && w.record_id === '950'));
  assert.ok(anomalyAudit.orphanOperations.some((o) => o.entity === 'sales' && o.record_id === '950'));
});

test('T-A-5: numeric policy rejects >= 1 billion and warns on large values & non-positive qty', async () => {
  const huge = makeBaseState(1);
  huge.sales[0].total_amount = 1_000_000_000;
  const hugeRes = await verifyBackupIntegrity(huge, { expectedStoreId: 1 });
  assert.equal(hugeRes.valid, false);
  assert.ok(hugeRes.errors.some((e) => e.includes('1,000,000,000')));

  const largeButValid = makeBaseState(1);
  largeButValid.sales[0].total_amount = 20_000_000;
  largeButValid.sales[0].paid_amount = 20_000_000;
  largeButValid.sales[0].remaining_amount = 0;
  const largeRes = await verifyBackupIntegrity(largeButValid, { expectedStoreId: 1, allowOrphanHistoricalRefs: true });
  assert.equal(largeRes.valid, true, largeRes.errors.join(' | '));
  assert.ok(largeRes.warnings.some((w) => w.includes('قيمة كبيرة')));

  const badQty = makeBaseState(1);
  badQty.sale_items[0].qty = -1;
  const badQtyRes = await verifyBackupIntegrity(badQty, { expectedStoreId: 1, allowOrphanHistoricalRefs: true });
  assert.equal(badQtyRes.valid, true, badQtyRes.errors.join(' | '));
  assert.ok(badQtyRes.orphanOperations?.some((o) => o.entity === 'sale_items' && o.record_id === '1'));
});

test('T-A-6: duplicate quick_products warns in Drive mode and rejects in strict mode', async () => {
  const state = makeBaseState(1);
  state.quick_products!.push({ store_id: 1, product_id: 1 });
  assert.equal((await verifyBackupIntegrity(state, { expectedStoreId: 1 })).valid, false);
  const tolerant = await verifyBackupIntegrity(state, { expectedStoreId: 1, allowOrphanHistoricalRefs: true, allowDuplicateQuickProducts: true });
  assert.equal(tolerant.valid, true);
  assert.ok(tolerant.warnings.some((w) => w.includes('quick_products')));
});

test('T-A-7: cross-device sales.id collision keeps BOTH sales, tags DUP-, remaps sale_items, and logs sales conflict', () => {
  const local = makeBaseState(1);
  const remote = makeBaseState(1);
  remote.sales = [
    {
      id: 101,
      sync_id: 'sale-sync-REMOTE-101',
      store_id: 1,
      customer_id: 1,
      total_amount: 2000,
      paid_amount: 2000,
      remaining_amount: 0,
      payment_type: 'نقداً',
      created_at: '2026-12-20T11:00:00.000Z',
    },
  ];
  remote.sale_items = [
    {
      id: 1,
      sync_id: 'item-sync-REMOTE-1',
      sale_id: 101,
      product_id: 1,
      product_name: 'سكر أبيض',
      qty: 2,
      price: 1000,
    },
  ];

  const merged = mergeDriveSnapshotsSafely(local, remote, {
    storeId: 1,
    localDeviceId: 'dev-local',
    remoteDeviceId: 'dev-second',
  });
  assert.equal(merged.verified, true);
  assert.equal(merged.mergedState.sales.length, 2);
  const collided = merged.mergedState.sales.find((s) => s.sync_id === 'sale-sync-REMOTE-101');
  assert.ok(collided);
  assert.notEqual(collided.id, 101);
  assert.equal(collided.display_ref, 'DUP-dev-second-101');
  const remappedItem = merged.mergedState.sale_items.find((i) => i.sync_id === 'item-sync-REMOTE-1');
  assert.ok(remappedItem);
  assert.equal(remappedItem.sale_id, collided.id);
  const saleConflict = merged.newConflicts.find((c) => c.entity === 'sales');
  assert.ok(saleConflict);

  // applyConflictResolution must NEVER overwrite immutable financial sales records
  const afterResolve = applyConflictResolution(merged.mergedState, saleConflict, 'remote');
  assert.equal(afterResolve.nextState.sales.find((s) => s.id === 101)?.total_amount, 1000);
});

test('T-A-8: duplicate ledger/sale_items replay skips cleanly with zero double-counting', () => {
  const local = makeBaseState(1);
  const remote = makeBaseState(1);
  const res = mergeDriveSnapshotsSafely(local, remote, {
    storeId: 1,
    localDeviceId: 'dev-1',
    remoteDeviceId: 'dev-2',
  });
  assert.equal(res.verified, true);
  assert.equal(res.mergedState.sales.length, 1);
  assert.equal(res.mergedState.customer_ledger?.length, 2);
  assert.equal(res.mergedBalances.totalSalesAmount, res.localBalances.totalSalesAmount);
});

test('T-A-9: accounting audit detects A-1..A-11 anomalies cleanly', () => {
  const state = makeBaseState(1);
  state.sales[0].paid_amount = 1500; // A-1 + A-6
  state.sales[0].customer_id = null; // A-5
  state.sales[0].idempotency_key = 'idem-dup';
  state.sales.push({
    id: 102,
    store_id: 1,
    customer_id: 1,
    total_amount: 100,
    paid_amount: 100,
    remaining_amount: 0,
    payment_type: 'نقداً',
    idempotency_key: 'idem-dup', // A-11
    created_at: '2026-12-20T12:00:00.000Z',
  });
  state.customers[0].total_debt = 9999; // A-4
  state.products[0].quantity = -3; // A-8
  state.products[0].sale_price = 500; // A-9 (below cost 800)
  state.returns.push({
    id: 1,
    store_id: 1,
    sale_id: 101,
    customer_id: 1,
    product_id: 1,
    qty: 1,
    amount: 5000, // A-7 (> sale total 1000)
    type: 'invoice',
    created_at: '2026-12-20T13:00:00.000Z',
  });
  state.drawer_close_reports!.push({
    id: 1,
    store_id: 1,
    shift_id: 1,
    operator_name: 'محمد',
    closed_by: 'محمد',
    opening_at: '2026-12-20T08:00:00.000Z',
    closing_at: '2026-12-20T20:00:00.000Z',
    opening_amount: 1000,
    closing_amount: 1200,
    expected_cash: 1500,
    cash_variance: -300, // A-10
    total_sales_volume: 1000,
    total_cash_sales: 500,
    total_credit_sales: 500,
    total_network_sales: 0,
    cash_payments: 0,
    total_returns_amount: 0,
    total_expenses_amount: 0,
    sales_count: 1,
    returns_count: 0,
    expenses_count: 0,
    payments_count: 0,
    report_text: 'تقرير إغلاق',
    is_immutable: true,
  });

  const audit = runAccountingAuditChecks(state);
  const codes = new Set(audit.warnings.map((w) => w.code));
  for (const expected of ['A-1', 'A-2', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8', 'A-9', 'A-10', 'A-11'] as const) {
    assert.ok(codes.has(expected), `Expected warning code ${expected}`);
  }
});

test('T-A-10..T-A-14 (incl. F-16/F-17/F-18): GZIP round-trip restore with orphan refs preserves 100% report parity & rejects tampering', async () => {
  const original = makeBaseState(1);
  original.sales.push({
    id: 105,
    store_id: 1,
    customer_id: 1,
    total_amount: 600,
    paid_amount: 600,
    remaining_amount: 0,
    payment_type: 'نقداً',
    notes: 'توصيل سريع',
    is_free_invoice: true,
    created_at: '2026-12-21T08:00:00.000Z',
  });
  original.sale_items.push({
    id: 50,
    sale_id: 9999,
    product_id: 8888,
    product_name: 'صنف قديم محذوف',
    qty: 1,
    price: 100,
  });

  const beforeSnap = snapshotReports(original, 1);
  const { envelope, json } = await buildDriveDailyEnvelope({
    state: original,
    storeId: 1,
    userId: 1,
    deviceId: 'dev-phone-1',
    storeKey: 'store_local_1',
    dateKey: '2026-12-27',
    dayEvents: [],
    lastDeviceSeq: 5,
    isInitialHistoricalSnapshot: true,
  });

  // T-A-11: tamper outer envelope -> rejected
  const tampered = JSON.parse(json) as Record<string, unknown>;
  tampered.lastDeviceSeq = 999;
  assert.equal((await verifyDriveEnvelopeIntegrity(tampered, 1)).valid, false);

  // T-A-12: unsupported future schemaVersion & store mismatch -> rejected
  assert.equal((await verifyDriveEnvelopeIntegrity({ ...envelope, schemaVersion: 99 }, 1)).valid, false);
  assert.equal((await verifyDriveEnvelopeIntegrity(envelope, 2)).isStoreMismatch, true);

  // GZIP compress -> decompress -> restore onto fresh device (forward allowOrphanHistoricalRefs!)
  const compressed = await compressAndVerifyJsonBackup(json, json.length);
  const decoded = await decodeBackupPayloadToJson({ bytes: compressed.bytes });
  const parsed = JSON.parse(decoded.json);

  let deviceState = makeBaseState(1);
  deviceState.sales = [];
  deviceState.sale_items = [];
  deviceState.customers = [];
  deviceState.customer_payments = [];
  deviceState.customer_ledger = [];
  deviceState.products = [];
  deviceState.drawer_shifts = [];
  deviceState.quick_products = [];

  const gate = await executeSafeRestore({
    rawPayload: parsed,
    expectedStoreId: 1,
    verifyOptions: {
      requireMetadata: true,
      requireSha256: true,
      allowLegacyWithoutSchemaVersion: false,
      allowOrphanHistoricalRefs: true,
    },
    getCurrentState: () => deviceState,
    mergeState: mergeSanitizedRestoreState,
    saveSafetySnapshot: async () => '__pre_restore_safety__.json',
    applyAtomicRestore: async (next) => {
      deviceState = next;
    },
  });
  assert.equal(gate.report.valid, true);

  // T-A-13: 100% report snapshot parity before vs after restore
  const afterSnap = snapshotReports(deviceState, 1);
  const cmp = compareReportSnapshots(beforeSnap, afterSnap);
  assert.equal(cmp.equal, true, cmp.diffs.join(' | '));
});
