/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMotionAttributes,
  DEFAULT_MOTION_MODE,
  getMotionDurationMs,
  getMotionModeLabelAr,
  isValidMotionPreference,
  MOTION_OPTIONS,
  normalizeMotionPreference,
  resolveEffectiveMotionMode,
  shouldAnimateNumbers,
  shouldRunAmbientEffects,
} from './motionPreferences.ts';
import {
  isValidOfflineLottieAsset,
  OFFLINE_POS_SUCCESS_LOTTIE,
} from '../assets/animations/lottieVectorPresets.ts';

test('motionPreferences: exposes exact 4 independent choices in Arabic', () => {
  assert.equal(MOTION_OPTIONS.length, 4);
  assert.deepEqual(
    MOTION_OPTIONS.map((o) => o.id),
    ['pro', 'light', 'off', 'system'],
  );
  assert.equal(getMotionModeLabelAr('pro'), 'تشغيل الحركات الاحترافية');
  assert.equal(getMotionModeLabelAr('light'), 'تشغيل الحركات الخفيفة');
  assert.equal(getMotionModeLabelAr('off'), 'إيقاف الحركات');
  assert.equal(getMotionModeLabelAr('system'), 'اتباع إعداد تقليل الحركة في النظام');
});

test('motionPreferences: resolves system reduced motion accurately', () => {
  assert.equal(resolveEffectiveMotionMode('system', true), 'off');
  assert.equal(resolveEffectiveMotionMode('system', false), 'pro');
  assert.equal(resolveEffectiveMotionMode('pro', true), 'pro');
  assert.equal(resolveEffectiveMotionMode('light', true), 'light');
  assert.equal(resolveEffectiveMotionMode('off', false), 'off');
});

test('motionPreferences: normalizes invalid stored values to default pro', () => {
  assert.equal(DEFAULT_MOTION_MODE, 'pro');
  assert.equal(isValidMotionPreference('light'), true);
  assert.equal(isValidMotionPreference('invalid'), false);
  assert.equal(normalizeMotionPreference('weird'), 'pro');
  assert.equal(normalizeMotionPreference('off'), 'off');
});

test('motionPreferences: duration and ambient flags respect speed optimization rules', () => {
  assert.equal(getMotionDurationMs(240, 'pro'), 240);
  assert.equal(getMotionDurationMs(240, 'light'), 125);
  assert.equal(getMotionDurationMs(240, 'off'), 0);

  assert.equal(shouldAnimateNumbers('pro'), true);
  assert.equal(shouldAnimateNumbers('light'), true);
  assert.equal(shouldAnimateNumbers('off'), false);

  assert.equal(shouldRunAmbientEffects('pro'), true);
  assert.equal(shouldRunAmbientEffects('light'), false);
  assert.equal(shouldRunAmbientEffects('off'), false);
});

test('motionPreferences: applyMotionAttributes writes expected data attributes', () => {
  const attrs = new Map<string, string>();
  const mockElement = {
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
  } as unknown as HTMLElement;

  applyMotionAttributes(mockElement, 'light', 'light');
  assert.equal(attrs.get('data-motion-mode'), 'light');
  assert.equal(attrs.get('data-motion-pref'), 'light');
});

test('lottieVectorPresets: bundled POS success Lottie JSON is valid and 100% offline', () => {
  assert.equal(isValidOfflineLottieAsset(OFFLINE_POS_SUCCESS_LOTTIE), true);
  assert.equal(OFFLINE_POS_SUCCESS_LOTTIE.nm, 'baqalaty_pos_success_offline');
  assert.equal(OFFLINE_POS_SUCCESS_LOTTIE.layers.length, 2);
});
