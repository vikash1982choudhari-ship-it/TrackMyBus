import fs from 'node:fs';
import path from 'node:path';

export interface FirebaseAuthSyncResult {
  configured: boolean;
  enabled: boolean;
  synced: boolean;
  created?: boolean;
  verified?: boolean;
  firebaseUid?: string;
  errorCode?: string;
  errorMessage?: string;
  checkedAt: string;
}

interface FirebaseClientConfig {
  apiKey?: string;
  projectId?: string;
  authDomain?: string;
}

let cachedConfig: FirebaseClientConfig | null | undefined;
let lastSyncResult: FirebaseAuthSyncResult = {
  configured: false,
  enabled: false,
  synced: false,
  checkedAt: new Date().toISOString(),
};

function loadFirebaseClientConfig(): FirebaseClientConfig | null {
  if (cachedConfig !== undefined) return cachedConfig;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) {
      cachedConfig = null;
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseClientConfig;
    if (!raw?.apiKey || !raw?.projectId) {
      cachedConfig = null;
      return null;
    }
    cachedConfig = raw;
    return raw;
  } catch {
    cachedConfig = null;
    return null;
  }
}

export function userIdToFirebaseEmail(rawUserId: string): string {
  const cleaned = rawUserId.trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    return cleaned;
  }
  const safeLocal = cleaned.replace(/[^a-z0-9._-]/g, '-');
  return `${safeLocal}@accounts.trackmybus.app`;
}

export function getLastFirebaseAuthSyncResult(): FirebaseAuthSyncResult {
  return lastSyncResult;
}

async function identityToolkitCall(
  endpoint: 'accounts:signUp' | 'accounts:signInWithPassword',
  apiKey: string,
  email: string,
  password: string
): Promise<{
  ok: boolean;
  status: number;
  localId?: string;
  idToken?: string;
  errorCode?: string;
}> {
  const url = `https://identitytoolkit.googleapis.com/v1/${endpoint}?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    localId?: string;
    idToken?: string;
    error?: { message?: string };
  };
  if (res.ok && data.localId) {
    return { ok: true, status: res.status, localId: data.localId, idToken: data.idToken };
  }
  return {
    ok: false,
    status: res.status,
    errorCode: data.error?.message || `HTTP_${res.status}`,
  };
}

function describeFirebaseAuthError(code: string | undefined): string {
  switch (code) {
    case 'PASSWORD_LOGIN_DISABLED':
    case 'OPERATION_NOT_ALLOWED':
      return 'Email/Password sign-in is disabled in Firebase Console (Authentication -> Sign-in method -> Email/Password).';
    case 'ADMIN_ONLY_OPERATION':
      return 'Firebase Auth public sign-up is restricted to admin-only mode. Enable Email/Password sign-up or configure a Firebase Admin service account.';
    case 'CONFIGURATION_NOT_FOUND':
      return 'Firebase Authentication is not initialized yet for this project.';
    case 'INVALID_LOGIN_CREDENTIALS':
    case 'INVALID_PASSWORD':
    case 'EMAIL_NOT_FOUND':
      return 'Firebase Authentication credentials did not match the existing account.';
    case 'TOO_MANY_ATTEMPTS_TRY_LATER':
      return 'Too many Firebase Authentication attempts. Please try again later.';
    default:
      return code ? `Firebase Authentication error: ${code}` : 'Firebase Authentication request failed.';
  }
}

export async function ensureSuperAdminInFirebaseAuth(
  rawUserId: string,
  password: string
): Promise<FirebaseAuthSyncResult> {
  const checkedAt = new Date().toISOString();
  const cfg = loadFirebaseClientConfig();
  if (!cfg?.apiKey) {
    lastSyncResult = {
      configured: false,
      enabled: false,
      synced: false,
      errorCode: 'FIREBASE_CONFIG_MISSING',
      errorMessage: 'firebase-applet-config.json is missing or incomplete.',
      checkedAt,
    };
    return lastSyncResult;
  }

  if (!rawUserId.trim() || !password) {
    lastSyncResult = {
      configured: true,
      enabled: false,
      synced: false,
      errorCode: 'ENV_VARS_MISSING',
      errorMessage: 'SUPER_ADMIN_USER_ID or SUPER_ADMIN_PASSCODE/SUPER_ADMIN_PASSWORD is missing.',
      checkedAt,
    };
    return lastSyncResult;
  }

  const email = userIdToFirebaseEmail(rawUserId);

  try {
    // Attempt 1: Sign in first (idempotent check if account already exists)
    const signIn = await identityToolkitCall('accounts:signInWithPassword', cfg.apiKey, email, password);
    if (signIn.ok && signIn.localId) {
      lastSyncResult = {
        configured: true,
        enabled: true,
        synced: true,
        created: false,
        verified: true,
        firebaseUid: signIn.localId,
        checkedAt,
      };
      return lastSyncResult;
    }

    if (signIn.errorCode === 'PASSWORD_LOGIN_DISABLED' || signIn.errorCode === 'OPERATION_NOT_ALLOWED' || signIn.errorCode === 'CONFIGURATION_NOT_FOUND') {
      lastSyncResult = {
        configured: true,
        enabled: false,
        synced: false,
        errorCode: signIn.errorCode,
        errorMessage: describeFirebaseAuthError(signIn.errorCode),
        checkedAt,
      };
      return lastSyncResult;
    }

    // Attempt 2: Create the account in Firebase Authentication if it does not exist yet
    const signUp = await identityToolkitCall('accounts:signUp', cfg.apiKey, email, password);
    if (signUp.ok && signUp.localId) {
      lastSyncResult = {
        configured: true,
        enabled: true,
        synced: true,
        created: true,
        verified: true,
        firebaseUid: signUp.localId,
        checkedAt,
      };
      return lastSyncResult;
    }

    const code = signUp.errorCode || signIn.errorCode;
    lastSyncResult = {
      configured: true,
      enabled: code !== 'PASSWORD_LOGIN_DISABLED' && code !== 'OPERATION_NOT_ALLOWED' && code !== 'CONFIGURATION_NOT_FOUND',
      synced: false,
      errorCode: code,
      errorMessage: describeFirebaseAuthError(code),
      checkedAt,
    };
    return lastSyncResult;
  } catch (err) {
    lastSyncResult = {
      configured: true,
      enabled: false,
      synced: false,
      errorCode: 'NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Unable to reach Firebase Authentication.',
      checkedAt,
    };
    return lastSyncResult;
  }
}

export async function verifyWithFirebaseAuth(
  rawUserId: string,
  password: string
): Promise<{ attempted: boolean; verified: boolean; firebaseUid?: string; errorCode?: string }> {
  const cfg = loadFirebaseClientConfig();
  if (!cfg?.apiKey) return { attempted: false, verified: false, errorCode: 'FIREBASE_CONFIG_MISSING' };
  const email = userIdToFirebaseEmail(rawUserId);
  try {
    const res = await identityToolkitCall('accounts:signInWithPassword', cfg.apiKey, email, password);
    if (res.ok && res.localId) {
      return { attempted: true, verified: true, firebaseUid: res.localId };
    }
    return { attempted: true, verified: false, errorCode: res.errorCode };
  } catch {
    return { attempted: true, verified: false, errorCode: 'NETWORK_ERROR' };
  }
}
