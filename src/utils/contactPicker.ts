/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Capacitor, registerPlugin } from '@capacitor/core';

export interface PickedContactResult {
  status: 'picked' | 'cancelled' | 'unsupported';
  name?: string;
  phone?: string;
  message?: string;
}

type ContactsPickerPlugin = {
  pickContact(): Promise<{ cancelled?: boolean; name?: string; phone?: string }>;
};

const contactsPickerPlugin = registerPlugin<ContactsPickerPlugin>('ContactsPicker');

interface BrowserContactRecord {
  name?: string[];
  tel?: string[];
}

interface NavigatorWithContacts {
  contacts?: {
    select?: (
      properties: Array<'name' | 'tel'>,
      options?: { multiple?: boolean },
    ) => Promise<BrowserContactRecord[]>;
  };
}

export interface ContactPickerDeps {
  isNativePlatform?: () => boolean;
  pickNativeContact?: () => Promise<{ cancelled?: boolean; name?: string; phone?: string }>;
  selectBrowserContacts?: () => Promise<BrowserContactRecord[]>;
}

/**
 * Normalizes a contact phone number picked from device contacts:
 * - Converts Arabic-Indic (٠-٩) and Persian (۰-۹) digits to ASCII
 * - Strips spaces, dashes, parentheses, dots, and invisible bidi marks
 * - Converts leading 00 international prefix to +
 */
export function normalizePickedPhoneNumber(raw: string): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF\s().-]+/g, '')
    .trim();

  if (!cleaned) return '';
  if (cleaned.startsWith('+')) {
    const digits = cleaned.slice(1).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }
  if (cleaned.startsWith('00')) {
    const digits = cleaned.slice(2).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }
  return cleaned.replace(/\D/g, '');
}

export async function pickPhoneFromDeviceContacts(
  deps: ContactPickerDeps = {},
): Promise<PickedContactResult> {
  const isNative = deps.isNativePlatform
    ? deps.isNativePlatform()
    : Capacitor.isNativePlatform();

  if (isNative) {
    try {
      const nativePicker = deps.pickNativeContact ?? (() => contactsPickerPlugin.pickContact());
      const res = await nativePicker();
      if (res?.cancelled) {
        return { status: 'cancelled' };
      }
      const phone = normalizePickedPhoneNumber(res?.phone || '');
      if (!phone) {
        return {
          status: 'unsupported',
          message: 'جهة الاتصال المختارة لا تحتوي على رقم هاتف صالح.',
        };
      }
      return {
        status: 'picked',
        name: res?.name?.trim() || '',
        phone,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      if (/cancel/i.test(msg)) {
        return { status: 'cancelled' };
      }
      throw new Error(msg || 'تعذر فتح جهات الاتصال على هذا الجهاز.');
    }
  }

  const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as
    | NavigatorWithContacts
    | undefined;
  const browserSelect =
    deps.selectBrowserContacts ??
    (nav?.contacts && typeof nav.contacts.select === 'function'
      ? () => nav.contacts!.select!(['name', 'tel'], { multiple: false })
      : undefined);

  if (browserSelect) {
    try {
      const contacts = await browserSelect();
      if (!contacts || contacts.length === 0) {
        return { status: 'cancelled' };
      }
      const first = contacts[0];
      const rawPhone = first.tel?.find((t) => Boolean(t && t.trim())) || '';
      const phone = normalizePickedPhoneNumber(rawPhone);
      if (!phone) {
        return {
          status: 'unsupported',
          message: 'جهة الاتصال المختارة لا تحتوي على رقم هاتف صالح.',
        };
      }
      const name = first.name?.find((n) => Boolean(n && n.trim()))?.trim() || '';
      return {
        status: 'picked',
        name,
        phone,
      };
    } catch (error) {
      if (error instanceof Error && (error.name === 'AbortError' || /cancel/i.test(error.message))) {
        return { status: 'cancelled' };
      }
      throw new Error('تعذر الوصول إلى جهات الاتصال في المتصفح.');
    }
  }

  return {
    status: 'unsupported',
    message:
      'اختيار رقم من جهات الاتصال يعمل في تطبيق الأندرويد أو متصفح الجوال المدعوم؛ يمكنك كتابة الرقم يدوياً هنا.',
  };
}
