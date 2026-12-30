import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  getAuthenticatedUserFromRequest,
  registerSchoolRevocationListener,
  registerUserRevocationListener,
  requireAuth,
  type AuthedRequest,
} from './auth.ts';

export type DriverGpsState =
  | 'idle'
  | 'requesting'
  | 'active'
  | 'background'
  | 'offline'
  | 'permission_denied'
  | 'gps_off'
  | 'stopped';

export interface GpsTrailPoint {
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  speedKmh: number;
  heading: number;
  recordedAt: string;
  gpsSource: 'device_gps';
}

export interface LiveGpsBusRecord {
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
  gpsSource: 'device_gps';
  driverState: DriverGpsState;
  deviceLabel?: string;
  recordedAt: string;
  serverReceivedAt: string;
  updatedAt: string;
  updatedByUserId?: string;
  trail: GpsTrailPoint[];
}

export interface GpsStopEventRecord {
  id: string;
  schoolId: string;
  busId: string;
  tripId: string;
  routeId?: string;
  stopId?: string;
  stopName?: string;
  eventType: 'arrival' | 'departure' | 'route_deviation';
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  deviationMeters?: number;
  recordedAt: string;
  serverReceivedAt: string;
  recordedByUserId?: string;
}

interface SseSubscriber {
  res: Response;
  userId: string;
  role: string;
  schoolId: string;
  busFilter: Set<string>;
  cleanup?: () => void;
}

const MAX_TRAIL_POINTS = 150;
const MAX_STOP_EVENTS = 500;
const WRITE_ALLOWED_ROLES = new Set(['driver', 'admin', 'principal', 'school_owner', 'super_admin']);

const ID_SCHEMA = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9._:-]+$/);

const gpsUpdateSchema = z.object({
  schoolId: ID_SCHEMA.optional(),
  busId: ID_SCHEMA,
  tripId: ID_SCHEMA,
  routeId: ID_SCHEMA.optional(),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(50_000).nullable().optional(),
  speedKmh: z.number().finite().min(0).max(220).default(0),
  heading: z.number().finite().min(0).max(360).default(0),
  status: z.string().trim().min(1).max(40).default('in_progress'),
  gpsSource: z.literal('device_gps', {
    error: 'Only real device GPS updates (gpsSource: "device_gps") are accepted.',
  }),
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
  deviceLabel: z.string().trim().max(80).optional(),
  recordedAt: z.string().max(64).optional(),
  resetTrail: z.boolean().optional(),
});

const gpsStopSchema = z.object({
  schoolId: ID_SCHEMA.optional(),
  busId: ID_SCHEMA,
  tripId: ID_SCHEMA.optional(),
  status: z.string().trim().max(40).optional(),
  driverState: z
    .enum(['stopped', 'background', 'permission_denied', 'gps_off', 'offline'])
    .default('stopped'),
});

const gpsStopEventSchema = z.object({
  schoolId: ID_SCHEMA.optional(),
  busId: ID_SCHEMA,
  tripId: ID_SCHEMA,
  routeId: ID_SCHEMA.optional(),
  stopId: ID_SCHEMA.optional(),
  stopName: z.string().trim().max(120).optional(),
  eventType: z.enum(['arrival', 'departure', 'route_deviation']),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(50_000).nullable().optional(),
  deviationMeters: z.number().finite().min(0).max(200_000).optional(),
  recordedAt: z.string().max(64).optional(),
});

function stateKey(schoolId: string, busId: string): string {
  return `${schoolId}::${busId}`;
}

export function createGpsRelayHub(onRecordUpdated?: (record: LiveGpsBusRecord) => void) {
  const router = Router();
  const records = new Map<string, LiveGpsBusRecord>();
  const stopEvents: GpsStopEventRecord[] = [];
  const subscribers = new Set<SseSubscriber>();

  function getScopedRecords(schoolId: string | undefined, busIds?: Set<string>): LiveGpsBusRecord[] {
    const out: LiveGpsBusRecord[] = [];
    for (const rec of records.values()) {
      if (schoolId && rec.schoolId !== schoolId) continue;
      if (busIds && busIds.size > 0 && !busIds.has(rec.busId)) continue;
      out.push(rec);
    }
    return out;
  }

  function pushSse(eventName: string, rec: { schoolId: string; busId: string }) {
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(rec)}\n\n`;
    for (const sub of Array.from(subscribers)) {
      if (sub.role !== 'super_admin' && sub.schoolId !== rec.schoolId) continue;
      if (sub.busFilter.size > 0 && !sub.busFilter.has(rec.busId)) continue;
      try {
        sub.res.write(payload);
      } catch {
        subscribers.delete(sub);
      }
    }
  }

  function ingestUpdate(
    input: z.infer<typeof gpsUpdateSchema> & { schoolId: string; updatedByUserId?: string }
  ): LiveGpsBusRecord {
    const key = stateKey(input.schoolId, input.busId);
    const existing = records.get(key);
    const nowIso = new Date().toISOString();
    const recordedAt =
      input.recordedAt && Number.isFinite(Date.parse(input.recordedAt))
        ? input.recordedAt
        : nowIso;

    const resetTrail =
      Boolean(input.resetTrail) || !existing || existing.tripId !== input.tripId;
    const prevTrail = resetTrail ? [] : existing.trail;
    const nextPoint: GpsTrailPoint = {
      lat: input.lat,
      lng: input.lng,
      accuracyMeters: input.accuracyMeters ?? null,
      speedKmh: input.speedKmh,
      heading: input.heading,
      recordedAt,
      gpsSource: 'device_gps',
    };
    const nextTrail = [...prevTrail, nextPoint].slice(-MAX_TRAIL_POINTS);

    const updated: LiveGpsBusRecord = {
      schoolId: input.schoolId,
      busId: input.busId,
      tripId: input.tripId,
      routeId: input.routeId ?? existing?.routeId,
      lat: input.lat,
      lng: input.lng,
      accuracyMeters: input.accuracyMeters ?? null,
      speedKmh: input.speedKmh,
      heading: input.heading,
      status: input.status,
      gpsSource: 'device_gps',
      driverState: input.driverState,
      deviceLabel: input.deviceLabel ?? existing?.deviceLabel,
      recordedAt,
      serverReceivedAt: nowIso,
      updatedAt: nowIso,
      updatedByUserId: input.updatedByUserId,
      trail: nextTrail,
    };

    records.set(key, updated);
    pushSse('gps', updated);
    onRecordUpdated?.(updated);
    return updated;
  }

  // Minimal public health endpoint for monitoring
  router.get('/gps/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'trackmybus-gps-relay',
      trackedBuses: records.size,
      sseSubscribers: subscribers.size,
      serverTime: new Date().toISOString(),
    });
  });

  // Fetch current live bus GPS state (strictly authenticated & school-isolated)
  router.get('/gps/state', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const requestedSchoolId =
      typeof req.query.schoolId === 'string' && req.query.schoolId.trim()
        ? req.query.schoolId.trim()
        : undefined;

    if (
      caller.role !== 'super_admin' &&
      requestedSchoolId &&
      requestedSchoolId !== caller.schoolId
    ) {
      res.status(403).json({ error: 'Cross-school GPS access denied.' });
      return;
    }

    const scopeSchoolId = caller.role === 'super_admin' ? requestedSchoolId : caller.schoolId;
    const rawBusIds = typeof req.query.busIds === 'string' ? req.query.busIds : '';
    const busFilter = rawBusIds
      ? new Set(
          rawBusIds
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      : undefined;

    res.json({
      ok: true,
      buses: getScopedRecords(scopeSchoolId, busFilter),
      serverTime: new Date().toISOString(),
    });
  });

  // Ingest real device GPS update (driver / admin / principal / super_admin only)
  router.post('/gps/update', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (!WRITE_ALLOWED_ROLES.has(caller.role)) {
      res.status(403).json({
        error: 'Only assigned drivers or school administrators can publish GPS updates.',
      });
      return;
    }

    const parsed = gpsUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: parsed.error.issues[0]?.message || 'Invalid GPS update payload.',
      });
      return;
    }

    if (
      caller.role !== 'super_admin' &&
      parsed.data.schoolId &&
      parsed.data.schoolId !== caller.schoolId
    ) {
      res.status(403).json({ error: 'Cannot publish GPS updates for another school.' });
      return;
    }

    const targetSchoolId =
      caller.role === 'super_admin'
        ? parsed.data.schoolId || caller.schoolId
        : caller.schoolId;

    if (!targetSchoolId || targetSchoolId === 'platform') {
      res.status(400).json({ error: 'A valid schoolId is required for GPS updates.' });
      return;
    }

    // Prevent a driver from overwriting another driver's actively broadcasting bus in the same school
    if (caller.role === 'driver') {
      const existing = records.get(stateKey(targetSchoolId, parsed.data.busId));
      const existingAgeMs = existing ? Date.now() - Date.parse(existing.serverReceivedAt || existing.updatedAt) : Infinity;
      const isActivelyOwnedByAnother =
        Boolean(existing) &&
        Boolean(existing?.updatedByUserId) &&
        existing?.updatedByUserId !== caller.displayUserId &&
        (existing?.driverState === 'active' || existing?.driverState === 'background') &&
        existing?.status !== 'completed' &&
        existingAgeMs < 10 * 60 * 1000;
      if (isActivelyOwnedByAnother) {
        res.status(403).json({
          error: 'Another driver is actively broadcasting GPS for this bus.',
        });
        return;
      }
    }

    const record = ingestUpdate({
      ...parsed.data,
      schoolId: targetSchoolId,
      updatedByUserId: caller.displayUserId,
    });

    res.status(200).json({
      ok: true,
      record,
      serverTime: record.serverReceivedAt,
    });
  });

  // Update driver GPS status (stopped / background / permission_denied / gps_off / offline)
  router.post('/gps/stop', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (!WRITE_ALLOWED_ROLES.has(caller.role)) {
      res.status(403).json({ error: 'Unauthorized GPS state change.' });
      return;
    }

    const parsed = gpsStopSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid GPS stop payload.' });
      return;
    }

    if (
      caller.role !== 'super_admin' &&
      parsed.data.schoolId &&
      parsed.data.schoolId !== caller.schoolId
    ) {
      res.status(403).json({ error: 'Cross-school GPS control denied.' });
      return;
    }

    const targetSchoolId =
      caller.role === 'super_admin'
        ? parsed.data.schoolId || caller.schoolId
        : caller.schoolId;

    const key = stateKey(targetSchoolId, parsed.data.busId);
    const existing = records.get(key);
    if (!existing) {
      res.json({ ok: true, serverTime: new Date().toISOString() });
      return;
    }

    const nowIso = new Date().toISOString();
    const updated: LiveGpsBusRecord = {
      ...existing,
      driverState: parsed.data.driverState,
      status: parsed.data.status || existing.status,
      tripId: parsed.data.tripId || existing.tripId,
      speedKmh: parsed.data.driverState === 'stopped' ? 0 : existing.speedKmh,
      serverReceivedAt: nowIso,
      updatedAt: nowIso,
      updatedByUserId: caller.displayUserId,
    };

    records.set(key, updated);
    pushSse('gps', updated);
    onRecordUpdated?.(updated);

    res.json({ ok: true, record: updated, serverTime: nowIso });
  });

  // Record stop arrival, stop departure, or route deviation events (school-isolated)
  router.post('/gps/stop-event', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (!WRITE_ALLOWED_ROLES.has(caller.role)) {
      res.status(403).json({
        error: 'Only assigned drivers or school administrators can record stop or route events.',
      });
      return;
    }
    const parsed = gpsStopEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: parsed.error.issues[0]?.message || 'Invalid stop/route event payload.',
      });
      return;
    }
    if (
      caller.role !== 'super_admin' &&
      parsed.data.schoolId &&
      parsed.data.schoolId !== caller.schoolId
    ) {
      res.status(403).json({ error: 'Cannot record stop events for another school.' });
      return;
    }
    const targetSchoolId =
      caller.role === 'super_admin'
        ? parsed.data.schoolId || caller.schoolId
        : caller.schoolId;
    if (!targetSchoolId || targetSchoolId === 'platform') {
      res.status(400).json({ error: 'A valid schoolId is required for stop/route events.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const recordedAt =
      parsed.data.recordedAt && Number.isFinite(Date.parse(parsed.data.recordedAt))
        ? parsed.data.recordedAt
        : nowIso;
    const evt: GpsStopEventRecord = {
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      schoolId: targetSchoolId,
      busId: parsed.data.busId,
      tripId: parsed.data.tripId,
      routeId: parsed.data.routeId,
      stopId: parsed.data.stopId,
      stopName: parsed.data.stopName,
      eventType: parsed.data.eventType,
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      accuracyMeters: parsed.data.accuracyMeters ?? null,
      deviationMeters: parsed.data.deviationMeters,
      recordedAt,
      serverReceivedAt: nowIso,
      recordedByUserId: caller.displayUserId,
    };

    stopEvents.unshift(evt);
    if (stopEvents.length > MAX_STOP_EVENTS) {
      stopEvents.length = MAX_STOP_EVENTS;
    }
    pushSse('stop_event', evt);
    res.status(201).json({ ok: true, event: evt });
  });

  // Fetch recent stop arrival / departure / route deviation events (school-isolated)
  router.get('/gps/stop-events', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const requestedSchoolId =
      typeof req.query.schoolId === 'string' && req.query.schoolId.trim()
        ? req.query.schoolId.trim()
        : undefined;
    if (
      caller.role !== 'super_admin' &&
      requestedSchoolId &&
      requestedSchoolId !== caller.schoolId
    ) {
      res.status(403).json({ error: 'Cross-school stop event access denied.' });
      return;
    }
    const scopeSchoolId = caller.role === 'super_admin' ? requestedSchoolId : caller.schoolId;
    const busId = typeof req.query.busId === 'string' && req.query.busId.trim() ? req.query.busId.trim() : undefined;
    const tripId = typeof req.query.tripId === 'string' && req.query.tripId.trim() ? req.query.tripId.trim() : undefined;

    const filtered = stopEvents
      .filter((e) => (!scopeSchoolId || e.schoolId === scopeSchoolId))
      .filter((e) => (!busId || e.busId === busId))
      .filter((e) => (!tripId || e.tripId === tripId))
      .slice(0, 100);

    res.json({ ok: true, events: filtered, serverTime: new Date().toISOString() });
  });

  // Real-time Server-Sent Events stream (supports Bearer header, session cookie, or ?token= for EventSource)
  router.get('/gps/stream', (req: Request, res: Response) => {
    const authResult = getAuthenticatedUserFromRequest(req, true);
    if (!authResult) {
      res.status(401).json({ error: 'Authentication required for live GPS stream.' });
      return;
    }
    const caller = authResult.account;
    const requestedSchoolId =
      typeof req.query.schoolId === 'string' && req.query.schoolId.trim()
        ? req.query.schoolId.trim()
        : undefined;

    if (
      caller.role !== 'super_admin' &&
      requestedSchoolId &&
      requestedSchoolId !== caller.schoolId
    ) {
      res.status(403).json({ error: 'Cross-school GPS stream denied.' });
      return;
    }

    const scopeSchoolId = caller.role === 'super_admin' ? requestedSchoolId : caller.schoolId;
    const rawBusIds = typeof req.query.busIds === 'string' ? req.query.busIds : '';
    const busFilter = rawBusIds
      ? new Set(
          rawBusIds
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      : new Set<string>();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const subscriber: SseSubscriber = {
      res,
      userId: caller.userId,
      role: caller.role,
      schoolId: scopeSchoolId || caller.schoolId,
      busFilter,
    };
    subscribers.add(subscriber);

    const snapshot = getScopedRecords(
      scopeSchoolId,
      busFilter.size > 0 ? busFilter : undefined
    );
    res.write(
      `event: snapshot\ndata: ${JSON.stringify({
        buses: snapshot,
        serverTime: new Date().toISOString(),
      })}\n\n`
    );

    const keepAlive = setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        clearInterval(keepAlive);
        subscribers.delete(subscriber);
      }
    }, 20_000);

    subscriber.cleanup = () => {
      clearInterval(keepAlive);
      subscribers.delete(subscriber);
      try {
        res.end();
      } catch {
        // ignore closed stream
      }
    };

    req.on('close', () => {
      clearInterval(keepAlive);
      subscribers.delete(subscriber);
    });
  });

  registerUserRevocationListener((revokedUserId) => {
    for (const sub of Array.from(subscribers)) {
      if (sub.userId === revokedUserId) {
        sub.cleanup?.();
      }
    }
  });

  registerSchoolRevocationListener((revokedSchoolId) => {
    for (const sub of Array.from(subscribers)) {
      if (sub.role !== 'super_admin' && sub.schoolId === revokedSchoolId) {
        sub.cleanup?.();
      }
    }
  });

  return {
    router,
    ingestUpdate,
    getScopedRecords,
  };
}
