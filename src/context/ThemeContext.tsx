/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { createContext, useContext, useState, useEffect, useLayoutEffect } from 'react';
import { db } from '../db/sqlite-simulation.ts';
import { getThemeClasses } from '../utils/pureLogic.ts';

interface ThemeContextType {
  isDarkMode: boolean;
  toggleDarkMode: () => void;
  setDarkMode: (enabled: boolean) => void;
  theme: ReturnType<typeof getThemeClasses>;
}

function applyRootTheme(isDark: boolean) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.dataset.theme = isDark ? 'dark' : 'light';
  root.style.colorScheme = isDark ? 'dark' : 'light';
  if (document.body) {
    document.body.classList.toggle('dark', isDark);
    document.body.style.backgroundColor = isDark ? '#0F1715' : '#FAF8F3';
    document.body.style.color = isDark ? '#F3F4F6' : '#111827';
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', isDark ? '#081813' : '#1E3A2F');
  }
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isDarkMode, setIsDarkModeState] = useState<boolean>(() => {
    const prefs = db.getSharedPreferences();
    const enabled = !!prefs.dark_mode;
    applyRootTheme(enabled);
    return enabled;
  });

  useEffect(() => {
    const prefs = db.getSharedPreferences();
    if (prefs.dark_mode !== undefined && prefs.dark_mode !== isDarkMode) {
      setIsDarkModeState(!!prefs.dark_mode);
    }
  }, []);

  useLayoutEffect(() => {
    applyRootTheme(isDarkMode);
  }, [isDarkMode]);

  const setDarkMode = (enabled: boolean) => {
    applyRootTheme(enabled);
    setIsDarkModeState(enabled);
    db.saveSharedPreferences({ dark_mode: enabled });
  };

  const toggleDarkMode = () => {
    setDarkMode(!isDarkMode);
  };

  const theme = getThemeClasses(isDarkMode);

  return (
    <ThemeContext.Provider value={{ isDarkMode, toggleDarkMode, setDarkMode, theme }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = (): ThemeContextType => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
