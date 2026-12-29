import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl, getApiCredentialsMode, getWebSocketUrl } from '../config/runtime.ts';
import { getAccessToken } from '../lib/authClient.ts';
import type { DriverGpsState, LiveGpsPacket, UserRole } from '../types/models.ts';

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
  schoolId?: string;
}

const PENDING_QUEUE_STORAGE_KEY = 'tmb_pending_gps_v1';
const MAX_QUEUED_FIXES = 20;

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

function buildAuthHeaders(extra: Record<string, string> = {}): HeadersInit {
  const headers: Record<string, string> = {
    'X-Requested-With': 'TrackMyBus',
    ...extra,
  };
  const token = getAccessToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export function useLiveSocket(
  role: UserRole,
  busIds: string[],
  enabled: boolean,
  options: UseLiveSocketOptions = {}
) {
  const { schoolId } = options;

  const wsRef = useRef<WebSocket | null>(null);
  const sseRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const flushingRef = useRef<boolean>(false);
  const queueRef = useRef<SendGpsPayload[]>(readPersistedQueue());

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

  // Authenticated HTTP POST to backend GPS relay (strictly real device_gps only)
  const postGpsToServer = useCallback(
    async (payload: SendGpsPayload): Promise<{ ok: boolean; status: number | null; error?: string }> => {
      const targetSchoolId = payload.schoolId || schoolId;
      if (!targetSchoolId || targetSchoolId === 'platform') {
        const msg = 'School context is required before syncing live GPS.';
        setLastSendError(msg);
        return { ok: false, status: null, error: msg };
      }

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(apiUrl('/api/gps/update'), {
          method: 'POST',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          credentials: getApiCredentialsMode(),
          signal: controller.signal,
          body: JSON.stringify({
            schoolId: targetSchoolId,
            busId: payload.busId,
            tripId: payload.tripId,
            routeId: payload.routeId,
            lat: payload.lat,
            lng: payload.lng,
            accuracyMeters: payload.accuracyMeters ?? null,
            speedKmh: payload.speedKmh ?? 0,
            heading: payload.heading ?? 0,
            status: payload.status || 'in_progress',
            gpsSource: 'device_gps',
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
              ? `Server temporarily unavailable (HTTP ${res.status}). GPS locally queued — auto-retrying...`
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
    [schoolId, mergePacket]
  );

  // Flush queued GPS updates chronologically once server recovers
  const flushQueue = useCallback(async () => {
    if (!enabled || flushingRef.current || queueRef.current.length === 0) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setServerSyncState('offline');
      return;
    }

    flushingRef.current = true;
    setServerSyncState('retrying');
    try {
      const pending = [...queueRef.current];
      for (let i = 0; i < pending.length; i++) {
        const res = await postGpsToServer(pending[i]);
        if (!res.ok) {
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
  }, [enabled, postGpsToServer, clearQueue]);

  useEffect(() => {
    if (!enabled || !isOnline || queuedCount === 0) return;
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
  }, [enabled, isOnline, queuedCount, retryCount, flushQueue]);

  useEffect(() => {
    if (isOnline && enabled && queueRef.current.length > 0) {
      void flushQueue();
    }
  }, [isOnline, enabled, flushQueue]);

  const buildStateUrl = useCallback(() => {
    const params = new URLSearchParams();
    if (schoolId && schoolId !== 'platform') params.set('schoolId', schoolId);
    if (role === 'parent' && busIdsKey) params.set('busIds', busIdsKey);
    const qs = params.toString();
    return apiUrl(`/api/gps/state${qs ? `?${qs}` : ''}`);
  }, [schoolId, role, busIdsKey]);

  const buildStreamUrl = useCallback(() => {
    const params = new URLSearchParams();
    if (schoolId && schoolId !== 'platform') params.set('schoolId', schoolId);
    if (role === 'parent' && busIdsKey) params.set('busIds', busIdsKey);
    const token = getAccessToken();
    if (token) params.set('token', token);
    const qs = params.toString();
    return apiUrl(`/api/gps/stream${qs ? `?${qs}` : ''}`);
  }, [schoolId, role, busIdsKey]);

  // 1. WebSocket connection (primary real-time channel)
  const connectWs = useCallback(() => {
    if (!enabled) return;
    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.OPEN ||
        wsRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const baseWsUrl = getWebSocketUrl('/ws');
    const wsToken = getAccessToken();
    const url = wsToken ? `${baseWsUrl}?token=${encodeURIComponent(wsToken)}` : baseWsUrl;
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
          ...(role === 'super_admin' && schoolId ? { schoolId } : {}),
          busIds: busIdsKey ? busIdsKey.split(',') : [],
        })
      );
      if (queueRef.current.length > 0) {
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
  }, [enabled, role, schoolId, busIdsKey, mergePacket, mergeSnapshot, flushQueue]);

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
          schoolId,
          busIds: busIdsKey ? busIdsKey.split(',') : [],
        })
      );
    }
  }, [role, schoolId, busIdsKey]);

  // 2. Initial authenticated GPS state fetch + SSE fallback stream
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    const fetchState = async () => {
      try {
        const res = await fetch(buildStateUrl(), {
          headers: buildAuthHeaders(),
          credentials: getApiCredentialsMode(),
          cache: 'no-store',
        });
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
      const es = new EventSource(buildStreamUrl(), { withCredentials: getApiCredentialsMode() === 'include' });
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
  }, [enabled, buildStateUrl, buildStreamUrl, mergePacket, mergeSnapshot]);

  // 3. Polling fallback only when both WS and SSE are disconnected
  useEffect(() => {
    if (!enabled || wsConnected || sseConnected) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(buildStateUrl(), {
          headers: buildAuthHeaders(),
          credentials: getApiCredentialsMode(),
          cache: 'no-store',
        });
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
    const timer = window.setInterval(poll, 3500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled, wsConnected, sseConnected, buildStateUrl, mergeSnapshot]);

  const sendGpsUpdate = useCallback(
    (packet: SendGpsPayload) => {
      const nowIso = new Date().toISOString();
      const fullPacket: SendGpsPayload = {
        ...packet,
        schoolId: packet.schoolId || schoolId,
        gpsSource: 'device_gps',
        driverState: packet.driverState || 'active',
        recordedAt: packet.recordedAt || nowIso,
        updatedAt: packet.updatedAt || nowIso,
      };

      // Local immediate feedback for the driver's own map
      setLiveBuses((prev) => {
        const prevBus = prev[fullPacket.busId];
        const resetTrail =
          Boolean(packet.resetTrail) || !prevBus || prevBus.tripId !== fullPacket.tripId;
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
            gpsSource: 'device_gps' as const,
          },
        ].slice(-150);
        return {
          ...prev,
          [fullPacket.busId]: { ...fullPacket, updatedAt: fullPacket.updatedAt || nowIso, trail: nextTrail },
        };
      });

      if (!isOnline) {
        enqueueFix(fullPacket);
        setLastSendError('No internet connection — GPS fix queued locally.');
        setServerSyncState('offline');
        return;
      }

      if (queueRef.current.length > 0) {
        enqueueFix(fullPacket);
        void flushQueue();
        return;
      }

      setServerSyncState((prev) => (prev === 'connected' ? 'connected' : 'syncing'));
      void postGpsToServer(fullPacket).then((res) => {
        if (!res.ok) {
          enqueueFix(fullPacket);
          setRetryCount((n) => n + 1);
        }
      });
    },
    [schoolId, isOnline, enqueueFix, flushQueue, postGpsToServer]
  );

  const reportDriverState = useCallback(
    async (
      busId: string,
      driverState: Extract<
        DriverGpsState,
        'stopped' | 'background' | 'permission_denied' | 'gps_off' | 'offline'
      >,
      opts?: { status?: string; tripId?: string }
    ) => {
      try {
        await fetch(apiUrl('/api/gps/stop'), {
          method: 'POST',
          headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
          credentials: getApiCredentialsMode(),
          body: JSON.stringify({
            schoolId,
            busId,
            driverState,
            status: opts?.status,
            tripId: opts?.tripId,
          }),
          keepalive: driverState === 'background',
        });
      } catch {
        // Ignore transient errors during tab close
      }
    },
    [schoolId]
  );

  const refreshLiveState = useCallback(async () => {
    try {
      const res = await fetch(buildStateUrl(), {
        headers: buildAuthHeaders(),
        credentials: getApiCredentialsMode(),
        cache: 'no-store',
      });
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
  }, [buildStateUrl, mergeSnapshot]);

  const retryQueuedSync = useCallback(async () => {
    if (queueRef.current.length > 0) {
      await flushQueue();
    } else {
      await refreshLiveState();
    }
  }, [flushQueue, refreshLiveState]);

  const broadcastEvent = useCallback(
    (evt: Omit<SocketEventNotice, 'timestamp'> & { payload?: Record<string, unknown> }) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(evt));
      }
    },
    []
  );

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
