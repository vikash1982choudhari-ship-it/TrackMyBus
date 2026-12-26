import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  LocateFixed,
  MapPin,
  Phone,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { LiveBusMap } from './LiveBusMap.tsx';
import {
  distanceMeters,
  estimateEtaMinutes,
  formatDateTime,
  formatDistance,
  formatRelativeTime,
  getGpsFreshness,
} from '../lib/geo.ts';
import {
  formatTimeClock,
  getAccuracyLabel,
  requestSingleGpsFix,
} from '../lib/locationProvider.ts';
import {
  createStopChangeRequest,
  fetchStopChangeRequests,
} from '../lib/authClient.ts';
import type { LiveTransportMode } from '../hooks/useLiveSocket.ts';
import type {
  AppNotification,
  AppSetting,
  AttendanceEvent,
  Bus,
  Conductor,
  Driver,
  LiveGpsPacket,
  Route,
  School,
  Stop,
  StopChangeRequest,
  Student,
} from '../types/models.ts';

const CAMPUS_IMG = '/src/assets/images/school_campus_gate_1798006088453.jpg';

interface ParentPortalProps {
  school: School | null;
  childrenList: Student[];
  buses: Bus[];
  routes: Route[];
  stops: Stop[];
  drivers: Driver[];
  conductors: Conductor[];
  attendance: AttendanceEvent[];
  notifications: AppNotification[];
  livePackets: Record<string, LiveGpsPacket>;
  settings: AppSetting | null;
  transportMode?: LiveTransportMode;
  isOnline?: boolean;
  lastServerSyncAt?: string | null;
  onRefreshLive?: () => Promise<void>;
}

export function ParentPortal({
  school,
  childrenList,
  buses,
  routes,
  stops,
  drivers,
  conductors,
  attendance,
  notifications,
  livePackets,
  settings,
  transportMode = 'connecting',
  isOnline = true,
  lastServerSyncAt = null,
  onRefreshLive,
}: ParentPortalProps) {
  const [selectedChildId, setSelectedChildId] = useState(() => childrenList[0]?.id || '');
  const [parentPin, setParentPin] = useState<{ lat: number; lng: number } | null>(null);
  const [pinError, setPinError] = useState<string>('');
  const [locatingParent, setLocatingParent] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [stopRequests, setStopRequests] = useState<StopChangeRequest[]>([]);
  const [reqStopId, setReqStopId] = useState('');
  const [reqReason, setReqReason] = useState('');
  const [reqMsg, setReqMsg] = useState('');
  const [reqErr, setReqErr] = useState('');
  const [reqBusy, setReqBusy] = useState(false);
  const [, setClockTick] = useState(0);

  const loadStopRequests = useCallback(async () => {
    try {
      const items = await fetchStopChangeRequests();
      setStopRequests(items);
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void loadStopRequests();
  }, [loadStopRequests]);

  // Live-tick every second so "Last GPS: 2s ago" updates in real time
  useEffect(() => {
    const id = window.setInterval(() => setClockTick((t) => t + 1), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!selectedChildId && childrenList.length > 0) {
      setSelectedChildId(childrenList[0].id);
    }
  }, [childrenList, selectedChildId]);

  if (childrenList.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-xl mx-auto">
        <ShieldCheck className="w-8 h-8 text-emerald-700 mx-auto" />
        <h2 className="mt-3 font-display text-lg font-semibold text-slate-900">
          No linked children found for this account
        </h2>
        <p className="mt-2 text-sm text-slate-600 leading-relaxed">
          For student privacy, parent accounts can only view their own linked children and assigned school bus. Please ask your school transport administrator to link your account.
        </p>
      </div>
    );
  }

  const child = childrenList.find((c) => c.id === selectedChildId) || childrenList[0];
  const bus = buses.find((b) => b.id === child.busId);
  const route = routes.find((r) => r.id === (bus?.routeId || child.routeId));
  const driver = drivers.find((d) => d.id === bus?.driverId);
  const conductor = conductors.find((c) => c.id === bus?.conductorId);
  const stopMap = new Map(stops.map((s) => [s.id, s]));
  const pickupStop = stopMap.get(child.pickupStopId);
  const dropStop = stopMap.get(child.dropStopId);
  const routeStops = (route?.stopIds || [])
    .map((id) => stopMap.get(id))
    .filter((s): s is Stop => Boolean(s));

  const livePkt = bus ? livePackets[bus.id] : undefined;
  const isRealGps = livePkt?.gpsSource === 'device_gps';
  const isDriverBackground = livePkt?.driverState === 'background';
  const isDriverDenied = livePkt?.driverState === 'permission_denied';
  const isDriverGpsOff = livePkt?.driverState === 'gps_off';
  const isDriverStopped = livePkt?.driverState === 'stopped';

  const busLat = livePkt?.lat ?? bus?.lastLat;
  const busLng = livePkt?.lng ?? bus?.lastLng;
  const speed = livePkt?.speedKmh ?? bus?.lastSpeedKmh ?? 0;
  const lastUpdatedTs = livePkt?.updatedAt ?? bus?.lastGpsAt;
  const freshness = getGpsFreshness(lastUpdatedTs, settings?.staleThresholdSec || 45);
  const accInfo = getAccuracyLabel(livePkt?.accuracyMeters);

  // Use parent's own mobile pin if enabled (ideal when testing outside South Delhi!)
  const referenceLat = parentPin?.lat ?? pickupStop?.lat;
  const referenceLng = parentPin?.lng ?? pickupStop?.lng;
  const referenceLabel = parentPin ? 'Your Phone Location' : pickupStop?.name || 'Pickup Stop';

  const distM =
    typeof busLat === 'number' &&
    typeof busLng === 'number' &&
    typeof referenceLat === 'number' &&
    typeof referenceLng === 'number'
      ? distanceMeters(busLat, busLng, referenceLat, referenceLng)
      : null;
  const etaMin = distM !== null ? estimateEtaMinutes(distM, speed) : null;

  const childAttendance = attendance
    .filter((a) => a.studentId === child.id)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const childNotifications = notifications
    .filter((n) => !n.studentId || n.studentId === child.id)
    .slice(0, 12);

  const handleUseMyPhonePin = async () => {
    setPinError('');
    setLocatingParent(true);
    try {
      const fix = await requestSingleGpsFix();
      setParentPin({ lat: fix.lat, lng: fix.lng });
    } catch (err) {
      setPinError(err instanceof Error ? err.message : 'Unable to fetch your location.');
    } finally {
      setLocatingParent(false);
    }
  };

  const handleManualRefresh = async () => {
    if (!onRefreshLive) return;
    setRefreshing(true);
    try {
      await onRefreshLive();
    } finally {
      window.setTimeout(() => setRefreshing(false), 400);
    }
  };

  const transportLabel = !isOnline
    ? 'Offline'
    : transportMode === 'error'
    ? 'Server Reconnecting'
    : transportMode === 'websocket'
    ? 'Real-Time WS'
    : transportMode === 'sse'
    ? 'Live Stream (SSE)'
    : transportMode === 'polling'
    ? 'Server Sync (HTTP)'
    : 'Connecting...';

  const sourceBadge = isRealGps
    ? isDriverBackground
      ? { label: 'REAL GPS · DRIVER IN BACKGROUND', cls: 'bg-amber-100 text-amber-900 border-amber-300' }
      : isDriverStopped
      ? { label: 'REAL GPS · TRIP STOPPED', cls: 'bg-slate-100 text-slate-700 border-slate-300' }
      : freshness === 'live'
      ? { label: 'LIVE REAL MOBILE GPS', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' }
      : { label: `REAL GPS · ${freshness.toUpperCase()}`, cls: 'bg-amber-100 text-amber-900 border-amber-300' }
    : { label: 'WAITING FOR DRIVER GPS', cls: 'bg-slate-100 text-slate-700 border-slate-200' };

  return (
    <div className="space-y-5">
      {/* Honest Data Source & Server Sync Banner */}
      <div
        className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
          isRealGps && freshness === 'live' && !isDriverBackground && transportMode !== 'error'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
            : 'bg-amber-50 border-amber-200 text-amber-900'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-0.5 rounded-full border text-[11px] font-bold ${sourceBadge.cls}`}>
            {sourceBadge.label}
          </span>
          <span>
            {isRealGps
              ? `Live coordinates streaming from backend server (${livePkt?.deviceLabel || 'Driver Mobile'}).`
              : 'Waiting for the assigned driver to start live GPS tracking.'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold ${
              isOnline && transportMode !== 'offline' && transportMode !== 'error' && transportMode !== 'connecting'
                ? 'bg-white border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {isOnline && transportMode !== 'error' ? (
              <Wifi className="w-3.5 h-3.5" />
            ) : (
              <WifiOff className="w-3.5 h-3.5" />
            )}
            {transportLabel}
          </span>
          {onRefreshLive && (
            <button
              type="button"
              onClick={handleManualRefresh}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-slate-200 text-slate-700 font-medium hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              Sync
            </button>
          )}
        </div>
      </div>

      {/* Honest Warnings when driver loses GPS, denies permission, or goes background */}
      {(isDriverBackground || isDriverDenied || isDriverGpsOff || !isOnline) && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 text-xs rounded-xl px-4 py-2.5 flex items-start gap-2">
          <Smartphone className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <div>
            {!isOnline
              ? 'Aapka internet connection band hai. Network aane par live tracking apne aap resume ho jayegi.'
              : isDriverBackground
              ? 'Driver ka mobile background me hai ya screen lock ho gayi hai — browser GPS temporarily ruk sakta hai.'
              : isDriverDenied
              ? 'Driver ke phone par Location Permission denied hai, isliye naya GPS location nahi aa raha.'
              : 'Driver ke phone ka GPS band hai ya signal nahi mil raha.'}
          </div>
        </div>
      )}

      {/* Multi-Child Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
            <span>Private parent view · Tracking {bus?.busNumber || '—'}</span>
          </div>
          <h2 className="font-display text-xl font-bold text-slate-900 mt-1">
            {child.fullName}
          </h2>
          <p className="text-xs text-slate-600">
            {child.grade}-{child.section} · {child.admissionNo} · {bus?.busNumber || 'Bus Unassigned'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {childrenList.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedChildId(c.id)}
                className={`px-3 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 min-h-[38px] ${
                  c.id === child.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {c.fullName.split(' ')[0]} · {c.grade}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Live Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Assigned Bus</div>
          <div className="mt-1 text-xl font-mono font-semibold text-slate-900 tabular-nums">
            {bus?.busNumber || '—'}
          </div>
          <div className="mt-1 text-xs text-slate-600 truncate">
            {livePkt?.deviceLabel || bus?.registrationNo || 'Not assigned'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Last GPS Update</div>
          <div
            className={`mt-1 text-xl font-display font-bold ${
              freshness === 'live' && isRealGps
                ? 'text-emerald-700'
                : freshness === 'live'
                ? 'text-amber-700'
                : freshness === 'stale'
                ? 'text-amber-700'
                : 'text-slate-500'
            }`}
          >
            {freshness === 'live' ? 'Live' : freshness === 'stale' ? 'Stale' : 'Offline'}
          </div>
          <div className="mt-1 text-xs text-slate-600 tabular-nums">
            {formatRelativeTime(lastUpdatedTs)} · {formatTimeClock(livePkt?.recordedAt ?? lastUpdatedTs)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">
            Distance to {parentPin ? 'Your Phone' : 'Stop'}
          </div>
          <div className="mt-1 text-xl font-mono font-semibold text-slate-900 tabular-nums">
            {distM !== null ? formatDistance(distM) : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-600 truncate">{referenceLabel}</div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Estimated Arrival</div>
          <div className="mt-1 text-xl font-mono font-semibold text-slate-900 tabular-nums">
            {etaMin !== null ? (etaMin === 0 ? 'At pin' : `${etaMin} min`) : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-600 tabular-nums">
            Speed {Math.round(speed * 10) / 10} km/h
            {typeof livePkt?.accuracyMeters === 'number' ? ` · ${accInfo.label}` : ''}
          </div>
        </div>
      </div>

      {/* Optional Live Distance/ETA Reference Pin */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="text-slate-700">
          {parentPin ? (
            <span className="text-emerald-800 font-medium">
              Your location ({parentPin.lat.toFixed(5)}, {parentPin.lng.toFixed(5)}) is set as the live distance/ETA pin.
            </span>
          ) : (
            <span>
              Measure live distance and ETA from your current device location to the bus.
            </span>
          )}
          {pinError && <span className="ml-2 text-red-700 font-medium">{pinError}</span>}
        </div>
        <div className="flex items-center gap-2">
          {parentPin && (
            <button
              type="button"
              onClick={() => setParentPin(null)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Use Assigned Stop
            </button>
          )}
          <button
            type="button"
            disabled={locatingParent}
            onClick={handleUseMyPhonePin}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1D4ED8] text-white font-semibold hover:bg-[#1E40AF] disabled:opacity-50 cursor-pointer"
          >
            <LocateFixed className="w-3.5 h-3.5" />
            {locatingParent ? 'Locating...' : parentPin ? 'Update My Pin' : 'Use My Location'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Map + Coordinates + Crew */}
        <div className="lg:col-span-7 space-y-4">
          <LiveBusMap
            buses={bus ? [bus] : []}
            livePackets={bus && livePkt ? { [bus.id]: livePkt } : {}}
            routes={route ? [route] : []}
            stops={routeStops}
            selectedBusId={bus?.id}
            highlightStopId={pickupStop?.id}
            schoolName={school?.name}
            userPin={parentPin ? { ...parentPin, label: 'Parent Phone' } : null}
            followSelectedBus={isRealGps && freshness === 'live'}
            activeProvider={settings?.activeProvider}
            routingProvider={settings?.routingProvider}
            autoFallbackToOsm={settings?.autoFallbackToOsm}
            osmTileUrl={settings?.osmTileUrl}
            osmAttribution={settings?.osmAttribution}
            osrmBaseUrl={settings?.osrmBaseUrl}
            staleThresholdSec={settings?.staleThresholdSec}
            heightClass="h-[400px]"
          />

          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <div className="text-[11px] text-slate-500">Live Coordinates</div>
              <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                {typeof busLat === 'number' && typeof busLng === 'number'
                  ? `${busLat.toFixed(5)}, ${busLng.toFixed(5)}`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">GPS Source</div>
              <div className="font-semibold text-slate-900 mt-0.5">
                {isRealGps ? 'Real Mobile GPS' : 'Awaiting GPS'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Accuracy</div>
              <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                {typeof livePkt?.accuracyMeters === 'number' ? `±${livePkt.accuracyMeters} m` : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500">Server Sync</div>
              <div className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                {formatRelativeTime(lastServerSyncAt ?? livePkt?.serverReceivedAt)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">Driver</div>
              <div className="text-sm font-semibold text-slate-900 mt-1">{driver?.fullName || 'Not assigned'}</div>
              {driver?.phone && (
                <a href={`tel:${driver.phone}`} className="mt-2 inline-flex items-center gap-1.5 text-xs font-mono text-slate-700 hover:text-slate-900">
                  <Phone className="w-3.5 h-3.5" />
                  {driver.phone}
                </a>
              )}
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">Conductor</div>
              <div className="text-sm font-semibold text-slate-900 mt-1">{conductor?.fullName || 'Not assigned'}</div>
              {conductor?.phone && (
                <a href={`tel:${conductor.phone}`} className="mt-2 inline-flex items-center gap-1.5 text-xs font-mono text-slate-700 hover:text-slate-900">
                  <Phone className="w-3.5 h-3.5" />
                  {conductor.phone}
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Alerts + Attendance + School Contact */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-emerald-700" />
              <h3 className="text-sm font-semibold text-slate-900">Attendance &amp; Trip Timeline</h3>
            </div>
            <div className="mt-3 divide-y divide-slate-100">
              {childAttendance.map((ev) => (
                <div key={ev.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 capitalize">{ev.stage.replace('_', ' ')}</span>
                    <span className={ev.status === 'warning_wrong_stop' ? 'text-amber-700 font-medium' : 'text-emerald-700 font-medium'}>
                      {ev.status === 'warning_wrong_stop' ? 'Alternate stop' : 'Confirmed'}
                    </span>
                  </div>
                  <div className="text-slate-500 mt-0.5 tabular-nums">
                    {stopMap.get(ev.stopId)?.name || ev.stopId} · {formatDateTime(ev.createdAt)}
                  </div>
                </div>
              ))}
              {childAttendance.length === 0 && (
                <p className="py-4 text-xs text-slate-500">
                  No QR attendance scans recorded yet for {child.fullName}.
                </p>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-amber-600" />
              <h3 className="text-sm font-semibold text-slate-900">Recent Safety Alerts</h3>
            </div>
            <div className="mt-3 divide-y divide-slate-100">
              {childNotifications.map((n) => (
                <div key={n.id} className="py-2.5 text-xs">
                  <div className="font-medium text-slate-900">{n.title}</div>
                  <div className="text-slate-600 mt-0.5">{n.message}</div>
                  <div className="text-slate-400 mt-0.5 tabular-nums">{formatDateTime(n.createdAt)}</div>
                </div>
              ))}
              {childNotifications.length === 0 && (
                <p className="py-4 text-xs text-slate-500">
                  Proximity alerts (2 km, 1 km, 500 m), boarding confirmations, and delays will appear here.
                </p>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-[#1E3A8A]" />
              <h3 className="text-sm font-semibold text-slate-900">Permanent Bus Stop Request</h3>
            </div>
            <p className="text-[11px] text-slate-600">
              Current permanent stop: <strong>{pickupStop?.name || child.pickupStopId}</strong>. Any requested change requires Principal approval before taking effect.
            </p>
            {reqMsg && <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2">{reqMsg}</div>}
            {reqErr && <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded p-2">{reqErr}</div>}
            <form
              className="space-y-2 text-xs"
              onSubmit={async (e) => {
                e.preventDefault();
                const targetStop = stops.find((s) => s.id === (reqStopId || stops[0]?.id));
                if (!targetStop) return;
                setReqBusy(true);
                setReqErr('');
                setReqMsg('');
                try {
                  await createStopChangeRequest({
                    studentId: child.id,
                    studentName: child.fullName,
                    currentPickupStopId: child.pickupStopId,
                    currentDropStopId: child.dropStopId,
                    requestedPickupStopId: targetStop.id,
                    requestedPickupStopName: targetStop.name,
                    requestedDropStopId: targetStop.id,
                    requestedDropStopName: targetStop.name,
                    reason: reqReason,
                  });
                  setReqReason('');
                  setReqMsg(`Request sent for "${targetStop.name}". Current stop stays active until Principal approves.`);
                  await loadStopRequests();
                } catch (err) {
                  setReqErr(err instanceof Error ? err.message : 'Unable to submit request.');
                } finally {
                  setReqBusy(false);
                }
              }}
            >
              <select
                value={reqStopId || stops[0]?.id || ''}
                onChange={(e) => setReqStopId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white"
              >
                {stops.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name} ({st.code})
                  </option>
                ))}
              </select>
              <input
                required
                placeholder="Reason (e.g., shifted residence)"
                value={reqReason}
                onChange={(e) => setReqReason(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg"
              />
              <button
                type="submit"
                disabled={reqBusy || stops.length === 0}
                className="w-full py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
              >
                Request Permanent Stop Change
              </button>
            </form>
            {stopRequests.filter((r) => r.studentId === child.id).length > 0 && (
              <div className="divide-y divide-slate-100 text-[11px] pt-1">
                {stopRequests
                  .filter((r) => r.studentId === child.id)
                  .slice(0, 4)
                  .map((r) => (
                    <div key={r.id} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate">→ {r.requestedPickupStopName}</span>
                      <span className="font-bold uppercase text-slate-600">{r.status}</span>
                    </div>
                  ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <img
              src={CAMPUS_IMG}
              alt="School campus main entrance gate"
              referrerPolicy="no-referrer"
              className="w-full h-28 object-cover"
            />
            <div className="p-4">
              <div className="text-xs font-semibold text-slate-900">{school?.name || 'School Transport Office'}</div>
              <div className="text-xs text-slate-600 mt-0.5">
                {school?.city || 'New Delhi'}, {school?.state || 'Delhi'} · Drop {dropStop?.scheduledAfternoonTime || '—'}
              </div>
              {school?.phone && (
                <a href={`tel:${school.phone}`} className="mt-2 inline-flex items-center gap-1.5 text-xs font-mono font-medium text-slate-800 hover:underline">
                  <Phone className="w-3.5 h-3.5" />
                  {school.phone}
                </a>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
