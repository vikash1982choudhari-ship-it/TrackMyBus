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
    '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />',
    '<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
    '<uses-feature android:name="android.hardware.location.gps" android:required="false" />',
    '<uses-feature android:name="android.hardware.camera" android:required="false" />',
    '<uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />',
  ];

  const missing = requiredEntries.filter((entry) => {
    const nameMatch = entry.match(/android:name="([^"]+)"/);
    return nameMatch ? !manifest.includes(`android:name="${nameMatch[1]}"`) : false;
  });

  if (missing.length > 0) {
    const block = `\n    <!-- TrackMyBus Permissions (GPS Live Tracking, Boot Recovery & QR Scanner) -->\n    ${missing.join('\n    ')}\n`;
    manifest = manifest.replace(/<\/manifest>\s*$/, `${block}</manifest>\n`);
    fs.writeFileSync(MANIFEST_PATH, manifest, 'utf8');
    console.log(`Added ${missing.length} Android permission/feature entries.`);
  }

  // Register Foreground Location Service & Boot Receiver inside <application> (idempotent)
  let appUpdated = false;
  if (!manifest.includes('android:name=".TrackMyBusLocationService"')) {
    const serviceBlock = `\n        <!-- TrackMyBus Native Foreground GPS Location Service -->
        <service
            android:name=".TrackMyBusLocationService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="location"
            android:stopWithTask="false" />\n`;
    manifest = manifest.replace(/<\/application>/, `${serviceBlock}    </application>`);
    appUpdated = true;
  }
  if (!manifest.includes('android:name=".TrackMyBusBootReceiver"')) {
    const receiverBlock = `\n        <!-- TrackMyBus Boot Recovery Receiver for Active Trips -->
        <receiver
            android:name=".TrackMyBusBootReceiver"
            android:enabled="true"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="android.intent.action.QUICKBOOT_POWERON" />
            </intent-filter>
        </receiver>\n`;
    manifest = manifest.replace(/<\/application>/, `${receiverBlock}    </application>`);
    appUpdated = true;
  }
  if (appUpdated) {
    fs.writeFileSync(MANIFEST_PATH, manifest, 'utf8');
    console.log('Registered TrackMyBusLocationService & TrackMyBusBootReceiver in AndroidManifest.xml.');
  }
}

// 1b. Copy TrackMyBus native Kotlin files (Foreground Location Service + Boot Receiver + Capacitor Plugin)
const nativeSrcDir = path.join(ROOT, 'scripts', 'android-native');
const nativeDestDir = path.join(
  ANDROID_DIR,
  'app',
  'src',
  'main',
  'java',
  ...VERSION_META.androidPackageId.split('.')
);
if (fs.existsSync(nativeSrcDir)) {
  fs.mkdirSync(nativeDestDir, { recursive: true });
  const ktFiles = fs.readdirSync(nativeSrcDir).filter((f) => f.endsWith('.kt'));
  for (const file of ktFiles) {
    fs.copyFileSync(path.join(nativeSrcDir, file), path.join(nativeDestDir, file));
  }
  console.log(`Synced ${ktFiles.length} native Kotlin source files into ${nativeDestDir}.`);
}

// 1c. Register TrackMyBusLocationPlugin inside Capacitor MainActivity (Java or Kotlin, idempotent)
const mainJavaPath = path.join(nativeDestDir, 'MainActivity.java');
const mainKtPath = path.join(nativeDestDir, 'MainActivity.kt');
if (fs.existsSync(mainJavaPath)) {
  let mainJava = fs.readFileSync(mainJavaPath, 'utf8');
  if (!mainJava.includes('TrackMyBusLocationPlugin')) {
    if (!mainJava.includes('import android.os.Bundle;')) {
      mainJava = mainJava.replace(
        /(package\s+[^;]+;)/,
        `$1\n\nimport android.os.Bundle;`
      );
    }
    if (/public\s+void\s+onCreate\s*\(\s*Bundle\s+\w+\s*\)\s*\{/.test(mainJava)) {
      mainJava = mainJava.replace(
        /(public\s+void\s+onCreate\s*\(\s*Bundle\s+\w+\s*\)\s*\{)/,
        `$1\n        registerPlugin(TrackMyBusLocationPlugin.class);`
      );
    } else {
      mainJava = mainJava.replace(
        /(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)/,
        `$1\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(TrackMyBusLocationPlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n`
      );
    }
    fs.writeFileSync(mainJavaPath, mainJava, 'utf8');
    console.log('Registered TrackMyBusLocationPlugin in MainActivity.java.');
  }
} else if (fs.existsSync(mainKtPath)) {
  let mainKt = fs.readFileSync(mainKtPath, 'utf8');
  if (!mainKt.includes('TrackMyBusLocationPlugin')) {
    if (!mainKt.includes('import android.os.Bundle')) {
      mainKt = mainKt.replace(/(package\s+[^\n]+)/, `$1\n\nimport android.os.Bundle`);
    }
    if (/override\s+fun\s+onCreate\s*\(/.test(mainKt)) {
      mainKt = mainKt.replace(
        /(override\s+fun\s+onCreate\s*\([^)]*\)\s*\{)/,
        `$1\n        registerPlugin(TrackMyBusLocationPlugin::class.java)`
      );
    } else {
      mainKt = mainKt.replace(
        /(class\s+MainActivity\s*:\s*BridgeActivity\(\)\s*\{?)/,
        (m) => m.endsWith('{')
          ? `${m}\n    override fun onCreate(savedInstanceState: Bundle?) {\n        registerPlugin(TrackMyBusLocationPlugin::class.java)\n        super.onCreate(savedInstanceState)\n    }\n`
          : `class MainActivity : BridgeActivity() {\n    override fun onCreate(savedInstanceState: Bundle?) {\n        registerPlugin(TrackMyBusLocationPlugin::class.java)\n        super.onCreate(savedInstanceState)\n    }\n}`
      );
    }
    fs.writeFileSync(mainKtPath, mainKt, 'utf8');
    console.log('Registered TrackMyBusLocationPlugin in MainActivity.kt.');
  }
}

// Detect Android Gradle Plugin major version (AGP 9+ ships built-in Kotlin and rejects legacy kotlin-android plugin)
const ROOT_GRADLE_PATH = path.join(ANDROID_DIR, 'build.gradle');
let agpMajorVersion = 8;
if (fs.existsSync(ROOT_GRADLE_PATH)) {
  const rootPreview = fs.readFileSync(ROOT_GRADLE_PATH, 'utf8');
  const agpMatch = rootPreview.match(/com\.android\.tools\.build:gradle:(\d+)\./);
  if (agpMatch) {
    agpMajorVersion = Number.parseInt(agpMatch[1], 10);
  }
}
const usesBuiltInKotlin = agpMajorVersion >= 9;

// 1d. Enable Kotlin plugin ONLY for AGP < 9; conditionally wire Firebase Messaging deps when google-services.json exists
if (fs.existsSync(GRADLE_PATH)) {
  let appGradle = fs.readFileSync(GRADLE_PATH, 'utf8');
  let changed = false;
  if (!usesBuiltInKotlin && !appGradle.includes('kotlin-android') && !appGradle.includes('org.jetbrains.kotlin.android')) {
    appGradle = appGradle.replace(
      /(apply plugin:\s*'com\.android\.application')/,
      `$1\napply plugin: 'kotlin-android'`
    );
    changed = true;
  } else if (usesBuiltInKotlin) {
    console.log(`Detected AGP ${agpMajorVersion}.x (built-in Kotlin) — skipping legacy kotlin-android plugin.`);
  }
  // Conditionally wire Firebase Messaging / google-services ONLY when google-services.json exists
  const gsPath = path.join(ANDROID_DIR, 'app', 'google-services.json');
  const hasGoogleServices = fs.existsSync(gsPath);
  if (hasGoogleServices && !appGradle.includes('TRACKMYBUS_FCM_ENABLED')) {
    const alreadyAppliesGsPlugin = appGradle.includes("apply plugin: 'com.google.gms.google-services'");
    const pluginLine = alreadyAppliesGsPlugin
      ? '// com.google.gms.google-services already handled by Capacitor template\n'
      : "apply plugin: 'com.google.gms.google-services'\n";
    appGradle += `\n// TRACKMYBUS_FCM_ENABLED (only applied when google-services.json is present)\n${pluginLine}dependencies {\n    implementation platform('com.google.firebase:firebase-bom:33.10.0')\n    implementation 'com.google.firebase:firebase-messaging'\n}\n`;
    changed = true;
    console.log('Detected google-services.json — wired Firebase Messaging dependency (no duplicate plugin).');
  } else if (!hasGoogleServices) {
    console.log('No android/app/google-services.json found — skipping FCM native plugin wiring (APK builds cleanly without fake push).');
  }
  if (changed) {
    fs.writeFileSync(GRADLE_PATH, appGradle, 'utf8');
  }
}

// 1e. Ensure ProGuard/R8 keep rules protect TrackMyBus native GPS plugin, service & boot receiver (release minifyEnabled = true)
const PROGUARD_PATH = path.join(ANDROID_DIR, 'app', 'proguard-rules.pro');
if (fs.existsSync(PROGUARD_PATH)) {
  const proguard = fs.readFileSync(PROGUARD_PATH, 'utf8');
  if (!proguard.includes('TRACKMYBUS_NATIVE_KEEP_RULES')) {
    const keepBlock = `\n# TRACKMYBUS_NATIVE_KEEP_RULES\n-keep class ${VERSION_META.androidPackageId}.TrackMyBusLocationPlugin { *; }\n-keep class ${VERSION_META.androidPackageId}.TrackMyBusLocationService { *; }\n-keep class ${VERSION_META.androidPackageId}.TrackMyBusBootReceiver { *; }\n`;
    fs.writeFileSync(PROGUARD_PATH, proguard + keepBlock, 'utf8');
    console.log('Added R8/ProGuard keep rules for TrackMyBus native GPS components.');
  }
}

// Ensure kotlin-gradle-plugin (only AGP < 9) and google-services classpath (if missing) exist in root android/build.gradle
if (fs.existsSync(ROOT_GRADLE_PATH)) {
  let rootGradle = fs.readFileSync(ROOT_GRADLE_PATH, 'utf8');
  let rootChanged = false;
  if (!usesBuiltInKotlin && !rootGradle.includes('kotlin-gradle-plugin')) {
    rootGradle = rootGradle.replace(
      /(classpath\s+'com\.android\.tools\.build:gradle:[^']+')/,
      `$1\n        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:1.9.24"`
    );
    rootChanged = true;
    console.log('Added kotlin-gradle-plugin classpath to android/build.gradle.');
  }
  const gsPathRoot = path.join(ANDROID_DIR, 'app', 'google-services.json');
  if (fs.existsSync(gsPathRoot) && !rootGradle.includes('com.google.gms:google-services')) {
    rootGradle = rootGradle.replace(
      /(classpath\s+'com\.android\.tools\.build:gradle:[^']+')/,
      `$1\n        classpath "com.google.gms:google-services:4.4.2"`
    );
    rootChanged = true;
    console.log('Added com.google.gms:google-services classpath to android/build.gradle.');
  }
  if (rootChanged) {
    fs.writeFileSync(ROOT_GRADLE_PATH, rootGradle, 'utf8');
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
