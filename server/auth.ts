import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';

export type AuthRole =
  | 'super_admin'
  | 'principal'
  | 'admin'
  | 'driver'
  | 'conductor'
  | 'school_staff'
  | 'parent';

export interface StoredAuthAccount {
  userId: string; // normalized lowercase unique ID
  displayUserId: string; // original casing shown in UI
  displayName: string;
  role: AuthRole;
  schoolId: string; // 'platform' for super_admin, unique schoolId for all school users
  passwordSalt: string; // base64 16-byte random salt
  passwordHash: string; // base64 64-byte scrypt key
  status: 'active' | 'suspended';
  linkedEntityId?: string;
  email?: string;
  phone?: string;
  mustChangePassword: boolean;
  resetTokenHash?: string; // SHA-256 hex hash of one-time reset code
  resetTokenExpiresAt?: string;
  resetRequestedAt?: string;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicAuthUser {
  userId: string;
  displayName: string;
  role: AuthRole;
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

export interface PlatformAuditLog {
  id: string;
  schoolId: string; // 'platform' or specific schoolId
  actorUserId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt: string;
}

export interface StoredSession {
  tokenHash: string; // SHA-256 hex of opaque session token
  userId: string;
  role: AuthRole;
  schoolId: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

interface AuthStoreData {
  version: number;
  accounts: Record<string, StoredAuthAccount>;
  auditLogs: PlatformAuditLog[];
}

export interface SchoolLookupInfo {
  schoolId: string;
  name: string;
  code: string;
  logoUrl?: string;
  status: 'active' | 'inactive' | 'suspended';
}

// Plug-in lookup registered by tenant module to break circular imports cleanly
let schoolLookupFn: ((schoolId: string) => SchoolLookupInfo | null) | null = null;
export function registerSchoolLookup(fn: (schoolId: string) => SchoolLookupInfo | null): void {
  schoolLookupFn = fn;
}

const SESSION_COOKIE_NAME = 'tmb_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 15 * 60 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_ATTEMPTS = 8;

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'auth-store.json');

const DUMMY_SALT = crypto.randomBytes(16).toString('base64');
let dummyHashPromise: Promise<Buffer> | null = null;

const SCHOOL_ROLES = ['principal', 'admin', 'driver', 'conductor', 'school_staff', 'parent'] as const;
const SCHOOL_ADMIN_CREATABLE_ROLES = ['admin', 'driver', 'conductor', 'school_staff', 'parent'] as const;
const ALL_ROLES = ['super_admin', ...SCHOOL_ROLES] as const;

const ROLE_ENUM = z.enum(ALL_ROLES);
const SCHOOL_ID_SCHEMA = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const USER_ID_SCHEMA = z
  .string()
  .trim()
  .min(3, 'User ID must be at least 3 characters.')
  .max(40, 'User ID must be at most 40 characters.')
  .regex(/^[a-zA-Z0-9._-]+$/, 'User ID may only contain letters, numbers, dots, underscores, or hyphens.');

export const PASSWORD_SCHEMA = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password is too long.');

const bootstrapSchema = z.object({
  userId: USER_ID_SCHEMA,
  displayName: z.string().trim().min(2).max(120),
  password: PASSWORD_SCHEMA,
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
});

const loginSchema = z.object({
  userId: USER_ID_SCHEMA,
  password: z.string().min(1, 'Password is required.').max(128),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  newPassword: PASSWORD_SCHEMA,
});

const forgotSchema = z.object({
  userId: USER_ID_SCHEMA,
});

const resetSchema = z.object({
  userId: USER_ID_SCHEMA,
  resetCode: z.string().trim().min(6, 'Reset code is required.').max(64),
  newPassword: PASSWORD_SCHEMA,
});

const createAccountSchema = z.object({
  userId: USER_ID_SCHEMA,
  displayName: z.string().trim().min(2, 'Full name is required.').max(120),
  role: z.enum(SCHOOL_ROLES),
  schoolId: SCHOOL_ID_SCHEMA.optional(),
  password: PASSWORD_SCHEMA,
  linkedEntityId: z.string().trim().max(128).optional().or(z.literal('')),
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
  phone: z.string().trim().max(24).optional().or(z.literal('')),
  mustChangePassword: z.boolean().optional(),
});

const updateAccountSchema = z.object({
  displayName: z.string().trim().min(2).max(120).optional(),
  role: ROLE_ENUM.optional(),
  status: z.enum(['active', 'suspended']).optional(),
  linkedEntityId: z.string().trim().max(128).optional().or(z.literal('')),
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
  phone: z.string().trim().max(24).optional().or(z.literal('')),
  newPassword: PASSWORD_SCHEMA.optional(),
  mustChangePassword: z.boolean().optional(),
});

const sessions = new Map<string, StoredSession>();
const rateBuckets = new Map<string, number[]>();

function ensureStoreLoaded(): AuthStoreData {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return { version: 2, accounts: {}, auditLogs: [] };
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<AuthStoreData>;
    const accounts: Record<string, StoredAuthAccount> = {};
    if (parsed.accounts && typeof parsed.accounts === 'object') {
      for (const [k, v] of Object.entries(parsed.accounts)) {
        accounts[k] = {
          ...v,
          schoolId: v.schoolId || (v.role === 'super_admin' ? 'platform' : 'sch_dps_noida'),
        };
      }
    }
    return {
      version: 2,
      accounts,
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
    };
  } catch (err) {
    console.error('Failed to read auth store:', err instanceof Error ? err.message : 'unknown');
  }
  return { version: 2, accounts: {}, auditLogs: [] };
}

let store: AuthStoreData = ensureStoreLoaded();

function persistStore(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, STORE_PATH);
  } catch (err) {
    console.error('Failed to persist auth store:', err instanceof Error ? err.message : 'unknown');
  }
}

export function appendAuditLog(entry: Omit<PlatformAuditLog, 'id' | 'createdAt'>): PlatformAuditLog {
  const log: PlatformAuditLog = {
    id: `aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    ...entry,
    createdAt: new Date().toISOString(),
  };
  store.auditLogs.unshift(log);
  if (store.auditLogs.length > 500) {
    store.auditLogs = store.auditLogs.slice(0, 500);
  }
  persistStore();
  return log;
}

export function getAuditLogs(schoolId?: string): PlatformAuditLog[] {
  if (!schoolId) return store.auditLogs;
  return store.auditLogs.filter((l) => l.schoolId === schoolId);
}

function getEnvAdminUserId(): string {
  return (process.env.TRACKMYBUS_ADMIN_USER_ID || 'admin').trim().toLowerCase();
}

function getEnvAdminPasscode(): string {
  return (process.env.ADMIN_BOOTSTRAP_PASSCODE || '').trim();
}

function getEnvSuperAdminUserId(): string {
  return (process.env.SUPER_ADMIN_USER_ID || 'superadmin').trim().toLowerCase();
}

function getEnvSuperAdminPasscode(): string {
  return (process.env.SUPER_ADMIN_PASSCODE || '').trim();
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function deriveScrypt(password: string, saltBase64: string): Promise<Buffer> {
  const salt = Buffer.from(saltBase64, 'base64');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashPassword(password: string): Promise<{ salt: string; hash: string }> {
  const salt = crypto.randomBytes(16).toString('base64');
  const derived = await deriveScrypt(password, salt);
  return { salt, hash: derived.toString('base64') };
}

async function verifyPassword(password: string, saltBase64: string, hashBase64: string): Promise<boolean> {
  const derived = await deriveScrypt(password, saltBase64);
  const expected = Buffer.from(hashBase64, 'base64');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

async function runDummyVerify(password: string): Promise<void> {
  if (!dummyHashPromise) {
    dummyHashPromise = deriveScrypt('trackmybus-timing-shield', DUMMY_SALT);
  }
  const expected = await dummyHashPromise;
  const candidate = await deriveScrypt(password, DUMMY_SALT);
  crypto.timingSafeEqual(candidate, expected);
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = crypto.createHash('sha256').update(a).digest();
  const bufB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(bufA, bufB);
}

export function normalizeUserId(raw: string): string {
  return raw.trim().toLowerCase();
}

export function toPublicUser(acc: StoredAuthAccount): PublicAuthUser {
  const now = Date.now();
  const hasActiveResetCode = Boolean(
    acc.resetTokenHash &&
      acc.resetTokenExpiresAt &&
      new Date(acc.resetTokenExpiresAt).getTime() > now
  );
  const school =
    acc.role !== 'super_admin' && schoolLookupFn ? schoolLookupFn(acc.schoolId) : null;
  return {
    userId: acc.displayUserId,
    displayName: acc.displayName,
    role: acc.role,
    schoolId: acc.schoolId,
    schoolName: school?.name,
    schoolCode: school?.code,
    schoolLogoUrl: school?.logoUrl,
    status: acc.status,
    linkedEntityId: acc.linkedEntityId || undefined,
    email: acc.email || undefined,
    phone: acc.phone || undefined,
    mustChangePassword: acc.mustChangePassword,
    resetRequestedAt: acc.resetRequestedAt || undefined,
    hasActiveResetCode,
    lastLoginAt: acc.lastLoginAt || undefined,
    createdAt: acc.createdAt,
    updatedAt: acc.updatedAt,
  };
}

function hasAnySuperAdminAccount(): boolean {
  return Object.values(store.accounts).some(
    (a) => a.role === 'super_admin' && a.status === 'active'
  );
}

function hasAnySchoolAdminAccount(): boolean {
  return Object.values(store.accounts).some(
    (a) => (a.role === 'admin' || a.role === 'principal') && a.status === 'active'
  );
}

function checkRateLimit(bucketKey: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  const existing = (rateBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);
  if (existing.length >= RATE_MAX_ATTEMPTS) {
    const oldest = existing[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
    rateBuckets.set(bucketKey, existing);
    return { allowed: false, retryAfterSec };
  }
  existing.push(now);
  rateBuckets.set(bucketKey, existing);
  return { allowed: true, retryAfterSec: 0 };
}

function clearRateLimit(bucketKey: string): void {
  rateBuckets.delete(bucketKey);
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const fwd = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return fwd === 'https';
}

function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Strict');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly'];
  if (isHttpsRequest(req)) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Strict');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function verifyCsrfIfCookieAuth(req: Request, usedCookie: boolean): boolean {
  if (!usedCookie) return true;
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  if (req.headers['x-requested-with'] === 'TrackMyBus') return true;
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function extractSessionToken(req: Request): { token: string | null; usedCookie: boolean } {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, usedCookie: false };
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], usedCookie: true };
  }
  return { token: null, usedCookie: false };
}

function createSession(
  userId: string,
  role: AuthRole,
  schoolId: string
): { rawToken: string; session: StoredSession } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(rawToken);
  const now = Date.now();
  const session: StoredSession = {
    tokenHash,
    userId,
    role,
    schoolId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  sessions.set(tokenHash, session);
  return { rawToken, session };
}

export function revokeUserSessions(userId: string, exceptTokenHash?: string): void {
  for (const [hash, sess] of sessions.entries()) {
    if (sess.userId === userId && hash !== exceptTokenHash) {
      sessions.delete(hash);
    }
  }
}

export function revokeSchoolSessions(schoolId: string): void {
  for (const [hash, sess] of sessions.entries()) {
    if (sess.role !== 'super_admin' && sess.schoolId === schoolId) {
      sessions.delete(hash);
    }
  }
}

function generateOneTimeResetCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

// Internal helpers for tenant module (atomic school + principal provisioning)
export function accountExists(rawUserId: string): boolean {
  return Boolean(store.accounts[normalizeUserId(rawUserId)]);
}

export function getAccountsBySchool(schoolId?: string): StoredAuthAccount[] {
  const all = Object.values(store.accounts);
  if (!schoolId) return all;
  return all.filter((a) => a.schoolId === schoolId);
}

export async function createSchoolAccountInternal(input: {
  userId: string;
  displayName: string;
  role: Exclude<AuthRole, 'super_admin'>;
  schoolId: string;
  password: string;
  email?: string;
  phone?: string;
  linkedEntityId?: string;
  mustChangePassword?: boolean;
}): Promise<PublicAuthUser> {
  const normalized = normalizeUserId(input.userId);
  if (store.accounts[normalized]) {
    throw new Error(`User ID "${input.userId}" is already in use.`);
  }
  const { salt, hash } = await hashPassword(input.password);
  const nowIso = new Date().toISOString();
  const account: StoredAuthAccount = {
    userId: normalized,
    displayUserId: input.userId.trim(),
    displayName: input.displayName.trim(),
    role: input.role,
    schoolId: input.schoolId,
    passwordSalt: salt,
    passwordHash: hash,
    status: 'active',
    email: input.email?.trim() || undefined,
    phone: input.phone?.trim() || undefined,
    linkedEntityId: input.linkedEntityId?.trim() || undefined,
    mustChangePassword: input.mustChangePassword ?? true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  store.accounts[normalized] = account;
  persistStore();
  return toPublicUser(account);
}

export function issueResetCodeInternal(rawUserId: string): {
  userId: string;
  resetCode: string;
  expiresAt: string;
  user: PublicAuthUser;
} {
  const normalized = normalizeUserId(rawUserId);
  const account = store.accounts[normalized];
  if (!account) {
    throw new Error('Account not found.');
  }
  const rawCode = generateOneTimeResetCode();
  account.resetTokenHash = hashToken(rawCode);
  account.resetTokenExpiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString();
  account.updatedAt = new Date().toISOString();
  persistStore();
  return {
    userId: account.displayUserId,
    resetCode: rawCode,
    expiresAt: account.resetTokenExpiresAt,
    user: toPublicUser(account),
  };
}

export interface AuthedRequest extends Request {
  authUser?: StoredAuthAccount;
  authSession?: StoredSession;
}

function getAuthenticatedAccount(req: Request): {
  session: StoredSession;
  account: StoredAuthAccount;
  usedCookie: boolean;
} | null {
  const { token, usedCookie } = extractSessionToken(req);
  if (!token) return null;
  const tokenHash = hashToken(token);
  const sess = sessions.get(tokenHash);
  if (!sess) return null;
  const now = Date.now();
  if (sess.expiresAt <= now) {
    sessions.delete(tokenHash);
    return null;
  }

  // Env-configured Super Admin override
  const envSuperId = getEnvSuperAdminUserId();
  if (getEnvSuperAdminPasscode() && sess.userId === envSuperId && sess.role === 'super_admin') {
    sess.lastSeenAt = now;
    sess.expiresAt = now + SESSION_TTL_MS;
    const nowIso = new Date().toISOString();
    const stored = store.accounts[envSuperId];
    return {
      session: sess,
      usedCookie,
      account: stored || {
        userId: envSuperId,
        displayUserId: process.env.SUPER_ADMIN_USER_ID || 'superadmin',
        displayName: 'TrackMyBus Platform Owner',
        role: 'super_admin',
        schoolId: 'platform',
        passwordSalt: '',
        passwordHash: '',
        status: 'active',
        mustChangePassword: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
  }

  // Env-configured School Admin override
  const envAdminId = getEnvAdminUserId();
  if (getEnvAdminPasscode() && sess.userId === envAdminId && sess.role === 'admin') {
    sess.lastSeenAt = now;
    sess.expiresAt = now + SESSION_TTL_MS;
    const nowIso = new Date().toISOString();
    const stored = store.accounts[envAdminId];
    return {
      session: sess,
      usedCookie,
      account: stored || {
        userId: envAdminId,
        displayUserId: process.env.TRACKMYBUS_ADMIN_USER_ID || 'admin',
        displayName: 'School Transport Admin',
        role: 'admin',
        schoolId: 'sch_dps_noida',
        passwordSalt: '',
        passwordHash: '',
        status: 'active',
        mustChangePassword: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
  }

  const account = store.accounts[sess.userId];
  if (!account || account.status !== 'active') {
    sessions.delete(tokenHash);
    return null;
  }

  // Immediately reject sessions if the user's school is deactivated/suspended
  if (account.role !== 'super_admin' && schoolLookupFn) {
    const school = schoolLookupFn(account.schoolId);
    if (school && school.status !== 'active') {
      sessions.delete(tokenHash);
      return null;
    }
  }

  sess.lastSeenAt = now;
  sess.expiresAt = now + SESSION_TTL_MS;
  return { session: sess, account, usedCookie };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const result = getAuthenticatedAccount(req);
  if (!result) {
    res.status(401).json({ error: 'Authentication required. Please log in.' });
    return;
  }
  if (!verifyCsrfIfCookieAuth(req, result.usedCookie)) {
    res.status(403).json({ error: 'Invalid request origin.' });
    return;
  }
  (req as AuthedRequest).authUser = result.account;
  (req as AuthedRequest).authSession = result.session;
  next();
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    const authUser = (req as AuthedRequest).authUser;
    if (!authUser || authUser.role !== 'super_admin') {
      res.status(403).json({ error: 'Platform Owner (Super Admin) authorization required.' });
      return;
    }
    next();
  });
}

export function requireSchoolAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    const authUser = (req as AuthedRequest).authUser;
    if (
      !authUser ||
      (authUser.role !== 'super_admin' &&
        authUser.role !== 'principal' &&
        authUser.role !== 'admin')
    ) {
      res.status(403).json({ error: 'School Principal or Administrator access required.' });
      return;
    }
    next();
  });
}

// Cleanup expired sessions & rate buckets periodically
setInterval(() => {
  const now = Date.now();
  for (const [hash, sess] of sessions.entries()) {
    if (sess.expiresAt <= now) sessions.delete(hash);
  }
  const cutoff = now - RATE_WINDOW_MS;
  for (const [k, list] of rateBuckets.entries()) {
    const filtered = list.filter((ts) => ts > cutoff);
    if (filtered.length === 0) rateBuckets.delete(k);
    else rateBuckets.set(k, filtered);
  }
}, 5 * 60 * 1000).unref();

export function createAuthRouter(): Router {
  const router = Router();

  // ------------------------------------------------------------------
  // Public Auth Status (never leaks usernames, secrets, or super_admin flag details)
  // ------------------------------------------------------------------
  router.get('/auth/status', (_req, res) => {
    const envAdminConfigured = Boolean(getEnvAdminPasscode());
    const needsAdminSetup = !envAdminConfigured && !hasAnySchoolAdminAccount();
    res.json({
      needsAdminSetup,
      envAdminConfigured,
      totalAccounts: Object.values(store.accounts).filter((a) => a.role !== 'super_admin').length,
    });
  });

  // One-time School Admin bootstrap (locks permanently once claimed or when env secret is set)
  router.post('/auth/bootstrap-admin', async (req, res) => {
    if (getEnvAdminPasscode() || hasAnySchoolAdminAccount()) {
      res.status(403).json({ error: 'Initial admin setup is already completed.' });
      return;
    }
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid admin setup input.' });
      return;
    }

    const userId = normalizeUserId(parsed.data.userId);
    if (store.accounts[userId]) {
      res.status(409).json({ error: 'That User ID already exists.' });
      return;
    }

    const defaultSchoolId = 'sch_dps_noida';
    const { salt, hash } = await hashPassword(parsed.data.password);
    const nowIso = new Date().toISOString();
    const account: StoredAuthAccount = {
      userId,
      displayUserId: parsed.data.userId.trim(),
      displayName: parsed.data.displayName,
      role: 'admin',
      schoolId: defaultSchoolId,
      passwordSalt: salt,
      passwordHash: hash,
      status: 'active',
      email: parsed.data.email || undefined,
      mustChangePassword: false,
      lastLoginAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    store.accounts[userId] = account;
    persistStore();
    appendAuditLog({
      schoolId: defaultSchoolId,
      actorUserId: account.displayUserId,
      actorRole: 'admin',
      action: 'admin_bootstrapped',
      entityType: 'user',
      entityId: account.displayUserId,
      summary: `Primary school administrator "${account.displayUserId}" created via first-run setup.`,
    });

    const { rawToken } = createSession(userId, 'admin', defaultSchoolId);
    setSessionCookie(req, res, rawToken);
    res.status(201).json({
      user: toPublicUser(account),
      accessToken: rawToken,
      message: 'Primary administrator account created securely.',
    });
  });

  // ------------------------------------------------------------------
  // Hidden / Protected Super Admin Auth Endpoints
  // ------------------------------------------------------------------
  router.get('/super-admin/status', (_req, res) => {
    const envConfigured = Boolean(getEnvSuperAdminPasscode());
    const needsSetup = !envConfigured && !hasAnySuperAdminAccount();
    res.json({ needsSetup, envConfigured });
  });

  router.post('/super-admin/bootstrap', async (req, res) => {
    if (getEnvSuperAdminPasscode() || hasAnySuperAdminAccount()) {
      res.status(403).json({ error: 'Platform Owner setup is already completed.' });
      return;
    }
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup details.' });
      return;
    }
    const userId = normalizeUserId(parsed.data.userId);
    if (store.accounts[userId]) {
      res.status(409).json({ error: 'That User ID is already in use.' });
      return;
    }
    const { salt, hash } = await hashPassword(parsed.data.password);
    const nowIso = new Date().toISOString();
    const account: StoredAuthAccount = {
      userId,
      displayUserId: parsed.data.userId.trim(),
      displayName: parsed.data.displayName,
      role: 'super_admin',
      schoolId: 'platform',
      passwordSalt: salt,
      passwordHash: hash,
      status: 'active',
      email: parsed.data.email || undefined,
      mustChangePassword: false,
      lastLoginAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.accounts[userId] = account;
    persistStore();
    appendAuditLog({
      schoolId: 'platform',
      actorUserId: account.displayUserId,
      actorRole: 'super_admin',
      action: 'super_admin_bootstrapped',
      entityType: 'super_admin',
      entityId: account.displayUserId,
      summary: `Platform Owner "${account.displayUserId}" initialized.`,
    });
    const { rawToken } = createSession(userId, 'super_admin', 'platform');
    setSessionCookie(req, res, rawToken);
    res.status(201).json({ user: toPublicUser(account), accessToken: rawToken });
  });

  router.post('/super-admin/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter Super Admin ID and password.' });
      return;
    }
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const userId = normalizeUserId(parsed.data.userId);
    const bucketKey = `super:${ip}:${userId}`;
    const rate = checkRateLimit(bucketKey);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many login attempts. Please wait ${Math.ceil(rate.retryAfterSec / 60)} minute(s).`,
      });
      return;
    }

    const envId = getEnvSuperAdminUserId();
    const envPass = getEnvSuperAdminPasscode();
    if (envPass && userId === envId) {
      if (timingSafeStringEqual(parsed.data.password, envPass)) {
        clearRateLimit(bucketKey);
        const nowIso = new Date().toISOString();
        const envAcc: StoredAuthAccount = {
          userId: envId,
          displayUserId: process.env.SUPER_ADMIN_USER_ID || 'superadmin',
          displayName: 'TrackMyBus Platform Owner',
          role: 'super_admin',
          schoolId: 'platform',
          passwordSalt: '',
          passwordHash: '',
          status: 'active',
          mustChangePassword: false,
          lastLoginAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        const { rawToken } = createSession(envId, 'super_admin', 'platform');
        setSessionCookie(req, res, rawToken);
        appendAuditLog({
          schoolId: 'platform',
          actorUserId: envAcc.displayUserId,
          actorRole: 'super_admin',
          action: 'super_admin_login',
          entityType: 'session',
          entityId: envAcc.displayUserId,
          summary: 'Platform Owner signed in via protected route.',
        });
        res.json({ user: toPublicUser(envAcc), accessToken: rawToken });
        return;
      }
      await runDummyVerify(parsed.data.password);
      res.status(401).json({ error: 'Invalid Platform Owner credentials.' });
      return;
    }

    const account = store.accounts[userId];
    if (!account || account.role !== 'super_admin') {
      await runDummyVerify(parsed.data.password);
      res.status(401).json({ error: 'Invalid Platform Owner credentials.' });
      return;
    }
    if (account.status !== 'active') {
      await runDummyVerify(parsed.data.password);
      res.status(403).json({ error: 'Platform Owner account is suspended.' });
      return;
    }
    const valid = await verifyPassword(parsed.data.password, account.passwordSalt, account.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid Platform Owner credentials.' });
      return;
    }
    clearRateLimit(bucketKey);
    account.lastLoginAt = new Date().toISOString();
    account.updatedAt = account.lastLoginAt;
    persistStore();
    appendAuditLog({
      schoolId: 'platform',
      actorUserId: account.displayUserId,
      actorRole: 'super_admin',
      action: 'super_admin_login',
      entityType: 'session',
      entityId: account.displayUserId,
      summary: 'Platform Owner signed in via protected route.',
    });
    const { rawToken } = createSession(account.userId, 'super_admin', 'platform');
    setSessionCookie(req, res, rawToken);
    res.json({ user: toPublicUser(account), accessToken: rawToken });
  });

  // ------------------------------------------------------------------
  // Public School User Login (rejects super_admin to keep it isolated!)
  // ------------------------------------------------------------------
  router.post('/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please enter your User ID and password.' });
      return;
    }

    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const userId = normalizeUserId(parsed.data.userId);
    const bucketKey = `login:${ip}:${userId}`;
    const rate = checkRateLimit(bucketKey);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many login attempts. Please wait ${Math.ceil(rate.retryAfterSec / 60)} minute(s) and try again.`,
      });
      return;
    }

    const envAdminId = getEnvAdminUserId();
    const envPass = getEnvAdminPasscode();
    if (envPass && userId === envAdminId) {
      if (timingSafeStringEqual(parsed.data.password, envPass)) {
        clearRateLimit(bucketKey);
        const nowIso = new Date().toISOString();
        const stored = store.accounts[envAdminId];
        const envAccount: StoredAuthAccount = stored
          ? { ...stored, role: 'admin', status: 'active', lastLoginAt: nowIso, updatedAt: nowIso }
          : {
              userId: envAdminId,
              displayUserId: process.env.TRACKMYBUS_ADMIN_USER_ID || 'admin',
              displayName: 'School Transport Admin',
              role: 'admin',
              schoolId: 'sch_dps_noida',
              passwordSalt: '',
              passwordHash: '',
              status: 'active',
              mustChangePassword: false,
              lastLoginAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
        const { rawToken } = createSession(envAdminId, 'admin', envAccount.schoolId);
        setSessionCookie(req, res, rawToken);
        res.json({ user: toPublicUser(envAccount), accessToken: rawToken });
        return;
      }
      await runDummyVerify(parsed.data.password);
      res.status(401).json({ error: 'Invalid User ID or password.' });
      return;
    }

    const account = store.accounts[userId];
    // Explicitly refuse super_admin credentials on the public login endpoint
    if (!account || account.role === 'super_admin') {
      await runDummyVerify(parsed.data.password);
      res.status(401).json({ error: 'Invalid User ID or password.' });
      return;
    }

    if (account.status !== 'active') {
      await runDummyVerify(parsed.data.password);
      res.status(403).json({
        error: 'This account has been suspended. Please contact your school administrator.',
      });
      return;
    }

    const valid = await verifyPassword(parsed.data.password, account.passwordSalt, account.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid User ID or password.' });
      return;
    }

    // Check school account status before allowing login
    if (schoolLookupFn) {
      const school = schoolLookupFn(account.schoolId);
      if (school && school.status !== 'active') {
        res.status(403).json({
          error: `School "${school.name}" is currently ${school.status}. Please contact TrackMyBus support.`,
        });
        return;
      }
    }

    clearRateLimit(bucketKey);
    const nowIso = new Date().toISOString();
    account.lastLoginAt = nowIso;
    account.updatedAt = nowIso;
    persistStore();

    appendAuditLog({
      schoolId: account.schoolId,
      actorUserId: account.displayUserId,
      actorRole: account.role,
      action: 'user_login',
      entityType: 'session',
      entityId: account.displayUserId,
      summary: `${account.role.replace('_', ' ')} "${account.displayUserId}" signed in.`,
    });

    const { rawToken } = createSession(account.userId, account.role, account.schoolId);
    setSessionCookie(req, res, rawToken);
    res.json({ user: toPublicUser(account), accessToken: rawToken });
  });

  // Restore Session
  router.get('/auth/session', (req, res) => {
    const result = getAuthenticatedAccount(req);
    if (!result) {
      res.status(401).json({ error: 'No active session.' });
      return;
    }
    res.json({ user: toPublicUser(result.account) });
  });

  // Logout
  router.post('/auth/logout', (req, res) => {
    const { token } = extractSessionToken(req);
    if (token) {
      sessions.delete(hashToken(token));
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Change own password
  router.post('/auth/change-password', requireAuth, async (req, res) => {
    const authUser = (req as AuthedRequest).authUser!;
    const authSession = (req as AuthedRequest).authSession!;
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input.' });
      return;
    }

    if (
      (getEnvAdminPasscode() && authUser.userId === getEnvAdminUserId()) ||
      (getEnvSuperAdminPasscode() && authUser.userId === getEnvSuperAdminUserId())
    ) {
      res.status(400).json({
        error: 'This password is managed via server environment Secrets.',
      });
      return;
    }

    const stored = store.accounts[authUser.userId];
    if (!stored) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    const matches = await verifyPassword(
      parsed.data.currentPassword,
      stored.passwordSalt,
      stored.passwordHash
    );
    if (!matches) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    const { salt, hash } = await hashPassword(parsed.data.newPassword);
    stored.passwordSalt = salt;
    stored.passwordHash = hash;
    stored.mustChangePassword = false;
    stored.resetTokenHash = undefined;
    stored.resetTokenExpiresAt = undefined;
    stored.resetRequestedAt = undefined;
    stored.updatedAt = new Date().toISOString();
    persistStore();
    revokeUserSessions(stored.userId, authSession.tokenHash);
    appendAuditLog({
      schoolId: stored.schoolId,
      actorUserId: stored.displayUserId,
      actorRole: stored.role,
      action: 'password_changed',
      entityType: 'user',
      entityId: stored.displayUserId,
      summary: `Account "${stored.displayUserId}" changed its password.`,
    });
    res.json({ ok: true, user: toPublicUser(stored), message: 'Password updated successfully.' });
  });

  // Forgot Password (non-enumerating; excludes super_admin for extra protection)
  router.post('/auth/forgot-password', (req, res) => {
    const parsed = forgotSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid User ID.' });
      return;
    }
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const userId = normalizeUserId(parsed.data.userId);
    const rate = checkRateLimit(`forgot:${ip}:${userId}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Too many reset requests. Please try again shortly.' });
      return;
    }

    const account = store.accounts[userId];
    if (account && account.status === 'active' && account.role !== 'super_admin') {
      account.resetRequestedAt = new Date().toISOString();
      account.updatedAt = account.resetRequestedAt;
      persistStore();
    }

    res.json({
      ok: true,
      message:
        'If an active account matches that User ID, a password reset request has been logged for your school administrator to issue a one-time reset code.',
    });
  });

  // Complete Password Reset
  router.post('/auth/reset-password', async (req, res) => {
    const parsed = resetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset details.' });
      return;
    }
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const userId = normalizeUserId(parsed.data.userId);
    const rate = checkRateLimit(`reset:${ip}:${userId}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: 'Too many reset attempts. Please try again later.' });
      return;
    }

    const account = store.accounts[userId];
    if (
      !account ||
      account.role === 'super_admin' ||
      account.status !== 'active' ||
      !account.resetTokenHash ||
      !account.resetTokenExpiresAt
    ) {
      await runDummyVerify(parsed.data.newPassword);
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }

    if (new Date(account.resetTokenExpiresAt).getTime() <= Date.now()) {
      account.resetTokenHash = undefined;
      account.resetTokenExpiresAt = undefined;
      persistStore();
      res.status(400).json({ error: 'This reset code has expired. Please request a new code.' });
      return;
    }

    const candidateHash = hashToken(parsed.data.resetCode.trim().toUpperCase());
    if (!timingSafeStringEqual(candidateHash, account.resetTokenHash)) {
      res.status(400).json({ error: 'Invalid or expired reset code.' });
      return;
    }

    const { salt, hash } = await hashPassword(parsed.data.newPassword);
    account.passwordSalt = salt;
    account.passwordHash = hash;
    account.mustChangePassword = false;
    account.resetTokenHash = undefined;
    account.resetTokenExpiresAt = undefined;
    account.resetRequestedAt = undefined;
    account.updatedAt = new Date().toISOString();
    persistStore();
    revokeUserSessions(account.userId);
    clearRateLimit(`reset:${ip}:${userId}`);
    res.json({ ok: true, message: 'Password reset successfully. You may now log in with your new password.' });
  });

  // ------------------------------------------------------------------
  // Tenant-Isolated User Account Management (/api/admin/users)
  // Super Admin: platform-wide (optional ?schoolId=...)
  // Principal / School Admin: strictly locked to their own schoolId!
  // ------------------------------------------------------------------
  router.get('/admin/users', requireSchoolAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const requestedSchoolId =
      typeof req.query.schoolId === 'string' && req.query.schoolId.trim()
        ? req.query.schoolId.trim()
        : undefined;

    if (caller.role !== 'super_admin' && requestedSchoolId && requestedSchoolId !== caller.schoolId) {
      appendAuditLog({
        schoolId: caller.schoolId,
        actorUserId: caller.displayUserId,
        actorRole: caller.role,
        action: 'cross_tenant_blocked',
        entityType: 'user_list',
        entityId: requestedSchoolId,
        summary: `Blocked attempt by ${caller.role} "${caller.displayUserId}" to read users from school "${requestedSchoolId}".`,
      });
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }

    const scopeSchoolId = caller.role === 'super_admin' ? requestedSchoolId : caller.schoolId;
    const accounts = Object.values(store.accounts)
      .filter((a) => {
        if (caller.role !== 'super_admin' && a.role === 'super_admin') return false;
        if (scopeSchoolId && a.schoolId !== scopeSchoolId) return false;
        return true;
      })
      .map(toPublicUser)
      .sort((a, b) => a.schoolId.localeCompare(b.schoolId) || a.role.localeCompare(b.role) || a.userId.localeCompare(b.userId));
    res.json({ users: accounts });
  });

  router.post('/admin/users', requireSchoolAdmin, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const parsed = createAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid account details.' });
      return;
    }

    // Strict tenant isolation: non-super-admins CANNOT choose another schoolId or create Principals
    let targetSchoolId: string;
    if (caller.role === 'super_admin') {
      targetSchoolId = parsed.data.schoolId || 'sch_dps_noida';
    } else {
      if (parsed.data.schoolId && parsed.data.schoolId !== caller.schoolId) {
        appendAuditLog({
          schoolId: caller.schoolId,
          actorUserId: caller.displayUserId,
          actorRole: caller.role,
          action: 'cross_tenant_blocked',
          entityType: 'user',
          entityId: parsed.data.userId,
          summary: `Blocked attempt by ${caller.role} "${caller.displayUserId}" to create user in school "${parsed.data.schoolId}".`,
        });
        res.status(403).json({ error: 'You may only create accounts for your own school.' });
        return;
      }
      if (parsed.data.role === 'principal' && caller.role !== 'principal') {
        res.status(403).json({ error: 'Only Super Admin can create Principal accounts.' });
        return;
      }
      if (
        !SCHOOL_ADMIN_CREATABLE_ROLES.includes(
          parsed.data.role as (typeof SCHOOL_ADMIN_CREATABLE_ROLES)[number]
        )
      ) {
        res.status(403).json({ error: 'Only Super Admin can assign the Principal role.' });
        return;
      }
      targetSchoolId = caller.schoolId;
    }

    try {
      const created = await createSchoolAccountInternal({
        userId: parsed.data.userId,
        displayName: parsed.data.displayName,
        role: parsed.data.role,
        schoolId: targetSchoolId,
        password: parsed.data.password,
        linkedEntityId: parsed.data.linkedEntityId || undefined,
        email: parsed.data.email || undefined,
        phone: parsed.data.phone || undefined,
        mustChangePassword: parsed.data.mustChangePassword ?? true,
      });
      appendAuditLog({
        schoolId: targetSchoolId,
        actorUserId: caller.displayUserId,
        actorRole: caller.role,
        action: 'user_created',
        entityType: 'user',
        entityId: created.userId,
        summary: `Created ${created.role} account "${created.userId}" in school "${targetSchoolId}".`,
      });
      res.status(201).json({ user: created });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to create account.' });
    }
  });

  router.patch('/admin/users/:userId', requireSchoolAdmin, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const targetId = normalizeUserId(req.params.userId);
    const account = store.accounts[targetId];
    if (!account) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    // Tenant boundary check!
    if (caller.role !== 'super_admin' && (account.role === 'super_admin' || account.schoolId !== caller.schoolId)) {
      appendAuditLog({
        schoolId: caller.schoolId,
        actorUserId: caller.displayUserId,
        actorRole: caller.role,
        action: 'cross_tenant_blocked',
        entityType: 'user',
        entityId: account.displayUserId,
        summary: `Blocked cross-school modify attempt on "${account.displayUserId}".`,
      });
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }

    const parsed = updateAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload.' });
      return;
    }

    if (caller.role !== 'super_admin' && parsed.data.role && (parsed.data.role === 'super_admin' || parsed.data.role === 'principal')) {
      res.status(403).json({ error: 'Only Super Admin can assign Principal or Super Admin roles.' });
      return;
    }

    if (parsed.data.status === 'suspended' && targetId === caller.userId) {
      res.status(400).json({ error: 'You cannot suspend your own active account.' });
      return;
    }

    if (parsed.data.displayName !== undefined) account.displayName = parsed.data.displayName;
    if (parsed.data.role !== undefined) account.role = parsed.data.role;
    if (parsed.data.status !== undefined) account.status = parsed.data.status;
    if (parsed.data.linkedEntityId !== undefined) {
      account.linkedEntityId = parsed.data.linkedEntityId || undefined;
    }
    if (parsed.data.email !== undefined) account.email = parsed.data.email || undefined;
    if (parsed.data.phone !== undefined) account.phone = parsed.data.phone || undefined;
    if (parsed.data.mustChangePassword !== undefined) {
      account.mustChangePassword = parsed.data.mustChangePassword;
    }

    if (parsed.data.newPassword) {
      const { salt, hash } = await hashPassword(parsed.data.newPassword);
      account.passwordSalt = salt;
      account.passwordHash = hash;
      account.mustChangePassword = parsed.data.mustChangePassword ?? true;
      account.resetTokenHash = undefined;
      account.resetTokenExpiresAt = undefined;
      account.resetRequestedAt = undefined;
      revokeUserSessions(account.userId);
    }

    if (account.status === 'suspended') {
      revokeUserSessions(account.userId);
    }

    account.updatedAt = new Date().toISOString();
    persistStore();
    appendAuditLog({
      schoolId: account.schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: 'user_updated',
      entityType: 'user',
      entityId: account.displayUserId,
      summary: `Updated account "${account.displayUserId}" (status: ${account.status}).`,
    });
    res.json({ user: toPublicUser(account) });
  });

  router.post('/admin/users/:userId/issue-reset-code', requireSchoolAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const targetId = normalizeUserId(req.params.userId);
    const account = store.accounts[targetId];
    if (!account) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (caller.role !== 'super_admin' && (account.role === 'super_admin' || account.schoolId !== caller.schoolId)) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const result = issueResetCodeInternal(targetId);
    appendAuditLog({
      schoolId: account.schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: 'reset_code_issued',
      entityType: 'user',
      entityId: account.displayUserId,
      summary: `Issued 15-minute single-use password reset code for "${account.displayUserId}".`,
    });
    res.json(result);
  });

  router.delete('/admin/users/:userId', requireSchoolAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const targetId = normalizeUserId(req.params.userId);
    const account = store.accounts[targetId];
    if (!account) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (caller.role !== 'super_admin' && (account.role === 'super_admin' || account.schoolId !== caller.schoolId)) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    if (targetId === caller.userId) {
      res.status(400).json({ error: 'You cannot delete your own active account.' });
      return;
    }
    if (account.role === 'super_admin') {
      const otherSupers = Object.values(store.accounts).filter(
        (a) => a.userId !== targetId && a.role === 'super_admin' && a.status === 'active'
      );
      if (otherSupers.length === 0 && !getEnvSuperAdminPasscode()) {
        res.status(400).json({ error: 'Cannot delete the last active Super Admin account.' });
        return;
      }
    }
    revokeUserSessions(account.userId);
    delete store.accounts[targetId];
    persistStore();
    appendAuditLog({
      schoolId: account.schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: 'user_deleted',
      entityType: 'user',
      entityId: account.displayUserId,
      summary: `Deleted account "${account.displayUserId}".`,
    });
    res.json({ ok: true });
  });

  return router;
}
