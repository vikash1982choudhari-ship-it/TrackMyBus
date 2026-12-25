import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import type { ServerResponse } from 'http';

export type GpsSourceType = 'device_gps' | 'simulated';
export type DriverGpsState =
  | 'idle'
  | 'requesting'
  | 'active'
  | 'background'
  | 'offline'
  | 'permission_denied'
  | 'gps_off'
  | 'stopped';

export interface DemoGpsPoint {
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  speedKmh: number;
  heading: number;
  recordedAt: string;
  gpsSource: GpsSourceType;
}

export interface DemoLiveBusRecord {
  schoolId: string;
  busId: string;
  tripId: string;
  routeId?: string;
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  speedKmh: number;
  heading: number;
  status: string;
  gpsSource: GpsSourceType;
  driverState: DriverGpsState;
  deviceLabel?: string;
  recordedAt: string;
  updatedAt: string; // Server authoritative ISO timestamp
  serverReceivedAt: string;
  trail: DemoGpsPoint[];
}

export const ALLOWED_DEMO_SCHOOL_IDS = new Set([
  'demo_sch_vda_01',
  'demo_sch_sms_02',
]);

export const ALLOWED_DEMO_BUS_IDS = new Set([
  'demo_bus_1',
  'demo_bus_2',
  'demo_bus_3',
]);

const MAX_TRAIL_POINTS = 120;
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_UPDATES = 60; // safe for multiple phones behind shared Wi-Fi/NAT

const demoUpdateSchema = z.object({
  schoolId: z.string().min(1).max(64),
  busId: z.string().min(1).max(64),
  tripId: z.string().min(1).max(128).default('demo_trip_1'),
  routeId: z.string().max(128).optional(),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(50_000).nullable().optional(),
  speedKmh: z.number().finite().min(0).max(200).default(0),
  heading: z.number().finite().min(0).max(360).default(0),
  status: z.string().max(40).default('in_progress'),
  gpsSource: z.enum(['device_gps', 'simulated']).default('device_gps'),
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
    .default('active'),
  deviceLabel: z.string().max(64).optional(),
  recordedAt: z.string().max(64).optional(),
  resetTrail: z.boolean().optional(),
});

const demoStopSchema = z.object({
  schoolId: z.string().min(1).max(64),
  busId: z.string().min(1).max(64),
  tripId: z.string().max(128).optional(),
  driverState: z
    .enum(['stopped', 'background', 'permission_denied', 'gps_off', 'offline'])
    .default('stopped'),
  status: z.string().max(40).optional(),
  gpsSource: z.enum(['device_gps', 'simulated']).optional(),
});

interface SseClient {
  res: ServerResponse;
  schoolId: string;
  busId?: string;
}

export interface DemoGpsHub {
  router: express.Router;
  getBusRecord: (schoolId: string, busId: string) => DemoLiveBusRecord | undefined;
  getSchoolRecords: (schoolId: string) => DemoLiveBusRecord[];
  ingestUpdate: (
    raw: z.infer<typeof demoUpdateSchema>,
    onBroadcast?: (record: DemoLiveBusRecord) => void
  ) => DemoLiveBusRecord;
}

function makeKey(schoolId: string, busId: string): string {
  return `${schoolId}::${busId}`;
}

function isValidIsoTimestamp(value?: string): string {
  if (!value) return new Date().toISOString();
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return new Date().toISOString();
  if (parsed > Date.now() + 5 * 60 * 1000) return new Date().toISOString();
  return new Date(parsed).toISOString();
}

export function createDemoGpsHub(
  onWsBroadcast: (record: DemoLiveBusRecord) => void
): DemoGpsHub {
  const router = express.Router();
  const store = new Map<string, DemoLiveBusRecord>();
  const sseClients = new Set<SseClient>();
  const ipBuckets = new Map<string, number[]>();

  function checkRateLimit(bucketKey: string): boolean {
    const now = Date.now();
    const list = (ipBuckets.get(bucketKey) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (list.length >= RATE_LIMIT_MAX_UPDATES) {
      ipBuckets.set(bucketKey, list);
      return false;
    }
    list.push(now);
    ipBuckets.set(bucketKey, list);
    if (ipBuckets.size > 500) {
      for (const [k, timestamps] of ipBuckets.entries()) {
        const fresh = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
        if (fresh.length === 0) ipBuckets.delete(k);
        else ipBuckets.set(k, fresh);
      }
    }
    return true;
  }

  function pushSse(record: DemoLiveBusRecord) {
    const payload = `event: gps\ndata: ${JSON.stringify(record)}\n\n`;
    for (const client of Array.from(sseClients)) {
      if (client.schoolId !== record.schoolId) continue;
      if (client.busId && client.busId !== record.busId) continue;
      try {
        client.res.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function ingestUpdate(
    data: z.infer<typeof demoUpdateSchema>,
    extraBroadcast?: (record: DemoLiveBusRecord) => void
  ): DemoLiveBusRecord {
    const key = makeKey(data.schoolId, data.busId);
    const nowIso = new Date().toISOString();
    const recordedAt = isValidIsoTimestamp(data.recordedAt);
    const existing = store.get(key);

    const shouldResetTrail =
      Boolean(data.resetTrail) ||
      !existing ||
      existing.gpsSource !== data.gpsSource ||
      existing.tripId !== data.tripId;

    const prevTrail = shouldResetTrail ? [] : existing.trail;
    const nextPoint: DemoGpsPoint = {
      lat: data.lat,
      lng: data.lng,
      accuracyMeters: typeof data.accuracyMeters === 'number' ? Math.round(data.accuracyMeters) : null,
      speedKmh: Math.round(data.speedKmh * 10) / 10,
      heading: Math.round(data.heading),
      recordedAt,
      gpsSource: data.gpsSource,
    };

    const lastPt = prevTrail[prevTrail.length - 1];
    const isDuplicatePos =
      lastPt &&
      Math.abs(lastPt.lat - nextPoint.lat) < 0.00001 &&
      Math.abs(lastPt.lng - nextPoint.lng) < 0.00001 &&
      Date.parse(nextPoint.recordedAt) - Date.parse(lastPt.recordedAt) < 4000;

    const trail = isDuplicatePos
      ? prevTrail
      : [...prevTrail, nextPoint].slice(-MAX_TRAIL_POINTS);

    const record: DemoLiveBusRecord = {
      schoolId: data.schoolId,
      busId: data.busId,
      tripId: data.tripId,
      routeId: data.routeId,
      lat: data.lat,
      lng: data.lng,
      accuracyMeters: nextPoint.accuracyMeters,
      speedKmh: nextPoint.speedKmh,
      heading: nextPoint.heading,
      status: data.status,
      gpsSource: data.gpsSource,
      driverState: data.driverState,
      deviceLabel: data.deviceLabel,
      recordedAt,
      updatedAt: nowIso,
      serverReceivedAt: nowIso,
      trail,
    };

    store.set(key, record);
    pushSse(record);
    try {
      onWsBroadcast(record);
    } catch {
      // Never fail HTTP response if a WebSocket broadcast throws
    }
    if (extraBroadcast) {
      try {
        extraBroadcast(record);
      } catch {
        // Ignore secondary listener errors
      }
    }
    return record;
  }

  function getBusRecord(schoolId: string, busId: string) {
    return store.get(makeKey(schoolId, busId));
  }

  function getSchoolRecords(schoolId: string) {
    return Array.from(store.values()).filter((r) => r.schoolId === schoolId);
  }

  const keepAliveTimer = setInterval(() => {
    for (const client of Array.from(sseClients)) {
      try {
        client.res.write(': keepalive\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 15_000);
  keepAliveTimer.unref?.();

  // GET /api/demo-gps/health — Lightweight relay health check
  router.get('/demo-gps/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      service: 'TrackMyBus Demo Live GPS Relay',
      activeBusesTracked: store.size,
      sseClients: sseClients.size,
      serverTime: new Date().toISOString(),
    });
  });

  // GET /api/demo-gps/state?schoolId=demo_sch_vda_01&busId=demo_bus_1
  router.get('/demo-gps/state', (req: Request, res: Response) => {
    try {
      const schoolId = typeof req.query.schoolId === 'string' ? req.query.schoolId.trim() : 'demo_sch_vda_01';
      const busId = typeof req.query.busId === 'string' ? req.query.busId.trim() : '';

      if (!ALLOWED_DEMO_SCHOOL_IDS.has(schoolId)) {
        res.status(403).json({ error: 'Only synthetic demo schools are allowed on this endpoint.' });
        return;
      }
      if (busId && !ALLOWED_DEMO_BUS_IDS.has(busId)) {
        res.status(403).json({ error: 'Only synthetic demo buses are allowed on this endpoint.' });
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      if (busId) {
        const record = getBusRecord(schoolId, busId) || null;
        res.json({
          ok: true,
          schoolId,
          busId,
          record,
          serverTime: new Date().toISOString(),
          testDataOnly: true,
        });
        return;
      }
      res.json({
        ok: true,
        schoolId,
        buses: getSchoolRecords(schoolId),
        serverTime: new Date().toISOString(),
        testDataOnly: true,
      });
    } catch {
      res.status(500).json({ ok: false, error: 'Failed to read demo GPS state.' });
    }
  });

  // POST /api/demo-gps/update — Real-time validated driver GPS ingest
  router.post('/demo-gps/update', (req: Request, res: Response) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      // Support both camelCase and snake_case identifiers gracefully
      const normalized = {
        ...body,
        schoolId: body.schoolId ?? body.school_id,
        busId: body.busId ?? body.bus_id,
        tripId: body.tripId ?? body.active_trip_id ?? body.trip_id ?? 'demo_trip_1',
      };

      const parsed = demoUpdateSchema.safeParse(normalized);
      if (!parsed.success) {
        res.status(400).json({ ok: false, error: 'Invalid GPS payload.', details: parsed.error.flatten() });
        return;
      }

      if (!ALLOWED_DEMO_SCHOOL_IDS.has(parsed.data.schoolId) || !ALLOWED_DEMO_BUS_IDS.has(parsed.data.busId)) {
        res.status(403).json({
          ok: false,
          error: 'Demo Live GPS relay accepts only synthetic demo school and bus IDs.',
        });
        return;
      }

      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      if (!checkRateLimit(`${clientIp}:${parsed.data.busId}`)) {
        res.status(429).json({
          ok: false,
          error: 'Rate limit reached — retrying automatically.',
        });
        return;
      }

      const record = ingestUpdate(parsed.data);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({
        ok: true,
        persisted: true,
        school_id: record.schoolId,
        bus_id: record.busId,
        active_trip_id: record.tripId,
        sseListeners: sseClients.size,
        record,
        serverTime: record.serverReceivedAt,
      });
    } catch {
      res.status(500).json({ ok: false, error: 'Backend failed to process GPS update.' });
    }
  });

  // POST /api/demo-gps/stop — Update driver GPS status (stopped, background, permission_denied, gps_off)
  router.post('/demo-gps/stop', (req: Request, res: Response) => {
    const parsed = demoStopSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status payload.' });
      return;
    }
    const { schoolId, busId, driverState, status, tripId, gpsSource } = parsed.data;
    if (!ALLOWED_DEMO_SCHOOL_IDS.has(schoolId) || !ALLOWED_DEMO_BUS_IDS.has(busId)) {
      res.status(403).json({ error: 'Only synthetic demo school and bus IDs are permitted.' });
      return;
    }
    const key = makeKey(schoolId, busId);
    const existing = store.get(key);
    const nowIso = new Date().toISOString();

    if (!existing) {
      res.json({ ok: true, record: null, serverTime: nowIso });
      return;
    }

    const updated: DemoLiveBusRecord = {
      ...existing,
      tripId: tripId || existing.tripId,
      driverState,
      status: status || (driverState === 'stopped' ? 'completed' : existing.status),
      gpsSource: gpsSource || existing.gpsSource,
      speedKmh: driverState === 'stopped' ? 0 : existing.speedKmh,
      updatedAt: nowIso,
      serverReceivedAt: nowIso,
    };
    store.set(key, updated);
    pushSse(updated);
    onWsBroadcast(updated);
    res.json({ ok: true, record: updated, serverTime: nowIso });
  });

  // GET /api/demo-gps/stream?schoolId=demo_sch_vda_01&busId=demo_bus_1 — SSE fallback stream
  router.get('/demo-gps/stream', (req: Request, res: Response) => {
    const schoolId = typeof req.query.schoolId === 'string' ? req.query.schoolId.trim() : 'demo_sch_vda_01';
    const busId = typeof req.query.busId === 'string' ? req.query.busId.trim() : '';

    if (!ALLOWED_DEMO_SCHOOL_IDS.has(schoolId)) {
      res.status(403).json({ error: 'Only synthetic demo schools are allowed.' });
      return;
    }
    if (busId && !ALLOWED_DEMO_BUS_IDS.has(busId)) {
      res.status(403).json({ error: 'Only synthetic demo buses are allowed.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const client: SseClient = { res, schoolId, busId: busId || undefined };
    sseClients.add(client);

    const snapshot = busId
      ? (() => {
          const rec = getBusRecord(schoolId, busId);
          return rec ? [rec] : [];
        })()
      : getSchoolRecords(schoolId);
    res.write(`event: snapshot\ndata: ${JSON.stringify({ buses: snapshot, serverTime: new Date().toISOString() })}\n\n`);

    req.on('close', () => {
      sseClients.delete(client);
    });
  });

  return {
    router,
    getBusRecord,
    getSchoolRecords,
    ingestUpdate,
  };
}
