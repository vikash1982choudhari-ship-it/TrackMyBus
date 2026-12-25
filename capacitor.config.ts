import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.trackmybus.app',
  appName: 'TrackMyBus',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    CapacitorUpdater: {
      // Self-hosted GitHub Releases OTA mode — no Capgo cloud server or paid key required.
      // Updates are checked via src/lib/otaUpdater.ts against Cloudflare Pages /ota/manifest.json.
      autoUpdate: 'off',
      statsUrl: '',
      resetWhenUpdate: true,
      autoDeleteFailed: true,
      autoDeletePrevious: true,
      // If a newly applied web bundle fails to call notifyAppReady() within 10s,
      // native wrapper automatically rolls back to the last known working bundle.
      appReadyTimeout: 10000,
      responseTimeout: 30,
    },
  },
};

export default config;
