/**
 * Platform-agnostic Location Provider Interface
 * ------------------------------------------------------------------
 * Current Web implementation: `BrowserGeolocationProvider` using
 * `navigator.geolocation.watchPosition` (foreground tab tracking).
 *
 * Future Native Android implementation (Kotlin / Flutter):
 * Implement this exact same interface backed by a `ForegroundService`
 * + `FusedLocationProviderClient` with a persistent notification so
 * GPS continues reliably even when the phone screen is locked or the
 * app is minimized — without changing Driver UI or backend APIs.
 */

export type LocationErrorCode =
  | 'unsupported'
  | 'insecure_context'
  | 'permission_denied'
  | 'position_unavailable'
  | 'timeout'
  | 'unknown';

export interface LocationFix {
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  speedKmh: number;
  heading: number;
  recordedAt: string;
  source: 'device_gps';
}

export interface LocationError {
  code: LocationErrorCode;
  message: string;
}

export interface LocationProviderCallbacks {
  onFix: (fix: LocationFix) => void;
  onError: (error: LocationError) => void;
}

export interface LocationProvider {
  readonly kind: 'browser_geolocation' | 'android_foreground_service';
  readonly supportsBackgroundTracking: boolean;
  isSupported: () => boolean;
  checkPermission: () => Promise<'granted' | 'prompt' | 'denied' | 'unknown'>;
  startWatching: (callbacks: LocationProviderCallbacks) => void;
  stopWatching: () => void;
}

export function getAccuracyLabel(accuracyMeters?: number | null): {
  label: string;
  tone: 'emerald' | 'amber' | 'red' | 'slate';
} {
  if (typeof accuracyMeters !== 'number' || !Number.isFinite(accuracyMeters)) {
    return { label: 'Unknown', tone: 'slate' };
  }
  if (accuracyMeters <= 15) return { label: `Excellent (±${Math.round(accuracyMeters)} m)`, tone: 'emerald' };
  if (accuracyMeters <= 40) return { label: `Good (±${Math.round(accuracyMeters)} m)`, tone: 'emerald' };
  if (accuracyMeters <= 100) return { label: `Moderate (±${Math.round(accuracyMeters)} m)`, tone: 'amber' };
  return { label: `Weak (±${Math.round(accuracyMeters)} m)`, tone: 'red' };
}

export class BrowserGeolocationProvider implements LocationProvider {
  readonly kind = 'browser_geolocation' as const;
  readonly supportsBackgroundTracking = false;
  private watchId: number | null = null;

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'geolocation' in navigator;
  }

  async checkPermission(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
    if (typeof navigator === 'undefined' || !('permissions' in navigator)) return 'unknown';
    try {
      const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
      if (status.state === 'granted' || status.state === 'prompt' || status.state === 'denied') {
        return status.state;
      }
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  startWatching(callbacks: LocationProviderCallbacks): void {
    this.stopWatching();

    if (!this.isSupported()) {
      callbacks.onError({
        code: 'unsupported',
        message: 'Is browser me Geolocation GPS support nahi hai. Chrome ya Safari ka latest version use karein.',
      });
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost') {
      callbacks.onError({
        code: 'insecure_context',
        message: 'Real mobile GPS ke liye HTTPS connection zaroori hai.',
      });
      return;
    }

    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const rawSpeed = pos.coords.speed;
        const speedKmh =
          typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) && rawSpeed >= 0
            ? Math.round(rawSpeed * 3.6 * 10) / 10
            : 0;
        const rawHeading = pos.coords.heading;
        const heading =
          typeof rawHeading === 'number' && Number.isFinite(rawHeading) && rawHeading >= 0
            ? Math.round(rawHeading)
            : 0;
        const recordedMs = typeof pos.timestamp === 'number' && Number.isFinite(pos.timestamp)
          ? pos.timestamp
          : Date.now();

        callbacks.onFix({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyMeters:
            typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
              ? Math.round(pos.coords.accuracy)
              : null,
          speedKmh,
          heading,
          recordedAt: new Date(recordedMs).toISOString(),
          source: 'device_gps',
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          callbacks.onError({
            code: 'permission_denied',
            message: 'Location permission denied. Phone browser settings me is site ko Location Allow karein aur retry karein.',
          });
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          callbacks.onError({
            code: 'position_unavailable',
            message: 'Phone GPS band hai ya signal nahi mil raha. Location ON karein aur khuli jagah par test karein.',
          });
        } else if (err.code === err.TIMEOUT) {
          callbacks.onError({
            code: 'timeout',
            message: 'GPS fix timeout ho gaya. High-accuracy GPS signal ke liye khuli jagah me dobara koshish karein.',
          });
        } else {
          callbacks.onError({
            code: 'unknown',
            message: err.message || 'Unknown GPS error occurred.',
          });
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15_000,
      }
    );
  }

  stopWatching(): void {
    if (this.watchId !== null && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(this.watchId);
    }
    this.watchId = null;
  }
}

export function requestSingleGpsFix(): Promise<LocationFix> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      reject(new Error('Geolocation not supported in this browser.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyMeters:
            typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
              ? Math.round(pos.coords.accuracy)
              : null,
          speedKmh:
            typeof pos.coords.speed === 'number' && pos.coords.speed >= 0
              ? Math.round(pos.coords.speed * 3.6 * 10) / 10
              : 0,
          heading:
            typeof pos.coords.heading === 'number' && pos.coords.heading >= 0
              ? Math.round(pos.coords.heading)
              : 0,
          recordedAt: new Date(pos.timestamp || Date.now()).toISOString(),
          source: 'device_gps',
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error('Location permission denied on this device.'));
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          reject(new Error('Location unavailable — turn on phone GPS.'));
        } else {
          reject(new Error('Timed out while fetching device location.'));
        }
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );
  });
}

export function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Device';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'Android Browser';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS Safari/Browser';
  return 'Desktop Browser';
}

export function formatTimeClock(value: unknown): string {
  if (!value) return '—';
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
