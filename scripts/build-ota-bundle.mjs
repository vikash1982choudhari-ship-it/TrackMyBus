import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Packages ./dist into a self-hosted Capacitor OTA ZIP bundle, computes its
 * SHA-256 checksum, and generates ota-manifest.json for safe auto-rollback updates.
 *
 * Outputs:
 *   ota-out/trackmybus-ota-v<version>-<code>.zip
 *   ota-out/manifest.json
 *   ota-out/release-checksums.txt
 *   dist/ota/manifest.json (so Cloudflare Pages serves the latest manifest immediately)
 */
const ROOT = process.cwd();
const DIST_DIR = path.join(ROOT, 'dist');
const OUT_DIR = path.join(ROOT, 'ota-out');
const VERSION_META = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8'));

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('dist/index.html not found. Run "npm run build" before packaging OTA bundle.');
  process.exit(1);
}

const runNumber = Number.parseInt(process.env.GITHUB_RUN_NUMBER || process.env.BUILD_NUMBER || '0', 10) || 0;
const versionName = process.env.OTA_VERSION_NAME || VERSION_META.versionName || '1.0.0';
const versionCode = Number(VERSION_META.versionCodeBase || 10000) + runNumber;
const minNativeVersion = Number(VERSION_META.minNativeVersion || VERSION_META.versionCodeBase || 10000);
const channel = process.env.VITE_APP_CHANNEL || VERSION_META.channel || 'production';

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const bundleFileName = `trackmybus-ota-v${versionName}-${versionCode}.zip`;
const bundlePath = path.join(OUT_DIR, bundleFileName);

// Remove any nested dist/ota directory before zipping so bundles never recurse
const distOtaDir = path.join(DIST_DIR, 'ota');
fs.rmSync(distOtaDir, { recursive: true, force: true });

function createZipCrossPlatform() {
  try {
    execFileSync('zip', ['-r', '-q', bundlePath, '.'], { cwd: DIST_DIR, stdio: 'inherit' });
    return 'zip';
  } catch {
    // Fallback to python3 standard library zipfile (guaranteed on Linux/macOS CI images)
    const pyScript = `
import os, sys, zipfile
dist_dir, out_zip = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(dist_dir):
        for name in sorted(files):
            full = os.path.join(root, name)
            rel = os.path.relpath(full, dist_dir)
            zf.write(full, rel)
`;
    execFileSync('python3', ['-c', pyScript, DIST_DIR, bundlePath], { stdio: 'inherit' });
    return 'python3-zipfile';
  }
}

const zipperUsed = createZipCrossPlatform();
const bundleBuffer = fs.readFileSync(bundlePath);
const sha256 = crypto.createHash('sha256').update(bundleBuffer).digest('hex');

const repoSlug = process.env.GITHUB_REPOSITORY || '';
const releaseTag = process.env.OTA_RELEASE_TAG || `ota-v${versionName}-${versionCode}`;
const explicitBundleBaseUrl = (process.env.OTA_BUNDLE_BASE_URL || '').replace(/\/+$/, '');
const bundleUrl = explicitBundleBaseUrl
  ? `${explicitBundleBaseUrl}/${bundleFileName}`
  : repoSlug
  ? `https://github.com/${repoSlug}/releases/download/${releaseTag}/${bundleFileName}`
  : '';

const apkDownloadUrl =
  process.env.ANDROID_APK_URL ||
  (repoSlug ? `https://github.com/${repoSlug}/releases/latest` : '');

const manifest = {
  appName: VERSION_META.appName || 'TrackMyBus',
  androidPackageId: VERSION_META.androidPackageId || 'com.trackmybus.app',
  channel,
  versionName,
  versionCode,
  bundleVersion: `${versionName}+${versionCode}`,
  minNativeVersion,
  minNativeVersionName: VERSION_META.minNativeVersionName || versionName,
  bundleFileName,
  bundleUrl,
  apkDownloadUrl,
  sha256,
  sizeBytes: bundleBuffer.length,
  mandatory: false,
  releaseNotes: process.env.OTA_RELEASE_NOTES || `TrackMyBus web update ${versionName} (build ${versionCode}).`,
  publishedAt: new Date().toISOString(),
  commit: (process.env.GITHUB_SHA || 'local').slice(0, 7),
};

fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
fs.writeFileSync(
  path.join(OUT_DIR, 'release-checksums.txt'),
  `${sha256}  ${bundleFileName}\n`,
  'utf8'
);

// Copy manifest into dist/ota/manifest.json so Cloudflare Pages serves it immediately
fs.mkdirSync(distOtaDir, { recursive: true });
fs.writeFileSync(path.join(distOtaDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(
  JSON.stringify(
    {
      ok: true,
      zipperUsed,
      bundleFileName,
      sizeBytes: bundleBuffer.length,
      sha256,
      releaseTag,
      bundleUrl: bundleUrl || '(set GITHUB_REPOSITORY or OTA_BUNDLE_BASE_URL in CI)',
    },
    null,
    2
  )
);
