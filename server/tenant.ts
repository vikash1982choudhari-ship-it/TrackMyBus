import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import {
  accountExists,
  appendAuditLog,
  checkRateLimit,
  createSchoolAccountInternal,
  createSchoolAccountWithHashInternal,
  getAccountsBySchool,
  getAuditLogs,
  hashPassword,
  issueResetCodeInternal,
  normalizeUserId,
  registerSchoolLookup,
  requireAuth,
  requireSchoolAdmin,
  requireSuperAdmin,
  revokeSchoolSessions,
  USER_ID_SCHEMA,
  PASSWORD_SCHEMA,
  type AuthedRequest,
} from './auth.ts';

export interface TenantSchool {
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
}

export interface SchoolSubscription {
  schoolId: string;
  plan: 'starter' | 'standard' | 'enterprise';
  status: 'active' | 'trial' | 'past_due' | 'cancelled';
  maxBuses: number;
  maxStudents: number;
  monthlyFeeInr: number;
  renewalDate: string;
  updatedAt: string;
}

export interface SchoolSettingsRecord {
  schoolId: string;
  gpsIntervalSec: number;
  staleThresholdSec: number;
  allowConductorOfflineSync: boolean;
  showConductorContactToParents: boolean;
  mapProviderOverride: 'inherit' | 'osm' | 'google';
  updatedAt: string;
}

export interface PlatformSettingsRecord {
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

export interface SchoolMetricsSnapshot {
  students: number;
  parents: number;
  buses: number;
  drivers: number;
  conductors: number;
  routes: number;
  activeTrips: number;
  openAlerts: number;
}

export interface SchoolRegistrationRequest {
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
  passwordSalt?: string;
  passwordHash?: string;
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

export interface PublicSchoolRegistrationRequest {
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

interface TenantStoreData {
  version: number;
  schools: Record<string, TenantSchool>;
  subscriptions: Record<string, SchoolSubscription>;
  schoolSettings: Record<string, SchoolSettingsRecord>;
  metrics: Record<string, SchoolMetricsSnapshot>;
  registrationRequests: Record<string, SchoolRegistrationRequest>;
  platformSettings: PlatformSettingsRecord;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const TENANT_STORE_PATH = path.resolve(DATA_DIR, 'platform-store.json');

const DEFAULT_PLATFORM_SETTINGS: PlatformSettingsRecord = {
  activeProvider: 'osm',
  defaultProvider: 'osm',
  routingProvider: 'osrm',
  osmTileUrl: process.env.VITE_OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  osmAttribution: process.env.VITE_OSM_ATTRIBUTION || '© OpenStreetMap contributors',
  osrmBaseUrl: process.env.VITE_OSRM_BASE_URL || 'https://router.project-osrm.org',
  autoFallbackToOsm: true,
  allowSchoolMapOverride: false,
  googleDailyLimit: Number(process.env.GOOGLE_MAPS_DAILY_LIMIT || 1000),
  googleMonthlyLimit: Number(process.env.GOOGLE_MAPS_MONTHLY_LIMIT || 25000),
  googleAlertThresholdPct: Number(process.env.GOOGLE_MAPS_ALERT_THRESHOLD_PCT || 80),
  maintenanceBanner: '',
  updatedAt: new Date().toISOString(),
};

function sanitizeLogoUrl(raw: string | undefined): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return undefined;
  }
  return undefined;
}

function loadTenantStore(): TenantStoreData {
  try {
    if (fs.existsSync(TENANT_STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(TENANT_STORE_PATH, 'utf8')) as TenantStoreData;
      if (parsed && parsed.schools && typeof parsed.schools === 'object') {
        return {
          ...parsed,
          subscriptions: parsed.subscriptions || {},
          schoolSettings: parsed.schoolSettings || {},
          metrics: parsed.metrics || {},
          registrationRequests: parsed.registrationRequests || {},
          platformSettings: { ...DEFAULT_PLATFORM_SETTINGS, ...(parsed.platformSettings || {}) },
        };
      }
    }
  } catch (err) {
    console.error('Failed to read platform store:', err instanceof Error ? err.message : 'unknown');
  }
  return {
    version: 1,
    schools: {},
    subscriptions: {},
    schoolSettings: {},
    metrics: {},
    registrationRequests: {},
    platformSettings: { ...DEFAULT_PLATFORM_SETTINGS },
  };
}

let tenantStore: TenantStoreData = loadTenantStore();

function persistTenantStore(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${TENANT_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(tenantStore, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, TENANT_STORE_PATH);
  } catch (err) {
    console.error('Failed to persist platform store:', err instanceof Error ? err.message : 'unknown');
  }
}

export function reloadPlatformStoreFromDisk(): { schools: number; subscriptions: number; registrationRequests: number } {
  tenantStore = loadTenantStore();
  return {
    schools: Object.keys(tenantStore.schools).length,
    subscriptions: Object.keys(tenantStore.subscriptions).length,
    registrationRequests: Object.keys(tenantStore.registrationRequests).length,
  };
}

// Register school status/branding lookup in auth module
registerSchoolLookup((schoolId) => {
  const s = tenantStore.schools[schoolId];
  if (!s) return null;
  return {
    schoolId: s.schoolId,
    name: s.name,
    code: s.code,
    logoUrl: s.logoUrl,
    status: s.status,
  };
});

const SCHOOL_CODE_SCHEMA = z
  .string()
  .trim()
  .min(2)
  .max(24)
  .regex(/^[a-zA-Z0-9_-]+$/, 'School code may only contain letters, numbers, underscores, or hyphens.');

const createSchoolSchema = z.object({
  name: z.string().trim().min(2, 'School name is required.').max(140),
  code: SCHOOL_CODE_SCHEMA,
  address: z.string().trim().min(3, 'School address is required.').max(260),
  city: z.string().trim().min(2).max(80).default('India'),
  state: z.string().trim().min(2).max(80).default('Delhi NCR'),
  contactNumber: z.string().trim().min(6, 'Contact number is required.').max(32),
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
  logoUrl: z.string().trim().max(300).optional().or(z.literal('')),
  campusLat: z.number().min(-90).max(90).optional(),
  campusLng: z.number().min(-180).max(180).optional(),
  principalName: z.string().trim().min(2, 'Principal name is required.').max(120),
  principalEmail: z.string().trim().email('Valid principal email is required.').max(120),
  principalUserId: USER_ID_SCHEMA,
  principalPassword: PASSWORD_SCHEMA,
  plan: z.enum(['starter', 'standard', 'enterprise']).optional(),
  maxBuses: z.number().int().min(1).max(500).optional(),
  maxStudents: z.number().int().min(10).max(20000).optional(),
});

const updateSchoolSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  code: SCHOOL_CODE_SCHEMA.optional(),
  address: z.string().trim().min(3).max(260).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  state: z.string().trim().min(2).max(80).optional(),
  contactNumber: z.string().trim().min(6).max(32).optional(),
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
  logoUrl: z.string().trim().max(300).optional().or(z.literal('')),
  principalName: z.string().trim().min(2).max(120).optional(),
  principalEmail: z.string().trim().email().max(120).optional().or(z.literal('')),
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
  plan: z.enum(['starter', 'standard', 'enterprise']).optional(),
  subscriptionStatus: z.enum(['active', 'trial', 'past_due', 'cancelled']).optional(),
  maxBuses: z.number().int().min(1).max(500).optional(),
  maxStudents: z.number().int().min(10).max(20000).optional(),
  monthlyFeeInr: z.number().min(0).max(1000000).optional(),
  renewalDate: z.string().trim().max(32).optional(),
});

const platformSettingsSchema = z.object({
  activeProvider: z.enum(['osm', 'google']).optional(),
  defaultProvider: z.enum(['osm', 'google']).optional(),
  routingProvider: z.enum(['osrm', 'google', 'direct']).optional(),
  osmTileUrl: z.string().trim().min(10).max(240).optional(),
  osmAttribution: z.string().trim().min(2).max(180).optional(),
  osrmBaseUrl: z.string().trim().min(10).max(240).optional(),
  autoFallbackToOsm: z.boolean().optional(),
  allowSchoolMapOverride: z.boolean().optional(),
  googleDailyLimit: z.number().int().min(10).max(1000000).optional(),
  googleMonthlyLimit: z.number().int().min(100).max(30000000).optional(),
  googleAlertThresholdPct: z.number().int().min(10).max(100).optional(),
  maintenanceBanner: z.string().trim().max(240).optional(),
});

const schoolSettingsSchema = z.object({
  gpsIntervalSec: z.number().int().min(3).max(60).optional(),
  staleThresholdSec: z.number().int().min(15).max(300).optional(),
  allowConductorOfflineSync: z.boolean().optional(),
  showConductorContactToParents: z.boolean().optional(),
  mapProviderOverride: z.enum(['inherit', 'osm', 'google']).optional(),
});

const schoolRegistrationRequestSchema = z.object({
  schoolName: z.string().trim().min(2, 'School name is required.').max(140),
  schoolCode: SCHOOL_CODE_SCHEMA,
  address: z.string().trim().min(3, 'School address is required.').max(260),
  city: z.string().trim().min(2, 'City is required.').max(80),
  state: z.string().trim().min(2, 'State is required.').max(80),
  contactNumber: z.string().trim().min(6, 'Contact number is required.').max(32),
  schoolEmail: z.string().trim().email('Valid school email is required.').max(120).optional().or(z.literal('')),
  principalName: z.string().trim().min(2, 'Principal full name is required.').max(120),
  principalEmail: z.string().trim().email('Valid principal email is required.').max(120),
  principalPhone: z.string().trim().max(32).optional().or(z.literal('')),
  principalUserId: USER_ID_SCHEMA,
  principalPassword: PASSWORD_SCHEMA,
  campusLat: z.number().finite().min(-90).max(90).optional(),
  campusLng: z.number().finite().min(-180).max(180).optional(),
  notes: z.string().trim().max(400).optional().or(z.literal('')),
});

const approveRequestSchema = z.object({
  plan: z.enum(['starter', 'standard', 'enterprise']).optional(),
  maxBuses: z.number().int().min(1).max(500).optional(),
  maxStudents: z.number().int().min(10).max(20000).optional(),
  reviewNote: z.string().trim().max(300).optional().or(z.literal('')),
});

const rejectRequestSchema = z.object({
  reviewNote: z.string().trim().max(300).optional().or(z.literal('')),
});

const syncMetricsSchema = z.object({
  students: z.number().int().min(0).max(100000),
  parents: z.number().int().min(0).max(100000),
  buses: z.number().int().min(0).max(10000),
  drivers: z.number().int().min(0).max(10000),
  conductors: z.number().int().min(0).max(10000),
  routes: z.number().int().min(0).max(10000),
  activeTrips: z.number().int().min(0).max(10000),
  openAlerts: z.number().int().min(0).max(10000),
});

function toPublicRegistrationRequest(
  req: SchoolRegistrationRequest
): PublicSchoolRegistrationRequest {
  const { passwordSalt: _s, passwordHash: _h, ...pub } = req;
  return pub;
}

function planDefaults(plan: 'starter' | 'standard' | 'enterprise') {
  if (plan === 'enterprise') return { maxBuses: 50, maxStudents: 3500, monthlyFeeInr: 24999 };
  if (plan === 'standard') return { maxBuses: 20, maxStudents: 1200, monthlyFeeInr: 11999 };
  return { maxBuses: 8, maxStudents: 400, monthlyFeeInr: 5999 };
}

function defaultMetrics(): SchoolMetricsSnapshot {
  return {
    students: 0,
    parents: 0,
    buses: 0,
    drivers: 0,
    conductors: 0,
    routes: 0,
    activeTrips: 0,
    openAlerts: 0,
  };
}

function buildSchoolPayload(school: TenantSchool) {
  const accounts = getAccountsBySchool(school.schoolId);
  const sub = tenantStore.subscriptions[school.schoolId];
  const settings = tenantStore.schoolSettings[school.schoolId];
  const snap = tenantStore.metrics[school.schoolId] || defaultMetrics();
  return {
    ...school,
    subscription: sub || null,
    settings: settings || null,
    counts: {
      ...snap,
      userAccounts: accounts.length,
      drivers: Math.max(snap.drivers, accounts.filter((a) => a.role === 'driver').length),
      conductors: Math.max(snap.conductors, accounts.filter((a) => a.role === 'conductor').length),
      parents: Math.max(snap.parents, accounts.filter((a) => a.role === 'parent').length),
      staff: accounts.filter((a) => a.role === 'school_staff').length,
    },
  };
}

export function createTenantRouter(): Router {
  const router = Router();

  // ------------------------------------------------------------------
  // PUBLIC — School Registration Request Submission (Real Onboarding)
  // ------------------------------------------------------------------
  router.post('/schools/register-request', async (req, res) => {
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const rate = checkRateLimit(`school_reg:${ip}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many registration requests. Please wait ${Math.ceil(rate.retryAfterSec / 60)} minute(s).`,
      });
      return;
    }

    const parsed = schoolRegistrationRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid school registration details.',
      });
      return;
    }

    const codeUpper = parsed.data.schoolCode.toUpperCase();
    const normPrincipalId = normalizeUserId(parsed.data.principalUserId);

    const existingSchool = Object.values(tenantStore.schools).some(
      (s) => s.code.toUpperCase() === codeUpper
    );
    if (existingSchool) {
      res.status(409).json({ error: `School code "${codeUpper}" is already registered.` });
      return;
    }

    const pendingSameCode = Object.values(tenantStore.registrationRequests).some(
      (r) => r.status === 'pending' && r.schoolCode.toUpperCase() === codeUpper
    );
    if (pendingSameCode) {
      res.status(409).json({
        error: `A registration request for school code "${codeUpper}" is already pending review.`,
      });
      return;
    }

    if (accountExists(normPrincipalId)) {
      res.status(409).json({
        error: `Principal User ID "${parsed.data.principalUserId}" is already in use.`,
      });
      return;
    }

    const pendingSameUser = Object.values(tenantStore.registrationRequests).some(
      (r) => r.status === 'pending' && normalizeUserId(r.principalUserId) === normPrincipalId
    );
    if (pendingSameUser) {
      res.status(409).json({
        error: `Principal User ID "${parsed.data.principalUserId}" is already reserved in a pending request.`,
      });
      return;
    }

    // Hash password immediately so plaintext password is NEVER persisted
    const { salt, hash } = await hashPassword(parsed.data.principalPassword);
    const nowIso = new Date().toISOString();
    const requestId = `reg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

    const record: SchoolRegistrationRequest = {
      requestId,
      schoolName: parsed.data.schoolName,
      schoolCode: codeUpper,
      address: parsed.data.address,
      city: parsed.data.city,
      state: parsed.data.state,
      contactNumber: parsed.data.contactNumber,
      schoolEmail: parsed.data.schoolEmail || undefined,
      principalName: parsed.data.principalName,
      principalEmail: parsed.data.principalEmail,
      principalPhone: parsed.data.principalPhone || undefined,
      principalUserId: parsed.data.principalUserId.trim(),
      passwordSalt: salt,
      passwordHash: hash,
      campusLat: parsed.data.campusLat ?? 28.6139,
      campusLng: parsed.data.campusLng ?? 77.209,
      notes: parsed.data.notes || undefined,
      status: 'pending',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    tenantStore.registrationRequests[requestId] = record;
    persistTenantStore();

    appendAuditLog({
      schoolId: 'platform',
      actorUserId: record.principalUserId,
      actorRole: 'public_applicant',
      action: 'school_registration_requested',
      entityType: 'registration_request',
      entityId: requestId,
      summary: `New school registration request submitted for "${record.schoolName}" (${record.schoolCode}).`,
    });

    res.status(201).json({
      request: toPublicRegistrationRequest(record),
      message:
        'School registration request submitted. Once Super Admin approves it, you can log in with your Principal User ID and Password.',
    });
  });

  // ------------------------------------------------------------------
  // SUPER ADMIN — Registration Requests Approval / Rejection
  // ------------------------------------------------------------------
  router.get('/super-admin/registration-requests', requireSuperAdmin, (_req, res) => {
    const order: Record<SchoolRegistrationRequest['status'], number> = {
      pending: 0,
      approved: 1,
      rejected: 2,
    };
    const requests = Object.values(tenantStore.registrationRequests)
      .sort((a, b) => order[a.status] - order[b.status] || b.createdAt.localeCompare(a.createdAt))
      .map(toPublicRegistrationRequest);
    res.json({ requests });
  });

  router.post('/super-admin/registration-requests/:requestId/approve', requireSuperAdmin, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const request = tenantStore.registrationRequests[req.params.requestId];
    if (!request) {
      res.status(404).json({ error: 'Registration request not found.' });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `This request is already ${request.status}.` });
      return;
    }
    if (!request.passwordSalt || !request.passwordHash) {
      res.status(400).json({ error: 'Request credential hash is missing. Ask the school to re-submit.' });
      return;
    }

    const parsed = approveRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid approval payload.' });
      return;
    }

    const codeUpper = request.schoolCode.toUpperCase();
    if (Object.values(tenantStore.schools).some((s) => s.code.toUpperCase() === codeUpper)) {
      res.status(409).json({ error: `School code "${codeUpper}" is already registered.` });
      return;
    }
    if (accountExists(request.principalUserId)) {
      res.status(409).json({
        error: `Principal User ID "${request.principalUserId}" is already in use.`,
      });
      return;
    }

    const schoolId = `sch_${codeUpper.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${crypto.randomBytes(2).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const school: TenantSchool = {
      schoolId,
      name: request.schoolName,
      code: codeUpper,
      address: request.address,
      city: request.city,
      state: request.state,
      contactNumber: request.contactNumber,
      email: request.schoolEmail,
      principalName: request.principalName,
      principalEmail: request.principalEmail,
      principalUserId: request.principalUserId,
      status: 'active',
      campusLat: request.campusLat,
      campusLng: request.campusLng,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const plan = parsed.data.plan || 'standard';
    const defaults = planDefaults(plan);
    const renewal = new Date();
    renewal.setFullYear(renewal.getFullYear() + 1);

    tenantStore.schools[schoolId] = school;
    tenantStore.subscriptions[schoolId] = {
      schoolId,
      plan,
      status: 'active',
      maxBuses: parsed.data.maxBuses ?? defaults.maxBuses,
      maxStudents: parsed.data.maxStudents ?? defaults.maxStudents,
      monthlyFeeInr: defaults.monthlyFeeInr,
      renewalDate: renewal.toISOString().slice(0, 10),
      updatedAt: nowIso,
    };
    tenantStore.schoolSettings[schoolId] = {
      schoolId,
      gpsIntervalSec: 5,
      staleThresholdSec: 45,
      allowConductorOfflineSync: true,
      showConductorContactToParents: true,
      mapProviderOverride: 'inherit',
      updatedAt: nowIso,
    };
    tenantStore.metrics[schoolId] = defaultMetrics();

    try {
      const principalUser = await createSchoolAccountWithHashInternal({
        userId: request.principalUserId,
        displayName: request.principalName,
        role: 'principal',
        schoolId,
        passwordSalt: request.passwordSalt,
        passwordHash: request.passwordHash,
        email: request.principalEmail,
        phone: request.principalPhone || request.contactNumber,
        mustChangePassword: false,
      });

      request.status = 'approved';
      request.approvedSchoolId = schoolId;
      request.reviewNote = parsed.data.reviewNote || undefined;
      request.reviewedByUserId = caller.displayUserId;
      request.reviewedAt = nowIso;
      request.updatedAt = nowIso;
      delete request.passwordSalt;
      delete request.passwordHash;
      persistTenantStore();

      appendAuditLog({
        schoolId,
        actorUserId: caller.displayUserId,
        actorRole: 'super_admin',
        action: 'school_request_approved',
        entityType: 'registration_request',
        entityId: request.requestId,
        summary: `Approved school "${school.name}" (${school.code}) and activated Principal "${principalUser.userId}".`,
      });

      res.json({
        request: toPublicRegistrationRequest(request),
        school: buildSchoolPayload(school),
        principal: principalUser,
      });
    } catch (err) {
      delete tenantStore.schools[schoolId];
      delete tenantStore.subscriptions[schoolId];
      delete tenantStore.schoolSettings[schoolId];
      delete tenantStore.metrics[schoolId];
      persistTenantStore();
      res.status(409).json({
        error: err instanceof Error ? err.message : 'Unable to activate Principal account.',
      });
    }
  });

  router.post('/super-admin/registration-requests/:requestId/reject', requireSuperAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const request = tenantStore.registrationRequests[req.params.requestId];
    if (!request) {
      res.status(404).json({ error: 'Registration request not found.' });
      return;
    }
    if (request.status !== 'pending') {
      res.status(409).json({ error: `This request is already ${request.status}.` });
      return;
    }

    const parsed = rejectRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid rejection note.' });
      return;
    }

    const nowIso = new Date().toISOString();
    request.status = 'rejected';
    request.reviewNote = parsed.data.reviewNote || 'Application declined by Platform Owner.';
    request.reviewedByUserId = caller.displayUserId;
    request.reviewedAt = nowIso;
    request.updatedAt = nowIso;
    delete request.passwordSalt;
    delete request.passwordHash;
    persistTenantStore();

    appendAuditLog({
      schoolId: 'platform',
      actorUserId: caller.displayUserId,
      actorRole: 'super_admin',
      action: 'school_request_rejected',
      entityType: 'registration_request',
      entityId: request.requestId,
      summary: `Rejected school registration request for "${request.schoolName}" (${request.schoolCode}).`,
    });

    res.json({ request: toPublicRegistrationRequest(request) });
  });

  // ------------------------------------------------------------------
  // SUPER ADMIN — Platform-Wide Overview & Aggregates
  // ------------------------------------------------------------------
  router.get('/super-admin/overview', requireSuperAdmin, (_req, res) => {
    const schools = Object.values(tenantStore.schools).map(buildSchoolPayload);
    const totals = schools.reduce(
      (acc, s) => {
        acc.totalSchools += 1;
        if (s.status === 'active') acc.activeSchools += 1;
        acc.totalStudents += s.counts.students;
        acc.totalBuses += s.counts.buses;
        acc.totalDrivers += s.counts.drivers;
        acc.totalConductors += s.counts.conductors;
        acc.totalRoutes += s.counts.routes;
        acc.activeTrips += s.counts.activeTrips;
        acc.openAlerts += s.counts.openAlerts;
        acc.totalUserAccounts += s.counts.userAccounts;
        return acc;
      },
      {
        totalSchools: 0,
        activeSchools: 0,
        totalStudents: 0,
        totalBuses: 0,
        totalDrivers: 0,
        totalConductors: 0,
        totalRoutes: 0,
        activeTrips: 0,
        openAlerts: 0,
        totalUserAccounts: 0,
      }
    );
    const pendingRegistrationRequests = Object.values(tenantStore.registrationRequests).filter(
      (r) => r.status === 'pending'
    ).length;
    res.json({
      totals: {
        ...totals,
        pendingRegistrationRequests,
      },
      schools,
      platformSettings: tenantStore.platformSettings,
    });
  });

  // List all schools
  router.get('/super-admin/schools', requireSuperAdmin, (_req, res) => {
    const schools = Object.values(tenantStore.schools)
      .map(buildSchoolPayload)
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ schools });
  });

  // Create new school + atomic Principal account + default settings & subscription
  router.post('/super-admin/schools', requireSuperAdmin, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const parsed = createSchoolSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid school details.' });
      return;
    }

    const codeUpper = parsed.data.code.toUpperCase();
    const duplicateCode = Object.values(tenantStore.schools).some(
      (s) => s.code.toUpperCase() === codeUpper
    );
    if (duplicateCode) {
      res.status(409).json({ error: `School code "${codeUpper}" is already registered.` });
      return;
    }
    if (accountExists(parsed.data.principalUserId)) {
      res.status(409).json({
        error: `Principal User ID "${parsed.data.principalUserId}" is already in use.`,
      });
      return;
    }

    const schoolId = `sch_${codeUpper.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${crypto.randomBytes(2).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const logoUrl = sanitizeLogoUrl(parsed.data.logoUrl);

    // Create school record first
    const school: TenantSchool = {
      schoolId,
      name: parsed.data.name,
      code: codeUpper,
      address: parsed.data.address,
      city: parsed.data.city,
      state: parsed.data.state,
      contactNumber: parsed.data.contactNumber,
      email: parsed.data.email || undefined,
      logoUrl,
      principalName: parsed.data.principalName,
      principalEmail: parsed.data.principalEmail,
      principalUserId: parsed.data.principalUserId.trim(),
      status: 'active',
      campusLat: parsed.data.campusLat ?? 28.5355,
      campusLng: parsed.data.campusLng ?? 77.391,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const plan = parsed.data.plan || 'standard';
    const defaults = planDefaults(plan);
    const renewal = new Date();
    renewal.setFullYear(renewal.getFullYear() + 1);

    const subscription: SchoolSubscription = {
      schoolId,
      plan,
      status: 'active',
      maxBuses: parsed.data.maxBuses ?? defaults.maxBuses,
      maxStudents: parsed.data.maxStudents ?? defaults.maxStudents,
      monthlyFeeInr: defaults.monthlyFeeInr,
      renewalDate: renewal.toISOString().slice(0, 10),
      updatedAt: nowIso,
    };

    const schoolSettings: SchoolSettingsRecord = {
      schoolId,
      gpsIntervalSec: 5,
      staleThresholdSec: 45,
      allowConductorOfflineSync: true,
      showConductorContactToParents: true,
      mapProviderOverride: 'inherit',
      updatedAt: nowIso,
    };

    tenantStore.schools[schoolId] = school;
    tenantStore.subscriptions[schoolId] = subscription;
    tenantStore.schoolSettings[schoolId] = schoolSettings;
    tenantStore.metrics[schoolId] = defaultMetrics();
    persistTenantStore();

    try {
      const principalUser = await createSchoolAccountInternal({
        userId: parsed.data.principalUserId,
        displayName: parsed.data.principalName,
        role: 'principal',
        schoolId,
        password: parsed.data.principalPassword,
        email: parsed.data.principalEmail,
        phone: parsed.data.contactNumber,
        mustChangePassword: true,
      });

      appendAuditLog({
        schoolId,
        actorUserId: caller.displayUserId,
        actorRole: 'super_admin',
        action: 'school_created',
        entityType: 'school',
        entityId: schoolId,
        summary: `Registered school "${school.name}" (${school.code}) with Principal "${principalUser.userId}".`,
      });

      res.status(201).json({
        school: buildSchoolPayload(school),
        principal: principalUser,
      });
    } catch (err) {
      // Rollback school record if principal account failed
      delete tenantStore.schools[schoolId];
      delete tenantStore.subscriptions[schoolId];
      delete tenantStore.schoolSettings[schoolId];
      delete tenantStore.metrics[schoolId];
      persistTenantStore();
      res.status(409).json({
        error: err instanceof Error ? err.message : 'Unable to create Principal credentials.',
      });
    }
  });

  // Update school profile / status / subscription
  router.patch('/super-admin/schools/:schoolId', requireSuperAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const schoolId = req.params.schoolId;
    const school = tenantStore.schools[schoolId];
    if (!school) {
      res.status(404).json({ error: 'School not found.' });
      return;
    }

    const parsed = updateSchoolSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload.' });
      return;
    }

    if (parsed.data.code) {
      const nextCode = parsed.data.code.toUpperCase();
      const conflict = Object.values(tenantStore.schools).some(
        (s) => s.schoolId !== schoolId && s.code.toUpperCase() === nextCode
      );
      if (conflict) {
        res.status(409).json({ error: `School code "${nextCode}" is already in use.` });
        return;
      }
      school.code = nextCode;
    }

    if (parsed.data.name !== undefined) school.name = parsed.data.name;
    if (parsed.data.address !== undefined) school.address = parsed.data.address;
    if (parsed.data.city !== undefined) school.city = parsed.data.city;
    if (parsed.data.state !== undefined) school.state = parsed.data.state;
    if (parsed.data.contactNumber !== undefined) school.contactNumber = parsed.data.contactNumber;
    if (parsed.data.email !== undefined) school.email = parsed.data.email || undefined;
    if (parsed.data.logoUrl !== undefined) school.logoUrl = sanitizeLogoUrl(parsed.data.logoUrl);
    if (parsed.data.principalName !== undefined) school.principalName = parsed.data.principalName;
    if (parsed.data.principalEmail !== undefined) {
      school.principalEmail = parsed.data.principalEmail || undefined;
    }

    const prevStatus = school.status;
    if (parsed.data.status !== undefined) {
      school.status = parsed.data.status;
      if (school.status !== 'active') {
        // Immediately revoke active sessions of every user belonging to this school
        revokeSchoolSessions(schoolId);
      }
    }

    const nowIso = new Date().toISOString();
    school.updatedAt = nowIso;

    const sub = tenantStore.subscriptions[schoolId] || {
      schoolId,
      plan: 'standard' as const,
      status: 'active' as const,
      ...planDefaults('standard'),
      renewalDate: new Date().toISOString().slice(0, 10),
      updatedAt: nowIso,
    };
    if (parsed.data.plan !== undefined) sub.plan = parsed.data.plan;
    if (parsed.data.subscriptionStatus !== undefined) sub.status = parsed.data.subscriptionStatus;
    if (parsed.data.maxBuses !== undefined) sub.maxBuses = parsed.data.maxBuses;
    if (parsed.data.maxStudents !== undefined) sub.maxStudents = parsed.data.maxStudents;
    if (parsed.data.monthlyFeeInr !== undefined) sub.monthlyFeeInr = parsed.data.monthlyFeeInr;
    if (parsed.data.renewalDate !== undefined) sub.renewalDate = parsed.data.renewalDate;
    sub.updatedAt = nowIso;
    tenantStore.subscriptions[schoolId] = sub;

    persistTenantStore();
    appendAuditLog({
      schoolId,
      actorUserId: caller.displayUserId,
      actorRole: 'super_admin',
      action: prevStatus !== school.status ? 'school_status_changed' : 'school_updated',
      entityType: 'school',
      entityId: schoolId,
      summary: `Updated school "${school.name}" (${school.code}) — status: ${school.status}, plan: ${sub.plan}.`,
    });

    res.json({ school: buildSchoolPayload(school) });
  });

  // Generate 15-min one-time reset code for a school's Principal
  router.post('/super-admin/schools/:schoolId/principal-reset', requireSuperAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const school = tenantStore.schools[req.params.schoolId];
    if (!school) {
      res.status(404).json({ error: 'School not found.' });
      return;
    }
    try {
      const result = issueResetCodeInternal(school.principalUserId);
      appendAuditLog({
        schoolId: school.schoolId,
        actorUserId: caller.displayUserId,
        actorRole: 'super_admin',
        action: 'principal_reset_issued',
        entityType: 'principal',
        entityId: school.principalUserId,
        summary: `Issued password reset code for Principal "${school.principalUserId}" (${school.code}).`,
      });
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Principal account not found.' });
    }
  });

  // Global Platform & Map Settings
  router.get('/super-admin/platform-settings', requireSuperAdmin, (_req, res) => {
    res.json({ settings: tenantStore.platformSettings });
  });

  router.put('/super-admin/platform-settings', requireSuperAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const parsed = platformSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings.' });
      return;
    }
    tenantStore.platformSettings = {
      ...tenantStore.platformSettings,
      ...parsed.data,
      updatedAt: new Date().toISOString(),
      updatedByUserId: caller.displayUserId,
    };
    persistTenantStore();
    appendAuditLog({
      schoolId: 'platform',
      actorUserId: caller.displayUserId,
      actorRole: 'super_admin',
      action: 'platform_settings_updated',
      entityType: 'platform_settings',
      entityId: 'global',
      summary: `Updated global map provider to ${tenantStore.platformSettings.activeProvider.toUpperCase()} (${tenantStore.platformSettings.routingProvider.toUpperCase()} routing).`,
    });
    res.json({ settings: tenantStore.platformSettings });
  });

  // System-Wide Audit Logs
  router.get('/super-admin/audit-logs', requireSuperAdmin, (req, res) => {
    const schoolId =
      typeof req.query.schoolId === 'string' && req.query.schoolId.trim()
        ? req.query.schoolId.trim()
        : undefined;
    res.json({ logs: getAuditLogs(schoolId) });
  });

  // ------------------------------------------------------------------
  // Tenant-Scoped School Endpoints (enforced strictly from server session!)
  // ------------------------------------------------------------------
  router.get('/tenant/context', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const school = caller.role === 'super_admin' ? null : tenantStore.schools[caller.schoolId] || null;
    const settings =
      caller.role === 'super_admin' ? null : tenantStore.schoolSettings[caller.schoolId] || null;
    const subscription =
      caller.role === 'super_admin' ? null : tenantStore.subscriptions[caller.schoolId] || null;
    res.json({
      schoolId: caller.schoolId,
      role: caller.role,
      school,
      settings,
      subscription,
      platformMapDefaults: {
        activeProvider: tenantStore.platformSettings.activeProvider,
        routingProvider: tenantStore.platformSettings.routingProvider,
        allowSchoolMapOverride: tenantStore.platformSettings.allowSchoolMapOverride,
        autoFallbackToOsm: tenantStore.platformSettings.autoFallbackToOsm,
      },
    });
  });

  router.put('/tenant/settings', requireSchoolAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const targetSchoolId = caller.role === 'super_admin' && typeof req.body?.schoolId === 'string'
      ? req.body.schoolId
      : caller.schoolId;

    if (caller.role !== 'super_admin' && req.body?.schoolId && req.body.schoolId !== caller.schoolId) {
      res.status(403).json({ error: 'Cross-school settings access denied.' });
      return;
    }

    const parsed = schoolSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid school settings.' });
      return;
    }

    const existing = tenantStore.schoolSettings[targetSchoolId] || {
      schoolId: targetSchoolId,
      gpsIntervalSec: 5,
      staleThresholdSec: 45,
      allowConductorOfflineSync: true,
      showConductorContactToParents: true,
      mapProviderOverride: 'inherit' as const,
      updatedAt: new Date().toISOString(),
    };
    const nextOverride =
      tenantStore.platformSettings.allowSchoolMapOverride || caller.role === 'super_admin'
        ? parsed.data.mapProviderOverride ?? existing.mapProviderOverride
        : 'inherit';

    tenantStore.schoolSettings[targetSchoolId] = {
      ...existing,
      ...parsed.data,
      mapProviderOverride: nextOverride,
      schoolId: targetSchoolId,
      updatedAt: new Date().toISOString(),
    };
    persistTenantStore();
    res.json({ settings: tenantStore.schoolSettings[targetSchoolId] });
  });

  // School-scoped audit log view (Principal/Admin ONLY see their own school!)
  router.get('/tenant/audit-logs', requireSchoolAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (caller.role === 'super_admin') {
      const sid = typeof req.query.schoolId === 'string' ? req.query.schoolId : undefined;
      res.json({ logs: getAuditLogs(sid) });
      return;
    }
    res.json({ logs: getAuditLogs(caller.schoolId) });
  });

  // Sync school metrics from authorized Principal/Admin client so Super Admin dashboard stays live
  router.post('/tenant/metrics', requireSchoolAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (caller.role === 'super_admin') {
      res.json({ ok: true });
      return;
    }
    const parsed = syncMetricsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid metrics payload.' });
      return;
    }
    tenantStore.metrics[caller.schoolId] = parsed.data;
    persistTenantStore();
    res.json({ ok: true });
  });

  return router;
}
