/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { db } from '../db/sqlite-simulation.ts';
import {
  applyMotionAttributes,
  DEFAULT_MOTION_MODE,
  type EffectiveMotionMode,
  type MotionModePreference,
  normalizeMotionPreference,
  resolveEffectiveMotionMode,
} from '../utils/motionPreferences.ts';

interface MotionContextType {
  motionMode: MotionModePreference;
  effectiveMode: EffectiveMotionMode;
  systemPrefersReduced: boolean;
  setMotionMode: (mode: MotionModePreference) => void;
}

const MotionContext = createContext<MotionContextType | undefined>(undefined);

function readSystemReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const MotionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [motionMode, setMotionModeState] = useState<MotionModePreference>(() => {
    try {
      const prefs = db.getSharedPreferences();
      return normalizeMotionPreference(prefs.motion_mode ?? DEFAULT_MOTION_MODE);
    } catch {
      return DEFAULT_MOTION_MODE;
    }
  });

  const [systemPrefersReduced, setSystemPrefersReduced] = useState<boolean>(readSystemReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setSystemPrefersReduced(event.matches);
    setSystemPrefersReduced(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  const effectiveMode = useMemo(
    () => resolveEffectiveMotionMode(motionMode, systemPrefersReduced),
    [motionMode, systemPrefersReduced],
  );

  useEffect(() => {
    if (typeof document !== 'undefined') {
      applyMotionAttributes(document.documentElement, effectiveMode, motionMode);
    }
  }, [effectiveMode, motionMode]);

  const setMotionMode = useCallback((mode: MotionModePreference) => {
    const normalized = normalizeMotionPreference(mode);
    setMotionModeState(normalized);
    try {
      db.saveSharedPreferences({ motion_mode: normalized });
    } catch {
      // Keep UI responsive even if storage fails transiently
    }
  }, []);

  const reducedMotionConfig: 'always' | 'user' | 'never' =
    effectiveMode === 'off' ? 'always' : motionMode === 'system' ? 'user' : 'never';

  const value = useMemo(
    () => ({
      motionMode,
      effectiveMode,
      systemPrefersReduced,
      setMotionMode,
    }),
    [motionMode, effectiveMode, systemPrefersReduced, setMotionMode],
  );

  return (
    <MotionContext.Provider value={value}>
      <MotionConfig reducedMotion={reducedMotionConfig}>{children}</MotionConfig>
    </MotionContext.Provider>
  );
};

export function useMotion(): MotionContextType {
  const ctx = useContext(MotionContext);
  if (!ctx) {
    return {
      motionMode: DEFAULT_MOTION_MODE,
      effectiveMode: 'pro',
      systemPrefersReduced: false,
      setMotionMode: () => undefined,
    };
  }
  return ctx;
}
