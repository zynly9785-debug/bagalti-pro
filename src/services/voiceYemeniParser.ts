/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Offline Yemeni Arabic Commercial Speech-Text Extractor & Structured JSON Schema Validator.
 *
 * Priority hierarchy:
 * 1. Actual store database records (products / customers).
 * 2. User-confirmed store-isolated learning memory (voiceStoreMemory).
 * 3. Sentence context (verb + party + unit + amount).
 * 4. Expandable Yemeni commercial lexicon (yemeniCommercialLexicon).
 * 5. General Arabic linguistic rules.
 *
 * Core safety guarantees:
 * - NEVER guesses when a phrase is ambiguous (flags `unresolved_fields`).
 * - NEVER uses unconfirmed (`new` / `suggested` / `rejected`) memory terms to auto-execute.
 * - NEVER assumes carton = 24 or any universal unit conversion factor.
 * - NEVER mixes customers and suppliers or expenses and personal withdrawals.
 */

import { roundMoney } from '../utils/accountingEngine.ts';
import {
  buildVoiceIdempotencyKey,
  calculateVoiceDraftTotals,
  validateVoiceDraft,
} from '../utils/voiceAccountingMath.ts';
import {
  LEXICON_UNIT_LOOKUP,
  findBrandMatchesInText,
  type YemeniRegion,
} from '../data/yemeniCommercialLexicon.ts';
import {
  getConfirmedUnitConversionFactor,
  isConfirmedMemoryConfidence,
  normalizeMemoryKey,
  type VoiceStoreMemory,
} from './voiceStoreMemory.ts';
import type { Customer, PaymentMethod, Product } from '../types/index.ts';
import type {
  VoiceDraft,
  VoiceFieldConfidenceMap,
  VoiceMatchCandidate,
  VoiceOperationSubtype,
  VoiceOperationType,
} from '../types/voiceLedger.ts';

const EASTERN_DIGIT_MAP: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '٫': '.', '٬': '',
};

/** Normalize Arabic text for matching (keeps digits & punctuation intact when requested). */
export function normalizeArabicText(input: string, stripPunctuation = false): string {
  let out = String(input || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // remove tashkeel & tatweel
    .replace(/[٠-٩٫٬]/g, (ch) => EASTERN_DIGIT_MAP[ch] ?? ch)
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي');
  if (stripPunctuation) {
    out = out.replace(/[^\p{L}\p{N}\s.]/gu, ' ');
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Normalize a short Arabic token for fuzzy equality (drops leading ال and diacritics). */
export function normalizeArabicToken(token: string): string {
  return normalizeArabicText(token, true)
    .toLowerCase()
    .replace(/^(لل|وال|بال|كال|فال|ال)/, '')
    .trim();
}

// --- Spoken Arabic / Yemeni Number Lexicon ---
const UNIT_NUMBER_WORDS: Record<string, number> = {
  صفر: 0,
  واحد: 1, واحده: 1, حد: 1,
  اثنين: 2, اثنان: 2, اثنينه: 2, ثنتين: 2, ثنتان: 2, زوج: 2,
  ثلاثه: 3, ثلاث: 3, تلاته: 3,
  اربعه: 4, اربع: 4,
  خمسه: 5, خمس: 5,
  سته: 6, ست: 6,
  سبعه: 7, سبع: 7,
  ثمانيه: 8, ثمان: 8, ثمنيه: 8,
  تسعه: 9, تسع: 9,
  عشره: 10, عشر: 10,
  احدعش: 11, احدعشر: 11, احداشر: 11,
  اثنعش: 12, اثنعشر: 12, اتناشر: 12, درزن: 12,
  ثلاثتعش: 13, ثلاطشر: 13,
  اربعتعش: 14, اربعطشر: 14,
  خمستعش: 15, خمطشر: 15,
  ستتعش: 16, ستطشر: 16,
  سبعتعش: 17, سبعطشر: 17,
  ثمانتعش: 18, تمنطشر: 18,
  تسعتعش: 19, تسعطشر: 19,
};

const TENS_NUMBER_WORDS: Record<string, number> = {
  عشرين: 20, عشرون: 20,
  ثلاثين: 30, ثلاثون: 30, تلاتين: 30,
  اربعين: 40, اربعون: 40,
  خمسين: 50, خمسون: 50,
  ستين: 60, ستون: 60,
  سبعين: 70, سبعون: 70,
  ثمانين: 80, ثمانون: 80,
  تسعين: 90, تسعون: 90,
};

const HUNDREDS_NUMBER_WORDS: Record<string, number> = {
  مئه: 100, ميه: 100, مايه: 100, مائة: 100,
  مئتين: 200, ميتين: 200, مايتين: 200, متين: 200,
  ثلاثمئه: 300, ثلاثميه: 300, ثلاثمايه: 300, تلتميه: 300,
  اربعمئه: 400, اربعميه: 400, اربعمايه: 400,
  خمسمئه: 500, خمسميه: 500, خمسمايه: 500,
  ستمئه: 600, ستميه: 600, ستمايه: 600,
  سبعمئه: 700, سبعميه: 700, سبعمايه: 700,
  ثمانمئه: 800, ثمانميه: 800, ثمانمايه: 800, تمنميه: 800,
  تسعمئه: 900, تسعميه: 900, تسعمايه: 900,
};

const FRACTION_WORDS: Record<string, number> = {
  نص: 0.5, نصف: 0.5,
  ربع: 0.25,
  ثلث: 0.33,
};

const THOUSAND_SINGULAR = new Set(['الف', 'الاف', 'الفا']);
const THOUSAND_DUAL = new Set(['الفين', 'الفان']);
const MILLION_SINGULAR = new Set(['مليون']);
const MILLION_DUAL = new Set(['مليونين', 'مليونان']);

/** Normalize two-word compound Arabic hundreds/teens like "اربع ميه" or "احد عشر". */
function collapseArabicNumberCompounds(normalized: string): string {
  const B = '(?:^|\\s|ب)';
  const E = '(?=$|\\s|[.,،؛:!؟])';
  return normalized
    .replace(new RegExp(`(${B})احد\\s+عشر${E}`, 'g'), '$1احدعشر')
    .replace(new RegExp(`(${B})اثن[اي]?\\s+عشر${E}`, 'g'), '$1اثنعشر')
    .replace(new RegExp(`(${B})ثلاثه?\\s+عشر${E}`, 'g'), '$1ثلاثتعش')
    .replace(new RegExp(`(${B})اربعه?\\s+عشر${E}`, 'g'), '$1اربعتعش')
    .replace(new RegExp(`(${B})خمسه?\\s+عشر${E}`, 'g'), '$1خمستعش')
    .replace(new RegExp(`(${B})سته?\\s+عشر${E}`, 'g'), '$1ستتعش')
    .replace(new RegExp(`(${B})سبعه?\\s+عشر${E}`, 'g'), '$1سبعتعش')
    .replace(new RegExp(`(${B})ثماني?ه?\\s+عشر${E}`, 'g'), '$1ثمانتعش')
    .replace(new RegExp(`(${B})تسعه?\\s+عشر${E}`, 'g'), '$1تسعتعش')
    .replace(new RegExp(`(${B})ثلاث\\s+(?:مئه|ميه|مايه)${E}`, 'g'), '$1ثلاثميه')
    .replace(new RegExp(`(${B})اربع\\s+(?:مئه|ميه|مايه)${E}`, 'g'), '$1اربعميه')
    .replace(new RegExp(`(${B})خمس\\s+(?:مئه|ميه|مايه)${E}`, 'g'), '$1خمسميه')
    .replace(new RegExp(`(${B})ست\\s+(?:مئه|ميه|مايه)${E}`, 'g'), '$1ستميه')
    .replace(new RegExp(`(${B})سبع\\s+(?:مئه|ميه|مايه)${E}`, 'g'), '$1سبعميه')
    .replace(new RegExp(`(${B})ثمان\\s+(?:مئه|ميه|مايه)${E}`, 'g'), '$1ثمانميه')
    .replace(new RegExp(`(${B})تسع\\s+(?:مئه|ميه|مايه)${E}`, 'g'), '$1تسعميه')
    .replace(/(^|\s)ونص(?=$|\s|[.,،؛:!؟])/g, '$1و نص')
    .replace(/(^|\s)ونصف(?=$|\s|[.,،؛:!؟])/g, '$1و نصف')
    .replace(/(^|\s)وربع(?=$|\s|[.,،؛:!؟])/g, '$1و ربع');
}

function isNumberToken(tok: string): boolean {
  const clean = tok.replace(/^و/, '');
  if (!clean) return false;
  if (/^\d+(?:\.\d+)?$/.test(clean)) return true;
  if (clean in UNIT_NUMBER_WORDS) return true;
  if (clean in TENS_NUMBER_WORDS) return true;
  if (clean in HUNDREDS_NUMBER_WORDS) return true;
  if (clean in FRACTION_WORDS) return true;
  if (THOUSAND_SINGULAR.has(clean) || THOUSAND_DUAL.has(clean)) return true;
  if (MILLION_SINGULAR.has(clean) || MILLION_DUAL.has(clean)) return true;
  return false;
}

/**
 * Parses a sequence of Arabic spoken/numeric tokens into an exact number (or null if unparseable).
 * Supports:
 * - Standard compounds: "ألفين وخمسمائة" (2500), "ثلاثة آلاف ومئتين" (3200)
 * - Fractions with thousands: "نص ألف" (500), "ألف ونص" (1500), "ألفين ونص" (2500), "ربع ألف" (250)
 * - Subtractive Yemeni phrasing: "عشرة آلاف إلا مئة" (9900), "ألف إلا مئة" (900)
 */
export function parseArabicNumberPhrase(phrase: string): number | null {
  const collapsed = collapseArabicNumberCompounds(normalizeArabicText(phrase, true).toLowerCase());
  if (!collapsed) return null;

  // Handle subtractive phrasing: "عشرة آلاف إلا مئة" -> 10000 - 100 = 9900
  const minusParts = collapsed.split(/\s+الا\s+/);
  if (minusParts.length === 2) {
    const left = parseArabicNumberPhrase(minusParts[0]);
    const right = parseArabicNumberPhrase(minusParts[1]);
    if (left !== null && right !== null && right > 0 && right < left) {
      return roundMoney(left - right);
    }
  }

  const rawTokens = collapsed.split(' ').filter(Boolean);

  let total = 0;
  let current = 0;
  let lastScale = 1; // remembers 1000 / 1_000_000 so "ألف ونص" adds 500 instead of 0.5!
  let matchedAny = false;

  for (let i = 0; i < rawTokens.length; i += 1) {
    let tok = rawTokens[i];
    if (tok === 'و') continue;
    if (tok.startsWith('و') && tok.length > 1 && !isNumberToken(tok)) continue;
    if (tok.startsWith('و') && tok.length > 1) {
      const withoutWaw = tok.slice(1);
      if (isNumberToken(withoutWaw)) tok = withoutWaw;
    }

    if (/^\d+(?:\.\d+)?$/.test(tok)) {
      const val = Number(tok);
      if (Number.isFinite(val)) {
        current += val;
        matchedAny = true;
      }
      continue;
    }
    if (tok in UNIT_NUMBER_WORDS) {
      current += UNIT_NUMBER_WORDS[tok];
      matchedAny = true;
      continue;
    }
    if (tok in TENS_NUMBER_WORDS) {
      current += TENS_NUMBER_WORDS[tok];
      matchedAny = true;
      continue;
    }
    if (tok in HUNDREDS_NUMBER_WORDS) {
      current += HUNDREDS_NUMBER_WORDS[tok];
      matchedAny = true;
      continue;
    }
    if (tok in FRACTION_WORDS) {
      const frac = FRACTION_WORDS[tok];
      const nextRaw = rawTokens[i + 1] || '';
      const nextTok = nextRaw.startsWith('و') && nextRaw.length > 1 ? nextRaw.slice(1) : nextRaw;
      // "نص ألف" = 0.5 * 1000 = 500 (when followed by ألف/مليون)
      if (THOUSAND_SINGULAR.has(nextTok)) {
        total += frac * 1000;
        lastScale = 1000;
        i += 1;
      } else if (MILLION_SINGULAR.has(nextTok)) {
        total += frac * 1_000_000;
        lastScale = 1_000_000;
        i += 1;
      } else if (lastScale > 1 && current === 0) {
        // "ألف ونص" = 1000 + 500 = 1500, "ألفين وربع" = 2250
        current += frac * lastScale;
      } else {
        current += frac;
      }
      matchedAny = true;
      continue;
    }
    if (THOUSAND_DUAL.has(tok)) {
      total += (current > 0 ? current : 2) * 1000;
      current = 0;
      lastScale = 1000;
      matchedAny = true;
      continue;
    }
    if (THOUSAND_SINGULAR.has(tok)) {
      const multiplier = current > 0 ? current : 1;
      total += multiplier * 1000;
      current = 0;
      lastScale = 1000;
      matchedAny = true;
      continue;
    }
    if (MILLION_DUAL.has(tok)) {
      total += 2_000_000;
      current = 0;
      lastScale = 1_000_000;
      matchedAny = true;
      continue;
    }
    if (MILLION_SINGULAR.has(tok)) {
      total += (current > 0 ? current : 1) * 1_000_000;
      current = 0;
      lastScale = 1_000_000;
      matchedAny = true;
      continue;
    }
    if (matchedAny) break;
  }

  if (!matchedAny) return null;
  return roundMoney(total + current);
}

/** Finds all numeric phrases (with character indices) inside normalized text. */
function extractNumberPhrases(text: string): Array<{ value: number; raw: string; start: number; end: number }> {
  const collapsed = collapseArabicNumberCompounds(normalizeArabicText(text, false).toLowerCase());
  const words = collapsed.split(/\s+/).filter(Boolean);
  const results: Array<{ value: number; raw: string; start: number; end: number }> = [];

  let i = 0;
  let charPos = 0;
  while (i < words.length) {
    const rawW = words[i].replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '');
    const stripped = rawW.replace(/^[بلفوك]/, '');
    const startCandidate = isNumberToken(rawW)
      ? rawW
      : (rawW.startsWith('ب') && isNumberToken(stripped) ? stripped : '');

    if (!startCandidate) {
      charPos += words[i].length + 1;
      i += 1;
      continue;
    }

    const phraseTokens: string[] = [startCandidate];
    const start = charPos;
    let j = i + 1;
    let endPos = charPos + words[i].length;

    while (j < words.length) {
      const nextClean = words[j].replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '');
      // Handle subtractive "إلا مئة" inside a single numeric phrase!
      if (nextClean === 'الا') {
        const afterW = words[j + 1]?.replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '') || '';
        if (isNumberToken(afterW)) {
          phraseTokens.push('الا', afterW);
          endPos += 1 + words[j].length + 1 + words[j + 1].length;
          j += 2;
          continue;
        }
        break;
      }
      if (nextClean === 'و') {
        const afterW = words[j + 1]?.replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '') || '';
        if (isNumberToken(afterW)) {
          phraseTokens.push('و', afterW);
          endPos += 1 + words[j].length + 1 + words[j + 1].length;
          j += 2;
          continue;
        }
        break;
      }
      if (nextClean.startsWith('و') && nextClean.length > 1 && isNumberToken(nextClean.slice(1))) {
        phraseTokens.push(nextClean.slice(1));
        endPos += 1 + words[j].length;
        j += 1;
        continue;
      }
      if (isNumberToken(nextClean) && !/^\d+$/.test(startCandidate) && !/^\d+$/.test(nextClean)) {
        phraseTokens.push(nextClean);
        endPos += 1 + words[j].length;
        j += 1;
        continue;
      }
      if ((THOUSAND_SINGULAR.has(nextClean) || THOUSAND_DUAL.has(nextClean) || MILLION_SINGULAR.has(nextClean)) && /^\d+$/.test(startCandidate)) {
        phraseTokens.push(nextClean);
        endPos += 1 + words[j].length;
        j += 1;
        continue;
      }
      break;
    }

    const parsed = parseArabicNumberPhrase(phraseTokens.join(' '));
    if (parsed !== null && Number.isFinite(parsed)) {
      results.push({ value: parsed, raw: phraseTokens.join(' '), start, end: endPos });
    }
    charPos = endPos + 1;
    i = j;
  }

  return results;
}

// --- Unit Detection (uses all 27 Yemeni units from yemeniCommercialLexicon, zero hardcoded carton=24!) ---
interface UnitMatch {
  unit: string;
  impliedQty: number | null;
  isPlural: boolean;
  requiresProductFactor: boolean;
  rawToken: string;
}

function detectUnitInText(normText: string): UnitMatch | null {
  const words = normText.split(/\s+/).filter(Boolean);
  for (const raw of words) {
    const clean = raw.replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '');
    const stripped = clean.replace(/^ال/, '');
    const hit = LEXICON_UNIT_LOOKUP[clean] || LEXICON_UNIT_LOOKUP[stripped];
    if (hit) {
      return {
        unit: hit.canonical,
        impliedQty: hit.impliedQty,
        isPlural: hit.isPlural,
        requiresProductFactor: hit.requiresProductFactor,
        rawToken: clean,
      };
    }
  }
  return null;
}

// --- Clause Splitting for Multi-Operation Recordings ---
const AR_END = '(?=$|\\s|[.,،؛:!؟])';
const CLAUSE_VERB_SPLIT_RE = new RegExp(
  `\\s+(?:و\\s*بعدها|وبعدها|و\\s*بعدين|وبعدين|ثم|وكمان|و\\s*كمان|وايضا|و\\s*ايضا|وكذلك|و\\s*(?=(?:بعت|شريت|اشتريت|اشترينا|جبنا|جبت|شل|اخذ\\s+مني|اخذ|اعطيته|طلعت\\s+له|خرجت\\s+له|دفعت|صرفت|سحبت|اودعت|سدد|سددت|استلمت|اعطاني|قبضت|صفي|سجل\\s+علي|سجل\\s+عليه|عليه\\s+دين|رجع\\s+لي|رجع\\s+البضاعه|ملاحظه|تذكير)${AR_END}))`,
  'gi',
);

/**
 * Splits a multi-operation transcript into independent segments without breaking
 * compound numbers ("ألفين وأربعمائة") or pricing modifiers ("الكرتون بألفين", "وباقي له خمسة آلاف").
 */
export function splitMultiOperationTranscript(rawTranscript: string): string[] {
  const normalized = normalizeArabicText(rawTranscript, false);
  if (!normalized) return [];

  const roughParts = normalized
    .split(/(?:[\n\r;؛]+|\s*\.\s+(?!\d))/g)
    .map((s) => s.trim())
    .filter(Boolean);

  const segments: string[] = [];
  for (const part of roughParts) {
    const commaParts = part.split(/\s*،\s*|\s*,\s*(?!\d)/g).map((s) => s.trim()).filter(Boolean);
    const mergedByPrice: string[] = [];
    for (const cp of commaParts) {
      const normCp = cp.toLowerCase();
      const isModifier =
        /^(?:الكرتون|كرتون|الكيس|كيس|الحبه|حبه|العلبه|علبه|الكيلو|كيلو|القطعه|قطعه|الباكت|باكت|الدبه|دبه|الشده|شده|الربطه|ربطه|الجونيه|جونيه|السعر|سعر|الخصم|خصم|خصمت|ودفع|وباقي|باقي\s+له|باقي\s+عليه|المتبقي|المدفوع|نقدا|كاش|اجل|علي الحساب|تحويل|شبكه)(?=$|\s|[.,،؛:!؟])/.test(normCp) ||
        /^(?:و\s*)?(?:ب\s*|بسعر|سعرها|سعره|كل واحد|للواحد|للكرتون|للكيس|للحبه|للكيلو|للتاجر|للمورد)/.test(normCp);
      if (mergedByPrice.length > 0 && isModifier) {
        mergedByPrice[mergedByPrice.length - 1] = `${mergedByPrice[mergedByPrice.length - 1]} ${cp}`;
      } else {
        mergedByPrice.push(cp);
      }
    }

    for (const mp of mergedByPrice) {
      // Split on "و <name> أخذ/شل/بعت..." pattern like "بعت لأحمد 3 زيت ومحمد أخذ كيسين سكر"
      const nameVerbSplit = mp.replace(
        /\s+و([^\s،,;]{2,18})\s+(?=(?:اخذ|شل|بعت|باع|سدد|دفع|استلمت)(?=$|\s))/g,
        ' ||| $1 ',
      );
      const preSub = nameVerbSplit.split('|||').map((s) => s.trim()).filter(Boolean);
      for (const ps of preSub) {
        const sub = ps
          .split(CLAUSE_VERB_SPLIT_RE)
          .map((s) => s.replace(/^\s*و\s+/, '').trim())
          .filter((s) => s.length >= 2);
        for (const s of sub) {
          segments.push(s);
        }
      }
    }
  }

  return segments.filter((s) => s.length >= 2);
}

// --- Intent Classification (Unicode/Arabic-safe boundaries + Store Memory Priority!) ---
function hasArTerm(text: string, alternation: string): boolean {
  return new RegExp(`(?:^|\\s)و?(?:${alternation})(?=$|\\s|[.,،؛:!؟])`).test(text);
}

interface OperationDetectionResult {
  type: VoiceOperationType;
  subtype: VoiceOperationSubtype | null;
  confident: boolean;
  usedMemoryTermId?: string;
}

function detectOperationType(
  normClause: string,
  memory?: VoiceStoreMemory,
): OperationDetectionResult {
  const c = normClause.toLowerCase();
  const cMem = normalizeMemoryKey(c);

  // PRIORITY 1: Confirmed custom commercial terms from THIS store's isolated memory!
  if (memory) {
    for (const ct of memory.custom_terms) {
      if (!isConfirmedMemoryConfidence(ct.confidence) || !ct.operation_type) continue;
      if (ct.normalized_term && cMem.includes(ct.normalized_term)) {
        return {
          type: ct.operation_type,
          subtype: null,
          confident: true,
          usedMemoryTermId: ct.id,
        };
      }
    }
  }

  // Notes (explicit)
  if (hasArTerm(c, 'ملاحظه|تذكير|انتبه|خلصت?|باقي\\s+قليل|نحتاج|لا\\s+تنسي|فكره')) {
    return { type: 'note', subtype: null, confident: true };
  }

  // Returns (MUST be flagged distinctly — never treated as normal sale or expense!)
  if (hasArTerm(c, 'رجع\\s+لي\\s+البضاعه|رجع\\s+البضاعه|رجعت\\s+البضاعه|مرتجع\\s+للمورد|مرتجع|استبدل\\s+البضاعه|بضاعه\\s+تالفه|بضاعه\\s+ناقصه|ارجاع\\s+مبلغ')) {
    const isSup = /(?:للمورد|للتاجر)/.test(c);
    return {
      type: 'note',
      subtype: isSup ? 'supplier_return' : 'customer_return',
      confident: false,
    };
  }

  // Deposits & Drawer Variance (MUST NOT be mixed with operating expenses!)
  if (hasArTerm(c, 'اودعت|ايداع|دخل\\s+الصندوق')) {
    return { type: 'note', subtype: 'cash_deposit', confident: false };
  }
  if (hasArTerm(c, 'عجز\\s+الصندوق|زياده\\s+الصندوق|باقي\\s+الصندوق')) {
    return { type: 'note', subtype: 'drawer_variance', confident: false };
  }

  // Supplier payment (MUST NOT be mixed with new purchase supply OR operating expense!)
  if (hasArTerm(c, 'سددت\\s+للتاجر|سددت\\s+للمورد|دفعت\\s+للتاجر|دفعت\\s+للمورد|حساب\\s+التاجر|باقي\\s+للتاجر(?!.*(?:اشتريت|شريت|جبت|وردت|توريد))')) {
    return { type: 'note', subtype: 'supplier_payment', confident: false };
  }

  // Personal withdrawal / cash out of drawer
  if (hasArTerm(c, 'سحبت|سحب\\s+شخصي|سحبه|سحب\\s+من\\s+الصندوق|خرج\\s+من\\s+الصندوق|مصروف\\s+بيت|حق\\s+البيت|مصروف\\s+شخصي|مشتريات\\s+شخصيه|للبيت|اخذت\\s+لنفسي|اخذ\\s+من\\s+الصندوق')) {
    return { type: 'withdrawal', subtype: 'personal_withdrawal', confident: true };
  }

  // Purchases & supply (check before collection/sale so "جبت من أحمد" or "استلمت بضاعة" = purchase!)
  if (hasArTerm(c, 'شريت|اشتريت|اشترينا|جبنا|جبت\\s+بضاعه|جبت\\s+من|جبت|وردت|توريد|حموله|شحنه|وصلت\\s+البضاعه|نزلت\\s+البضاعه|اخذ\\s+منه|استلمت\\s+بضاعه|فاتوره\\s+المشتريات|مشتريات')) {
    return { type: 'purchase', subtype: 'purchase_supply', confident: true };
  }

  // Collections / Debt settlement from customer
  if (hasArTerm(c, 'سدد|سددلي|سدد\\s+لي|دفع\\s+لي|دفعلي|دفع\\s+من\\s+حسابه|دفع\\s+من\\s+الحساب|استلمت\\s+من|سلمني|اعطاني|قبضت|تحصيل|صفي\\s+حسابه|صفي\\s+الحساب|صفي|تصفيه|خالص|وفا|اودع\\s+حسابه|رجع\\s+لي\\s+فلوس|كمل\\s+الحساب|كمل\\s+المبلغ')) {
    const isFull = /(?:صفي|تصفيه|خالص|كامل|كمل)/.test(c);
    const isPartial = /(?:جزء|من\s+حسابه|من\s+الحساب)/.test(c);
    return {
      type: 'collection',
      subtype: isFull ? 'full_settlement' : (isPartial ? 'partial_settlement' : 'old_debt_collection'),
      confident: true,
    };
  }

  // Operating expenses
  if (hasArTerm(c, 'صرفت|مصروف|مصروف\\s+المحل|اجره|نقل|ديزل|كهرباء|ماء|مويه|ايجار|مواصلات|بنزين|بترول|غداء|عشاء|فطور|عامل|عمال|راتب|صيانه|تصليح|شحن\\s+رصيد|رصيد\\s+نت|انترنت|انترنيت|توصيل|حمال|عتاله|كيس\\s+زباله|نظافه')) {
    if (/(?:شريت|اشتريت|للمورد|للتاجر|توريد|بضاعه)/.test(c)) {
      return { type: 'purchase', subtype: 'purchase_supply', confident: true };
    }
    return { type: 'expense', subtype: 'operating_expense', confident: true };
  }

  // Ambiguous bare "دفعت له..." (Section 18: MUST ask clarification — don't assume expense or cash sale!)
  if (hasArTerm(c, 'دفعت')) {
    if (/(?:اجره|نقل|كهرباء|ايجار|ماء|بنزين|بترول|ديزل|عامل|راتب|صيانه|تصليح|نت|انترنت)/.test(c)) {
      return { type: 'expense', subtype: 'operating_expense', confident: true };
    }
    if (/(?:للمورد|للتاجر)/.test(c)) {
      return { type: 'note', subtype: 'supplier_payment', confident: false };
    }
    return { type: 'expense', subtype: 'operating_expense', confident: false };
  }

  // Sales (prioritize contextual verbs: بعت, شل, أخذ, طلّعت له, خرجت له بضاعة, أعطيته)
  const hasExplicitSaleVerb = hasArTerm(c, 'بعت|بعنا|باع\\s+له|اخذ\\s+مني|شل|اعطيته|سلمته|طلعت\\s+له|خرجت\\s+له|صرفت\\s+له|صرفنا\\s+له|اضفت\\s+له\\s+في\\s+الحساب|سجل\\s+له|حطيت\\s+عليه|فواتير?\\s+بيع');
  const hasContextDependentAkhatha = hasArTerm(c, 'اخذ');
  const hasUnitOrProduct = detectUnitInText(c) !== null;

  if (hasExplicitSaleVerb) {
    return { type: 'sale', subtype: null, confident: true };
  }
  if (hasContextDependentAkhatha) {
    // Context check: "أخذ أحمد كرتونين زيت على الحساب" -> credit sale (NOT purchase!)
    return { type: 'sale', subtype: null, confident: hasUnitOrProduct };
  }

  // Pure Debt (no sale verb / no product unit)
  if (hasArTerm(c, 'دين|سجل\\s+علي|سجل\\s+عليه|قيد\\s+علي|قيد\\s+عليه|حسابه\\s+اجل|باقي\\s+عليه|عليه\\s+من\\s+قبل|عليه|له\\s+عندي')) {
    if (hasUnitOrProduct) {
      return { type: 'sale', subtype: 'credit_sale', confident: false };
    }
    return { type: 'debt', subtype: 'credit_sale', confident: true };
  }

  if (hasUnitOrProduct) {
    return { type: 'sale', subtype: null, confident: false };
  }

  return { type: 'note', subtype: null, confident: false };
}

function detectPaymentMethod(normClause: string, opType: VoiceOperationType): {
  method: PaymentMethod;
  confident: boolean;
} {
  const c = normClause.toLowerCase();
  const hasCash = /(?:نقدا|نقد|كاش|مقدم|مدفوع|دفع\s+كامل)/.test(c);
  const hasCredit = /(?:اجل|علي\s+الحساب|بالدين|دين|بعدين|باقي\s+عليه|باقي\s+له|باقي\s+للتاجر|ما\s+دفع|غير\s+مدفوع)/.test(c);
  const hasNetwork = /(?:شبكه|بطاقه|مدي|صراف)/.test(c);
  const hasTransfer = /(?:تحويل|حواله|بنكي|كريمي|جيب|ون\s+كاش|فلوسك|ام\s+فلوس|محفظه)/.test(c);

  if (hasCash && hasCredit) return { method: 'آجل', confident: true };
  if (hasCredit) return { method: 'آجل', confident: true };
  if (hasNetwork) return { method: 'شبكة', confident: true };
  if (hasTransfer) return { method: 'تحويل بنكي', confident: true };
  if (hasCash) return { method: 'نقداً', confident: true };

  if (opType === 'debt') return { method: 'آجل', confident: true };
  return { method: 'نقداً', confident: false };
}

// --- Expense Category Detection ---
const EXPENSE_CATEGORIES: Array<{ keywords: string[]; category: string }> = [
  { keywords: ['اجره نقل', 'نقل', 'مواصلات', 'توصيل', 'حمال', 'عتاله', 'اجره'], category: 'نقل ومواصلات' },
  { keywords: ['كهرباء', 'طاقه', 'ماطور', 'بترول', 'بنزين', 'ديزل'], category: 'كهرباء ووقود' },
  { keywords: ['ماء', 'مويه', 'وايت'], category: 'مياه' },
  { keywords: ['ايجار'], category: 'إيجار' },
  { keywords: ['غداء', 'عشاء', 'فطور', 'اكل', 'شاي', 'قات'], category: 'ضيافة ووجبات' },
  { keywords: ['عامل', 'عمال', 'راتب', 'يوميه', 'موظف'], category: 'رواتب وأجور' },
  { keywords: ['صيانه', 'تصليح', 'فني'], category: 'صيانة' },
  { keywords: ['نت', 'انترنت', 'رصيد', 'تلفون'], category: 'اتصالات وإنترنت' },
];

function detectExpenseCategory(normClause: string): string {
  const c = normClause.toLowerCase();
  for (const entry of EXPENSE_CATEGORIES) {
    if (entry.keywords.some((kw) => c.includes(kw))) return entry.category;
  }
  return 'مصروفات عامة';
}

// --- Strict Party & Product Extraction and Matching ---
const NAME_STOPWORDS = new Set([
  'مني', 'علي', 'الحساب', 'اجل', 'نقدا', 'نقد', 'كاش', 'شبكه', 'تحويل',
  'ريال', 'يمني', 'سعودي', 'دولار', 'بمبلغ', 'مبلغ', 'الكرتون', 'الكيس',
  'الحبه', 'الكيلو', 'للكرتون', 'للكيس', 'للحبه', 'للكيلو', 'دين', 'له', 'عليه',
  'بضاعه', 'الصندوق', 'حسابه', 'التاجر', 'المورد', 'الجمله', 'البيت', 'المحل',
]);

function extractRawCustomerName(normClause: string): string {
  const aliMatch = normClause.match(/(?:بعت|بعنا|شل|اعطيته|سلمته|سدد|استلمت\s+من|اخذ|طلعت|خرجت|صرفت)\s+(?:ل)(علي(?:\s+(?!الحساب|اجل|نقدا|كاش|دين|كرتون|كيس|علبه|علبتين|حبه|حبتين|شده|ربطه|جونيه)[^\s]+)?)/);
  if (aliMatch?.[1]) {
    return aliMatch[1].split(/\s+/).slice(0, 2).join(' ').trim();
  }
  const patterns = [
    /(?:بعت|بعنا|اعطيته|سلمته|طلعت|خرجت|صرفت|قيد|سجل|حطيت|دين)\s+(?:ل|علي\s+|على\s+)([^\s]+(?:\s+[^\s]+)?)/,
    /(?:^|\s)ل([^\s]+(?:\s+[^\s]+)?)\s+(?:\d|واحد|اثنين|ثلاثه|اربعه|خمسه|سته|سبعه|ثمانيه|تسعه|عشره|كرتون|كيس|حبه|كيلو|شده|ربطه|علبه|باكت|جونيه)/,
    /(?:اخذ|شل|سدد|دفع\s+لي|اعطاني|قبضت\s+من|استلمت\s+من|صفي\s+حساب|عليه)\s+(?:مني\s+|من\s+)?([^\s]+(?:\s+[^\s]+)?)/,
    /^([^\s]+(?:\s+[^\s]+)?)\s+(?:صفي\s+حسابه|صفي\s+الحساب|سدد|دفع\s+لي|دفع\s+من|اخذ|شل|اعطاني)/,
  ];
  for (const re of patterns) {
    const m = normClause.match(re);
    if (!m?.[1]) continue;
    const candidateWords = m[1]
      .split(/\s+/)
      .filter((w) => {
        const clean = w.replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '').toLowerCase();
        if (!clean || NAME_STOPWORDS.has(clean)) return false;
        if (isNumberToken(clean)) return false;
        if (clean in LEXICON_UNIT_LOOKUP || clean.replace(/^ال/, '') in LEXICON_UNIT_LOOKUP) return false;
        return true;
      });
    if (candidateWords.length > 0) {
      let name = candidateWords.join(' ');
      if (name.startsWith('ل') && !['لؤي', 'لطفي', 'ليث'].includes(name) && name.length >= 4 && m[0].includes(` ${name}`)) {
        name = name.slice(1);
      }
      return name.split(/\s+/).slice(0, 2).join(' ').trim();
    }
  }
  return '';
}

function matchCustomerWithMemory(
  rawName: string,
  normClause: string,
  customers: Customer[],
  storeId: number,
  memory?: VoiceStoreMemory,
): {
  matched: Customer | null;
  candidates: VoiceMatchCandidate[];
  status: 'confirmed' | 'needs_review' | 'unknown';
  usedMemoryTermId?: string;
} {
  const storeCustomers = customers.filter((c) => c.store_id === storeId && c.status !== 'archived');
  const normClauseKey = normalizeMemoryKey(normClause);

  // PRIORITY 1: Confirmed customer aliases from THIS store's isolated memory (e.g. "أبو محمد")
  if (memory && memory.customer_aliases.length > 0) {
    const rawKey = normalizeMemoryKey(rawName);
    const confirmedHits = memory.customer_aliases.filter(
      (a) =>
        isConfirmedMemoryConfidence(a.confidence) &&
        a.normalized_alias.length >= 2 &&
        ((rawKey && a.normalized_alias === rawKey) || normClauseKey.includes(a.normalized_alias)),
    );
    const uniqueCustIds = Array.from(new Set(confirmedHits.map((h) => h.customer_id)));
    if (uniqueCustIds.length === 1) {
      const cust = storeCustomers.find((c) => c.id === uniqueCustIds[0]);
      if (cust) {
        return {
          matched: cust,
          candidates: [{ id: cust.id, name: cust.name, extra: cust.phone }],
          status: 'confirmed',
          usedMemoryTermId: confirmedHits[0].id,
        };
      }
    } else if (uniqueCustIds.length > 1) {
      const multi = uniqueCustIds
        .map((id) => storeCustomers.find((c) => c.id === id))
        .filter((c): c is Customer => Boolean(c));
      if (multi.length > 1) {
        return {
          matched: null,
          candidates: multi.map((c) => ({ id: c.id, name: c.name, extra: c.phone })),
          status: 'needs_review',
        };
      }
    }
  }

  if (!rawName.trim()) {
    return { matched: null, candidates: [], status: 'unknown' };
  }
  const needle = normalizeArabicText(rawName, true).toLowerCase();
  const needleTokens = needle.split(/\s+/).filter((t) => t.length >= 2);

  // Exact full-name match
  const exact = storeCustomers.filter((c) => normalizeArabicText(c.name, true).toLowerCase() === needle);
  if (exact.length === 1) {
    return { matched: exact[0], candidates: [{ id: exact[0].id, name: exact[0].name, extra: exact[0].phone }], status: 'confirmed' };
  }
  if (exact.length > 1) {
    return { matched: null, candidates: exact.map((c) => ({ id: c.id, name: c.name, extra: c.phone })), status: 'needs_review' };
  }

  // Token / prefix match
  const partial = storeCustomers.filter((c) => {
    const cn = normalizeArabicText(c.name, true).toLowerCase();
    return cn.includes(needle) || (needleTokens.length > 0 && needleTokens.every((t) => cn.includes(t)));
  });
  if (partial.length === 1) {
    return { matched: partial[0], candidates: [{ id: partial[0].id, name: partial[0].name, extra: partial[0].phone }], status: 'confirmed' };
  }
  if (partial.length > 1) {
    return {
      matched: null,
      candidates: partial.slice(0, 6).map((c) => ({ id: c.id, name: c.name, extra: c.phone })),
      status: 'needs_review',
    };
  }

  // First-name fallback -> NEVER auto-select!
  if (needleTokens.length > 0) {
    const firstTok = needleTokens[0];
    const loose = storeCustomers.filter((c) =>
      normalizeArabicText(c.name, true).toLowerCase().split(/\s+/).some((t) => t === firstTok),
    );
    if (loose.length > 0) {
      return {
        matched: null,
        candidates: loose.slice(0, 6).map((c) => ({ id: c.id, name: c.name, extra: c.phone })),
        status: 'needs_review',
      };
    }
  }

  return { matched: null, candidates: [], status: 'unknown' };
}

function matchSupplierWithMemory(
  rawName: string,
  normClause: string,
  memory?: VoiceStoreMemory,
): {
  supplierId: string | null;
  supplierName: string;
  candidates: Array<{ id: string; name: string; extra?: string }>;
  status: 'confirmed' | 'likely' | 'needs_review' | 'unknown';
  usedMemoryTermId?: string;
} {
  if (!memory) {
    return { supplierId: null, supplierName: rawName, candidates: [], status: rawName ? 'likely' : 'unknown' };
  }
  const cKey = normalizeMemoryKey(normClause);
  const rKey = normalizeMemoryKey(rawName);

  // Confirmed supplier aliases first
  const aliasHits = memory.supplier_aliases.filter(
    (a) =>
      isConfirmedMemoryConfidence(a.confidence) &&
      a.normalized_alias.length >= 2 &&
      ((rKey && a.normalized_alias === rKey) || cKey.includes(a.normalized_alias)),
  );
  const uniqueSupIds = Array.from(new Set(aliasHits.map((h) => h.supplier_id)));
  if (uniqueSupIds.length === 1) {
    const sup = memory.suppliers.find((s) => s.id === uniqueSupIds[0]);
    if (sup) {
      return {
        supplierId: sup.id,
        supplierName: sup.name,
        candidates: [{ id: sup.id, name: sup.name }],
        status: 'confirmed',
        usedMemoryTermId: aliasHits[0].id,
      };
    }
  } else if (uniqueSupIds.length > 1) {
    return {
      supplierId: null,
      supplierName: rawName,
      candidates: uniqueSupIds
        .map((id) => memory.suppliers.find((s) => s.id === id))
        .filter(Boolean)
        .map((s) => ({ id: s!.id, name: s!.name })),
      status: 'needs_review',
    };
  }

  // Exact match on saved store suppliers
  const directHits = memory.suppliers.filter(
    (s) => s.normalized_name.length >= 2 && ((rKey && s.normalized_name === rKey) || cKey.includes(s.normalized_name)),
  );
  if (directHits.length === 1) {
    return {
      supplierId: directHits[0].id,
      supplierName: directHits[0].name,
      candidates: [{ id: directHits[0].id, name: directHits[0].name }],
      status: 'confirmed',
    };
  }
  if (directHits.length > 1) {
    return {
      supplierId: null,
      supplierName: rawName,
      candidates: directHits.map((s) => ({ id: s.id, name: s.name })),
      status: 'needs_review',
    };
  }

  return { supplierId: null, supplierName: rawName, candidates: [], status: rawName ? 'likely' : 'unknown' };
}

function matchProductWithMemory(
  normClause: string,
  unitToken: string | null,
  products: Product[],
  storeId: number,
  memory?: VoiceStoreMemory,
): {
  matched: Product | null;
  rawName: string;
  candidates: VoiceMatchCandidate[];
  status: 'confirmed' | 'needs_review' | 'unknown';
  usedMemoryTermId?: string;
} {
  const storeProducts = products.filter((p) => p.store_id === storeId && p.is_active === 1);
  const clauseLow = normalizeArabicText(normClause, true).toLowerCase();
  const clauseMemKey = normalizeMemoryKey(normClause);

  // Extract raw product noun right after the unit token (e.g. "كراتين الزيت الأزرق" -> "الزيت الأزرق")
  let rawName = '';
  if (unitToken) {
    const words = clauseLow.split(/\s+/).filter(Boolean);
    const uIdx = words.findIndex((w) => w === unitToken || w.replace(/^ال/, '') === unitToken);
    if (uIdx >= 0 && words[uIdx + 1]) {
      const nextWords = words.slice(uIdx + 1, uIdx + 3).filter((w) =>
        !NAME_STOPWORDS.has(w) &&
        !isNumberToken(w) &&
        !w.startsWith('ب') &&
        !(w.replace(/^ال/, '') in LEXICON_UNIT_LOOKUP),
      );
      rawName = nextWords.join(' ').trim();
    }
  }

  // PRIORITY 1: Store-specific CONFIRMED product aliases (e.g. "الزيت الأزرق", "الشاهي الأحمر")
  if (memory && memory.product_aliases.length > 0) {
    const aliasMatches = memory.product_aliases.filter(
      (a) =>
        isConfirmedMemoryConfidence(a.confidence) &&
        a.normalized_alias.length >= 2 &&
        clauseMemKey.includes(a.normalized_alias),
    );
    // Longest alias wins if nested, e.g. "الزيت الأزرق الكبير" beats "الزيت"
    aliasMatches.sort((a, b) => b.normalized_alias.length - a.normalized_alias.length);
    if (aliasMatches.length > 0) {
      const topLen = aliasMatches[0].normalized_alias.length;
      const tied = aliasMatches.filter((a) => a.normalized_alias.length === topLen);
      const uniqueProdIds = Array.from(new Set(tied.map((a) => a.product_id)));
      if (uniqueProdIds.length === 1) {
        const prod = storeProducts.find((p) => p.id === uniqueProdIds[0]);
        if (prod) {
          return {
            matched: prod,
            rawName: aliasMatches[0].alias,
            candidates: [{ id: prod.id, name: prod.name, extra: `${prod.sale_price}` }],
            status: 'confirmed',
            usedMemoryTermId: aliasMatches[0].id,
          };
        }
      } else {
        const multi = uniqueProdIds
          .map((id) => storeProducts.find((p) => p.id === id))
          .filter((p): p is Product => Boolean(p));
        if (multi.length > 1) {
          return {
            matched: null,
            rawName: aliasMatches[0].alias,
            candidates: multi.map((p) => ({ id: p.id, name: p.name, extra: `${p.sale_price} · متاح ${p.quantity}` })),
            status: 'needs_review',
          };
        }
      }
    }

    // Check UNCONFIRMED (`new`/`suggested`) aliases -> NEVER auto-select, show as candidates for review!
    const unconfirmedMatches = memory.product_aliases.filter(
      (a) =>
        (a.confidence === 'new' || a.confidence === 'suggested') &&
        a.normalized_alias.length >= 2 &&
        clauseMemKey.includes(a.normalized_alias),
    );
    if (unconfirmedMatches.length > 0) {
      const cands = Array.from(new Set(unconfirmedMatches.map((a) => a.product_id)))
        .map((id) => storeProducts.find((p) => p.id === id))
        .filter((p): p is Product => Boolean(p));
      if (cands.length > 0) {
        return {
          matched: null,
          rawName: unconfirmedMatches[0].alias,
          candidates: cands.map((p) => ({ id: p.id, name: p.name, extra: 'تفسير غير مؤكد بعد' })),
          status: 'needs_review',
        };
      }
    }
  }

  // PRIORITY 2: Exact & Token matching against store products + Yemeni brand variants!
  const brandHits = findBrandMatchesInText(clauseLow);
  const clauseTokens = new Set(
    clauseLow.split(/\s+/).map(normalizeArabicToken).filter((t) => t.length >= 2),
  );
  // Add canonical brand names/variants into search tokens (e.g. "ببسي" -> also checks "بيبسي")
  for (const brand of brandHits) {
    clauseTokens.add(normalizeArabicToken(brand.canonical));
    for (const v of brand.variants) clauseTokens.add(normalizeArabicToken(v));
  }

  const matches: Array<{ product: Product; score: number }> = [];
  for (const prod of storeProducts) {
    const pNorm = normalizeArabicText(prod.name, true).toLowerCase();
    if (!pNorm) continue;
    if (clauseLow.includes(pNorm)) {
      matches.push({ product: prod, score: 100 + pNorm.length });
      continue;
    }
    const pTokens = pNorm
      .split(/\s+/)
      .map(normalizeArabicToken)
      .filter((t) => t.length >= 2);
    if (pTokens.length > 0) {
      const hitCount = pTokens.filter((t) => clauseTokens.has(t)).length;
      if (hitCount > 0) {
        const ratio = hitCount / pTokens.length;
        // Brand-only match across multiple sizes (e.g. "تايد كبير" vs "تايد صغير") gets lower score so it never auto-picks!
        const isBrandOnly = brandHits.length > 0 && pTokens.length > 1 && hitCount === 1;
        if (isBrandOnly || ratio >= 0.5 || (pTokens.length === 1 && hitCount === 1)) {
          matches.push({
            product: prod,
            score: isBrandOnly ? 55 : Math.round(ratio * 80) + hitCount * 5,
          });
        }
      }
    }
  }

  matches.sort((a, b) => b.score - a.score);

  if (matches.length === 1 && matches[0].score >= 80) {
    return {
      matched: matches[0].product,
      rawName: rawName || matches[0].product.name,
      candidates: [{ id: matches[0].product.id, name: matches[0].product.name, extra: `${matches[0].product.sale_price}` }],
      status: 'confirmed',
    };
  }
  if (matches.length >= 1) {
    if (matches.length > 1 && matches[0].score >= 100 && matches[1].score < 100) {
      return {
        matched: matches[0].product,
        rawName: rawName || matches[0].product.name,
        candidates: [{ id: matches[0].product.id, name: matches[0].product.name, extra: `${matches[0].product.sale_price}` }],
        status: 'confirmed',
      };
    }
    return {
      matched: null,
      rawName: rawName || (brandHits[0]?.canonical ?? matches[0].product.name),
      candidates: matches.slice(0, 6).map((m) => ({
        id: m.product.id,
        name: m.product.name,
        extra: `${m.product.sale_price} · متاح ${m.product.quantity}`,
      })),
      status: 'needs_review',
    };
  }

  return { matched: null, rawName, candidates: [], status: 'unknown' };
}

/** Extracts discount amount if present (e.g. "خصمت له 200", "خصم خمسمائة"). */
function extractDiscountAmount(normClause: string): number {
  const m = normClause.match(/(?:خصم(?:ت(?:\s+له)?)?|نزلنا(?:\s+له)?)\s+([^،,;]+)/);
  if (!m?.[1]) return 0;
  const nums = extractNumberPhrases(m[1]);
  return nums.length > 0 ? nums[0].value : 0;
}

/** Extracts unit price vs quantity vs total vs paid vs remaining cleanly from a sale/purchase clause. */
function extractLineNumbers(normClause: string, unitMatch: UnitMatch | null): {
  quantity: number | null;
  unitPrice: number | null;
  explicitPaid: number | null;
  explicitRemaining: number | null;
  explicitTotal: number | null;
  discount: number;
  qtyConf: 'confirmed' | 'needs_review' | 'unknown';
  priceConf: 'confirmed' | 'needs_review' | 'unknown';
  ambiguousPriceType: boolean;
} {
  const collapsed = collapseArabicNumberCompounds(normalizeArabicText(normClause, false).toLowerCase());
  const discount = extractDiscountAmount(collapsed);

  let unitPrice: number | null = null;
  let priceConf: 'confirmed' | 'needs_review' | 'unknown' = 'unknown';
  let ambiguousPriceType = false;

  // Explicit per-unit price markers ("الكرتون بألفين وأربعمائة" / "بألف للكيس" / "بسعر 500")
  const explicitPerUnit =
    collapsed.match(/(?:الكرتون|الكيس|الحبه|العلبه|الكيلو|القطعه|الدبه|الباكت|الباكيت|الشده|الربطه|الجونيه|الواحد|بسعر|سعره|سعرها|تكلفه\s+الكرتون|تكلفه\s+الحبه)\s+(?:ب\s*)?([^،,;]+?)(?:\s+ريال|\s+نقد|\s+كاش|\s+اجل|\s+علي|\s+للكيس|\s+للكرتون|\s+للحبه|\s+للكيلو|\s+تحويل|\s+شبكه|\s+خصم|\s+وباقي|\s+باقي|$)/) ||
    collapsed.match(/\sب\s*([^،,;]+?)\s+(?:ريال\s+)?(?:للكيس|للكرتون|للحبه|للكيلو|للعلبه|للقطعه|للباكت|للشده|للربطه|للواحد)/);

  if (explicitPerUnit?.[1]) {
    const n = parseArabicNumberPhrase(explicitPerUnit[1]);
    if (n !== null && n > 0) {
      unitPrice = n;
      priceConf = 'confirmed';
    }
  }

  // Remaining amount ("وباقي له خمسة آلاف" / "باقي للتاجر 5000")
  let explicitRemaining: number | null = null;
  const remMatch = collapsed.match(/(?:وباقي|باقي)\s+(?:له|عليه|للتاجر|للمورد|المبلغ)\s+([^،,;]+?)(?:\s+ريال|\s+نقد|\s+كاش|\s+تحويل|\s+شبكه|$)/);
  if (remMatch?.[1]) {
    const n = parseArabicNumberPhrase(remMatch[1]);
    if (n !== null && n >= 0) explicitRemaining = n;
  }

  // Quantity: dual unit or number immediately before unit
  let quantity: number | null = unitMatch?.impliedQty ?? null;
  let qtyConf: 'confirmed' | 'needs_review' | 'unknown' = unitMatch?.impliedQty ? 'confirmed' : 'unknown';

  if (unitMatch && quantity === null) {
    const words = collapsed.split(/\s+/).filter(Boolean);
    const uIdx = words.findIndex((w) => {
      const clean = w.replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '');
      return clean === unitMatch.rawToken || clean.replace(/^ال/, '') === unitMatch.rawToken;
    });
    if (uIdx > 0) {
      const beforeWords: string[] = [];
      for (let k = uIdx - 1; k >= Math.max(0, uIdx - 4); k -= 1) {
        const w = words[k].replace(/^[,.;:،؛()]+|[,.;:،؛()]+$/g, '');
        if (w === 'و' || isNumberToken(w) || (w.startsWith('و') && isNumberToken(w.slice(1)))) {
          beforeWords.unshift(w);
        } else {
          break;
        }
      }
      if (beforeWords.length > 0) {
        const parsedQty = parseArabicNumberPhrase(beforeWords.join(' '));
        if (parsedQty !== null && parsedQty > 0) {
          quantity = parsedQty;
          qtyConf = 'confirmed';
        }
      }
    }
    if (quantity === null) {
      const rawU = unitMatch.rawToken.replace(/^ال/, '');
      if (!unitMatch.rawToken.startsWith('ال') && !unitMatch.isPlural) {
        quantity = 1;
        qtyConf = 'needs_review';
      }
    }
  }

  // Check ambiguous "ب<amount>" phrase WITHOUT explicit per-unit marker!
  // Example: "أخذ ثلاثة كراتين بثلاثة آلاف" or "أخذ محمد خمسة بثلاثة آلاف"
  let explicitTotal: number | null = null;
  if (unitPrice === null) {
    const bareBiMatch = collapsed.match(/\sب\s*([^،,;]+?)(?:\s+ريال|\s+وباقي|\s+باقي|\s+نقد|\s+كاش|\s+اجل|\s+علي|\s+تحويل|\s+شبكه|$)/);
    if (bareBiMatch?.[1]) {
      const n = parseArabicNumberPhrase(bareBiMatch[1]);
      if (n !== null && n > 0) {
        if (quantity !== null && quantity > 1 && unitMatch) {
          // Ambiguous: "ثلاثة كراتين بثلاثة آلاف" -> could be 3000 total OR 3000 per carton!
          explicitTotal = n;
          priceConf = 'needs_review';
          ambiguousPriceType = true;
        } else if (!unitMatch) {
          // Even more ambiguous: "أخذ محمد خمسة بثلاثة آلاف" -> missing unit AND total vs unit price!
          explicitTotal = n;
          priceConf = 'needs_review';
          ambiguousPriceType = true;
        } else {
          unitPrice = n;
          priceConf = 'confirmed';
        }
      }
    }
  }

  // Explicit paid amount ("دفع 1000", "مدفوع 500")
  let explicitPaid: number | null = null;
  const paidMatch = collapsed.match(/(?:دفع|مدفوع|مقدم|سلمني)\s+([^،,;]+?)(?:\s+ريال|\s+والباقي|\s+وباقي|$)/);
  if (paidMatch?.[1]) {
    const n = parseArabicNumberPhrase(paidMatch[1]);
    if (n !== null && n >= 0) explicitPaid = n;
  }

  // Derive paid = total - remaining for purchases like "اشتريت من التاجر بعشرة آلاف وباقي له خمسة آلاف"
  if (explicitTotal !== null && explicitRemaining !== null && explicitPaid === null) {
    explicitPaid = Math.max(0, roundMoney(explicitTotal - explicitRemaining));
  }

  // Fallback for single number when no unit price or total was resolved
  const allNums = extractNumberPhrases(collapsed);
  if (quantity === null && explicitTotal === null && unitPrice === null && allNums.length === 1) {
    explicitTotal = allNums[0].value;
    priceConf = 'needs_review';
  } else if (unitPrice === null && explicitTotal === null && allNums.length >= 2) {
    const candidatePrice = allNums.find((n) => n.value !== quantity && n.value !== discount && n.value !== explicitRemaining);
    if (candidatePrice) {
      unitPrice = candidatePrice.value;
      priceConf = 'needs_review';
    }
  }

  return {
    quantity,
    unitPrice,
    explicitPaid,
    explicitRemaining,
    explicitTotal,
    discount,
    qtyConf,
    priceConf,
    ambiguousPriceType,
  };
}

export interface ExtractDraftsOptions {
  storeId: number;
  recordingId: string;
  transcript: string;
  products: Product[];
  customers: Customer[];
  date?: string; // YYYY-MM-DD
  allowNegativeStock?: boolean;
  existingDrafts?: VoiceDraft[];
  extractMultiple?: boolean;
  /** Optional store-isolated learning memory (MUST match storeId!). */
  storeMemory?: VoiceStoreMemory;
  /** Optional dialect region hint (hint only — never overrides store data or confirmed memory!). */
  regionHint?: YemeniRegion | null;
}

/**
 * Pure offline extraction of structured, validated VoiceDraft records from a Yemeni Arabic transcript.
 * Preserves existing approved drafts on re-analysis so financial history is NEVER duplicated!
 */
export function extractVoiceDraftsFromTranscript(options: ExtractDraftsOptions): VoiceDraft[] {
  const {
    storeId,
    recordingId,
    transcript,
    products,
    customers,
    date = new Date().toISOString().slice(0, 10),
    allowNegativeStock = false,
    existingDrafts = [],
    extractMultiple = true,
  } = options;

  // Strict store isolation guard: NEVER read memory belonging to another store!
  const memory = options.storeMemory && options.storeMemory.store_id === storeId
    ? options.storeMemory
    : undefined;

  const trimmed = (transcript || '').trim();
  if (!trimmed) return [];

  const segments = extractMultiple
    ? splitMultiOperationTranscript(trimmed)
    : [normalizeArabicText(trimmed, false)];

  const nowIso = new Date().toISOString();
  const approvedBySegment = new Map<number, VoiceDraft>();
  const editableBySegment = new Map<number, VoiceDraft>();

  for (const d of existingDrafts) {
    if (d.recording_id !== recordingId) continue;
    if (d.status === 'approved') approvedBySegment.set(d.segment_index, d);
    else if (d.status !== 'cancelled') editableBySegment.set(d.segment_index, d);
  }

  const results: VoiceDraft[] = [];

  segments.forEach((segment, idx) => {
    const alreadyApproved = approvedBySegment.get(idx);
    if (alreadyApproved) {
      results.push(alreadyApproved);
      return;
    }

    const normSeg = normalizeArabicText(segment, false).toLowerCase();
    const opRes = detectOperationType(normSeg, memory);
    const opType = opRes.type;
    const { method: payMethod, confident: payConfident } = detectPaymentMethod(normSeg, opType);
    const unitMatch = detectUnitInText(normSeg);
    const existing = editableBySegment.get(idx);
    const draftId = existing?.id || `vdraft_${recordingId}_${idx + 1}`;
    const revision = existing ? existing.revision + 1 : 1;

    const unresolvedFields: string[] = [];
    const unknownTermsDetected: string[] = [];
    const usedMemoryIds: string[] = [];
    if (opRes.usedMemoryTermId) usedMemoryIds.push(opRes.usedMemoryTermId);

    const rawCustomer = (opType === 'sale' || opType === 'debt' || opType === 'collection')
      ? extractRawCustomerName(normSeg)
      : '';
    const custMatch = matchCustomerWithMemory(rawCustomer, normSeg, customers, storeId, memory);
    if (custMatch.usedMemoryTermId) usedMemoryIds.push(custMatch.usedMemoryTermId);

    const fieldConfidence: VoiceFieldConfidenceMap = {
      operation_type: opRes.confident ? 'confirmed' : 'needs_review',
      payment_method: payConfident ? 'confirmed' : 'needs_review',
      date: 'confirmed',
    };

    let draft: VoiceDraft = {
      id: draftId,
      store_id: storeId,
      recording_id: recordingId,
      idempotency_key: buildVoiceIdempotencyKey(draftId),
      operation_type: opType,
      operation_subtype: opRes.subtype,
      source_snippet: segment,
      segment_index: idx,
      customer_id: custMatch.matched?.id ?? null,
      customer_name_raw: rawCustomer,
      customer_name_matched: custMatch.matched?.name ?? '',
      customer_candidates: custMatch.candidates,
      supplier_id: null,
      supplier_name: '',
      supplier_candidates: [],
      product_id: null,
      product_name_raw: '',
      product_name_matched: '',
      product_candidates: [],
      quantity: null,
      unit: unitMatch?.unit || '',
      original_unit: unitMatch?.unit || '',
      applied_conversion_factor: null,
      unit_price: null,
      cost_price: null,
      category: '',
      description: '',
      subtotal_amount: 0,
      discount_amount: 0,
      total_amount: 0,
      paid_amount: 0,
      remaining_amount: 0,
      payment_method: payMethod,
      date,
      notes: '',
      field_confidence: fieldConfidence,
      unresolved_fields: unresolvedFields,
      unknown_terms_detected: unknownTermsDetected,
      used_memory_term_ids: usedMemoryIds,
      validation_issues: [],
      status: 'new',
      approved_at: null,
      approved_record_type: null,
      approved_record_id: null,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
      revision,
    };

    if (opType === 'sale' || opType === 'purchase') {
      const prodMatch = matchProductWithMemory(normSeg, unitMatch?.rawToken ?? null, products, storeId, memory);
      if (prodMatch.usedMemoryTermId) usedMemoryIds.push(prodMatch.usedMemoryTermId);

      const nums = extractLineNumbers(normSeg, unitMatch);

      draft.product_id = prodMatch.matched?.id ?? null;
      draft.product_name_raw = prodMatch.rawName;
      draft.product_name_matched = prodMatch.matched?.name ?? '';
      draft.product_candidates = prodMatch.candidates;
      draft.quantity = nums.quantity;
      draft.discount_amount = nums.discount;
      draft.original_unit = unitMatch?.unit || '';
      draft.unit = unitMatch?.unit || prodMatch.matched?.unit_type || '';

      // Apply conversion factor ONLY when explicitly stored for THIS product in store memory or product record!
      // NEVER assume carton = 24 or any universal factor!
      if (draft.product_id && draft.original_unit) {
        const memFactor = getConfirmedUnitConversionFactor(memory, draft.product_id, draft.original_unit);
        const prodRecordFactor = (prodMatch.matched?.unit_type === draft.original_unit &&
          typeof prodMatch.matched?.base_units_per_sale_unit === 'number' &&
          prodMatch.matched.base_units_per_sale_unit > 0)
          ? prodMatch.matched.base_units_per_sale_unit
          : null;
        draft.applied_conversion_factor = memFactor ?? prodRecordFactor ?? null;
      }

      if (opType === 'sale') {
        draft.unit_price = nums.unitPrice;
        draft.cost_price = prodMatch.matched?.cost_price ?? null;
        if (!draft.operation_subtype) {
          if (payMethod === 'آجل' && nums.explicitPaid && nums.explicitPaid > 0) {
            draft.operation_subtype = 'partial_sale';
          } else if (payMethod === 'آجل') {
            draft.operation_subtype = 'credit_sale';
          } else {
            draft.operation_subtype = 'cash_sale';
          }
        }
      } else {
        draft.cost_price = nums.unitPrice;
        draft.unit_price = prodMatch.matched?.sale_price ?? null;
        const supMatchRaw = normSeg.match(/(?:من\s+المورد|من\s+التاجر|من\s+شركه|من)\s+([^\s]+(?:\s+[^\s]+)?)/);
        const rawSup = supMatchRaw?.[1]
          ? supMatchRaw[1].replace(/^(ب|ل)/, '').trim()
          : '';
        const cleanSup = (rawSup && !isNumberToken(rawSup) && !(rawSup in LEXICON_UNIT_LOOKUP) && !NAME_STOPWORDS.has(rawSup))
          ? rawSup
          : '';
        const supRes = matchSupplierWithMemory(cleanSup, normSeg, memory);
        draft.supplier_id = supRes.supplierId;
        draft.supplier_name = supRes.supplierName;
        draft.supplier_candidates = supRes.candidates;
        if (supRes.usedMemoryTermId) usedMemoryIds.push(supRes.usedMemoryTermId);
        if (supRes.status === 'confirmed' || supRes.status === 'likely') {
          draft.field_confidence.supplier = supRes.status === 'confirmed' ? 'confirmed' : 'likely';
        } else if (supRes.status === 'needs_review') {
          draft.field_confidence.supplier = 'needs_review';
          unresolvedFields.push('supplier');
        }
        if (cleanSup && !supRes.supplierId) unknownTermsDetected.push(cleanSup);
      }

      if (nums.explicitTotal !== null) {
        draft.total_amount = nums.explicitTotal;
      }
      if (nums.explicitPaid !== null) {
        draft.paid_amount = nums.explicitPaid;
        if (payMethod === 'نقداً' && nums.explicitRemaining !== null && nums.explicitRemaining > 0) {
          draft.payment_method = 'آجل';
          draft.field_confidence.payment_method = 'needs_review';
        } else if (payMethod === 'نقداً' && nums.explicitPaid > 0 && !payConfident) {
          draft.payment_method = 'آجل';
        }
      } else if (nums.explicitRemaining !== null && nums.explicitRemaining > 0 && payMethod === 'نقداً') {
        draft.payment_method = 'آجل';
      }
      // Spec Section 4: "اشتريت من التاجر بعشرة آلاف وباقي له خمسة آلاف"
      // Never assume how the paid part was settled unless cash/network/transfer was explicitly stated!
      if (
        opType === 'purchase' &&
        nums.explicitRemaining !== null &&
        nums.explicitRemaining > 0 &&
        !/(?:نقدا|نقد|كاش|شبكه|بطاقه|تحويل|حواله|بنكي|كريمي)/.test(normSeg)
      ) {
        draft.field_confidence.payment_method = 'needs_review';
      }

      // Flag ambiguous phrases instead of guessing! (Section 18)
      if (!unitMatch) {
        unresolvedFields.push('unit');
      }
      if (nums.ambiguousPriceType) {
        unresolvedFields.push('price_type');
      }
      if (prodMatch.status !== 'confirmed') {
        if (prodMatch.rawName) unknownTermsDetected.push(prodMatch.rawName);
      }
      if (opType === 'sale' && rawCustomer && !custMatch.matched && custMatch.status === 'unknown') {
        unknownTermsDetected.push(rawCustomer);
      }

      draft.field_confidence.product = prodMatch.status;
      draft.field_confidence.quantity = nums.qtyConf;
      draft.field_confidence.unit = unitMatch ? 'confirmed' : (prodMatch.matched ? 'likely' : 'unknown');
      draft.field_confidence.unit_price = nums.priceConf;
      draft.field_confidence.discount = 'confirmed';
      if (opType === 'sale') {
        draft.field_confidence.customer = custMatch.status;
      }
    } else if (opType === 'debt' || opType === 'collection') {
      const nums = extractNumberPhrases(normSeg);
      const amount = nums.length > 0 ? nums[0].value : 0;
      draft.total_amount = amount;
      draft.category = opType === 'debt' ? 'دين عميل' : 'تحصيل دين';
      draft.description = segment;
      draft.field_confidence.customer = custMatch.status;
      draft.field_confidence.unit_price = amount > 0 ? 'confirmed' : 'unknown';
      if (rawCustomer && !custMatch.matched && custMatch.status === 'unknown') {
        unknownTermsDetected.push(rawCustomer);
      }
    } else if (opType === 'expense' || opType === 'withdrawal') {
      const nums = extractNumberPhrases(normSeg);
      const amount = nums.length > 0 ? nums[0].value : 0;
      draft.total_amount = amount;
      draft.category = opType === 'withdrawal' ? 'سحوبات شخصية' : detectExpenseCategory(normSeg);
      draft.description = segment.replace(/^(?:دفعت|صرفت|سحبت)\s+/, '').trim() || segment;
      draft.field_confidence.category = opRes.confident ? 'likely' : 'needs_review';
      draft.field_confidence.unit_price = amount > 0 ? 'confirmed' : 'unknown';

      // Ambiguous "دفعت له ألفين" -> missing party & purpose!
      if (!opRes.confident && /(?:دفعت\s+له|دفعت)/.test(normSeg)) {
        unresolvedFields.push('party', 'purpose');
      }
      // Ambiguous "أخذ من الصندوق" / "خرج من الصندوق" / "سحب من الصندوق" without reason!
      if (opType === 'withdrawal' && /(?:من\s+الصندوق)/.test(normSeg) && !/(?:حق\s+البيت|شخصي|ايجار|كهرباء|نقل|بضاعه|للبيت)/.test(normSeg)) {
        unresolvedFields.push('reason');
      }
    } else {
      // Structured non-direct subtypes: supplier_payment, customer_return, supplier_return, cash_deposit, drawer_variance
      const nums = extractNumberPhrases(normSeg);
      const amount = nums.length > 0 ? nums[0].value : 0;
      draft.total_amount = amount;
      draft.description = segment;
      if (opRes.subtype === 'supplier_payment') {
        draft.category = 'سداد مورد';
        unresolvedFields.push('supplier_account_review');
        const supMatchRaw = normSeg.match(/(?:للتاجر|للمورد)\s+([^\s]+(?:\s+[^\s]+)?)/);
        if (supMatchRaw?.[1]) draft.supplier_name = supMatchRaw[1].trim();
      } else if (opRes.subtype === 'customer_return' || opRes.subtype === 'supplier_return') {
        draft.category = opRes.subtype === 'supplier_return' ? 'مرتجع لمورد' : 'مرتجع من عميل';
        unresolvedFields.push('product', 'quantity', 'original_sale_ref');
      } else if (opRes.subtype === 'cash_deposit') {
        draft.category = 'إيداع في الصندوق';
        unresolvedFields.push('deposit_source');
      } else if (opRes.subtype === 'drawer_variance') {
        draft.category = 'فرق الصندوق';
        unresolvedFields.push('variance_review');
      } else {
        draft.category = 'ملاحظة';
      }
    }

    // Deduplicate arrays
    draft.unresolved_fields = Array.from(new Set(unresolvedFields));
    draft.unknown_terms_detected = Array.from(new Set(unknownTermsDetected.filter((t) => t.trim().length >= 2)));
    draft.used_memory_term_ids = Array.from(new Set(usedMemoryIds));

    const totals = calculateVoiceDraftTotals(draft);
    draft = {
      ...draft,
      ...totals,
    };

    const validation = validateVoiceDraft(draft, {
      products,
      customers,
      allowNegativeStock,
    });
    draft = {
      ...draft,
      validation_issues: validation.issues,
      status: validation.computedStatus,
    };

    results.push(draft);
  });

  return results;
}

/**
 * Strict JSON schema validator for any future local LLM (llama.cpp GGUF) output.
 */
export interface RawLlmOperationCandidate {
  operation_type?: unknown;
  source_snippet?: unknown;
  customer_name?: unknown;
  supplier_name?: unknown;
  product_name?: unknown;
  quantity?: unknown;
  unit?: unknown;
  unit_price?: unknown;
  cost_price?: unknown;
  discount_amount?: unknown;
  total_amount?: unknown;
  paid_amount?: unknown;
  payment_method?: unknown;
  category?: unknown;
  description?: unknown;
  notes?: unknown;
}

const VALID_OPS = new Set<VoiceOperationType>([
  'sale', 'purchase', 'debt', 'collection', 'expense', 'withdrawal', 'note',
]);
const VALID_METHODS = new Set<PaymentMethod>([
  'نقداً', 'شبكة', 'تحويل بنكي', 'آجل', 'دفع مختلط',
]);

export function validateStructuredLlmPayload(
  raw: unknown,
): { valid: boolean; items: RawLlmOperationCandidate[]; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, items: [], error: 'تنسيق مخرجات النموذج اللغوي غير صالح (متوقع كائن JSON).' };
  }
  const obj = raw as Record<string, unknown>;
  const list = obj.operations;
  if (!Array.isArray(list)) {
    return { valid: false, items: [], error: 'مخرجات النموذج لا تحتوي على قائمة operations.' };
  }
  const clean: RawLlmOperationCandidate[] = [];
  let rejectedCount = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      rejectedCount++;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const op = typeof rec.operation_type === 'string' && VALID_OPS.has(rec.operation_type as VoiceOperationType)
      ? rec.operation_type
      : null;
    if (!op) {
      rejectedCount++;
      continue;
    }
    const hasBadNum = ['quantity', 'unit_price', 'cost_price', 'discount_amount', 'total_amount', 'paid_amount']
      .some((k) => typeof rec[k] === 'number' && (!Number.isFinite(rec[k] as number) || (rec[k] as number) < 0));
    if (hasBadNum) {
      rejectedCount++;
      continue;
    }
    const safeNum = (v: unknown): number | null => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
      return roundMoney(v);
    };
    const safeStr = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 300) : '');
    const pay = typeof rec.payment_method === 'string' && VALID_METHODS.has(rec.payment_method as PaymentMethod)
      ? rec.payment_method
      : null;
    clean.push({
      operation_type: op,
      source_snippet: safeStr(rec.source_snippet),
      customer_name: safeStr(rec.customer_name),
      supplier_name: safeStr(rec.supplier_name),
      product_name: safeStr(rec.product_name),
      quantity: safeNum(rec.quantity),
      unit: safeStr(rec.unit),
      unit_price: safeNum(rec.unit_price),
      cost_price: safeNum(rec.cost_price),
      discount_amount: safeNum(rec.discount_amount),
      total_amount: safeNum(rec.total_amount),
      paid_amount: safeNum(rec.paid_amount),
      payment_method: pay,
      category: safeStr(rec.category),
      description: safeStr(rec.description),
      notes: safeStr(rec.notes),
    });
  }
  if (rejectedCount > 0) {
    return { valid: false, items: clean, error: `تم رفض ${rejectedCount} عملية غير مطابقة للمخطط الآمن.` };
  }
  return { valid: true, items: clean };
}
