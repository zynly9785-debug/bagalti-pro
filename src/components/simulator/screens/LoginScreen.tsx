import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Fingerprint,
  Info,
  LoaderCircle,
  Lock,
  MessageCircle,
  Phone,
  PhoneCall,
  ShieldCheck,
  Sparkles,
  X,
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
  const { isDarkMode, theme } = useTheme();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [tapTimestamps, setTapTimestamps] = useState<number[]>([]);
  const [biometricEnabled, setBiometricEnabled] = useState(!!db.getSharedPreferences().biometric_enabled);
  const [busyBiometric, setBusyBiometric] = useState(false);
  const [busyLogin, setBusyLogin] = useState(false);
  const [showWelcome, setShowWelcome] = useState(true);
  const [showProfitReminder, setShowProfitReminder] = useState(true);
  const [showPasswordHelp, setShowPasswordHelp] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setShowWelcome(false), 4500);
    return () => window.clearTimeout(timer);
  }, []);

  React.useEffect(() => {
    const reminderTimer = window.setTimeout(() => setShowProfitReminder(false), 15000);
    return () => window.clearTimeout(reminderTimer);
  }, []);

  React.useEffect(() => {
    const prefs = db.getSharedPreferences();
    if (prefs.last_phone) setPhone(prefs.last_phone);
    setBiometricEnabled(!!prefs.biometric_enabled);
  }, []);

  // Keep the owner entry silent: no counter or visual hint is exposed.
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
    setBusyBiometric(true);
    setError(null);
    try {
      const credentials = await loginWithBiometrics();
      const user = await signInMerchant(credentials.username, credentials.password, true);
      db.saveSharedPreferences({ username: credentials.username, last_phone: credentials.username });
      onNavigate('dashboard', { isSuspended: user.status === 'suspended', suspension_reason: user.suspension_reason, storeName: user.store_name });
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      if (/no protected credentials|no credentials found/i.test(message)) setError('لم تُحفظ بيانات البصمة لهذا الحساب. ادخل بكلمة المرور ثم عطّل البصمة وأعد تفعيلها من الإعدادات.');
      else if (/cancel|canceled|cancelled/i.test(message)) setError('تم إلغاء التحقق؛ يمكنك الدخول بكلمة المرور بدلاً من ذلك.');
      else setError(message || 'تعذر الدخول بالبصمة؛ استخدم كلمة المرور أو أعد تفعيلها من الإعدادات.');
    } finally {
      setBusyBiometric(false);
    }
  };

  const supportPhone = '+967778228995';
  const supportDigits = '967778228995';
  const pageCanvas = isDarkMode
    ? 'bg-gradient-to-b from-[#07130F] via-[#0B1914] to-[#08120E] text-white'
    : 'bg-gradient-to-b from-[#F5F1E6] via-[#FAF8F2] to-[#EFE9D8] text-slate-900';
  const cardSurface = isDarkMode
    ? 'border-[#C9A961]/25 bg-[#101E19]/95 text-white shadow-[0_24px_60px_rgba(0,0,0,0.55)]'
    : 'border-[#C9A961]/30 bg-white/95 text-slate-900 shadow-[0_20px_50px_rgba(11,61,46,0.10)]';
  const mutedText = isDarkMode ? 'text-emerald-100/70' : 'text-slate-600';
  const fieldSurface = isDarkMode
    ? 'border-emerald-500/35 bg-[#0A1410] text-[#F9FAFB] placeholder:text-[#8DA199] focus:border-[#C9A961] focus:ring-4 focus:ring-[#C9A961]/20'
    : 'border-stone-200 bg-[#FAF8F4] text-slate-900 placeholder:text-slate-400 focus:border-[#0B3D2E] focus:bg-white focus:ring-4 focus:ring-[#0B3D2E]/10';

  if (showPasswordHelp) {
    return (
      <div dir="rtl" className={`relative flex min-h-full w-full shrink-0 flex-col px-4 py-4 sm:px-5 ${pageCanvas}`}>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute -top-24 right-[-5rem] h-72 w-72 rounded-full bg-[#C9A961]/12 blur-3xl" />
          <div className="absolute bottom-[-4rem] left-[-4rem] h-64 w-64 rounded-full bg-emerald-600/10 blur-3xl" />
        </div>
        <button
          type="button"
          onClick={() => setShowPasswordHelp(false)}
          className={`relative z-10 flex min-h-[44px] items-center gap-2 self-start rounded-2xl border px-4 py-2 text-xs font-extrabold transition duration-200 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${cardSurface}`}
        >
          <ArrowRight className="h-4 w-4 text-[#C9A961]" />
          العودة لتسجيل الدخول
        </button>

        <section className={`relative z-10 my-auto mx-auto mt-3 w-full max-w-md overflow-hidden rounded-[1.75rem] border p-5 sm:p-6 ${cardSurface}`}>
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#C9A961]/70 to-transparent" />
          <div aria-hidden="true" className="absolute -left-10 -top-10 h-36 w-36 rounded-full bg-[#C9A961]/10 blur-2xl" />
          <div className="relative">
            <div className="mb-3.5 flex h-13 w-13 items-center justify-center rounded-2xl border border-[#C9A961]/40 bg-gradient-to-br from-[#072B21] via-[#0B3D2E] to-[#155941] text-[#F5D989] shadow-lg shadow-emerald-950/25">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <p className="text-xs font-extrabold tracking-wide text-[#C9A961]">مساعدة الحساب</p>
            <h2 className="mt-1 text-lg font-black tracking-tight">نسيت كلمة المرور؟</h2>
            <p className={`mt-2 text-xs leading-6 ${mutedText}`}>
              لإعادة فتح متجرك، تواصل مع إدارة تطبيق بقالتي برو لمنحك كلمة مرور جديدة مؤقتة. بعد الدخول يمكنك تغييرها من الإعدادات ← الأمان والدخول.
            </p>

            <div className="mt-5 grid grid-cols-3 gap-2.5">
              <a href={`tel:${supportPhone}`} className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-2xl border border-emerald-400/20 bg-gradient-to-br from-[#0B3D2E] to-[#176447] px-2 py-2.5 text-xs font-extrabold text-white shadow-md shadow-emerald-950/20 transition duration-200 hover:-translate-y-0.5">
                <PhoneCall className="h-5 w-5 text-[#F5D989]" />
                <span>اتصال</span>
              </a>
              <a href={`sms:${supportPhone}?body=${encodeURIComponent('أحتاج إلى إعادة تعيين كلمة مرور حساب بقالتي برو. رقم هاتفي: ' + phone)}`} className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-2xl border border-white/10 bg-gradient-to-br from-slate-700 to-slate-800 px-2 py-2.5 text-xs font-extrabold text-white shadow-md shadow-slate-950/20 transition duration-200 hover:-translate-y-0.5">
                <MessageCircle className="h-5 w-5 text-slate-200" />
                <span>رسائل SMS</span>
              </a>
              <a href={`https://wa.me/${supportDigits}?text=${encodeURIComponent('أحتاج إلى إعادة تعيين كلمة مرور حساب بقالتي برو. رقم هاتفي: ' + phone)}`} target="_blank" rel="noreferrer" className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-2xl border border-emerald-300/25 bg-gradient-to-br from-[#23B866] to-[#147D48] px-2 py-2.5 text-xs font-extrabold text-white shadow-md shadow-emerald-950/20 transition duration-200 hover:-translate-y-0.5">
                <MessageCircle className="h-5 w-5" />
                <span>واتساب</span>
              </a>
            </div>
            <a href={`https://wa.me/${supportDigits}`} dir="ltr" target="_blank" rel="noreferrer" className="mt-3.5 flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-[#C9A961]/40 bg-[#C9A961]/10 font-mono text-sm font-black tabular-nums text-[#C9A961] transition hover:bg-[#C9A961]/15">
              <MessageCircle className="h-4 w-4" />
              {supportPhone}
            </a>
          </div>
        </section>
        <div className="h-3 shrink-0" />
      </div>
    );
  }

  return (
    <div dir="rtl" className={`relative flex min-h-full w-full shrink-0 flex-col px-3.5 py-3 transition-colors duration-300 sm:px-4 ${pageCanvas}`}>
      {/* Subtle Ambient Blue-Emerald-Gold Luxury Glow */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="bp-aura-breathe absolute -top-24 left-[-4rem] h-72 w-72 rounded-full bg-sky-600/16 dark:bg-sky-500/18 blur-3xl" />
        <div className="bp-aura-breathe absolute top-1/3 right-[-5rem] h-64 w-64 rounded-full bg-[#C9A961]/14 blur-3xl" />
        <div className="absolute bottom-[-3rem] left-1/4 h-56 w-56 rounded-full bg-[#0B3D2E]/14 blur-3xl" />
      </div>

      {/* Non-intrusive 15-second Profit & Inventory Accuracy Reminder (every entry) */}
      {showProfitReminder && (
        <div
          role="status"
          aria-live="polite"
          data-testid="login-profit-reminder"
          className="sticky top-2 z-40 mx-auto mb-2.5 w-full max-w-md"
        >
          <div
            className={`bp-enter-up relative w-full overflow-hidden rounded-2xl border backdrop-blur-xl shadow-[0_12px_30px_rgba(7,35,71,0.20)] ${
              isDarkMode
                ? 'border-[#C9A961]/55 bg-[#0A2233]/96 text-emerald-50'
                : 'border-[#C9A961]/60 bg-white/97 text-slate-900'
            }`}
          >
            <div className="flex items-start gap-2.5 px-3 py-2.5">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#072347] to-[#0B3D2E] text-[#F5D989] shadow-sm">
                <Info className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0 flex-1 text-right">
                <p className={`text-[11.5px] font-black leading-snug ${isDarkMode ? 'text-[#F5D989]' : 'text-[#0B3D2E]'}`}>
                  تذكير مهم لدقة الأرباح والمخزون
                </p>
                <p className={`mt-0.5 text-[10.5px] font-semibold leading-relaxed ${isDarkMode ? 'text-emerald-100/90' : 'text-slate-700'}`}>
                  إذا أردت استخدام التطبيق لإدارة متجرك بالكامل، لا تستخدم زر «فاتورة حرة» في شاشة البيع أو زر «إضافة فاتورة آجلة» في شاشة العملاء، لأن ذلك يؤدي إلى أخطاء في حساب الأرباح بدقة؛ استخدم طريقة البيع الرسمية ليتم حساب الأرباح بدقة والخصم من المخزون.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowProfitReminder(false)}
                aria-label="إغلاق التذكير"
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition ${
                  isDarkMode ? 'text-emerald-100/70 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-900'
                }`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div aria-hidden="true" className="h-1 w-full bg-[#C9A961]/15">
              <div className="bp-countdown-15s h-full w-full bg-gradient-to-l from-[#38BDF8] via-[#F5D989] to-[#34D399]" />
            </div>
          </div>
        </div>
      )}

      <div className="relative z-10 mx-auto my-auto flex w-full max-w-md flex-col gap-3 py-0.5">
        {/* Regal Royal-Blue, Emerald & Champagne-Gold Brand Showcase */}
        <section
          className="bp-enter-up relative isolate overflow-hidden rounded-[1.75rem] border border-[#C9A961]/45 bg-gradient-to-br from-[#072347] via-[#0B3D2E] to-[#135C44] p-4 text-white shadow-[0_18px_42px_rgba(6,35,27,0.32)]"
          style={{ '--bp-delay': '0ms' } as React.CSSProperties}
        >
          {/* Top hairline champagne-gold sheen */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-[#F5D989]/75 to-transparent" />
          {/* Architectural geometric corner arcs */}
          <svg
            aria-hidden="true"
            viewBox="0 0 240 160"
            className="pointer-events-none absolute -left-8 -top-8 h-40 w-56 text-[#F5D989] opacity-[0.09]"
            fill="none"
          >
            <circle cx="80" cy="80" r="68" stroke="currentColor" strokeWidth="1" />
            <circle cx="80" cy="80" r="48" stroke="currentColor" strokeWidth="0.75" strokeDasharray="4 4" />
            <path d="M12 80H148M80 12V148" stroke="currentColor" strokeWidth="0.6" />
          </svg>
          <div aria-hidden="true" className="pointer-events-none absolute -bottom-10 right-10 h-28 w-28 rounded-full bg-[#C9A961]/12 blur-2xl" />

          <div className="relative flex items-center justify-between gap-3">
            <div className="bp-enter-up min-w-0 flex-1" style={{ '--bp-delay': '45ms' } as React.CSSProperties}>
              <p className="flex items-center gap-1.5 text-[10.5px] font-bold tracking-wide text-[#F5D989]/90">
                <Sparkles className="h-3 w-3 shrink-0 text-[#F5D989]" />
                <span>رفيقك الذكي لإدارة المتجر</span>
              </p>
              <h1 className="mt-1 text-[22px] font-black leading-tight tracking-tight text-white">
                بقالتي برو
              </h1>
              <p className="mt-1 max-w-[15.5rem] text-[11px] leading-relaxed text-emerald-50/80">
                بيع أسرع، مخزون أدق، وحسابات أوضح — كل شيء في مكان واحد.
              </p>
            </div>

            <div className="relative shrink-0">
              <div
                aria-hidden="true"
                className="bp-aura-breathe pointer-events-none absolute -inset-2 rounded-3xl bg-radial from-sky-400/35 via-[#C9A961]/25 to-transparent blur-md"
              />
              <div
                onClick={handleLogoClick}
                aria-hidden="true"
                className="bp-scale-pop relative h-16 w-16 shrink-0 select-none overflow-hidden rounded-2xl border-2 border-[#F5D989]/85 bg-[#072452] ring-4 ring-[#C9A961]/20 shadow-[0_10px_26px_rgba(0,0,0,0.42)]"
              >
                <img
                  src="/assets/aistudio/file_0000000083c08211aa41021f4ced65a1_ffc5d54c.png"
                  alt="شعار بقالتي برو"
                  draggable={false}
                  className="h-full w-full scale-[1.04] object-cover"
                />
              </div>
            </div>
          </div>

          <div className="relative mt-3 flex min-h-6 items-center justify-between gap-2 border-t border-[#C9A961]/25 pt-2 text-[10.5px]">
            {showWelcome ? (
              <div role="status" className="bp-enter-up inline-flex items-center gap-1.5 font-extrabold text-[#F9E7AE]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#F5D989]" />
                <span>مرحباً بك في متجرك الذكي</span>
              </div>
            ) : (
              <span className="font-semibold text-emerald-100/80">من البيع اليومي إلى متابعة الأرباح</span>
            )}
            <span className="font-bold text-[#F5D989]/90 whitespace-nowrap">إصدار التاجر</span>
          </div>
        </section>

        {/* Elevated Luxury Sign-In Card */}
        <section
          className={`bp-enter-up relative overflow-hidden rounded-[1.75rem] border p-4 backdrop-blur-xl transition-colors ${cardSurface}`}
          style={{ '--bp-delay': '65ms' } as React.CSSProperties}
        >
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-[#C9A961]/60 to-transparent" />

          <div className="mb-3.5 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-black tracking-tight">سجّل دخولك</h2>
              <p className={`mt-0.5 text-[11px] font-medium ${mutedText}`}>أدخل بيانات حساب متجرك للمتابعة</p>
            </div>
            <span className={`flex h-10 w-10 items-center justify-center rounded-2xl border ${
              isDarkMode
                ? 'border-[#C9A961]/30 bg-[#C9A961]/10 text-[#F5D989]'
                : 'border-[#C9A961]/30 bg-[#FAF6EB] text-[#0B3D2E]'
            }`}>
              <Lock className="h-4 w-4 text-[#C9A961]" />
            </span>
          </div>

          <form onSubmit={handleLogin} className="space-y-3">
            <div>
              <label htmlFor="merchant-phone" className="mb-1.5 block text-xs font-extrabold">رقم الهاتف</label>
              <div className="relative">
                <input
                  id="merchant-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="username"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="أدخل رقم هاتفك"
                  dir="ltr"
                  className={`min-h-[46px] w-full rounded-2xl border px-10 py-2.5 text-left text-sm font-bold outline-none transition duration-200 ${fieldSurface}`}
                  required
                />
                <Phone className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#C9A961]" />
              </div>
            </div>

            <div>
              <label htmlFor="merchant-password" className="mb-1.5 block text-xs font-extrabold">كلمة المرور</label>
              <div className="relative">
                <input
                  id="merchant-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="أدخل كلمة المرور"
                  dir="ltr"
                  className={`min-h-[46px] w-full rounded-2xl border px-10 py-2.5 text-left text-sm font-bold outline-none transition duration-200 ${fieldSurface}`}
                  required
                />
                <Lock className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#C9A961]" />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  aria-pressed={showPassword}
                  className={`absolute left-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${isDarkMode ? 'text-white/65 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-800'}`}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div role="alert" className={`flex items-start gap-2 rounded-2xl border p-3 text-[11px] font-bold leading-5 ${isDarkMode ? 'border-red-400/30 bg-red-950/50 text-red-200' : 'border-red-200 bg-red-50 text-red-800'}`}>
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busyLogin}
              className="group relative flex min-h-[48px] w-full items-center justify-center gap-2 overflow-hidden rounded-2xl border border-[#C9A961]/55 bg-gradient-to-l from-[#072B21] via-[#0B3D2E] to-[#155C43] px-4 py-2.5 text-sm font-black text-white shadow-[0_12px_28px_rgba(11,61,46,0.28)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[0_16px_32px_rgba(11,61,46,0.34)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#C9A961]/40 active:translate-y-0 disabled:cursor-wait disabled:opacity-65"
            >
              {busyLogin ? <LoaderCircle className="h-4 w-4 animate-spin text-[#F5D989]" /> : <ArrowLeft className="h-4 w-4 text-[#F5D989] transition-transform group-hover:-translate-x-1" />}
              <span>{busyLogin ? 'جارٍ التحقق من الحساب…' : 'دخول إلى متجرك'}</span>
            </button>

            {biometricEnabled && (
              <button
                type="button"
                onClick={handleBiometricLogin}
                disabled={busyBiometric}
                className={`flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl border px-3 py-2 text-xs font-extrabold transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] disabled:cursor-wait disabled:opacity-55 ${
                  isDarkMode
                    ? 'border-[#C9A961]/50 bg-[#C9A961]/12 text-[#F5D989] hover:bg-[#C9A961]/20'
                    : 'border-[#C9A961]/45 bg-[#FAF6EB] text-[#0B3D2E] hover:bg-[#F3ECD6]'
                }`}
              >
                {busyBiometric ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4 text-[#C9A961]" />}
                {busyBiometric ? 'جارٍ التحقق بالبصمة…' : 'الدخول ببصمة الهاتف'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowPasswordHelp(true)}
              className={`flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl py-1 text-xs font-bold transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${isDarkMode ? 'text-[#F5D989]' : 'text-[#0B3D2E]'}`}
            >
              <ShieldCheck className="h-4 w-4 text-[#C9A961]" />
              نسيت كلمة المرور؟ تواصل مع الإدارة
            </button>
          </form>
        </section>

        {/* Quiet, Refined Footer */}
        <footer className="space-y-2 pb-1 text-center">
          <button
            type="button"
            onClick={() => onNavigate('register')}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3 py-1 text-xs font-extrabold transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${isDarkMode ? 'text-white' : 'text-slate-800'}`}
          >
            ليس لديك حساب؟ <span className="font-black text-[#B8923E] dark:text-[#F5D989]">إنشاء حساب</span>
          </button>

          <div className={`mx-auto flex w-full items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 ${
            isDarkMode
              ? 'border-[#C9A961]/25 bg-[#101E19]/75'
              : 'border-[#C9A961]/30 bg-white/75'
          }`}>
            <p className={`text-[10.5px] font-bold text-right leading-4 ${mutedText}`}>للتواصل مع مالك التطبيق</p>
            <a
              href={`https://wa.me/${supportDigits}`}
              dir="ltr"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[36px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#C9A961]/40 bg-[#C9A961]/12 px-3 py-1 font-mono text-xs font-black tabular-nums text-[#B08934] dark:text-[#F5D989] transition hover:bg-[#C9A961]/22 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961]"
            >
              <MessageCircle className="h-3.5 w-3.5 text-[#25D366]" />
              <span>+967778228995</span>
            </a>
          </div>

          <p className={`text-[10px] font-bold leading-4 ${mutedText}`}>برمجة وتطوير المهندس: زين العابدين الزبادي</p>
        </footer>
      </div>
    </div>
  );
};
