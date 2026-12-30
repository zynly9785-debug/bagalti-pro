import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Fingerprint,
  LoaderCircle,
  Lock,
  MessageCircle,
  Phone,
  PhoneCall,
  ShieldCheck,
  Sparkles,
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
  const [showPasswordHelp, setShowPasswordHelp] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setShowWelcome(false), 4500);
    return () => window.clearTimeout(timer);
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
  const cardSurface = isDarkMode
    ? 'border-white/10 bg-[#14231D]/95 text-white'
    : 'border-emerald-950/10 bg-white/95 text-slate-900';
  const mutedText = isDarkMode ? 'text-emerald-50/65' : 'text-slate-500';
  const fieldSurface = isDarkMode
    ? 'border-emerald-500/50 bg-[#0D1613] text-[#F9FAFB] placeholder:text-[#A3B1AC] focus:border-[#C9A961] focus:ring-4 focus:ring-[#C9A961]/20'
    : 'border-slate-200 bg-slate-50 text-slate-900 placeholder:text-slate-400 focus:border-[#0B3D2E] focus:ring-4 focus:ring-[#0B3D2E]/10';

  if (showPasswordHelp) {
    return (
      <div dir="rtl" className={`relative flex min-h-full w-full shrink-0 flex-col px-4 py-4 sm:px-5 ${theme.screenBg}`}>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <div className="absolute -top-20 right-[-5rem] h-64 w-64 rounded-full bg-emerald-500/15 blur-3xl" />
        </div>
        <button
          type="button"
          onClick={() => setShowPasswordHelp(false)}
          className={`relative z-10 flex min-h-10 items-center gap-2 self-start rounded-xl border px-3.5 py-2 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${cardSurface}`}
        >
          <ArrowRight className="h-4 w-4" />
          العودة لتسجيل الدخول
        </button>

        <section className={`relative z-10 my-auto mx-auto mt-3 w-full max-w-md overflow-hidden rounded-[1.8rem] border p-5 shadow-2xl sm:p-6 ${cardSurface}`}>
          <div aria-hidden="true" className="absolute -left-10 -top-10 h-36 w-36 rounded-full bg-[#C9A961]/10 blur-2xl" />
          <div className="relative">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#0B3D2E] to-[#176748] text-[#F5D989] shadow-lg shadow-emerald-950/20">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <p className="text-xs font-extrabold tracking-wide text-[#C9A961]">مساعدة الحساب</p>
            <h2 className="mt-1 text-lg font-black">نسيت كلمة المرور؟</h2>
            <p className={`mt-2 text-xs leading-6 ${mutedText}`}>
              لإعادة فتح متجرك، تواصل مع إدارة تطبيق بقالتي برو لمنحك كلمة مرور جديدة مؤقتة. بعد الدخول يمكنك تغييرها من الإعدادات ← الأمان والدخول.
            </p>

            <div className="mt-4 grid grid-cols-3 gap-2">
              <a href={`tel:${supportPhone}`} className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-br from-emerald-700 to-emerald-800 px-2 py-2.5 text-xs font-extrabold text-white shadow-lg shadow-emerald-900/15 transition hover:-translate-y-0.5">
                <PhoneCall className="h-5 w-5" />
                <span>اتصال</span>
              </a>
              <a href={`sms:${supportPhone}?body=${encodeURIComponent('أحتاج إلى إعادة تعيين كلمة مرور حساب بقالتي برو. رقم هاتفي: ' + phone)}`} className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-br from-slate-600 to-slate-800 px-2 py-2.5 text-xs font-extrabold text-white shadow-lg shadow-slate-900/15 transition hover:-translate-y-0.5">
                <MessageCircle className="h-5 w-5" />
                <span>رسائل SMS</span>
              </a>
              <a href={`https://wa.me/${supportDigits}?text=${encodeURIComponent('أحتاج إلى إعادة تعيين كلمة مرور حساب بقالتي برو. رقم هاتفي: ' + phone)}`} target="_blank" rel="noreferrer" className="flex min-h-20 flex-col items-center justify-center gap-1.5 rounded-2xl bg-gradient-to-br from-[#2CCB73] to-[#168C52] px-2 py-2.5 text-xs font-extrabold text-white shadow-lg shadow-green-900/15 transition hover:-translate-y-0.5">
                <MessageCircle className="h-5 w-5" />
                <span>واتساب</span>
              </a>
            </div>
            <a href={`https://wa.me/${supportDigits}`} dir="ltr" target="_blank" rel="noreferrer" className="mt-3 flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#C9A961]/35 bg-[#C9A961]/10 font-mono text-sm font-black text-[#C9A961]">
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
    <div dir="rtl" className={`relative flex min-h-full w-full shrink-0 flex-col px-3.5 py-2.5 transition-colors duration-300 sm:px-4 ${theme.screenBg}`}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-24 left-[-4rem] h-72 w-72 rounded-full bg-emerald-500/10 blur-3xl" />
        <div className="absolute bottom-10 right-[-6rem] h-72 w-72 rounded-full bg-[#C9A961]/10 blur-3xl" />
      </div>

      <div className="relative z-10 mx-auto my-auto flex w-full max-w-md flex-col gap-2.5 py-1">
        <section className="relative isolate overflow-hidden rounded-[1.5rem] border border-white/10 bg-gradient-to-br from-[#082B21] via-[#0B3D2E] to-[#176447] p-3.5 text-white shadow-[0_14px_38px_rgba(5,45,32,0.25)]">
          <div aria-hidden="true" className="absolute -left-9 -top-12 h-40 w-40 rounded-full border border-white/10 bg-white/[0.035]" />
          <div aria-hidden="true" className="absolute bottom-[-3.5rem] right-16 h-28 w-28 rounded-full border border-[#C9A961]/15 bg-[#C9A961]/[0.06]" />
          <div className="relative flex items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.08] px-2 py-0.5 text-[10px] font-bold text-emerald-50/90">
                <Sparkles className="h-3 w-3 text-[#F5D989]" />
                رفيقك الذكي لإدارة المتجر
              </span>
              <h1 className="mt-1.5 text-xl font-black tracking-tight">بقالتي برو</h1>
              <p className="mt-0.5 max-w-[15rem] text-[11px] leading-5 text-emerald-50/80">
                بيع أسرع، مخزون أدق، وحسابات أوضح — كل شيء في مكان واحد.
              </p>
            </div>
            <div
              onClick={handleLogoClick}
              aria-hidden="true"
              className="h-15 w-15 shrink-0 select-none overflow-hidden rounded-2xl border-2 border-[#F5D989]/80 bg-[#072452] shadow-[0_8px_24px_rgba(0,0,0,0.26)]"
            >
              <img
                src="/assets/aistudio/file_0000000083c08211aa41021f4ced65a1_ffc5d54c.png"
                alt="شعار بقالتي برو"
                draggable={false}
                className="h-full w-full scale-[1.04] object-cover"
              />
            </div>
          </div>
          <div className="relative mt-2.5 flex min-h-7 items-center justify-between gap-2 border-t border-white/10 pt-2">
            {showWelcome ? (
              <div role="status" className="inline-flex items-center gap-1.5 rounded-full border border-[#F5D989]/25 bg-[#F5D989]/10 px-2.5 py-1 text-[10px] font-extrabold text-[#F9E7AE]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                مرحباً بك في متجرك الذكي
              </div>
            ) : (
              <span className="text-[10px] font-bold text-emerald-50/75">من البيع اليومي إلى متابعة الأرباح</span>
            )}
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white/80">إصدار التاجر</span>
          </div>
        </section>

        <section className={`rounded-[1.5rem] border p-3.5 shadow-[0_12px_32px_rgba(6,35,25,0.10)] backdrop-blur-xl ${cardSurface}`}>
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-black sm:text-base">سجّل دخولك</h2>
              <p className={`text-[11px] ${mutedText}`}>أدخل بيانات حساب متجرك للمتابعة</p>
            </div>
            <span className={`flex h-9 w-9 items-center justify-center rounded-xl ${isDarkMode ? 'bg-emerald-400/10 text-[#F5D989]' : 'bg-emerald-50 text-[#0B3D2E]'}`}>
              <Lock className="h-4 w-4" />
            </span>
          </div>

          <form onSubmit={handleLogin} className="space-y-2.5">
            <div>
              <label htmlFor="merchant-phone" className="mb-1 block text-[11px] font-extrabold">رقم الهاتف</label>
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
                  className={`min-h-10 w-full rounded-xl border px-10 py-2 text-left text-sm font-semibold outline-none transition ${fieldSurface}`}
                  required
                />
                <Phone className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#C9A961]" />
              </div>
            </div>

            <div>
              <label htmlFor="merchant-password" className="mb-1 block text-[11px] font-extrabold">كلمة المرور</label>
              <div className="relative">
                <input
                  id="merchant-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="أدخل كلمة المرور"
                  dir="ltr"
                  className={`min-h-10 w-full rounded-xl border px-10 py-2 text-left text-sm font-semibold outline-none transition ${fieldSurface}`}
                  required
                />
                <Lock className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#C9A961]" />
                <button
                  type="button"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  aria-pressed={showPassword}
                  className={`absolute left-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${isDarkMode ? 'text-white/60 hover:bg-white/10 hover:text-white' : 'text-slate-500 hover:bg-slate-200/70 hover:text-slate-800'}`}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div role="alert" className={`flex items-start gap-2 rounded-xl border p-2.5 text-[11px] font-bold leading-5 ${isDarkMode ? 'border-red-400/25 bg-red-950/45 text-red-200' : 'border-red-200 bg-red-50 text-red-800'}`}>
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={busyLogin}
              className="group flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-[#0B3D2E] to-[#176447] px-4 py-2.5 text-sm font-black text-white shadow-lg shadow-emerald-950/20 transition hover:-translate-y-0.5 hover:shadow-xl focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#C9A961]/35 active:translate-y-0 disabled:cursor-wait disabled:opacity-65"
            >
              {busyLogin ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-1" />}
              <span>{busyLogin ? 'جارٍ التحقق من الحساب…' : 'دخول إلى متجرك'}</span>
            </button>

            {biometricEnabled && (
              <button
                type="button"
                onClick={handleBiometricLogin}
                disabled={busyBiometric}
                className={`flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] disabled:cursor-wait disabled:opacity-55 ${isDarkMode ? 'border-[#C9A961]/50 bg-[#C9A961]/10 text-[#F5D989] hover:bg-[#C9A961]/15' : 'border-emerald-900/15 bg-emerald-50/80 text-[#0B3D2E] hover:bg-emerald-100'}`}
              >
                {busyBiometric ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4" />}
                {busyBiometric ? 'جارٍ التحقق بالبصمة…' : 'الدخول ببصمة الهاتف'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowPasswordHelp(true)}
              className={`flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg py-1 text-xs font-bold transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${isDarkMode ? 'text-[#F5D989]' : 'text-[#0B3D2E]'}`}
            >
              <ShieldCheck className="h-4 w-4" />
              نسيت كلمة المرور؟ تواصل مع الإدارة
            </button>
          </form>
        </section>

        <footer className="space-y-1.5 pb-1 text-center">
          <button
            type="button"
            onClick={() => onNavigate('register')}
            className={`inline-flex min-h-8 items-center gap-1 rounded-lg px-3 py-0.5 text-xs font-extrabold transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961] ${isDarkMode ? 'text-white' : 'text-slate-800'}`}
          >
            ليس لديك حساب؟ <span className="text-[#C9A961]">إنشاء حساب</span>
          </button>
          <div className={`mx-auto w-full max-w-sm rounded-2xl border px-3 py-2 ${isDarkMode ? 'border-[#C9A961]/30 bg-white/[0.04]' : 'border-[#C9A961]/35 bg-[#C9A961]/[0.08]'}`}>
            <p className={`text-[10px] font-bold ${mutedText}`}>للتواصل مع مالك التطبيق، انقر على الرقم</p>
            <a href={`https://wa.me/${supportDigits}`} dir="ltr" target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-8 items-center justify-center gap-2 rounded-full border border-[#C9A961]/45 bg-[#C9A961]/15 px-3.5 py-1 font-mono text-xs font-black text-[#C9A961] transition hover:bg-[#C9A961]/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A961]">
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
