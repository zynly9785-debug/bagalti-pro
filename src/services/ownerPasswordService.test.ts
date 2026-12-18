import test from 'node:test';
import assert from 'node:assert/strict';
import {
  changeOwnerPassword,
  translateOwnerPasswordError,
  validateOwnerPasswordInput,
  type OwnerAuthClientLike,
  type OwnerAuthUser,
} from './ownerPasswordService.ts';

function createMockClient(options?: {
  user?: OwnerAuthUser | null;
  sessionUser?: OwnerAuthUser | null;
  platformRole?: string | null;
  profileError?: string | null;
  reauthUser?: OwnerAuthUser | null;
  reauthError?: string | null;
  updateError?: string | null;
  onUpdatePassword?: (password: string) => void;
  onSignIn?: (creds: { email?: string; phone?: string; password: string }) => void;
}): OwnerAuthClientLike {
  const user = options && 'user' in options ? options.user ?? null : { id: 'owner-1', email: 'owner@baqalaty.app' };
  const sessionUser = options && 'sessionUser' in options ? options.sessionUser ?? null : user;
  const platformRole = options && 'platformRole' in options ? options.platformRole : 'platform_owner';

  return {
    auth: {
      getUser: async () => ({
        data: { user },
        error: user ? null : { message: 'Auth session missing!' },
      }),
      getSession: async () => ({
        data: { session: sessionUser ? { user: sessionUser } : null },
        error: null,
      }),
      signInWithPassword: async (creds) => {
        options?.onSignIn?.(creds);
        if (options?.reauthError) {
          return { data: { user: null }, error: { message: options.reauthError } };
        }
        return {
          data: { user: options && 'reauthUser' in options ? options.reauthUser ?? null : user },
          error: null,
        };
      },
      updateUser: async ({ password }) => {
        options?.onUpdatePassword?.(password);
        if (options?.updateError) {
          return { data: { user: null }, error: { message: options.updateError } };
        }
        return { data: { user }, error: null };
      },
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (options?.profileError) {
              return { data: null, error: { message: options.profileError } };
            }
            return {
              data: platformRole === null ? null : { platform_role: platformRole },
              error: null,
            };
          },
        }),
      }),
    }),
  };
}

test('validateOwnerPasswordInput rejects missing, short, long, identical, and mismatched passwords', () => {
  assert.throws(() => validateOwnerPasswordInput('', 'NewOwner123', 'NewOwner123'), /الحالية/);
  assert.throws(() => validateOwnerPasswordInput('OldOwner123', '1234567', '1234567'), /8 أحرف/);
  assert.throws(() => validateOwnerPasswordInput('OldOwner123', 'x'.repeat(73), 'x'.repeat(73)), /72 حرفاً/);
  assert.throws(() => validateOwnerPasswordInput('SamePass123', 'SamePass123', 'SamePass123'), /تختلف/);
  assert.throws(() => validateOwnerPasswordInput('OldOwner123', 'NewOwner123', 'Different123'), /غير مطابق/);
  assert.doesNotThrow(() => validateOwnerPasswordInput('OldOwner123', 'NewOwner123', 'NewOwner123'));
});

test('translateOwnerPasswordError translates Supabase messages to Arabic', () => {
  assert.match(translateOwnerPasswordError('Invalid login credentials'), /غير صحيحة/);
  assert.match(translateOwnerPasswordError('New password should be different from the old password'), /تختلف/);
  assert.match(translateOwnerPasswordError('Failed to fetch'), /اتصال الإنترنت/);
  assert.match(translateOwnerPasswordError('Auth session missing!'), /انتهت جلسة الدخول/);
});

test('changeOwnerPassword rejects offline attempts and unconfigured clients', async () => {
  await assert.rejects(
    () => changeOwnerPassword('OldOwner123', 'NewOwner123', 'NewOwner123', { isOnline: false, client: createMockClient() }),
    /اتصالاً بالإنترنت/,
  );

  await assert.rejects(
    () => changeOwnerPassword('OldOwner123', 'NewOwner123', 'NewOwner123', { isOnline: true, client: null }),
    /السحابي غير مكتمل/,
  );
});

test('changeOwnerPassword rejects missing session and non-owner accounts', async () => {
  await assert.rejects(
    () =>
      changeOwnerPassword('OldOwner123', 'NewOwner123', 'NewOwner123', {
        isOnline: true,
        client: createMockClient({ user: null, sessionUser: null }),
      }),
    /انتهت جلسة الدخول/,
  );

  await assert.rejects(
    () =>
      changeOwnerPassword('OldOwner123', 'NewOwner123', 'NewOwner123', {
        isOnline: true,
        client: createMockClient({ platformRole: 'merchant' }),
      }),
    /لا يملك صلاحية مالك التطبيق/,
  );
});

test('changeOwnerPassword rejects wrong current password and mismatched re-auth user', async () => {
  await assert.rejects(
    () =>
      changeOwnerPassword('WrongPass123', 'NewOwner123', 'NewOwner123', {
        isOnline: true,
        client: createMockClient({ reauthError: 'Invalid login credentials' }),
      }),
    /كلمة المرور الحالية غير صحيحة/,
  );

  await assert.rejects(
    () =>
      changeOwnerPassword('OldOwner123', 'NewOwner123', 'NewOwner123', {
        isOnline: true,
        client: createMockClient({ reauthUser: { id: 'someone-else', email: 'other@baqalaty.app' } }),
      }),
    /التحقق من الحساب الحالي بأمان/,
  );
});

test('changeOwnerPassword re-authenticates owner and updates Supabase Auth password cleanly', async () => {
  let verifiedCreds: { email?: string; phone?: string; password: string } | null = null;
  let updatedPassword = '';

  const client = createMockClient({
    user: { id: 'owner-1', email: 'owner@baqalaty.app' },
    platformRole: 'platform_owner',
    onSignIn: (creds) => {
      verifiedCreds = creds;
    },
    onUpdatePassword: (password) => {
      updatedPassword = password;
    },
  });

  await changeOwnerPassword('OldOwner123', 'NewOwner456', 'NewOwner456', {
    isOnline: true,
    client,
  });

  assert.deepEqual(verifiedCreds, { email: 'owner@baqalaty.app', password: 'OldOwner123' });
  assert.equal(updatedPassword, 'NewOwner456');
});

test('changeOwnerPassword falls back to session user and phone when email is absent', async () => {
  let verifiedCreds: { email?: string; phone?: string; password: string } | null = null;
  let updatedPassword = '';

  const client = createMockClient({
    user: null,
    sessionUser: { id: 'owner-phone-1', phone: '+967777000111' },
    reauthUser: { id: 'owner-phone-1', phone: '+967777000111' },
    platformRole: 'platform_owner',
    onSignIn: (creds) => {
      verifiedCreds = creds;
    },
    onUpdatePassword: (password) => {
      updatedPassword = password;
    },
  });

  await changeOwnerPassword('OldOwner123', 'NewOwner789', 'NewOwner789', {
    isOnline: true,
    client,
  });

  assert.deepEqual(verifiedCreds, { phone: '+967777000111', password: 'OldOwner123' });
  assert.equal(updatedPassword, 'NewOwner789');
});
