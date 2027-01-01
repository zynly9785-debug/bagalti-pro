/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type MotionModePreference = 'pro' | 'light' | 'off' | 'system';
export type EffectiveMotionMode = 'pro' | 'light' | 'off';

export interface MotionOptionDescriptor {
  id: MotionModePreference;
  label: string;
  description: string;
}

export const DEFAULT_MOTION_MODE: MotionModePreference = 'pro';

export const MOTION_OPTIONS: readonly MotionOptionDescriptor[] = [
  {
    id: 'pro',
    label: 'تشغيل الحركات الاحترافية',
    description: 'حركات كاملة وتأثيرات بصرية فخمة وانتقالات سلسة في كل الشاشات',
  },
  {
    id: 'light',
    label: 'تشغيل الحركات الخفيفة',
    description: 'تأثيرات سريعة وخفيفة تركز على الاستجابة الفورية وتوفير البطارية',
  },
  {
    id: 'off',
    label: 'إيقاف الحركات',
    description: 'عرض فوري بدون مؤثرات حركية لأقصى سرعة وهدوء بصري',
  },
  {
    id: 'system',
    label: 'اتباع إعداد تقليل الحركة في النظام',
    description: 'يتكيف تلقائياً مع إعدادات إمكانية الوصول وتقليل الحركة في جهازك',
  },
] as const;

export function isValidMotionPreference(value: unknown): value is MotionModePreference {
  return value === 'pro' || value === 'light' || value === 'off' || value === 'system';
}

export function normalizeMotionPreference(value: unknown): MotionModePreference {
  return isValidMotionPreference(value) ? value : DEFAULT_MOTION_MODE;
}

export function resolveEffectiveMotionMode(
  preference: MotionModePreference,
  systemPrefersReducedMotion: boolean,
): EffectiveMotionMode {
  if (preference === 'system') {
    return systemPrefersReducedMotion ? 'off' : 'pro';
  }
  return preference;
}

export function getMotionDurationMs(baseMs: number, effectiveMode: EffectiveMotionMode): number {
  if (!Number.isFinite(baseMs) || baseMs <= 0) return 0;
  if (effectiveMode === 'off') return 0;
  if (effectiveMode === 'light') return Math.max(60, Math.round(baseMs * 0.52));
  return Math.round(baseMs);
}

export function shouldAnimateNumbers(effectiveMode: EffectiveMotionMode): boolean {
  return effectiveMode !== 'off';
}

export function shouldRunAmbientEffects(effectiveMode: EffectiveMotionMode): boolean {
  return effectiveMode === 'pro';
}

export function getMotionModeLabelAr(preference: MotionModePreference): string {
  const match = MOTION_OPTIONS.find((item) => item.id === preference);
  return match ? match.label : MOTION_OPTIONS[0].label;
}

export function applyMotionAttributes(
  root: HTMLElement | null | undefined,
  effectiveMode: EffectiveMotionMode,
  preference: MotionModePreference,
): void {
  if (!root) return;
  root.setAttribute('data-motion-mode', effectiveMode);
  root.setAttribute('data-motion-pref', preference);
}
