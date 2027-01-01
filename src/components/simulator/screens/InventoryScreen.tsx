/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import { ArrowRight, Plus, Edit, Trash2, Search, Package, AlertTriangle, Calendar, Layers, Printer } from 'lucide-react';
import { db } from '../../../db/sqlite-simulation.ts';
import { Product } from '../../../types/index.ts';
import { formatCurrency, checkItemExpiryStatus } from '../../../utils/pureLogic.ts';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { Scan } from 'lucide-react';
import { BarcodeScannerModal } from '../BarcodeScannerModal.tsx';
import { AnimatedNumber } from '../../motion/MotionPrimitives.tsx';
import { buildInventoryReportDocument, printUnifiedDocument } from '../../../services/printDocumentService.ts';

interface InventoryScreenProps {
  storeId: number;
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
}

const CATEGORIES = ['الكل', 'مواد أساسية', 'ألبان وأجبان', 'حبوب وبقوليات', 'زيوت وسمن', 'معلبات', 'مخبوزات', 'مشروبات ومياه'];

export const InventoryScreen: React.FC<InventoryScreenProps> = ({ storeId, onNavigate }) => {
  const { isDarkMode, theme } = useTheme();
  const restriction = db.getStoreRestriction(storeId);
  const isRestricted = restriction.restricted;
  const [products, setProducts] = useState<Product[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('الكل');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<Product | null>(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(60);
  const lowStockAlertsEnabled = db.getSharedPreferences().low_stock_alerts_enabled !== false;

  // Edit form state
  const [editSalePrice, setEditSalePrice] = useState('');
  const [editCostPrice, setEditCostPrice] = useState('');
  const [editQuantity, setEditQuantity] = useState('');
  const [editExpiryDate, setEditExpiryDate] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [printMessage, setPrintMessage] = useState<string | null>(null);
  const [lastUpdatedId, setLastUpdatedId] = useState<number | null>(null);

  useEffect(() => {
    loadProducts();
  }, [storeId]);

  const loadProducts = () => {
    const list = db.getProducts(storeId);
    setProducts(list);
  };

  useEffect(() => {
    setVisibleCount(60);
  }, [searchQuery, selectedCategory, storeId]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const matchesSearch = !q || p.name.toLowerCase().includes(q) || p.barcode.includes(searchQuery.trim());
      const matchesCategory = selectedCategory === 'الكل' || p.category === selectedCategory;
      return matchesSearch && matchesCategory;
    });
  }, [products, searchQuery, selectedCategory]);

  const visibleProducts = useMemo(() => filteredProducts.slice(0, visibleCount), [filteredProducts, visibleCount]);

  const openEditDialog = (p: Product) => {
    if (isRestricted) return;
    setEditingProduct(p);
    setEditSalePrice(p.sale_price.toString());
    setEditCostPrice(p.cost_price.toString());
    setEditQuantity(p.quantity.toString());
    setEditExpiryDate(p.expiry_date || '');
    setEditCategory(p.category || 'مواد أساسية');
  };

  const handleSaveEdit = async () => {
    if (!editingProduct || isRestricted) return;
    setErrorMessage(null);
    const sale = Number(editSalePrice) || editingProduct.sale_price;
    const cost = Number(editCostPrice) || editingProduct.cost_price;
    const qty = Number(editQuantity) || editingProduct.quantity;

    try {
      await db.runCriticalWrite(() =>
        db.updateProduct(storeId, editingProduct.id, {
          sale_price: sale,
          cost_price: cost,
          quantity: qty,
          expiry_date: editExpiryDate || undefined,
          category: editCategory || undefined,
        }),
      );
    } catch (error) {
      setErrorMessage(`لم يتم حفظ تعديل الصنف في قاعدة البيانات: ${error instanceof Error ? error.message : 'خطأ تخزين'}. لم يتغير المخزون.`);
      return;
    }

    const updatedId = editingProduct.id;
    setEditingProduct(null);
    setLastUpdatedId(updatedId);
    loadProducts();
    window.setTimeout(() => {
      setLastUpdatedId((cur) => (cur === updatedId ? null : cur));
    }, 900);
  };

  const handleConfirmDelete = async () => {
    if (!deleteCandidate || isRestricted) return;
    setErrorMessage(null);
    try {
      await db.runCriticalWrite(() => db.softDeleteProduct(storeId, deleteCandidate.id));
    } catch (error) {
      setErrorMessage(`لم يتم حذف الصنف في قاعدة البيانات: ${error instanceof Error ? error.message : 'خطأ تخزين'}. لا يزال الصنف موجوداً.`);
      return;
    }
    setDeleteCandidate(null);
    loadProducts();
  };

  return (
    <div className={`flex-1 flex flex-col overflow-hidden relative transition-colors duration-300 ${theme.screenBg}`}>
      {/* Header */}
      <div className="bp-brand-header text-white p-3.5 flex items-center justify-between shadow-md">
        <div className="flex items-center gap-2">
          <button
            onClick={() => onNavigate('dashboard')}
            className="p-1 hover:bg-white/10 rounded-full"
            title="رجوع للرئيسية"
          >
            <ArrowRight className="w-5 h-5" />
          </button>
          <h2 className="font-bold text-sm">إدارة المخزون والأصناف</h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const storeName = db.findUserById(storeId)?.store_name || 'بقالتي برو';
              const doc = buildInventoryReportDocument({
                storeName,
                products: filteredProducts,
                mode: 'all',
              });
              void printUnifiedDocument(doc)
                .then((res) => {
                  setPrintMessage(res.message);
                  window.setTimeout(() => setPrintMessage(null), 3500);
                })
                .catch((err) => setErrorMessage(err instanceof Error ? err.message : 'تعذرت طباعة تقرير المخزون.'));
            }}
            className="rounded-xl bg-white/15 hover:bg-white/25 px-2.5 py-1.5 text-[11px] font-bold flex items-center gap-1"
            aria-label="طباعة تقرير المخزون"
          >
            <Printer className="w-3.5 h-3.5 text-[#C9A961]" />
            <span>طباعة</span>
          </button>
          <span className="text-xs text-[#C9A961] font-mono font-bold">
            {products.length} صنف نشط
          </span>
        </div>
      </div>

      {isRestricted && (
        <div className="bg-[#8B2E2E] text-white px-3 py-1.5 text-[11px] font-bold flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{restriction.message}</span>
        </div>
      )}
      {printMessage && (
        <div role="status" className="bg-emerald-700 text-white px-3 py-1.5 text-[11px] font-bold text-center">
          {printMessage}
        </div>
      )}
      {errorMessage && (
        <div role="alert" className="bg-red-50 border-b border-red-200 text-red-800 px-3 py-2 text-[11px] font-bold flex items-center justify-between gap-2">
          <span>{errorMessage}</span>
          <button onClick={() => setErrorMessage(null)} className="text-red-700 underline shrink-0">إغلاق</button>
        </div>
      )}

      {/* Search Input & Category Pills */}
      <div className={`p-3 border-b space-y-2 transition-colors duration-300 ${theme.cardBg}`}>
        <div className="flex gap-2">
          <div className="relative flex-1">
            <input
              type="text"
              placeholder="بحث في المخزون بالاسم أو الباركود..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`w-full rounded-xl pl-9 pr-3 py-2 text-xs focus:outline-none border ${theme.inputBg}`}
            />
            <Search className="w-4 h-4 text-gray-400 pointer-events-none absolute left-3 top-2.5" />
          </div>
          <button disabled={isRestricted} onClick={() => setIsScannerOpen(true)} className="bg-[#0B3D2E] text-[#C9A961] px-3 rounded-xl flex items-center gap-1 text-xs font-bold shrink-0"><Scan className="w-4 h-4"/> مسح</button>
        </div>

        {/* Category Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`shrink-0 px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                selectedCategory === cat
                  ? 'bg-[#0B3D2E] text-[#C9A961] shadow-2xs font-bold'
                  : isDarkMode
                  ? 'bg-[#141F1A] text-gray-300 hover:bg-[#1a2822]'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Products List (RecyclerView) */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5 pb-20">
        {filteredProducts.length === 0 ? (
          <div className="text-center py-12 text-gray-400">
            <Package className="w-12 h-12 mx-auto text-gray-400 mb-2" />
            <p className="text-xs font-semibold">لا توجد منتجات مطابقة للبحث</p>
          </div>
        ) : (
          visibleProducts.map((p, idx) => {
            const isLowStock = lowStockAlertsEnabled && p.quantity <= p.min_stock;
            const expiryStatus = checkItemExpiryStatus(p.expiry_date, 60);
            const justUpdated = lastUpdatedId === p.id;

            return (
              <div
                key={p.id}
                className={`bp-fast-item bp-stagger-card bp-lux-card rounded-2xl p-3 border transition-colors ${theme.cardBg} ${
                  justUpdated ? 'bp-soft-flash border-[#C9A961]' : ''
                }`}
                style={{ '--bp-delay': `${Math.min(idx, 8) * 18}ms` } as React.CSSProperties}
              >
                <div className="flex justify-between items-start">
                  <div className="flex-1 pr-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`bp-pressable inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${
                          isDarkMode ? 'bg-emerald-950/70 border-emerald-800 text-[#C9A961]' : 'bg-emerald-50 border-emerald-200 text-[#0B3D2E]'
                        }`}
                      >
                        <Package className="w-3.5 h-3.5" />
                      </span>
                      <h3 className={`font-bold text-xs ${theme.textPrimary}`}>{p.name}</h3>
                      {p.category && (
                        <span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold border ${
                          isDarkMode ? 'bg-emerald-950 text-emerald-300 border-emerald-800' : 'bg-emerald-50 text-[#0B3D2E] border-emerald-100'
                        }`}>
                          {p.category}
                        </span>
                      )}
                    </div>
                    <p className={`text-[10px] font-mono mt-0.5 ${theme.textSecondary}`}>
                      باركود: {p.barcode} | الوحدة: {p.unit_type}{p.base_units_per_sale_unit && p.base_units_per_sale_unit > 1 ? ` | ${p.units_per_pack ? `${p.units_per_pack} ${p.base_unit_name || 'حبة'}/باكيت` : ''}${p.packs_per_carton ? ` × ${p.packs_per_carton} باكيت/كرتون` : ''} (المعامل ${p.base_units_per_sale_unit})` : ''}
                    </p>

                    {/* Expiry Date & Low Stock Badges */}
                    <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                      {p.expiry_date && (
                        <span
                          className={`text-[9px] font-mono px-1.5 py-0.5 rounded flex items-center gap-1 ${
                            expiryStatus.isExpired
                              ? 'bp-alert-breathe bg-red-950 text-red-300 border border-red-800 font-bold'
                              : expiryStatus.isNearExpiry
                              ? 'bp-alert-breathe bg-amber-950 text-amber-300 border border-amber-800 font-bold'
                              : isDarkMode
                              ? 'bg-[#141F1A] text-gray-300'
                              : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          <Calendar className="w-2.5 h-2.5" />
                          <span>انتهاء: {p.expiry_date}</span>
                          {expiryStatus.isExpired && <span>(منتهي!)</span>}
                          {expiryStatus.isNearExpiry && <span>(باقي {expiryStatus.daysLeft} يوم)</span>}
                        </span>
                      )}

                      {isLowStock && (
                        <span className="bp-alert-breathe text-[9px] bg-red-950 text-red-300 font-bold px-1.5 py-0.5 rounded border border-red-800 flex items-center gap-0.5">
                          <AlertTriangle className="w-2.5 h-2.5" />
                          <span>كمية منخفضة!</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-left font-mono shrink-0">
                    <p className="font-extrabold text-xs text-[#C9A961]">
                      {formatCurrency(p.sale_price)}
                    </p>
                    <p className={`text-[10px] ${theme.textMuted}`}>
                      تكلفة: {p.cost_price} ر.ي
                    </p>
                  </div>
                </div>

                {/* Stock Quantity & Actions */}
                <div className="flex items-center justify-between mt-2.5 pt-2 border-t border-gray-700/20 text-xs">
                  <div className="flex items-center gap-1 font-mono">
                    <span className={`text-[11px] ${theme.textSecondary}`}>المخزون الحالي:</span>
                    <span
                      className={`font-bold text-xs ${
                        isLowStock ? 'text-red-400' : 'text-emerald-400'
                      }`}
                    >
                      <AnimatedNumber value={p.quantity} formatter={(v) => String(Math.round(v))} />{' '}
                      {p.base_units_per_sale_unit && p.base_units_per_sale_unit > 1 ? (p.base_unit_name || 'حبة أساسية') : p.unit_type}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      disabled={isRestricted}
                      onClick={() => openEditDialog(p)}
                      className="bp-pressable p-1.5 hover:bg-emerald-50 text-[#0B3D2E] rounded-lg transition"
                      title="تعديل السعر والمخزون"
                    >
                      <Edit className="w-3.5 h-3.5" />
                    </button>
                    <button
                      disabled={isRestricted}
                      onClick={() => setDeleteCandidate(p)}
                      className="bp-pressable p-1.5 hover:bg-red-50 text-red-500 rounded-lg transition"
                      title="حذف الصنف (تعطيل)"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
        {filteredProducts.length > visibleCount && (
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => prev + 60)}
            className="w-full rounded-xl border border-[#C9A961]/60 bg-white/80 dark:bg-[#121B17] py-2.5 text-xs font-bold text-[#0B3D2E] dark:text-[#F3D892]"
          >
            عرض المزيد ({filteredProducts.length - visibleCount} صنف متبقٍ)
          </button>
        )}
      </div>

      {/* FAB: Add Product */}
      <button
        disabled={isRestricted}
        onClick={() => onNavigate('addProduct')}
        className="absolute bottom-4 left-4 w-12 h-12 rounded-2xl bg-[#0B3D2E] text-white flex items-center justify-center shadow-xl hover:bg-[#06231A] active:scale-95 transition border border-[#C9A961]"
        title="إضافة صنف جديد"
      >
        <Plus className="w-6 h-6 text-[#C9A961]" />
      </button>

      <BarcodeScannerModal storeId={storeId} isOpen={isScannerOpen} onClose={() => setIsScannerOpen(false)} onBarcodeDetected={(code) => { setSearchQuery(code); setIsScannerOpen(false); }} />
      {/* Edit Dialog */}
      {editingProduct && (
        <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-xs overflow-y-auto overscroll-contain">
          <div className={`${theme.cardBg} rounded-3xl w-full max-w-xs p-5 shadow-2xl border border-[#C9A961] space-y-3`}>
            <h3 className={`font-bold text-sm ${isDarkMode ? 'text-[#E5C878]' : 'text-[#0B3D2E]'}`}>
              تعديل بيانات: {editingProduct.name}
            </h3>
            {errorMessage && (
              <div role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-[11px] font-bold text-red-800">
                {errorMessage}
              </div>
            )}

            <div className="space-y-2 text-xs">
              <div>
                <label className={`block font-bold mb-0.5 ${theme.textSecondary}`}>سعر البيع (ر.ي):</label>
                <input
                  type="number"
                  value={editSalePrice}
                  disabled={isRestricted}
                  onChange={(e) => setEditSalePrice(e.target.value)}
                  className={`w-full border rounded-xl p-2 font-mono font-bold ${theme.inputBg}`}
                />
              </div>

              <div>
                <label className={`block font-bold mb-0.5 ${theme.textSecondary}`}>سعر التكلفة (ر.ي):</label>
                <input
                  type="number"
                  value={editCostPrice}
                  disabled={isRestricted}
                  onChange={(e) => setEditCostPrice(e.target.value)}
                  className={`w-full border rounded-xl p-2 font-mono ${theme.inputBg}`}
                />
              </div>

              <div>
                <label className={`block font-bold mb-0.5 ${theme.textSecondary}`}>الكمية في المخزن {editingProduct.base_units_per_sale_unit && editingProduct.base_units_per_sale_unit > 1 ? `(بوحدة ${editingProduct.base_unit_name || 'الحبة الأساسية'})` : ''}:</label>
                <input
                  type="number"
                  value={editQuantity}
                  disabled={isRestricted}
                  onChange={(e) => setEditQuantity(e.target.value)}
                  className={`w-full border rounded-xl p-2 font-mono ${theme.inputBg}`}
                />
              </div>

              <div>
                <label className={`block font-bold mb-0.5 ${theme.textSecondary}`}>تاريخ انتهاء الصلاحية:</label>
                <input
                  type="date"
                  value={editExpiryDate}
                  disabled={isRestricted}
                  onChange={(e) => setEditExpiryDate(e.target.value)}
                  className={`w-full border rounded-xl p-2 font-mono text-xs ${theme.inputBg}`}
                />
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                disabled={isRestricted}
                onClick={handleSaveEdit}
                className="flex-1 bg-[#0B3D2E] text-white py-2 rounded-xl font-bold text-xs hover:bg-[#06231A]"
              >
                حفظ التعديل
              </button>
              <button
                onClick={() => setEditingProduct(null)}
                className={`px-3 py-2 border rounded-xl text-xs font-bold ${theme.borderColor} ${theme.textPrimary} ${isDarkMode ? "hover:bg-white/10" : "hover:bg-gray-100"}`}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteCandidate && (
        <div data-modal-overlay="true" className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-xs overflow-y-auto overscroll-contain">
          <div className={`${theme.cardBg} rounded-3xl w-full max-w-xs p-5 shadow-2xl border ${isDarkMode ? 'border-red-500/50' : 'border-red-300'} text-center space-y-3`}>
            <div className={`w-10 h-10 rounded-full flex items-center justify-center mx-auto ${isDarkMode ? 'bg-red-950/60 text-red-300' : 'bg-red-100 text-[#8B2E2E]'}`}>
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h3 className={`font-bold text-sm ${theme.textPrimary}`}>تعطيل / حذف الصنف؟</h3>
            <p className={`text-xs ${theme.textSecondary}`}>
              هل أنت متأكد من رغبتك في حذف الصنف "{deleteCandidate.name}" من قائمة البيع النشطة؟
            </p>
            {errorMessage && (
              <div role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-[11px] font-bold text-red-800">
                {errorMessage}
              </div>
            )}
            <div className="flex gap-2 pt-2">
              <button
                disabled={isRestricted}
                onClick={handleConfirmDelete}
                className="flex-1 bg-[#8B2E2E] text-white py-2 rounded-xl font-bold text-xs hover:bg-red-900"
              >
                تأكيد الحذف
              </button>
              <button
                onClick={() => setDeleteCandidate(null)}
                className={`px-3 py-2 border rounded-xl text-xs font-bold ${theme.borderColor} ${theme.textPrimary} ${isDarkMode ? "hover:bg-white/10" : "hover:bg-gray-100"}`}
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
