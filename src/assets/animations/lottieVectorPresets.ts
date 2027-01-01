/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import posSuccessLottie from './posSuccessLottie.json' with { type: 'json' };

export interface OfflineLottieAsset {
  v: string;
  fr: number;
  ip: number;
  op: number;
  w: number;
  h: number;
  nm: string;
  layers: Array<{
    ind: number;
    ty: number;
    nm: string;
    ip: number;
    op: number;
  }>;
}

export const OFFLINE_POS_SUCCESS_LOTTIE: OfflineLottieAsset = posSuccessLottie;

export function isValidOfflineLottieAsset(asset: unknown): asset is OfflineLottieAsset {
  if (!asset || typeof asset !== 'object') return false;
  const candidate = asset as Partial<OfflineLottieAsset>;
  return (
    typeof candidate.v === 'string' &&
    typeof candidate.fr === 'number' &&
    candidate.fr > 0 &&
    typeof candidate.w === 'number' &&
    typeof candidate.h === 'number' &&
    Array.isArray(candidate.layers) &&
    candidate.layers.length > 0 &&
    !JSON.stringify(candidate).includes('http://') &&
    !JSON.stringify(candidate).includes('https://')
  );
}
