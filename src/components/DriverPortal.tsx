import { useCallback, useEffect, useRef, useState } from 'react';
import { doc, serverTimestamp, updateDoc, setDoc } from 'firebase/firestore';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  Clock,
  Copy,
  FlaskConical,
  LocateFixed,
  Navigation,
  Play,
  Radio,
  ShieldAlert,
  Smartphone,
  Square,
  Sun,
  Wifi,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { db } from '../lib/firebase.ts';
import {
  bearingDegrees,
  distanceMeters,
  estimateEtaMinutes,
  formatDistance,
  formatRelativeTime,
  getGpsFreshness,
  matchProximityMilestone,
} from '../lib/geo.ts';
import {
  BrowserGeolocationProvider,
  detectDeviceLabel,
  formatTimeClock,
  getAccuracyLabel,
  type LocationFix,
} from '../lib/locationProvider.ts';
import type { LiveTransportMode, SendGpsPayload, ServerSyncState } from '../hooks/useLiveSocket.ts';
import { DEFAULT_SCHOOL_ID } from '../lib/seedData.ts';
import { DEMO_SCHOOL_ID } from '../config/demo.ts';
import { LiveBusMap } from './LiveBusMap.tsx';
import type {
  AppSetting,
  Bus,
  Driver,
  DriverGpsState,
  GpsSourceType,
  LiveGpsPacket,
  Route,
  Stop,
  Student,
  Trip,
} from '../types/models.ts';

type DriverLocalGpsStatus =
  | 'idle'
  | 'requesting'
  | 'active'
  | 'simulated'
  | 'permission_denied'
  | 'position_unavailable'
  | 'timeout'
  | 'unsupported'
  | 'insecure_context'
  | 'background_paused'
  | 'stopped';

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

interface DriverPortalProps {
  userUid: string;
  userName: string;
  schoolName?: string;
  buses: Bus[];
  routes: Route[];
  stops: Stop[];
  drivers: Driver[];
  trips: Trip[];
  students: Student[];
  livePackets: Record<string, LiveGpsPacket>;
  settings: AppSetting | null;
  demoMode?: boolean;
  initialBusId?: string;
  transportMode?: LiveTransportMode;
  serverSyncState?: ServerSyncState;
  retryCount?: number;
  queuedCount?: number;
  lastHttpStatus?: number | null;
  lastConfirmedPostAt?: string | null;
  isOnline?: boolean;
  lastServerSyncAt?: string | null;
  lastSendError?: string | null;
  hasPendingFix?: boolean;
  onRetrySync?: () => Promise<void>;
  onDemoUpdateTrip?: (tripId: string, patch: Partial<Trip>) => Promise<void>;
  onDemoUpdateBus?: (busId: string, patch: Partial<Bus>) => Promise<void>;
  sendGpsUpdate: (pkt: SendGpsPayload) => void;
  reportDriverState?: (
    busId: string,
    driverState: Extract<
      DriverGpsState,
      'stopped' | 'background' | 'permission_denied' | 'gps_off' | 'offline'
    >,
    opts?: { status?: string; tripId?: string; gpsSource?: GpsSourceType }
  ) => Promise<void>;
  broadcastEvent: (evt: {
    type: 'trip:status' | 'alert:emergency' | 'notification:new';
    busId?: string;
    tripId?: string;
    title?: string;
    message?: string;
    severity?: string;
  }) => void;
  createNotification: (p: {
    type: any;
    title: string;
    message: string;
    audience: any;
    parentUids?: string[];
    studentId?: string;
    busId?: string;
    tripId?: string;
  }) => Promise<void>;
  createAlert: (p: {
    type: any;
    severity: any;
    message: string;
    busId?: string;
    tripId?: string;
    lat?: number;
    lng?: number;
    reportedByRole?: string;
    reportedByName?: string;
  }) => Promise<void>;
}

export function DriverPortal({
  userUid,
  userName,
  schoolName,
  buses,
  routes,
  stops,
  drivers,
  trips,
  students,
  livePackets,
  settings,
  demoMode = false,
  initialBusId,
  transportMode = 'connecting',
  serverSyncState = 'idle',
  retryCount = 0,
  queuedCount = 0,
  lastHttpStatus = null,
  lastConfirmedPostAt = null,
  isOnline = true,
  lastServerSyncAt = null,
  lastSendError = null,
  hasPendingFix = false,
  onRetrySync,
  onDemoUpdateTrip,
  onDemoUpdateBus,
  sendGpsUpdate,
  reportDriverState,
  broadcastEvent,
  createNotification,
  createAlert,
}: DriverPortalProps) {
  const [selectedTripId, setSelectedTripId] = useState<string>(() => {
    if (initialBusId) {
      const match = trips.find((t) => t.busId === initialBusId);
      if (match) return match.id;
    }
    return trips[0]?.id || '';
  });

  const [gpsStatus, setGpsStatus] = useState<DriverLocalGpsStatus>('idle');
  const [gpsErrorMsg, setGpsErrorMsg] = useState<string>('');
  const [lastRealFix, setLastRealFix] = useState<LocationFix | null>(null);
  const [fixCount, setFixCount] = useState<number>(0);
  const [simulating, setSimulating] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [permissionState, setPermissionState] = useState<'granted' | 'prompt' | 'denied' | 'unknown'>('unknown');
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wentBackgroundAt, setWentBackgroundAt] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [delayReason, setDelayReason] = useState('');
  const [delayMinutes, setDelayMinutes] = useState('15');
  const [busy, setBusy] = useState(false);
  const [, setClockTick] = useState(0);

  const locationProviderRef = useRef<BrowserGeolocationProvider | null>(null);
  const simTimerRef = useRef<number | null>(null);
  const lastDbWriteRef = useRef<number>(0);
  const lastRealSendRef = useRef<number>(0);
  const firstRealFixRef = useRef<boolean>(true);
  const gpsActiveRef = useRef<boolean>(false);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const activeTripRef = useRef<Trip | undefined>(undefined);
  const busRef = useRef<Bus | undefined>(undefined);

  if (!locationProviderRef.current) {
    locationProviderRef.current = new BrowserGeolocationProvider();
  }

  useEffect(() => {
    const id = window.setInterval(() => setClockTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (initialBusId) {
      const match = trips.find((t) => t.busId === initialBusId);
      if (match) setSelectedTripId(match.id);
    } else if (!selectedTripId && trips.length > 0) {
      setSelectedTripId(trips[0].id);
    }
  }, [trips, selectedTripId, initialBusId]);

  useEffect(() => {
    void locationProviderRef.current?.checkPermission().then(setPermissionState);
  }, []);

  const activeTrip = trips.find((t) => t.id === selectedTripId) || trips[0];
  const bus = buses.find((b) => b.id === activeTrip?.busId);
  const route = routes.find((r) => r.id === activeTrip?.routeId);
  const driver = drivers.find((d) => d.id === activeTrip?.driverId);
  const stopMap = new Map(stops.map((s) => [s.id, s]));
  const orderedStops = (route?.stopIds || [])
    .map((id) => stopMap.get(id))
    .filter((s): s is Stop => Boolean(s));

  activeTripRef.current = activeTrip;
  busRef.current = bus;

  const livePkt = bus ? livePackets[bus.id] : undefined;
  const currentLat = livePkt?.lat ?? activeTrip?.currentLat ?? bus?.lastLat ?? orderedStops[0]?.lat;
  const currentLng = livePkt?.lng ?? activeTrip?.currentLng ?? bus?.lastLng ?? orderedStops[0]?.lng;
  const freshness = getGpsFreshness(
    livePkt?.updatedAt ?? bus?.lastGpsAt,
    settings?.staleThresholdSec || 45
  );
  const stopIdx = activeTrip?.currentStopIndex ?? 0;
  const isRealGpsRunning = gpsStatus === 'active' || gpsStatus === 'requesting';

  // Screen Wake Lock helper (keeps mobile display awake during live GPS walking test)
  const acquireWakeLock = useCallback(async () => {
    try {
      const wl = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
      if (!wl) return;
      wakeLockRef.current = await wl.request('screen');
      setWakeLockActive(true);
    } catch {
      setWakeLockActive(false);
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    try {
      await wakeLockRef.current?.release();
    } catch {
      // ignore
    }
    wakeLockRef.current = null;
    setWakeLockActive(false);
  }, []);

  // Cleanup geolocation watcher, simulator & wake lock on unmount
  useEffect(() => {
    return () => {
      gpsActiveRef.current = false;
      locationProviderRef.current?.stopWatching();
      if (simTimerRef.current !== null) {
        window.clearInterval(simTimerRef.current);
      }
      void wakeLockRef.current?.release().catch(() => {});
    };
  }, []);

  // Detect screen lock / browser background switch honestly
  useEffect(() => {
    const onVisibility = () => {
      const currentBus = busRef.current;
      const currentTrip = activeTripRef.current;
      if (document.visibilityState === 'hidden') {
        if (gpsActiveRef.current) {
          setWentBackgroundAt(new Date().toISOString());
          setGpsStatus('background_paused');
          if (currentBus && demoMode) {
            void reportDriverState?.(currentBus.id, 'background', {
              tripId: currentTrip?.id,
              gpsSource: 'device_gps',
            });
          }
        }
      } else {
        // Came back to foreground
        if (gpsActiveRef.current) {
          setGpsStatus('active');
          setStatusMessage(
            'App wapas foreground me aa gayi hai. Browser background me hone ke dauran GPS ruk sakta hai — ab fresh GPS updates resume ho gaye hain.'
          );
          void acquireWakeLock();
        }
      }
    };

    const onPageHide = () => {
      if (gpsActiveRef.current && busRef.current && demoMode) {
        void reportDriverState?.(busRef.current.id, 'background', {
          tripId: activeTripRef.current?.id,
          gpsSource: 'device_gps',
        });
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [demoMode, reportDriverState, acquireWakeLock]);

  const dispatchGpsPosition = useCallback(
    async (
      lat: number,
      lng: number,
      speedKmh: number,
      heading: number,
      opts: {
        gpsSource: GpsSourceType;
        accuracyMeters?: number | null;
        recordedAt?: string;
        nextStopIndex?: number;
        resetTrail?: boolean;
      }
    ) => {
      const trip = activeTripRef.current;
      const targetBus = busRef.current;
      if (!trip || !targetBus) return;

      const isReal = opts.gpsSource === 'device_gps';
      const nowMs = Date.now();
      // Gently throttle real GPS HTTP POSTs to max ~1 per 1.2s while always letting first fix through
      if (isReal && !opts.resetTrail && nowMs - lastRealSendRef.current < 1200) {
        return;
      }
      if (isReal) {
        lastRealSendRef.current = nowMs;
      }

      // 1. Instant authoritative backend broadcast (WS + HTTP POST in Demo Mode)
      sendGpsUpdate({
        schoolId: demoMode ? DEMO_SCHOOL_ID : trip.schoolId,
        busId: targetBus.id,
        tripId: trip.id,
        routeId: trip.routeId,
        lat,
        lng,
        accuracyMeters: opts.accuracyMeters ?? null,
        speedKmh,
        heading,
        status: trip.status === 'scheduled' ? 'in_progress' : trip.status,
        gpsSource: opts.gpsSource,
        driverState: document.visibilityState === 'hidden' ? 'background' : 'active',
        deviceLabel: isReal ? detectDeviceLabel() : 'Simulated Demo Route',
        recordedAt: opts.recordedAt || new Date().toISOString(),
        resetTrail: opts.resetTrail,
      });

      // 2. Throttled persistence + proximity notifications
      const forceWrite = typeof opts.nextStopIndex === 'number' || Boolean(opts.resetTrail);
      if (!forceWrite && nowMs - lastDbWriteRef.current < 5000) return;
      lastDbWriteRef.current = nowMs;

      const existingKeys = new Set(trip.notifiedKeys || []);
      const tripStudents = students.filter((s) => s.busId === targetBus.id);
      for (const stu of tripStudents) {
        const targetStop = stopMap.get(trip.shift === 'morning' ? stu.pickupStopId : stu.dropStopId);
        if (!targetStop) continue;
        const dist = distanceMeters(lat, lng, targetStop.lat, targetStop.lng);
        const milestone = matchProximityMilestone(dist);
        if (!milestone) continue;
        const dedupeKey = `${trip.id}_${targetStop.id}_${milestone.key}`;
        if (existingKeys.has(dedupeKey)) continue;
        existingKeys.add(dedupeKey);
        const eta = estimateEtaMinutes(dist, speedKmh);
        await createNotification({
          type: milestone.notificationType,
          title: `${targetBus.busNumber} is ${milestone.label}`,
          message:
            milestone.key === 'arrived'
              ? `${targetBus.busNumber} reached ${targetStop.name}.`
              : `${targetBus.busNumber} is ${formatDistance(dist)} from ${targetStop.name} (ETA ${eta} min).`,
          audience: 'parent',
          parentUids: stu.parentUids || [],
          studentId: stu.id,
          busId: targetBus.id,
          tripId: trip.id,
        });
      }

      const updatedKeys = Array.from(existingKeys).slice(-78);

      if (demoMode) {
        await onDemoUpdateBus?.(targetBus.id, {
          lastLat: lat,
          lastLng: lng,
          lastSpeedKmh: speedKmh,
          lastHeading: heading,
          lastGpsAt: new Date().toISOString(),
          activeTripId: trip.id,
          status: 'in_trip',
        });
        await onDemoUpdateTrip?.(trip.id, {
          currentLat: lat,
          currentLng: lng,
          lastSpeedKmh: speedKmh,
          lastHeading: heading,
          currentStopIndex:
            typeof opts.nextStopIndex === 'number' ? opts.nextStopIndex : trip.currentStopIndex ?? 0,
          notifiedKeys: updatedKeys,
          lastGpsAt: new Date().toISOString(),
        });
        return;
      }

      await updateDoc(doc(db, 'buses', targetBus.id), {
        lastLat: lat,
        lastLng: lng,
        lastSpeedKmh: speedKmh,
        lastHeading: heading,
        lastGpsAt: serverTimestamp(),
        activeTripId: trip.id,
        status: 'in_trip',
        updatedAt: serverTimestamp(),
      });

      await updateDoc(doc(db, 'trips', trip.id), {
        currentLat: lat,
        currentLng: lng,
        lastSpeedKmh: speedKmh,
        lastHeading: heading,
        currentStopIndex:
          typeof opts.nextStopIndex === 'number' ? opts.nextStopIndex : trip.currentStopIndex ?? 0,
        notifiedKeys: updatedKeys,
        lastGpsAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await setDoc(doc(db, 'gps_locations', `gps_${Date.now()}`), {
        schoolId: DEFAULT_SCHOOL_ID,
        tripId: trip.id,
        busId: targetBus.id,
        driverUid: userUid,
        lat,
        lng,
        speedKmh,
        heading,
        accuracyMeters: opts.accuracyMeters ?? null,
        gpsSource: opts.gpsSource,
        createdAt: serverTimestamp(),
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [demoMode, students, createNotification, sendGpsUpdate, onDemoUpdateBus, onDemoUpdateTrip, userUid]
  );

  const stopSimulatorIfRunning = useCallback(() => {
    if (simTimerRef.current !== null) {
      window.clearInterval(simTimerRef.current);
      simTimerRef.current = null;
      setSimulating(false);
    }
  }, []);

  const stopRealGps = useCallback(
    async (notifyServer = true) => {
      gpsActiveRef.current = false;
      locationProviderRef.current?.stopWatching();
      await releaseWakeLock();
      setGpsStatus('stopped');
      setWentBackgroundAt(null);
      if (notifyServer && demoMode && busRef.current) {
        await reportDriverState?.(busRef.current.id, 'stopped', {
          tripId: activeTripRef.current?.id,
          gpsSource: 'device_gps',
          status: activeTripRef.current?.status || 'in_progress',
        });
      }
      setStatusMessage('Real Mobile GPS tracking paused.');
    },
    [demoMode, releaseWakeLock, reportDriverState]
  );

  const startRealGps = useCallback(() => {
    stopSimulatorIfRunning();
    setGpsErrorMsg('');
    setGpsStatus('requesting');
    firstRealFixRef.current = true;
    gpsActiveRef.current = true;
    setWentBackgroundAt(null);
    setStatusMessage('Mobile location permission maangi ja rahi hai...');

    void acquireWakeLock();

    locationProviderRef.current?.startWatching({
      onFix: (fix) => {
        setPermissionState('granted');
        setGpsErrorMsg('');
        setLastRealFix(fix);
        setFixCount((c) => c + 1);
        setGpsStatus(document.visibilityState === 'hidden' ? 'background_paused' : 'active');
        setStatusMessage(
          `REAL MOBILE GPS LIVE — Lat ${fix.lat.toFixed(6)}, Lng ${fix.lng.toFixed(6)} (±${fix.accuracyMeters ?? '?'} m). Server par real-time me share ho raha hai.`
        );
        const isFirst = firstRealFixRef.current;
        firstRealFixRef.current = false;
        void dispatchGpsPosition(fix.lat, fix.lng, fix.speedKmh, fix.heading, {
          gpsSource: 'device_gps',
          accuracyMeters: fix.accuracyMeters,
          recordedAt: fix.recordedAt,
          resetTrail: isFirst,
        });
      },
      onError: (err) => {
        gpsActiveRef.current = false;
        void releaseWakeLock();
        setGpsErrorMsg(err.message);
        if (err.code === 'permission_denied') {
          setPermissionState('denied');
          setGpsStatus('permission_denied');
          if (demoMode && busRef.current) {
            void reportDriverState?.(busRef.current.id, 'permission_denied', {
              tripId: activeTripRef.current?.id,
              gpsSource: 'device_gps',
            });
          }
        } else if (err.code === 'position_unavailable') {
          setGpsStatus('position_unavailable');
          if (demoMode && busRef.current) {
            void reportDriverState?.(busRef.current.id, 'gps_off', {
              tripId: activeTripRef.current?.id,
              gpsSource: 'device_gps',
            });
          }
        } else if (err.code === 'timeout') {
          setGpsStatus('timeout');
        } else if (err.code === 'insecure_context') {
          setGpsStatus('insecure_context');
        } else {
          setGpsStatus('unsupported');
        }
        setStatusMessage(err.message);
      },
    });
  }, [acquireWakeLock, demoMode, dispatchGpsPosition, releaseWakeLock, reportDriverState, stopSimulatorIfRunning]);

  const handleStartTrip = async (alsoStartRealGps: boolean) => {
    if (!activeTrip || !bus) return;
    setBusy(true);
    setStatusMessage('');
    try {
      if (demoMode) {
        await onDemoUpdateTrip?.(activeTrip.id, {
          status: 'in_progress',
          startedAt: new Date().toISOString(),
          currentStopIndex: 0,
        });
        await onDemoUpdateBus?.(bus.id, {
          status: 'in_trip',
          activeTripId: activeTrip.id,
        });
      } else {
        await updateDoc(doc(db, 'trips', activeTrip.id), {
          status: 'in_progress',
          startedAt: serverTimestamp(),
          currentStopIndex: 0,
          updatedAt: serverTimestamp(),
        });
        await updateDoc(doc(db, 'buses', bus.id), {
          status: 'in_trip',
          activeTripId: activeTrip.id,
          updatedAt: serverTimestamp(),
        });
      }

      broadcastEvent({
        type: 'trip:status',
        busId: bus.id,
        tripId: activeTrip.id,
        title: `${bus.busNumber} trip started`,
        message: `${route?.name || 'Route'} is now live.`,
      });

      if (alsoStartRealGps) {
        startRealGps();
      } else {
        setStatusMessage('Trip started. Tap "Start Real Mobile GPS" to broadcast your real phone location.');
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Could not start trip.');
    } finally {
      setBusy(false);
    }
  };

  const handleEndTrip = async () => {
    if (!activeTrip || !bus) return;
    setBusy(true);
    stopSimulatorIfRunning();
    gpsActiveRef.current = false;
    locationProviderRef.current?.stopWatching();
    await releaseWakeLock();
    setGpsStatus('stopped');

    try {
      if (demoMode) {
        await onDemoUpdateTrip?.(activeTrip.id, {
          status: 'completed',
          endedAt: new Date().toISOString(),
        });
        await onDemoUpdateBus?.(bus.id, {
          status: 'active',
          lastSpeedKmh: 0,
        });
        await reportDriverState?.(bus.id, 'stopped', {
          status: 'completed',
          tripId: activeTrip.id,
          gpsSource: lastRealFix ? 'device_gps' : 'simulated',
        });
      } else {
        await updateDoc(doc(db, 'trips', activeTrip.id), {
          status: 'completed',
          endedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await updateDoc(doc(db, 'buses', bus.id), {
          status: 'active',
          lastSpeedKmh: 0,
          updatedAt: serverTimestamp(),
        });
      }
      broadcastEvent({
        type: 'trip:status',
        busId: bus.id,
        tripId: activeTrip.id,
        title: `${bus.busNumber} trip completed`,
        message: 'Driver ended the route run.',
      });
      setStatusMessage('Trip completed and live GPS sharing stopped.');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Could not end trip.');
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceToStop = async (targetIdx: number) => {
    const target = orderedStops[targetIdx];
    if (!target || !activeTrip || !bus) return;
    if (gpsActiveRef.current) {
      await stopRealGps(false);
    }
    setBusy(true);
    try {
      const hdg =
        typeof currentLat === 'number' && typeof currentLng === 'number'
          ? bearingDegrees(currentLat, currentLng, target.lat, target.lng)
          : 0;
      setGpsStatus('simulated');
      await dispatchGpsPosition(target.lat, target.lng, 24, hdg, {
        gpsSource: 'simulated',
        nextStopIndex: targetIdx,
      });
      setStatusMessage(
        `SIMULATED GPS (TEST DATA) — Sent stop location "${target.name}". This is NOT real mobile GPS.`
      );
    } finally {
      setBusy(false);
    }
  };

  const toggleDemoSimulation = async () => {
    if (simulating && simTimerRef.current !== null) {
      stopSimulatorIfRunning();
      setGpsStatus('idle');
      setStatusMessage('Simulated GPS paused.');
      return;
    }
    if (!activeTrip || !bus || orderedStops.length === 0) return;
    if (gpsActiveRef.current) {
      await stopRealGps(false);
    }
    let idx = stopIdx;
    setSimulating(true);
    setGpsStatus('simulated');
    setStatusMessage('SIMULATED · TEST DATA — Auto-moving along sample stops (not real mobile GPS).');
    const step = () => {
      idx = (idx + 1) % orderedStops.length;
      void handleAdvanceToStop(idx);
    };
    step();
    simTimerRef.current = window.setInterval(step, 3000);
  };

  const handleCopyParentLink = async () => {
    if (!bus) return;
    const url = `${window.location.origin}/?demoRole=parent&busId=${encodeURIComponent(bus.id)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 3000);
      setStatusMessage(`Parent Live Link copied! Open it on Phone 2 to track ${bus.busNumber} live.`);
    } catch {
      setStatusMessage(`Open this URL on Phone 2: ${url}`);
    }
  };

  const handleEmergency = async (type: 'sos' | 'breakdown' | 'delay') => {
    if (!activeTrip || !bus) return;
    setBusy(true);
    try {
      const msg =
        type === 'sos'
          ? `EMERGENCY SOS triggered by driver on ${bus.busNumber} (${route?.name || ''}). Immediate assistance requested.`
          : type === 'breakdown'
          ? `Bus ${bus.busNumber} reported a mechanical breakdown near stop #${stopIdx + 1}. Backup bus required.`
          : `Bus ${bus.busNumber} delayed by ~${delayMinutes} min. ${delayReason || 'Heavy traffic on route corridor.'}`;

      await createAlert({
        type,
        severity: type === 'sos' ? 'critical' : type === 'breakdown' ? 'high' : 'medium',
        busId: bus.id,
        tripId: activeTrip.id,
        lat: currentLat,
        lng: currentLng,
        message: msg,
        reportedByRole: 'driver',
        reportedByName: driver?.fullName || userName,
      });

      if (type === 'delay' || type === 'breakdown') {
        const nextStatus = type === 'delay' ? 'delayed' : 'breakdown';
        if (demoMode) {
          await onDemoUpdateTrip?.(activeTrip.id, {
            status: nextStatus,
            ...(type === 'delay'
              ? { delayMinutes: Number(delayMinutes), delayReason: delayReason || 'Traffic congestion (TEST DATA)' }
              : {}),
          });
        } else {
          await updateDoc(doc(db, 'trips', activeTrip.id), {
            status: nextStatus,
            ...(type === 'delay'
              ? { delayMinutes: Number(delayMinutes), delayReason: delayReason || 'Traffic congestion' }
              : {}),
            updatedAt: serverTimestamp(),
          });
        }
      }

      const busStudents = students.filter((s) => s.busId === bus.id);
      const uniqueParentUids = Array.from(new Set(busStudents.flatMap((s) => s.parentUids || [])));
      await createNotification({
        type: type === 'sos' ? 'emergency_sos' : type === 'breakdown' ? 'breakdown' : 'delay',
        title:
          type === 'sos'
            ? `Urgent Alert: ${bus.busNumber}`
            : type === 'breakdown'
            ? `${bus.busNumber} Breakdown`
            : `${bus.busNumber} Delayed`,
        message: msg,
        audience: uniqueParentUids.length ? 'parent' : 'all_parents',
        parentUids: uniqueParentUids.slice(0, 4),
        busId: bus.id,
        tripId: activeTrip.id,
      });

      broadcastEvent({
        type: 'alert:emergency',
        busId: bus.id,
        tripId: activeTrip.id,
        severity: type === 'sos' ? 'critical' : 'high',
        title: type === 'sos' ? 'Emergency SOS' : type === 'breakdown' ? 'Bus Breakdown' : 'Route Delay',
        message: msg,
      });

      setStatusMessage(`${type.toUpperCase()} alert dispatched.`);
      setDelayReason('');
    } finally {
      setBusy(false);
    }
  };

  if (!activeTrip || !bus) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <h2 className="font-display text-lg font-semibold text-slate-900">No trip scheduled yet</h2>
        <p className="text-sm text-slate-600 mt-1">
          Ask the transport administrator to schedule a trip or reset demo data.
        </p>
      </div>
    );
  }

  const accInfo = getAccuracyLabel(lastRealFix?.accuracyMeters);
  const statusBadge =
    !isOnline
      ? { label: 'INTERNET OFFLINE', cls: 'bg-red-100 text-red-800 border-red-200' }
      : gpsStatus === 'active'
      ? { label: 'LIVE MOBILE GPS', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' }
      : gpsStatus === 'requesting'
      ? { label: 'REQUESTING GPS PERMISSION', cls: 'bg-blue-100 text-blue-800 border-blue-200' }
      : gpsStatus === 'background_paused'
      ? { label: 'BACKGROUND — GPS MAY PAUSE', cls: 'bg-amber-100 text-amber-900 border-amber-300' }
      : gpsStatus === 'simulated'
      ? { label: 'SIMULATED · TEST DATA', cls: 'bg-amber-100 text-amber-900 border-amber-300' }
      : gpsStatus === 'permission_denied'
      ? { label: 'PERMISSION DENIED', cls: 'bg-red-100 text-red-800 border-red-200' }
      : gpsStatus === 'position_unavailable'
      ? { label: 'PHONE GPS OFF / NO SIGNAL', cls: 'bg-red-100 text-red-800 border-red-200' }
      : gpsStatus === 'timeout'
      ? { label: 'GPS SIGNAL TIMEOUT', cls: 'bg-amber-100 text-amber-900 border-amber-300' }
      : gpsStatus === 'unsupported' || gpsStatus === 'insecure_context'
      ? { label: 'GPS UNAVAILABLE', cls: 'bg-red-100 text-red-800 border-red-200' }
      : { label: 'REAL GPS NOT STARTED', cls: 'bg-slate-100 text-slate-700 border-slate-200' };

  const hasSyncProblem =
    !isOnline || serverSyncState === 'error' || serverSyncState === 'retrying' || queuedCount > 0;

  const transportLabel = !isOnline
    ? 'Offline (Queued)'
    : serverSyncState === 'error'
    ? `Sync Error${lastHttpStatus ? ` (HTTP ${lastHttpStatus})` : ''}`
    : serverSyncState === 'retrying'
    ? `Retrying Sync (#${retryCount || 1})`
    : serverSyncState === 'syncing'
    ? 'Syncing to Server...'
    : transportMode === 'websocket' && serverSyncState === 'connected'
    ? 'Server Connected (WS)'
    : transportMode === 'sse' && serverSyncState === 'connected'
    ? 'Server Connected (SSE)'
    : transportMode === 'polling' && serverSyncState === 'connected'
    ? 'Server Connected (HTTP)'
    : 'Connecting to Server...';

  return (
    <div className="space-y-5">
      {/* Top Assignment & Trip Control Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-600">Driver Console</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono font-bold text-[#1E3A8A]">
              {bus.busNumber} ({bus.registrationNo})
            </span>
            <span className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${statusBadge.cls}`}>
              {statusBadge.label}
            </span>
          </div>
          <h2 className="font-display text-xl font-bold text-slate-900 mt-1">
            {route?.name || 'Assigned Route'}
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {driver?.fullName || userName} · {activeTrip.shift.toUpperCase()} Trip · Map Signal:{' '}
            <span className={freshness === 'live' ? 'text-emerald-700 font-semibold' : 'text-slate-600 font-semibold'}>
              {freshness.toUpperCase()}
            </span>{' '}
            ({formatRelativeTime(livePkt?.updatedAt ?? bus.lastGpsAt)})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedTripId}
            onChange={(e) => setSelectedTripId(e.target.value)}
            className="px-3 py-2 text-xs font-medium border border-slate-200 rounded-lg bg-white text-slate-800 min-h-[44px]"
          >
            {trips.map((t) => {
              const b = buses.find((x) => x.id === t.busId);
              return (
                <option key={t.id} value={t.id}>
                  {b?.busNumber || t.busId} · {t.shift} ({t.status})
                </option>
              );
            })}
          </select>

          {activeTrip.status === 'scheduled' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleStartTrip(true)}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-40 cursor-pointer min-h-[44px]"
            >
              <Play className="w-4 h-4" />
              Start Trip &amp; Real GPS
            </button>
          )}

          {activeTrip.status !== 'scheduled' && activeTrip.status !== 'completed' && (
            <>
              <button
                type="button"
                onClick={() => (isRealGpsRunning ? void stopRealGps(true) : startRealGps())}
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg cursor-pointer min-h-[44px] ${
                  isRealGpsRunning
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-emerald-700 text-white hover:bg-emerald-800'
                }`}
              >
                <LocateFixed className={`w-4 h-4 ${isRealGpsRunning ? 'animate-pulse' : ''}`} />
                {isRealGpsRunning ? 'Stop Real Mobile GPS' : 'Start Real Mobile GPS'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleEndTrip}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer min-h-[44px]"
              >
                <Square className="w-3.5 h-3.5" />
                End Trip
              </button>
            </>
          )}
        </div>
      </div>

      {/* Real Mobile GPS Telemetry & Two-Phone Live Test Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Radio className={`w-4 h-4 ${gpsStatus === 'active' ? 'text-emerald-600 animate-pulse' : 'text-slate-500'}`} />
              <h3 className="text-sm font-bold text-slate-900">
                Real Mobile GPS Live Broadcast (2-Phone Test Ready)
              </h3>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Is phone se asli GPS coordinates (<code className="font-mono text-[11px]">watchPosition</code>) backend server ke through seedhe Parent Dashboard (Phone 2) par bheje jate hain.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                !hasSyncProblem && serverSyncState === 'connected'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : hasSyncProblem
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
              }`}
            >
              {!hasSyncProblem && serverSyncState === 'connected' ? (
                <Wifi className="w-3.5 h-3.5" />
              ) : (
                <WifiOff className="w-3.5 h-3.5" />
              )}
              {transportLabel}
            </span>
            {wakeLockActive && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 text-[11px] font-semibold">
                <Sun className="w-3.5 h-3.5" />
                Screen Awake ON
              </span>
            )}
            {demoMode && (
              <button
                type="button"
                onClick={handleCopyParentLink}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#1D4ED8]/30 bg-blue-50 text-[#1D4ED8] text-xs font-semibold hover:bg-blue-100 cursor-pointer"
              >
                {copiedLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedLink ? 'Parent Link Copied!' : 'Copy Parent Live Link'}
              </button>
            )}
          </div>
        </div>

        {/* Live Telemetry Readout Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="text-[11px] text-slate-500">Latitude</div>
            <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
              {lastRealFix ? lastRealFix.lat.toFixed(6) : '—'}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="text-[11px] text-slate-500">Longitude</div>
            <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
              {lastRealFix ? lastRealFix.lng.toFixed(6) : '—'}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="text-[11px] text-slate-500">GPS Accuracy</div>
            <div
              className={`mt-0.5 font-mono font-semibold tabular-nums ${
                accInfo.tone === 'emerald'
                  ? 'text-emerald-700'
                  : accInfo.tone === 'amber'
                  ? 'text-amber-700'
                  : accInfo.tone === 'red'
                  ? 'text-red-700'
                  : 'text-slate-700'
              }`}
            >
              {lastRealFix ? accInfo.label : '—'}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="text-[11px] text-slate-500">Speed</div>
            <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
              {lastRealFix ? `${lastRealFix.speedKmh} km/h` : '—'}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="text-[11px] text-slate-500">Last Device Fix</div>
            <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
              {lastRealFix ? formatTimeClock(lastRealFix.recordedAt) : '—'}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
              {fixCount > 0 ? `${fixCount} updates sent` : `Perm: ${permissionState}`}
            </div>
          </div>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
            <div className="text-[11px] text-slate-500">Confirmed Server Sync</div>
            <div
              className={`mt-0.5 font-mono font-semibold tabular-nums ${
                hasSyncProblem
                  ? 'text-red-700'
                  : lastConfirmedPostAt
                  ? 'text-emerald-700'
                  : 'text-slate-700'
              }`}
            >
              {lastConfirmedPostAt
                ? formatRelativeTime(lastConfirmedPostAt)
                : formatRelativeTime(lastServerSyncAt)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              {queuedCount > 0 || hasPendingFix
                ? `${queuedCount || 1} fix queued locally`
                : lastConfirmedPostAt
                ? `Synced · ${bus.busNumber}`
                : `Not synced yet · ${bus.busNumber}`}
            </div>
          </div>
        </div>

        {/* Honest Error / Offline / Background Alerts */}
        {hasSyncProblem && (
          <div className="flex flex-wrap items-start justify-between gap-3 bg-red-50 border border-red-200 text-red-900 rounded-lg px-3.5 py-2.5 text-xs">
            <div className="flex items-start gap-2.5">
              <WifiOff className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
              <div>
                <span className="font-bold">Server Sync Issue: </span>
                {lastSendError ||
                  'Internet band hai ya server unreachable hai. Latest GPS fix locally queue ho gaya hai aur connection wapas aate hi sync ho jayega.'}
                {queuedCount > 0 && (
                  <div className="text-red-800 mt-0.5 font-medium">
                    {queuedCount} GPS update{queuedCount === 1 ? '' : 's'} locally queued · Parent phone par tab tak naya marker nahi dikhega jab tak Server Sync सफल न हो।
                  </div>
                )}
              </div>
            </div>
            {onRetrySync && (
              <button
                type="button"
                onClick={() => void onRetrySync()}
                className="px-3 py-1.5 bg-red-700 text-white rounded-md font-semibold hover:bg-red-800 cursor-pointer whitespace-nowrap shrink-0"
              >
                Retry Sync Now
              </button>
            )}
          </div>
        )}

        {gpsErrorMsg && (
          <div className="flex items-start justify-between gap-3 bg-red-50 border border-red-200 text-red-900 rounded-lg px-3.5 py-2.5 text-xs">
            <div className="flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
              <div>
                <span className="font-bold">Real GPS Error: </span>
                {gpsErrorMsg}
                <div className="text-red-700 mt-0.5">
                  Fake / simulated GPS ko automatic start nahi kiya gaya hai.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={startRealGps}
              className="px-3 py-1.5 bg-red-700 text-white rounded-md font-semibold hover:bg-red-800 cursor-pointer whitespace-nowrap shrink-0"
            >
              Retry GPS
            </button>
          </div>
        )}

        {(gpsStatus === 'background_paused' || wentBackgroundAt) && (
          <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-300 text-amber-950 rounded-lg px-3.5 py-2.5 text-xs">
            <Smartphone className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <div>
              <span className="font-bold">Screen Lock / Background Notice: </span>
              Mobile screen lock hone ya browser background me jane par browser GPS ruk sakta hai. Continuous live tracking ke liye test ke dauran screen on rakhein. Future native Android app me <code className="font-mono text-[11px]">ForegroundService</code> se background tracking ready hai (<code className="font-mono text-[11px]">LocationProvider</code> interface).
            </div>
          </div>
        )}

        {statusMessage && (
          <div className="bg-slate-900 text-white text-xs rounded-lg px-3.5 py-2.5">
            {statusMessage}
          </div>
        )}

        {demoMode && (
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
            <div className="flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>
                Web browser tracking active-tab mode me chalta hai. Locked-screen tracking ke liye baad me native Android app (Kotlin/Flutter ForegroundService) plug-in ho sakta hai.
              </span>
            </div>
            {activeTrip.status !== 'completed' && (
              <button
                type="button"
                onClick={() => void toggleDemoSimulation()}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                  simulating
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100'
                }`}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                {simulating ? 'Stop Simulated Route (TEST DATA)' : 'Simulate Route (TEST DATA Only)'}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Live Map */}
        <div className="lg:col-span-7">
          <LiveBusMap
            buses={[bus]}
            livePackets={livePackets}
            routes={route ? [route] : []}
            stops={orderedStops}
            selectedBusId={bus.id}
            highlightStopId={orderedStops[stopIdx]?.id}
            schoolName={schoolName}
            followSelectedBus={gpsStatus === 'active'}
            activeProvider={settings?.activeProvider}
            routingProvider={settings?.routingProvider}
            autoFallbackToOsm={settings?.autoFallbackToOsm}
            osmTileUrl={settings?.osmTileUrl}
            osmAttribution={settings?.osmAttribution}
            osrmBaseUrl={settings?.osrmBaseUrl}
            staleThresholdSec={settings?.staleThresholdSec}
            heightClass="h-[420px]"
          />
        </div>

        {/* Upcoming Stops & Safety Controls */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Sample Route Stops (Optional TEST DATA)</h3>
              <span className="text-[11px] font-semibold text-amber-700">Simulated only</span>
            </div>
            <div className="mt-4 divide-y divide-slate-100">
              {orderedStops.map((stop, idx) => {
                const isCurrent = idx === stopIdx;
                const isPassed = idx < stopIdx;
                return (
                  <div key={stop.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono font-semibold text-slate-500">{idx + 1}.</span>
                        <span
                          className={`text-sm font-medium truncate ${
                            isCurrent ? 'text-amber-700 font-semibold' : isPassed ? 'text-slate-400' : 'text-slate-900'
                          }`}
                        >
                          {stop.name}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 ml-5 mt-0.5 tabular-nums">
                        {stop.code} · {activeTrip.shift === 'morning' ? stop.scheduledMorningTime : stop.scheduledAfternoonTime}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busy || activeTrip.status === 'completed' || activeTrip.status === 'scheduled'}
                      onClick={() => handleAdvanceToStop(idx)}
                      className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 min-h-[36px] disabled:opacity-40 ${
                        isCurrent
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Navigation className="w-3 h-3" />
                      Test Stop
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              Safety rule: Driver app intentionally omits QR scanning to keep full attention on the road.
            </p>
          </div>

          {/* Emergency SOS & Delay Report */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Safety &amp; Incident Reporting</h3>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleEmergency('sos')}
                className="inline-flex items-center justify-center gap-2 px-4 py-3 text-xs font-semibold bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-40 cursor-pointer min-h-[48px]"
              >
                <AlertOctagon className="w-4 h-4" />
                Emergency SOS
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleEmergency('breakdown')}
                className="inline-flex items-center justify-center gap-2 px-4 py-3 text-xs font-semibold bg-amber-600 text-white rounded-lg hover:bg-amber-700 disabled:opacity-40 cursor-pointer min-h-[48px]"
              >
                <Wrench className="w-4 h-4" />
                Bus Breakdown
              </button>
            </div>

            <div className="pt-3 border-t border-slate-100 space-y-2">
              <label className="block text-xs font-medium text-slate-700">Report route delay</label>
              <div className="flex gap-2">
                <select
                  value={delayMinutes}
                  onChange={(e) => setDelayMinutes(e.target.value)}
                  className="px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white min-h-[40px]"
                >
                  <option value="10">10 min</option>
                  <option value="15">15 min</option>
                  <option value="20">20 min</option>
                  <option value="30">30 min</option>
                </select>
                <input
                  type="text"
                  value={delayReason}
                  onChange={(e) => setDelayReason(e.target.value)}
                  placeholder="Reason (e.g., traffic, signal)"
                  className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleEmergency('delay')}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-slate-900 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer shrink-0 min-h-[40px]"
                >
                  <Clock className="w-3.5 h-3.5" />
                  Send
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
