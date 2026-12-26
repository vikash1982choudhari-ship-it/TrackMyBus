import { useCallback, useEffect, useRef, useState } from 'react';
import { doc, serverTimestamp, updateDoc, setDoc } from 'firebase/firestore';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  Clock,
  LocateFixed,
  Play,
  Radio,
  ShieldAlert,
  Smartphone,
  Square,
  Sun,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { db } from '../lib/firebase.ts';
import { fetchConductorDelegations } from '../lib/authClient.ts';
import {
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
import {
  getNativeLocationServiceStatus,
  requestBatteryOptimizationExemption,
  startNativeForegroundService,
  stopNativeForegroundService,
  type NativeServiceStatus,
} from '../lib/nativeLocationBridge.ts';
import {
  HindiVoiceAnnouncer,
  getStoredVoicePreference,
  isGpsAccuracyGoodForArrival,
  isVoiceAnnouncementSupported,
  matchGeofenceVoiceMilestone,
  saveVoicePreference,
} from '../lib/voiceAnnouncements.ts';
import type { LiveTransportMode, SendGpsPayload, ServerSyncState } from '../hooks/useLiveSocket.ts';
import { LiveBusMap } from './LiveBusMap.tsx';
import type {
  AppSetting,
  AttendanceEvent,
  Bus,
  ConductorDelegation,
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
  schoolId?: string;
  schoolName?: string;
  buses: Bus[];
  routes: Route[];
  stops: Stop[];
  drivers: Driver[];
  trips: Trip[];
  students: Student[];
  attendance?: AttendanceEvent[];
  livePackets: Record<string, LiveGpsPacket>;
  settings: AppSetting | null;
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
  sendGpsUpdate: (pkt: SendGpsPayload) => void;
  reportDriverState?: (
    busId: string,
    driverState: Extract<
      DriverGpsState,
      'stopped' | 'background' | 'permission_denied' | 'gps_off' | 'offline'
    >,
    opts?: { status?: string; tripId?: string }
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
  schoolId,
  schoolName,
  buses,
  routes,
  stops,
  drivers,
  trips,
  students,
  attendance = [],
  livePackets,
  settings,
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
  sendGpsUpdate,
  reportDriverState,
  broadcastEvent,
  createNotification,
  createAlert,
}: DriverPortalProps) {
  const [selectedTripId, setSelectedTripId] = useState<string>(() => trips[0]?.id || '');

  const [gpsStatus, setGpsStatus] = useState<DriverLocalGpsStatus>('idle');
  const [gpsErrorMsg, setGpsErrorMsg] = useState<string>('');
  const [lastRealFix, setLastRealFix] = useState<LocationFix | null>(null);
  const [fixCount, setFixCount] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState('');
  const [permissionState, setPermissionState] = useState<'granted' | 'prompt' | 'denied' | 'unknown'>('unknown');
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wentBackgroundAt, setWentBackgroundAt] = useState<string | null>(null);
  const [delayReason, setDelayReason] = useState('');
  const [delayMinutes, setDelayMinutes] = useState('15');
  const [busy, setBusy] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => getStoredVoicePreference());
  const [endTripModalOpen, setEndTripModalOpen] = useState(false);
  const [busEmptyConfirmed, setBusEmptyConfirmed] = useState(false);
  const [nativeStatus, setNativeStatus] = useState<NativeServiceStatus>({
    pluginAvailable: false,
    active: false,
    ignoringBatteryOptimizations: false,
    queuedCount: 0,
  });
  const [activeDelegation, setActiveDelegation] = useState<ConductorDelegation | null>(null);
  const [, setClockTick] = useState(0);

  const locationProviderRef = useRef<BrowserGeolocationProvider | null>(null);
  const voiceAnnouncerRef = useRef<HindiVoiceAnnouncer | null>(null);
  const voiceEnabledRef = useRef<boolean>(voiceEnabled);
  const lastDbWriteRef = useRef<number>(0);
  const lastRealSendRef = useRef<number>(0);
  const firstRealFixRef = useRef<boolean>(true);
  const gpsActiveRef = useRef<boolean>(false);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const activeTripRef = useRef<Trip | undefined>(undefined);
  const busRef = useRef<Bus | undefined>(undefined);
  const orderedStopsRef = useRef<Stop[]>([]);

  if (!locationProviderRef.current) {
    locationProviderRef.current = new BrowserGeolocationProvider();
  }
  if (!voiceAnnouncerRef.current) {
    voiceAnnouncerRef.current = new HindiVoiceAnnouncer();
  }
  voiceEnabledRef.current = voiceEnabled;

  useEffect(() => {
    const id = window.setInterval(() => setClockTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!selectedTripId && trips.length > 0) {
      setSelectedTripId(trips[0].id);
    }
  }, [trips, selectedTripId]);

  useEffect(() => {
    void locationProviderRef.current?.checkPermission().then(setPermissionState);
    void getNativeLocationServiceStatus().then(setNativeStatus);
    void fetchConductorDelegations()
      .then((rows) => {
        const active = rows.find((r) => r.status === 'active') || null;
        setActiveDelegation(active);
      })
      .catch(() => setActiveDelegation(null));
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
  orderedStopsRef.current = orderedStops;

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

  // Cleanup geolocation watcher, wake lock & speech synthesis on unmount
  useEffect(() => {
    return () => {
      gpsActiveRef.current = false;
      locationProviderRef.current?.stopWatching();
      voiceAnnouncerRef.current?.stop();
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
          if (currentBus) {
            void reportDriverState?.(currentBus.id, 'background', {
              tripId: currentTrip?.id,
            });
          }
        }
      } else {
        if (gpsActiveRef.current) {
          setGpsStatus('active');
          setStatusMessage(
            'App returned to foreground. Live GPS updates have resumed.'
          );
          void acquireWakeLock();
        }
      }
    };

    const onPageHide = () => {
      if (gpsActiveRef.current && busRef.current) {
        void reportDriverState?.(busRef.current.id, 'background', {
          tripId: activeTripRef.current?.id,
        });
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [reportDriverState, acquireWakeLock]);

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

      const nowMs = Date.now();
      if (!opts.resetTrail && nowMs - lastRealSendRef.current < 1200) {
        return;
      }
      lastRealSendRef.current = nowMs;

      const resolvedSchoolId = trip.schoolId || schoolId || 'school_primary';

      // 1. Instant authoritative backend broadcast (HTTP POST + WS/SSE)
      sendGpsUpdate({
        schoolId: resolvedSchoolId,
        busId: targetBus.id,
        tripId: trip.id,
        routeId: trip.routeId,
        lat,
        lng,
        accuracyMeters: opts.accuracyMeters ?? null,
        speedKmh,
        heading,
        status: trip.status === 'scheduled' ? 'in_progress' : trip.status,
        gpsSource: 'device_gps',
        driverState: document.visibilityState === 'hidden' ? 'background' : 'active',
        deviceLabel: detectDeviceLabel(),
        recordedAt: opts.recordedAt || new Date().toISOString(),
        resetTrail: opts.resetTrail,
      });

      // 2. Throttled Firestore persistence + proximity notifications (when cloud DB connected)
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
        }).catch(() => {});
      }

      const updatedKeys = Array.from(existingKeys).slice(-78);

      await updateDoc(doc(db, 'buses', targetBus.id), {
        lastLat: lat,
        lastLng: lng,
        lastSpeedKmh: speedKmh,
        lastHeading: heading,
        lastGpsAt: serverTimestamp(),
        activeTripId: trip.id,
        status: 'in_trip',
        updatedAt: serverTimestamp(),
      }).catch(() => {});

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
      }).catch(() => {});

      await setDoc(doc(db, 'gps_locations', `gps_${Date.now()}`), {
        schoolId: resolvedSchoolId,
        tripId: trip.id,
        busId: targetBus.id,
        driverUid: userUid,
        lat,
        lng,
        speedKmh,
        heading,
        accuracyMeters: opts.accuracyMeters ?? null,
        gpsSource: 'device_gps',
        createdAt: serverTimestamp(),
      }).catch(() => {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schoolId, students, createNotification, sendGpsUpdate, userUid]
  );

  const stopRealGps = useCallback(
    async (notifyServer = true) => {
      gpsActiveRef.current = false;
      locationProviderRef.current?.stopWatching();
      await stopNativeForegroundService();
      setNativeStatus((prev) => ({ ...prev, active: false }));
      await releaseWakeLock();
      setGpsStatus('stopped');
      setWentBackgroundAt(null);
      if (notifyServer && busRef.current) {
        await reportDriverState?.(busRef.current.id, 'stopped', {
          tripId: activeTripRef.current?.id,
          status: activeTripRef.current?.status || 'in_progress',
        });
      }
      setStatusMessage('Live Mobile GPS tracking paused.');
    },
    [releaseWakeLock, reportDriverState]
  );

  const startRealGps = useCallback(() => {
    setGpsErrorMsg('');
    setGpsStatus('requesting');
    firstRealFixRef.current = true;
    gpsActiveRef.current = true;
    setWentBackgroundAt(null);
    setStatusMessage('Requesting device location permission...');

    void acquireWakeLock();
    if (nativeStatus.pluginAvailable && activeTripRef.current && busRef.current) {
      void startNativeForegroundService({
        schoolId: activeTripRef.current.schoolId || schoolId || 'school_primary',
        busId: busRef.current.id,
        tripId: activeTripRef.current.id,
        routeId: activeTripRef.current.routeId,
      }).then((res) => {
        if (res.started) {
          setNativeStatus((prev) => ({ ...prev, active: true }));
        }
      });
    }

    locationProviderRef.current?.startWatching({
      onFix: (fix) => {
        setPermissionState('granted');
        setGpsErrorMsg('');
        setLastRealFix(fix);
        setFixCount((c) => c + 1);
        setGpsStatus(document.visibilityState === 'hidden' ? 'background_paused' : 'active');
        setStatusMessage(
          `LIVE MOBILE GPS — Lat ${fix.lat.toFixed(6)}, Lng ${fix.lng.toFixed(6)} (±${fix.accuracyMeters ?? '?'} m). Syncing in real time.`
        );
        const isFirst = firstRealFixRef.current;
        firstRealFixRef.current = false;

        // Safe automatic geofence stop detection & Hindi voice announcements
        let autoNextStopIdx: number | undefined;
        const currentTripForGeo = activeTripRef.current;
        const stopsForGeo = orderedStopsRef.current;
        if (currentTripForGeo && stopsForGeo.length > 0 && currentTripForGeo.status !== 'completed') {
          const curIdx = Math.max(0, currentTripForGeo.currentStopIndex ?? 0);
          const accuracyOkForArrival = isGpsAccuracyGoodForArrival(fix.accuracyMeters);
          for (let i = curIdx; i < stopsForGeo.length; i += 1) {
            const st = stopsForGeo[i];
            const dist = distanceMeters(fix.lat, fix.lng, st.lat, st.lng);
            const milestone = matchGeofenceVoiceMilestone(dist);
            if (!milestone) continue;
            // Never announce false arrival or advance stop when GPS accuracy is poor (> 45m)
            if (milestone === 'arrived' && !accuracyOkForArrival) {
              continue;
            }
            const spoke = voiceAnnouncerRef.current?.announceStopMilestone({
              tripId: currentTripForGeo.id,
              stopId: st.id,
              stopName: st.name,
              stopNumber: i + 1,
              milestone,
              enabled: voiceEnabledRef.current,
            });
            if (spoke) {
              setStatusMessage(
                milestone === 'arrived'
                  ? `Stop reached (GPS ±${fix.accuracyMeters ?? '?'} m): ${st.name}`
                  : `Approaching ${st.name} (${milestone})`
              );
            }
            if (milestone === 'arrived' && i >= curIdx) {
              autoNextStopIdx = Math.min(i + 1, stopsForGeo.length - 1);
            }
            break;
          }
        }

        void dispatchGpsPosition(fix.lat, fix.lng, fix.speedKmh, fix.heading, {
          gpsSource: 'device_gps',
          accuracyMeters: fix.accuracyMeters,
          recordedAt: fix.recordedAt,
          nextStopIndex: autoNextStopIdx,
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
          if (busRef.current) {
            void reportDriverState?.(busRef.current.id, 'permission_denied', {
              tripId: activeTripRef.current?.id,
            });
          }
        } else if (err.code === 'position_unavailable') {
          setGpsStatus('position_unavailable');
          if (busRef.current) {
            void reportDriverState?.(busRef.current.id, 'gps_off', {
              tripId: activeTripRef.current?.id,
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
  }, [acquireWakeLock, dispatchGpsPosition, releaseWakeLock, reportDriverState]);

  const handleStartTrip = async (alsoStartRealGps: boolean) => {
    if (!activeTrip || !bus) return;
    setBusy(true);
    setStatusMessage('');
    try {
      await updateDoc(doc(db, 'trips', activeTrip.id), {
        status: 'in_progress',
        startedAt: serverTimestamp(),
        currentStopIndex: 0,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
      await updateDoc(doc(db, 'buses', bus.id), {
        status: 'in_trip',
        activeTripId: activeTrip.id,
        updatedAt: serverTimestamp(),
      }).catch(() => {});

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
        setStatusMessage('Trip started. Tap "Start Real Mobile GPS" to broadcast your device location.');
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Could not start trip.');
    } finally {
      setBusy(false);
    }
  };

  // Compute real roster vs trip attendance for End Trip Bus Empty safety check
  const assignedRoster = bus ? students.filter((s) => s.busId === bus.id && s.status !== 'inactive') : [];
  const tripAttendance = activeTrip
    ? attendance.filter((a) => a.tripId === activeTrip.id)
    : [];
  const rosterSafetySummary = (() => {
    const isMorning = activeTrip?.shift !== 'afternoon';
    const boardStage = isMorning ? 'morning_boarding' : 'afternoon_boarding';
    const dropStage = isMorning ? 'school_arrival' : 'student_drop';
    const boardedIds = new Set(tripAttendance.filter((a) => a.stage === boardStage && a.status !== 'missing').map((a) => a.studentId));
    const droppedIds = new Set(tripAttendance.filter((a) => a.stage === dropStage && a.status !== 'missing').map((a) => a.studentId));
    const unresolvedStudents = assignedRoster.filter((s) => boardedIds.has(s.id) && !droppedIds.has(s.id));
    return {
      totalAssigned: assignedRoster.length,
      boardedCount: boardedIds.size,
      droppedCount: droppedIds.size,
      unresolvedStudents,
    };
  })();

  const handleToggleVoice = () => {
    const next = !voiceEnabled;
    setVoiceEnabled(next);
    saveVoicePreference(next);
    if (!next) {
      voiceAnnouncerRef.current?.stop();
    } else if (isVoiceAnnouncementSupported()) {
      voiceAnnouncerRef.current?.speakText('हिंदी वॉइस अलर्ट चालू हो गया है।');
    }
  };

  const handleOpenEndTripModal = () => {
    setBusEmptyConfirmed(false);
    setEndTripModalOpen(true);
  };

  const handleEndTrip = async () => {
    if (!activeTrip || !bus || !busEmptyConfirmed) return;
    setBusy(true);
    gpsActiveRef.current = false;
    locationProviderRef.current?.stopWatching();
    voiceAnnouncerRef.current?.stop();
    await releaseWakeLock();
    setGpsStatus('stopped');

    const { unresolvedStudents } = rosterSafetySummary;

    try {
      // Never silently mark unresolved students as dropped; alert Principal immediately!
      if (unresolvedStudents.length > 0) {
        const names = unresolvedStudents.map((s) => s.fullName).slice(0, 6).join(', ');
        const extra = unresolvedStudents.length > 6 ? ` (+${unresolvedStudents.length - 6} more)` : '';
        await createAlert({
          type: 'missing_student',
          severity: 'critical',
          busId: bus.id,
          tripId: activeTrip.id,
          lat: currentLat,
          lng: currentLng,
          message: `END TRIP SAFETY ALERT: ${bus.busNumber} ended ${activeTrip.shift} trip with ${unresolvedStudents.length} unresolved boarded student(s): ${names}${extra}. Driver checked "Bus Empty Confirmed" — immediate Principal verification required.`,
          reportedByRole: 'driver',
          reportedByName: driver?.fullName || userName,
        }).catch(() => {});
      }

      await updateDoc(doc(db, 'trips', activeTrip.id), {
        status: 'completed',
        endedAt: serverTimestamp(),
        busEmptyConfirmed: true,
        busEmptyConfirmedAt: serverTimestamp(),
        unresolvedStudentCount: unresolvedStudents.length,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
      await updateDoc(doc(db, 'buses', bus.id), {
        status: 'active',
        lastSpeedKmh: 0,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
      await reportDriverState?.(bus.id, 'stopped', {
        status: 'completed',
        tripId: activeTrip.id,
      });
      broadcastEvent({
        type: 'trip:status',
        busId: bus.id,
        tripId: activeTrip.id,
        title: `${bus.busNumber} trip completed`,
        message:
          unresolvedStudents.length > 0
            ? `Driver confirmed bus empty. ${unresolvedStudents.length} unresolved student alert sent to Principal.`
            : 'Driver confirmed bus empty and ended the route run.',
      });
      voiceAnnouncerRef.current?.clearTrip(activeTrip.id);
      setEndTripModalOpen(false);
      setBusEmptyConfirmed(false);
      setStatusMessage(
        unresolvedStudents.length > 0
          ? `Trip completed. Critical safety alert sent to Principal for ${unresolvedStudents.length} unresolved student(s).`
          : 'Trip completed, bus empty confirmed, and live GPS sharing stopped.'
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Could not end trip.');
    } finally {
      setBusy(false);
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
        await updateDoc(doc(db, 'trips', activeTrip.id), {
          status: nextStatus,
          ...(type === 'delay'
            ? { delayMinutes: Number(delayMinutes), delayReason: delayReason || 'Traffic congestion' }
            : {}),
          updatedAt: serverTimestamp(),
        }).catch(() => {});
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
          Ask your school transport administrator to schedule a real trip for your assigned bus.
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

          <button
            type="button"
            onClick={handleToggleVoice}
            title={voiceEnabled ? 'Disable Hindi voice stop alerts' : 'Enable Hindi voice stop alerts'}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border rounded-lg cursor-pointer min-h-[44px] ${
              voiceEnabled
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
          >
            {voiceEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            <span>{voiceEnabled ? 'हिंदी वॉइस: चालू' : 'हिंदी वॉइस: बंद'}</span>
          </button>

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
                onClick={handleOpenEndTripModal}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer min-h-[44px]"
              >
                <Square className="w-3.5 h-3.5" />
                End Trip
              </button>
            </>
          )}
        </div>
      </div>

      {/* Real Mobile GPS Telemetry */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Radio className={`w-4 h-4 ${gpsStatus === 'active' ? 'text-emerald-600 animate-pulse' : 'text-slate-500'}`} />
              <h3 className="text-sm font-bold text-slate-900">
                Real Mobile GPS Live Broadcast
              </h3>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Live coordinates from your device GPS (<code className="font-mono text-[11px]">watchPosition</code>) stream through the authenticated backend to authorized school roles and parents.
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
                  Location access is required for real-time bus tracking. No simulated location will be sent.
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

        {nativeStatus.pluginAvailable ? (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 text-emerald-950 rounded-lg px-3.5 py-2.5 text-xs">
            <div className="flex items-start gap-2.5">
              <Smartphone className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
              <div>
                <span className="font-bold">Native Android Foreground GPS Ready: </span>
                {nativeStatus.active
                  ? 'Background ForegroundService is running (screen lock & reboot recovery enabled).'
                  : 'Trip start karne par native background GPS service activate hogi.'}
                {nativeStatus.queuedCount > 0 && ` (${nativeStatus.queuedCount} offline fixes buffered)`}
                {nativeStatus.lastSyncAt && (
                  <div className="text-[11px] text-emerald-800 mt-0.5 font-mono">
                    Last native sync: {formatRelativeTime(nativeStatus.lastSyncAt)}
                  </div>
                )}
                {nativeStatus.lastError && (
                  <div className="text-[11px] text-red-700 mt-0.5 font-medium">
                    Native service alert: {nativeStatus.lastError}
                  </div>
                )}
              </div>
            </div>
            {!nativeStatus.ignoringBatteryOptimizations && (
              <button
                type="button"
                onClick={() => {
                  void requestBatteryOptimizationExemption().then(() => {
                    void getNativeLocationServiceStatus().then(setNativeStatus);
                  });
                }}
                className="px-3 py-1.5 bg-emerald-700 text-white rounded-md font-semibold hover:bg-emerald-800 cursor-pointer whitespace-nowrap shrink-0"
              >
                Allow Unrestricted Battery
              </button>
            )}
          </div>
        ) : (
          (gpsStatus === 'background_paused' || wentBackgroundAt) && (
            <div className="flex items-start gap-2.5 bg-amber-50 border border-amber-300 text-amber-950 rounded-lg px-3.5 py-2.5 text-xs">
              <Smartphone className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <div>
                <span className="font-bold">Foreground-Only Browser GPS Notice: </span>
                Browser mode me screen lock hone ya tab background me jane par GPS ruk sakta hai. Continuous live tracking ke liye screen on rakhein. True background tracking sirf native Android APK ke <code className="font-mono text-[11px]">TrackMyBusLocationService</code> me chalta hai.
              </div>
            </div>
          )
        )}

        {statusMessage && (
          <div className="bg-slate-900 text-white text-xs rounded-lg px-3.5 py-2.5">
            {statusMessage}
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
              <h3 className="text-sm font-semibold text-slate-900">Assigned Route Stops</h3>
              <span className="text-[11px] font-medium text-slate-500">{orderedStops.length} stops</span>
            </div>
            <div className="mt-4 divide-y divide-slate-100">
              {orderedStops.length === 0 ? (
                <p className="py-4 text-xs text-slate-500">No stops assigned to this route yet.</p>
              ) : (
                orderedStops.map((stop, idx) => {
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
                      <span className="text-[11px] font-medium text-slate-500 shrink-0">
                        {isPassed ? 'Passed' : isCurrent ? 'Current' : 'Upcoming'}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            <p className="mt-3 text-xs text-slate-500">
              Safety rule: Driver app intentionally omits active driving QR scanning to keep full attention on the road.
            </p>
            {activeDelegation && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                <div className="font-semibold">
                  अस्थायी Conductor QR अनुमति सक्रिय (मान्य: {new Date(activeDelegation.validUntil).toLocaleString('en-IN')})
                </div>
                <div className="mt-0.5 text-amber-800">
                  कारण: {activeDelegation.reason} · अनुमति: {activeDelegation.grantedByName} ({activeDelegation.grantedByRole})।
                  कृपया QR केवल बस सुरक्षित रूप से रुकने पर ही स्कैन करें।
                </div>
              </div>
            )}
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

      {/* End Trip Bus Empty Safety Confirmation Modal */}
      {endTripModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bus-empty-confirm-title"
        >
          <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h3 id="bus-empty-confirm-title" className="font-display text-base font-bold text-slate-900">
                  Trip समाप्त करने से पहले सुरक्षा जाँच (Bus Empty Confirmation)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  {bus.busNumber} · {activeTrip.shift.toUpperCase()} Trip · कृपया आखिरी सीट तक पूरी बस जाँच लें।
                </p>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-center">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="text-lg font-bold text-slate-900 tabular-nums">{rosterSafetySummary.totalAssigned}</div>
                <div className="text-[11px] text-slate-600">Assigned Roster</div>
              </div>
              <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
                <div className="text-lg font-bold text-blue-900 tabular-nums">{rosterSafetySummary.boardedCount}</div>
                <div className="text-[11px] text-blue-800">Boarded</div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                <div className="text-lg font-bold text-emerald-900 tabular-nums">{rosterSafetySummary.droppedCount}</div>
                <div className="text-[11px] text-emerald-800">
                  {activeTrip.shift === 'afternoon' ? 'Dropped' : 'School Arrived'}
                </div>
              </div>
            </div>

            {rosterSafetySummary.unresolvedStudents.length > 0 ? (
              <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold text-red-900">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    {rosterSafetySummary.unresolvedStudents.length} बच्चे अभी अनसुलझे (Unresolved) हैं — इन्हें ऑटो-ड्रॉप नहीं किया जाएगा!
                  </span>
                </div>
                <ul className="max-h-28 overflow-y-auto text-xs text-red-800 list-disc pl-5 space-y-0.5">
                  {rosterSafetySummary.unresolvedStudents.map((s) => (
                    <li key={s.id}>
                      <strong>{s.fullName}</strong> (Class {s.grade}-{s.section})
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] text-red-700">
                  Trip समाप्त करते ही Principal को तुरंत Critical Safety Alert भेजा जाएगा।
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                सभी बोर्ड किए गए बच्चों की drop/arrival स्थिति दर्ज है। अब अंतिम बार बस खाली होने की पुष्टि करें।
              </div>
            )}

            <label className="flex items-start gap-2.5 p-3 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={busEmptyConfirmed}
                onChange={(e) => setBusEmptyConfirmed(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-slate-900 shrink-0"
              />
              <span className="text-xs font-semibold text-slate-900">
                मैंने पूरी बस की जाँच कर ली है — बस खाली है (Bus Empty Confirmed)
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEndTripModalOpen(false);
                  setBusEmptyConfirmed(false);
                }}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer min-h-[42px]"
              >
                रद्द करें (Cancel)
              </button>
              <button
                type="button"
                disabled={busy || !busEmptyConfirmed}
                onClick={() => void handleEndTrip()}
                className={`px-4 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer min-h-[42px] disabled:opacity-40 disabled:cursor-not-allowed ${
                  rosterSafetySummary.unresolvedStudents.length > 0
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-slate-900 hover:bg-slate-800'
                }`}
              >
                {rosterSafetySummary.unresolvedStudents.length > 0
                  ? 'Alert भेजकर Trip समाप्त करें'
                  : 'पुष्टि करें और Trip समाप्त करें'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
