/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowRight,
  RotateCcw,
  FileText,
  CheckCircle2,
  History,
  AlertCircle,
  Search,
  RefreshCw,
  Share2,
  Printer,
  X,
  User,
  Receipt,
  Minus,
  Plus,
  ExternalLink,
} from 'lucide-react';
import { db } from '../../../db/sqlite-simulation.ts';
import { Sale, SaleItem, Product, Customer, ReturnItem, ReturnRefundMethod, ReturnProductCondition } from '../../../types/index.ts';
import { formatCurrency } from '../../../utils/pureLogic.ts';
import { shareTextEverywhere, formatShareOutcomeToast } from '../../../utils/nativeServices.ts';
import { printReceiptOverBluetooth, systemPrintReceipt, translateBluetoothError } from '../../../services/bluetoothPrinter.ts';
import { useTheme } from '../../../context/ThemeContext.tsx';

interface ReturnsScreenProps {
  storeId: number;
  initialCustomerId?: number;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
}

type ReturnFilter = 'all' | 'invoice' | 'credit';

interface NoticeState {
  text: string;
  tone: 'success' | 'error' | 'info';
}

interface AggregatedInvoiceLine {
  product_id: number;
  product_name: string;
  unit_type: string;
  sold_qty: number;
  returned_qty: number;
  available_qty: number;
  line_net: number;
  already_refunded: number;
  remaining_line_net: number;
}

const roundMoney = (val: number): number => Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
const roundQty = (val: number): number => Math.round((Number.isFinite(val) ? val : 0) * 1000) / 1000;
const parseQtyInput = (val: string): number => {
  const clean = String(val || '')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/,/g, '.')
    .trim();
  const n = parseFloat(clean);
  return Number.isFinite(n) ? n : 0;
};

export const ReturnsScreen: React.FC<ReturnsScreenProps> = ({
  storeId,
  initialCustomerId,
  onNavigate,
}) => {
  const { theme, isDarkMode } = useTheme();
  const restriction = db.getStoreRestriction(storeId);
  const isRestricted = restriction.restricted;

  const [returnsList, setReturnsList] = useState<ReturnItem[]>([]);
  const [sales, setSales] = useState<Sale[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [allSaleItemsMap, setAllSaleItemsMap] = useState<Map<number, SaleItem[]>>(new Map());

  // Filters & feedback
  const [historySearch, setHistorySearch] = useState('');
  const [historyFilter, setHistoryFilter] = useState<ReturnFilter>('all');
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  // Modals
  const [showFromInvoiceModal, setShowFromInvoiceModal] = useState(false);
  const [showCreditModal, setShowCreditModal] = useState(false);
  const [selectedReturn, setSelectedReturn] = useState<ReturnItem | null>(null);

  // Return from invoice form state
  const [selectedSaleId, setSelectedSaleId] = useState<number | ''>('');
  const [invoiceItems, setInvoiceItems] = useState<SaleItem[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<number | ''>('');
  const [returnQty, setReturnQty] = useState('1');
  const [refundMethodOption, setRefundMethodOption] = useState<ReturnRefundMethod | 'auto'>('auto');
  const [returnCondition, setReturnCondition] = useState<ReturnProductCondition>('resellable');
  const [returnNotes, setReturnNotes] = useState('');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceModalError, setInvoiceModalError] = useState<string | null>(null);
  const [isSubmittingInvoice, setIsSubmittingInvoice] = useState(false);

  // Credit return form state
  const [creditCustomerId, setCreditCustomerId] = useState<number | ''>(initialCustomerId || '');
  const [creditCustomerSearch, setCreditCustomerSearch] = useState('');
  const [creditProductId, setCreditProductId] = useState<number | ''>('');
  const [creditAmount, setCreditAmount] = useState('');
  const [creditModalError, setCreditModalError] = useState<string | null>(null);
  const [isSubmittingCredit, setIsSubmittingCredit] = useState(false);

  const showNotice = (text: string, tone: NoticeState['tone'] = 'success', durationMs = 4000) => {
    setNotice({ text, tone });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), durationMs);
  };

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const loadData = () => {
    const nextReturns = db.getReturns(storeId);
    const nextSales = db.getSales(storeId);
    const nextCustomers = db.getCustomers(storeId);
    const nextProducts = db.getProducts(storeId);
    const nextAllProducts = db.getProducts(storeId, true);
    const itemsMap = new Map<number, SaleItem[]>();
    for (const s of nextSales) {
      itemsMap.set(s.id, db.getSaleItems(s.id));
    }
    setReturnsList(nextReturns);
    setSales(nextSales);
    setCustomers(nextCustomers);
    setProducts(nextProducts);
    setAllProducts(nextAllProducts);
    setAllSaleItemsMap(itemsMap);
  };

  useEffect(() => {
    loadData();
  }, [storeId]);

  useEffect(() => {
    if (initialCustomerId) {
      setCreditCustomerId(initialCustomerId);
    }
  }, [initialCustomerId]);

  // Fast lookups
  const customerMap = useMemo(() => {
    const map = new Map<number, Customer>();
    for (const c of customers) map.set(c.id, c);
    return map;
  }, [customers]);

  const productMap = useMemo(() => {
    const map = new Map<number, Product>();
    for (const p of allProducts) map.set(p.id, p);
    for (const p of products) map.set(p.id, p);
    return map;
  }, [allProducts, products]);

  const saleMap = useMemo(() => {
    const map = new Map<number, Sale>();
    for (const s of sales) map.set(s.id, s);
    return map;
  }, [sales]);

  // Aggregate summary KPIs
  const summaryStats = useMemo(() => {
    let totalAmount = 0;
    let totalDebtCredit = 0;
    let totalCreditRestored = 0;
    let totalCashRefund = 0;
    let invoiceCount = 0;
    let creditCount = 0;
    for (const ret of returnsList) {
      totalAmount += ret.amount || 0;
      totalDebtCredit += ret.debt_credit_amount || 0;
      totalCreditRestored += ret.credit_balance_restored || 0;
      totalCashRefund += ret.cash_refund_amount || 0;
      if (ret.type === 'invoice') invoiceCount += 1;
      else creditCount += 1;
    }
    return {
      totalCount: returnsList.length,
      invoiceCount,
      creditCount,
      totalAmount: roundMoney(totalAmount),
      totalDebtCredit: roundMoney(totalDebtCredit),
      totalCreditRestored: roundMoney(totalCreditRestored),
      totalCashRefund: roundMoney(totalCashRefund),
    };
  }, [returnsList]);

  // Build deduplicated returnable lines for any sale
  const getAggregatedLinesForSale = (saleId: number, itemsOverride?: SaleItem[]): AggregatedInvoiceLine[] => {
    const sale = saleMap.get(saleId);
    const items = itemsOverride ?? allSaleItemsMap.get(saleId) ?? [];
    if (!sale || items.length === 0) return [];
    const invoiceGross = items.reduce((sum, item) => sum + item.qty * item.price, 0);
    if (!(invoiceGross > 0) || !Number.isFinite(sale.total_amount) || sale.total_amount < 0) return [];

    const byProduct = new Map<number, SaleItem[]>();
    for (const item of items) {
      const list = byProduct.get(item.product_id);
      if (list) list.push(item);
      else byProduct.set(item.product_id, [item]);
    }

    const lines: AggregatedInvoiceLine[] = [];
    for (const [productId, group] of byProduct.entries()) {
      const product = productMap.get(productId);
      const soldQty = roundQty(group.reduce((sum, it) => sum + it.qty, 0));
      const lineGross = group.reduce((sum, it) => sum + it.qty * it.price, 0);
      const priorReturns = returnsList.filter(
        (r) => r.store_id === storeId && r.type === 'invoice' && r.sale_id === saleId && r.product_id === productId,
      );
      const returnedQty = roundQty(priorReturns.reduce((sum, r) => sum + r.qty, 0));
      const availableQty = roundQty(Math.max(0, soldQty - returnedQty));
      const lineNet = lineGross * (sale.total_amount / invoiceGross);
      const alreadyRefunded = roundMoney(priorReturns.reduce((sum, r) => sum + r.amount, 0));
      const remainingLineNet = roundMoney(Math.max(0, lineNet - alreadyRefunded));

      lines.push({
        product_id: productId,
        product_name: group[0].product_name || product?.name || `صنف #${productId}`,
        unit_type: product?.unit_type || 'حبة',
        sold_qty: soldQty,
        returned_qty: returnedQty,
        available_qty: availableQty,
        line_net: roundMoney(lineNet),
        already_refunded: alreadyRefunded,
        remaining_line_net: remainingLineNet,
      });
    }
    return lines;
  };

  const sortedSales = useMemo(() => {
    return [...sales].sort((a, b) => {
      const ta = new Date(a.created_at.replace(' ', 'T')).getTime() || 0;
      const tb = new Date(b.created_at.replace(' ', 'T')).getTime() || 0;
      if (tb !== ta) return tb - ta;
      return b.id - a.id;
    });
  }, [sales]);

  const filteredSales = useMemo(() => {
    const query = invoiceSearch.trim().toLocaleLowerCase();
    return sortedSales.filter((sale) => {
      if (!query) return true;
      const cust = sale.customer_id ? customerMap.get(sale.customer_id) : undefined;
      const customerName = (sale.customer_name || cust?.name || 'عميل نقدي').toLocaleLowerCase();
      const customerPhone = (cust?.phone || '').toLocaleLowerCase();
      const displayRef = (sale.display_ref || '').toLocaleLowerCase();
      const items = allSaleItemsMap.get(sale.id) || [];
      const matchesProduct = items.some((it) => {
        const pName = (it.product_name || productMap.get(it.product_id)?.name || '').toLocaleLowerCase();
        return pName.includes(query);
      });
      return (
        String(sale.id).includes(query) ||
        displayRef.includes(query) ||
        customerName.includes(query) ||
        customerPhone.includes(query) ||
        sale.created_at.toLocaleLowerCase().includes(query) ||
        matchesProduct
      );
    });
  }, [sortedSales, invoiceSearch, customerMap, allSaleItemsMap, productMap]);

  const selectedInvoiceLines = useMemo(() => {
    if (!selectedSaleId) return [];
    return getAggregatedLinesForSale(Number(selectedSaleId), invoiceItems);
  }, [selectedSaleId, invoiceItems, returnsList, saleMap, productMap]);

  const selectedSale = selectedSaleId ? saleMap.get(Number(selectedSaleId)) || null : null;
  const selectedLine = selectedInvoiceLines.find((l) => l.product_id === Number(selectedProductId)) || null;
  const availableReturnQty = selectedLine ? selectedLine.available_qty : 0;
  const isKiloUnit = selectedLine?.unit_type === 'كيلو';

  const defaultQtyForLine = (line: AggregatedInvoiceLine | null): string => {
    if (!line || line.available_qty <= 0) return '0';
    return line.available_qty >= 1 ? '1' : String(line.available_qty);
  };

  const handleSaleSelectChange = (saleIdStr: string) => {
    setInvoiceModalError(null);
    if (!saleIdStr) {
      setSelectedSaleId('');
      setInvoiceItems([]);
      setSelectedProductId('');
      setReturnQty('1');
      return;
    }
    const saleId = Number(saleIdStr);
    const items = db.getSaleItems(saleId);
    setSelectedSaleId(saleId);
    setInvoiceItems(items);

    const lines = getAggregatedLinesForSale(saleId, items);
    if (lines.length === 0) {
      setSelectedProductId('');
      setReturnQty('0');
      return;
    }
    // Prefer the first line that still has returnable qty
    const firstAvailable = lines.find((l) => l.available_qty > 0) || lines[0];
    setSelectedProductId(firstAvailable.product_id);
    setReturnQty(defaultQtyForLine(firstAvailable));
  };

  const handleProductSelectChange = (productId: number) => {
    setInvoiceModalError(null);
    setSelectedProductId(productId);
    const line = selectedInvoiceLines.find((l) => l.product_id === productId) || null;
    setReturnQty(defaultQtyForLine(line));
  };

  const handleQtyAdjust = (delta: number) => {
    if (!selectedLine || selectedLine.available_qty <= 0) return;
    setInvoiceModalError(null);
    const current = parseQtyInput(returnQty);
    const step = isKiloUnit ? 0.5 : 1;
    const next = roundQty(Math.min(selectedLine.available_qty, Math.max(isKiloUnit ? 0.001 : 1, current + delta * step)));
    setReturnQty(String(next));
  };

  const openInvoiceModal = () => {
    if (isRestricted) {
      showNotice(restriction.message || 'المتجر مقيّد حالياً ولا يمكن تنفيذ المرتجع.', 'error');
      return;
    }
    loadData();
    setInvoiceSearch('');
    setInvoiceModalError(null);
    setShowFromInvoiceModal(true);
    const freshSales = db
      .getSales(storeId)
      .sort((a, b) => {
        const ta = new Date(a.created_at.replace(' ', 'T')).getTime() || 0;
        const tb = new Date(b.created_at.replace(' ', 'T')).getTime() || 0;
        if (tb !== ta) return tb - ta;
        return b.id - a.id;
      });
    const preferredSale = initialCustomerId
      ? freshSales.find((sale) => sale.customer_id === initialCustomerId)
      : undefined;
    if (preferredSale) {
      handleSaleSelectChange(String(preferredSale.id));
    } else {
      setSelectedSaleId('');
      setInvoiceItems([]);
      setSelectedProductId('');
      setReturnQty('1');
    }
  };

  const openCreditModal = (preferredCustomerId?: number) => {
    if (isRestricted) {
      showNotice(restriction.message || 'المتجر مقيّد حالياً ولا يمكن تنفيذ المرتجع.', 'error');
      return;
    }
    loadData();
    setCreditModalError(null);
    setCreditAmount('');
    setCreditCustomerSearch('');
    const freshCustomers = db.getCustomers(storeId);
    const freshProducts = db.getProducts(storeId);
    const targetId = preferredCustomerId ?? (initialCustomerId || '');
    if (targetId && freshCustomers.some((c) => c.id === Number(targetId))) {
      setCreditCustomerId(Number(targetId));
    } else {
      const firstIndebted = freshCustomers.find((c) => c.total_debt > 0);
      setCreditCustomerId(firstIndebted ? firstIndebted.id : '');
    }
    setCreditProductId(freshProducts[0]?.id ?? '');
    setShowCreditModal(true);
  };

  // Live preview of invoice return refund split
  const invoiceReturnPreview = useMemo(() => {
    if (!selectedSale || !selectedLine) return null;
    const qty = parseQtyInput(returnQty);
    if (qty <= 0 || qty > selectedLine.available_qty + 1e-9) return null;
    const unitPrice = selectedLine.sold_qty > 0 ? roundMoney(selectedLine.line_net / selectedLine.sold_qty) : 0;
    const amount =
      qty >= selectedLine.available_qty - 1e-9
        ? selectedLine.remaining_line_net
        : roundMoney((selectedLine.line_net * qty) / selectedLine.sold_qty);
    const customer = selectedSale.customer_id ? customerMap.get(selectedSale.customer_id) : undefined;
    const debtCredit = refundMethodOption === 'تخفيض دين' && customer
      ? roundMoney(Math.min(amount, Math.max(0, customer.total_debt)))
      : customer
        ? roundMoney(Math.min(amount, Math.max(0, selectedSale.remaining_amount), Math.max(0, customer.total_debt)))
        : 0;
    const afterDebt = roundMoney(Math.max(0, amount - debtCredit));
    const originalCreditUsed = roundMoney(Math.max(0, selectedSale.credit_balance_used || 0));
    const alreadyRestored = customer
      ? db
          .getCustomerCreditTransactions(storeId, customer.id)
          .filter(
            (tx) =>
              tx.sale_id === selectedSale.id &&
              (tx.kind === 'return_credit_restored' || tx.kind === 'sale_cancel_credit_restored'),
          )
          .reduce((sum, tx) => sum + (tx.amount || 0), 0)
      : 0;
    const unrestored = roundMoney(Math.max(0, originalCreditUsed - alreadyRestored));
    const creditRestore = refundMethodOption === 'تخفيض دين'
      ? 0
      : (customer ? roundMoney(Math.min(afterDebt, unrestored)) : 0);
    const pool = roundMoney(Math.max(0, afterDebt - creditRestore));
    let cashRefund = 0;
    let networkRefund = 0;
    let bankRefund = 0;
    let customerCreditAdded = 0;
    if (refundMethodOption === 'تخفيض دين' || refundMethodOption === 'رصيد عميل') customerCreditAdded = pool;
    else if (refundMethodOption === 'شبكة') networkRefund = pool;
    else if (refundMethodOption === 'تحويل بنكي') bankRefund = pool;
    else if (refundMethodOption === 'نقداً') cashRefund = pool;
    else if (selectedSale.payment_type === 'شبكة') networkRefund = pool;
    else if (selectedSale.payment_type === 'تحويل بنكي') bankRefund = pool;
    else cashRefund = pool;
    return { amount, unitPrice, debtCredit, creditRestore, cashRefund, networkRefund, bankRefund, customerCreditAdded };
  }, [selectedSale, selectedLine, returnQty, refundMethodOption, customerMap, storeId, returnsList]);

  const handleExecuteInvoiceReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingInvoice) return;
    setInvoiceModalError(null);

    if (isRestricted) {
      setInvoiceModalError(restriction.message || 'المتجر مقيّد حالياً.');
      return;
    }
    if (!selectedSaleId) {
      setInvoiceModalError('يرجى اختيار فاتورة أولاً من القائمة.');
      return;
    }
    const sale = db.getSaleById(storeId, Number(selectedSaleId));
    if (!sale) {
      setInvoiceModalError('الفاتورة المحددة غير موجودة.');
      return;
    }
    if (selectedInvoiceLines.length === 0) {
      setInvoiceModalError('هذه فاتورة حرة بدون أصناف مسجلة. استخدم "مرتجع دائن" لتسوية المبلغ من دين العميل.');
      return;
    }
    if (!selectedProductId || !selectedLine) {
      setInvoiceModalError('يرجى اختيار الصنف المراد إرجاعه.');
      return;
    }
    if (selectedLine.available_qty <= 0) {
      setInvoiceModalError('تم إرجاع كامل الكمية المتاحة لهذا الصنف سابقاً.');
      return;
    }
    const qty = parseQtyInput(returnQty);
    if (qty <= 0) {
      setInvoiceModalError('أدخل كمية صحيحة أكبر من صفر.');
      return;
    }
    if (qty > selectedLine.available_qty + 1e-9) {
      setInvoiceModalError(`الكمية المدخلة أكبر من المتاح للإرجاع (${selectedLine.available_qty}).`);
      return;
    }

    setIsSubmittingInvoice(true);
    let savedReturn: ReturnItem;
    try {
      savedReturn = await db.runCriticalWrite(() =>
        db.returnFromInvoice({
          store_id: storeId,
          sale_id: sale.id,
          customer_id: sale.customer_id,
          product_id: Number(selectedProductId),
          qty,
          amount: invoiceReturnPreview ? invoiceReturnPreview.amount : undefined,
          refund_method: refundMethodOption === 'auto' ? undefined : refundMethodOption,
          condition: returnCondition,
          notes: returnNotes.trim() || undefined,
        }),
      );
    } catch (err) {
      setInvoiceModalError(
        `لم يتم حفظ المرتجع: ${err instanceof Error ? err.message : 'خطأ تخزين'}. لم يُسجل أي تغيير.`,
      );
      setIsSubmittingInvoice(false);
      return;
    }

    setIsSubmittingInvoice(false);
    const parts: string[] = [];
    if ((savedReturn.debt_credit_amount || 0) > 0) {
      parts.push(`خصم من الدين ${formatCurrency(savedReturn.debt_credit_amount || 0)}`);
    }
    if ((savedReturn.credit_balance_restored || 0) > 0) {
      parts.push(`إعادة رصيد دائن ${formatCurrency(savedReturn.credit_balance_restored || 0)}`);
    }
    if ((savedReturn.customer_credit_added || 0) > 0) {
      parts.push(`رصيد عميل ${formatCurrency(savedReturn.customer_credit_added || 0)}`);
    }
    if ((savedReturn.network_refund_amount || 0) > 0) {
      parts.push(`رد شبكة ${formatCurrency(savedReturn.network_refund_amount || 0)}`);
    }
    if ((savedReturn.bank_refund_amount || 0) > 0) {
      parts.push(`رد تحويل بنكي ${formatCurrency(savedReturn.bank_refund_amount || 0)}`);
    }
    if ((savedReturn.cash_refund_amount || 0) > 0) {
      parts.push(`رد نقدي ${formatCurrency(savedReturn.cash_refund_amount || 0)}`);
    }
    if (savedReturn.condition === 'damaged') {
      parts.push('تالف — لم يُعد للمخزون القابل للبيع');
    }
    const detail = parts.length ? parts.join(' · ') : 'تم تسجيل التسوية';
    showNotice(`تم إرجاع ${qty} من "${selectedLine.product_name}" بقيمة ${formatCurrency(savedReturn.amount)} (${detail}).`, 'success', 5500);
    setShowFromInvoiceModal(false);
    setSelectedSaleId('');
    setInvoiceItems([]);
    setSelectedProductId('');
    setReturnQty('1');
    setRefundMethodOption('auto');
    setReturnCondition('resellable');
    setReturnNotes('');
    loadData();
  };

  // Filtered credit customers
  const filteredCreditCustomers = useMemo(() => {
    const q = creditCustomerSearch.trim().toLocaleLowerCase();
    return [...customers]
      .sort((a, b) => b.total_debt - a.total_debt || a.name.localeCompare(b.name, 'ar'))
      .filter((c) => {
        if (!q) return true;
        return c.name.toLocaleLowerCase().includes(q) || (c.phone || '').toLocaleLowerCase().includes(q);
      });
  }, [customers, creditCustomerSearch]);

  const selectedCreditCustomer = creditCustomerId ? customerMap.get(Number(creditCustomerId)) || null : null;
  const parsedCreditAmount = Number(creditAmount);
  const creditAmountValid =
    selectedCreditCustomer &&
    selectedCreditCustomer.total_debt > 0 &&
    Number.isFinite(parsedCreditAmount) &&
    parsedCreditAmount > 0 &&
    parsedCreditAmount <= selectedCreditCustomer.total_debt + 0.01;

  const handleExecuteCreditReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingCredit) return;
    setCreditModalError(null);

    if (isRestricted) {
      setCreditModalError(restriction.message || 'المتجر مقيّد حالياً.');
      return;
    }
    if (!creditCustomerId || !selectedCreditCustomer) {
      setCreditModalError('يرجى اختيار العميل أولاً.');
      return;
    }
    if (selectedCreditCustomer.total_debt <= 0) {
      setCreditModalError('هذا العميل ليس عليه مديونية حالياً للخصم منها.');
      return;
    }
    const targetProductId = Number(creditProductId) || products[0]?.id;
    if (!targetProductId || !productMap.has(targetProductId)) {
      setCreditModalError('يرجى إضافة صنف واحد على الأقل في المخزون قبل تسجيل مرتجع دائن.');
      return;
    }
    const amount = Number(creditAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setCreditModalError('أدخل مبلغ مرتجع صحيحاً أكبر من صفر.');
      return;
    }
    if (amount > selectedCreditCustomer.total_debt + 0.01) {
      setCreditModalError(`قيمة المرتجع (${formatCurrency(amount)}) أكبر من دين العميل الحالي (${formatCurrency(selectedCreditCustomer.total_debt)}).`);
      return;
    }

    setIsSubmittingCredit(true);
    try {
      await db.runCriticalWrite(() =>
        db.creditReturn({
          store_id: storeId,
          customer_id: selectedCreditCustomer.id,
          product_id: targetProductId,
          amount: roundMoney(amount),
        }),
      );
    } catch (err) {
      setCreditModalError(
        `لم يتم حفظ المرتجع الدائن: ${err instanceof Error ? err.message : 'خطأ تخزين'}. لم يُسجل أي تغيير.`,
      );
      setIsSubmittingCredit(false);
      return;
    }

    setIsSubmittingCredit(false);
    showNotice(`تم خصم ${formatCurrency(roundMoney(amount))} من دين "${selectedCreditCustomer.name}" كمرتجع دائن بنجاح.`, 'success', 4500);
    setShowCreditModal(false);
    setCreditAmount('');
    loadData();
  };

  // Returns history filtering & sorting
  const filteredReturns = useMemo(() => {
    const q = historySearch.trim().toLocaleLowerCase();
    return [...returnsList]
      .sort((a, b) => {
        const ta = new Date(a.created_at.replace(' ', 'T')).getTime() || 0;
        const tb = new Date(b.created_at.replace(' ', 'T')).getTime() || 0;
        if (tb !== ta) return tb - ta;
        return b.id - a.id;
      })
      .filter((ret) => {
        if (historyFilter !== 'all' && ret.type !== historyFilter) return false;
        if (!q) return true;
        const cust = ret.customer_id ? customerMap.get(ret.customer_id) : undefined;
        const prod = productMap.get(ret.product_id);
        return (
          String(ret.id).includes(q) ||
          `ret-${ret.id}`.includes(q) ||
          (ret.sale_id ? String(ret.sale_id).includes(q) : false) ||
          (cust?.name || '').toLocaleLowerCase().includes(q) ||
          (cust?.phone || '').toLocaleLowerCase().includes(q) ||
          (prod?.name || '').toLocaleLowerCase().includes(q) ||
          ret.created_at.toLocaleLowerCase().includes(q)
        );
      });
  }, [returnsList, historyFilter, historySearch, customerMap, productMap]);

  const buildReturnReceiptText = (ret: ReturnItem): string => {
    const storeUser = db.findUserById(storeId);
    const cust = ret.customer_id ? customerMap.get(ret.customer_id) : undefined;
    const prod = productMap.get(ret.product_id);
    const lines = [
      storeUser?.store_name || 'بقالتي برو',
      'إيصال مرتجع معتمد',
      `رقم الإيصال: RET-${ret.id}`,
      `النوع: ${ret.type === 'invoice' ? `مرتجع من فاتورة #${ret.sale_id}` : 'مرتجع دائن (تسوية دين)'}`,
      `التاريخ: ${ret.created_at}`,
      `العميل: ${cust?.name || 'عميل نقدي'}`,
      `الصنف: ${prod?.name || `صنف #${ret.product_id}`}`,
      `الكمية: ${ret.qty}`,
      `إجمالي المرتجع: ${formatCurrency(ret.amount)}`,
    ];
    if ((ret.debt_credit_amount || 0) > 0) lines.push(`خصم من الدين: ${formatCurrency(ret.debt_credit_amount || 0)}`);
    if ((ret.credit_balance_restored || 0) > 0) lines.push(`إعادة رصيد دائن: ${formatCurrency(ret.credit_balance_restored || 0)}`);
    if ((ret.customer_credit_added || 0) > 0) lines.push(`إضافة رصيد عميل: ${formatCurrency(ret.customer_credit_added || 0)}`);
    if ((ret.network_refund_amount || 0) > 0) lines.push(`رد شبكة: ${formatCurrency(ret.network_refund_amount || 0)}`);
    if ((ret.bank_refund_amount || 0) > 0) lines.push(`رد تحويل بنكي: ${formatCurrency(ret.bank_refund_amount || 0)}`);
    if ((ret.cash_refund_amount || 0) > 0) lines.push(`رد نقدي: ${formatCurrency(ret.cash_refund_amount || 0)}`);
    if (ret.refund_method) lines.push(`طريقة الاسترداد: ${ret.refund_method}`);
    if (ret.condition === 'damaged') lines.push('حالة البضاعة: تالفة (لم تُعد للمخزون)');
    if (ret.notes) lines.push(`ملاحظات: ${ret.notes}`);
    if (ret.operator_name) lines.push(`الموظف: ${ret.operator_name}`);
    lines.push('-------------------------');
    return lines.join('\n');
  };

  const handleShareReturn = async (ret: ReturnItem) => {
    try {
      const outcome = await shareTextEverywhere(`إيصال مرتجع RET-${ret.id}`, buildReturnReceiptText(ret));
      showNotice(
        formatShareOutcomeToast(outcome, `إيصال مرتجع RET-${ret.id}`),
        outcome === 'shared' ? 'success' : 'info',
      );
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      showNotice('تعذرت مشاركة الإيصال على هذا الجهاز.', 'error');
    }
  };

  const handlePrintReturn = async (ret: ReturnItem) => {
    const prefs = db.getSharedPreferences();
    const widthMm = prefs.receipt_width_mm === '80' ? 80 : 58;
    const text = buildReturnReceiptText(ret);
    if (!prefs.thermal_printer_address) {
      try {
        const res = await systemPrintReceipt({
          text,
          jobName: `إيصال مرتجع RET-${ret.id}`,
          widthMm,
        });
        showNotice(res.message, 'success');
      } catch (err) {
        showNotice(translateBluetoothError(err), 'error', 5000);
      }
      return;
    }
    try {
      await printReceiptOverBluetooth(prefs.thermal_printer_address, text, { widthMm });
      showNotice(`تم إرسال إيصال RET-${ret.id} فعلياً إلى الطابعة الحرارية.`, 'success');
    } catch (err) {
      showNotice(translateBluetoothError(err), 'error', 5000);
    }
  };

  const handleOpenCustomerStatement = (customerId: number) => {
    const cust = customerMap.get(customerId);
    if (!cust) {
      showNotice('العميل غير موجود في هذا المتجر.', 'error');
      return;
    }
    onNavigate('statement', {
      customerId: cust.id,
      customerName: cust.name,
      customerPhone: cust.phone,
      totalDebt: cust.total_debt,
    });
  };

  return (
    <div className={`flex-1 flex flex-col ${theme.screenBg} ${theme.textPrimary} overflow-hidden relative`}>
      {/* Header */}
      <div className="bp-brand-header text-white px-2 py-2 flex items-center justify-between shadow-md">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            aria-label="العودة إلى الرئيسية"
            className="min-w-[48px] min-h-[48px] flex items-center justify-center hover:bg-white/10 rounded-full transition"
          >
            <ArrowRight className="w-5 h-5" />
          </button>
          <div>
            <h2 className="font-bold text-sm leading-tight">إدارة المرتجعات والتسويات</h2>
            <p className="text-[10px] text-[#C9A961]">{summaryStats.totalCount} عملية مسجلة</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            loadData();
            showNotice('تم تحديث سجل المرتجعات والفواتير.', 'info', 2200);
          }}
          aria-label="تحديث البيانات"
          className="min-w-[48px] min-h-[48px] flex items-center justify-center hover:bg-white/10 rounded-full transition"
        >
          <RefreshCw className="w-4 h-4 text-[#C9A961]" />
        </button>
      </div>

      {isRestricted && (
        <div className="bg-[#8B2E2E] text-white px-3 py-2 text-[11px] font-bold flex items-center gap-1.5">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{restriction.message}</span>
        </div>
      )}

      {notice && (
        <div
          className={`${
            notice.tone === 'error'
              ? 'bg-[#8B2E2E]'
              : notice.tone === 'info'
                ? 'bg-[#0B3D2E] border-b border-[#C9A961]/40'
                : 'bg-emerald-700'
          } text-white px-3 py-2.5 text-xs text-center font-bold flex items-center justify-center gap-1.5 animate-in fade-in`}
        >
          {notice.tone === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-[#C9A961] shrink-0" />
          )}
          <span className="leading-snug">{notice.text}</span>
        </div>
      )}

      {/* Action Buttons: [مرتجع من فاتورة] و [مرتجع دائن] */}
      <div className={`p-3 ${theme.cardBg} border-b ${theme.borderColor} space-y-2.5 shadow-xs`}>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={isRestricted}
            onClick={openInvoiceModal}
            className={`min-h-[76px] p-3 disabled:opacity-40 ${
              isDarkMode
                ? 'bg-emerald-950/60 hover:bg-emerald-900/70 border-emerald-800'
                : 'bg-emerald-50 hover:bg-emerald-100 border-emerald-300'
            } border rounded-2xl flex flex-col items-center justify-center text-center transition active:scale-[0.98]`}
          >
            <FileText className="w-5 h-5 text-[#C9A961] mb-1" />
            <span className={`font-bold text-xs ${theme.textPrimary}`}>مرتجع من فاتورة</span>
            <span className={`text-[10px] ${theme.textSecondary} mt-0.5`}>إرجاع صنف واستعادة مخزونه</span>
          </button>

          <button
            type="button"
            disabled={isRestricted}
            onClick={() => openCreditModal()}
            className={`min-h-[76px] p-3 disabled:opacity-40 ${
              isDarkMode
                ? 'bg-amber-950/60 hover:bg-amber-900/70 border-amber-800'
                : 'bg-amber-50 hover:bg-amber-100 border-amber-300'
            } border rounded-2xl flex flex-col items-center justify-center text-center transition active:scale-[0.98]`}
          >
            <RotateCcw className="w-5 h-5 text-[#C9A961] mb-1" />
            <span className={`font-bold text-xs ${theme.textPrimary}`}>مرتجع دائن</span>
            <span className={`text-[10px] ${theme.textSecondary} mt-0.5`}>خصم مباشر من دين العميل</span>
          </button>
        </div>

        {/* Compact Summary KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className={`rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'} px-2.5 py-2`}>
            <p className={`text-[10px] ${theme.textSecondary}`}>إجمالي المرتجعات</p>
            <p className="font-bold text-xs font-mono text-[#8B2E2E] mt-0.5">{formatCurrency(summaryStats.totalAmount)}</p>
          </div>
          <div className={`rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'} px-2.5 py-2`}>
            <p className={`text-[10px] ${theme.textSecondary}`}>خصم من الديون</p>
            <p className="font-bold text-xs font-mono text-amber-600 dark:text-amber-400 mt-0.5">{formatCurrency(summaryStats.totalDebtCredit)}</p>
          </div>
          <div className={`rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'} px-2.5 py-2`}>
            <p className={`text-[10px] ${theme.textSecondary}`}>إعادة رصيد دائن</p>
            <p className="font-bold text-xs font-mono text-teal-600 dark:text-teal-400 mt-0.5">{formatCurrency(summaryStats.totalCreditRestored)}</p>
          </div>
          <div className={`rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/20' : 'bg-gray-50'} px-2.5 py-2`}>
            <p className={`text-[10px] ${theme.textSecondary}`}>رد نقدي من الصندوق</p>
            <p className={`font-bold text-xs font-mono ${theme.textPrimary} mt-0.5`}>{formatCurrency(summaryStats.totalCashRefund)}</p>
          </div>
        </div>
      </div>

      {/* History of Returns */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 pb-24">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold text-xs text-[#C9A961] flex items-center gap-1.5">
            <History className="w-4 h-4 text-[#C9A961]" />
            <span>سجل العمليات المرتجعة ({filteredReturns.length})</span>
          </h3>
        </div>

        {/* Search & Type Filter */}
        <div className="space-y-2">
          <div className="relative">
            <Search className={`w-4 h-4 ${theme.textSecondary} absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none`} />
            <input
              type="text"
              value={historySearch}
              onChange={(e) => setHistorySearch(e.target.value)}
              placeholder="ابحث برقم المرتجع أو الفاتورة أو العميل أو الصنف..."
              className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl pr-9 pl-8 py-2.5 text-xs`}
            />
            {historySearch && (
              <button
                type="button"
                aria-label="مسح البحث"
                onClick={() => setHistorySearch('')}
                className="absolute left-1 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-gray-400 hover:text-gray-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="flex gap-1.5">
            {([
              ['all', `الكل (${summaryStats.totalCount})`],
              ['invoice', `من فاتورة (${summaryStats.invoiceCount})`],
              ['credit', `مرتجع دائن (${summaryStats.creditCount})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setHistoryFilter(key)}
                className={`min-h-[40px] flex-1 rounded-xl text-[11px] font-bold border transition ${
                  historyFilter === key
                    ? 'bg-[#0B3D2E] text-white border-[#C9A961]'
                    : `${theme.cardBg} ${theme.textSecondary} ${theme.borderColor}`
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredReturns.length === 0 ? (
          <div className="text-center py-12 text-gray-400 text-xs space-y-1">
            <RotateCcw className="w-8 h-8 mx-auto opacity-30" />
            <p>{returnsList.length === 0 ? 'لا توجد مرتجعات مسجلة حتى الآن' : 'لا توجد نتائج مطابقة للبحث أو التصفية'}</p>
          </div>
        ) : (
          filteredReturns.map((ret) => {
            const cust = ret.customer_id ? customerMap.get(ret.customer_id) : undefined;
            const prod = productMap.get(ret.product_id);
            return (
              <div
                key={ret.id}
                className={`${theme.cardBg} rounded-2xl p-3 shadow-xs border ${theme.borderColor} text-xs space-y-2`}
              >
                <div className="flex justify-between items-start gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          ret.type === 'invoice'
                            ? isDarkMode
                              ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                              : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : isDarkMode
                              ? 'bg-amber-950 text-amber-300 border border-amber-800'
                              : 'bg-amber-50 text-amber-800 border border-amber-200'
                        }`}
                      >
                        {ret.type === 'invoice' ? `فاتورة #${ret.sale_id}` : 'مرتجع دائن'}
                      </span>
                      <span className={`text-[10px] font-mono ${theme.textSecondary}`}>RET-{ret.id}</span>
                    </div>
                    <p className={`font-bold mt-1 truncate ${theme.textPrimary}`}>
                      {prod?.name || `صنف #${ret.product_id}`}
                    </p>
                    <p className={`text-[10px] ${theme.textSecondary} mt-0.5 flex items-center gap-1`}>
                      <User className="w-3 h-3 shrink-0" />
                      <span className="truncate">{cust?.name || 'عميل نقدي'}</span>
                      <span>·</span>
                      <span className="font-mono">كمية: {ret.qty}</span>
                    </p>
                  </div>
                  <div className="text-left shrink-0">
                    <span className="font-bold text-[#8B2E2E] font-mono text-sm block">
                      - {formatCurrency(ret.amount)}
                    </span>
                    <span className={`text-[10px] ${theme.textSecondary} font-mono block mt-0.5`}>
                      {ret.created_at}
                    </span>
                  </div>
                </div>

                {/* Refund Breakdown Chips */}
                <div className="flex flex-wrap gap-1.5">
                  {(ret.debt_credit_amount || 0) > 0 && (
                    <span className="text-[10px] px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-300 font-bold">
                      خصم دين: {formatCurrency(ret.debt_credit_amount || 0)}
                    </span>
                  )}
                  {(ret.credit_balance_restored || 0) > 0 && (
                    <span className="text-[10px] px-2 py-0.5 rounded-lg bg-teal-500/15 text-teal-600 dark:text-teal-300 font-bold">
                      إعادة رصيد دائن: {formatCurrency(ret.credit_balance_restored || 0)}
                    </span>
                  )}
                  {(ret.customer_credit_added || 0) > 0 && (
                    <span className="text-[10px] px-2 py-0.5 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-300 font-bold">
                      رصيد عميل: {formatCurrency(ret.customer_credit_added || 0)}
                    </span>
                  )}
                  {(ret.network_refund_amount || 0) > 0 && (
                    <span className="text-[10px] px-2 py-0.5 rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-bold">
                      رد شبكة: {formatCurrency(ret.network_refund_amount || 0)}
                    </span>
                  )}
                  {(ret.bank_refund_amount || 0) > 0 && (
                    <span className="text-[10px] px-2 py-0.5 rounded-lg bg-purple-500/15 text-purple-600 dark:text-purple-300 font-bold">
                      تحويل بنكي: {formatCurrency(ret.bank_refund_amount || 0)}
                    </span>
                  )}
                  {(ret.cash_refund_amount || 0) > 0 && (
                    <span className="text-[10px] px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-bold">
                      رد نقدي: {formatCurrency(ret.cash_refund_amount || 0)}
                    </span>
                  )}
                  {ret.condition === 'damaged' && (
                    <span className="text-[10px] px-2 py-0.5 rounded-lg bg-red-500/15 text-red-600 dark:text-red-300 font-bold">
                      تالف
                    </span>
                  )}
                  {ret.operator_name && (
                    <span className={`text-[10px] px-2 py-0.5 rounded-lg ${isDarkMode ? 'bg-white/5' : 'bg-gray-100'} ${theme.textSecondary}`}>
                      بواسطة: {ret.operator_name}
                    </span>
                  )}
                </div>

                {/* Card Actions */}
                <div className={`grid ${ret.customer_id ? 'grid-cols-4' : 'grid-cols-3'} gap-1.5 pt-1 border-t ${theme.borderColor}`}>
                  <button
                    type="button"
                    onClick={() => setSelectedReturn(ret)}
                    className={`min-h-[42px] rounded-xl text-[10px] font-bold flex items-center justify-center gap-1 border ${theme.borderColor} hover:bg-[#C9A961]/10`}
                  >
                    <Receipt className="w-3.5 h-3.5 text-[#C9A961]" />
                    <span>التفاصيل</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleShareReturn(ret)}
                    className={`min-h-[42px] rounded-xl text-[10px] font-bold flex items-center justify-center gap-1 border ${theme.borderColor} hover:bg-[#C9A961]/10`}
                  >
                    <Share2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>مشاركة</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePrintReturn(ret)}
                    className={`min-h-[42px] rounded-xl text-[10px] font-bold flex items-center justify-center gap-1 border ${theme.borderColor} hover:bg-[#C9A961]/10`}
                  >
                    <Printer className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    <span>طباعة</span>
                  </button>
                  {ret.customer_id && (
                    <button
                      type="button"
                      onClick={() => handleOpenCustomerStatement(ret.customer_id!)}
                      className={`min-h-[42px] rounded-xl text-[10px] font-bold flex items-center justify-center gap-1 border ${theme.borderColor} hover:bg-[#C9A961]/10`}
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>الكشف</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Return From Invoice Modal */}
      {showFromInvoiceModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="مرتجع من فاتورة سابقة"
          data-modal-overlay="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isSubmittingInvoice) setShowFromInvoiceModal(false);
          }}
          className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-xs overflow-y-auto overscroll-contain"
        >
          <div
            className={`${theme.cardBg} rounded-t-3xl sm:rounded-3xl w-full max-w-md max-h-[92dvh] overflow-y-auto overscroll-contain p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl border ${
              isDarkMode ? 'border-emerald-800' : 'border-[#C9A961]'
            } space-y-3`}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className={`font-bold text-sm ${theme.textPrimary}`}>مرتجع من فاتورة سابقة</h3>
              <button
                type="button"
                aria-label="إغلاق"
                disabled={isSubmittingInvoice}
                onClick={() => setShowFromInvoiceModal(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-gray-500/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {invoiceModalError && (
              <div className="bg-[#8B2E2E]/15 border border-[#8B2E2E]/60 text-[#8B2E2E] dark:text-red-300 rounded-xl p-2.5 text-xs font-bold flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{invoiceModalError}</span>
              </div>
            )}

            <form onSubmit={handleExecuteInvoiceReturn} noValidate className="space-y-3">
              <div>
                <label className={`block text-xs font-bold ${theme.textPrimary} mb-1`}>
                  ابحث برقم الفاتورة أو اسم/هاتف العميل أو الصنف:
                </label>
                <input
                  value={invoiceSearch}
                  onChange={(e) => setInvoiceSearch(e.target.value)}
                  placeholder="مثال: 12 أو اسم العميل أو الصنف..."
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2.5 text-xs mb-2`}
                />
                <div className="max-h-40 overflow-y-auto space-y-1.5 overscroll-contain">
                  {filteredSales.map((sale) => {
                    const cust = sale.customer_id ? customerMap.get(sale.customer_id) : undefined;
                    const name = sale.customer_name || cust?.name || 'عميل نقدي';
                    const saleLines = getAggregatedLinesForSale(sale.id);
                    const isFree = saleLines.length === 0;
                    const allReturned = !isFree && saleLines.every((l) => l.available_qty <= 0);
                    const isSelected = Number(selectedSaleId) === sale.id;
                    return (
                      <button
                        type="button"
                        key={sale.id}
                        onClick={() => handleSaleSelectChange(String(sale.id))}
                        className={`w-full text-right rounded-xl border p-2.5 text-[11px] transition ${
                          isSelected
                            ? 'border-[#C9A961] bg-[#C9A961]/15'
                            : `${theme.borderColor} hover:bg-gray-500/5`
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold">فاتورة #{sale.id}</span>
                          <span className="font-mono font-bold text-[#C9A961]">{formatCurrency(sale.total_amount)}</span>
                        </div>
                        <div className={`flex items-center justify-between gap-2 mt-0.5 text-[10px] ${theme.textSecondary}`}>
                          <span className="truncate">{name}</span>
                          <span className="font-mono shrink-0">{sale.created_at}</span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-gray-500/15 font-bold">
                            {sale.payment_type || 'نقداً'}
                          </span>
                          {sale.remaining_amount > 0 && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300 font-bold">
                              متبقٍ: {formatCurrency(sale.remaining_amount)}
                            </span>
                          )}
                          {isFree && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-300 font-bold">
                              فاتورة حرة (بلا أصناف)
                            </span>
                          )}
                          {allReturned && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-600 dark:text-red-300 font-bold">
                              تم إرجاع كل الأصناف
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                  {!filteredSales.length && (
                    <p className={`text-[11px] ${theme.textSecondary} p-3 text-center`}>لا توجد فواتير مطابقة</p>
                  )}
                </div>
              </div>

              {selectedSale && selectedInvoiceLines.length === 0 && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] space-y-2">
                  <p className="font-bold text-amber-700 dark:text-amber-300">
                    هذه فاتورة حرة بدون أصناف مسجلة، لذا لا يمكن إرجاع أصناف منها للمخزون.
                  </p>
                  {selectedSale.customer_id && (customerMap.get(selectedSale.customer_id)?.total_debt || 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowFromInvoiceModal(false);
                        openCreditModal(selectedSale.customer_id!);
                      }}
                      className="w-full min-h-[44px] rounded-xl bg-amber-700 text-white font-bold text-xs"
                    >
                      الانتقال إلى «مرتجع دائن» لهذا العميل
                    </button>
                  )}
                </div>
              )}

              {selectedInvoiceLines.length > 0 && (
                <>
                  <div>
                    <label className={`block text-xs font-bold ${theme.textPrimary} mb-1`}>الصنف المرتجع:</label>
                    <select
                      value={selectedProductId}
                      onChange={(e) => handleProductSelectChange(Number(e.target.value))}
                      className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2.5 text-xs`}
                    >
                      {selectedInvoiceLines.map((line) => (
                        <option
                          key={line.product_id}
                          value={line.product_id}
                          className={isDarkMode ? 'bg-[#15201C] text-gray-100' : 'bg-white text-gray-900'}
                        >
                          {line.product_name} (مباع: {line.sold_qty}، مرتجع: {line.returned_qty}، متاح: {line.available_qty})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={`block text-xs font-bold ${theme.textPrimary} mb-1`}>
                      الكمية المرتجعة ({selectedLine?.unit_type || 'حبة'}):
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label="إنقاص الكمية"
                        disabled={!availableReturnQty}
                        onClick={() => handleQtyAdjust(-1)}
                        className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl border ${theme.borderColor} disabled:opacity-40`}
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        value={returnQty}
                        onChange={(e) => {
                          setInvoiceModalError(null);
                          setReturnQty(e.target.value);
                        }}
                        className={`flex-1 ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2.5 text-xs font-mono font-bold text-center`}
                        disabled={!availableReturnQty}
                      />
                      <button
                        type="button"
                        aria-label="زيادة الكمية"
                        disabled={!availableReturnQty}
                        onClick={() => handleQtyAdjust(1)}
                        className={`min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl border ${theme.borderColor} disabled:opacity-40`}
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={!availableReturnQty}
                        onClick={() => {
                          setInvoiceModalError(null);
                          setReturnQty(String(availableReturnQty));
                        }}
                        className="min-h-[44px] px-3 rounded-xl border border-[#C9A961]/50 text-[#C9A961] text-xs font-bold disabled:opacity-40"
                      >
                        الكل
                      </button>
                    </div>
                    <p className={`text-[10px] ${theme.textSecondary} mt-1`}>
                      المتاح للإرجاع: <span className="font-mono font-bold">{availableReturnQty}</span>
                      {selectedLine && selectedLine.available_qty <= 0 && ' — تم إرجاع هذا الصنف بالكامل.'}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2">
                    <div>
                      <label className={`block text-xs font-bold mb-1 ${theme.textSecondary}`}>طريقة استرداد المبلغ</label>
                      <select
                        value={refundMethodOption}
                        onChange={(e) => setRefundMethodOption(e.target.value as ReturnRefundMethod | 'auto')}
                        className={`w-full rounded-xl border px-3 py-2 text-xs font-bold ${theme.inputBg}`}
                      >
                        <option value="auto">تلقائي حسب طريقة دفع الفاتورة ({selectedSale?.payment_type || 'نقداً'})</option>
                        <option value="نقداً">نقداً (من الدرج)</option>
                        <option value="شبكة">شبكة (بدون خصم من الدرج)</option>
                        <option value="تحويل بنكي">تحويل بنكي (بدون خصم من الدرج)</option>
                        <option value="تخفيض دين" disabled={!selectedSale?.customer_id}>تخفيض دين العميل</option>
                        <option value="رصيد عميل" disabled={!selectedSale?.customer_id}>إضافة رصيد عميل</option>
                      </select>
                    </div>
                    <div>
                      <label className={`block text-xs font-bold mb-1 ${theme.textSecondary}`}>حالة البضاعة المرتجعة</label>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => setReturnCondition('resellable')}
                          className={`py-2 px-2 rounded-xl text-[11px] font-bold border transition ${returnCondition === 'resellable' ? 'bg-emerald-600 text-white border-emerald-600' : `${theme.inputBg} ${theme.textSecondary}`}`}
                        >
                          صالحة لإعادة البيع
                        </button>
                        <button
                          type="button"
                          onClick={() => setReturnCondition('damaged')}
                          className={`py-2 px-2 rounded-xl text-[11px] font-bold border transition ${returnCondition === 'damaged' ? 'bg-red-600 text-white border-red-600' : `${theme.inputBg} ${theme.textSecondary}`}`}
                        >
                          تالفة (لا تُعاد للمخزون)
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className={`block text-xs font-bold mb-1 ${theme.textSecondary}`}>ملاحظات (اختياري)</label>
                      <input
                        type="text"
                        value={returnNotes}
                        onChange={(e) => setReturnNotes(e.target.value)}
                        placeholder="سبب الإرجاع أو مرجع التحويل..."
                        className={`w-full rounded-xl border px-3 py-2 text-xs ${theme.inputBg}`}
                      />
                    </div>
                  </div>

                  {invoiceReturnPreview && (
                    <div className={`rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/25' : 'bg-gray-50'} p-3 text-[11px] space-y-1`}>
                      <div className="flex justify-between font-bold">
                        <span>قيمة المرتجع (${parseQtyInput(returnQty)} × ${formatCurrency(invoiceReturnPreview.unitPrice)}):</span>
                        <span className="font-mono text-[#8B2E2E] font-extrabold text-xs">{formatCurrency(invoiceReturnPreview.amount)}</span>
                      </div>
                      {invoiceReturnPreview.debtCredit > 0 && (
                        <div className="flex justify-between text-amber-600 dark:text-amber-300">
                          <span>سيُخصم من الدين:</span>
                          <span className="font-mono font-bold">{formatCurrency(invoiceReturnPreview.debtCredit)}</span>
                        </div>
                      )}
                      {invoiceReturnPreview.creditRestore > 0 && (
                        <div className="flex justify-between text-teal-600 dark:text-teal-300">
                          <span>سيُعاد إلى الرصيد الدائن:</span>
                          <span className="font-mono font-bold">{formatCurrency(invoiceReturnPreview.creditRestore)}</span>
                        </div>
                      )}
                      {invoiceReturnPreview.customerCreditAdded > 0 && (
                        <div className="flex justify-between text-sky-600 dark:text-sky-300">
                          <span>سيُضاف كرصيد عميل:</span>
                          <span className="font-mono font-bold">{formatCurrency(invoiceReturnPreview.customerCreditAdded)}</span>
                        </div>
                      )}
                      {invoiceReturnPreview.networkRefund > 0 && (
                        <div className="flex justify-between text-indigo-600 dark:text-indigo-300">
                          <span>سيُرد عبر الشبكة:</span>
                          <span className="font-mono font-bold">{formatCurrency(invoiceReturnPreview.networkRefund)}</span>
                        </div>
                      )}
                      {invoiceReturnPreview.bankRefund > 0 && (
                        <div className="flex justify-between text-purple-600 dark:text-purple-300">
                          <span>سيُرد بتحويل بنكي:</span>
                          <span className="font-mono font-bold">{formatCurrency(invoiceReturnPreview.bankRefund)}</span>
                        </div>
                      )}
                      {invoiceReturnPreview.cashRefund > 0 && (
                        <div className="flex justify-between text-emerald-600 dark:text-emerald-300">
                          <span>سيُرد نقداً من الصندوق:</span>
                          <span className="font-mono font-bold">{formatCurrency(invoiceReturnPreview.cashRefund)}</span>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={isSubmittingInvoice || !selectedSaleId || selectedInvoiceLines.length === 0 || !availableReturnQty}
                  className="flex-1 min-h-[48px] bg-[#0B3D2E] text-white py-2.5 rounded-xl font-bold text-xs hover:bg-[#06231A] disabled:opacity-50 border border-[#C9A961]/40"
                >
                  {isSubmittingInvoice ? 'جاري حفظ المرتجع...' : 'تأكيد الإرجاع'}
                </button>
                <button
                  type="button"
                  disabled={isSubmittingInvoice}
                  onClick={() => setShowFromInvoiceModal(false)}
                  className={`min-h-[48px] px-4 py-2.5 border ${theme.borderColor} rounded-xl text-xs font-bold ${theme.textSecondary} hover:bg-gray-500/10`}
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Credit Return Modal */}
      {showCreditModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="مرتجع دائن"
          data-modal-overlay="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isSubmittingCredit) setShowCreditModal(false);
          }}
          className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-xs overflow-y-auto overscroll-contain"
        >
          <div
            className={`${theme.cardBg} rounded-t-3xl sm:rounded-3xl w-full max-w-md max-h-[92dvh] overflow-y-auto overscroll-contain p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl border ${
              isDarkMode ? 'border-amber-800' : 'border-amber-400'
            } space-y-3`}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className={`font-bold text-sm ${theme.textPrimary}`}>مرتجع دائن (خصم من الدين)</h3>
              <button
                type="button"
                aria-label="إغلاق"
                disabled={isSubmittingCredit}
                onClick={() => setShowCreditModal(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-gray-500/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className={`text-[10px] ${theme.textSecondary} rounded-xl bg-amber-500/10 border border-amber-500/30 p-2`}>
              ملاحظة: المرتجع الدائن يخصم المبلغ من مديونية العميل مباشرةً ولا يزيد كمية المخزون تلقائياً.
            </p>

            {creditModalError && (
              <div className="bg-[#8B2E2E]/15 border border-[#8B2E2E]/60 text-[#8B2E2E] dark:text-red-300 rounded-xl p-2.5 text-xs font-bold flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{creditModalError}</span>
              </div>
            )}

            <form onSubmit={handleExecuteCreditReturn} noValidate className="space-y-3">
              <div>
                <label className={`block text-xs font-bold ${theme.textPrimary} mb-1`}>اختر العميل المدين:</label>
                <input
                  type="text"
                  value={creditCustomerSearch}
                  onChange={(e) => setCreditCustomerSearch(e.target.value)}
                  placeholder="ابحث باسم أو هاتف العميل..."
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2 text-xs mb-1.5`}
                />
                <select
                  disabled={isRestricted}
                  value={creditCustomerId}
                  onChange={(e) => {
                    setCreditModalError(null);
                    setCreditCustomerId(e.target.value ? Number(e.target.value) : '');
                  }}
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2.5 text-xs`}
                >
                  <option value="" className={isDarkMode ? 'bg-[#15201C] text-gray-100' : 'bg-white text-gray-900'}>
                    -- اختر العميل --
                  </option>
                  {filteredCreditCustomers.map((c) => (
                    <option key={c.id} value={c.id} className={isDarkMode ? 'bg-[#15201C] text-gray-100' : 'bg-white text-gray-900'}>
                      {c.name} — الدين: {formatCurrency(c.total_debt)}{c.total_debt <= 0 ? ' (لا يوجد دين)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={`block text-xs font-bold ${theme.textPrimary} mb-1`}>الصنف المرجعي:</label>
                {products.length === 0 ? (
                  <p className="text-[11px] text-[#8B2E2E] dark:text-red-300 font-bold p-2 rounded-xl border border-[#8B2E2E]/40 bg-[#8B2E2E]/10">
                    لا توجد أصناف في المخزون بعد. أضف صنفاً واحداً على الأقل لإكمال المرتجع الدائن.
                  </p>
                ) : (
                  <select
                    disabled={isRestricted}
                    value={creditProductId}
                    onChange={(e) => {
                      setCreditModalError(null);
                      setCreditProductId(Number(e.target.value));
                    }}
                    className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2.5 text-xs`}
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id} className={isDarkMode ? 'bg-[#15201C] text-gray-100' : 'bg-white text-gray-900'}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className={`text-xs font-bold ${theme.textPrimary}`}>المبلغ المراد خصمه (ر.ي):</label>
                  {selectedCreditCustomer && selectedCreditCustomer.total_debt > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCreditModalError(null);
                        setCreditAmount(String(roundMoney(selectedCreditCustomer.total_debt)));
                      }}
                      className="text-[11px] font-bold text-[#C9A961] hover:underline min-h-[32px] px-1"
                    >
                      خصم كامل الدين
                    </button>
                  )}
                </div>
                <input
                  disabled={isRestricted}
                  type="number"
                  inputMode="decimal"
                  step="any"
                  placeholder="أدخل قيمة المرتجع..."
                  value={creditAmount}
                  onChange={(e) => {
                    setCreditModalError(null);
                    setCreditAmount(e.target.value);
                  }}
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2.5 text-xs font-mono font-bold`}
                />
              </div>

              {selectedCreditCustomer && (
                <div className={`rounded-xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/25' : 'bg-gray-50'} p-3 text-[11px] space-y-1`}>
                  <div className="flex justify-between">
                    <span className={theme.textSecondary}>الدين الحالي:</span>
                    <span className="font-mono font-bold">{formatCurrency(selectedCreditCustomer.total_debt)}</span>
                  </div>
                  {creditAmountValid && (
                    <div className="flex justify-between text-emerald-600 dark:text-emerald-300 font-bold">
                      <span>الدين بعد الخصم:</span>
                      <span className="font-mono">
                        {formatCurrency(roundMoney(Math.max(0, selectedCreditCustomer.total_debt - parsedCreditAmount)))}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={isRestricted || isSubmittingCredit || products.length === 0}
                  className="flex-1 min-h-[48px] bg-amber-700 text-white py-2.5 rounded-xl font-bold text-xs hover:bg-amber-800 disabled:opacity-50 border border-amber-500/40"
                >
                  {isSubmittingCredit ? 'جاري حفظ الخصم...' : 'تأكيد الخصم من الدين'}
                </button>
                <button
                  type="button"
                  disabled={isSubmittingCredit}
                  onClick={() => setShowCreditModal(false)}
                  className={`min-h-[48px] px-4 py-2.5 border ${theme.borderColor} rounded-xl text-xs font-bold ${theme.textSecondary} hover:bg-gray-500/10`}
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Return Details / Receipt Modal */}
      {selectedReturn && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="تفاصيل إيصال المرتجع"
          data-modal-overlay="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedReturn(null);
          }}
          className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-xs overflow-y-auto overscroll-contain"
        >
          <div
            className={`${theme.cardBg} rounded-t-3xl sm:rounded-3xl w-full max-w-sm max-h-[92dvh] overflow-y-auto overscroll-contain p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl border ${theme.borderColor} space-y-3`}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className={`font-bold text-sm ${theme.textPrimary}`}>إيصال المرتجع RET-{selectedReturn.id}</h3>
                <p className={`text-[10px] font-mono ${theme.textSecondary}`}>{selectedReturn.created_at}</p>
              </div>
              <button
                type="button"
                aria-label="إغلاق"
                onClick={() => setSelectedReturn(null)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-gray-500/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className={`rounded-2xl border ${theme.borderColor} ${isDarkMode ? 'bg-black/25' : 'bg-gray-50'} p-3.5 space-y-2 text-xs`}>
              <div className="flex justify-between">
                <span className={theme.textSecondary}>نوع العملية:</span>
                <span className="font-bold">
                  {selectedReturn.type === 'invoice' ? `مرتجع من فاتورة #${selectedReturn.sale_id}` : 'مرتجع دائن (تسوية دين)'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className={theme.textSecondary}>الصنف:</span>
                <span className="font-bold">{productMap.get(selectedReturn.product_id)?.name || `صنف #${selectedReturn.product_id}`}</span>
              </div>
              <div className="flex justify-between">
                <span className={theme.textSecondary}>العميل:</span>
                <span className="font-bold">{selectedReturn.customer_id ? customerMap.get(selectedReturn.customer_id)?.name || 'عميل' : 'عميل نقدي'}</span>
              </div>
              <div className="flex justify-between">
                <span className={theme.textSecondary}>الكمية:</span>
                <span className="font-mono font-bold">{selectedReturn.qty}</span>
              </div>
              {selectedReturn.operator_name && (
                <div className="flex justify-between">
                  <span className={theme.textSecondary}>الموظف:</span>
                  <span className="font-bold">{selectedReturn.operator_name}</span>
                </div>
              )}
              <div className={`border-t ${theme.borderColor} pt-2 space-y-1`}>
                <div className="flex justify-between font-bold text-sm">
                  <span>إجمالي المرتجع:</span>
                  <span className="font-mono text-[#8B2E2E]">- {formatCurrency(selectedReturn.amount)}</span>
                </div>
                {(selectedReturn.debt_credit_amount || 0) > 0 && (
                  <div className="flex justify-between text-amber-600 dark:text-amber-300">
                    <span>خصم من الدين:</span>
                    <span className="font-mono font-bold">{formatCurrency(selectedReturn.debt_credit_amount || 0)}</span>
                  </div>
                )}
                {(selectedReturn.credit_balance_restored || 0) > 0 && (
                  <div className="flex justify-between text-teal-600 dark:text-teal-300">
                    <span>إعادة رصيد دائن:</span>
                    <span className="font-mono font-bold">{formatCurrency(selectedReturn.credit_balance_restored || 0)}</span>
                  </div>
                )}
                {(selectedReturn.customer_credit_added || 0) > 0 && (
                  <div className="flex justify-between text-sky-600 dark:text-sky-300">
                    <span>رصيد مضاف للعميل:</span>
                    <span className="font-mono font-bold">{formatCurrency(selectedReturn.customer_credit_added || 0)}</span>
                  </div>
                )}
                {(selectedReturn.network_refund_amount || 0) > 0 && (
                  <div className="flex justify-between text-indigo-600 dark:text-indigo-300">
                    <span>رد عبر الشبكة:</span>
                    <span className="font-mono font-bold">{formatCurrency(selectedReturn.network_refund_amount || 0)}</span>
                  </div>
                )}
                {(selectedReturn.bank_refund_amount || 0) > 0 && (
                  <div className="flex justify-between text-purple-600 dark:text-purple-300">
                    <span>رد بتحويل بنكي:</span>
                    <span className="font-mono font-bold">{formatCurrency(selectedReturn.bank_refund_amount || 0)}</span>
                  </div>
                )}
                {(selectedReturn.cash_refund_amount || 0) > 0 && (
                  <div className="flex justify-between text-emerald-600 dark:text-emerald-300">
                    <span>رد نقدي من الصندوق:</span>
                    <span className="font-mono font-bold">{formatCurrency(selectedReturn.cash_refund_amount || 0)}</span>
                  </div>
                )}
                {selectedReturn.refund_method && (
                  <div className="flex justify-between">
                    <span className={theme.textSecondary}>طريقة الاسترداد:</span>
                    <span className="font-bold">{selectedReturn.refund_method}</span>
                  </div>
                )}
                {selectedReturn.condition && (
                  <div className="flex justify-between">
                    <span className={theme.textSecondary}>حالة البضاعة:</span>
                    <span className={`font-bold ${selectedReturn.condition === 'damaged' ? 'text-red-500' : 'text-emerald-600'}`}>
                      {selectedReturn.condition === 'damaged' ? 'تالفة (لم تُعد للمخزون)' : 'صالحة لإعادة البيع'}
                    </span>
                  </div>
                )}
                {selectedReturn.notes && (
                  <div className="text-[11px] pt-1">
                    <span className={theme.textSecondary}>ملاحظات: </span>
                    <span>{selectedReturn.notes}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleShareReturn(selectedReturn)}
                className="min-h-[46px] rounded-xl bg-[#0B3D2E] text-white font-bold text-xs flex items-center justify-center gap-1.5 border border-[#C9A961]/40"
              >
                <Share2 className="w-4 h-4 text-[#C9A961]" />
                <span>مشاركة الإيصال</span>
              </button>
              <button
                type="button"
                onClick={() => void handlePrintReturn(selectedReturn)}
                className={`min-h-[46px] rounded-xl border ${theme.borderColor} font-bold text-xs flex items-center justify-center gap-1.5`}
              >
                <Printer className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>طباعة حرارية</span>
              </button>
            </div>

            {selectedReturn.customer_id && (
              <button
                type="button"
                onClick={() => {
                  const cid = selectedReturn.customer_id!;
                  setSelectedReturn(null);
                  handleOpenCustomerStatement(cid);
                }}
                className="w-full min-h-[46px] rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 font-bold text-xs flex items-center justify-center gap-1.5"
              >
                <ExternalLink className="w-4 h-4" />
                <span>فتح كشف حساب العميل</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedReturn(null)}
              className={`w-full min-h-[46px] rounded-xl border ${theme.borderColor} text-xs font-bold ${theme.textSecondary}`}
            >
              إغلاق
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
