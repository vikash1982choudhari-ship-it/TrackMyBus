/**
 * Centralized Runtime URL Resolver for TrackMyBus
 * ---------------------------------------------------------------------------
 * Allows a single React + Vite codebase to run identically on:
 *  1. AI Studio / Same-origin Express server (relative /api and /ws)
 *  2. Cloudflare Pages static hosting -> Render Express+WS backend
 *  3. Capacitor Android APK (https://localhost) -> Render Express+WS backend
 *
 * Configure at build time via GitHub Secrets / Cloudflare Pages env vars:
 *   VITE_API_BASE_URL="https://your-backend.onrender.com"
 *   VITE_WS_BASE_URL="wss://your-backend.onrender.com"
 *   VITE_OTA_MANIFEST_URL="https://your-site.pages.dev/ota/manifest.json"
 */

function stripTrailingSlash(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

const rawApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
const rawWsBase = (import.meta.env.VITE_WS_BASE_URL as string | undefined) || '';
const rawOtaManifestUrl =
  (import.meta.env.VITE_OTA_MANIFEST_URL as string | undefined) || '';

export const API_BASE_URL = stripTrailingSlash(rawApiBase);

export function isCrossOriginApi(): boolean {
  if (!API_BASE_URL || typeof window === 'undefined') return false;
  try {
    return new URL(API_BASE_URL).origin !== window.location.origin;
  } catch {
    return false;
  }
}

export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalized}` : normalized;
}

export function getWebSocketUrl(path = '/ws'): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  if (rawWsBase.trim()) {
    return `${stripTrailingSlash(rawWsBase)}${normalized}`;
  }
  if (API_BASE_URL) {
    try {
      const parsed = new URL(API_BASE_URL);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProto}//${parsed.host}${normalized}`;
    } catch {
      // fall through to window.location
    }
  }
  if (typeof window === 'undefined') return `ws://localhost:3000${normalized}`;
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${normalized}`;
}

export function getOtaManifestUrl(): string {
  if (rawOtaManifestUrl.trim()) {
    return rawOtaManifestUrl.trim();
  }
  if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    return `${window.location.origin}/ota/manifest.json`;
  }
  return '';
}

export function isNativePlatform(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  if (proto === 'capacitor:' || proto === 'ionic:') return true;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return typeof cap?.isNativePlatform === 'function' ? Boolean(cap.isNativePlatform()) : false;
}

export function isApiBaseConfigured(): boolean {
  if (!isNativePlatform()) return true;
  if (!API_BASE_URL) return false;
  try {
    const parsed = new URL(API_BASE_URL);
    const host = parsed.hostname.toLowerCase();
    return host !== 'localhost' && host !== '127.0.0.1';
  } catch {
    return false;
  }
}

export function getApiConfigError(): string | null {
  if (!isApiBaseConfigured()) {
    return 'Production backend URL (VITE_API_BASE_URL) is not configured for this Android APK build. Rebuild the APK with your live HTTPS backend URL.';
  }
  return null;
}

export function getApiCredentialsMode(): RequestCredentials {
  return isCrossOriginApi() ? 'include' : 'same-origin';
}
