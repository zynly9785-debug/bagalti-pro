import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePickedPhoneNumber,
  pickPhoneFromDeviceContacts,
} from './contactPicker.ts';

test('normalizePickedPhoneNumber cleans Arabic digits, spaces, dashes, and 00 prefix', () => {
  assert.equal(normalizePickedPhoneNumber('٠٧٧١ ٢٣٤-٥٦٧'), '0771234567');
  assert.equal(normalizePickedPhoneNumber('+967 771-234-567'), '+967771234567');
  assert.equal(normalizePickedPhoneNumber('00967 (771) 234.567'), '+967771234567');
  assert.equal(normalizePickedPhoneNumber('\u202A771234567\u202C'), '771234567');
  assert.equal(normalizePickedPhoneNumber('   '), '');
});

test('pickPhoneFromDeviceContacts uses native Android plugin when on native platform', async () => {
  const result = await pickPhoneFromDeviceContacts({
    isNativePlatform: () => true,
    pickNativeContact: async () => ({
      cancelled: false,
      name: '  أحمد محمد  ',
      phone: '+967 771-234-567',
    }),
  });

  assert.deepEqual(result, {
    status: 'picked',
    name: 'أحمد محمد',
    phone: '+967771234567',
  });
});

test('pickPhoneFromDeviceContacts handles native cancellation cleanly', async () => {
  const result = await pickPhoneFromDeviceContacts({
    isNativePlatform: () => true,
    pickNativeContact: async () => ({ cancelled: true }),
  });

  assert.deepEqual(result, { status: 'cancelled' });
});

test('pickPhoneFromDeviceContacts uses Web Contact Picker API when available', async () => {
  const result = await pickPhoneFromDeviceContacts({
    isNativePlatform: () => false,
    selectBrowserContacts: async () => [
      { name: ['سالم علي'], tel: ['٠٧٧٥ ٨٨٨ ٩٩٩'] },
    ],
  });

  assert.deepEqual(result, {
    status: 'picked',
    name: 'سالم علي',
    phone: '0775888999',
  });
});

test('pickPhoneFromDeviceContacts returns unsupported message when browser has no Contact Picker API', async () => {
  const result = await pickPhoneFromDeviceContacts({
    isNativePlatform: () => false,
  });

  assert.equal(result.status, 'unsupported');
  assert.ok(result.message && result.message.includes('جهات الاتصال'));
});
