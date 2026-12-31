import type { DatabaseState } from '../db/sqlite-simulation.ts';

export interface StoreUsageSummary {
  productsCount: number;
  salesCount: number;
  customersCount: number;
  returnsCount: number;
  expensesCount: number;
  paymentsCount: number;
  shiftsCount: number;
  voiceNotesCount: number;
  totalRecords: number;
  estimatedBytes: number;
}

export interface StoreLoginAndUsageDisplay {
  loginCount: number;
  lastLoginAt: string | null;
  usageBytes: number;
  totalRecords: number;
  activitySummaryText: string;
}

export function formatByteSizeAr(bytesInput: number): string {
  const bytes = Math.max(0, Number(bytesInput) || 0);
  if (bytes === 0) return '0 بايت';
  if (bytes < 1024) return `${Math.round(bytes)} بايت`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} كيلوبايت`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} ميجابايت`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} جيجابايت`;
}

export function formatLoginCountAr(countInput: number | null | undefined): string {
  const count = Math.max(0, Math.floor(Number(countInput) || 0));
  if (count === 0) return '0 مرة';
  if (count === 1) return 'مرة واحدة';
  if (count === 2) return 'مرتان';
  if (count >= 3 && count <= 10) return `${count} مرات`;
  return `${count} مرة`;
}

export function formatLastLoginAr(
  isoOrMs: string | number | null | undefined,
  nowMs = Date.now(),
): { hasLoggedIn: boolean; label: string; detail: string } {
  if (isoOrMs === null || isoOrMs === undefined || isoOrMs === '') {
    return { hasLoggedIn: false, label: 'لم يسجل دخول بعد', detail: '—' };
  }
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(String(isoOrMs));
  if (!Number.isFinite(ts) || ts <= 0) {
    return { hasLoggedIn: false, label: 'لم يسجل دخول بعد', detail: '—' };
  }

  const diffMs = Math.max(0, nowMs - ts);
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  let relative = '';
  if (diffMins < 1) relative = 'الآن';
  else if (diffMins === 1) relative = 'منذ دقيقة';
  else if (diffMins === 2) relative = 'منذ دقيقتين';
  else if (diffMins <= 10) relative = `منذ ${diffMins} دقائق`;
  else if (diffMins < 60) relative = `منذ ${diffMins} دقيقة`;
  else if (diffHours === 1) relative = 'منذ ساعة';
  else if (diffHours === 2) relative = 'منذ ساعتين';
  else if (diffHours <= 10) relative = `منذ ${diffHours} ساعات`;
  else if (diffHours < 24) relative = `منذ ${diffHours} ساعة`;
  else if (diffDays === 1) relative = 'منذ يوم واحد';
  else if (diffDays === 2) relative = 'منذ يومين';
  else if (diffDays <= 10) relative = `منذ ${diffDays} أيام`;
  else relative = `منذ ${diffDays} يوماً`;

  const dt = new Date(ts);
  const datePart = dt.toLocaleDateString('ar-YE', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const timePart = dt.toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit' });

  return {
    hasLoggedIn: true,
    label: relative,
    detail: `${datePart} · ${timePart}`,
  };
}

function byteLengthOf(value: unknown): number {
  const json = JSON.stringify(value);
  if (!json) return 0;
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).byteLength : json.length;
}

export function computeLocalStoreUsageSummary(
  state: DatabaseState,
  storeId: number,
  options?: { voiceNotesCount?: number; voiceNotesBytes?: number },
): StoreUsageSummary {
  const products = (state.products || []).filter((x) => x.store_id === storeId);
  const sales = (state.sales || []).filter((x) => x.store_id === storeId);
  const saleIds = new Set(sales.map((s) => s.id));
  const saleItems = (state.sale_items || []).filter((item) => saleIds.has(item.sale_id));
  const customers = (state.customers || []).filter((x) => x.store_id === storeId);
  const returns = (state.returns || []).filter((x) => x.store_id === storeId);
  const expenses = (state.expenses || []).filter((x) => x.store_id === storeId);
  const payments = (state.customer_payments || []).filter((x) => x.store_id === storeId);
  const ledger = (state.customer_ledger || []).filter((x) => x.store_id === storeId);
  const paymentPlans = (state.customer_payment_plans || []).filter((x) => x.store_id === storeId);
  const communications = (state.customer_communications || []).filter((x) => x.store_id === storeId);
  const shifts = (state.drawer_shifts || []).filter((x) => x.store_id === storeId);
  const reports = (state.drawer_close_reports || []).filter((x) => x.store_id === storeId);
  const notifications = (state.store_notifications || []).filter((x) => x.store_id === storeId);
  const quickProducts = (state.quick_products || []).filter((x) => x.store_id === storeId);
  const creditTxs = (state.customer_credit_transactions || []).filter((x) => x.store_id === storeId);
  const voiceNotesCount = Math.max(0, Number(options?.voiceNotesCount) || 0);
  const voiceNotesBytes = Math.max(0, Number(options?.voiceNotesBytes) || 0);

  const slices = {
    products,
    sales,
    saleItems,
    customers,
    returns,
    expenses,
    payments,
    ledger,
    paymentPlans,
    communications,
    shifts,
    reports,
    notifications,
    quickProducts,
    creditTxs,
  };

  const totalRecords =
    products.length +
    sales.length +
    saleItems.length +
    customers.length +
    returns.length +
    expenses.length +
    payments.length +
    ledger.length +
    paymentPlans.length +
    communications.length +
    shifts.length +
    reports.length +
    notifications.length +
    quickProducts.length +
    creditTxs.length +
    voiceNotesCount;

  const estimatedBytes = totalRecords === 0 && voiceNotesBytes === 0 ? 0 : byteLengthOf(slices) + voiceNotesBytes;

  return {
    productsCount: products.length,
    salesCount: sales.length,
    customersCount: customers.length,
    returnsCount: returns.length,
    expensesCount: expenses.length,
    paymentsCount: payments.length,
    shiftsCount: shifts.length,
    voiceNotesCount,
    totalRecords,
    estimatedBytes,
  };
}

export function buildUsageBreakdownLabel(summary: {
  salesCount?: number;
  productsCount?: number;
  customersCount?: number;
  totalRecords?: number;
}): string {
  const parts: string[] = [];
  if (Number(summary.salesCount) > 0) parts.push(`${summary.salesCount} فاتورة`);
  if (Number(summary.productsCount) > 0) parts.push(`${summary.productsCount} صنف`);
  if (Number(summary.customersCount) > 0) parts.push(`${summary.customersCount} عميل`);
  if (parts.length > 0) return parts.join(' · ');
  const records = Math.max(0, Number(summary.totalRecords) || 0);
  return records > 0 ? `${records} سجل محفوظ` : 'لا توجد عمليات مسجلة بعد';
}

export function resolveCloudStoreTelemetryDisplay(input: {
  store: {
    login_count?: number | null;
    last_login_at?: string | null;
    last_usage_bytes?: number | null;
    last_usage_records?: number | null;
    last_usage_summary?: Record<string, unknown> | null;
  };
  telemetry?: {
    login_count?: number | null;
    last_login_at?: string | null;
    auth_last_sign_in_at?: string | null;
    sync_rows?: number | null;
    sync_bytes?: number | null;
    backup_rows?: number | null;
    backup_bytes?: number | null;
    last_usage_bytes?: number | null;
    last_usage_records?: number | null;
    last_usage_summary?: Record<string, unknown> | null;
  } | null;
}): StoreLoginAndUsageDisplay {
  const t = input.telemetry;
  const s = input.store;

  const lastLoginAt =
    t?.last_login_at ||
    s.last_login_at ||
    t?.auth_last_sign_in_at ||
    null;

  const rawCount = Math.max(
    0,
    Number(t?.login_count ?? s.login_count ?? 0) || 0,
  );
  // If Auth has a confirmed sign-in timestamp before the migration tracked login_count, show at least 1 login.
  const loginCount = rawCount === 0 && lastLoginAt ? 1 : rawCount;

  const cloudBytes = (Number(t?.sync_bytes || 0) || 0) + (Number(t?.backup_bytes || 0) || 0);
  const reportedLocalBytes = Number(t?.last_usage_bytes ?? s.last_usage_bytes ?? 0) || 0;
  const usageBytes = Math.max(cloudBytes, reportedLocalBytes);

  const cloudRows = (Number(t?.sync_rows || 0) || 0) + (Number(t?.backup_rows || 0) || 0);
  const reportedRecords = Number(t?.last_usage_records ?? s.last_usage_records ?? 0) || 0;
  const totalRecords = Math.max(cloudRows, reportedRecords);

  const summaryObj = (t?.last_usage_summary || s.last_usage_summary || {}) as Record<string, unknown>;
  const salesCount = Number(summaryObj.salesCount || 0) || 0;
  const productsCount = Number(summaryObj.productsCount || 0) || 0;
  const customersCount = Number(summaryObj.customersCount || 0) || 0;

  return {
    loginCount,
    lastLoginAt,
    usageBytes,
    totalRecords,
    activitySummaryText: buildUsageBreakdownLabel({
      salesCount,
      productsCount,
      customersCount,
      totalRecords,
    }),
  };
}
