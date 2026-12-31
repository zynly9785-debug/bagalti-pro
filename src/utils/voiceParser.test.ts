import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyVoiceNote,
  convertArabicDigits,
  detectExpenseCategory,
  extractFirstAmount,
  formatDuration,
  normalizeArabicForMatch,
  parseArabicNumber,
  parseVoiceCommand,
} from './voiceParser';
import type { Customer, Product } from '../types/index';

const sampleProducts: Product[] = [
  {
    id: 1,
    store_id: 1,
    name: 'حليب المراعي كامل الدسم',
    barcode: '1001',
    unit_type: 'قطعة',
    cost_price: 400,
    sale_price: 500,
    quantity: 30,
    min_stock: 5,
    is_active: 1,
  },
  {
    id: 2,
    store_id: 1,
    name: 'سكر الأسرة 5 كيلو',
    barcode: '1002',
    unit_type: 'قطعة',
    cost_price: 2000,
    sale_price: 2500,
    quantity: 12,
    min_stock: 3,
    is_active: 1,
  },
  {
    id: 3,
    store_id: 1,
    name: 'رز بسمتي أبو كأس',
    barcode: '1003',
    unit_type: 'قطعة',
    cost_price: 4000,
    sale_price: 4800,
    quantity: 10,
    min_stock: 2,
    is_active: 1,
  },
];

const sampleCustomers: Customer[] = [
  {
    id: 10,
    store_id: 1,
    name: 'خالد عبد الله المعمري',
    phone: '775551122',
    total_debt: 5000,
  },
];

test('convertArabicDigits and normalizeArabicForMatch normalize Arabic variants cleanly', () => {
  assert.equal(convertArabicDigits('مصروف ٥٠٠٠'), 'مصروف 5000');
  assert.equal(normalizeArabicForMatch('إدارة بَقالَةُ الأُمَنَاء ٥٠٠'), 'اداره بقاله الامناء 500');
});

test('parseArabicNumber handles numeric digits and Arabic words', () => {
  assert.equal(parseArabicNumber('3'), 3);
  assert.equal(parseArabicNumber('٤'), 4);
  assert.equal(parseArabicNumber('حبتين'), 2);
  assert.equal(parseArabicNumber('خمسة'), 5);
  assert.equal(parseArabicNumber('نص'), 0.5);
  assert.equal(parseArabicNumber('حليب'), null);
});

test('classifyVoiceNote and detectExpenseCategory identify grocery intents accurately', () => {
  assert.equal(classifyVoiceNote('مصروف كهرباء 5000'), 'expense');
  assert.equal(detectExpenseCategory('دفعت فاتورة الكهرباء 5000'), 'كهرباء وماء');
  assert.equal(detectExpenseCategory('إيجار المحل هذا الشهر 45000'), 'إيجار');
  assert.equal(detectExpenseCategory('توصيل ونقل بضاعة 1500'), 'نقل وتوصيل');
  assert.equal(classifyVoiceNote('خلص السكر من المخزن'), 'low_stock');
  assert.equal(classifyVoiceNote('طلب عميل 2 حليب'), 'order');
  assert.equal(classifyVoiceNote('فاتورة بيع 3 رز'), 'sale');
});

test('extractFirstAmount handles Arabic-Indic digits and chooses primary monetary value', () => {
  assert.equal(extractFirstAmount('مصروف كهرباء ٥٠٠٠ ريال'), 5000);
  assert.equal(extractFirstAmount('دفعت 2 نقل بضاعة بمبلغ 3500'), 3500);
  assert.equal(extractFirstAmount('تذكير بدون مبلغ'), null);
});

test('parseVoiceCommand parses expense records with amount and category', () => {
  const parsed = parseVoiceCommand('مصروف كهرباء ٥٠٠٠', sampleProducts, sampleCustomers);
  assert.equal(parsed.intent, 'expense');
  assert.ok(parsed.expense);
  assert.equal(parsed.expense.amount, 5000);
  assert.equal(parsed.expense.category, 'كهرباء وماء');
  assert.match(parsed.summaryAr, /5,000/);
});

test('parseVoiceCommand matches multiple products with quantities and customer names', () => {
  const parsed = parseVoiceCommand(
    'طلب خالد المعمري 2 حليب المراعي و 3 سكر الاسره',
    sampleProducts,
    sampleCustomers,
  );
  assert.equal(parsed.intent, 'order');
  assert.equal(parsed.matchedCustomer?.id, 10);
  assert.equal(parsed.matchedItems.length, 2);

  const milk = parsed.matchedItems.find((i) => i.product.id === 1);
  const sugar = parsed.matchedItems.find((i) => i.product.id === 2);
  assert.equal(milk?.qty, 2);
  assert.equal(sugar?.qty, 3);
});

test('formatDuration outputs mm:ss format safely', () => {
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(7), '00:07');
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(-5), '00:00');
});
