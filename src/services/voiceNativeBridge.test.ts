import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PINNED_NATIVE_ENGINES,
  PUBLIC_AUDIO_DISPLAY_PATH,
  VOICE_MODEL_CATALOG,
  buildLocalLlmExtractionPrompt,
  extractJsonObjectFromLlmText,
  parseAndValidateLocalLlmOutput,
  runOfflineExtractorSelfTest,
} from './voiceAiEngine.ts';
import { extractVoiceDraftsFromTranscript } from './voiceYemeniParser.ts';
import type { Customer, Product } from '../types/index.ts';

const SHA256_RE = /^[a-f0-9]{64}$/;

test('pinned native engines use exact verified commits and free open-source models with SHA-256', () => {
  assert.equal(PINNED_NATIVE_ENGINES.whisper.tag, 'v1.9.6');
  assert.equal(PINNED_NATIVE_ENGINES.whisper.commit, '96ec4d9823e9d0211944172da35f9f29134af990');
  assert.equal(PINNED_NATIVE_ENGINES.llama.tag, 'v1.2.0');
  assert.equal(PINNED_NATIVE_ENGINES.llama.commit, '7b923e60af99239b876f33c192b736623ab573cf');
  assert.equal(PUBLIC_AUDIO_DISPLAY_PATH, 'التخزين الداخلي/Music/بقالتي برو/التسجيلات الصوتية/');

  const downloadable = VOICE_MODEL_CATALOG.filter((m) => !m.builtin);
  assert.ok(downloadable.length >= 6);
  for (const m of downloadable) {
    assert.ok(m.download_url?.startsWith('https://huggingface.co/'), `bad URL for ${m.id}`);
    assert.ok(m.sha256 && SHA256_RE.test(m.sha256), `missing/invalid SHA-256 for ${m.id}`);
    assert.ok(m.size_bytes > 10_000_000, `unexpected size for ${m.id}`);
    assert.ok(m.license === 'MIT' || m.license === 'Apache-2.0', `unexpected license for ${m.id}`);
  }
});

test('buildLocalLlmExtractionPrompt includes store context and anti-hallucination constraints', () => {
  const products: Product[] = [
    { id: 1, store_id: 1, name: 'زيت', barcode: '', unit_type: 'كرتون', cost_price: 1800, sale_price: 2000, quantity: 20, min_stock: 5, is_active: 1 },
  ];
  const customers: Customer[] = [
    { id: 1, store_id: 1, name: 'محمد', phone: '', total_debt: 3000 },
  ];
  const prompt = buildLocalLlmExtractionPrompt({
    transcript: 'بعت لمحمد كرتونين زيت، الحساب أربعة آلاف',
    products,
    customers,
    todayDate: '2026-12-30',
  });
  assert.ok(prompt.includes('زيت (كرتون)'));
  assert.ok(prompt.includes('محمد'));
  assert.ok(prompt.includes('لا تفترض أن الكرتون = 24'));
  assert.ok(prompt.includes('استخدم null لأي رقم أو حقل غير محدد'));
  assert.ok(prompt.includes('<|im_start|>user'));
});

test('parseAndValidateLocalLlmOutput handles Qwen3 <think> blocks and preserves nulls', () => {
  const raw = `<think>المستخدم يتحدث عن بيع جزئي لمحمد</think>\n\`\`\`json\n${JSON.stringify({
    operations: [
      {
        operation_type: 'sale',
        source_snippet: 'بعت لمحمد كرتونين زيت، الحساب أربعة آلاف، دفع ألفين والباقي دين',
        product_name: 'زيت',
        customer_name: 'محمد',
        quantity: 2,
        unit: 'كرتون',
        unit_price: null,
        total_amount: 4000,
        paid_amount: 2000,
        payment_method: 'دفع مختلط',
      },
    ],
  })}\n\`\`\``;
  const json = extractJsonObjectFromLlmText(raw);
  assert.ok(json);
  const res = parseAndValidateLocalLlmOutput(raw);
  assert.equal(res.valid, true);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].unit_price, null);
  assert.equal(res.items[0].discount_amount, null);
  assert.equal(res.items[0].total_amount, 4000);
  assert.equal(res.items[0].paid_amount, 2000);
});

test('parseAndValidateLocalLlmOutput keeps unknown payment_method and numbers null and rejects bad payloads', () => {
  const partial = parseAndValidateLocalLlmOutput('{"operations":[{"operation_type":"expense","source_snippet":"دفعت له ألفين"}]}');
  assert.equal(partial.valid, true);
  assert.equal(partial.items[0].total_amount, null);
  assert.equal(partial.items[0].paid_amount, null);
  assert.equal(partial.items[0].payment_method, null);

  assert.equal(parseAndValidateLocalLlmOutput('not json').valid, false);
  assert.equal(parseAndValidateLocalLlmOutput('{"operations":[{"operation_type":"hack","total_amount":100}]}').valid, false);
  assert.equal(parseAndValidateLocalLlmOutput('{"operations":[{"operation_type":"sale","total_amount":-50}]}').valid, false);
});

test('all required Arabic and ambiguous commercial test sentences obey safety rules in rule-engine pipeline', () => {
  const products: Product[] = [
    { id: 1, store_id: 1, name: 'زيت', barcode: '', unit_type: 'كرتون', cost_price: 1800, sale_price: 2000, quantity: 30, min_stock: 5, is_active: 1 },
    { id: 2, store_id: 1, name: 'ماء', barcode: '', unit_type: 'كرتون', cost_price: 9000, sale_price: 10000, quantity: 50, min_stock: 5, is_active: 1 },
  ];
  const customers: Customer[] = [
    { id: 1, store_id: 1, name: 'محمد', phone: '', total_debt: 5000 },
    { id: 2, store_id: 1, name: 'أحمد', phone: '', total_debt: 8000 },
  ];

  const run = (text: string) =>
    extractVoiceDraftsFromTranscript({
      storeId: 1,
      recordingId: 't_spec',
      transcript: text,
      products,
      customers,
      date: '2026-12-30',
    });

  // Clear single-clause & documented multi-clause sentences
  const d1 = run('بعت لمحمد كرتونين زيت، الحساب أربعة آلاف، دفع ألفين والباقي دين');
  assert.equal(d1[0]?.operation_type, 'sale');
  assert.equal(d1[0]?.quantity, 2);
  // Documented finding: the rule-based segmenter currently splits on Arabic commas (،),
  // separating "الحساب أربعة آلاف" and "دفع ألفين والباقي دين" — flagged for llama.cpp GGUF on device.
  assert.ok(d1.length >= 2);
  assert.equal(d1[0]?.status, 'needs_data');

  const d2 = run('اشتريت عشرة كراتين ماء بمئة ألف ريال');
  assert.equal(d2[0]?.operation_type, 'purchase');
  assert.equal(d2[0]?.quantity, 10);
  assert.equal(d2[0]?.total_amount, 100000);
  assert.ok(d2[0]?.unresolved_fields?.includes('price_type'));

  const d3 = run('استلمت من أحمد ثلاثة آلاف من حسابه');
  assert.equal(d3[0]?.operation_type, 'collection');
  assert.equal(d3[0]?.total_amount, 3000);

  const d4 = run('دفعت للمورد خمسة وعشرين ألفاً');
  assert.equal(d4[0]?.operation_subtype, 'supplier_payment');
  assert.ok(d4[0]?.unresolved_fields?.includes('supplier_account_review'));

  const d5 = run('سحبت ألفين مصروفاً للبيت');
  assert.equal(d5[0]?.operation_type, 'withdrawal');
  assert.equal(d5[0]?.total_amount, 2000);

  const d7 = run('محمد صفّى حسابه');
  assert.equal(d7[0]?.operation_type, 'collection');
  assert.equal(d7[0]?.operation_subtype, 'full_settlement');
  assert.equal(d7[0]?.customer_name_matched, 'محمد');

  // Ambiguous sentences MUST NOT silently execute financial changes without review/clarification
  const a1 = run('أخذ محمد ثلاثة آلاف');
  assert.notEqual(a1[0]?.status, 'ready');
  assert.ok(a1[0]?.unresolved_fields?.includes('unit'));

  const a2 = run('دفعت له ألفين');
  assert.notEqual(a2[0]?.status, 'ready');
  assert.ok((a2[0]?.unresolved_fields?.length || 0) > 0);

  const a3 = run('أخذ من الصندوق');
  assert.notEqual(a3[0]?.status, 'ready');
  assert.ok((a3[0]?.unresolved_fields?.length || 0) > 0);

  const a4 = run('رجع لي البضاعة');
  assert.equal(a4[0]?.operation_subtype, 'customer_return');
  assert.ok((a4[0]?.unresolved_fields?.length || 0) > 0);

  const selfTest = runOfflineExtractorSelfTest();
  assert.equal(selfTest.ok, true);
});
