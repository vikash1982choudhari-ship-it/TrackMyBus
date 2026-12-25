import { APP_VERSION } from './version.ts';

export const BRAND = {
  name: 'TrackMyBus',
  tagline: 'Live School Bus Tracking',
  version: APP_VERSION.versionName,
  logoSrc: '/trackmybus-logo.svg',
  logoAlt: 'TrackMyBus official yellow school bus inside blue location pin logo',
  colors: {
    blue: '#1D4ED8',
    deepBlue: '#1E3A8A',
    yellow: '#FACC15',
    white: '#FFFFFF',
  },
  assets: [
    {
      label: 'Vector Master Logo (SVG)',
      href: '/trackmybus-logo.svg',
      size: 'Scalable',
      usage: 'Web headers, print badges, and vector exports',
    },
    {
      label: 'Android / PWA Icon (192px)',
      href: '/pwa-192x192.png',
      size: '192 × 192 PNG',
      usage: 'Home screen launcher icon',
    },
    {
      label: 'High-Res App Icon (512px)',
      href: '/pwa-512x512.png',
      size: '512 × 512 PNG',
      usage: 'Play Store listing & web splash screen',
    },
    {
      label: 'Android Adaptive Maskable Icon',
      href: '/pwa-maskable-512x512.png',
      size: '512 × 512 PNG',
      usage: 'Circle/squircle safe-zone icon for Android 12+',
    },
    {
      label: 'Adaptive Foreground Layer',
      href: '/android-adaptive-foreground.png',
      size: '432 × 432 PNG',
      usage: 'Android Studio mipmap foreground asset',
    },
    {
      label: 'Apple Touch Icon',
      href: '/apple-touch-icon.png',
      size: '180 × 180 PNG',
      usage: 'iOS Safari Add to Home Screen icon',
    },
  ],
} as const;
