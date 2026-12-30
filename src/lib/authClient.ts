import {
  apiUrl,
  getApiConfigError,
  getApiCredentialsMode,
  getApiDiagnosticTarget,
  isNativePlatform,
} from '../config/runtime.ts';

export type AppAuthRole =
  | 'super_admin'
  | 'school_owner'
  | 'principal'
  | 'admin'
  | 'teacher'
  | 'driver'
  | 'conductor'
  | 'school_staff'
  | 'parent';

export interface AuthUser {
  userId: string;
  displayName: string;
  role: AppAuthRole;
  schoolId: string;
  schoolName?: string;
  schoolCode?: string;
  schoolLogoUrl?: string;
  permissions: string[];
  status: 'active' | 'suspended';
  linkedEntityId?: string;
  email?: string;
  phone?: string;
  mustChangePassword: boolean;
  resetRequestedAt?: string;
  hasActiveResetCode: boolean;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuthStatusResponse {
  needsSuperAdminSetup: boolean;
  envSuperAdminConfigured: boolean;
  needsAdminSetup: boolean;
  envAdminConfigured: boolean;
  totalAccounts: number;
}

export interface SuperAdminStatusResponse {
  needsSetup: boolean;
  envConfigured: boolean;
}

export interface IssuedResetCodeResponse {
  userId: string;
  resetCode: string;
  expiresAt: string;
  user: AuthUser;
}

export interface PlatformAuditLogItem {
  id: string;
  schoolId: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

export interface RetiredUserRecord {
  userId: string;
  displayUserId: string;
  displayName: string;
  role: AppAuthRole;
  schoolId: string;
  linkedEntityId?: string;
  deletedAt: string;
  deletedByUserId: string;
  deletedByRole: AppAuthRole;
  childRecordsPreserved?: boolean;
}

export interface SchoolSubscriptionInfo {
  schoolId: string;
  plan: 'starter' | 'standard' | 'enterprise';
  status: 'active' | 'trial' | 'past_due' | 'cancelled';
  maxBuses: number;
  maxStudents: number;
  monthlyFeeInr: number;
  renewalDate: string;
  updatedAt: string;
}

export interface ManagedSchool {
  schoolId: string;
  name: string;
  code: string;
  address: string;
  city: string;
  state: string;
  contactNumber: string;
  email?: string;
  logoUrl?: string;
  principalName: string;
  principalEmail?: string;
  principalUserId: string;
  status: 'active' | 'inactive' | 'suspended';
  campusLat: number;
  campusLng: number;
  createdAt: string;
  updatedAt: string;
  subscription: SchoolSubscriptionInfo | null;
  counts: {
    students: number;
    parents: number;
    buses: number;
    drivers: number;
    conductors: number;
    routes: number;
    activeTrips: number;
    openAlerts: number;
    userAccounts: number;
    staff: number;
  };
}

export interface PlatformSettings {
  activeProvider: 'osm' | 'google';
  defaultProvider: 'osm' | 'google';
  routingProvider: 'osrm' | 'google' | 'direct';
  osmTileUrl: string;
  osmAttribution: string;
  osrmBaseUrl: string;
  autoFallbackToOsm: boolean;
  allowSchoolMapOverride: boolean;
  googleDailyLimit: number;
  googleMonthlyLimit: number;
  googleAlertThresholdPct: number;
  maintenanceBanner: string;
  updatedAt: string;
  updatedByUserId?: string;
}

export interface SuperAdminOverview {
  totals: {
    totalSchools: number;
    activeSchools: number;
    totalStudents: number;
    totalBuses: number;
    totalDrivers: number;
    totalConductors: number;
    totalRoutes: number;
    activeTrips: number;
    openAlerts: number;
    totalUserAccounts: number;
    pendingRegistrationRequests?: number;
  };
  schools: ManagedSchool[];
  platformSettings: PlatformSettings;
}

export interface SchoolRegistrationRequestItem {
  requestId: string;
  schoolName: string;
  schoolCode: string;
  address: string;
  city: string;
  state: string;
  contactNumber: string;
  schoolEmail?: string;
  principalName: string;
  principalEmail: string;
  principalPhone?: string;
  principalUserId: string;
  campusLat: number;
  campusLng: number;
  notes?: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewNote?: string;
  approvedSchoolId?: string;
  reviewedByUserId?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export const ALLOWED_AUTH_ROLES = new Set<AppAuthRole>([
  'super_admin',
  'school_owner',
  'principal',
  'admin',
  'teacher',
  'driver',
  'conductor',
  'school_staff',
  'parent',
]);

export function isAllowedAuthRole(role: unknown): role is AppAuthRole {
  return typeof role === 'string' && ALLOWED_AUTH_ROLES.has(role as AppAuthRole);
}

export function isValidAuthUser(candidate: unknown): candidate is AuthUser {
  if (!candidate || typeof candidate !== 'object') return false;
  const u = candidate as Record<string, unknown>;
  return (
    typeof u.userId === 'string' &&
    u.userId.trim().length > 0 &&
    isAllowedAuthRole(u.role)
  );
}

export function assertValidAuthUser(candidate: unknown, context: string): AuthUser {
  if (!isValidAuthUser(candidate)) {
    throw new Error(
      `Invalid authentication response from server during ${context}. Please verify your backend URL (VITE_API_BASE_URL) and try again.`
    );
  }
  return candidate;
}

// Web sessions keep Bearer tokens strictly in JS memory + HttpOnly cookies.
// On native Capacitor Android/iOS WebViews (where third-party cookies are blocked),
// persist the opaque session token so app resume / OS process recreation preserves login
// until the user explicitly logs out or the server invalidates the token.
const NATIVE_SESSION_STORAGE_KEY = 'tmb_native_session_v1';
let inMemoryAccessToken: string | null = null;

function readNativeSessionToken(): string | null {
  if (!isNativePlatform() || typeof localStorage === 'undefined') return null;
  try {
    const val = localStorage.getItem(NATIVE_SESSION_STORAGE_KEY);
    return typeof val === 'string' && val.trim().length > 0 ? val : null;
  } catch {
    return null;
  }
}

function setSessionToken(token: string | null): void {
  inMemoryAccessToken = token && token.trim().length > 0 ? token : null;
  if (!isNativePlatform() || typeof localStorage === 'undefined') return;
  try {
    if (inMemoryAccessToken) {
      localStorage.setItem(NATIVE_SESSION_STORAGE_KEY, inMemoryAccessToken);
    } else {
      localStorage.removeItem(NATIVE_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function clearMemoryToken(): void {
  setSessionToken(null);
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const configError = getApiConfigError();
  if (configError) {
    throw new Error(configError);
  }

  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'TrackMyBus');
  if (inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  let res: Response;
  const isAuthCall =
    path.startsWith('/api/auth/login') ||
    path.startsWith('/api/super-admin/login') ||
    path.startsWith('/api/auth/session');
  const timeoutMs = isAuthCall ? 45000 : 20000;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && typeof setTimeout === 'function'
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
  try {
    res = await fetch(apiUrl(path), {
      ...init,
      headers,
      credentials: getApiCredentialsMode(),
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('No internet connection. Please check mobile data or Wi-Fi and try again.');
    }
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(
        `Backend server (${getApiDiagnosticTarget()}) timed out after ${Math.round(timeoutMs / 1000)}s. If running on a free tier, wait a moment and try again.`
      );
    }
    throw new Error(
      `Unable to reach TrackMyBus backend (${getApiDiagnosticTarget()}). Verify the HTTPS backend URL, CORS policy, and network connection.`
    );
  } finally {
    if (timer) clearTimeout(timer);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const isJson = contentType.includes('application/json');
  if (!isJson) {
    if (!res.ok) {
      throw new Error(`Server error (${res.status}) from ${getApiDiagnosticTarget()}. Please try again later.`);
    }
    throw new Error(
      `TrackMyBus backend (${getApiDiagnosticTarget()}) returned an unexpected non-JSON response (HTML). This usually means VITE_API_BASE_URL is missing, pointing to the wrong server, or redirecting to a login page.`
    );
  }

  const payload = (await res.json().catch(() => null)) as ({ error?: string } & T) | null;
  if (!payload || typeof payload !== 'object') {
    throw new Error(
      `Invalid response payload from server (${res.status}). Please verify backend configuration.`
    );
  }
  if (!res.ok) {
    throw new Error(payload.error || `Request failed (${res.status})`);
  }
  return payload;
}

// Standard auth
export async function fetchAuthStatus(): Promise<AuthStatusResponse> {
  return apiRequest<AuthStatusResponse>('/api/auth/status');
}

export async function bootstrapFirstAdmin(input: {
  userId: string;
  displayName: string;
  password: string;
  email?: string;
}): Promise<AuthUser> {
  const data = await apiRequest<{ user?: unknown; accessToken?: string }>('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const user = assertValidAuthUser(data.user, 'admin setup');
  setSessionToken(typeof data.accessToken === 'string' ? data.accessToken : null);
  return user;
}

export async function loginWithCredentials(userId: string, password: string): Promise<AuthUser> {
  const data = await apiRequest<{ user?: unknown; accessToken?: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  });
  const user = assertValidAuthUser(data.user, 'login');
  setSessionToken(typeof data.accessToken === 'string' && data.accessToken ? data.accessToken : null);
  return user;
}

export async function restoreSession(): Promise<AuthUser | null> {
  if (!inMemoryAccessToken) {
    const persisted = readNativeSessionToken();
    if (persisted) {
      inMemoryAccessToken = persisted;
    }
  }
  try {
    const data = await apiRequest<{ user?: unknown }>('/api/auth/session');
    if (!isValidAuthUser(data.user)) {
      setSessionToken(null);
      return null;
    }
    return data.user;
  } catch {
    setSessionToken(null);
    return null;
  }
}

export async function logoutSession(): Promise<void> {
  try {
    await apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  } finally {
    setSessionToken(null);
  }
}

export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string
): Promise<AuthUser> {
  const data = await apiRequest<{ user?: unknown }>('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  return assertValidAuthUser(data.user, 'password change');
}

// Hidden Super Admin auth APIs
export async function fetchSuperAdminStatus(): Promise<SuperAdminStatusResponse> {
  return apiRequest<SuperAdminStatusResponse>('/api/super-admin/status');
}

export async function bootstrapSuperAdmin(input: {
  userId: string;
  displayName: string;
  password: string;
  email?: string;
}): Promise<AuthUser> {
  const data = await apiRequest<{ user?: unknown; accessToken?: string }>('/api/super-admin/bootstrap', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const user = assertValidAuthUser(data.user, 'super admin setup');
  setSessionToken(typeof data.accessToken === 'string' ? data.accessToken : null);
  return user;
}

export async function loginAsSuperAdmin(userId: string, password: string): Promise<AuthUser> {
  const data = await apiRequest<{ user?: unknown; accessToken?: string }>('/api/super-admin/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  });
  const user = assertValidAuthUser(data.user, 'super admin login');
  setSessionToken(typeof data.accessToken === 'string' ? data.accessToken : null);
  return user;
}

// Super Admin Platform Management APIs
export async function fetchSuperAdminOverview(): Promise<SuperAdminOverview> {
  return apiRequest<SuperAdminOverview>('/api/super-admin/overview');
}

export async function createSchoolWithPrincipal(input: {
  name: string;
  code: string;
  address: string;
  city: string;
  state: string;
  contactNumber: string;
  email?: string;
  logoUrl?: string;
  principalName: string;
  principalEmail: string;
  principalUserId: string;
  principalPassword: string;
  plan?: 'starter' | 'standard' | 'enterprise';
}): Promise<{ school: ManagedSchool; principal: AuthUser }> {
  return apiRequest<{ school: ManagedSchool; principal: AuthUser }>('/api/super-admin/schools', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateManagedSchool(
  schoolId: string,
  patch: Partial<{
    name: string;
    code: string;
    address: string;
    city: string;
    state: string;
    contactNumber: string;
    email: string;
    logoUrl: string;
    principalName: string;
    principalEmail: string;
    status: 'active' | 'inactive' | 'suspended';
    plan: 'starter' | 'standard' | 'enterprise';
    subscriptionStatus: 'active' | 'trial' | 'past_due' | 'cancelled';
    maxBuses: number;
    maxStudents: number;
    monthlyFeeInr: number;
    renewalDate: string;
  }>
): Promise<ManagedSchool> {
  const data = await apiRequest<{ school: ManagedSchool }>(
    `/api/super-admin/schools/${encodeURIComponent(schoolId)}`,
    { method: 'PATCH', body: JSON.stringify(patch) }
  );
  return data.school;
}

export async function issuePrincipalResetCode(schoolId: string): Promise<IssuedResetCodeResponse> {
  return apiRequest<IssuedResetCodeResponse>(
    `/api/super-admin/schools/${encodeURIComponent(schoolId)}/principal-reset`,
    { method: 'POST' }
  );
}

export async function savePlatformSettings(
  patch: Partial<PlatformSettings>
): Promise<PlatformSettings> {
  const data = await apiRequest<{ settings: PlatformSettings }>(
    '/api/super-admin/platform-settings',
    { method: 'PUT', body: JSON.stringify(patch) }
  );
  return data.settings;
}

export async function fetchSystemAuditLogs(schoolId?: string): Promise<PlatformAuditLogItem[]> {
  const qs = schoolId ? `?schoolId=${encodeURIComponent(schoolId)}` : '';
  const data = await apiRequest<{ logs: PlatformAuditLogItem[] }>(`/api/super-admin/audit-logs${qs}`);
  return data.logs;
}

// School Registration Request APIs (Public submission + Super Admin review)
export async function submitSchoolRegistrationRequest(input: {
  schoolName: string;
  schoolCode: string;
  address: string;
  city: string;
  state: string;
  contactNumber: string;
  schoolEmail?: string;
  principalName: string;
  principalEmail: string;
  principalPhone?: string;
  principalUserId: string;
  principalPassword: string;
  notes?: string;
}): Promise<{ request: SchoolRegistrationRequestItem; message: string }> {
  return apiRequest<{ request: SchoolRegistrationRequestItem; message: string }>(
    '/api/schools/register-request',
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export async function fetchRegistrationRequests(): Promise<SchoolRegistrationRequestItem[]> {
  const data = await apiRequest<{ requests: SchoolRegistrationRequestItem[] }>(
    '/api/super-admin/registration-requests'
  );
  return data.requests;
}

export async function approveRegistrationRequest(
  requestId: string,
  options: { plan?: 'starter' | 'standard' | 'enterprise'; reviewNote?: string } = {}
): Promise<{
  request: SchoolRegistrationRequestItem;
  school: ManagedSchool;
  principal: AuthUser;
}> {
  return apiRequest(
    `/api/super-admin/registration-requests/${encodeURIComponent(requestId)}/approve`,
    { method: 'POST', body: JSON.stringify(options) }
  );
}

export async function rejectRegistrationRequest(
  requestId: string,
  reviewNote?: string
): Promise<{ request: SchoolRegistrationRequestItem }> {
  return apiRequest(
    `/api/super-admin/registration-requests/${encodeURIComponent(requestId)}/reject`,
    { method: 'POST', body: JSON.stringify({ reviewNote: reviewNote || '' }) }
  );
}

export async function syncTenantMetrics(metrics: {
  students: number;
  parents: number;
  buses: number;
  drivers: number;
  conductors: number;
  routes: number;
  activeTrips: number;
  openAlerts: number;
}): Promise<void> {
  await apiRequest<{ ok: boolean }>('/api/tenant/metrics', {
    method: 'POST',
    body: JSON.stringify(metrics),
  });
}

// School-scoped User Account APIs
export async function listManagedUsers(schoolId?: string): Promise<AuthUser[]> {
  const qs = schoolId ? `?schoolId=${encodeURIComponent(schoolId)}` : '';
  const data = await apiRequest<{ users: AuthUser[] }>(`/api/admin/users${qs}`);
  return data.users;
}

export async function createManagedUser(input: {
  userId: string;
  displayName: string;
  role: AppAuthRole;
  schoolId?: string;
  password: string;
  linkedEntityId?: string;
  email?: string;
  phone?: string;
  mustChangePassword?: boolean;
}): Promise<AuthUser> {
  const data = await apiRequest<{ user?: unknown }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return assertValidAuthUser(data.user, 'create user');
}

export async function updateManagedUser(
  userId: string,
  patch: {
    displayName?: string;
    role?: AppAuthRole;
    status?: 'active' | 'suspended';
    linkedEntityId?: string;
    email?: string;
    phone?: string;
    newPassword?: string;
    mustChangePassword?: boolean;
  }
): Promise<AuthUser> {
  const data = await apiRequest<{ user?: unknown }>(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    { method: 'PATCH', body: JSON.stringify(patch) }
  );
  return assertValidAuthUser(data.user, 'update user');
}

export async function issueUserResetCode(userId: string): Promise<IssuedResetCodeResponse> {
  return apiRequest<IssuedResetCodeResponse>(
    `/api/admin/users/${encodeURIComponent(userId)}/issue-reset-code`,
    { method: 'POST' }
  );
}

export async function listRetiredUserIds(schoolId?: string): Promise<RetiredUserRecord[]> {
  const qs = schoolId ? `?schoolId=${encodeURIComponent(schoolId)}` : '';
  const data = await apiRequest<{ retiredUserIds: RetiredUserRecord[] }>(
    `/api/admin/retired-user-ids${qs}`
  );
  return data.retiredUserIds;
}

export async function fetchTenantAuditLogs(): Promise<PlatformAuditLogItem[]> {
  const data = await apiRequest<{ logs: PlatformAuditLogItem[] }>('/api/tenant/audit-logs');
  return data.logs;
}

export async function deleteManagedUser(
  userId: string
): Promise<{
  ok: boolean;
  retiredUserId?: string;
  preservedChildRecords?: boolean;
  schoolRecordsPreserved?: boolean;
}> {
  return apiRequest<{
    ok: boolean;
    retiredUserId?: string;
    preservedChildRecords?: boolean;
    schoolRecordsPreserved?: boolean;
  }>(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    { method: 'DELETE' }
  );
}

// ---------------- BACKUP & RESTORE (Super Admin only) ----------------

export interface BackupMetadata {
  backupFile: string;
  kind: 'backup' | 'pre-restore';
  sizeBytes: number;
  storesIncluded: string[];
  createdAt: string;
}

export interface BackupRestoreResponse {
  ok: boolean;
  restoredFrom: string;
  preRestoreSafetyBackup: string;
  restoredStores: string[];
  verification: {
    passed: boolean;
    accountsCount: number;
    retiredUserIdsCount: number;
    schoolsCount: number;
    earlyLeaveCount: number;
    stopChangeCount: number;
    verifiedAt: string;
  };
}

export async function createServerBackup(): Promise<{
  ok: boolean;
  backupFile: string;
  createdAt: string;
  storesIncluded: string[];
  totalBackups: number;
}> {
  return apiRequest('/api/super-admin/backup', { method: 'POST' });
}

export async function listServerBackups(): Promise<BackupMetadata[]> {
  const data = await apiRequest<{ ok: boolean; backups: BackupMetadata[] }>('/api/super-admin/backups');
  return data.backups || [];
}

export async function restoreServerBackup(backupFile: string): Promise<BackupRestoreResponse> {
  return apiRequest<BackupRestoreResponse>('/api/super-admin/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ backupFile, confirmRestore: true }),
  });
}

// ---------------- TEACHER EARLY LEAVE & SAFE HANDOVER ----------------

export async function fetchEarlyLeaveRequests(schoolId?: string): Promise<import('../types/models.ts').EarlyLeaveRequest[]> {
  const qs = schoolId ? `?schoolId=${encodeURIComponent(schoolId)}` : '';
  const data = await apiRequest<{ requests: import('../types/models.ts').EarlyLeaveRequest[] }>(
    `/api/school/early-leaves${qs}`
  );
  return data.requests || [];
}

export async function createEarlyLeaveRequest(input: {
  studentId: string;
  studentName: string;
  grade?: string;
  section?: string;
  busId?: string;
  parentUserId?: string;
  guardianName: string;
  guardianRelation: string;
  guardianPhone: string;
  idVerified: boolean;
  idVerificationNote?: string;
  pickupTime: string;
  reason: string;
  leaveDate: string;
}): Promise<import('../types/models.ts').EarlyLeaveRequest> {
  const data = await apiRequest<{ request: import('../types/models.ts').EarlyLeaveRequest }>(
    '/api/school/early-leaves',
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.request;
}

export async function reviewEarlyLeaveRequest(
  id: string,
  input: { status: 'approved' | 'handed_over' | 'rejected'; idVerified?: boolean; reviewNote?: string }
): Promise<import('../types/models.ts').EarlyLeaveRequest> {
  const data = await apiRequest<{ request: import('../types/models.ts').EarlyLeaveRequest }>(
    `/api/school/early-leaves/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(input) }
  );
  return data.request;
}

// ---------------- PARENT PERMANENT BUS STOP REQUEST / APPROVAL ----------------

export async function fetchStopChangeRequests(schoolId?: string): Promise<import('../types/models.ts').StopChangeRequest[]> {
  const qs = schoolId ? `?schoolId=${encodeURIComponent(schoolId)}` : '';
  const data = await apiRequest<{ requests: import('../types/models.ts').StopChangeRequest[] }>(
    `/api/school/stop-change-requests${qs}`
  );
  return data.requests || [];
}

export async function createStopChangeRequest(input: {
  studentId: string;
  studentName: string;
  currentPickupStopId: string;
  currentDropStopId: string;
  requestedPickupStopId: string;
  requestedPickupStopName: string;
  requestedDropStopId: string;
  requestedDropStopName: string;
  reason: string;
}): Promise<import('../types/models.ts').StopChangeRequest> {
  const data = await apiRequest<{ request: import('../types/models.ts').StopChangeRequest }>(
    '/api/school/stop-change-requests',
    { method: 'POST', body: JSON.stringify(input) }
  );
  return data.request;
}

export async function reviewStopChangeRequest(
  id: string,
  input: { status: 'approved' | 'rejected'; reviewNote?: string }
): Promise<import('../types/models.ts').StopChangeRequest> {
  const data = await apiRequest<{ request: import('../types/models.ts').StopChangeRequest }>(
    `/api/school/stop-change-requests/${encodeURIComponent(id)}`,
    { method: 'PATCH', body: JSON.stringify(input) }
  );
  return data.request;
}

// ---------------- PUSH NOTIFICATIONS & QR IDEMPOTENCY ----------------

export async function fetchPushStatus(): Promise<{
  configured: boolean;
  mode: string;
  missingEnvHint: string;
  registeredDevicesTotal: number;
}> {
  return apiRequest('/api/push/status');
}

export async function registerPushDeviceToken(input: {
  token: string;
  platform: 'android' | 'web' | 'ios';
  deviceLabel?: string;
}): Promise<{ ok: boolean; registered: boolean }> {
  return apiRequest('/api/push/register-token', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function claimQrIdempotencyKey(idempotencyKey: string): Promise<{ duplicate: boolean }> {
  try {
    await apiRequest('/api/school/qr/claim-idempotency', {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey }),
    });
    return { duplicate: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.toLowerCase().includes('duplicate')) {
      return { duplicate: true };
    }
    throw err;
  }
}

// ---------------- TEMPORARY CONDUCTOR DELEGATION ----------------

export async function fetchConductorDelegations(): Promise<
  import('../types/models.ts').ConductorDelegation[]
> {
  const data = await apiRequest<{
    delegations: import('../types/models.ts').ConductorDelegation[];
  }>('/api/school/conductor-delegations');
  return data.delegations || [];
}

export async function grantConductorDelegation(input: {
  driverUserId: string;
  driverName: string;
  busId: string;
  tripId?: string;
  reason: string;
  durationHours?: number;
}): Promise<import('../types/models.ts').ConductorDelegation> {
  const data = await apiRequest<{
    delegation: import('../types/models.ts').ConductorDelegation;
  }>('/api/school/conductor-delegations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.delegation;
}

export async function revokeConductorDelegation(id: string): Promise<void> {
  await apiRequest(`/api/school/conductor-delegations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
