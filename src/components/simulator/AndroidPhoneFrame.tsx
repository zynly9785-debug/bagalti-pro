/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { Wifi, Battery, Signal, ArrowRight, Circle, Square } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext.tsx';

const PHONE_WIDTH = 420;
const PHONE_HEIGHT = 860;

interface AndroidPhoneFrameProps {
  children: React.ReactNode;
  currentScreenName?: string;
  bottomNavigation?: React.ReactNode;
  onBack?: () => void;
  onHome?: () => void;
  onRecents?: () => void;
}

export const AndroidPhoneFrame: React.FC<AndroidPhoneFrameProps> = ({
  children,
  bottomNavigation,
  onBack,
  onHome,
  onRecents,
}) => {
  const { isDarkMode, theme } = useTheme();
  const [time, setTime] = useState('');
  const hostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState<number>(() => {
    if (typeof window === 'undefined') return 1;
    const estH = Math.max(320, window.innerHeight - 96);
    const estW = Math.max(260, window.innerWidth - 24);
    return Math.min(1, Math.max(0.35, Math.min(estH / PHONE_HEIGHT, estW / PHONE_WIDTH)));
  });

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setTime(now.toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit', hour12: false }));
    };
    updateTime();
    const timer = setInterval(updateTime, 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const recalc = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nextScale = Math.min(
        1,
        Math.max(0.35, Math.min(rect.width / PHONE_WIDTH, rect.height / PHONE_HEIGHT)),
      );
      setScale((prev) => (Math.abs(prev - nextScale) > 0.005 ? nextScale : prev));
    };

    recalc();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalc) : null;
    observer?.observe(el);
    window.addEventListener('resize', recalc);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', recalc);
    };
  }, []);

  const scaledWidth = Math.round(PHONE_WIDTH * scale);
  const scaledHeight = Math.round(PHONE_HEIGHT * scale);

  return (
    <div
      ref={hostRef}
      className="w-full h-full flex items-center justify-center overflow-hidden"
    >
      <div
        dir="ltr"
        className="relative shrink-0"
        style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
      >
        <div
          dir="rtl"
          className="absolute top-0 left-0 bg-black rounded-[46px] p-3 shadow-2xl border-4 border-gray-800 flex flex-col overflow-hidden select-none"
          style={{
            width: `${PHONE_WIDTH}px`,
            height: `${PHONE_HEIGHT}px`,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
          }}
        >
          {/* Front camera notch */}
          <div className="absolute top-4 left-1/2 -translate-x-1/2 w-28 h-5 bg-black rounded-b-xl z-50 flex items-center justify-center">
            <div className="w-3.5 h-3.5 rounded-full bg-[#111] border border-gray-700 mr-2 flex items-center justify-center">
              <div className="w-1.5 h-1.5 rounded-full bg-blue-900/60" />
            </div>
        <div className="w-10 h-1 bg-gray-800 rounded-full" />
      </div>

      {/* Screen container */}
      <div className={`relative flex-1 w-full rounded-[36px] overflow-hidden flex flex-col transition-colors duration-300 ${theme.screenBg}`}>
        {/* Android Status Bar */}
        <div className={`h-8 px-5 flex items-center justify-between text-xs font-semibold tracking-wider z-40 select-none transition-colors duration-300 ${theme.statusBar}`}>
          <span className="font-mono text-[11px]">{time || '10:45'}</span>
          <div className="flex items-center gap-1.5 text-white/90">
            <span className="text-[10px] font-mono tracking-tighter text-emerald-200">5G</span>
            <Signal className="w-3.5 h-3.5" />
            <Wifi className="w-3.5 h-3.5" />
            <Battery className="w-4 h-4 text-emerald-300" />
          </div>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 w-full overflow-y-auto flex flex-col relative" id="android-screen-viewport">
          {children}
        </div>

        {/* Application Persistent Bottom Navigation */}
        {bottomNavigation}

        {/* Android Bottom Navigation Bar */}
        <div className={`h-10 flex items-center justify-around px-6 z-40 transition-colors duration-300 ${theme.bottomNav}`}>
          <button
            onClick={onBack}
            title="رجوع (Back)"
            className="p-1 hover:text-white transition active:scale-90"
          >
            <ArrowRight className="w-4 h-4 text-gray-300" />
          </button>
          <button
            onClick={onHome}
            title="الرئيسية (Home)"
            className="p-1 hover:text-white transition active:scale-90"
          >
            <Circle className="w-4 h-4 text-gray-300" />
          </button>
          <button
            onClick={onRecents}
            title="التطبيقات المفتوحة (Recents)"
            className="p-1 hover:text-white transition active:scale-90"
          >
            <Square className="w-4 h-4 text-gray-300" />
          </button>
        </div>
      </div>
        </div>
      </div>
    </div>
  );
};
