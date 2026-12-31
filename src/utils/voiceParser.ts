import { Customer, Product } from '../types/index.ts';

export type VoiceNoteCategory = 'order' | 'expense' | 'low_stock' | 'sale' | 'general';

export interface ParsedVoiceItem {
  product: Product;
  qty: number;
  confidence: number;
}

export interface ParsedVoiceExpense {
  amount: number;
  category: string;
  notes: string;
}

export interface ParsedVoiceCommand {
  intent: VoiceNoteCategory;
  expense: ParsedVoiceExpense | null;
  matchedItems: ParsedVoiceItem[];
  matchedCustomer: Customer | null;
  summaryAr: string;
}

export const VOICE_CATEGORY_META: Record<
  VoiceNoteCategory,
  { label: string; shortLabel: string; colorClass: string; darkColorClass: string }
> = {
  order: {
    label: 'طلب عميل',
    shortLabel: 'طلب',
    colorClass: 'bg-sky-50 text-sky-800 border-sky-200',
    darkColorClass: 'bg-sky-950/60 text-sky-200 border-sky-800',
  },
  expense: {
    label: 'مصروف سريع',
    shortLabel: 'مصروف',
    colorClass: 'bg-amber-50 text-amber-800 border-amber-200',
    darkColorClass: 'bg-amber-950/60 text-amber-200 border-amber-800',
  },
  sale: {
    label: 'فاتورة بيع',
    shortLabel: 'بيع',
    colorClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    darkColorClass: 'bg-emerald-950/60 text-emerald-200 border-emerald-800',
  },
  low_stock: {
    label: 'نواقص مخزون',
    shortLabel: 'نواقص',
    colorClass: 'bg-rose-50 text-rose-800 border-rose-200',
    darkColorClass: 'bg-rose-950/60 text-rose-200 border-rose-800',
  },
  general: {
    label: 'ملاحظة عامة',
    shortLabel: 'ملاحظة',
    colorClass: 'bg-gray-100 text-gray-800 border-gray-200',
    darkColorClass: 'bg-gray-800/70 text-gray-200 border-gray-700',
  },
};

const ARABIC_INDIC_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
};

const WORD_NUMBERS: Record<string, number> = {
  نصف: 0.5,
  نص: 0.5,
  ربع: 0.25,
  واحد: 1,
  واحده: 1,
  حبه: 1,
  علبه: 1,
  كرتون: 1,
  كيس: 1,
  كيلو: 1,
  اثنين: 2,
  اثنان: 2,
  اتنين: 2,
  حبتين: 2,
  علبتين: 2,
  كرتونين: 2,
  كيسين: 2,
  كيلوين: 2,
  ثلاثه: 3,
  ثلاث: 3,
  اربعه: 4,
  اربع: 4,
  خمسه: 5,
  خمس: 5,
  سته: 6,
  ست: 6,
  سبعه: 7,
  سبع: 7,
  ثمانيه: 8,
  ثمان: 8,
  تسعه: 9,
  تسع: 9,
  عشره: 10,
  عشر: 10,
  عشرين: 20,
  ثلاثين: 30,
};

const EXPENSE_KEYWORDS = [
  'مصروف',
  'مصروفات',
  'مصاريف',
  'صرف',
  'صرفت',
  'دفعت',
  'دفع',
  'فاتوره كهرباء',
  'كهرباء',
  'ماء',
  'ايجار',
  'اجار',
  'نقل',
  'توصيل',
  'راتب',
  'رواتب',
  'اجور',
  'صيانه',
  'انترنت',
  'نت',
  'اتصالات',
  'رصيد',
  'ضريبه',
  'رسوم',
  'ضيافه',
  'بضاعه',
  'مشتريات',
];

const LOW_STOCK_KEYWORDS = [
  'ناقص',
  'نواقص',
  'نفذ',
  'نفد',
  'خلص',
  'خلصت',
  'اطلب',
  'توريد',
  'مخزون',
  'قرب يخلص',
  'اشتري للمحل',
];

const SALE_KEYWORDS = ['بيع', 'بعت', 'فاتوره', 'اضف للسله', 'اضف', 'سجل بيع', 'حاسب'];

const ORDER_KEYWORDS = ['طلب', 'طلبية', 'جهز', 'يريد', 'يبغا', 'يبغى', 'عميل', 'زبون', 'حجز'];

export function convertArabicDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_INDIC_MAP[ch] ?? ch);
}

export function normalizeArabicForMatch(text: string): string {
  return convertArabicDigits(text || '')
    .toLowerCase()
    .replace(/[\u0617-\u061A\u064B-\u0652\u0670\u0640]/g, '') // strip diacritics & tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[ىي]/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s.]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseArabicNumber(token: string): number | null {
  const clean = normalizeArabicForMatch(token);
  if (!clean) return null;
  const numeric = Number(clean.replace(/,/g, ''));
  if (Number.isFinite(numeric) && numeric > 0) {
    return numeric;
  }
  return WORD_NUMBERS[clean] ?? null;
}

export function extractFirstAmount(text: string): number | null {
  const normalized = normalizeArabicForMatch(text);
  const digitMatches = normalized.match(/\b\d+(?:\.\d+)?\b/g);
  if (!digitMatches || digitMatches.length === 0) return null;
  const nums = digitMatches.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length === 0) return null;
  return Math.max(...nums);
}

export function detectExpenseCategory(text: string): string {
  const norm = normalizeArabicForMatch(text);
  if (/(كهرباء|كهربا|ماء|مويه|فاتوره كهرباء)/.test(norm)) return 'كهرباء وماء';
  if (/(ايجار|اجار|محل)/.test(norm)) return 'إيجار';
  if (/(راتب|رواتب|اجور|عامل|موظف)/.test(norm)) return 'رواتب وأجور';
  if (/(نقل|توصيل|بنزين|ديزل|سياره|باص|دباب)/.test(norm)) return 'نقل وتوصيل';
  if (/(صيانه|اصلاح|تصليح|ثلاجه|مكيف)/.test(norm)) return 'صيانة';
  if (/(انترنت|نت|اتصالات|جوال|رصيد|شريحه)/.test(norm)) return 'اتصالات وإنترنت';
  if (/(رسوم|حكوم|بلديه|ضريبه|رخصه)/.test(norm)) return 'رسوم حكومية';
  if (/(ضيافه|شاي|قهوه|غداء|عشاء|فطور)/.test(norm)) return 'ضيافة';
  if (/(بضاعه|مشتريات|توريد|جمله|مورد)/.test(norm)) return 'مشتريات بضاعة';
  return 'أخرى';
}

export function classifyVoiceNote(text: string): VoiceNoteCategory {
  const norm = normalizeArabicForMatch(text);
  if (!norm) return 'general';
  if (EXPENSE_KEYWORDS.some((kw) => norm.includes(normalizeArabicForMatch(kw)))) {
    // Distinguish "فاتورة بيع" from "فاتورة كهرباء"
    if (norm.includes('بيع') || norm.includes('سله')) return 'sale';
    return 'expense';
  }
  if (LOW_STOCK_KEYWORDS.some((kw) => norm.includes(normalizeArabicForMatch(kw)))) {
    return 'low_stock';
  }
  if (ORDER_KEYWORDS.some((kw) => norm.includes(normalizeArabicForMatch(kw)))) {
    return 'order';
  }
  if (SALE_KEYWORDS.some((kw) => norm.includes(normalizeArabicForMatch(kw)))) {
    return 'sale';
  }
  return 'general';
}

function stripLeadingAl(word: string): string {
  if (word.length > 3 && word.startsWith('ال')) {
    return word.slice(2);
  }
  return word;
}

function getSearchTokens(text: string): string[] {
  return normalizeArabicForMatch(text)
    .split(' ')
    .filter(Boolean)
    .map((w) => w.replace(/^و(?=.{2,})/, '')) // strip attached "و" prefix for simple lists
    .map(stripLeadingAl);
}

function findQtyNearIndex(rawTokens: string[], matchStartIdx: number): number {
  const prevIdx = matchStartIdx - 1;
  if (prevIdx >= 0) {
    const prev = rawTokens[prevIdx];
    const parsedPrev = parseArabicNumber(prev);
    if (parsedPrev !== null && parsedPrev <= 200) {
      return parsedPrev;
    }
    if (prevIdx - 1 >= 0) {
      const prev2 = parseArabicNumber(rawTokens[prevIdx - 1]);
      if (prev2 !== null && prev2 <= 200 && ['حبه', 'علبه', 'كرتون', 'كيس', 'كيلو', 'من'].includes(prev)) {
        return prev2;
      }
    }
  }
  return 1;
}

function matchProductsInText(transcript: string, products: Product[]): ParsedVoiceItem[] {
  const normText = normalizeArabicForMatch(transcript);
  if (!normText || products.length === 0) return [];

  const textTokens = getSearchTokens(transcript);
  const results: ParsedVoiceItem[] = [];
  const usedIds = new Set<number>();

  // Sort longer product names first to prefer more specific matches
  const sortedProducts = [...products].sort((a, b) => b.name.length - a.name.length);

  for (const product of sortedProducts) {
    if (usedIds.has(product.id)) continue;
    const prodTokens = getSearchTokens(product.name).filter((t) => t.length >= 2);
    if (prodTokens.length === 0) continue;

    // Exact phrase match inside normalized text
    const prodPhrase = prodTokens.join(' ');
    const joinedText = textTokens.join(' ');
    if (prodPhrase.length >= 2 && joinedText.includes(prodPhrase)) {
      const firstIdx = textTokens.findIndex((t) => t === prodTokens[0]);
      const qty = findQtyNearIndex(textTokens, firstIdx >= 0 ? firstIdx : 0);
      results.push({ product, qty, confidence: 1 });
      usedIds.add(product.id);
      continue;
    }

    // Token overlap match (require at least 1 strong distinctive token >= 3 chars or >= 60% tokens)
    const matchedTokens = prodTokens.filter((pt) =>
      textTokens.some((tt) => tt === pt || (tt.length >= 3 && pt.length >= 3 && (tt.includes(pt) || pt.includes(tt)))),
    );
    const ratio = matchedTokens.length / prodTokens.length;
    const hasStrongToken = matchedTokens.some((t) => t.length >= 3);
    if (matchedTokens.length > 0 && hasStrongToken && (ratio >= 0.5 || prodTokens.length === 1)) {
      const firstIdx = textTokens.findIndex((tt) =>
        matchedTokens.some((mt) => tt === mt || (tt.length >= 3 && mt.length >= 3 && (tt.includes(mt) || mt.includes(tt)))),
      );
      const qty = findQtyNearIndex(textTokens, firstIdx >= 0 ? firstIdx : 0);
      results.push({ product, qty, confidence: Number(ratio.toFixed(2)) });
      usedIds.add(product.id);
    }
  }

  return results.sort((a, b) => b.confidence - a.confidence).slice(0, 8);
}

function matchCustomerInText(transcript: string, customers: Customer[]): Customer | null {
  const normText = normalizeArabicForMatch(transcript);
  if (!normText || customers.length === 0) return null;
  const textTokens = getSearchTokens(transcript).filter((t) => t.length >= 3);
  if (textTokens.length === 0) return null;

  let best: { customer: Customer; score: number } | null = null;
  for (const customer of customers) {
    const custTokens = getSearchTokens(customer.name).filter((t) => t.length >= 3);
    if (custTokens.length === 0) continue;
    const hits = custTokens.filter((ct) => textTokens.includes(ct)).length;
    if (hits > 0 && (!best || hits > best.score)) {
      best = { customer, score: hits };
    }
  }
  return best ? best.customer : null;
}

export function parseVoiceCommand(
  transcript: string,
  products: Product[],
  customers: Customer[] = [],
): ParsedVoiceCommand {
  const clean = transcript.trim();
  if (!clean) {
    return {
      intent: 'general',
      expense: null,
      matchedItems: [],
      matchedCustomer: null,
      summaryAr: 'تسجيل صوتي بدون نص بعد',
    };
  }

  const intent = classifyVoiceNote(clean);
  const matchedCustomer = matchCustomerInText(clean, customers);

  if (intent === 'expense') {
    const amount = extractFirstAmount(clean);
    const category = detectExpenseCategory(clean);
    const expense = amount
      ? { amount, category, notes: clean }
      : null;
    return {
      intent: 'expense',
      expense,
      matchedItems: [],
      matchedCustomer,
      summaryAr: expense
        ? `مصروف جاهز للتسجيل • ${category} • ${expense.amount.toLocaleString('en-US')}`
        : `مصروف • ${category} (حدد المبلغ للتسجيل المباشر)`,
    };
  }

  const matchedItems = matchProductsInText(clean, products);
  const finalIntent: VoiceNoteCategory =
    intent === 'general' && matchedItems.length > 0 ? 'order' : intent;

  if (matchedItems.length > 0) {
    const preview = matchedItems
      .slice(0, 2)
      .map((item) => `${item.qty} × ${item.product.name}`)
      .join('، ');
    const moreCount = matchedItems.length > 2 ? ` +${matchedItems.length - 2}` : '';
    return {
      intent: finalIntent,
      expense: null,
      matchedItems,
      matchedCustomer,
      summaryAr: `تم التعرف على ${matchedItems.length} صنف: ${preview}${moreCount}`,
    };
  }

  if (matchedCustomer) {
    return {
      intent: finalIntent,
      expense: null,
      matchedItems: [],
      matchedCustomer,
      summaryAr: `مرتبط بالعميل: ${matchedCustomer.name}`,
    };
  }

  return {
    intent: finalIntent,
    expense: null,
    matchedItems: [],
    matchedCustomer: null,
    summaryAr: VOICE_CATEGORY_META[finalIntent].label,
  };
}

export function formatDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
