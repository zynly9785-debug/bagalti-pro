/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface User {
  id: number;
  store_name: string;
  owner_name: string;
  phone: string;
  password: string;
  governorate: string;
  district: string;
  neighborhood: string;
  pin_code: string;
  subscription_start?: number;
  subscription_end: number;
  last_renewed_at?: string | null;
  subscription_duration_days?: number | null;
  created_at?: string;
  role: 'owner' | 'merchant' | 'cashier';
  status: 'active' | 'suspended';
  suspension_reason?: string | null;
  subscription_price?: number;
  last_login_at?: string | null;
  login_count?: number;
}

export interface StoreNotification {
  id: number;
  store_id: number;
  cloud_id?: string | null;
  cloud_store_id?: string | null;
  title: string;
  message: string;
  kind: 'reminder' | 'message' | 'system';
  created_at: string;
  read_at?: string | null;
  sender?: string;
}

export interface DrawerCloseReportSnapshot {
  id: number;
  store_id: number;
  shift_id: number;
  operator_name: string;
  closed_by: string;
  opening_at: string;
  closing_at: string;
  opening_amount: number;
  closing_amount: number;
  expected_cash: number;
  cash_variance: number;
  total_sales_volume: number;
  total_cash_sales: number;
  total_credit_sales: number;
  total_network_sales: number;
  total_bank_sales?: number;
  cash_payments: number;
  non_cash_payments?: number;
  total_returns_amount: number;
  cash_returns_amount?: number;
  non_cash_returns_amount?: number;
  total_expenses_amount: number;
  cash_expenses_amount?: number;
  non_cash_expenses_amount?: number;
  gross_profit?: number;
  net_profit?: number;
  sales_count: number;
  returns_count: number;
  expenses_count: number;
  payments_count: number;
  report_text: string;
  is_immutable: true;
}

export interface SubscriptionPackage {
  id: number;
  name: string;
  duration_days: number;
  price: number;
  description?: string;
  is_active: number; // 1 = active, 0 = inactive
}

export interface Product {
  id: number;
  sync_id?: string;
  store_id: number;
  name: string;
  barcode: string;
  unit_type: 'قطعة' | 'كرتون' | 'كيلو';
  /** Optional sale-package description; stock quantity remains in base units. */
  base_unit_name?: string;
  units_per_pack?: number;
  packs_per_carton?: number;
  /** Total base units represented by one entered pack/carton. */
  base_units_per_sale_unit?: number;
  purchased_piece_qty?: number;
  purchased_piece_total_cost?: number;
  category?: string;
  cost_price: number;
  sale_price: number;
  quantity: number;
  min_stock: number;
  expiry_date?: string;
  sku?: string;
  storage_location?: string;
  additional_sale_units?: Array<{ name: string; factor: number; price: number }>;
  is_active: number; // 1 = active, 0 = inactive
}

export interface Customer {
  id: number;
  sync_id?: string;
  store_id: number;
  name: string;
  phone: string;
  phone_secondary?: string;
  address?: string;
  image_url?: string;
  notes?: string;
  category?: 'جديد' | 'منتظم' | 'VIP' | 'موقوف' | 'مميز' | 'متأخر' | 'متعثر';
  status?: 'active' | 'suspended' | 'archived';
  total_debt: number;
  /** Advance payment credit owed TO the customer (always >= 0, separate from total_debt). */
  credit_balance?: number;
  credit_limit?: number;
  credit_warning_percent?: number;
  allow_credit_override?: boolean;
  payment_term_days?: number;
  opening_balance?: number;
  opening_balance_date?: string;
  registered_at?: string;
  last_purchase_at?: string;
  last_payment_at?: string;
  next_due_at?: string;
}

export interface CustomerPayment {
  id: number;
  sync_id?: string;
  store_id: number;
  customer_id: number;
  amount: number;
  method: 'نقداً' | 'تحويل بنكي' | 'محفظة إلكترونية' | 'أخرى';
  reference?: string;
  sale_ids?: number[];
  notes?: string;
  created_at: string;
  receipt_number: string;
  idempotency_key?: string;
  /** Portion of payment applied to reduce existing debt. */
  debt_applied_amount?: number;
  /** Overpayment excess saved as customer credit balance. */
  credit_added_amount?: number;
  credit_balance_before?: number;
  credit_balance_after?: number;
  operator_name?: string;
  shift_id?: number;
}

export interface CustomerLedgerEntry {
  id: number;
  sync_id?: string;
  store_id: number;
  customer_id: number;
  date: string;
  reference: string;
  description: string;
  debit: number;
  credit: number;
  kind: 'opening_balance' | 'invoice' | 'payment' | 'return' | 'adjustment' | 'merge' | 'credit_added' | 'credit_used' | 'credit_restored';
  source_id?: number | string;
}

export interface CustomerPaymentPlan {
  id: number;
  sync_id?: string;
  store_id: number;
  customer_id: number;
  sale_id?: number;
  title: string;
  notes?: string;
  created_at: string;
  installments: CustomerInstallment[];
}

export interface CustomerInstallment {
  id: number;
  amount: number;
  due_date: string;
  paid_amount: number;
  paid_at?: string;
  status: 'لم يحن موعدها' | 'مستحقة قريباً' | 'مستحقة اليوم' | 'متأخرة' | 'مسددة جزئياً' | 'مسددة بالكامل';
}

export interface CustomerCommunication {
  id: number;
  sync_id?: string;
  store_id: number;
  customer_id: number;
  date: string;
  method: 'واتساب' | 'اتصال' | 'رسالة' | 'زيارة';
  subject: string;
  amount_discussed?: number;
  promise_to_pay?: boolean;
  expected_payment_date?: string;
  follow_up_at?: string;
  notes?: string;
}

export interface CustomerMergeRecord {
  id: number;
  sync_id?: string;
  store_id: number;
  primary_customer_id: number;
  merged_customer_id: number;
  merged_customer_snapshot: Customer;
  created_at: string;
  reason?: string;
}

export type PaymentMethod = 'نقداً' | 'شبكة' | 'تحويل بنكي' | 'آجل' | 'دفع مختلط';

export interface PaymentSplit {
  method: 'نقداً' | 'شبكة' | 'تحويل بنكي' | 'آجل';
  amount: number;
}

export type ReturnRefundMethod = 'نقداً' | 'شبكة' | 'تحويل بنكي' | 'تخفيض دين' | 'رصيد عميل';
export type ReturnProductCondition = 'resellable' | 'damaged';

export interface Sale {
  id: number;
  sync_id?: string;
  store_id: number;
  customer_id: number | null;
  customer_name?: string;
  total_amount: number;
  discount_amount?: number;
  paid_amount: number;
  initial_paid_amount?: number;
  remaining_amount: number;
  payment_type: PaymentMethod;
  /** Optional split breakdown for mixed-payment invoices (all legs sum to total_amount). */
  payment_splits?: PaymentSplit[];
  notes?: string;
  idempotency_key?: string;
  created_at: string;
  operator_name?: string;
  shift_id?: number;
  is_archived?: boolean;
  archived_at?: string;
  /** True when created via explicit free-invoice flows (may intentionally have no catalog sale_items). */
  is_free_invoice?: boolean;
  credit_balance_before?: number;
  credit_balance_used?: number;
  credit_balance_after?: number;
  /** Optional collision-safe display tag (e.g. DUP-<device>-<id>) when two devices generated the same local ID. */
  display_ref?: string;
  origin_device_id?: string;
  origin_local_id?: number;
}

export interface ParkedSale {
  id: string;
  sync_id?: string;
  store_id: number;
  cart: CartItem[];
  customer_name?: string;
  customer_id?: number | null;
  discount: number;
  created_at: string;
}

export interface SaleItem {
  id: number;
  sync_id?: string;
  sale_id: number;
  product_id: number;
  product_name?: string;
  qty: number;
  price: number;
  /** Unit acquisition cost captured at sale time; absent on legacy rows. */
  cost_price_at_sale?: number;
  price_entered?: boolean;
}

export interface ShareOutboxItem {
  id: string;
  store_id: number;
  customer_id?: number | null;
  customer_name?: string;
  customer_phone?: string;
  title: string;
  message_text: string;
  channel: 'whatsapp' | 'system' | 'any';
  reference?: string;
  status: 'pending' | 'sent' | 'failed';
  created_at: string;
  last_attempt_at?: string;
  sent_at?: string;
  error_message?: string;
}

export interface ReturnItem {
  id: number;
  sync_id?: string;
  store_id: number;
  sale_id: number | null;
  customer_id: number | null;
  product_id: number;
  qty: number;
  amount: number;
  /** Portion of the return paid out of the cash drawer; older records may omit it. */
  cash_refund_amount?: number;
  /** Portion refunded via card/network (does not affect cash drawer). */
  network_refund_amount?: number;
  /** Portion refunded via bank transfer (does not affect cash drawer). */
  bank_refund_amount?: number;
  /** Portion applied against the customer's unpaid balance; older records may omit it. */
  debt_credit_amount?: number;
  credit_balance_restored?: number;
  /** New credit balance issued to the customer instead of a cash refund. */
  customer_credit_added?: number;
  /** Explicit refund settlement method chosen by the merchant. */
  refund_method?: ReturnRefundMethod;
  /** Resellable stock returns increment inventory; damaged returns stay out of sellable stock. */
  condition?: ReturnProductCondition;
  /** Historical unit cost captured from the original sale line at return time. */
  cost_at_return?: number;
  notes?: string;
  type: 'invoice' | 'credit';
  created_at: string;
  operator_name?: string;
  shift_id?: number;
}

export interface Expense {
  id: number;
  sync_id?: string;
  store_id: number;
  category: string;
  amount: number;
  date: string;
  payment_method: string;
  payee?: string;
  reference?: string;
  notes?: string;
  created_at: string;
  operator_name?: string;
  shift_id?: number;
}

export interface CartItem {
  product: Product;
  qty: number;
  price: number;
  subtotal: number;
}

export interface DrawerShift {
  id: number;
  sync_id?: string;
  store_id: number;
  operator_name: string;
  opening_amount: number;
  opening_at: string;
  status: 'open' | 'closed';
  closing_amount?: number;
  closing_at?: string;
  closed_by?: string;
}

export interface SharedPreferences {
  user_id: number | null;
  store_id: number | null;
  cloud_user_id?: string;
  cloud_store_id?: string;
  sync_device_id?: string;
  store_preferences_sync_id?: string;
  store_preferences_updated_at?: string;
  last_cloud_sync_at?: string;
  last_cloud_backup_at?: string;
  status: 'active' | 'suspended';
  is_suspended_flag?: boolean;
  biometric_enabled?: boolean;
  current_pin?: string;
  dark_mode?: boolean;
  last_phone?: string;
  username?: string;
  currency_symbol?: string;
  receipt_footer?: string;
  receipt_width_mm?: '58' | '80';
  low_stock_alerts_enabled?: boolean;
  offline_password_hash?: string;
  offline_password_hashes?: Record<string, string>;
  must_change_password?: boolean;
  must_change_password_phones?: Record<string, boolean>;
  active_shift_id?: number;
  pos_allow_negative_stock?: boolean;
  pos_require_customer_for_credit?: boolean;
  pos_show_arabic_numbers?: boolean;
  pos_sound_enabled?: boolean;
  pos_quick_scan_enabled?: boolean;
  pos_default_payment?: 'نقداً' | 'آجل' | 'شبكة';
  sales_discount_limit_percent?: number;
  customer_default_credit_limit?: number;
  customer_default_payment_days?: number;
  customer_credit_warning_percent?: number;
  customer_block_credit_over_limit?: boolean;
  customer_auto_classification?: boolean;
  debt_reminder_days_before?: number;
  debt_reminder_days_after?: number;
  report_default_period?: 'today' | 'week' | 'month';
  inventory_allow_duplicate_barcode?: boolean;
  inventory_auto_generate_sku?: boolean;
  inventory_expiry_warning_days?: number;
  backup_auto_daily?: boolean;
  backup_retain_count?: number;
  sync_auto_enabled?: boolean;
  sync_wifi_only?: boolean;
  cloud_backup_frequency?: 'manual' | 'daily' | 'weekly' | 'shift_close';
  auto_lock_minutes?: 1 | 5 | 15 | 30 | 60;
  thermal_printer?: string;
  thermal_printer_address?: string;
  barcode_source?: 'camera' | 'external';
  tax_registration_number?: string;
  vat_enabled?: boolean;
  vat_percent?: number;
  last_sync_cursor?: string;
  last_sync_completed_at?: string;
  sync_retry_count?: number;
  sync_next_retry_at?: number;
  offline_sync_queue_json?: string;
  last_cloud_storage_bytes?: number;
  last_subscription_check_at?: number;
  last_known_server_time_ms?: number;
  subscription_packages_cache_json?: string;
  subscription_packages_cached_at?: number;
  last_notification_cursor?: string;
  push_token_synced_hash?: string;
  push_token_synced_at?: number;
  custom_payment_reminder_template?: string;
  google_drive_prompt_shown_keys?: string[];
  google_drive_deferred_keys?: string[];
  weekly_backup_last_created_at?: string;
  weekly_backup_history_json?: string;
  active_restore_marker_json?: string;
  local_operation_seq?: number;
  google_drive_connected?: boolean;
  google_drive_email?: string;
  google_drive_store_key?: string;
  google_drive_root_folder_id?: string;
  google_drive_backups_folder_id?: string;
  google_drive_store_folder_id?: string;
  google_drive_last_sync_at?: string;
  google_drive_last_sync_seq?: number;
  google_drive_last_sync_date?: string;
  google_drive_last_error?: string;
  google_drive_initial_snapshot_done?: boolean;
  google_drive_auto_sync?: boolean;
  google_drive_conflicts_json?: string;
  google_drive_last_file_id?: string;
  google_drive_last_file_name?: string;
  google_drive_last_upload_at?: string;
  google_drive_last_restore_at?: string;
  google_drive_last_file_count?: number;
  google_drive_last_integrity_result?: string;
  google_drive_last_uploaded_sha256?: string;
  google_drive_last_backup_mode?: 'full' | 'incremental' | 'dedup_skipped';
  google_drive_base_snapshot_id?: string;
  google_drive_base_snapshot_file?: string;
  google_drive_base_snapshot_sha256?: string;
  google_drive_incremental_chain_len?: number;
  google_drive_total_uploaded_bytes?: number;
  google_drive_total_raw_bytes?: number;
  google_drive_total_saved_bytes?: number;
  google_drive_last_compression_ratio?: number;
  google_drive_dedup_skipped_count?: number;
  google_drive_retention_daily_count?: number;
  google_drive_retention_full_count?: number;
  google_drive_last_pruned_count?: number;
  google_drive_last_pruned_at?: string;
  google_drive_last_worker_synced_seq?: number;
  google_drive_storage_quota_warning?: boolean;
}

export type DriveConflictEntity =
  | 'products'
  | 'customers'
  | 'customer_payment_plans'
  | 'quick_products'
  | 'store_preferences'
  | 'sales'
  | 'sale_items'
  | 'returns'
  | 'expenses'
  | 'customer_payments'
  | 'customer_ledger'
  | 'drawer_shifts'
  | 'drawer_close_reports';

export interface DriveConflictRecord {
  conflict_id: string;
  entity: DriveConflictEntity;
  store_id: number;
  record_id: string;
  local_device_id: string;
  remote_device_id: string;
  local_updated_at: string;
  remote_updated_at: string;
  differing_fields: string[];
  local_snapshot: Record<string, unknown>;
  remote_snapshot: Record<string, unknown>;
  detected_at: string;
  status: 'pending' | 'resolved_local' | 'resolved_remote';
  resolved_at?: string;
}

export interface DriveBackupFileSummary {
  fileId: string;
  name: string;
  dateKey: string;
  sizeBytes: number;
  modifiedTime: string;
  sha256?: string;
  lastDeviceSeq?: number;
  operationsCount?: number;
  storeKey?: string;
  storeId?: number;
  folderId?: string;
  dataStartDate?: string;
  completenessStatus?: 'complete' | 'partial';
  isInitialHistoricalSnapshot?: boolean;
  backupKind?: 'full' | 'incremental' | 'legacy';
  baseSnapshotFileName?: string;
  baseSnapshotId?: string;
  baseSnapshotSha256?: string;
  chainIndex?: number;
  compressed?: boolean;
  rawBytes?: number;
  savedBytes?: number;
}

export interface OrphanOperationRecord {
  id: string;
  entity: string;
  record_id: string;
  reason: string;
  severity: 'warning' | 'info';
  detected_at: string;
  snapshot: Record<string, unknown>;
}

export type AccountingAuditCode =
  | 'A-1'
  | 'A-2'
  | 'A-3'
  | 'A-4'
  | 'A-5'
  | 'A-6'
  | 'A-7'
  | 'A-8'
  | 'A-9'
  | 'A-10'
  | 'A-11'
  | 'NUM-LARGE'
  | 'QTY-NONPOSITIVE'
  | 'DATE-LEGACY'
  | 'ORPHAN-REF'
  | 'DUP-RECORD';

export interface AccountingAuditWarning {
  code: AccountingAuditCode;
  entity: string;
  record_id?: string;
  messageAr: string;
  severity: 'warning' | 'info';
}

export interface ReportSnapshot {
  capturedAt: string;
  storeId: number;
  salesCount: number;
  totalSalesAmount: number;
  totalSalesPaid: number;
  totalSalesRemaining: number;
  estimatedGrossProfit: number;
  totalReturnsAmount: number;
  totalExpensesAmount: number;
  totalPaymentsAmount: number;
  totalCustomerDebt: number;
  totalInventoryQty: number;
  totalInventoryCostValue: number;
  totalInventorySaleValue: number;
  drawerShiftsCount: number;
  openShiftsCount: number;
}

export type CustomerCreditTransactionKind =
  | 'overpayment_credit'
  | 'invoice_credit_used'
  | 'return_credit_restored'
  | 'return_credit_added'
  | 'sale_cancel_credit_restored'
  | 'merge_transfer';

export interface CustomerCreditTransaction {
  id: number;
  sync_id?: string;
  store_id: number;
  customer_id: number;
  kind: CustomerCreditTransactionKind;
  amount: number;
  created_at: string;
  sale_id?: number | null;
  payment_id?: number | null;
  return_id?: number | null;
  balance_before: number;
  balance_after: number;
  source: string;
  idempotency_key: string;
  notes?: string;
  sequence?: number;
}
