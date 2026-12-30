interface CapacitorAppPlugin {
  addListener?: (
    eventName: 'backButton',
    listener: (data: { canGoBack?: boolean }) => void
  ) => Promise<{ remove: () => Promise<void> | void }> | { remove: () => Promise<void> | void };
  exitApp?: () => Promise<void> | void;
}

function getCapacitorAppPlugin(): CapacitorAppPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: { Plugins?: { App?: CapacitorAppPlugin } } }).Capacitor;
  return cap?.Plugins?.App || null;
}

export function subscribeAndroidBackButton(onBack: () => void): () => void {
  const plugin = getCapacitorAppPlugin();
  if (!plugin || typeof plugin.addListener !== 'function') {
    return () => {};
  }
  let removed = false;
  let handle: { remove: () => Promise<void> | void } | null = null;
  try {
    const maybePromise = plugin.addListener('backButton', () => {
      if (!removed) onBack();
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
      void (maybePromise as Promise<{ remove: () => Promise<void> | void }>).then((h) => {
        if (removed) {
          void h?.remove?.();
        } else {
          handle = h;
        }
      });
    } else if (maybePromise && typeof (maybePromise as { remove?: () => void }).remove === 'function') {
      handle = maybePromise as { remove: () => Promise<void> | void };
    }
  } catch {
    // Ignore when native App plugin is not registered
  }
  return () => {
    removed = true;
    try {
      void handle?.remove?.();
    } catch {
      // Ignore cleanup failures
    }
  };
}

export function exitNativeApp(): boolean {
  const plugin = getCapacitorAppPlugin();
  if (!plugin || typeof plugin.exitApp !== 'function') return false;
  try {
    void plugin.exitApp();
    return true;
  } catch {
    return false;
  }
}

const NAV_STORAGE_PREFIX = 'tmb_nav_state_v1:';

export interface SavedNavState {
  portal: string;
  adminSection: string;
}

export function saveNavState(userId: string, state: SavedNavState): void {
  if (typeof sessionStorage === 'undefined' || !userId) return;
  try {
    sessionStorage.setItem(`${NAV_STORAGE_PREFIX}${userId}`, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadNavState(userId: string): SavedNavState | null {
  if (typeof sessionStorage === 'undefined' || !userId) return null;
  try {
    const raw = sessionStorage.getItem(`${NAV_STORAGE_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.portal === 'string' && typeof parsed.adminSection === 'string') {
      return { portal: parsed.portal, adminSection: parsed.adminSection };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearNavState(userId?: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (userId) {
      sessionStorage.removeItem(`${NAV_STORAGE_PREFIX}${userId}`);
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(NAV_STORAGE_PREFIX)) keysToRemove.push(k);
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Ignore storage errors
  }
}
