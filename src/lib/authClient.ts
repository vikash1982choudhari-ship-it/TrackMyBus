import { apiUrl, getApiCredentialsMode } from '../config/runtime.ts';

export type AppAuthRole =
  | 'super_admin'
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
  };
  schools: ManagedSchool[];
  platformSettings: PlatformSettings;
}

// Bearer token strictly held in JS memory (never localStorage or sessionStorage)
let inMemoryAccessToken: string | null = null;

export function clearMemoryToken(): void {
  inMemoryAccessToken = null;
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'TrackMyBus');
  if (inMemoryAccessToken) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  const res = await fetch(apiUrl(path), {
    ...init,
    headers,
    credentials: getApiCredentialsMode(),
    cache: 'no-store',
  });

  const payload = (await res.json().catch(() => ({}))) as { error?: string } & T;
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
  const data = await apiRequest<{ user: AuthUser; accessToken: string }>('/api/auth/bootstrap-admin', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  inMemoryAccessToken = data.accessToken;
  return data.user;
}

export async function loginWithCredentials(userId: string, password: string): Promise<AuthUser> {
  const data = await apiRequest<{ user: AuthUser; accessToken: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  });
  inMemoryAccessToken = data.accessToken;
  return data.user;
}

export async function restoreSession(): Promise<AuthUser | null> {
  try {
    const data = await apiRequest<{ user: AuthUser }>('/api/auth/session');
    return data.user;
  } catch {
    inMemoryAccessToken = null;
    return null;
  }
}

export async function logoutSession(): Promise<void> {
  try {
    await apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  } finally {
    inMemoryAccessToken = null;
  }
}

export async function changeOwnPassword(
  currentPassword: string,
  newPassword: string
): Promise<AuthUser> {
  const data = await apiRequest<{ user: AuthUser }>('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  return data.user;
}

export async function requestPasswordReset(userId: string): Promise<string> {
  const data = await apiRequest<{ message: string }>('/api/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ userId }),
  });
  return data.message;
}

export async function completePasswordReset(input: {
  userId: string;
  resetCode: string;
  newPassword: string;
}): Promise<string> {
  const data = await apiRequest<{ message: string }>('/api/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.message;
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
  const data = await apiRequest<{ user: AuthUser; accessToken: string }>('/api/super-admin/bootstrap', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  inMemoryAccessToken = data.accessToken;
  return data.user;
}

export async function loginAsSuperAdmin(userId: string, password: string): Promise<AuthUser> {
  const data = await apiRequest<{ user: AuthUser; accessToken: string }>('/api/super-admin/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  });
  inMemoryAccessToken = data.accessToken;
  return data.user;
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
  const data = await apiRequest<{ user: AuthUser }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.user;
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
  const data = await apiRequest<{ user: AuthUser }>(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    { method: 'PATCH', body: JSON.stringify(patch) }
  );
  return data.user;
}

export async function issueUserResetCode(userId: string): Promise<IssuedResetCodeResponse> {
  return apiRequest<IssuedResetCodeResponse>(
    `/api/admin/users/${encodeURIComponent(userId)}/issue-reset-code`,
    { method: 'POST' }
  );
}

export async function deleteManagedUser(userId: string): Promise<void> {
  await apiRequest<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
}
