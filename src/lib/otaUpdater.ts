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

/**
 * Checks the self-hosted OTA manifest (served from Cloudflare Pages /ota/manifest.json),
 * verifies native compatibility (minNativeVersion gate), downloads compatible ZIP bundle
 * from GitHub Releases with SHA-256 verification, and queues it safely for next launch.
 */
export async function checkForSelfHostedOtaUpdate(): Promise<OtaUpdateStatus> {
  if (!isNativeAndroidApp()) {
    return { kind: 'idle' };
  }

  const manifestUrl = getOtaManifestUrl();
  if (!manifestUrl) return { kind: 'idle' };

  try {
    const res = await fetch(`${manifestUrl}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return { kind: 'idle' };

    const manifest = (await res.json()) as OtaManifest;
    if (
      !manifest ||
      manifest.androidPackageId !== APP_VERSION.androidPackageId ||
      typeof manifest.versionCode !== 'number'
    ) {
      return { kind: 'idle' };
    }

    // Native compatibility gate: never apply an incompatible web bundle over an older APK
    if (manifest.minNativeVersion > APP_VERSION.versionCode) {
      return {
        kind: 'apk_required',
        versionName: manifest.versionName,
        apkDownloadUrl: manifest.apkDownloadUrl,
        notes: manifest.releaseNotes,
      };
    }

    if (manifest.versionCode <= APP_VERSION.versionCode) {
      return { kind: 'idle' };
    }

    if (!manifest.bundleUrl || !manifest.sha256) {
      return { kind: 'idle' };
    }

    const current = await CapacitorUpdater.current().catch(() => null);
    if (current?.bundle?.version === manifest.bundleVersion) {
      return { kind: 'idle' };
    }

    const downloaded = await CapacitorUpdater.download({
      url: manifest.bundleUrl,
      version: manifest.bundleVersion,
      checksum: manifest.sha256,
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
