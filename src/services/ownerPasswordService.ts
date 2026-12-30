import { supabase } from '../supabaseClient.ts';

export interface OwnerAuthUser {
  id: string;
  email?: string | null;
  phone?: string | null;
}

export interface OwnerProfileRecord {
  platform_role?: string | null;
}

export interface OwnerAuthClientLike {
  auth: {
    getUser: () => Promise<{ data: { user: OwnerAuthUser | null }; error: { message?: string } | null }>;
    getSession: () => Promise<{ data: { session: { user: OwnerAuthUser | null } | null }; error?: { message?: string } | null }>;
    signInWithPassword: (
      credentials: { email: string; password: string } | { phone: string; password: string },
    ) => Promise<{ data: { user: OwnerAuthUser | null }; error: { message?: string } | null }>;
    updateUser: (
      attributes: { password: string },
    ) => Promise<{ data?: { user: OwnerAuthUser | null }; error: { message?: string } | null }>;
  };
  from: (table: 'profiles') => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => Promise<{ data: OwnerProfileRecord | null; error: { message?: string } | null }>;
      };
    };
  };
}

export interface ChangeOwnerPasswordDeps {
  client?: OwnerAuthClientLike | null;
  isOnline?: boolean;
}

export function validateOwnerPasswordInput(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string,
): void {
  if (!currentPassword) {
    throw new Error('أدخل كلمة المرور الحالية.');
  }
  if (newPassword.length < 8) {
    throw new Error('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.');
  }
  if (newPassword.length > 72) {
    throw new Error('كلمة المرور الجديدة يجب ألا تتجاوز 72 حرفاً.');
  }
  if (newPassword === currentPassword) {
    throw new Error('كلمة المرور الجديدة يجب أن تختلف عن كلمة المرور الحالية.');
  }
  if (newPassword !== confirmPassword) {
    throw new Error('تأكيد كلمة المرور الجديدة غير مطابق.');
  }
}

export function isNetworkErrorMessage(message: string): boolean {
  const lower = (message || '').toLowerCase();
  return (
    lower.includes('network')
    || lower.includes('failed to fetch')
    || lower.includes('fetch failed')
    || lower.includes('load failed')
    || lower.includes('connection')
    || lower.includes('timeout')
  );
}

export function translateOwnerPasswordError(message: string): string {
  const lower = (message || '').toLowerCase();
  if (!lower) return 'تعذر تغيير كلمة المرور حالياً. أعد المحاولة.';
  if (lower.includes('same_password') || lower.includes('different from the old password')) {
    return 'كلمة المرور الجديدة يجب أن تختلف عن كلمة المرور الحالية.';
  }
  if (lower.includes('invalid login credentials') || lower.includes('invalid_credentials')) {
    return 'كلمة المرور الحالية غير صحيحة.';
  }
  if (lower.includes('weak') || lower.includes('should be at least')) {
    return 'كلمة المرور الجديدة ضعيفة؛ استخدم 8 أحرف على الأقل تحتوي على حروف وأرقام.';
  }
  if (
    lower.includes('session')
    || lower.includes('jwt')
    || lower.includes('not authenticated')
    || lower.includes('refresh token')
    || lower.includes('user from sub claim')
  ) {
    return 'انتهت جلسة الدخول. سجّل الدخول مجدداً إلى بوابة المالك ثم أعد المحاولة.';
  }
  if (isNetworkErrorMessage(lower)) {
    return 'تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت وأعد المحاولة.';
  }
  return message;
}

export async function changeOwnerPassword(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string,
  deps?: ChangeOwnerPasswordDeps,
): Promise<void> {
  validateOwnerPasswordInput(currentPassword, newPassword, confirmPassword);

  const online = deps?.isOnline !== undefined
    ? deps.isOnline
    : (typeof navigator === 'undefined' ? true : navigator.onLine);
  if (!online) {
    throw new Error('يتطلب تغيير كلمة المرور اتصالاً بالإنترنت للتحقق من كلمة المرور الحالية لدى الخادم.');
  }

  const client = deps && 'client' in deps
    ? deps.client
    : (supabase as unknown as OwnerAuthClientLike | null);
  if (!client) {
    throw new Error('إعداد الاتصال السحابي غير مكتمل.');
  }

  let currentUser: OwnerAuthUser | null = null;
  const userRes = await client.auth.getUser();
  if (!userRes.error && userRes.data.user) {
    currentUser = userRes.data.user;
  } else {
    const sessionRes = await client.auth.getSession();
    currentUser = sessionRes.data.session?.user ?? null;
  }

  if (!currentUser) {
    throw new Error('انتهت جلسة الدخول. سجّل الدخول مجدداً إلى بوابة المالك ثم أعد المحاولة.');
  }

  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('platform_role')
    .eq('user_id', currentUser.id)
    .maybeSingle();

  if (profileError) {
    if (isNetworkErrorMessage(profileError.message || '')) {
      throw new Error('تعذر الاتصال بالخادم. تحقق من اتصال الإنترنت وأعد المحاولة.');
    }
    throw new Error('تعذر التحقق من صلاحية مالك التطبيق.');
  }

  if (profile?.platform_role !== 'platform_owner') {
    throw new Error('هذا الحساب لا يملك صلاحية مالك التطبيق.');
  }

  const reauthCredentials = currentUser.email
    ? { email: currentUser.email, password: currentPassword }
    : currentUser.phone
      ? { phone: currentUser.phone, password: currentPassword }
      : null;

  if (!reauthCredentials) {
    throw new Error('انتهت جلسة الدخول. سجّل الدخول مجدداً إلى بوابة المالك ثم أعد المحاولة.');
  }

  const reauth = await client.auth.signInWithPassword(reauthCredentials);
  if (reauth.error) {
    if (isNetworkErrorMessage(reauth.error.message || '')) {
      throw new Error('لا يتوفر اتصال بالإنترنت بالخادم. اتصل بالإنترنت ثم أعد محاولة تغيير كلمة المرور.');
    }
    throw new Error('كلمة المرور الحالية غير صحيحة.');
  }

  if (reauth.data.user?.id !== currentUser.id) {
    throw new Error('تعذر التحقق من الحساب الحالي بأمان.');
  }

  const { error: updateError } = await client.auth.updateUser({
    password: newPassword,
  });
  if (updateError) {
    throw new Error(translateOwnerPasswordError(updateError.message || ''));
  }
}
