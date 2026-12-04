export interface NavigationEntry {
  screen: string;
  params: Record<string, unknown>;
}

export const AUTHENTICATED_SCREENS = new Set<string>([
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
]);

export function isAuthenticatedScreen(screen: string): boolean {
  return AUTHENTICATED_SCREENS.has(screen);
}

function areParamsEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
}

export function pushNavigationEntry(
  history: NavigationEntry[],
  screen: string,
  params: Record<string, unknown> = {},
  maxDepth = 40
): NavigationEntry[] {
  const cleanParams = { ...params };

  if (screen === 'login') {
    return [{ screen: 'login', params: cleanParams }];
  }

  const currentTop = history[history.length - 1];
  if (
    currentTop &&
    currentTop.screen === screen &&
    areParamsEqual(currentTop.params, cleanParams)
  ) {
    return history;
  }

  // When entering dashboard from login/register, anchor dashboard cleanly
  if (
    screen === 'dashboard' &&
    currentTop &&
    (currentTop.screen === 'login' || currentTop.screen === 'register')
  ) {
    return [{ screen: 'dashboard', params: cleanParams }];
  }

  const next = [...history, { screen, params: cleanParams }];
  if (next.length > maxDepth) {
    return next.slice(next.length - maxDepth);
  }
  return next;
}

export function popNavigationEntry(history: NavigationEntry[]): {
  history: NavigationEntry[];
  target: NavigationEntry;
  didPop: boolean;
} {
  if (history.length > 1) {
    const nextHistory = history.slice(0, -1);
    return {
      history: nextHistory,
      target: nextHistory[nextHistory.length - 1],
      didPop: true,
    };
  }

  const top = history[0];
  if (top?.screen === 'register') {
    const fallback = { screen: 'login', params: {} };
    return {
      history: [fallback],
      target: fallback,
      didPop: false,
    };
  }

  if (top?.screen === 'login') {
    return {
      history,
      target: top,
      didPop: false,
    };
  }

  const fallback = { screen: 'dashboard', params: {} };
  return {
    history: [fallback],
    target: fallback,
    didPop: false,
  };
}
