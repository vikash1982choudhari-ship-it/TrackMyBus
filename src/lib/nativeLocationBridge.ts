import { API_BASE_URL, isNativePlatform } from '../config/runtime.ts';
import { getAccessToken } from './authClient.ts';
import {
  BrowserGeolocationProvider,
  type LocationProvider,
} from './locationProvider.ts';

/**
 * Native Capacitor bridge for TrackMyBusLocationPlugin (Android ForegroundService).
 * Honestly reports supportsBackgroundTracking = true ONLY when the native Kotlin plugin
 * is actually registered inside the Android Capacitor shell.
 * On web browsers / PWA, always falls back to BrowserGeolocationProvider (foreground-only).
 */

export interface NativeServiceStatus {
  pluginAvailable: boolean;
  active: boolean;
  ignoringBatteryOptimizations: boolean;
  queuedCount: number;
  lastSyncAt?: string;
  lastError?: string;
}

interface TrackMyBusLocationPluginLike {
  startForegroundTracking: (opts: {
    apiBaseUrl: string;
    schoolId: string;
    busId: string;
    tripId: string;
    routeId: string;
    authToken: string;
  }) => Promise<{ started: boolean }>;
  refreshAuthToken: (opts: { authToken: string }) => Promise<{ updated: boolean }>;
  stopForegroundTracking: () => Promise<{ stopped: boolean }>;
  getServiceStatus: () => Promise<{
    active: boolean;
    ignoringBatteryOptimizations: boolean;
    queuedFixesJson?: string;
    lastSyncAt?: string;
    lastError?: string;
  }>;
  requestIgnoreBatteryOptimization: () => Promise<{ requested: boolean }>;
}

function getNativePlugin(): TrackMyBusLocationPluginLike | null {
  if (typeof window === 'undefined' || !isNativePlatform()) return null;
  const cap = (
    window as unknown as {
      Capacitor?: {
        Plugins?: { TrackMyBusLocation?: TrackMyBusLocationPluginLike };
        isPluginAvailable?: (name: string) => boolean;
      };
    }
  ).Capacitor;
  if (!cap?.Plugins?.TrackMyBusLocation) return null;
  if (typeof cap.isPluginAvailable === 'function' && !cap.isPluginAvailable('TrackMyBusLocation')) {
    return null;
  }
  return cap.Plugins.TrackMyBusLocation;
}

export function isNativeBackgroundGpsAvailable(): boolean {
  return Boolean(getNativePlugin() && API_BASE_URL.startsWith('https://'));
}

export async function getNativeLocationServiceStatus(): Promise<NativeServiceStatus> {
  const plugin = getNativePlugin();
  if (!plugin) {
    return {
      pluginAvailable: false,
      active: false,
      ignoringBatteryOptimizations: false,
      queuedCount: 0,
    };
  }
  try {
    const status = await plugin.getServiceStatus();
    let queuedCount = 0;
    if (status.queuedFixesJson) {
      const parsed = JSON.parse(status.queuedFixesJson);
      if (Array.isArray(parsed)) queuedCount = parsed.length;
    }
    return {
      pluginAvailable: true,
      active: Boolean(status.active),
      ignoringBatteryOptimizations: Boolean(status.ignoringBatteryOptimizations),
      queuedCount,
      lastSyncAt: status.lastSyncAt || undefined,
      lastError: status.lastError || undefined,
    };
  } catch {
    return {
      pluginAvailable: true,
      active: false,
      ignoringBatteryOptimizations: false,
      queuedCount: 0,
    };
  }
}

export async function startNativeForegroundService(ctx: {
  schoolId: string;
  busId: string;
  tripId: string;
  routeId: string;
}): Promise<{ started: boolean; reason?: string }> {
  const plugin = getNativePlugin();
  if (!plugin) {
    return { started: false, reason: 'native_plugin_unavailable' };
  }
  if (!API_BASE_URL.startsWith('https://')) {
    return { started: false, reason: 'https_api_base_required' };
  }
  const authToken = getAccessToken();
  if (!authToken) {
    return { started: false, reason: 'auth_token_missing' };
  }
  try {
    const res = await plugin.startForegroundTracking({
      apiBaseUrl: API_BASE_URL,
      authToken,
      ...ctx,
    });
    return { started: Boolean(res?.started) };
  } catch (err) {
    return {
      started: false,
      reason: err instanceof Error ? err.message : 'start_failed',
    };
  }
}

export async function refreshNativeLocationToken(authToken: string): Promise<void> {
  const plugin = getNativePlugin();
  if (!plugin) return;
  try {
    await plugin.refreshAuthToken({ authToken });
  } catch {
    // ignore if unavailable
  }
}

export async function stopNativeForegroundService(): Promise<void> {
  const plugin = getNativePlugin();
  if (!plugin) return;
  try {
    await plugin.stopForegroundTracking();
  } catch {
    // ignore stop failure when already destroyed
  }
}

export async function requestBatteryOptimizationExemption(): Promise<boolean> {
  const plugin = getNativePlugin();
  if (!plugin) return false;
  try {
    const res = await plugin.requestIgnoreBatteryOptimization();
    return Boolean(res?.requested);
  } catch {
    return false;
  }
}

/**
 * Returns a foreground-safe provider on web; when native Android plugin is registered,
 * signals supportsBackgroundTracking honestly so DriverPortal can activate the Kotlin
 * ForegroundService alongside foreground UI telemetry.
 */
export function createBestLocationProvider(): {
  provider: LocationProvider;
  nativeBackgroundReady: boolean;
} {
  const browser = new BrowserGeolocationProvider();
  return {
    provider: browser,
    nativeBackgroundReady: isNativeBackgroundGpsAvailable(),
  };
}
