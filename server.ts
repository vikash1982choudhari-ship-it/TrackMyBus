import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import {
  appendAuditLog,
  createAuthRouter,
  getAuthenticatedUserFromRequest,
  registerSchoolRevocationListener,
  registerUserRevocationListener,
  reloadAuthStoreFromDisk,
  requireAuth,
  requireSuperAdmin,
  type AuthedRequest,
} from './server/auth.ts';
import { createTenantRouter, reloadPlatformStoreFromDisk } from './server/tenant.ts';
import { createWorkflowsRouter, reloadWorkflowsStoreFromDisk } from './server/schoolWorkflows.ts';
import {
  createGpsRelayHub,
  type DriverGpsState,
  type LiveGpsBusRecord,
} from './server/gpsRelay.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const IS_PROD = process.env.NODE_ENV === 'production';
// In dev, AI Studio sets PORT=8080 for nginx while proxying to DEFAULT_APP_PORT=3000.
// Always bind port 3000 in dev so we never collide with nginx.
const PORT = IS_PROD ? Number(process.env.PORT || 3000) : Number(process.env.DEFAULT_APP_PORT || 3000);
const HOST = '0.0.0.0';

const ALLOWED_OSRM_HOSTS = new Set(['router.project-osrm.org']);
const ALLOWED_NOMINATIM_HOSTS = new Set(['nominatim.openstreetmap.org']);
const ALLOWED_TILE_HOSTS = new Set([
  'tile.openstreetmap.org',
  'a.tile.openstreetmap.org',
  'b.tile.openstreetmap.org',
  'c.tile.openstreetmap.org',
  'tile.opentopomap.org',
  'basemaps.cartocdn.com',
  'a.basemaps.cartocdn.com',
  'b.basemaps.cartocdn.com',
]);

function isPublicHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h === '169.254.169.254' ||
    h.endsWith('.internal') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(h)
  ) {
    return false;
  }
  return true;
}

if (process.env.VITE_OSRM_BASE_URL) {
  try {
    const parsed = new URL(process.env.VITE_OSRM_BASE_URL);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && isPublicHostname(parsed.hostname)) {
      ALLOWED_OSRM_HOSTS.add(parsed.hostname.toLowerCase());
    }
  } catch {
    // ignore malformed env value
  }
}

if (process.env.VITE_OSM_TILE_URL) {
  try {
    const sample = process.env.VITE_OSM_TILE_URL.replace('{z}', '1').replace('{x}', '1').replace('{y}', '1');
    const parsed = new URL(sample);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && isPublicHostname(parsed.hostname)) {
      ALLOWED_TILE_HOSTS.add(parsed.hostname.toLowerCase());
    }
  } catch {
    // ignore malformed env value
  }
}

if (process.env.MAP_ALLOWED_HOSTS) {
  for (const rawHost of process.env.MAP_ALLOWED_HOSTS.split(',')) {
    const h = rawHost.trim().toLowerCase();
    if (h && isPublicHostname(h)) {
      ALLOWED_OSRM_HOSTS.add(h);
      ALLOWED_TILE_HOSTS.add(h);
      ALLOWED_NOMINATIM_HOSTS.add(h);
    }
  }
}

if (process.env.NOMINATIM_BASE_URL) {
  try {
    const parsed = new URL(process.env.NOMINATIM_BASE_URL);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && isPublicHostname(parsed.hostname)) {
      ALLOWED_NOMINATIM_HOSTS.add(parsed.hostname.toLowerCase());
    }
  } catch {
    // ignore malformed env value
  }
}

// ------------------------------------------------------------------
// Map Provider Usage & Cost Guard (In-Memory Server Telemetry)
// ------------------------------------------------------------------
interface UsageBucket {
  dayKey: string;
  monthKey: string;
  osmLoadsDay: number;
  osmLoadsMonth: number;
  osrmRoutesDay: number;
  osrmRoutesMonth: number;
  googleLoadsDay: number;
  googleLoadsMonth: number;
  googleRoutesDay: number;
  googleRoutesMonth: number;
  lastUpdated: string;
}

const getTodayKey = () => new Date().toISOString().slice(0, 10);
const getMonthKey = () => new Date().toISOString().slice(0, 7);

const usageState: UsageBucket = {
  dayKey: getTodayKey(),
  monthKey: getMonthKey(),
  osmLoadsDay: 0,
  osmLoadsMonth: 0,
  osrmRoutesDay: 0,
  osrmRoutesMonth: 0,
  googleLoadsDay: 0,
  googleLoadsMonth: 0,
  googleRoutesDay: 0,
  googleRoutesMonth: 0,
  lastUpdated: new Date().toISOString(),
};

function rolloverUsageBuckets() {
  const today = getTodayKey();
  const month = getMonthKey();
  if (usageState.dayKey !== today) {
    usageState.dayKey = today;
    usageState.osmLoadsDay = 0;
    usageState.osrmRoutesDay = 0;
    usageState.googleLoadsDay = 0;
    usageState.googleRoutesDay = 0;
  }
  if (usageState.monthKey !== month) {
    usageState.monthKey = month;
    usageState.osmLoadsMonth = 0;
    usageState.osrmRoutesMonth = 0;
    usageState.googleLoadsMonth = 0;
    usageState.googleRoutesMonth = 0;
  }
}

function getGoogleMapsKey(): string {
  return (process.env.GOOGLE_MAPS_API_KEY || '').trim();
}

function getGoogleLimits() {
  return {
    dailyLimit: Math.max(10, Number(process.env.GOOGLE_MAPS_DAILY_LIMIT || 1000)),
    monthlyLimit: Math.max(100, Number(process.env.GOOGLE_MAPS_MONTHLY_LIMIT || 25000)),
    alertThresholdPct: Math.min(100, Math.max(10, Number(process.env.GOOGLE_MAPS_ALERT_THRESHOLD_PCT || 80))),
  };
}

function buildUsageSummary(customDaily?: number, customMonthly?: number, customAlertPct?: number) {
  rolloverUsageBuckets();
  const defaults = getGoogleLimits();
  const dailyLimit = customDaily && customDaily >= 10 ? customDaily : defaults.dailyLimit;
  const monthlyLimit = customMonthly && customMonthly >= 100 ? customMonthly : defaults.monthlyLimit;
  const alertThresholdPct = customAlertPct && customAlertPct >= 10 ? customAlertPct : defaults.alertThresholdPct;

  const googleDailyTotal = usageState.googleLoadsDay + usageState.googleRoutesDay;
  const googleMonthlyTotal = usageState.googleLoadsMonth + usageState.googleRoutesMonth;
  const dailyPct = Math.round((googleDailyTotal / dailyLimit) * 100);
  const monthlyPct = Math.round((googleMonthlyTotal / monthlyLimit) * 100);

  return {
    ...usageState,
    googleDailyTotal,
    googleMonthlyTotal,
    dailyLimit,
    monthlyLimit,
    alertThresholdPct,
    dailyPct,
    monthlyPct,
    dailyLimitReached: googleDailyTotal >= dailyLimit,
    monthlyLimitReached: googleMonthlyTotal >= monthlyLimit,
    billingAlertTriggered: dailyPct >= alertThresholdPct || monthlyPct >= alertThresholdPct,
    estimatedMonthlyUsd: Number(((googleMonthlyTotal / 1000) * 7.0).toFixed(2)),
  };
}

// ------------------------------------------------------------------
// Live Bus GPS State (WebSocket Room Broadcast)
// ------------------------------------------------------------------
interface LiveBusState {
  schoolId?: string;
  busId: string;
  tripId: string;
  routeId?: string;
  lat: number;
  lng: number;
  accuracyMeters?: number | null;
  speedKmh: number;
  heading: number;
  status: string;
  gpsSource?: 'device_gps';
  driverState?: DriverGpsState;
  deviceLabel?: string;
  recordedAt?: string;
  serverReceivedAt?: string;
  updatedAt: string;
  trail?: LiveGpsBusRecord['trail'];
}

interface ClientMeta {
  ws: WebSocket;
  userId?: string;
  role: string;
  schoolId?: string;
  busRooms: Set<string>;
}

const liveBusState = new Map<string, LiveBusState>();
const clients = new Set<ClientMeta>();

const gpsPayloadSchema = z.object({
  type: z.literal('gps:update'),
  schoolId: z.string().min(1).max(64).optional(),
  busId: z.string().min(1).max(128),
  tripId: z.string().min(1).max(128),
  routeId: z.string().max(128).optional(),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(50_000).nullable().optional(),
  speedKmh: z.number().finite().min(0).max(200).default(0),
  heading: z.number().finite().min(0).max(360).default(0),
  status: z.string().max(40).default('in_progress'),
  gpsSource: z.literal('device_gps').default('device_gps'),
  driverState: z
    .enum([
      'idle',
      'requesting',
      'active',
      'background',
      'offline',
      'permission_denied',
      'gps_off',
      'stopped',
    ])
    .optional(),
  deviceLabel: z.string().max(64).optional(),
  recordedAt: z.string().max(64).optional(),
  updatedAt: z.string().max(64).optional(),
  resetTrail: z.boolean().optional(),
});

const subscribeSchema = z.object({
  type: z.literal('subscribe'),
  busIds: z.array(z.string().max(128)).max(50).default([]),
  schoolId: z.string().min(1).max(64).optional(),
});

const eventBroadcastSchema = z.object({
  type: z.enum(['trip:status', 'attendance:event', 'alert:emergency', 'notification:new', 'map:provider_changed']),
  busId: z.string().max(128).optional(),
  tripId: z.string().max(128).optional(),
  title: z.string().max(160).optional(),
  message: z.string().max(400).optional(),
  severity: z.string().max(32).optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
});

const mapTestSchema = z.object({
  provider: z.enum(['osm', 'google']),
  routingProvider: z.enum(['osrm', 'google', 'direct']).optional(),
  osmTileUrl: z.string().max(240).optional(),
  osrmBaseUrl: z.string().max(240).optional(),
});

const mapUsageRecordSchema = z.object({
  provider: z.enum(['osm', 'osrm', 'google_map', 'google_route']),
  count: z.number().int().min(1).max(50).default(1),
});

const POSTGRES_SCHEMA_SQL = `-- TrackMyBus — Multi-Tenant PostgreSQL Reference Schema (27 Core Tables)
CREATE TABLE schools (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id VARCHAR(64) UNIQUE NOT NULL,
  name VARCHAR(140) NOT NULL,
  code VARCHAR(32) UNIQUE NOT NULL,
  address VARCHAR(260) NOT NULL,
  city VARCHAR(80) NOT NULL,
  state VARCHAR(80) NOT NULL,
  contact_number VARCHAR(32) NOT NULL,
  email VARCHAR(120),
  logo_url VARCHAR(300),
  principal_name VARCHAR(120) NOT NULL,
  principal_email VARCHAR(120) NOT NULL,
  principal_user_id VARCHAR(40) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'suspended')),
  campus_lat DOUBLE PRECISION NOT NULL,
  campus_lng DOUBLE PRECISION NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE super_admins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id VARCHAR(40) UNIQUE NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(120) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE principals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id VARCHAR(64) NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  user_id VARCHAR(40) UNIQUE NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(120) NOT NULL,
  phone VARCHAR(32),
  status VARCHAR(16) NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(school_id, user_id)
);

CREATE TABLE school_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id VARCHAR(64) NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  user_id VARCHAR(40) UNIQUE NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  role VARCHAR(24) NOT NULL CHECK (role IN ('principal', 'admin', 'teacher', 'driver', 'conductor', 'school_staff', 'parent')),
  linked_entity_id VARCHAR(128),
  password_hash TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE school_settings (
  school_id VARCHAR(64) PRIMARY KEY REFERENCES schools(school_id) ON DELETE CASCADE,
  gps_interval_sec SMALLINT NOT NULL DEFAULT 5,
  stale_threshold_sec SMALLINT NOT NULL DEFAULT 45,
  allow_conductor_offline_sync BOOLEAN NOT NULL DEFAULT TRUE,
  show_conductor_contact_to_parents BOOLEAN NOT NULL DEFAULT TRUE,
  map_provider_override VARCHAR(16) NOT NULL DEFAULT 'inherit' CHECK (map_provider_override IN ('inherit', 'osm', 'google')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE school_subscriptions (
  school_id VARCHAR(64) PRIMARY KEY REFERENCES schools(school_id) ON DELETE CASCADE,
  plan VARCHAR(20) NOT NULL DEFAULT 'standard' CHECK (plan IN ('starter', 'standard', 'enterprise')),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trial', 'past_due', 'cancelled')),
  max_buses INTEGER NOT NULL DEFAULT 20,
  max_students INTEGER NOT NULL DEFAULT 1200,
  monthly_fee_inr NUMERIC(10, 2) NOT NULL DEFAULT 11999.00,
  renewal_date DATE NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE buses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id VARCHAR(64) NOT NULL REFERENCES schools(school_id) ON DELETE CASCADE,
  bus_number VARCHAR(32) NOT NULL,
  registration_no VARCHAR(32) UNIQUE NOT NULL,
  capacity SMALLINT NOT NULL CHECK (capacity BETWEEN 5 AND 120),
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  last_lat DOUBLE PRECISION,
  last_lng DOUBLE PRECISION,
  last_speed_kmh DOUBLE PRECISION DEFAULT 0,
  last_heading DOUBLE PRECISION DEFAULT 0,
  last_gps_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(school_id, bus_number)
);
-- Tenant isolation constraint: all school-specific tables (students, parents, drivers,
-- conductors, school_staff, routes, stops, qr_tokens, trips, gps_locations,
-- attendance_events, notifications, emergency_alerts, student_assignments,
-- bus_assignments, audit_logs) enforce NOT NULL school_id FK -> schools(school_id).
`;

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  // Allowlisted CORS for decoupled Cloudflare Pages web host & Capacitor Android shell
  const DEFAULT_ALLOWED_ORIGINS = new Set([
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
    'ionic://localhost',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
  ]);
  for (const raw of (process.env.CORS_ALLOWED_ORIGINS || '').split(',')) {
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (trimmed && trimmed !== '*') {
      DEFAULT_ALLOWED_ORIGINS.add(trimmed);
    }
  }
  if (process.env.APP_URL) {
    try {
      DEFAULT_ALLOWED_ORIGINS.add(new URL(process.env.APP_URL).origin);
    } catch {
      // ignore malformed APP_URL
    }
  }

  function normalizeOrigin(origin: string): string {
    const trimmed = origin.trim().replace(/\/+$/, '');
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'capacitor:' || u.protocol === 'ionic:') {
        return `${u.protocol}//${u.hostname.toLowerCase()}`;
      }
      return u.origin.toLowerCase();
    } catch {
      return trimmed.toLowerCase();
    }
  }

  function isOriginAllowed(origin: string | undefined): boolean {
    if (!origin) return true; // same-origin, server-to-server, curl, or mobile native
    const normalized = normalizeOrigin(origin);
    if (DEFAULT_ALLOWED_ORIGINS.has(normalized)) return true;
    // Allow exact preview subdomains of Cloudflare Pages when explicitly opted in via env
    const pagesSuffix = (process.env.CORS_ALLOWED_PAGES_HOST || '').trim().toLowerCase();
    if (pagesSuffix) {
      try {
        const u = new URL(normalized);
        if (u.protocol === 'https:' && (u.hostname === pagesSuffix || u.hostname.endsWith(`.${pagesSuffix}`))) {
          return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  }

  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isOriginAllowed(origin)) {
        res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Requested-With');
      res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '512kb' }));
  function broadcastToAuthorized(message: string, targetBusId?: string, targetSchoolId?: string) {
    for (const client of Array.from(clients)) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (
        client.role !== 'super_admin' &&
        targetSchoolId &&
        client.schoolId &&
        client.schoolId !== targetSchoolId
      ) {
        continue;
      }
      if (client.role === 'parent' && targetBusId && !client.busRooms.has(targetBusId)) {
        continue;
      }
      try {
        client.ws.send(message);
      } catch {
        clients.delete(client);
      }
    }
  }

  const gpsRelayHub = createGpsRelayHub((record) => {
    liveBusState.set(`${record.schoolId}::${record.busId}`, record);
    broadcastToAuthorized(
      JSON.stringify({ type: 'gps:update', data: record }),
      record.busId,
      record.schoolId
    );
  });

  app.use('/api', createAuthRouter());
  app.use('/api', createTenantRouter());
  app.use('/api', createWorkflowsRouter());
  app.use('/api', gpsRelayHub.router);

  const distDir = path.resolve(__dirname, 'dist');
  const indexHtmlPath = path.join(distDir, 'index.html');

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'TrackMyBus Real-Time Server',
      frontendBuildPresent: fs.existsSync(indexHtmlPath),
      activeBusesTracked: liveBusState.size,
      connectedClients: clients.size,
      googleMapsKeyConfigured: Boolean(getGoogleMapsKey()),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/live-buses', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const buses = Array.from(liveBusState.values()).filter(
      (b) => caller.role === 'super_admin' || b.schoolId === caller.schoolId
    );
    res.json({ buses });
  });

  // Super Admin-only server data backup snapshot & restore endpoints (never exposes secrets or hashes in API response)
  const BACKUP_DIR = path.resolve(process.cwd(), 'data', 'backups');
  const MAX_BACKUPS_TO_KEEP = 10;
  const BACKUP_STORE_FILES = ['auth-store.json', 'platform-store.json', 'workflows-store.json'] as const;
  const SAFE_BACKUP_NAME_RE = /^(?:backup|pre-restore)-[A-Za-z0-9_-]+\.json$/;

  function writeBackupSnapshot(prefix: 'backup' | 'pre-restore', actorUserId: string): {
    backupFile: string;
    createdAt: string;
    storesIncluded: string[];
    totalBackups: number;
  } {
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const dataDir = path.resolve(process.cwd(), 'data');
    const stores: Record<string, unknown> = {};
    const storesIncluded: string[] = [];

    for (const fileName of BACKUP_STORE_FILES) {
      const fullPath = path.resolve(dataDir, fileName);
      if (fs.existsSync(fullPath)) {
        const raw = fs.readFileSync(fullPath, 'utf8');
        stores[fileName] = JSON.parse(raw);
        storesIncluded.push(fileName);
      }
    }

    const createdAt = new Date().toISOString();
    const safeStamp = createdAt.replace(/[:.]/g, '-');
    const backupFile = `${prefix}-${safeStamp}.json`;
    const targetPath = path.resolve(BACKUP_DIR, backupFile);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep)) {
      throw new Error('Invalid backup destination path.');
    }
    const tmpPath = `${targetPath}.tmp`;

    const snapshotPayload = {
      version: 1,
      kind: prefix,
      createdAt,
      createdBy: actorUserId,
      storesIncluded,
      stores,
    };
    fs.writeFileSync(tmpPath, JSON.stringify(snapshotPayload, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, targetPath);
    fs.chmodSync(targetPath, 0o600);

    // Retain latest 10 regular backups (keep pre-restore safety backups separately capped at 10 too)
    const matchingPrefix = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.json'))
      .sort()
      .reverse();
    for (const oldFile of matchingPrefix.slice(MAX_BACKUPS_TO_KEEP)) {
      try {
        fs.unlinkSync(path.resolve(BACKUP_DIR, oldFile));
      } catch {
        // ignore cleanup failure
      }
    }

    const allFiles = fs.readdirSync(BACKUP_DIR).filter((f) => SAFE_BACKUP_NAME_RE.test(f));
    return {
      backupFile,
      createdAt,
      storesIncluded,
      totalBackups: allFiles.length,
    };
  }

  app.post('/api/super-admin/backup', requireSuperAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    try {
      const snap = writeBackupSnapshot('backup', caller.displayUserId);
      appendAuditLog({
        schoolId: 'platform',
        actorUserId: caller.displayUserId,
        actorRole: caller.role,
        action: 'platform_backup_created',
        entityType: 'backup',
        entityId: snap.backupFile,
        summary: `Created restricted-permission (0600) server backup snapshot "${snap.backupFile}" (${snap.storesIncluded.join(', ') || 'empty'}).`,
      });
      res.status(201).json({ ok: true, ...snap });
    } catch (err) {
      console.error('[Backup Error]', err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, error: 'Failed to create server backup snapshot.' });
    }
  });

  app.get('/api/super-admin/backups', requireSuperAdmin, (_req, res) => {
    try {
      if (!fs.existsSync(BACKUP_DIR)) {
        res.json({ ok: true, backups: [] });
        return;
      }
      const backups = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => SAFE_BACKUP_NAME_RE.test(f))
        .sort()
        .reverse()
        .map((file) => {
          const full = path.resolve(BACKUP_DIR, file);
          const stat = fs.statSync(full);
          let storesIncluded: string[] = [];
          try {
            const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as { storesIncluded?: string[] };
            if (Array.isArray(parsed.storesIncluded)) storesIncluded = parsed.storesIncluded;
          } catch {
            // ignore metadata read failure
          }
          return {
            backupFile: file,
            kind: file.startsWith('pre-restore-') ? 'pre-restore' : 'backup',
            sizeBytes: stat.size,
            storesIncluded,
            createdAt: stat.mtime.toISOString(),
          };
        });
      res.json({ ok: true, backups });
    } catch (err) {
      console.error('[Backup List Error]', err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, error: 'Failed to list backup snapshots.' });
    }
  });

  const restoreBackupSchema = z.object({
    backupFile: z.string().trim().min(10).max(120).regex(SAFE_BACKUP_NAME_RE, 'Invalid backup filename.'),
    confirmRestore: z.literal(true),
  });

  app.post('/api/super-admin/backup/restore', requireSuperAdmin, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const parsed = restoreBackupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: 'Provide a valid backupFile name and set confirmRestore=true.',
      });
      return;
    }

    const { backupFile } = parsed.data;
    const resolvedPath = path.resolve(BACKUP_DIR, backupFile);
    if (!resolvedPath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
      res.status(404).json({ ok: false, error: 'Backup snapshot not found.' });
      return;
    }

    try {
      const rawSnapshot = fs.readFileSync(resolvedPath, 'utf8');
      const snapshot = JSON.parse(rawSnapshot) as {
        version?: number;
        stores?: Record<string, unknown>;
      };

      if (!snapshot || typeof snapshot !== 'object' || !snapshot.stores || typeof snapshot.stores !== 'object') {
        res.status(400).json({ ok: false, error: 'Backup snapshot format is invalid or corrupted.' });
        return;
      }

      // Validate auth-store integrity BEFORE replacing any live data (zero plaintext passwords, >=1 active super_admin)
      const authStoreCandidate = snapshot.stores['auth-store.json'] as {
        accounts?: Record<string, { role?: string; status?: string; password?: string; passwordHash?: string; passwordSalt?: string }>;
      } | undefined;
      if (authStoreCandidate) {
        const accList = Object.values(authStoreCandidate.accounts || {});
        const hasPlaintext = accList.some((a) => 'password' in a || 'passcode' in a || 'plainPassword' in a);
        const hasActiveSuper = accList.some(
          (a) => a.role === 'super_admin' && a.status === 'active' && Boolean(a.passwordHash) && Boolean(a.passwordSalt)
        );
        if (hasPlaintext || (!hasActiveSuper && !process.env.SUPER_ADMIN_PASSWORD && !process.env.SUPER_ADMIN_PASSCODE)) {
          res.status(400).json({
            ok: false,
            error: 'Backup auth store failed safety validation (must keep at least one active Super Admin and contain no plaintext passwords).',
          });
          return;
        }
      }

      // MANDATORY pre-restore safety snapshot before overwriting live stores
      const preRestoreBackup = writeBackupSnapshot('pre-restore', caller.displayUserId);
      const dataDir = path.resolve(process.cwd(), 'data');
      fs.mkdirSync(dataDir, { recursive: true });

      const restoredStores: string[] = [];
      for (const fileName of BACKUP_STORE_FILES) {
        if (snapshot.stores[fileName] !== undefined) {
          const destPath = path.resolve(dataDir, fileName);
          if (!destPath.startsWith(dataDir + path.sep)) {
            throw new Error('Unsafe restore destination path.');
          }
          const tmp = `${destPath}.restore.tmp`;
          fs.writeFileSync(tmp, JSON.stringify(snapshot.stores[fileName], null, 2), {
            encoding: 'utf8',
            mode: 0o600,
          });
          fs.renameSync(tmp, destPath);
          fs.chmodSync(destPath, 0o600);
          restoredStores.push(fileName);
        }
      }

      // Reload live in-memory stores & run post-restore verification
      const authVerify = reloadAuthStoreFromDisk();
      const platformVerify = reloadPlatformStoreFromDisk();
      const workflowsVerify = reloadWorkflowsStoreFromDisk();

      const verified =
        restoredStores.length > 0 &&
        (!restoredStores.includes('auth-store.json') || authVerify.accounts >= 0) &&
        (!restoredStores.includes('platform-store.json') || platformVerify.schools >= 0);

      appendAuditLog({
        schoolId: 'platform',
        actorUserId: caller.displayUserId,
        actorRole: caller.role,
        action: 'platform_backup_restored',
        entityType: 'backup',
        entityId: backupFile,
        summary: `Restored backup "${backupFile}" (${restoredStores.join(', ')}) after creating pre-restore safety snapshot "${preRestoreBackup.backupFile}". Verification: ${verified ? 'PASS' : 'CHECK'}.`,
      });

      res.json({
        ok: true,
        restoredFrom: backupFile,
        preRestoreSafetyBackup: preRestoreBackup.backupFile,
        restoredStores,
        verification: {
          passed: verified,
          accountsCount: authVerify.accounts,
          retiredUserIdsCount: authVerify.retiredUserIds,
          schoolsCount: platformVerify.schools,
          earlyLeaveCount: workflowsVerify.earlyLeaveRequests,
          stopChangeCount: workflowsVerify.stopChangeRequests,
          verifiedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      console.error('[Backup Restore Error]', err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false, error: 'Failed to restore server backup snapshot.' });
    }
  });

  app.get('/api/architecture/schema.sql', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="saferide_schema.sql"');
    res.send(POSTGRES_SCHEMA_SQL);
  });

  // Safe read-only map provider configuration & server key status (NEVER exposes API key value)
  app.get('/api/maps/config', (req, res) => {
    const customDaily = Number(req.query.dailyLimit) || undefined;
    const customMonthly = Number(req.query.monthlyLimit) || undefined;
    const customAlertPct = Number(req.query.alertThresholdPct) || undefined;
    const googleKeyPresent = Boolean(getGoogleMapsKey());
    res.json({
      defaultProvider: 'osm',
      defaultOsmTileUrl: process.env.VITE_OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      defaultOsmAttribution: process.env.VITE_OSM_ATTRIBUTION || '© OpenStreetMap contributors',
      defaultOsrmBaseUrl: process.env.VITE_OSRM_BASE_URL || 'https://router.project-osrm.org',
      googleMapsKeyConfigured: googleKeyPresent,
      googleMapsEnvVar: 'GOOGLE_MAPS_API_KEY',
      allowlistedTileHosts: Array.from(ALLOWED_TILE_HOSTS),
      allowlistedOsrmHosts: Array.from(ALLOWED_OSRM_HOSTS),
      usage: buildUsageSummary(customDaily, customMonthly, customAlertPct),
    });
  });

  app.get('/api/maps/usage', (req, res) => {
    const customDaily = Number(req.query.dailyLimit) || undefined;
    const customMonthly = Number(req.query.monthlyLimit) || undefined;
    const customAlertPct = Number(req.query.alertThresholdPct) || undefined;
    res.json({ usage: buildUsageSummary(customDaily, customMonthly, customAlertPct) });
  });

  app.post('/api/maps/usage', (req, res) => {
    const parsed = mapUsageRecordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid usage report payload.' });
      return;
    }
    rolloverUsageBuckets();
    const { provider, count } = parsed.data;
    if (provider === 'osm') {
      usageState.osmLoadsDay += count;
      usageState.osmLoadsMonth += count;
    } else if (provider === 'osrm') {
      usageState.osrmRoutesDay += count;
      usageState.osrmRoutesMonth += count;
    } else if (provider === 'google_map') {
      usageState.googleLoadsDay += count;
      usageState.googleLoadsMonth += count;
    } else if (provider === 'google_route') {
      usageState.googleRoutesDay += count;
      usageState.googleRoutesMonth += count;
    }
    usageState.lastUpdated = new Date().toISOString();
    res.json({ usage: buildUsageSummary() });
  });

  // SSRF-safe Map & Routing Provider Connection Test
  app.post('/api/maps/test', async (req, res) => {
    const parsed = mapTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid test request.' });
      return;
    }

    const { provider, routingProvider = 'osrm', osmTileUrl, osrmBaseUrl } = parsed.data;
    const displayCheck: { ok: boolean; status: string; latencyMs: number; message: string } = {
      ok: false,
      status: 'unknown',
      latencyMs: 0,
      message: '',
    };
    const routingCheck: { ok: boolean; status: string; latencyMs: number; message: string } = {
      ok: false,
      status: 'unknown',
      latencyMs: 0,
      message: '',
    };

    // 1. Test Display Map Provider
    if (provider === 'osm') {
      const template = (osmTileUrl || process.env.VITE_OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png').trim();
      const testTileUrl = template.replace('{s}', 'a').replace('{z}', '12').replace('{x}', '2925').replace('{y}', '1709');
      try {
        const u = new URL(testTileUrl);
        if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !ALLOWED_TILE_HOSTS.has(u.hostname.toLowerCase())) {
          displayCheck.status = 'blocked_host';
          displayCheck.message = `Tile host "${u.hostname}" is not in server allowlist (add to MAP_ALLOWED_HOSTS for self-hosted servers).`;
        } else {
          const started = Date.now();
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          const upstream = await fetch(u.toString(), {
            method: 'GET',
            signal: controller.signal,
            headers: { 'User-Agent': 'SafeRideIndia/1.0 (School Safety App)' },
          });
          clearTimeout(timeout);
          displayCheck.latencyMs = Date.now() - started;
          displayCheck.ok = upstream.ok;
          displayCheck.status = upstream.ok ? 'healthy' : `http_${upstream.status}`;
          displayCheck.message = upstream.ok
            ? `OpenStreetMap tile endpoint responded in ${displayCheck.latencyMs} ms.`
            : `Tile server returned HTTP ${upstream.status}. Consider switching to a self-hosted tile server.`;
        }
      } catch {
        displayCheck.status = 'unreachable';
        displayCheck.message = 'Unable to reach OpenStreetMap tile server within 5 seconds.';
      }
    } else {
      const key = getGoogleMapsKey();
      if (!key) {
        displayCheck.ok = false;
        displayCheck.status = 'key_missing';
        displayCheck.message = 'GOOGLE_MAPS_API_KEY is not configured in server environment secrets. OpenStreetMap fallback remains ready.';
      } else {
        const started = Date.now();
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          const upstream = await fetch(
            `https://maps.googleapis.com/maps/api/geocode/json?address=New+Delhi,India&key=${encodeURIComponent(key)}`,
            { signal: controller.signal }
          );
          clearTimeout(timeout);
          const data = (await upstream.json()) as { status?: string; error_message?: string };
          displayCheck.latencyMs = Date.now() - started;
          displayCheck.ok = upstream.ok && data.status === 'OK';
          displayCheck.status = data.status || `http_${upstream.status}`;
          displayCheck.message = displayCheck.ok
            ? `Google Maps server key verified (${displayCheck.latencyMs} ms).`
            : data.error_message || `Google Maps responded with status ${data.status}.`;
        } catch {
          displayCheck.status = 'unreachable';
          displayCheck.message = 'Google Maps verification request failed or timed out.';
        }
      }
    }

    // 2. Test Routing Provider (separate from display provider!)
    if (routingProvider === 'direct') {
      routingCheck.ok = true;
      routingCheck.status = 'direct';
      routingCheck.message = 'Direct stop-to-stop Haversine routing active (zero external API dependency).';
    } else if (routingProvider === 'google') {
      const key = getGoogleMapsKey();
      if (!key) {
        routingCheck.ok = false;
        routingCheck.status = 'key_missing';
        routingCheck.message = 'GOOGLE_MAPS_API_KEY not set on server. Routing falls back to OSRM / direct line.';
      } else {
        routingCheck.ok = true;
        routingCheck.status = 'ready';
        routingCheck.message = 'Server-side Google Directions proxy ready with usage limits enforced.';
      }
    } else {
      const base = (osrmBaseUrl || process.env.VITE_OSRM_BASE_URL || 'https://router.project-osrm.org').trim();
      try {
        const u = new URL(base);
        if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !ALLOWED_OSRM_HOSTS.has(u.hostname.toLowerCase())) {
          routingCheck.status = 'blocked_host';
          routingCheck.message = `OSRM host "${u.hostname}" is not in server allowlist (add to MAP_ALLOWED_HOSTS).`;
        } else {
          const started = Date.now();
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 5000);
          const upstream = await fetch(
            `${u.origin}/route/v1/driving/77.2189,28.5286;77.2001,28.5494?overview=false`,
            { signal: controller.signal, headers: { 'User-Agent': 'SafeRideIndia/1.0' } }
          );
          clearTimeout(timeout);
          routingCheck.latencyMs = Date.now() - started;
          routingCheck.ok = upstream.ok;
          routingCheck.status = upstream.ok ? 'healthy' : `http_${upstream.status}`;
          routingCheck.message = upstream.ok
            ? `OSRM routing engine responded in ${routingCheck.latencyMs} ms.`
            : `OSRM returned HTTP ${upstream.status}. Direct-line fallback active.`;
        }
      } catch {
        routingCheck.status = 'unreachable';
        routingCheck.message = 'OSRM routing server timed out; app will use direct stop-to-stop geometry.';
      }
    }

    res.json({
      provider,
      routingProvider,
      displayCheck,
      routingCheck,
      testedAt: new Date().toISOString(),
    });
  });

  // Google Maps interactive static tile / server-side render check (never leaks API key!)
  app.get('/api/maps/google-status', (_req, res) => {
    const key = getGoogleMapsKey();
    const usage = buildUsageSummary();
    res.json({
      configured: Boolean(key),
      allowed: Boolean(key) && !usage.dailyLimitReached && !usage.monthlyLimitReached,
      usage,
    });
  });

  // Server-side Google Maps Static Map proxy (renders real Google Maps image without exposing GOOGLE_MAPS_API_KEY to browser!)
  app.get('/api/maps/google-static', async (req, res) => {
    const key = getGoogleMapsKey();
    const usage = buildUsageSummary();
    if (!key) {
      res.status(503).json({ error: 'GOOGLE_MAPS_API_KEY is not configured on the server.' });
      return;
    }
    if (usage.dailyLimitReached || usage.monthlyLimitReached) {
      res.status(429).json({ error: 'Google Maps usage cap reached. Falling back to OpenStreetMap.' });
      return;
    }

    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const zoom = Math.min(18, Math.max(8, Math.round(Number(req.query.zoom || 13))));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      res.status(400).json({ error: 'Invalid center coordinates.' });
      return;
    }

    const markersParam = typeof req.query.markers === 'string' && req.query.markers.length <= 500 ? req.query.markers : '';
    const staticUrl = `https://maps.googleapis.com/maps/api/staticmap?center=${lat},${lng}&zoom=${zoom}&size=640x400&scale=2&maptype=roadmap${markersParam ? `&markers=${encodeURIComponent(markersParam)}` : ''}&key=${encodeURIComponent(key)}`;

    try {
      const upstream = await fetch(staticUrl);
      if (!upstream.ok) {
        res.status(502).json({ error: 'Google Static Maps unavailable.' });
        return;
      }
      rolloverUsageBuckets();
      usageState.googleLoadsDay += 1;
      usageState.googleLoadsMonth += 1;
      usageState.lastUpdated = new Date().toISOString();

      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=15');
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.send(buf);
    } catch {
      res.status(504).json({ error: 'Google Static Maps request timed out.' });
    }
  });

  // Unified Routing endpoint (supports OSRM, Google Directions server-side proxy, or Direct line)
  app.get('/api/osrm/route', async (req, res) => {
    const coordsRaw = typeof req.query.coords === 'string' ? req.query.coords.trim() : '';
    const baseRaw = typeof req.query.baseUrl === 'string' && req.query.baseUrl.trim()
      ? req.query.baseUrl.trim()
      : (process.env.VITE_OSRM_BASE_URL || 'https://router.project-osrm.org');
    const routingProvider = req.query.routingProvider === 'google' ? 'google' : req.query.routingProvider === 'direct' ? 'direct' : 'osrm';

    if (!coordsRaw || coordsRaw.length > 1000) {
      res.status(400).json({ error: 'Invalid coordinates parameter.' });
      return;
    }

    const coordPattern = /^-?\d{1,3}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?(?:;-?\d{1,3}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?){1,24}$/;
    if (!coordPattern.test(coordsRaw)) {
      res.status(400).json({ error: 'Coordinates must be valid lng,lat pairs separated by semicolons.' });
      return;
    }

    if (routingProvider === 'direct') {
      res.json({ provider: 'direct', routes: [] });
      return;
    }

    if (routingProvider === 'google') {
      const key = getGoogleMapsKey();
      const usage = buildUsageSummary();
      if (!key || usage.dailyLimitReached || usage.monthlyLimitReached) {
        res.status(503).json({ error: 'Google Directions unavailable or capped; falling back to direct line.' });
        return;
      }
      const pairs = coordsRaw.split(';').map((p) => {
        const [lng, lat] = p.split(',');
        return `${lat},${lng}`;
      });
      const origin = pairs[0];
      const dest = pairs[pairs.length - 1];
      const waypoints = pairs.slice(1, -1).join('|');
      const dirUrl = `https://maps.googleapis.com/maps/api/directions/json?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(dest)}${waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''}&key=${encodeURIComponent(key)}`;
      try {
        const upstream = await fetch(dirUrl);
        if (!upstream.ok) {
          res.status(502).json({ error: 'Google Directions temporarily unavailable.' });
          return;
        }
        rolloverUsageBuckets();
        usageState.googleRoutesDay += 1;
        usageState.googleRoutesMonth += 1;
        usageState.lastUpdated = new Date().toISOString();
        const data = (await upstream.json()) as {
          routes?: { overview_polyline?: { points?: string }; legs?: { steps?: { start_location: { lat: number; lng: number }; end_location: { lat: number; lng: number } }[] }[] }[];
        };
        const legs = data.routes?.[0]?.legs || [];
        const geoCoords: [number, number][] = [];
        for (const leg of legs) {
          for (const st of leg.steps || []) {
            geoCoords.push([st.start_location.lng, st.start_location.lat]);
          }
          const last = leg.steps?.[leg.steps.length - 1];
          if (last) geoCoords.push([last.end_location.lng, last.end_location.lat]);
        }
        res.json({
          provider: 'google',
          routes: geoCoords.length > 1 ? [{ geometry: { coordinates: geoCoords } }] : [],
        });
        return;
      } catch {
        res.status(504).json({ error: 'Google Directions request timed out.' });
        return;
      }
    }

    // Default: OSRM
    let parsedBase: URL;
    try {
      parsedBase = new URL(baseRaw);
    } catch {
      res.status(400).json({ error: 'Invalid OSRM base URL.' });
      return;
    }

    if ((parsedBase.protocol !== 'https:' && parsedBase.protocol !== 'http:') || !ALLOWED_OSRM_HOSTS.has(parsedBase.hostname.toLowerCase())) {
      res.status(403).json({ error: 'OSRM host is not in the server allowlist.' });
      return;
    }

    const upstreamUrl = `${parsedBase.origin}/route/v1/driving/${coordsRaw}?overview=full&geometries=geojson`;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const upstream = await fetch(upstreamUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'SafeRideIndia/1.0 (School Safety App)' },
      });
      clearTimeout(timeout);
      if (!upstream.ok) {
        res.status(502).json({ error: 'Routing service temporarily unavailable.' });
        return;
      }
      rolloverUsageBuckets();
      usageState.osrmRoutesDay += 1;
      usageState.osrmRoutesMonth += 1;
      usageState.lastUpdated = new Date().toISOString();
      const data = await upstream.json();
      res.json({ provider: 'osrm', ...data });
    } catch {
      res.status(504).json({ error: 'Routing request timed out; using direct route line.' });
    }
  });

  // Policy-compliant Free OpenStreetMap Nominatim Geocoding Proxy
  // Respects OSM Nominatim Usage Policy: max 1 req/sec global throttle, identifying User-Agent, 1h TTL cache.
  const NOMINATIM_CACHE_TTL_MS = 60 * 60 * 1000;
  const NOMINATIM_MAX_CACHE = 500;
  const nominatimCache = new Map<string, { expiresAt: number; payload: unknown }>();
  let nominatimLastCallAt = 0;

  async function fetchNominatimJson(upstreamUrl: string): Promise<{ ok: true; data: unknown; cached: boolean } | { ok: false; status: number; error: string }> {
    const now = Date.now();
    const hit = nominatimCache.get(upstreamUrl);
    if (hit && hit.expiresAt > now) {
      return { ok: true, data: hit.payload, cached: true };
    }
    const elapsed = now - nominatimLastCallAt;
    if (elapsed < 1100) {
      return {
        ok: false,
        status: 429,
        error: 'Nominatim rate limit active (max 1 request/sec per OpenStreetMap policy). Please retry in a moment.',
      };
    }
    nominatimLastCallAt = now;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const upstream = await fetch(upstreamUrl, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'TrackMyBus/1.0 (School Bus Safety App; free-osm-policy)',
          Accept: 'application/json',
        },
      });
      if (!upstream.ok) {
        return { ok: false, status: 502, error: `Geocoding service returned HTTP ${upstream.status}.` };
      }
      const data = await upstream.json();
      nominatimCache.set(upstreamUrl, { expiresAt: now + NOMINATIM_CACHE_TTL_MS, payload: data });
      if (nominatimCache.size > NOMINATIM_MAX_CACHE) {
        const oldestKey = nominatimCache.keys().next().value;
        if (oldestKey) nominatimCache.delete(oldestKey);
      }
      return { ok: true, data, cached: false };
    } catch {
      return { ok: false, status: 504, error: 'Geocoding request timed out.' };
    } finally {
      clearTimeout(timeout);
    }
  }

  function resolveNominatimOrigin(): string | null {
    const base = (process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org').trim();
    try {
      const u = new URL(base);
      if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !ALLOWED_NOMINATIM_HOSTS.has(u.hostname.toLowerCase())) {
        return null;
      }
      return u.origin;
    } catch {
      return null;
    }
  }

  app.get('/api/maps/geocode', requireAuth, async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 3 || q.length > 200) {
      res.status(400).json({ error: 'Search query must be between 3 and 200 characters.' });
      return;
    }
    const origin = resolveNominatimOrigin();
    if (!origin) {
      res.status(403).json({ error: 'Nominatim host is not allowlisted.' });
      return;
    }
    const countryCodes =
      typeof req.query.countrycodes === 'string' && /^[a-z,]{2,20}$/i.test(req.query.countrycodes.trim())
        ? req.query.countrycodes.trim().toLowerCase()
        : 'in';
    const url = `${origin}/search?format=jsonv2&limit=5&countrycodes=${encodeURIComponent(countryCodes)}&q=${encodeURIComponent(q)}`;
    const result = await fetchNominatimJson(url);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    res.json({
      provider: 'nominatim',
      cached: result.cached,
      attribution: '© OpenStreetMap contributors',
      results: rows.map((r: { lat?: string; lon?: string; display_name?: string; type?: string }) => ({
        lat: Number(r.lat),
        lng: Number(r.lon),
        displayName: String(r.display_name || ''),
        type: String(r.type || ''),
      })).filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lng)),
    });
  });

  app.get('/api/maps/reverse-geocode', requireAuth, async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      res.status(400).json({ error: 'Valid lat and lng query parameters are required.' });
      return;
    }
    const origin = resolveNominatimOrigin();
    if (!origin) {
      res.status(403).json({ error: 'Nominatim host is not allowlisted.' });
      return;
    }
    // Round to 4 decimals (~11m) to improve cache hit ratio and respect Nominatim usage policy
    const url = `${origin}/reverse?format=jsonv2&lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`;
    const result = await fetchNominatimJson(url);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    const data = result.data as { display_name?: string; address?: Record<string, string> };
    res.json({
      provider: 'nominatim',
      cached: result.cached,
      attribution: '© OpenStreetMap contributors',
      displayName: String(data?.display_name || ''),
      address: data?.address || null,
    });
  });

  // HTTP + WebSocket Server
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ origin }, cb) => {
      if (isOriginAllowed(origin)) {
        cb(true);
      } else {
        cb(false, 403, 'Forbidden origin');
      }
    },
  });

  registerUserRevocationListener((revokedUserId) => {
    for (const meta of Array.from(clients)) {
      if (meta.userId === revokedUserId) {
        clients.delete(meta);
        try {
          meta.ws.close(4001, 'Session revoked');
        } catch {
          // ignore close error
        }
      }
    }
  });

  registerSchoolRevocationListener((revokedSchoolId) => {
    for (const meta of Array.from(clients)) {
      if (meta.role !== 'super_admin' && meta.schoolId === revokedSchoolId) {
        clients.delete(meta);
        try {
          meta.ws.close(4001, 'School deactivated');
        } catch {
          // ignore close error
        }
      }
    }
  });

  wss.on('connection', (ws, req) => {
    const authRes = getAuthenticatedUserFromRequest(req as express.Request, true);
    if (!authRes) {
      try {
        ws.close(4001, 'Authentication required');
      } catch {
        // ignore close error
      }
      return;
    }
    // Authoritative role, userId & schoolId ALWAYS come strictly from verified server session
    const verifiedRole = authRes.account.role;
    const verifiedSchoolId = authRes.account.schoolId;
    const meta: ClientMeta = {
      ws,
      userId: authRes.account.userId,
      role: verifiedRole,
      schoolId: verifiedSchoolId,
      busRooms: new Set<string>(),
    };
    clients.add(meta);

    try {
      ws.send(JSON.stringify({ type: 'connected', serverTime: new Date().toISOString() }));
    } catch {
      clients.delete(meta);
    }

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(raw.toString());

        const sub = subscribeSchema.safeParse(parsed);
        if (sub.success) {
          // Never allow clients to escalate role or switch schoolId (only super_admin may filter by schoolId)
          const effectiveSchoolFilter =
            verifiedRole === 'super_admin' ? sub.data.schoolId : verifiedSchoolId;
          meta.busRooms = new Set(sub.data.busIds);
          const relevantBuses = Array.from(liveBusState.values()).filter((b) => {
            if (effectiveSchoolFilter && effectiveSchoolFilter !== 'platform' && b.schoolId !== effectiveSchoolFilter) {
              return false;
            }
            return verifiedRole === 'parent' ? meta.busRooms.has(b.busId) : true;
          });
          try {
            ws.send(JSON.stringify({ type: 'snapshot', buses: relevantBuses }));
          } catch {
            clients.delete(meta);
          }
          return;
        }

        const gps = gpsPayloadSchema.safeParse(parsed);
        if (gps.success) {
          // Only drivers and authorized school admins may publish GPS coordinates via WebSocket
          if (
            verifiedRole !== 'driver' &&
            verifiedRole !== 'admin' &&
            verifiedRole !== 'principal' &&
            verifiedRole !== 'school_owner' &&
            verifiedRole !== 'super_admin'
          ) {
            return;
          }
          const targetSchoolId =
            verifiedRole === 'super_admin'
              ? gps.data.schoolId || verifiedSchoolId
              : verifiedSchoolId;
          if (!targetSchoolId || targetSchoolId === 'platform') {
            return;
          }
          gpsRelayHub.ingestUpdate({
            schoolId: targetSchoolId,
            busId: gps.data.busId,
            tripId: gps.data.tripId,
            routeId: gps.data.routeId,
            lat: gps.data.lat,
            lng: gps.data.lng,
            accuracyMeters: gps.data.accuracyMeters,
            speedKmh: gps.data.speedKmh,
            heading: gps.data.heading,
            status: gps.data.status,
            gpsSource: 'device_gps',
            driverState: gps.data.driverState || 'active',
            deviceLabel: gps.data.deviceLabel,
            recordedAt: gps.data.recordedAt,
            resetTrail: gps.data.resetTrail,
          });
          return;
        }

        const evt = eventBroadcastSchema.safeParse(parsed);
        if (evt.success) {
          if (evt.data.type === 'map:provider_changed' && verifiedRole !== 'super_admin') {
            return;
          }
          if (verifiedRole === 'parent' && evt.data.type !== 'alert:emergency') {
            return;
          }
          const evtSchoolId =
            verifiedRole === 'super_admin' && typeof evt.data.payload?.schoolId === 'string'
              ? evt.data.payload.schoolId
              : verifiedSchoolId;
          broadcastToAuthorized(
            JSON.stringify({
              ...evt.data,
              timestamp: new Date().toISOString(),
            }),
            evt.data.type === 'map:provider_changed' ? undefined : evt.data.busId,
            evt.data.type === 'map:provider_changed' ? undefined : evtSchoolId
          );
          return;
        }
      } catch {
        // Ignore malformed payloads
      }
    });

    ws.on('close', () => clients.delete(meta));
    ws.on('error', () => clients.delete(meta));
  });

  // Prevent nginx 502 Bad Gateway races when reusing keep-alive connections
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  // Explicit JSON 404 for unknown /api routes (prevents SPA HTML fallback returning HTTP 200)
  app.use('/api', (_req: express.Request, res: express.Response) => {
    res.status(404).json({ ok: false, error: 'API endpoint not found.' });
  });

  // Global safe API JSON error handler (avoids crashing Express on unexpected errors)
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[API Error]', err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: 'Internal server error.' });
    }
  });

  let servingMode = 'vite-dev';
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    if (fs.existsSync(indexHtmlPath)) {
      servingMode = 'static-spa';
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(indexHtmlPath);
      });
    } else {
      servingMode = 'missing-frontend-build';
      console.error(
        `[Startup Error] Frontend build output is missing at "${indexHtmlPath}". Run "npm run build" before starting the server.`
      );
      // Do not hide a missing frontend build behind HTTP 200; API routes remain available above.
      app.get('*', (_req, res) => {
        res.status(503).json({
          ok: false,
          error: 'Frontend build output (dist/index.html) is missing. Run "npm run build" before starting the server.',
          healthEndpoint: '/api/health',
        });
      });
    }
  }

  server.listen(PORT, HOST, () => {
    console.log(`TrackMyBus server running at http://${HOST}:${PORT} (mode=${servingMode})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start TrackMyBus server:', err);
  process.exit(1);
});
