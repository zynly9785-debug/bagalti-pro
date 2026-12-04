/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { ArrowRight, Store, User, Phone, Lock } from 'lucide-react';
import { db } from '../../../db/sqlite-simulation.ts';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { validateStructuredFullName } from '../../../utils/appRules.ts';
import { registerMerchant } from '../../../services/authService.ts';

interface RegisterScreenProps {
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
  onBack?: () => void;
}

export const RegisterScreen: React.FC<RegisterScreenProps> = ({ onNavigate, onBack }) => {
  const { theme } = useTheme();
  const [storeName, setStoreName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [secondName, setSecondName] = useState('');
  const [thirdName, setThirdName] = useState('');
  const [fourthAndLastName, setFourthAndLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [district, setDistrict] = useState('');
  const [neighborhood, setNeighborhood] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (
      !storeName.trim() ||
      !firstName.trim() ||
      !secondName.trim() ||
      !thirdName.trim() ||
      !fourthAndLastName.trim() ||
      !phone.trim() ||
      !password.trim() ||
      !governorate.trim() ||
      !district.trim() ||
      !neighborhood.trim()
    ) {
      setError('يرجى ملء جميع الحقول المطلوبة');
      return;
    }

    const nameValidation = validateStructuredFullName({
      firstName,
      secondName,
      thirdName,
      fourthAndLastName,
    });
    if (!nameValidation.isValid) {
      setError(nameValidation.error || 'يرجى التحقق من كتابة الاسم الرباعي أو الخماسي بشكل صحيح');
      return;
    }

    setBusy(true);
    try {
      const newUser = await registerMerchant({
        storeName,
        ownerName: nameValidation.combinedName,
        phone,
        password,
        governorate,
        district,
        neighborhood,
      });
      setPhone(newUser.phone);
      db.saveSharedPreferences({
        user_id: newUser.id,
        store_id: newUser.id,
        status: 'active',
      });
      onNavigate('dashboard', {
        storeName,
        isSuspended: false,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر إنشاء الحساب. تحقق من الاتصال وإعدادات الهاتف.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`flex-1 flex flex-col ${theme.screenBg} ${theme.textPrimary}`}>
      <div className="bg-[#0B3D2E] text-white p-4 flex items-center justify-between shadow-md border-b border-[#C9A961]/30">
        <button type="button" onClick={() => (onBack ? onBack() : onNavigate('login'))} className="p-1 hover:bg-white/10 rounded-full" aria-label="رجوع">
          <ArrowRight className="w-5 h-5" />
        </button>
        <h2 className="font-bold text-sm">إنشاء حساب بقالة جديد</h2>
        <div className="w-5" />
      </div>

      <div className="flex-1 overflow-y-auto p-5">
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className={`block text-xs font-bold mb-1 ${theme.textPrimary}`}>اسم البقالة / المتجر:</label>
            <div className="relative">
              <input
                type="text"
                placeholder="مثال: بقالة النور الحديثة"
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#C9A961]`}
                required
              />
              <Store className="w-4 h-4 text-[#C9A961] absolute left-3 top-2.5" />
            </div>
          </div>

          <div className={`rounded-2xl border ${theme.borderColor} p-3 space-y-2.5`}>
            <div className="flex items-center gap-1.5">
              <User className="w-4 h-4 text-[#C9A961]" />
              <span className={`text-xs font-bold ${theme.textPrimary}`}>اسم المالك الكامل (إجباري):</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className={`block text-[11px] font-bold mb-1 ${theme.textPrimary}`}>الاسم الأول:</label>
                <input
                  type="text"
                  aria-label="الاسم الأول"
                  placeholder="مثال: محمد"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#C9A961]`}
                  required
                />
              </div>
              <div>
                <label className={`block text-[11px] font-bold mb-1 ${theme.textPrimary}`}>الاسم الثاني:</label>
                <input
                  type="text"
                  aria-label="الاسم الثاني"
                  placeholder="مثال: علي"
                  value={secondName}
                  onChange={(e) => setSecondName(e.target.value)}
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#C9A961]`}
                  required
                />
              </div>
              <div>
                <label className={`block text-[11px] font-bold mb-1 ${theme.textPrimary}`}>الاسم الثالث:</label>
                <input
                  type="text"
                  aria-label="الاسم الثالث"
                  placeholder="مثال: صالح"
                  value={thirdName}
                  onChange={(e) => setThirdName(e.target.value)}
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#C9A961]`}
                  required
                />
              </div>
            </div>

            <div>
              <label className={`block text-[11px] font-bold mb-1 ${theme.textPrimary}`}>
                الاسم الرابع واللقب (أو اللقب مباشرة إذا لا يوجد اسم رابع):
              </label>
              <input
                type="text"
                aria-label="الاسم الرابع واللقب"
                placeholder="مثال: أحمد الحيمي — أو اللقب فقط: الحيمي"
                value={fourthAndLastName}
                onChange={(e) => setFourthAndLastName(e.target.value)}
                className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#C9A961]`}
                required
              />
              <p className={`mt-1 text-[10px] ${theme.textSecondary}`}>
                أدخل الاسم الرابع واللقب معاً (خماسي)، أو أدخل اللقب مباشرة إذا لم يوجد اسم رابع (رباعي).
              </p>
            </div>
          </div>

          <div>
            <label className={`block text-xs font-bold mb-1 ${theme.textPrimary}`}>رقم الهاتف:</label>
            <div className="relative">
              <input
                type="tel"
                placeholder="مثال: 775001122"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className={`w-full text-right ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#C9A961]`}
                required
              />
              <Phone className="w-4 h-4 text-[#C9A961] absolute left-3 top-2.5" />
            </div>
          </div>

          <div>
            <label className={`block text-xs font-bold mb-1 ${theme.textPrimary}`}>كلمة المرور:</label>
            <div className="relative">
              <input
                type="password"
                placeholder="كلمة مرور الدخول"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#C9A961]`}
                required
              />
              <Lock className="w-4 h-4 text-[#C9A961] absolute left-3 top-2.5" />
            </div>
          </div>

          <div className="space-y-2 pt-1">
            {[
              ['المحافظة', governorate, setGovernorate, 'اكتب اسم المحافظة'],
              ['المديرية', district, setDistrict, 'اكتب اسم المديرية'],
              ['الحارة', neighborhood, setNeighborhood, 'اكتب اسم الحارة'],
            ].map(([label, value, setter, placeholder]: any) => (
              <div key={label}>
                <label className={`block text-[11px] font-bold mb-1 ${theme.textPrimary}`}>{label} (مطلوب):</label>
                <input
                  type="text"
                  value={value}
                  onChange={(e) => setter(e.target.value)}
                  placeholder={placeholder}
                  className={`w-full ${theme.inputBg} border ${theme.borderColor} ${theme.textPrimary} rounded-xl p-2 text-xs`}
                  required
                />
              </div>
            ))}
          </div>

          {error && (
            <p role="alert" className="text-xs text-[#8B2E2E] font-bold bg-red-50 p-2 rounded-xl">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full bg-[#0B3D2E] text-white py-3 rounded-xl font-bold text-xs hover:bg-[#06231A] active:scale-98 transition shadow-md mt-4 border border-[#C9A961]/40 disabled:opacity-60"
          >
            {busy ? 'جارٍ إنشاء الحساب…' : 'إنشاء الحساب والدخول'}
          </button>
        </form>
      </div>
    </div>
  );
};
