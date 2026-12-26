import { fetchPushStatus, registerPushDeviceToken } from './authClient.ts';
import { isNativePlatform } from '../config/runtime.ts';

export interface PushSetupState {
  serverConfigured: boolean;
  serverMode: string;
  permission: NotificationPermission | 'unsupported';
  platform: 'android' | 'web';
  registered: boolean;
  message: string;
}

/**
 * Inspects real backend FCM readiness & device notification permission honestly.
 * Never simulates push delivery when FCM_SERVER_KEY / FCM_SERVICE_ACCOUNT_JSON is missing.
 */
export async function getPushNotificationState(): Promise<PushSetupState> {
  const platform: 'android' | 'web' = isNativePlatform() ? 'android' : 'web';
  const permission: NotificationPermission | 'unsupported' =
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported';

  try {
    const status = await fetchPushStatus();
    if (!status.configured) {
      return {
        serverConfigured: false,
        serverMode: status.mode,
        permission,
        platform,
        registered: false,
        message: 'Server FCM credentials configured nahi hain — abhi sirf in-app notifications active hain.',
      };
    }
    return {
      serverConfigured: true,
      serverMode: status.mode,
      permission,
      platform,
      registered: permission === 'granted',
      message:
        permission === 'granted'
          ? 'Push notification permission granted.'
          : 'Push notifications enable karne ke liye device permission allow karein.',
    };
  } catch {
    return {
      serverConfigured: false,
      serverMode: 'unreachable',
      permission,
      platform,
      registered: false,
      message: 'Push status check nahi ho saka.',
    };
  }
}

/**
 * Requests notification permission and registers a Web/Native push token with backend when available.
 */
export async function requestAndRegisterPushNotifications(): Promise<{
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  registered: boolean;
  message: string;
}> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      ok: false,
      permission: 'unsupported',
      registered: false,
      message: 'Is browser/device par push notifications supported nahi hain.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      registered: false,
      message: 'Notification permission deny ki gayi hai.',
    };
  }

  const platform: 'android' | 'web' = isNativePlatform() ? 'android' : 'web';
  const vapidPublicKey = (import.meta.env.VITE_FCM_VAPID_KEY as string | undefined) || '';

  // Register real Web Push subscription if SW + VAPID key exist
  if (!isNativePlatform() && 'serviceWorker' in navigator && vapidPublicKey.trim()) {
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: vapidPublicKey.trim(),
        });
      }
      const tokenStr = JSON.stringify(sub.toJSON());
      await registerPushDeviceToken({
        token: tokenStr,
        platform: 'web',
        deviceLabel: navigator.userAgent.slice(0, 60),
      });
      return {
        ok: true,
        permission,
        registered: true,
        message: 'Web push subscription registered with TrackMyBus server.',
      };
    } catch (err) {
      return {
        ok: false,
        permission,
        registered: false,
        message: err instanceof Error ? err.message : 'Push subscription register nahi ho saki.',
      };
    }
  }

  // Native Capacitor FCM plugin check (when built with google-services.json)
  const capPush = (
    window as unknown as {
      Capacitor?: {
        Plugins?: {
          PushNotifications?: {
            requestPermissions?: () => Promise<{ receive: string }>;
            register?: () => Promise<void>;
          };
        };
      };
    }
  ).Capacitor?.Plugins?.PushNotifications;

  if (isNativePlatform() && capPush?.register) {
    try {
      await capPush.requestPermissions?.();
      await capPush.register();
      return {
        ok: true,
        permission,
        registered: true,
        message: 'Native Android FCM registration triggered.',
      };
    } catch (err) {
      return {
        ok: false,
        permission,
        registered: false,
        message: err instanceof Error ? err.message : 'Native FCM registration failed.',
      };
    }
  }

  return {
    ok: true,
    permission,
    registered: false,
    message:
      platform === 'web'
        ? 'Browser permission mil gayi, par background FCM ke liye VITE_FCM_VAPID_KEY aur server FCM secret zaroori hai.'
        : 'Android background FCM ke liye google-services.json aur server FCM secret zaroori hai.',
  };
}
