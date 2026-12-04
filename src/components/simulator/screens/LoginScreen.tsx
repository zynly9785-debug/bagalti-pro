/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  Phone,
  Lock,
  AlertCircle,
  PhoneCall,
  MessageCircle,
  ArrowRight,
  User,
  Eye,
  EyeOff,
  LogIn,
  ChevronRight,
  Fingerprint,
  ExternalLink,
  RefreshCw,
  Cloud,
  ShieldCheck,
  Zap,
  Headset,
  Heart,
} from 'lucide-react';
import { db } from '../../../db/sqlite-simulation.ts';
import { checkSecretTaps } from '../../../utils/pureLogic.ts';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { loginWithBiometrics } from '../../../utils/nativeServices.ts';
import { signInMerchant } from '../../../services/authService.ts';

interface LoginScreenProps {
  onNavigate: (screen: string, params?: Record<string, unknown>) => void;
  onOpenOwnerDoor: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onNavigate, onOpenOwnerDoor }) => {
  const { theme } = useTheme();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tapTimestamps, setTapTimestamps] = useState<number[]>([]);
  const [biometricEnabled, setBiometricEnabled] = useState(!!db.getSharedPreferences().biometric_enabled);
  const [busyBiometric, setBusyBiometric] = useState(false);
  const [busyLogin, setBusyLogin] = useState(false);
  const [showPasswordHelp, setShowPasswordHelp] = useState(false);

  React.useEffect(() => {
    const prefs = db.getSharedPreferences();
    if (prefs.last_phone) setPhone(prefs.last_phone);
    setBiometricEnabled(!!prefs.biometric_enabled);
  }, []);

  // Stealth 10-tap secret detection on the hero logo badge (no visual feedback, no counter)
  const handleLogoClick = () => {
    const now = Date.now();
    const newTaps = [...tapTimestamps, now];
    setTapTimestamps(newTaps);

    const isSecretTriggered = checkSecretTaps(newTaps, 500, 10);
    if (isSecretTriggered) {
      setTapTimestamps([]);
      onOpenOwnerDoor();
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusyLogin(true);
    try {
      const user = await signInMerchant(phone, password);
      const isSuspended = user.status === 'suspended';
      onNavigate('dashboard', { isSuspended, suspension_reason: user.suspension_reason, storeName: user.store_name });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'تعذر تسجيل الدخول. تحقق من الهاتف وكلمة المرور والاتصال.');
    } finally {
      setBusyLogin(false);
    }
  };

  const handleBiometricLogin = async () => {
    if (!biometricEnabled) {
      setError('قم بتسجيل الدخول بكلمة المرور أولاً ثم فعّل الدخول بالبصمة من الإعدادات ← الأمان والدخول.');
      return;
    }
    setBusyBiometric(true);
    setError(null);
    try {
      const credentials = await loginWithBiometrics();
      const user = await signInMerchant(credentials.username, credentials.password, true);
      db.saveSharedPreferences({ username: credentials.username, last_phone: credentials.username });
      onNavigate('dashboard', { isSuspended: user.status === 'suspended', suspension_reason: user.suspension_reason, storeName: user.store_name });
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      if (/no protected credentials|no credentials found/i.test(message)) {
        setError('لم تُحفظ بيانات البصمة لهذا الحساب. ادخل بكلمة المرور ثم عطّل البصمة وأعد تفعيلها من الإعدادات.');
      } else if (/cancel|canceled|cancelled/i.test(message)) {
        setError('تم إلغاء التحقق؛ يمكنك الدخول بكلمة المرور بدلاً من ذلك.');
      } else {
        setError(message || 'تعذر الدخول بالبصمة؛ استخدم كلمة المرور أو أعد تفعيل البصمة من الإعدادات.');
      }
    } finally {
      setBusyBiometric(false);
    }
  };

  if (showPasswordHelp) {
    const supportPhone = '+967778228995';
    const supportDigits = '967778228995';
    return (
      <div className={`flex-1 flex flex-col p-6 ${theme.screenBg}`} dir="rtl">
        <button
          type="button"
          onClick={() => setShowPasswordHelp(false)}
          className="flex items-center gap-2 self-start rounded-xl border px-3 py-2 text-xs font-bold"
        >
          <ArrowRight className="h-4 w-4" /> العودة لتسجيل الدخول
        </button>
        <section className={`m-auto w-full max-w-sm rounded-2xl border p-5 text-center shadow-md ${theme.cardBg}`}>
          <h2 className="mb-3 text-base font-extrabold text-[#0B3D2E] dark:text-[#C9A961]">نسيت كلمة المرور؟</h2>
          <p className={`mb-5 text-sm leading-7 ${theme.textSecondary}`}>
            لفتح متجرك، تواصل مع إدارة تطبيق بقالتي برو لمنحك كلمة مرور جديدة مؤقتة، وبعد دخولك يمكنك تغييرها مباشرة من الإعدادات ← الأمان والدخول لضمان أمان حسابك.
          </p>
          <div className="grid grid-cols-3 gap-2">
            <a href={`tel:${supportPhone}`} className="flex flex-col items-center gap-2 rounded-xl bg-emerald-700 p-3 text-xs font-bold text-white">
              <PhoneCall className="h-5 w-5" />
              اتصال
            </a>
            <a
              href={`sms:${supportPhone}?body=${encodeURIComponent('أحتاج إلى إعادة تعيين كلمة مرور حساب بقالتي برو. رقم هاتفي: ' + phone)}`}
              className="flex flex-col items-center gap-2 rounded-xl bg-slate-700 p-3 text-xs font-bold text-white"
            >
              <MessageCircle className="h-5 w-5" />
              رسائل SMS
            </a>
            <a
              href={`https://wa.me/${supportDigits}?text=${encodeURIComponent('أحتاج إلى إعادة تعيين كلمة مرور حساب بقالتي برو. رقم هاتفي: ' + phone)}`}
              target="_blank"
              rel="noreferrer"
              className="flex flex-col items-center gap-2 rounded-xl bg-[#25D366] p-3 text-xs font-bold text-white"
            >
              <MessageCircle className="h-5 w-5" />
              واتساب
            </a>
          </div>
          <p dir="ltr" className="mt-4 text-xs font-bold text-[#0B3D2E] dark:text-[#C9A961]">
            {supportPhone}
          </p>
        </section>
      </div>
    );
  }

  return (
    <div
      dir="rtl"
      className="flex-1 flex flex-col justify-between overflow-y-auto bg-gradient-to-b from-[#072B78] via-[#DCE8FC] to-[#061D57] select-none"
    >
      {/* Top Hero Scene (exact artwork from reference) */}
      <div className="relative w-full shrink-0 overflow-hidden bg-[#062364]" style={{ aspectRatio: '1024 / 535' }}>
        <img
          src="/assets/aistudio/file_000000008808821184f9d973ab7ded0d_dfea71d8.webp"
          alt="بقالتي برو - Grocery POS نظام إدارة المبيعات والمخزون والديون"
          className="w-full h-full object-cover object-top block pointer-events-none"
        />
        {/* Invisible 10-tap Owner Secret Trigger aligned directly over the center hero app badge */}
        <button
          type="button"
          onClick={handleLogoClick}
          aria-label="بقالتي برو"
          className="absolute top-[2%] left-1/2 -translate-x-1/2 w-[28%] h-[44%] rounded-2xl bg-transparent cursor-default outline-none"
        />
      </div>

      {/* Main Frosted Glass Login Card */}
      <div className="relative z-10 mx-2.5 -mt-3 pt-1 flex-1 flex flex-col justify-start">
        {/* Electric blue glow halo under hero arch */}
        <div className="pointer-events-none mx-8 -mb-2 h-3 rounded-full bg-[#1C7BFF]/55 blur-md" />
        <div className="rounded-[26px] bg-gradient-to-b from-white/95 via-[#F2F7FF]/95 to-[#E5EFFD]/95 border-2 border-white shadow-[0_14px_34px_rgba(7,37,104,0.28)] px-3.5 pt-3 pb-2.5">
          <form onSubmit={handleLogin} className="space-y-2">
            {/* Phone Field */}
            <div>
              <label
                htmlFor="login-phone-input"
                className="flex items-center gap-1.5 text-[12.5px] font-extrabold text-[#0B2A6B] mb-1 pr-1"
              >
                <User className="w-3.5 h-3.5 text-[#144EB8] fill-[#144EB8]" />
                <span>رقم الهاتف:</span>
              </label>
              <div className="relative flex items-center rounded-full bg-gradient-to-b from-[#EDF2FA] to-[#FFFFFF] border border-[#C6D6F2] shadow-[inset_0_2px_4px_rgba(12,42,107,0.08)] focus-within:border-[#1062EA] focus-within:ring-2 focus-within:ring-[#1062EA]/20">
                <input
                  id="login-phone-input"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="أدخل رقم هاتفك..."
                  dir={phone ? 'ltr' : 'rtl'}
                  className="w-full text-right bg-transparent rounded-full pr-4 pl-12 py-2.5 text-xs font-bold text-[#0B2A6B] placeholder:text-slate-500 focus:outline-none"
                  required
                />
                <span className="absolute left-1.5 w-7 h-7 rounded-full bg-[#DCE7FB] flex items-center justify-center pointer-events-none">
                  <Phone className="w-3.5 h-3.5 text-[#0D3E99] fill-[#0D3E99]" />
                </span>
              </div>
            </div>

            {/* Password Field */}
            <div>
              <label
                htmlFor="login-password-input"
                className="flex items-center gap-1.5 text-[12.5px] font-extrabold text-[#0B2A6B] mb-1 pr-1"
              >
                <Lock className="w-3.5 h-3.5 text-[#144EB8] fill-[#144EB8]" />
                <span>كلمة المرور:</span>
              </label>
              <div className="relative flex items-center rounded-full bg-gradient-to-b from-[#EDF2FA] to-[#FFFFFF] border border-[#C6D6F2] shadow-[inset_0_2px_4px_rgba(12,42,107,0.08)] focus-within:border-[#1062EA] focus-within:ring-2 focus-within:ring-[#1062EA]/20">
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute right-2.5 p-1 text-[#0D3E99] hover:text-[#1062EA] transition z-10"
                >
                  {showPassword ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                </button>
                <input
                  id="login-password-input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="أدخل كلمة المرور..."
                  dir={password ? 'ltr' : 'rtl'}
                  className="w-full text-right bg-transparent rounded-full pr-10 pl-12 py-2.5 text-xs font-bold text-[#0B2A6B] placeholder:text-slate-500 focus:outline-none"
                  required
                />
                <span className="absolute left-1.5 w-7 h-7 rounded-full bg-[#DCE7FB] flex items-center justify-center pointer-events-none">
                  <Lock className="w-3.5 h-3.5 text-[#0D3E99] fill-[#0D3E99]" />
                </span>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-center gap-1.5 px-3 py-2 bg-red-50 text-red-700 border border-red-200 rounded-2xl text-[11px] font-bold"
              >
                <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            {/* Primary Login Pill Button */}
            <button
              type="submit"
              disabled={busyLogin}
              className="w-full relative overflow-hidden rounded-full bg-gradient-to-r from-[#062165] via-[#1164EB] to-[#082E8A] border border-[#72B9FF]/80 shadow-[0_6px_16px_rgba(12,73,189,0.42)] py-2.5 px-4 flex items-center justify-center gap-2 text-white font-extrabold text-sm hover:brightness-105 active:scale-[0.985] transition disabled:opacity-60"
            >
              <span className="pointer-events-none absolute inset-x-4 top-0 h-1/2 rounded-full bg-white/15" />
              <span className="relative z-10">{busyLogin ? 'جارٍ التحقق…' : 'دخول'}</span>
              <LogIn className="w-4 h-4 relative z-10" />
              <span className="absolute left-2 w-6 h-6 rounded-full bg-[#2480FF]/80 border border-white/60 flex items-center justify-center shadow-xs">
                <ChevronRight className="w-4 h-4 text-white" />
              </span>
            </button>

            {/* Fingerprint Login Pill Button */}
            <button
              type="button"
              onClick={handleBiometricLogin}
              disabled={busyBiometric}
              className="w-full rounded-full bg-gradient-to-b from-[#EAFDF1] to-[#D4F6E0] border-[1.5px] border-[#3C9E4F] text-[#115E24] py-2 px-4 flex items-center justify-center gap-2.5 font-extrabold text-xs shadow-xs hover:brightness-98 active:scale-[0.985] transition disabled:opacity-50"
            >
              <Fingerprint className="w-5 h-5 text-[#1B8A38] shrink-0" />
              <span className="h-4 w-[1.5px] bg-[#3C9E4F]/45" />
              <span>{busyBiometric ? 'جارٍ التحقق…' : 'الدخول ببصمة الهاتف'}</span>
            </button>

            {/* Forgot Password & Register Links */}
            <div className="text-center pt-0.5 space-y-0.5">
              <button
                type="button"
                onClick={() => setShowPasswordHelp(true)}
                className="inline-flex items-center justify-center gap-1.5 text-[12px] font-extrabold text-[#0B2A6B] underline underline-offset-4 hover:text-[#1062EA]"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#0B2A6B]" />
                <span>نسيت كلمة المرور؟ تواصل مع الإدارة</span>
              </button>
              <div>
                <button
                  type="button"
                  onClick={() => onNavigate('register')}
                  className="text-[11px] font-extrabold text-[#0D53C9] hover:underline"
                >
                  ليس لديك حساب؟ إنشاء حساب بقالة جديد
                </button>
              </div>
            </div>
          </form>

          {/* 4-Feature Strip */}
          <div className="mt-2 rounded-2xl bg-gradient-to-b from-[#FAFBFD] to-[#EAF1FC] border border-[#D3E0F6] py-2 px-1 grid grid-cols-4 divide-x divide-x-reverse divide-[#B7C9E8] text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]">
            <div className="flex flex-col items-center justify-center px-1 gap-0.5">
              <div className="relative">
                <Cloud className="w-5 h-5 text-[#1A73E8] fill-[#1A73E8]" />
                <RefreshCw className="w-2.5 h-2.5 text-white absolute inset-0 m-auto" />
              </div>
              <span className="text-[9.5px] leading-tight font-extrabold text-[#0B2A6B]">يعمل بدون إنترنت</span>
            </div>

            <div className="flex flex-col items-center justify-center px-1 gap-0.5">
              <ShieldCheck className="w-5 h-5 text-white fill-[#16A34A]" />
              <span className="text-[9.5px] leading-tight font-extrabold text-[#0B2A6B]">بياناتك محمية وآمنة</span>
            </div>

            <div className="flex flex-col items-center justify-center px-1 gap-0.5">
              <Zap className="w-5 h-5 text-[#F59E0B] fill-[#F59E0B]" />
              <span className="text-[9.5px] leading-tight font-extrabold text-[#0B2A6B]">سريع وسهل الاستخدام</span>
            </div>

            <div className="flex flex-col items-center justify-center px-1 gap-0.5">
              <Headset className="w-5 h-5 text-[#0D3E99]" />
              <span className="text-[9.5px] leading-tight font-extrabold text-[#0B2A6B]">دعم فني ومساعدة</span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Deep Navy Curved Footer */}
      <div className="relative mt-2 pt-3.5 pb-3 px-4 bg-gradient-to-b from-[#0A348E] via-[#061F5E] to-[#041238] text-white rounded-t-[26px] shadow-[0_-6px_20px_rgba(6,29,87,0.35)] overflow-hidden shrink-0">
        {/* Decorative green corner leaves matching the artwork */}
        <svg
          aria-hidden="true"
          viewBox="0 0 64 64"
          className="pointer-events-none absolute -bottom-2 -right-2 w-12 h-12 opacity-90"
        >
          <path d="M58 58 C56 32, 36 18, 12 22 C24 42, 42 54, 58 58 Z" fill="#2E7D32" />
          <path d="M54 58 C46 42, 32 34, 16 32" stroke="#81C784" strokeWidth="2" fill="none" />
        </svg>
        <svg
          aria-hidden="true"
          viewBox="0 0 64 64"
          className="pointer-events-none absolute -bottom-2 -left-2 w-12 h-12 opacity-90"
        >
          <path d="M6 58 C8 32, 28 18, 52 22 C40 42, 22 54, 6 58 Z" fill="#2E7D32" />
          <path d="M10 58 C18 42, 32 34, 48 32" stroke="#81C784" strokeWidth="2" fill="none" />
        </svg>

        <div className="relative z-10 flex flex-col items-center text-center gap-1.5">
          <p className="text-[11.5px] font-bold text-white/95 flex items-center justify-center gap-1.5">
            <span>مع بقالتي برو .. نجاح متجرك بين يديك</span>
            <Heart className="w-4 h-4 text-[#FACC15]" />
          </p>

          <div className="flex items-center justify-center gap-2.5 flex-wrap">
            <a
              href="https://wa.me/967778228995"
              dir="ltr"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-b from-[#FFE36E] via-[#F7C625] to-[#D69606] border border-[#FFF4B8] px-3.5 py-1 text-[#061D57] font-mono font-black text-xs shadow-[0_3px_10px_rgba(247,198,37,0.4)] hover:brightness-105 transition"
            >
              <PhoneCall className="w-3.5 h-3.5 text-[#061D57]" />
              <span>+967778228995</span>
            </a>
            <span className="h-4 w-[1.5px] bg-white/40" />
            <span className="text-xs font-extrabold text-white">للتواصل معنا</span>
          </div>
        </div>
      </div>
    </div>
  );
};
