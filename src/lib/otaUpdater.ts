import { Capacitor } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { getOtaManifestUrl } from '../config/runtime.ts';
import { APP_VERSION } from '../config/version.ts';

export interface OtaManifest {
  appName: string;
  androidPackageId: string;
  channel: string;
  versionName: string;
  versionCode: number;
  bundleVersion: string;
  minNativeVersion: number;
  minNativeVersionName?: string;
  bundleUrl: string;
  apkDownloadUrl?: string;
  sha256: string;
  sizeBytes?: number;
  mandatory?: boolean;
  releaseNotes?: string;
  publishedAt?: string;
}

export type OtaUpdateStatus =
  | { kind: 'idle' }
  | { kind: 'ota_ready'; versionName: string; versionCode: number; bundleId: string; notes?: string }
  | { kind: 'apk_required'; versionName: string; apkDownloadUrl?: string; notes?: string };

export function isNativeAndroidApp(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

/**
 * Signals to the Capacitor native layer that this web bundle mounted cleanly.
 * If a bad OTA bundle crashes or hangs during boot, @capgo/capacitor-updater
 * automatically rolls back to the previous working bundle after appReadyTimeout (10s).
 */
export async function markOtaBundleReady(): Promise<void> {
  if (!isNativeAndroidApp()) return;
  try {
    await CapacitorUpdater.notifyAppReady();
  } catch {
    // Non-fatal on dev/unsupported WebViews
  }
}

function isSafeHttpsUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Checks the self-hosted OTA manifest (served from Cloudflare Pages /ota/manifest.json),
 * verifies native compatibility (minNativeVersionName / minNativeVersion gate against the
 * true native wrapper version), downloads compatible HTTPS ZIP bundles from GitHub Releases
 * with strict SHA-256 verification, and queues them safely for the next launch.
 */
export async function checkForSelfHostedOtaUpdate(): Promise<OtaUpdateStatus> {
  if (!isNativeAndroidApp()) {
    return { kind: 'idle' };
  }

  const manifestUrl = getOtaManifestUrl();
  if (!manifestUrl) return { kind: 'idle' };

  try {
    const sep = manifestUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${manifestUrl}${sep}t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return { kind: 'idle' };

    const manifest = (await res.json()) as OtaManifest;
    if (
      !manifest ||
      manifest.androidPackageId !== APP_VERSION.androidPackageId ||
      typeof manifest.versionCode !== 'number'
    ) {
      return { kind: 'idle' };
    }

    const current = await CapacitorUpdater.current().catch(() => null);
    const nativeVersionStr = (current?.native || '').trim();
    const safeApkUrl = isSafeHttpsUrl(manifest.apkDownloadUrl) ? manifest.apkDownloadUrl : undefined;

    // Native compatibility gate: prefer true native APK versionName from plugin over OTA bundle versionCode
    const incompatibleBySemver =
      Boolean(manifest.minNativeVersionName && nativeVersionStr) &&
      compareSemver(nativeVersionStr, manifest.minNativeVersionName!) < 0;
    const incompatibleByCode =
      !nativeVersionStr && manifest.minNativeVersion > APP_VERSION.versionCode;

    if (incompatibleBySemver || incompatibleByCode) {
      return {
        kind: 'apk_required',
        versionName: manifest.versionName,
        apkDownloadUrl: safeApkUrl,
        notes: manifest.releaseNotes,
      };
    }

    if (manifest.versionCode <= APP_VERSION.versionCode) {
      return { kind: 'idle' };
    }

    if (
      !isSafeHttpsUrl(manifest.bundleUrl) ||
      !/^[a-f0-9]{64}$/i.test(manifest.sha256 || '')
    ) {
      return { kind: 'idle' };
    }

    if (current?.bundle?.version === manifest.bundleVersion) {
      return { kind: 'idle' };
    }

    const downloaded = await CapacitorUpdater.download({
      url: manifest.bundleUrl,
      version: manifest.bundleVersion,
      checksum: manifest.sha256.toLowerCase(),
    });

    // Queue safely for next background/launch transition so active bus tracking is never interrupted
    await CapacitorUpdater.next({ id: downloaded.id });

    return {
      kind: 'ota_ready',
      versionName: manifest.versionName,
      versionCode: manifest.versionCode,
      bundleId: downloaded.id,
      notes: manifest.releaseNotes,
    };
  } catch {
    return { kind: 'idle' };
  }
}

export async function applyOtaBundleNow(bundleId: string): Promise<void> {
  if (!isNativeAndroidApp()) return;
  await CapacitorUpdater.set({ id: bundleId });
}
