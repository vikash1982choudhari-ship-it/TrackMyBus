import fs from 'node:fs';
import path from 'node:path';

/**
 * Configures the generated Capacitor Android project safely & idempotently:
 *  - Permanent applicationId: com.trackmybus.app
 *  - Required permissions for Live GPS (Driver) & Camera QR Scanner (Conductor/Staff)
 *  - Release signing block reading ONLY from environment variables (GitHub Secrets)
 *  - Copies official TrackMyBus icon assets into mipmap folders
 */
const ROOT = process.cwd();
const ANDROID_DIR = path.join(ROOT, 'android');
const MANIFEST_PATH = path.join(ANDROID_DIR, 'app', 'src', 'main', 'AndroidManifest.xml');
const GRADLE_PATH = path.join(ANDROID_DIR, 'app', 'build.gradle');
const STRINGS_PATH = path.join(ANDROID_DIR, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
const VERSION_META = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8'));

if (!fs.existsSync(ANDROID_DIR)) {
  console.log('No android/ directory found. Run "npx cap add android" first.');
  process.exit(0);
}

// 1. Update AndroidManifest.xml with required permissions (idempotent)
if (fs.existsSync(MANIFEST_PATH)) {
  let manifest = fs.readFileSync(MANIFEST_PATH, 'utf8');
  const requiredEntries = [
    '<uses-permission android:name="android.permission.INTERNET" />',
    '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />',
    '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
    '<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
    '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_LOCATION" />',
    '<uses-permission android:name="android.permission.CAMERA" />',
    '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
    '<uses-permission android:name="android.permission.WAKE_LOCK" />',
    '<uses-feature android:name="android.hardware.location.gps" android:required="false" />',
    '<uses-feature android:name="android.hardware.camera" android:required="false" />',
    '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />',
  ];

  const missing = requiredEntries.filter((entry) => {
    const nameMatch = entry.match(/android:name="([^"]+)"/);
    return nameMatch ? !manifest.includes(`android:name="${nameMatch[1]}"`) : false;
  });

  if (missing.length > 0) {
    const block = `\n    <!-- TrackMyBus Permissions (GPS Live Tracking & QR Scanner) -->\n    ${missing.join('\n    ')}\n`;
    manifest = manifest.replace(/<\/manifest>\s*$/, `${block}</manifest>\n`);
    fs.writeFileSync(MANIFEST_PATH, manifest, 'utf8');
    console.log(`Added ${missing.length} Android permission/feature entries.`);
  }
}

// 2. Ensure app display name & package ID in strings.xml
if (fs.existsSync(STRINGS_PATH)) {
  let stringsXml = fs.readFileSync(STRINGS_PATH, 'utf8');
  stringsXml = stringsXml.replace(
    /<string name="app_name">[^<]*<\/string>/,
    `<string name="app_name">${VERSION_META.appName}</string>`
  );
  stringsXml = stringsXml.replace(
    /<string name="title_activity_main">[^<]*<\/string>/,
    `<string name="title_activity_main">${VERSION_META.appName}</string>`
  );
  stringsXml = stringsXml.replace(
    /<string name="package_name">[^<]*<\/string>/,
    `<string name="package_name">${VERSION_META.androidPackageId}</string>`
  );
  stringsXml = stringsXml.replace(
    /<string name="custom_url_scheme">[^<]*<\/string>/,
    `<string name="custom_url_scheme">${VERSION_META.androidPackageId}</string>`
  );
  fs.writeFileSync(STRINGS_PATH, stringsXml, 'utf8');
}

// 3. Inject env-driven release signingConfig in android/app/build.gradle (zero hardcoded secrets!)
if (fs.existsSync(GRADLE_PATH)) {
  let gradle = fs.readFileSync(GRADLE_PATH, 'utf8');
  gradle = gradle.replace(/applicationId\s+"[^"]+"/, `applicationId "${VERSION_META.androidPackageId}"`);
  if (!gradle.includes('TRACKMYBUS_RELEASE_SIGNING')) {
    const signingBlock = `
    // TRACKMYBUS_RELEASE_SIGNING (credentials strictly from GitHub Secrets env vars)
    signingConfigs {
        def ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
        if (ksPath && new File(ksPath).exists()) {
            release {
                storeFile file(ksPath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
`;
    gradle = gradle.replace(/buildTypes\s*\{/, `${signingBlock}\n    buildTypes {`);
    gradle = gradle.replace(
      /(buildTypes\s*\{[\s\S]*?release\s*\{)/,
      `$1\n            if (System.getenv("ANDROID_KEYSTORE_PATH") && new File(System.getenv("ANDROID_KEYSTORE_PATH")).exists()) {\n                signingConfig signingConfigs.release\n            }`
    );
  }
  fs.writeFileSync(GRADLE_PATH, gradle, 'utf8');
  console.log('Configured env-based release signingConfig & permanent applicationId.');
}

// 4. Copy official TrackMyBus icons into mipmap-xxxhdpi & drawable if available
const resDir = path.join(ANDROID_DIR, 'app', 'src', 'main', 'res');
const iconCopies = [
  { src: 'public/pwa-512x512.png', dest: 'mipmap-xxxhdpi/ic_launcher.png' },
  { src: 'public/pwa-maskable-512x512.png', dest: 'mipmap-xxxhdpi/ic_launcher_round.png' },
  { src: 'public/android-adaptive-foreground.png', dest: 'mipmap-xxxhdpi/ic_launcher_foreground.png' },
  { src: 'public/pwa-192x192.png', dest: 'mipmap-xxhdpi/ic_launcher.png' },
  { src: 'public/pwa-192x192.png', dest: 'mipmap-xhdpi/ic_launcher.png' },
];
let copiedIcons = 0;
for (const item of iconCopies) {
  const from = path.join(ROOT, item.src);
  const to = path.join(resDir, item.dest);
  if (fs.existsSync(from)) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    copiedIcons += 1;
  }
}
console.log(`Synced ${copiedIcons} TrackMyBus Android launcher icon assets.`);
