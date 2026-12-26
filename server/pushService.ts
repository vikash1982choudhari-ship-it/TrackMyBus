import crypto from 'node:crypto';

/**
 * Server-side Push Notification Dispatch Helper (FCM HTTP v1 + Legacy Fallback)
 * --------------------------------------------------------------------------
 * Reads FCM server credentials STRICTLY from process.env (never hardcoded).
 * Supported server env vars (configure in Render / Cloud Host / AI Studio Secrets):
 *   - FCM_SERVICE_ACCOUNT_JSON (Recommended — Firebase HTTP v1 API via RS256 OAuth2 JWT)
 *   - FCM_SERVER_KEY (Optional legacy fallback; deprecated by Firebase)
 *
 * When credentials are not configured in this environment, dispatch records
 * are persisted with deliveryStatus: 'credentials_missing' — never faking delivery.
 */

export type PushCategory =
  | 'boarding'
  | 'drop'
  | 'approaching'
  | 'delay'
  | 'sos'
  | 'early_leave'
  | 'stop_change';

export interface StoredPushToken {
  id: string;
  schoolId: string;
  userId: string;
  role: string;
  token: string;
  platform: 'android' | 'web' | 'ios';
  deviceLabel?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PushDispatchRecord {
  id: string;
  schoolId: string;
  category: PushCategory;
  title: string;
  body: string;
  targetUserIds: string[];
  deviceCount: number;
  deliveryStatus: 'sent' | 'partial' | 'credentials_missing' | 'no_devices' | 'failed';
  errorMessage?: string;
  createdAt: string;
}

interface ParsedServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let cachedV1Token: { accessToken: string; expiresAtMs: number; clientEmail: string } | null = null;

function parseServiceAccountFromEnv(): ParsedServiceAccount | null {
  const raw = (process.env.FCM_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    // Supports either raw JSON or base64-encoded JSON secret
    const jsonText = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonText) as Partial<ParsedServiceAccount>;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) return null;
    return {
      project_id: String(parsed.project_id).trim(),
      client_email: String(parsed.client_email).trim(),
      private_key: String(parsed.private_key).replace(/\\n/g, '\n'),
      token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token',
    };
  } catch {
    return null;
  }
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getFcmV1AccessToken(sa: ParsedServiceAccount): Promise<string> {
  const nowMs = Date.now();
  if (
    cachedV1Token &&
    cachedV1Token.clientEmail === sa.client_email &&
    cachedV1Token.expiresAtMs - 60_000 > nowMs
  ) {
    return cachedV1Token.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const unsignedJwt = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  signer.end();
  const signature = base64UrlEncode(signer.sign(sa.private_key));
  const assertion = `${unsignedJwt}.${signature}`;

  const tokenRes = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  if (!tokenRes.ok) {
    throw new Error(`OAuth2 token exchange failed with HTTP ${tokenRes.status}.`);
  }
  const tokenData = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!tokenData.access_token) {
    throw new Error('OAuth2 token response missing access_token.');
  }

  const expiresInSec = Number(tokenData.expires_in || 3600);
  cachedV1Token = {
    accessToken: tokenData.access_token,
    expiresAtMs: nowMs + expiresInSec * 1000,
    clientEmail: sa.client_email,
  };
  return tokenData.access_token;
}

export function getPushConfigurationStatus(): {
  configured: boolean;
  mode: 'fcm_v1_configured' | 'fcm_server_key' | 'unconfigured';
  missingEnvHint: string;
} {
  const sa = parseServiceAccountFromEnv();
  if (sa) {
    return {
      configured: true,
      mode: 'fcm_v1_configured',
      missingEnvHint: '',
    };
  }
  const serverKey = (process.env.FCM_SERVER_KEY || '').trim();
  if (serverKey) {
    return { configured: true, mode: 'fcm_server_key', missingEnvHint: '' };
  }
  const rawSa = (process.env.FCM_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawSa) {
    return {
      configured: false,
      mode: 'unconfigured',
      missingEnvHint: 'FCM_SERVICE_ACCOUNT_JSON is set but invalid JSON or missing project_id/client_email/private_key.',
    };
  }
  return {
    configured: false,
    mode: 'unconfigured',
    missingEnvHint: 'Set FCM_SERVICE_ACCOUNT_JSON (recommended HTTP v1) or FCM_SERVER_KEY in server environment secrets to deliver background push notifications to locked phones.',
  };
}

export async function dispatchFcmPush(params: {
  schoolId: string;
  category: PushCategory;
  title: string;
  body: string;
  targetUserIds: string[];
  tokens: StoredPushToken[];
  data?: Record<string, string>;
}): Promise<PushDispatchRecord> {
  const id = `push_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const createdAt = new Date().toISOString();
  const uniqueTokens = Array.from(new Set(params.tokens.map((t) => t.token).filter(Boolean)));

  if (uniqueTokens.length === 0) {
    return {
      id,
      schoolId: params.schoolId,
      category: params.category,
      title: params.title,
      body: params.body,
      targetUserIds: params.targetUserIds,
      deviceCount: 0,
      deliveryStatus: 'no_devices',
      createdAt,
    };
  }

  // 1. Preferred: FCM HTTP v1 API via Service Account JSON
  const sa = parseServiceAccountFromEnv();
  if (sa) {
    try {
      const accessToken = await getFcmV1AccessToken(sa);
      const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
      const highPriority = params.category === 'sos' || params.category === 'early_leave';
      const dataStrings: Record<string, string> = {
        category: params.category,
        schoolId: params.schoolId,
      };
      for (const [k, v] of Object.entries(params.data || {})) {
        dataStrings[k] = String(v);
      }

      let successCount = 0;
      let failureCount = 0;
      let lastErr = '';
      for (const deviceToken of uniqueTokens) {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            message: {
              token: deviceToken,
              notification: {
                title: params.title,
                body: params.body,
              },
              data: dataStrings,
              android: {
                priority: highPriority ? 'HIGH' : 'NORMAL',
                notification: {
                  channel_id: highPriority ? 'trackmybus_alerts' : 'trackmybus_updates',
                  sound: highPriority ? 'default' : undefined,
                },
              },
            },
          }),
        });
        if (res.ok) {
          successCount++;
        } else {
          failureCount++;
          lastErr = `FCM v1 HTTP ${res.status}`;
        }
      }

      const deliveryStatus =
        successCount > 0 && failureCount === 0
          ? 'sent'
          : successCount > 0 && failureCount > 0
          ? 'partial'
          : 'failed';

      return {
        id,
        schoolId: params.schoolId,
        category: params.category,
        title: params.title,
        body: params.body,
        targetUserIds: params.targetUserIds,
        deviceCount: uniqueTokens.length,
        deliveryStatus,
        errorMessage: failureCount > 0 ? `${failureCount}/${uniqueTokens.length} failed (${lastErr})` : undefined,
        createdAt,
      };
    } catch (err) {
      return {
        id,
        schoolId: params.schoolId,
        category: params.category,
        title: params.title,
        body: params.body,
        targetUserIds: params.targetUserIds,
        deviceCount: uniqueTokens.length,
        deliveryStatus: 'failed',
        errorMessage: err instanceof Error ? err.message : 'FCM HTTP v1 dispatch error.',
        createdAt,
      };
    }
  }

  // 2. Legacy fallback: FCM_SERVER_KEY (only if explicitly provided)
  const serverKey = (process.env.FCM_SERVER_KEY || '').trim();
  if (!serverKey) {
    return {
      id,
      schoolId: params.schoolId,
      category: params.category,
      title: params.title,
      body: params.body,
      targetUserIds: params.targetUserIds,
      deviceCount: uniqueTokens.length,
      deliveryStatus: 'credentials_missing',
      errorMessage: 'Server FCM credentials not configured; stored notification for in-app delivery.',
      createdAt,
    };
  }

  try {
    const upstream = await fetch('https://fcm.googleapis.com/fcm/send', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `key=${serverKey}`,
      },
      body: JSON.stringify({
        registration_ids: uniqueTokens,
        priority: params.category === 'sos' || params.category === 'early_leave' ? 'high' : 'normal',
        notification: {
          title: params.title,
          body: params.body,
          sound: params.category === 'sos' ? 'default' : undefined,
        },
        data: {
          category: params.category,
          schoolId: params.schoolId,
          ...(params.data || {}),
        },
      }),
    });

    if (!upstream.ok) {
      return {
        id,
        schoolId: params.schoolId,
        category: params.category,
        title: params.title,
        body: params.body,
        targetUserIds: params.targetUserIds,
        deviceCount: uniqueTokens.length,
        deliveryStatus: 'failed',
        errorMessage: `FCM responded with HTTP ${upstream.status}.`,
        createdAt,
      };
    }

    const body = (await upstream.json().catch(() => ({}))) as { success?: number; failure?: number };
    const successCount = Number(body.success || 0);
    const failureCount = Number(body.failure || 0);
    const deliveryStatus =
      successCount > 0 && failureCount === 0
        ? 'sent'
        : successCount > 0 && failureCount > 0
        ? 'partial'
        : 'failed';

    return {
      id,
      schoolId: params.schoolId,
      category: params.category,
      title: params.title,
      body: params.body,
      targetUserIds: params.targetUserIds,
      deviceCount: uniqueTokens.length,
      deliveryStatus,
      createdAt,
    };
  } catch (err) {
    return {
      id,
      schoolId: params.schoolId,
      category: params.category,
      title: params.title,
      body: params.body,
      targetUserIds: params.targetUserIds,
      deviceCount: uniqueTokens.length,
      deliveryStatus: 'failed',
      errorMessage: err instanceof Error ? err.message : 'Network error calling FCM.',
      createdAt,
    };
  }
}
