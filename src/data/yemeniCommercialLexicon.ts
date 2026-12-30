/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Expandable Yemeni Commercial Knowledge Lexicon (قاموس المعرفة التجارية اليمنية).
 *
 * Priority hierarchy enforced by parser:
 * 1. Actual store database records (products / customers).
 * 2. User-confirmed store-specific memory terms (voiceStoreMemory).
 * 3. Sentence context (verb + party + unit + amount).
 * 4. This Yemeni commercial lexicon (with optional region hint only).
 * 5. General Arabic rules.
 *
 * IMPORTANT: Never assumes a word has one universal meaning across Yemen, and
 * NEVER hardcodes carton = 24 or any fixed conversion factor.
 */

export type YemeniRegion =
  | 'sanaa'
  | 'aden'
  | 'taiz'
  | 'ibb'
  | 'abyan'
  | 'hadramout'
  | 'hodeidah'
  | 'marib';

export const YEMENI_REGION_LABELS_AR: Record<YemeniRegion, string> = {
  sanaa: 'صنعاء',
  aden: 'عدن',
  taiz: 'تعز',
  ibb: 'إب',
  abyan: 'أبين',
  hadramout: 'حضرموت',
  hodeidah: 'الحديدة',
  marib: 'مأرب',
};

export interface YemeniLexiconTerm {
  term: string;
  normalized: string;
  group:
    | 'sale'
    | 'purchase'
    | 'debt_collection'
    | 'expense'
    | 'withdrawal'
    | 'deposit'
    | 'drawer_variance'
    | 'return'
    | 'discount'
    | 'payment_method';
  hint?: string;
  regions?: YemeniRegion[];
  /** True when the phrase alone is ambiguous and must be resolved via context or user confirmation. */
  contextDependent?: boolean;
}

export interface YemeniUnitSpec {
  canonical: string;
  variants: string[];
  duals: string[];
  plurals: string[];
  kind: 'count' | 'pack' | 'weight' | 'volume' | 'length';
  /** True when conversion to base units MUST come from product data / confirmed store memory (never guessed). */
  requiresProductFactor: boolean;
}

export interface YemeniBrandSpec {
  canonical: string;
  category: string;
  variants: string[];
}

export interface YemeniProductCategorySpec {
  id: string;
  label_ar: string;
  keywords: string[];
}

/** Normalized sales phrases (Section 3 of spec). */
export const SALES_PHRASES: YemeniLexiconTerm[] = [
  { term: 'بعت', normalized: 'بعت', group: 'sale' },
  { term: 'بعنا', normalized: 'بعنا', group: 'sale' },
  { term: 'باع له', normalized: 'باع له', group: 'sale' },
  { term: 'شل', normalized: 'شل', group: 'sale', contextDependent: true, regions: ['taiz', 'ibb', 'aden', 'abyan'] },
  { term: 'أخذ', normalized: 'اخذ', group: 'sale', contextDependent: true, hint: 'قد تعني بيعاً آجلاً للعميل أو شراءً حسب السياق' },
  { term: 'أخذ منه', normalized: 'اخذ منه', group: 'purchase', contextDependent: true, hint: 'غالباً شراء أو أخذ بضاعة من مورد' },
  { term: 'أعطيته', normalized: 'اعطيته', group: 'sale', contextDependent: true },
  { term: 'صرفت له', normalized: 'صرفت له', group: 'sale', contextDependent: true },
  { term: 'طلّعت له', normalized: 'طلعت له', group: 'sale' },
  { term: 'خرجت له بضاعة', normalized: 'خرجت له بضاعه', group: 'sale' },
  { term: 'سجل له', normalized: 'سجل له', group: 'sale', contextDependent: true },
  { term: 'حطيت عليه', normalized: 'حطيت عليه', group: 'sale', contextDependent: true },
  { term: 'أضفت له في الحساب', normalized: 'اضفت له في الحساب', group: 'sale' },
  { term: 'حسابه', normalized: 'حسابه', group: 'debt_collection', contextDependent: true },
  { term: 'حساب الزبون', normalized: 'حساب الزبون', group: 'debt_collection' },
  { term: 'آجل', normalized: 'اجل', group: 'payment_method' },
  { term: 'بالدين', normalized: 'بالدين', group: 'payment_method' },
  { term: 'على الحساب', normalized: 'علي الحساب', group: 'payment_method' },
  { term: 'نقد', normalized: 'نقد', group: 'payment_method' },
  { term: 'كاش', normalized: 'كاش', group: 'payment_method' },
  { term: 'نقداً', normalized: 'نقدا', group: 'payment_method' },
  { term: 'شبكة', normalized: 'شبكه', group: 'payment_method' },
  { term: 'تحويل', normalized: 'تحويل', group: 'payment_method' },
  { term: 'حوالة', normalized: 'حواله', group: 'payment_method' },
  { term: 'دفع كامل', normalized: 'دفع كامل', group: 'debt_collection' },
  { term: 'دفع جزءاً', normalized: 'دفع جزءا', group: 'debt_collection' },
  { term: 'دفع من حسابه', normalized: 'دفع من حسابه', group: 'debt_collection' },
  { term: 'باقي عليه', normalized: 'باقي عليه', group: 'debt_collection' },
  { term: 'له عندي', normalized: 'له عندي', group: 'debt_collection' },
  { term: 'صفّى حسابه', normalized: 'صفي حسابه', group: 'debt_collection' },
  { term: 'سدّد', normalized: 'سدد', group: 'debt_collection' },
  { term: 'كمّل الحساب', normalized: 'كمل الحساب', group: 'debt_collection' },
  { term: 'خصمت له', normalized: 'خصمت له', group: 'discount' },
  { term: 'رجّع البضاعة', normalized: 'رجع البضاعه', group: 'return', contextDependent: true },
  { term: 'رجع لي البضاعة', normalized: 'رجع لي البضاعه', group: 'return', contextDependent: true },
  { term: 'استبدل البضاعة', normalized: 'استبدل البضاعه', group: 'return', contextDependent: true },
  { term: 'أخذ بضاعة ورجع بعضها', normalized: 'اخذ بضاعه ورجع بعضها', group: 'return', contextDependent: true },
];

/** Normalized purchase & supply phrases (Section 4 of spec). */
export const PURCHASE_PHRASES: YemeniLexiconTerm[] = [
  { term: 'اشتريت', normalized: 'اشتريت', group: 'purchase' },
  { term: 'شريت', normalized: 'شريت', group: 'purchase' },
  { term: 'اشترينا', normalized: 'اشترينا', group: 'purchase' },
  { term: 'جبت بضاعة', normalized: 'جبت بضاعه', group: 'purchase' },
  { term: 'جبت من', normalized: 'جبت من', group: 'purchase' },
  { term: 'وردت', normalized: 'وردت', group: 'purchase' },
  { term: 'توريد', normalized: 'توريد', group: 'purchase' },
  { term: 'حمولة', normalized: 'حموله', group: 'purchase' },
  { term: 'شحنة', normalized: 'شحنه', group: 'purchase' },
  { term: 'وصلت البضاعة', normalized: 'وصلت البضاعه', group: 'purchase' },
  { term: 'نزلت البضاعة', normalized: 'نزلت البضاعه', group: 'purchase' },
  { term: 'من التاجر', normalized: 'من التاجر', group: 'purchase' },
  { term: 'من المورد', normalized: 'من المورد', group: 'purchase' },
  { term: 'من الجملة', normalized: 'من الجمله', group: 'purchase' },
  { term: 'بالجملة', normalized: 'بالجمله', group: 'purchase' },
  { term: 'قطاعي', normalized: 'قطاعي', group: 'sale' },
  { term: 'شراء نقدي', normalized: 'شراء نقدي', group: 'purchase' },
  { term: 'شراء آجل', normalized: 'شراء اجل', group: 'purchase' },
  { term: 'حساب التاجر', normalized: 'حساب التاجر', group: 'debt_collection' },
  { term: 'باقي للتاجر', normalized: 'باقي للتاجر', group: 'purchase' },
  { term: 'سددت للتاجر', normalized: 'سددت للتاجر', group: 'debt_collection', hint: 'سداد مورد وليس شراء بضاعة جديد' },
  { term: 'دفعت للمورد', normalized: 'دفعت للمورد', group: 'debt_collection', hint: 'سداد مورد وليس شراء بضاعة جديد' },
  { term: 'فاتورة المشتريات', normalized: 'فاتوره المشتريات', group: 'purchase' },
  { term: 'سعر التكلفة', normalized: 'سعر التكلفه', group: 'purchase' },
  { term: 'تكلفة الكرتون', normalized: 'تكلفه الكرتون', group: 'purchase' },
  { term: 'تكلفة الحبة', normalized: 'تكلفه الحبه', group: 'purchase' },
  { term: 'ربح البضاعة', normalized: 'ربح البضاعه', group: 'purchase' },
  { term: 'خصم المورد', normalized: 'خصم المورد', group: 'discount' },
  { term: 'بضاعة مجانية', normalized: 'بضاعه مجانيه', group: 'purchase', contextDependent: true },
  { term: 'بضاعة تالفة', normalized: 'بضاعه تالفه', group: 'return', contextDependent: true },
  { term: 'بضاعة ناقصة', normalized: 'بضاعه ناقصه', group: 'return', contextDependent: true },
  { term: 'مرتجع للمورد', normalized: 'مرتجع للمورد', group: 'return' },
];

/** Debt, collection, settlement phrases (Section 5 of spec). */
export const DEBT_COLLECTION_PHRASES: YemeniLexiconTerm[] = [
  { term: 'عليه', normalized: 'عليه', group: 'debt_collection', contextDependent: true },
  { term: 'له', normalized: 'له', group: 'debt_collection', contextDependent: true },
  { term: 'باقي عليه', normalized: 'باقي عليه', group: 'debt_collection' },
  { term: 'باقي له', normalized: 'باقي له', group: 'debt_collection' },
  { term: 'سدد', normalized: 'سدد', group: 'debt_collection' },
  { term: 'دفع من الحساب', normalized: 'دفع من الحساب', group: 'debt_collection' },
  { term: 'صفى حسابه', normalized: 'صفي حسابه', group: 'debt_collection' },
  { term: 'خالص', normalized: 'خالص', group: 'debt_collection' },
  { term: 'تصفية', normalized: 'تصفيه', group: 'debt_collection' },
  { term: 'حساب قديم', normalized: 'حساب قديم', group: 'debt_collection' },
  { term: 'دين جديد', normalized: 'دين جديد', group: 'debt_collection' },
  { term: 'زاد حسابه', normalized: 'زاد حسابه', group: 'debt_collection' },
  { term: 'نقص حسابه', normalized: 'نقص حسابه', group: 'debt_collection' },
  { term: 'سحب من حسابه', normalized: 'سحب من حسابه', group: 'debt_collection' },
  { term: 'رجع له', normalized: 'رجع له', group: 'return', contextDependent: true },
  { term: 'دفع جزء', normalized: 'دفع جزء', group: 'debt_collection' },
  { term: 'كمل المبلغ', normalized: 'كمل المبلغ', group: 'debt_collection' },
  { term: 'حسابه السابق', normalized: 'حسابه السابق', group: 'debt_collection' },
  { term: 'عليه من قبل', normalized: 'عليه من قبل', group: 'debt_collection' },
  { term: 'سدد الدين', normalized: 'سدد الدين', group: 'debt_collection' },
  { term: 'استلمت منه', normalized: 'استلمت منه', group: 'debt_collection' },
  { term: 'أخذت منه المبلغ', normalized: 'اخذت منه المبلغ', group: 'debt_collection' },
  { term: 'قبضت منه', normalized: 'قبضت منه', group: 'debt_collection' },
  { term: 'أعطيته باقي حسابه', normalized: 'اعطيته باقي حسابه', group: 'debt_collection' },
];

/** Expenses, personal withdrawals, deposits, drawer variance (Section 6 of spec). */
export const EXPENSE_WITHDRAWAL_DEPOSIT_PHRASES: YemeniLexiconTerm[] = [
  { term: 'صرفت', normalized: 'صرفت', group: 'expense' },
  { term: 'دفعت', normalized: 'دفعت', group: 'expense', contextDependent: true, hint: 'يجب تمييزها بين مصروف وسداد مورد ودين' },
  { term: 'سحبت', normalized: 'سحبت', group: 'withdrawal', contextDependent: true },
  { term: 'مصروف', normalized: 'مصروف', group: 'expense' },
  { term: 'أجرة', normalized: 'اجره', group: 'expense' },
  { term: 'نقل', normalized: 'نقل', group: 'expense' },
  { term: 'ديزل', normalized: 'ديزل', group: 'expense' },
  { term: 'بترول', normalized: 'بترول', group: 'expense' },
  { term: 'بنزين', normalized: 'بنزين', group: 'expense' },
  { term: 'كهرباء', normalized: 'كهرباء', group: 'expense' },
  { term: 'إيجار', normalized: 'ايجار', group: 'expense' },
  { term: 'عمال', normalized: 'عمال', group: 'expense' },
  { term: 'راتب', normalized: 'راتب', group: 'expense' },
  { term: 'حق البيت', normalized: 'حق البيت', group: 'withdrawal' },
  { term: 'مصروف شخصي', normalized: 'مصروف شخصي', group: 'withdrawal' },
  { term: 'مشتريات شخصية', normalized: 'مشتريات شخصيه', group: 'withdrawal' },
  { term: 'مصروف المحل', normalized: 'مصروف المحل', group: 'expense' },
  { term: 'تصليح', normalized: 'تصليح', group: 'expense' },
  { term: 'صيانة', normalized: 'صيانه', group: 'expense' },
  { term: 'سحب من الصندوق', normalized: 'سحب من الصندوق', group: 'withdrawal', contextDependent: true, hint: 'يجب تحديد سبب السحب' },
  { term: 'دخل الصندوق', normalized: 'دخل الصندوق', group: 'deposit' },
  { term: 'خرج من الصندوق', normalized: 'خرج من الصندوق', group: 'withdrawal', contextDependent: true, hint: 'لا يُعد مصروفاً تشغيلياً دون تحديد السبب' },
  { term: 'أودعت', normalized: 'اودعت', group: 'deposit' },
  { term: 'إيداع', normalized: 'ايداع', group: 'deposit' },
  { term: 'عجز الصندوق', normalized: 'عجز الصندوق', group: 'drawer_variance' },
  { term: 'زيادة الصندوق', normalized: 'زياده الصندوق', group: 'drawer_variance' },
  { term: 'باقي الصندوق', normalized: 'باقي الصندوق', group: 'drawer_variance' },
];

/** Yemeni Grocery Product Categories (Section 7 of spec). */
export const YEMENI_PRODUCT_CATEGORIES: YemeniProductCategorySpec[] = [
  {
    id: 'staples',
    label_ar: 'المواد الغذائية الأساسية',
    keywords: [
      'ارز', 'رز', 'بر', 'دقيق', 'طحين', 'سكر', 'ملح', 'زيت', 'سمن', 'عسل',
      'حليب', 'حليب بودره', 'شاي', 'شاهي', 'قهوه', 'عدس', 'فاصوليا', 'مكرونه',
      'شعيريه', 'معكرونه', 'صلصه', 'طماطم معلبه', 'تونه', 'فول', 'جبن', 'زبادي',
      'لبن', 'تمر', 'بسكويت',
    ],
  },
  {
    id: 'beverages',
    label_ar: 'المشروبات',
    keywords: [
      'ماء', 'مياه', 'ماء معدني', 'عصير', 'مشروب غازي', 'بيبسي', 'سفن', 'سفن اب',
      'ميرندا', 'كوكاكولا', 'شاني', 'مشروبات طاقه', 'مشروبات شعير', 'عصير علب',
      'عصير اكياس', 'عصير مركز',
    ],
  },
  {
    id: 'snacks',
    label_ar: 'الحلويات والسناكات',
    keywords: [
      'شوكولاته', 'بسكويت', 'كيك', 'ويفر', 'شيبس', 'بطاطس', 'لبان', 'علك',
      'حلاوه', 'مصاص', 'حلوي', 'سكاكر', 'مكسرات', 'فشار', 'مقرمشات',
    ],
  },
  {
    id: 'detergents',
    label_ar: 'المنظفات',
    keywords: [
      'صابون', 'مسحوق غسيل', 'تايد', 'اريال', 'برسيل', 'كلوركس', 'مبيض', 'مطهر',
      'ديتول', 'شامبو', 'سائل صحون', 'فيري', 'منظف ارضيات', 'معطر', 'مناديل',
      'اسفنج', 'ليفه',
    ],
  },
  {
    id: 'personal_care',
    label_ar: 'العناية الشخصية',
    keywords: [
      'معجون اسنان', 'فرشاه اسنان', 'شامبو', 'كريم', 'زيت شعر', 'مزيل عرق',
      'شفرات حلاقه', 'حفايظ', 'حفاضات', 'فوط صحيه', 'مناديل', 'صابون جسم', 'عطر',
    ],
  },
  {
    id: 'other',
    label_ar: 'أصناف أخرى',
    keywords: [
      'بطاريات', 'ولاعات', 'اكياس', 'ادوات منزليه', 'مستلزمات اطفال',
      'مستلزمات مدرسيه', 'اعلاف', 'منتجات موسميه',
    ],
  },
];

/** Common Brands & Pronunciation/Spelling Variants (Section 8 of spec). */
export const YEMENI_BRANDS: YemeniBrandSpec[] = [
  { canonical: 'تايد', category: 'detergents', variants: ['تايد', 'تيد', 'tide'] },
  { canonical: 'أريال', category: 'detergents', variants: ['اريال', 'اريل', 'ايريل', 'ariel'] },
  { canonical: 'برسيل', category: 'detergents', variants: ['برسيل', 'برسل', 'بيرسيل', 'persil'] },
  { canonical: 'كلوركس', category: 'detergents', variants: ['كلوركس', 'كلوريكس', 'كلور', 'clorox'] },
  { canonical: 'ديتول', category: 'detergents', variants: ['ديتول', 'ديتل', 'ديتوول', 'dettol'] },
  { canonical: 'فيري', category: 'detergents', variants: ['فيري', 'فيرى', 'فري', 'fairy'] },
  { canonical: 'نسكافيه', category: 'beverages', variants: ['نسكافيه', 'نسكافه', 'نيسكافيه', 'nescafe'] },
  { canonical: 'إندومي', category: 'staples', variants: ['اندومي', 'اندومى', 'ندومي', 'indomie'] },
  { canonical: 'بيبسي', category: 'beverages', variants: ['بيبسي', 'ببسي', 'بيبس', 'pepsi'] },
  { canonical: 'سفن أب', category: 'beverages', variants: ['سفن', 'سفن اب', 'سبن اب', '7up', 'seven'] },
  { canonical: 'ميرندا', category: 'beverages', variants: ['ميرندا', 'مرندا', 'ميريندا', 'mirinda'] },
  { canonical: 'كوكاكولا', category: 'beverages', variants: ['كوكاكولا', 'كولا', 'كوكا', 'coca', 'cola'] },
  { canonical: 'شاني', category: 'beverages', variants: ['شاني', 'شانى', 'shani'] },
];

/** All 27 Yemeni Sale/Purchase Units (Section 9 of spec) — ZERO hardcoded conversion factors! */
export const YEMENI_UNITS: YemeniUnitSpec[] = [
  { canonical: 'حبة', variants: ['حبه', 'حبايه'], duals: ['حبتين', 'حبتان'], plurals: ['حبات'], kind: 'count', requiresProductFactor: false },
  { canonical: 'قطعة', variants: ['قطعه'], duals: ['قطعتين', 'قطعتان'], plurals: ['قطع'], kind: 'count', requiresProductFactor: false },
  { canonical: 'علبة', variants: ['علبه'], duals: ['علبتين', 'علبتان'], plurals: ['علب'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'كرتون', variants: ['كرتون', 'كرتونه'], duals: ['كرتونين', 'كرتونان', 'كراتينين'], plurals: ['كراتين'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'باكت', variants: ['باكت', 'بكيت', 'باكيت'], duals: ['باكتين', 'باكتان', 'باكيتين'], plurals: ['باكتات', 'باكيتات'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'كيس', variants: ['كيس', 'كيسه'], duals: ['كيسين', 'كيسان'], plurals: ['اكياس', 'كياس'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'شوال', variants: ['شوال'], duals: ['شوالين', 'شوالان'], plurals: ['شوالات'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'جونية', variants: ['جونيه'], duals: ['جونيتين', 'جونيتان'], plurals: ['جواني', 'جونيات'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'ربطة', variants: ['ربطه'], duals: ['ربطتين', 'ربطتان'], plurals: ['ربطات'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'شدة', variants: ['شده'], duals: ['شدتين', 'شدتان'], plurals: ['شدات'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'طقم', variants: ['طقم'], duals: ['طقمين', 'طقمان'], plurals: ['اطقم'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'دستة', variants: ['دسته', 'درزن'], duals: ['دستتين', 'درزنين'], plurals: ['دستات', 'درازن'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'صحن', variants: ['صحن'], duals: ['صحنين', 'صحنان'], plurals: ['صحون'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'طبق', variants: ['طبق'], duals: ['طبقين', 'طبقان'], plurals: ['اطباق'], kind: 'pack', requiresProductFactor: true },
  { canonical: 'قارورة', variants: ['قاروره'], duals: ['قارورتين', 'قارورتان'], plurals: ['قوارير'], kind: 'volume', requiresProductFactor: false },
  { canonical: 'قنينة', variants: ['قنينه'], duals: ['قنينتين', 'قنينتان'], plurals: ['قناني'], kind: 'volume', requiresProductFactor: false },
  { canonical: 'جالون', variants: ['جالون', 'دبه'], duals: ['جالونين', 'دبتين', 'دبتان'], plurals: ['جالونات', 'دبات'], kind: 'volume', requiresProductFactor: true },
  { canonical: 'برميل', variants: ['برميل'], duals: ['برميلين', 'برميلان'], plurals: ['براميل'], kind: 'volume', requiresProductFactor: true },
  { canonical: 'جرام', variants: ['جرام', 'غرام', 'جم'], duals: ['جرامين', 'غرامين'], plurals: ['جرامات', 'غرامات'], kind: 'weight', requiresProductFactor: false },
  { canonical: 'كيلو', variants: ['كيلو', 'كيلوجرام', 'كيلوغرام'], duals: ['كيلوين', 'كيلوان'], plurals: ['كيلوات', 'كيلوجرامات'], kind: 'weight', requiresProductFactor: false },
  { canonical: 'أوقية', variants: ['اوقيه', 'وقيه'], duals: ['اوقيتين', 'وقيتين'], plurals: ['اواقي', 'وقيات'], kind: 'weight', requiresProductFactor: true },
  { canonical: 'لتر', variants: ['لتر'], duals: ['لترين', 'لتران'], plurals: ['لترات'], kind: 'volume', requiresProductFactor: false },
  { canonical: 'مل', variants: ['مل', 'ملي', 'ملل'], duals: [], plurals: ['مليلترات'], kind: 'volume', requiresProductFactor: false },
  { canonical: 'متر', variants: ['متر'], duals: ['مترين', 'متران'], plurals: ['امتار'], kind: 'length', requiresProductFactor: false },
];

/** Fast pre-built lookup maps for O(1) unit matching. */
export const LEXICON_UNIT_LOOKUP: Record<string, { canonical: string; impliedQty: number | null; isPlural: boolean; requiresProductFactor: boolean }> = (() => {
  const map: Record<string, { canonical: string; impliedQty: number | null; isPlural: boolean; requiresProductFactor: boolean }> = {};
  for (const spec of YEMENI_UNITS) {
    for (const v of spec.variants) {
      map[v] = { canonical: spec.canonical, impliedQty: null, isPlural: false, requiresProductFactor: spec.requiresProductFactor };
    }
    for (const d of spec.duals) {
      map[d] = { canonical: spec.canonical, impliedQty: 2, isPlural: false, requiresProductFactor: spec.requiresProductFactor };
    }
    for (const p of spec.plurals) {
      map[p] = { canonical: spec.canonical, impliedQty: null, isPlural: true, requiresProductFactor: spec.requiresProductFactor };
    }
  }
  // Extra dual/common Yemeni alias
  map['بندلتين'] = { canonical: 'ربطة', impliedQty: 2, isPlural: false, requiresProductFactor: true };
  map['دبتين'] = { canonical: 'دبة', impliedQty: 2, isPlural: false, requiresProductFactor: true };
  map['دبتان'] = { canonical: 'دبة', impliedQty: 2, isPlural: false, requiresProductFactor: true };
  map['دبه'] = { canonical: 'دبة', impliedQty: null, isPlural: false, requiresProductFactor: true };
  map['دبات'] = { canonical: 'دبة', impliedQty: null, isPlural: true, requiresProductFactor: true };
  return map;
})();

/** Find canonical brand if a normalized word/phrase matches any variant. */
export function resolveBrandVariant(normalizedText: string): YemeniBrandSpec | null {
  const words = normalizedText.split(/\s+/).filter(Boolean);
  for (const brand of YEMENI_BRANDS) {
    for (const v of brand.variants) {
      if (v.includes(' ')) {
        if (normalizedText.includes(v)) return brand;
      } else if (words.some((w) => w === v || w.replace(/^(ال|و|ب|ل)/, '') === v)) {
        return brand;
      }
    }
  }
  return null;
}

/** Find all brand matches inside normalized text (for multi-variant product search). */
export function findBrandMatchesInText(normalizedText: string): YemeniBrandSpec[] {
  const words = normalizedText.split(/\s+/).filter(Boolean);
  const hits: YemeniBrandSpec[] = [];
  for (const brand of YEMENI_BRANDS) {
    const matched = brand.variants.some((v) =>
      v.includes(' ')
        ? normalizedText.includes(v)
        : words.some((w) => w === v || w.replace(/^(ال|و|ب|ل)/, '') === v),
    );
    if (matched) hits.push(brand);
  }
  return hits;
}

export function getLexiconStats() {
  return {
    salesPhrases: SALES_PHRASES.length,
    purchasePhrases: PURCHASE_PHRASES.length,
    debtCollectionPhrases: DEBT_COLLECTION_PHRASES.length,
    expenseWithdrawalDepositPhrases: EXPENSE_WITHDRAWAL_DEPOSIT_PHRASES.length,
    categories: YEMENI_PRODUCT_CATEGORIES.length,
    brands: YEMENI_BRANDS.length,
    units: YEMENI_UNITS.length,
    regions: Object.keys(YEMENI_REGION_LABELS_AR).length,
  };
}
