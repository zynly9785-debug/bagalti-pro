import assert from 'node:assert/strict';
import test from 'node:test';
import {
  APP_USER_GUIDE_SCREENS,
  GUIDE_CATEGORIES,
  filterUserGuideScreens,
  type GuideScreenId,
} from './userGuideData.ts';

test('user guide covers all 12 core Baqalaty Pro screens in sequential order', () => {
  const expectedIds: GuideScreenId[] = [
    'login',
    'register',
    'dashboard',
    'pos',
    'inventory',
    'addProduct',
    'customers',
    'statement',
    'returns',
    'expenses',
    'reports',
    'settings',
  ];

  assert.equal(APP_USER_GUIDE_SCREENS.length, expectedIds.length);
  assert.deepEqual(
    APP_USER_GUIDE_SCREENS.map((item) => item.id),
    expectedIds
  );

  APP_USER_GUIDE_SCREENS.forEach((screen, idx) => {
    assert.equal(screen.order, idx + 1);
    assert.ok(screen.title.trim().length > 0, `missing title for ${screen.id}`);
    assert.ok(screen.subtitle.trim().length > 0, `missing subtitle for ${screen.id}`);
    assert.ok(screen.summary.trim().length > 0, `missing summary for ${screen.id}`);
    assert.ok(screen.steps.length >= 3, `expected >= 3 steps for ${screen.id}`);
    assert.ok(screen.tips.length >= 1, `expected >= 1 tip for ${screen.id}`);
    assert.ok(
      GUIDE_CATEGORIES.some((cat) => cat.id === screen.category),
      `invalid category for ${screen.id}`
    );
  });
});

test('filterUserGuideScreens filters accurately by category and Arabic search query', () => {
  const all = filterUserGuideScreens('', 'all');
  assert.equal(all.length, 12);

  const salesOnly = filterUserGuideScreens('', 'sales');
  assert.deepEqual(
    salesOnly.map((s) => s.id),
    ['pos', 'returns']
  );

  const bluetoothMatches = filterUserGuideScreens('البلوتوث', 'all');
  assert.ok(bluetoothMatches.some((s) => s.id === 'settings'));
  assert.ok(bluetoothMatches.some((s) => s.id === 'pos'));

  const barcodeMatches = filterUserGuideScreens('باركود', 'inventory');
  assert.deepEqual(
    barcodeMatches.map((s) => s.id),
    ['inventory', 'addProduct']
  );
});
