/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import { useMotion } from '../../context/MotionContext.tsx';
import { getMotionDurationMs, shouldAnimateNumbers } from '../../utils/motionPreferences.ts';
import { OFFLINE_POS_SUCCESS_LOTTIE } from '../../assets/animations/lottieVectorPresets.ts';

interface AnimatedNumberProps {
  value: number;
  formatter?: (val: number) => string;
  durationMs?: number;
  className?: string;
}

/**
 * High-speed compositor-friendly number animator using requestAnimationFrame.
 * Bounded duration (max 240ms in pro, ~125ms in light, 0ms in off) so interactions are never delayed.
 */
export const AnimatedNumber: React.FC<AnimatedNumberProps> = React.memo(
  ({ value, formatter, durationMs = 240, className }) => {
    const { effectiveMode } = useMotion();
    const safeTarget = Number.isFinite(value) ? value : 0;
    const [displayValue, setDisplayValue] = useState<number>(safeTarget);
    const prevRef = useRef<number>(safeTarget);

    useEffect(() => {
      const from = prevRef.current;
      const to = safeTarget;
      if (from === to || !shouldAnimateNumbers(effectiveMode)) {
        prevRef.current = to;
        setDisplayValue(to);
        return;
      }

      const duration = Math.min(260, getMotionDurationMs(durationMs, effectiveMode));
      if (duration <= 0) {
        prevRef.current = to;
        setDisplayValue(to);
        return;
      }

      let rafId = 0;
      const startTime = performance.now();
      const delta = to - from;

      const tick = (now: number) => {
        const progress = Math.min(1, (now - startTime) / duration);
        // Fast cubic ease-out for crisp responsiveness
        const eased = 1 - Math.pow(1 - progress, 3);
        const current = from + delta * eased;
        setDisplayValue(progress >= 1 ? to : current);
        if (progress < 1) {
          rafId = window.requestAnimationFrame(tick);
        } else {
          prevRef.current = to;
        }
      };

      rafId = window.requestAnimationFrame(tick);
      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
        prevRef.current = to;
      };
    }, [safeTarget, durationMs, effectiveMode]);

    const output = formatter ? formatter(displayValue) : String(Math.round(displayValue));
    return <span className={className}>{output}</span>;
  },
);

AnimatedNumber.displayName = 'AnimatedNumber';

interface LocalLottieSuccessProps {
  size?: number;
  variant?: 'emerald' | 'gold';
}

/**
 * 100% offline SVG/Lottie-backed celebratory checkmark badge.
 * Powered exclusively by bundled local vector keyframes (`OFFLINE_POS_SUCCESS_LOTTIE`) + CSS transforms.
 */
export const LocalLottieSuccess: React.FC<LocalLottieSuccessProps> = React.memo(
  ({ size = 56, variant = 'emerald' }) => {
    const { effectiveMode } = useMotion();
    const isOff = effectiveMode === 'off';
    const strokeColor = variant === 'gold' ? '#C9A961' : '#0B3D2E';
    const ringColor = variant === 'gold' ? '#10B981' : '#C9A961';

    return (
      <div
        data-lottie-asset={OFFLINE_POS_SUCCESS_LOTTIE.nm}
        className={`relative mx-auto flex items-center justify-center rounded-full ${
          variant === 'gold'
            ? 'bg-amber-100/90 dark:bg-amber-950/60'
            : 'bg-emerald-100 dark:bg-emerald-950/70'
        } ${isOff ? '' : 'bp-ring-pop'}`}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <svg
          width={size}
          height={size}
          viewBox="0 0 96 96"
          fill="none"
          className="overflow-visible"
        >
          {/* Outer celebratory halo from offline Lottie ring layer */}
          <circle
            cx="48"
            cy="48"
            r="37"
            stroke={ringColor}
            strokeWidth="3.2"
            strokeDasharray="233"
            className={isOff ? '' : 'bp-ring-draw'}
          />
          {/* Subtle decorative sparkles visible in pro mode */}
          {effectiveMode === 'pro' && (
            <g className="bp-sparkles-pop" fill="#C9A961">
              <circle cx="15" cy="24" r="2.6" />
              <circle cx="82" cy="22" r="2.2" />
              <circle cx="79" cy="75" r="2.4" />
              <circle cx="17" cy="72" r="2" />
            </g>
          )}
          {/* Crisp drawn checkmark from offline Lottie tick layer */}
          <path
            d="M32 50L44 62L66 36"
            stroke={strokeColor}
            className={`dark:stroke-emerald-300 ${isOff ? '' : 'bp-check-draw'}`}
            strokeWidth="7.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    );
  },
);

LocalLottieSuccess.displayName = 'LocalLottieSuccess';

interface MicroProgressBarProps {
  percent: number;
  tone?: 'emerald' | 'gold' | 'blue' | 'red';
  delayIndex?: number;
}

/**
 * Pure decorative GPU-composited progress meter (`scaleX`) for Reports & KPI cards.
 */
export const MicroProgressBar: React.FC<MicroProgressBarProps> = React.memo(
  ({ percent, tone = 'emerald', delayIndex = 0 }) => {
    const clamped = Math.max(0.06, Math.min(1, Number.isFinite(percent) ? percent : 0));
    const barColor =
      tone === 'gold'
        ? 'bg-gradient-to-l from-[#C9A961] to-[#E5C878]'
        : tone === 'blue'
          ? 'bg-gradient-to-l from-sky-500 to-cyan-400'
          : tone === 'red'
            ? 'bg-gradient-to-l from-rose-600 to-red-400'
            : 'bg-gradient-to-l from-[#0B3D2E] via-emerald-600 to-emerald-400';

    return (
      <div
        aria-hidden="true"
        className="pointer-events-none h-2 w-full overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/[0.10]"
      >
        <div
          className={`bp-bar-grow h-full w-full origin-right rounded-full shadow-[0_0_8px_rgba(16,185,129,0.22)] ${barColor}`}
          style={
            {
              '--bp-scale': clamped,
              '--bp-delay': `${Math.min(delayIndex, 6) * 24}ms`,
            } as React.CSSProperties
          }
        />
      </div>
    );
  },
);

MicroProgressBar.displayName = 'MicroProgressBar';
