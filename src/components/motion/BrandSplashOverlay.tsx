/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { useMotion } from '../../context/MotionContext.tsx';

/**
 * 100% offline, non-blocking branded splash screen for Baqalati Pro.
 * Automatically fades out quickly (~950ms) and dismisses immediately on any tap.
 * Skipped instantaneously when motion mode is set to 'off'.
 */
export const BrandSplashOverlay: React.FC = () => {
  const { effectiveMode } = useMotion();
  const [phase, setPhase] = useState<'visible' | 'leaving' | 'gone'>(() =>
    effectiveMode === 'off' ? 'gone' : 'visible',
  );

  useEffect(() => {
    if (effectiveMode === 'off') {
      setPhase('gone');
      return;
    }

    const leaveDelay = effectiveMode === 'light' ? 380 : 780;
    const unmountDelay = effectiveMode === 'light' ? 560 : 1080;

    const leaveTimer = window.setTimeout(() => setPhase('leaving'), leaveDelay);
    const doneTimer = window.setTimeout(() => setPhase('gone'), unmountDelay);
    return () => {
      window.clearTimeout(leaveTimer);
      window.clearTimeout(doneTimer);
    };
  }, [effectiveMode]);

  if (phase === 'gone') return null;

  return (
    <div
      dir="rtl"
      onClick={() => setPhase('gone')}
      role="presentation"
      data-testid="brand-splash-overlay"
      className={`fixed inset-0 z-[120] flex flex-col items-center justify-center overflow-hidden px-6 text-white select-none transition-opacity duration-300 ${
        phase === 'leaving' ? 'pointer-events-none opacity-0' : 'opacity-100'
      }`}
      style={{
        background:
          'radial-gradient(circle at 22% 18%, rgba(2, 132, 199, 0.34), transparent 48%), radial-gradient(circle at 82% 82%, rgba(201, 169, 97, 0.22), transparent 46%), linear-gradient(155deg, #061E3D 0%, #0B3D2E 58%, #0E4D39 100%)',
      }}
    >
      {/* Architectural rings */}
      <svg
        aria-hidden="true"
        viewBox="0 0 360 360"
        className="pointer-events-none absolute h-[340px] w-[340px] text-[#F5D989]/12"
        fill="none"
      >
        <circle cx="180" cy="180" r="150" stroke="currentColor" strokeWidth="1" strokeDasharray="6 8" />
        <circle cx="180" cy="180" r="112" stroke="currentColor" strokeWidth="0.9" />
      </svg>

      {/* Brand Logo with soft luminous halo */}
      <div className="relative flex items-center justify-center">
        <div
          aria-hidden="true"
          className="bp-aura-breathe absolute -inset-6 rounded-full blur-2xl"
          style={{
            background:
              'radial-gradient(circle, rgba(56, 189, 248, 0.42) 0%, rgba(201, 169, 97, 0.28) 45%, transparent 72%)',
          }}
        />
        <div className="bp-scale-pop relative h-24 w-24 overflow-hidden rounded-[1.75rem] border-2 border-[#F5D989]/90 bg-[#072452] ring-8 ring-[#C9A961]/15 shadow-[0_20px_50px_rgba(0,0,0,0.48)]">
          <img
            src="/assets/aistudio/file_0000000083c08211aa41021f4ced65a1_ffc5d54c.png"
            alt="شعار بقالتي برو"
            draggable={false}
            className="h-full w-full scale-[1.04] object-cover"
          />
        </div>
      </div>

      {/* Title & Tagline */}
      <h1
        className="bp-enter-up mt-6 text-2xl font-black tracking-tight text-white drop-shadow-sm"
        style={{ '--bp-delay': '60ms' } as React.CSSProperties}
      >
        بقالتي برو
      </h1>
      <p
        className="bp-enter-up mt-1.5 text-center text-xs font-semibold text-emerald-100/85"
        style={{ '--bp-delay': '130ms' } as React.CSSProperties}
      >
        رفيقك الذكي لإدارة المتجر ونقاط البيع
      </p>

      {/* Subtle gold loading shimmer */}
      <div
        aria-hidden="true"
        className="bp-enter-up mt-7 h-1 w-36 overflow-hidden rounded-full bg-white/15"
        style={{ '--bp-delay': '170ms' } as React.CSSProperties}
      >
        <div className="bp-splash-bar h-full w-full origin-right rounded-full bg-gradient-to-l from-[#38BDF8] via-[#F5D989] to-[#34D399]" />
      </div>
    </div>
  );
};
