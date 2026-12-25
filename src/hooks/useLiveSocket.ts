import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, getWebSocketUrl } from '../config/runtime.ts';
import type { DriverGpsState, GpsSourceType, LiveGpsPacket, UserRole } from '../types/models.ts';

export interface SocketEventNotice {
  type: 'trip:status' | 'attendance:event' | 'alert:emergency' | 'notification:new' | 'map:provider_changed';
  busId?: string;
  tripId?: string;
  title?: string;
  message?: string;
  severity?: string;
  timestamp: string;
}

export type LiveTransportMode = 'websocket' | 'sse' | 'polling' | 'connecting' | 'offline' | 'error';
export type ServerSyncState = 'idle' | 'connected' | 'syncing' | 'retrying' | 'error' | 'offline';

export interface SendGpsPayload extends Omit<LiveGpsPacket, 'updatedAt'> {
  updatedAt?: string;
  resetTrail?: boolean;
}

interface UseLiveSocketOptions {
  demoMode?: boolean;
  demoSchoolId?: string;
  schoolId?: string;
}

const PENDING_QUEUE_STORAGE_KEY = 'tmb_pending_demo_gps_v1';
const MAX_QUEUED_FIXES = 10;

function readPersistedQueue(): SendGpsPayload[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PENDING_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-MAX_QUEUED_FIXES) : [];
  } catch {
    return [];
  }
}

function writePersistedQueue(items: SendGpsPayload[]) {
  if (typeof window === 'undefined') return;
  try {
    if (items.length === 0) {
      window.localStorage.removeItem(PENDING_QUEUE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(
        PENDING_QUEUE_STORAGE_KEY,
        JSON.stringify(items.slice(-MAX_QUEUED_FIXES))
      );
    }
  } catch {
    // ignore storage quota errors
  }
}

export function useLiveSocket(
  role: UserRole,
  busIds: string[],
  enabled: boolean,
  options: UseLiveSocketOptions = {}
) {
  const { demoMode = false, demoSchoolId = 'demo_sch_vda_01', schoolId } = options;
  const activeSchoolId = demoMode ? (schoolId || demoSchoolId) : schoolId;

  const wsRef = useRef<WebSocket | null>(null);
  const sseRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const flushingRef = useRef<boolean>(false);
  const queueRef = useRef<SendGpsPayload[]>(demoMode ? readPersistedQueue() : []);

  const [wsConnected, setWsConnected] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [pollingOk, setPollingOk] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [liveBuses, setLiveBuses] = useState<Record<string, LiveGpsPacket>>({});
  const [lastEvent, setLastEvent] = useState<SocketEventNotice | null>(null);
  const [lastServerSyncAt, setLastServerSyncAt] = useState<string | null>(null);
  const [lastConfirmedPostAt, setLastConfirmedPostAt] = useState<string | null>(null);
  const [lastSendError, setLastSendError] = useState<string | null>(null);
  const [lastHttpStatus, setLastHttpStatus] = useState<number | null>(null);
  const [serverSyncState, setServerSyncState] = useState<ServerSyncState>('idle');
  const [retryCount, setRetryCount] = useState(0);
  const [queuedCount, setQueuedCount] = useState<number>(() => queueRef.current.length);

  const busIdsKey = busIds.slice().sort().join(',');

  const mergePacket = useCallback((pkt: LiveGpsPacket) => {
    if (!pkt?.busId) return;
    setLiveBuses((prev) => {
      const existing = prev[pkt.busId];
      if (existing?.serverReceivedAt && pkt.serverReceivedAt) {
        const prevMs = Date.parse(existing.serverReceivedAt);
        const nextMs = Date.parse(pkt.serverReceivedAt);
        if (Number.isFinite(prevMs) && Number.isFinite(nextMs) && nextMs < prevMs) {
          return prev;
        }
      }
      return { ...prev, [pkt.busId]: pkt };
    });
    if (pkt.serverReceivedAt || pkt.updatedAt) {
      setLastServerSyncAt(pkt.serverReceivedAt || pkt.updatedAt);
    }
  }, []);

  const mergeSnapshot = useCallback(
    (buses: LiveGpsPacket[]) => {
      if (!Array.isArray(buses)) return;
      for (const b of buses) {
        if (b && b.busId) mergePacket(b);
      }
    },
    [mergePacket]
  );

  const enqueueFix = useCallback((payload: SendGpsPayload) => {
    // Keep latest fixes ordered by timestamp, capped at MAX_QUEUED_FIXES
    const next = [...queueRef.current, payload].slice(-MAX_QUEUED_FIXES);
    queueRef.current = next;
    writePersistedQueue(next);
    setQueuedCount(next.length);
  }, []);

  const clearQueue = useCallback(() => {
    queueRef.current = [];
    writePersistedQueue([]);
    setQueuedCount(0);
  }, []);

  // Track browser online / offline state reliably
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      setServerSyncState((prev) => (prev === 'offline' ? 'retrying' : prev));
    };
    const onOffline = () => {
      setIsOnline(false);
      setServerSyncState('offline');
      setWsConnected(false);
      setSseConnected(false);
      setPollingOk(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Reliable HTTP POST helper for Demo Mode (authoritative server sync across devices)
  const postDemoGpsToServer = useCallback(
    async (payload: SendGpsPayload): Promise<{ ok: boolean; status: number | null; error?: string }> => {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(apiUrl('/api/demo-gps/update'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            schoolId: payload.schoolId || demoSchoolId,
            busId: payload.busId,
            tripId: payload.tripId,
            routeId: payload.routeId,
            lat: payload.lat,
            lng: payload.lng,
            accuracyMeters: payload.accuracyMeters ?? null,
            speedKmh: payload.speedKmh ?? 0,
            heading: payload.heading ?? 0,
            status: payload.status || 'in_progress',
            gpsSource: payload.gpsSource || 'device_gps',
            driverState: payload.driverState || 'active',
            deviceLabel: payload.deviceLabel,
            recordedAt: payload.recordedAt || new Date().toISOString(),
            resetTrail: payload.resetTrail,
          }),
        });
        window.clearTimeout(timeoutId);
        setLastHttpStatus(res.status);

        if (!res.ok) {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          const msg =
            res.status === 502 || res.status === 503 || res.status === 504
              ? `Server temporary unavailable (HTTP ${res.status}). GPS locally queued — auto-retrying...`
              : errData.error || `Server rejected GPS update (HTTP ${res.status}).`;
          setLastSendError(msg);
          setPollingOk(false);
          setServerSyncState('error');
          return { ok: false, status: res.status, error: msg };
        }

        const data = (await res.json()) as {
          ok?: boolean;
          record?: LiveGpsPacket;
          serverTime?: string;
        };
        if (data.record) {
          mergePacket(data.record);
        }
        const confirmedTs = data.serverTime || data.record?.serverReceivedAt || new Date().toISOString();
        setLastConfirmedPostAt(confirmedTs);
        setLastServerSyncAt(confirmedTs);
        setLastSendError(null);
        setRetryCount(0);
        setPollingOk(true);
        setServerSyncState('connected');
        return { ok: true, status: res.status };
      } catch (err) {
        window.clearTimeout(timeoutId);
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        const msg = !navigator.onLine
          ? 'Internet offline — GPS locally queued and will sync when back online.'
          : aborted
          ? 'Server response timed out — GPS queued and retrying automatically.'
          : 'Cannot reach backend server — GPS queued and retrying automatically.';
        setLastHttpStatus(null);
        setLastSendError(msg);
        setPollingOk(false);
        setServerSyncState(navigator.onLine ? 'error' : 'offline');
        return { ok: false, status: null, error: msg };
      }
    },
    [demoSchoolId, mergePacket]
  );

  // Flush queued GPS updates (preserves chronological trail order when server recovers)
  const flushQueue = useCallback(async () => {
    if (!demoMode || flushingRef.current || queueRef.current.length === 0) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setServerSyncState('offline');
      return;
    }

    flushingRef.current = true;
    setServerSyncState('retrying');
    try {
      const pending = [...queueRef.current];
      for (let i = 0; i < pending.length; i++) {
        const res = await postDemoGpsToServer(pending[i]);
        if (!res.ok) {
          // Keep remaining unsent points in queue and schedule retry
          const remaining = pending.slice(i);
          queueRef.current = remaining;
          writePersistedQueue(remaining);
          setQueuedCount(remaining.length);
          setRetryCount((n) => n + 1);
          return;
        }
      }
      clearQueue();
    } finally {
      flushingRef.current = false;
    }
  }, [demoMode, postDemoGpsToServer, clearQueue]);

  // Exponential backoff auto-retry whenever queued fixes exist
  useEffect(() => {
    if (!demoMode || !isOnline || queuedCount === 0) return;
    const delayMs = Math.min(10_000, 2000 * Math.pow(1.6, Math.min(retryCount, 5)));
    if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = window.setTimeout(() => {
      void flushQueue();
    }, delayMs);
    return () => {
      if (retryTimerRef.current) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [demoMode, isOnline, queuedCount, retryCount, flushQueue]);

  // Flush immediately when browser comes back online
  useEffect(() => {
    if (isOnline && demoMode && queueRef.current.length > 0) {
      void flushQueue();
    }
  }, [isOnline, demoMode, flushQueue]);

  // 1. WebSocket connection (primary ultra-low-latency channel)
  const connectWs = useCallback(() => {
    if (!enabled) return;
    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.OPEN ||
        wsRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const url = getWebSocketUrl('/ws');
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      return;
    }
    wsRef.current = socket;

    socket.onopen = () => {
      setWsConnected(true);
      socket.send(
        JSON.stringify({
          type: 'subscribe',
          role,
          schoolId: activeSchoolId,
          busIds: busIdsKey ? busIdsKey.split(',') : [],
        })
      );
      if (demoMode && queueRef.current.length > 0) {
        void flushQueue();
      }
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'snapshot' && Array.isArray(msg.buses)) {
          mergeSnapshot(msg.buses);
        } else if (msg.type === 'gps:update' && msg.data?.busId) {
          mergePacket(msg.data as LiveGpsPacket);
        } else if (
          msg.type === 'trip:status' ||
          msg.type === 'attendance:event' ||
          msg.type === 'alert:emergency' ||
          msg.type === 'notification:new' ||
          msg.type === 'map:provider_changed'
        ) {
          setLastEvent({
            type: msg.type,
            busId: msg.busId,
            tripId: msg.tripId,
            title: msg.title,
            message: msg.message,
            severity: msg.severity,
            timestamp: msg.timestamp || new Date().toISOString(),
          });
        }
      } catch {
        // Ignore malformed packets
      }
    };

    socket.onclose = () => {
      setWsConnected(false);
      wsRef.current = null;
      if (enabled) {
        reconnectTimerRef.current = window.setTimeout(connectWs, 3000);
      }
    };

    socket.onerror = () => {
      socket.close();
    };
  }, [enabled, role, activeSchoolId, busIdsKey, mergePacket, mergeSnapshot, demoMode, flushQueue]);

  useEffect(() => {
    connectWs();
    return () => {
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connectWs]);

  useEffect(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'subscribe',
          role,
          schoolId: activeSchoolId,
          busIds: busIdsKey ? busIdsKey.split(',') : [],
        })
      );
    }
  }, [role, activeSchoolId, busIdsKey]);

  // 2. Demo Mode initial authoritative state fetch + SSE fallback stream
  useEffect(() => {
    if (!enabled || !demoMode) return;
    let cancelled = false;

    const fetchState = async () => {
      try {
        const res = await fetch(
          apiUrl(`/api/demo-gps/state?schoolId=${encodeURIComponent(demoSchoolId)}`),
          { cache: 'no-store' }
        );
        if (!res.ok) {
          if (!cancelled) {
            setPollingOk(false);
            setLastHttpStatus(res.status);
          }
          return;
        }
        const data = (await res.json()) as { buses?: LiveGpsPacket[]; serverTime?: string };
        if (cancelled) return;
        if (Array.isArray(data.buses)) mergeSnapshot(data.buses);
        if (data.serverTime) setLastServerSyncAt(data.serverTime);
        setPollingOk(true);
        setServerSyncState((prev) => (prev === 'error' || prev === 'idle' ? 'connected' : prev));
      } catch {
        if (!cancelled) setPollingOk(false);
      }
    };

    void fetchState();

    if (typeof EventSource !== 'undefined') {
      const es = new EventSource(
        apiUrl(`/api/demo-gps/stream?schoolId=${encodeURIComponent(demoSchoolId)}`)
      );
      sseRef.current = es;

      es.onopen = () => {
        if (!cancelled) setSseConnected(true);
      };
      es.addEventListener('snapshot', (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            buses?: LiveGpsPacket[];
            serverTime?: string;
          };
          if (Array.isArray(payload.buses)) mergeSnapshot(payload.buses);
          if (payload.serverTime) setLastServerSyncAt(payload.serverTime);
        } catch {
          // ignore
        }
      });
      es.addEventListener('gps', (ev) => {
        try {
          const pkt = JSON.parse((ev as MessageEvent).data) as LiveGpsPacket;
          mergePacket(pkt);
        } catch {
          // ignore
        }
      });
      es.onerror = () => {
        if (!cancelled) setSseConnected(false);
      };
    }

    return () => {
      cancelled = true;
      if (sseRef.current) {
        sseRef.current.close();
        sseRef.current = null;
      }
      setSseConnected(false);
    };
  }, [enabled, demoMode, demoSchoolId, mergePacket, mergeSnapshot]);

  // 3. Lightweight HTTP polling fallback ONLY when both WS and SSE are down
  useEffect(() => {
    if (!enabled || !demoMode || wsConnected || sseConnected) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(
          apiUrl(`/api/demo-gps/state?schoolId=${encodeURIComponent(demoSchoolId)}`),
          { cache: 'no-store' }
        );
        if (!res.ok) {
          if (!cancelled) {
            setPollingOk(false);
            setLastHttpStatus(res.status);
          }
          return;
        }
        const data = (await res.json()) as { buses?: LiveGpsPacket[]; serverTime?: string };
        if (cancelled) return;
        if (Array.isArray(data.buses)) mergeSnapshot(data.buses);
        if (data.serverTime) setLastServerSyncAt(data.serverTime);
        setPollingOk(true);
      } catch {
        if (!cancelled) setPollingOk(false);
      }
    };
    const timer = window.setInterval(poll, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled, demoMode, demoSchoolId, wsConnected, sseConnected, mergeSnapshot]);

  const sendGpsUpdate = useCallback(
    (packet: SendGpsPayload) => {
      const nowIso = new Date().toISOString();
      const fullPacket: SendGpsPayload = {
        ...packet,
        schoolId: packet.schoolId || (demoMode ? demoSchoolId : undefined),
        gpsSource: packet.gpsSource || 'device_gps',
        driverState: packet.driverState || 'active',
        recordedAt: packet.recordedAt || nowIso,
        updatedAt: packet.updatedAt || nowIso,
      };

      // Local driver map echo ONLY — NEVER updates lastConfirmedPostAt or serverSyncState!
      setLiveBuses((prev) => {
        const prevBus = prev[fullPacket.busId];
        const resetTrail =
          Boolean(packet.resetTrail) ||
          !prevBus ||
          prevBus.gpsSource !== fullPacket.gpsSource ||
          prevBus.tripId !== fullPacket.tripId;
        const prevTrail = resetTrail ? [] : prevBus.trail || [];
        const nextTrail = [
          ...prevTrail,
          {
            lat: fullPacket.lat,
            lng: fullPacket.lng,
            accuracyMeters: fullPacket.accuracyMeters ?? null,
            speedKmh: fullPacket.speedKmh,
            heading: fullPacket.heading,
            recordedAt: fullPacket.recordedAt || nowIso,
            gpsSource: fullPacket.gpsSource || 'device_gps',
          },
        ].slice(-120);
        return {
          ...prev,
          [fullPacket.busId]: { ...fullPacket, updatedAt: fullPacket.updatedAt || nowIso, trail: nextTrail },
        };
      });

      if (demoMode) {
        if (!isOnline) {
          enqueueFix(fullPacket);
          setLastSendError('No internet connection — GPS fix queued locally.');
          setServerSyncState('offline');
          return;
        }
        // If already backing off queued items, append to preserve order
        if (queueRef.current.length > 0) {
          enqueueFix(fullPacket);
          void flushQueue();
          return;
        }
        setServerSyncState((prev) => (prev === 'connected' ? 'connected' : 'syncing'));
        void postDemoGpsToServer(fullPacket).then((res) => {
          if (!res.ok) {
            enqueueFix(fullPacket);
            setRetryCount((n) => n + 1);
          }
        });
        return;
      }

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'gps:update', ...fullPacket }));
      }
    },
    [demoMode, demoSchoolId, isOnline, enqueueFix, flushQueue, postDemoGpsToServer]
  );

  const reportDriverState = useCallback(
    async (
      busId: string,
      driverState: Extract<
        DriverGpsState,
        'stopped' | 'background' | 'permission_denied' | 'gps_off' | 'offline'
      >,
      opts?: { status?: string; tripId?: string; gpsSource?: GpsSourceType }
    ) => {
      if (!demoMode) return;
      try {
        await fetch(apiUrl('/api/demo-gps/stop'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            schoolId: demoSchoolId,
            busId,
            driverState,
            status: opts?.status,
            tripId: opts?.tripId,
            gpsSource: opts?.gpsSource,
          }),
          keepalive: driverState === 'background',
        });
      } catch {
        // Ignore transient network errors when tab is hiding
      }
    },
    [demoMode, demoSchoolId]
  );

  const refreshLiveState = useCallback(async () => {
    if (!demoMode) return;
    try {
      const res = await fetch(
        apiUrl(`/api/demo-gps/state?schoolId=${encodeURIComponent(demoSchoolId)}`),
        { cache: 'no-store' }
      );
      setLastHttpStatus(res.status);
      if (!res.ok) {
        setPollingOk(false);
        setServerSyncState('error');
        return;
      }
      const data = (await res.json()) as { buses?: LiveGpsPacket[]; serverTime?: string };
      if (Array.isArray(data.buses)) mergeSnapshot(data.buses);
      if (data.serverTime) setLastServerSyncAt(data.serverTime);
      setPollingOk(true);
      if (queueRef.current.length === 0) {
        setServerSyncState('connected');
      }
    } catch {
      setPollingOk(false);
      setServerSyncState(navigator.onLine ? 'error' : 'offline');
    }
  }, [demoMode, demoSchoolId, mergeSnapshot]);

  const retryQueuedSync = useCallback(async () => {
    if (!demoMode) return;
    if (queueRef.current.length > 0) {
      await flushQueue();
    } else {
      await refreshLiveState();
    }
  }, [demoMode, flushQueue, refreshLiveState]);

  const broadcastEvent = useCallback(
    (evt: Omit<SocketEventNotice, 'timestamp'> & { payload?: Record<string, unknown> }) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(evt));
      }
    },
    []
  );

  // Honest transport status: NEVER claim connected if recent server POST failed with HTTP error!
  const hasActiveSendError = serverSyncState === 'error' || serverSyncState === 'retrying';
  const transportMode: LiveTransportMode = !isOnline
    ? 'offline'
    : hasActiveSendError
    ? 'error'
    : wsConnected
    ? 'websocket'
    : sseConnected
    ? 'sse'
    : pollingOk
    ? 'polling'
    : 'connecting';

  return {
    connected: isOnline && !hasActiveSendError && (wsConnected || sseConnected || pollingOk),
    wsConnected,
    sseConnected,
    isOnline,
    transportMode,
    serverSyncState,
    retryCount,
    queuedCount,
    lastHttpStatus,
    liveBuses,
    lastEvent,
    lastServerSyncAt,
    lastConfirmedPostAt,
    lastSendError,
    hasPendingFix: queuedCount > 0,
    sendGpsUpdate,
    reportDriverState,
    refreshLiveState,
    retryQueuedSync,
    broadcastEvent,
  };
}
