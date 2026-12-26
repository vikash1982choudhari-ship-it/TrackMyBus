import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  RefreshCw,
  ShieldCheck,
  UserX,
  Wifi,
  XCircle,
} from 'lucide-react';
import { QrScannerPanel } from './QrScannerPanel.tsx';
import { LiveBusMap } from './LiveBusMap.tsx';
import { SchoolBusMapMarker } from './map/SchoolBusMapMarker.tsx';
import { formatRelativeTime, getGpsFreshness } from '../lib/geo.ts';
import {
  claimQrIdempotencyKey,
  fetchEarlyLeaveRequests,
} from '../lib/authClient.ts';
import {
  enqueueOfflineQr,
  getOfflineQrQueue,
  isIdempotencyKeySyncedLocally,
  makeQrIdempotencyKey,
  markIdempotencyKeySyncedLocally,
  removeOfflineQr,
  saveRouteSnapshot,
} from '../lib/offlineDb.ts';
import type { ScanValidationResult } from '../hooks/useSchoolData.ts';
import type {
  AppSetting,
  AttendanceEvent,
  AttendanceStage,
  Bus,
  EarlyLeaveRequest,
  LiveGpsPacket,
  OfflineAttendanceQueueItem,
  QrToken,
  Route,
  ScanSource,
  Stop,
  Student,
  Trip,
} from '../types/models.ts';

const OFFLINE_QUEUE_KEY = 'saferide_offline_qr_queue_v1';

interface ConductorPortalProps {
  mode: 'conductor' | 'school_staff';
  staffName: string;
  schoolName?: string;
  buses: Bus[];
  routes: Route[];
  stops: Stop[];
  trips: Trip[];
  students: Student[];
  qrTokens: QrToken[];
  attendance: AttendanceEvent[];
  livePackets?: Record<string, LiveGpsPacket>;
  settings?: AppSetting | null;
  verifyAndRecordQrScan: (params: {
    tokenCode: string;
    stage: AttendanceStage;
    tripId: string;
    busId: string;
    stopId: string;
    source: ScanSource;
    scannedByRole: 'conductor' | 'school_staff' | 'admin';
    scannedByName: string;
    note?: string;
  }) => Promise<ScanValidationResult>;
  createAlert: (p: { type: any; severity: any; message: string; busId?: string; tripId?: string; studentId?: string; reportedByRole?: string; reportedByName?: string }) => Promise<void>;
  broadcastEvent: (evt: { type: 'attendance:event' | 'alert:emergency'; busId?: string; tripId?: string; title?: string; message?: string }) => void;
}

export function ConductorPortal({
  mode,
  staffName,
  schoolName,
  buses,
  routes,
  stops,
  trips,
  students,
  qrTokens,
  attendance,
  livePackets = {},
  settings = null,
  verifyAndRecordQrScan,
  createAlert,
  broadcastEvent,
}: ConductorPortalProps) {
  const [selectedTripId, setSelectedTripId] = useState(trips[0]?.id || '');
  const [stage, setStage] = useState<AttendanceStage>(
    mode === 'school_staff' ? 'school_arrival' : 'morning_boarding'
  );
  const [selectedStopId, setSelectedStopId] = useState('');
  const [offlineMode, setOfflineMode] = useState(false);
  const [queue, setQueue] = useState<OfflineAttendanceQueueItem[]>(() => {
    try {
      const saved = localStorage.getItem(OFFLINE_QUEUE_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [lastResult, setLastResult] = useState<ScanValidationResult | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [mapSelectedBusId, setMapSelectedBusId] = useState<string | null>(null);
  const [earlyLeaves, setEarlyLeaves] = useState<EarlyLeaveRequest[]>([]);
  const [cachedRouteSavedAt, setCachedRouteSavedAt] = useState<string | null>(null);

  useEffect(() => {
    setStage(mode === 'school_staff' ? 'school_arrival' : 'morning_boarding');
  }, [mode]);

  useEffect(() => {
    if (!selectedTripId && trips.length > 0) setSelectedTripId(trips[0].id);
  }, [trips, selectedTripId]);

  const activeTrip = trips.find((t) => t.id === selectedTripId) || trips[0];
  const bus = buses.find((b) => b.id === activeTrip?.busId);
  const route = routes.find((r) => r.id === activeTrip?.routeId);
  const stopMap = new Map(stops.map((s) => [s.id, s]));
  const orderedStops = (route?.stopIds || []).map((id) => stopMap.get(id)).filter((s): s is Stop => Boolean(s));

  useEffect(() => {
    if (mode === 'school_staff') {
      const campus = stops.find((s) => s.code.startsWith('CMP')) || orderedStops[orderedStops.length - 1];
      if (campus) setSelectedStopId(campus.id);
    } else if (!selectedStopId && orderedStops[0]) {
      setSelectedStopId(orderedStops[0].id);
    }
  }, [mode, stops, orderedStops, selectedStopId]);

  useEffect(() => {
    try {
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
    } catch {
      // ignore storage quota
    }
  }, [queue]);

  // Hydrate offline QR queue from IndexedDB on mount
  useEffect(() => {
    void getOfflineQrQueue()
      .then((idbRows) => {
        if (idbRows.length === 0) return;
        setQueue((prev) => {
          const seen = new Set(prev.map((p) => p.idempotencyKey || p.id));
          const merged = [...prev];
          for (const row of idbRows) {
            const k = row.idempotencyKey || row.id;
            if (!seen.has(k)) {
              seen.add(k);
              merged.push(row);
            }
          }
          return merged;
        });
      })
      .catch(() => undefined);
  }, []);

  // Cache active route/stops/students for offline reliability
  useEffect(() => {
    if (!activeTrip || stops.length === 0) return;
    const now = new Date().toISOString();
    void saveRouteSnapshot({
      key: `trip_${activeTrip.id}`,
      tripId: activeTrip.id,
      updatedAt: now,
      routes,
      stops,
      students: students.map((s) => ({
        id: s.id,
        fullName: s.fullName,
        grade: s.grade,
        section: s.section,
        busId: s.busId,
        pickupStopId: s.pickupStopId,
        dropStopId: s.dropStopId,
      })),
    })
      .then(() => setCachedRouteSavedAt(now))
      .catch(() => undefined);
  }, [activeTrip, routes, stops, students]);

  // Fetch today's approved/handed-over early leaves so conductor does not board early-released students
  useEffect(() => {
    let active = true;
    void fetchEarlyLeaveRequests()
      .then((list) => {
        if (!active) return;
        const today = new Date().toISOString().slice(0, 10);
        setEarlyLeaves(
          list.filter(
            (r) =>
              (r.status === 'approved' || r.status === 'handed_over') &&
              (!r.leaveDate || r.leaveDate === today)
          )
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeTrip?.id]);

  const busStudents = mode === 'school_staff' ? students : students.filter((s) => s.busId === activeTrip?.busId);
  const tokenByStudent = new Map(
    qrTokens.filter((t) => t.status === 'active').map((t) => [t.studentId, t])
  );

  const handleScan = async (tokenCode: string, source: 'qr_camera' | 'manual_token') => {
    if (!activeTrip || !bus) return;
    const stopId = selectedStopId || orderedStops[0]?.id || 'stop_campus';
    const queuedAt = new Date().toISOString();
    const idempotencyKey = makeQrIdempotencyKey({
      tripId: activeTrip.id,
      tokenCode,
      stage,
      stopId,
      queuedAt,
    });

    if (offlineMode || !navigator.onLine) {
      if (await isIdempotencyKeySyncedLocally(idempotencyKey)) {
        setLastResult({
          ok: false,
          status: 'warning_wrong_stop',
          title: 'Duplicate Scan Blocked',
          message: `Token ${tokenCode} is stage ke liye pehle hi sync ho chuka hai.`,
        });
        return;
      }
      const item: OfflineAttendanceQueueItem = {
        id: `off_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        idempotencyKey,
        tokenCode,
        stage,
        stopId,
        tripId: activeTrip.id,
        busId: bus.id,
        queuedAt,
      };
      void enqueueOfflineQr(item).catch(() => undefined);
      setQueue((prev) =>
        prev.some((q) => q.idempotencyKey === idempotencyKey) ? prev : [...prev, item]
      );
      setLastResult({
        ok: true,
        status: 'confirmed',
        title: 'Saved to Offline Sync Queue (IndexedDB)',
        message: `Internet offline hai. Token ${tokenCode} duplicate protection key ke saath save ho gaya hai aur reconnect par auto-sync hoga.`,
      });
      return;
    }

    const res = await verifyAndRecordQrScan({
      tokenCode,
      stage,
      tripId: activeTrip.id,
      busId: bus.id,
      stopId,
      source,
      scannedByRole: mode,
      scannedByName: staffName,
    });
    setLastResult(res);
    if (res.ok) {
      void markIdempotencyKeySyncedLocally(idempotencyKey).catch(() => undefined);
      broadcastEvent({
        type: 'attendance:event',
        busId: bus.id,
        tripId: activeTrip.id,
        title: res.title,
        message: res.message,
      });
    }
  };

  const handleSyncOfflineQueue = async () => {
    if (queue.length === 0) return;
    setSyncing(true);
    setOfflineMode(false);
    let synced = 0;
    let skippedDuplicates = 0;
    const failed: OfflineAttendanceQueueItem[] = [];
    for (const item of queue) {
      const idemKey =
        item.idempotencyKey ||
        makeQrIdempotencyKey({
          tripId: item.tripId,
          tokenCode: item.tokenCode,
          stage: item.stage,
          stopId: item.stopId,
          queuedAt: item.queuedAt,
        });
      try {
        if (await isIdempotencyKeySyncedLocally(idemKey)) {
          skippedDuplicates++;
          void removeOfflineQr(item.id).catch(() => undefined);
          continue;
        }
        const claim = await claimQrIdempotencyKey(idemKey);
        if (claim.duplicate) {
          skippedDuplicates++;
          void markIdempotencyKeySyncedLocally(idemKey).catch(() => undefined);
          void removeOfflineQr(item.id).catch(() => undefined);
          continue;
        }
        const res = await verifyAndRecordQrScan({
          tokenCode: item.tokenCode,
          stage: item.stage,
          tripId: item.tripId,
          busId: item.busId,
          stopId: item.stopId,
          source: 'offline_sync',
          scannedByRole: mode,
          scannedByName: staffName,
          note: `Synced offline scan from ${new Date(item.queuedAt).toLocaleTimeString('en-IN')}`,
        });
        if (res.ok) {
          synced++;
          void markIdempotencyKeySyncedLocally(idemKey).catch(() => undefined);
          void removeOfflineQr(item.id).catch(() => undefined);
        } else {
          failed.push(item);
        }
      } catch {
        failed.push(item);
      }
    }
    setQueue(failed);
    setSyncing(false);
    setLastResult({
      ok: failed.length === 0,
      status: failed.length === 0 ? 'confirmed' : 'warning_wrong_stop',
      title: `Offline Sync Complete (${synced} recorded${skippedDuplicates ? `, ${skippedDuplicates} duplicates skipped` : ''})`,
      message: failed.length
        ? `${failed.length} scans remain queued safely in IndexedDB.`
        : 'All queued scans verified without duplicates and parents notified.',
    });
  };

  // Auto-sync queued scans when internet reconnects
  useEffect(() => {
    const onOnline = () => {
      if (queue.length > 0 && !syncing) {
        void handleSyncOfflineQueue();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue.length, syncing]);

  const handleReportMissing = async (student: Student) => {
    if (!activeTrip || !bus) return;
    await createAlert({
      type: 'missing_student',
      severity: 'critical',
      busId: bus.id,
      tripId: activeTrip.id,
      studentId: student.id,
      message: `MISSING STUDENT REPORT: ${student.fullName} (${student.grade}-${student.section}) did not present for ${stage.replace('_', ' ')} on ${bus.busNumber}.`,
      reportedByRole: mode,
      reportedByName: staffName,
    });
    broadcastEvent({
      type: 'alert:emergency',
      busId: bus.id,
      tripId: activeTrip.id,
      title: 'Missing Student Reported',
      message: `${student.fullName} on ${bus.busNumber}`,
    });
    setLastResult({
      ok: false,
      status: 'warning_wrong_stop',
      title: 'Missing Student Escalated',
      message: `Urgent alert sent to school administration regarding ${student.fullName}.`,
    });
  };

  if (!activeTrip || !bus) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
        <h2 className="font-display text-lg font-semibold text-slate-900">No active trip available</h2>
        <p className="text-sm text-slate-600 mt-1">Create a scheduled trip from the Admin dashboard to begin real QR attendance scanning.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs text-slate-500">
              {mode === 'school_staff' ? 'Authorized Gate Staff Verification' : 'Conductor Attendance Desk'} · {bus.busNumber}
            </div>
            <h2 className="font-display text-xl font-bold text-slate-900 mt-0.5">
              {mode === 'school_staff' ? 'School Gate Arrival Scanning' : 'Student Boarding & Drop Scanning'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOfflineMode((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border cursor-pointer min-h-[40px] ${
                offlineMode ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-white border-slate-200 text-slate-700'
              }`}
            >
              {offlineMode ? <CloudOff className="w-3.5 h-3.5" /> : <Wifi className="w-3.5 h-3.5 text-emerald-700" />}
              {offlineMode ? `Offline Mode (${queue.length})` : 'Online'}
            </button>
            {queue.length > 0 && (
              <button
                type="button"
                disabled={syncing}
                onClick={handleSyncOfflineQueue}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer min-h-[40px]"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                Sync {queue.length}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Trip / Bus</label>
            <select
              value={selectedTripId}
              onChange={(e) => setSelectedTripId(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white min-h-[40px]"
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
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Verification Stage</label>
            <select
              value={stage}
              onChange={(e) => setStage(e.target.value as AttendanceStage)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white min-h-[40px]"
            >
              {mode === 'school_staff' ? (
                <option value="school_arrival">2. School Arrival (Gate Staff Only)</option>
              ) : (
                <>
                  <option value="morning_boarding">1. Morning Boarding</option>
                  <option value="afternoon_boarding">3. Afternoon Return Boarding</option>
                  <option value="student_drop">4. Student Stop Drop-Off</option>
                </>
              )}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Current Stop / Gate</label>
            <select
              value={selectedStopId}
              onChange={(e) => setSelectedStopId(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white min-h-[40px]"
            >
              {stops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </select>
          </div>
        </div>

        {mode === 'school_staff' && (
          <div className="flex items-start gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <span>
              Policy enforced: A bus reaching the school gate does not mark students arrived automatically. Every student must be individually verified by scanning their opaque QR pass.
            </span>
          </div>
        )}
      </div>

      {/* Scan Result Feedback */}
      {lastResult && (
        <div
          className={`rounded-xl border px-4 py-3 flex items-start gap-3 text-xs ${
            lastResult.status === 'confirmed'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : lastResult.status === 'warning_wrong_stop'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {lastResult.status === 'confirmed' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : lastResult.status === 'warning_wrong_stop' ? (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <div>
            <div className="font-semibold">{lastResult.title}</div>
            <div className="mt-0.5">{lastResult.message}</div>
          </div>
        </div>
      )}

      {/* Live Bus Map — scoped to assigned bus for Conductor, all school buses for Gate Staff */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-slate-900">
              {mode === 'school_staff'
                ? `Incoming School Buses Live Map (${buses.length})`
                : `Assigned Bus Live Location · ${bus.busNumber}`}
            </h3>
            <p className="text-xs text-slate-500">
              {schoolName ? `${schoolName} · ` : ''}Live yellow school bus markers from shared GPS backend
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(mode === 'school_staff' ? buses : [bus]).map((b) => {
              const pkt = livePackets[b.id];
              const freshness = getGpsFreshness(
                pkt?.updatedAt ?? b.lastGpsAt,
                settings?.staleThresholdSec || 45
              );
              const isSelected = (mapSelectedBusId ?? bus.id) === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setMapSelectedBusId(b.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[#1D4ED8] bg-blue-50 text-[#1E3A8A]'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <SchoolBusMapMarker
                    busNumber={b.busNumber}
                    freshness={freshness}
                    gpsSource={pkt?.gpsSource}
                    driverState={pkt?.driverState}
                    size="sm"
                    showLabel={false}
                  />
                  <span className="font-bold">{b.busNumber}</span>
                  <span className="text-slate-500">{formatRelativeTime(pkt?.updatedAt ?? b.lastGpsAt)}</span>
                </button>
              );
            })}
          </div>
        </div>
        <LiveBusMap
          buses={mode === 'school_staff' ? buses : [bus]}
          livePackets={
            mode === 'school_staff'
              ? livePackets
              : livePackets[bus.id]
              ? { [bus.id]: livePackets[bus.id] }
              : {}
          }
          routes={mode === 'school_staff' ? routes : route ? [route] : []}
          stops={mode === 'school_staff' ? stops : orderedStops.length ? orderedStops : stops}
          selectedBusId={mode === 'school_staff' ? (mapSelectedBusId ?? bus.id) : bus.id}
          highlightStopId={selectedStopId || undefined}
          schoolName={schoolName}
          activeProvider={settings?.activeProvider}
          routingProvider={settings?.routingProvider}
          autoFallbackToOsm={settings?.autoFallbackToOsm}
          osmTileUrl={settings?.osmTileUrl}
          osmAttribution={settings?.osmAttribution}
          osrmBaseUrl={settings?.osrmBaseUrl}
          staleThresholdSec={settings?.staleThresholdSec}
          heightClass="h-[320px]"
          onSelectBus={setMapSelectedBusId}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5">
          <QrScannerPanel onScanToken={handleScan} label="Scan Opaque Student QR Pass" />
        </div>

        {/* Assigned Students Attendance Checklist */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Student Roster ({busStudents.length})</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Quick verify runs full 6-point QR token validation
                {cachedRouteSavedAt ? ` · Route cached offline (${new Date(cachedRouteSavedAt).toLocaleTimeString('en-IN')})` : ''}
              </p>
            </div>
          </div>

            <div className="divide-y divide-slate-100">
            {busStudents.map((stu) => {
              const eventId = `${activeTrip.id}_${stu.id}_${stage}`;
              const ev = attendance.find((a) => a.id === eventId);
              const token = tokenByStudent.get(stu.id);
              const expectedStop = stopMap.get(stage === 'student_drop' ? stu.dropStopId : stu.pickupStopId);
              const earlyLeave = earlyLeaves.find((el) => el.studentId === stu.id);

              return (
                <div key={stu.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/60">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-slate-900">{stu.fullName}</span>
                      {earlyLeave && (
                        <span className="px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded bg-amber-100 text-amber-900 border border-amber-300">
                          {earlyLeave.status === 'handed_over'
                            ? 'EARLY LEAVE — HANDED OVER (DO NOT BOARD)'
                            : 'EARLY LEAVE APPROVED'}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {stu.grade}-{stu.section} · {expectedStop?.name || 'Stop'} ·{' '}
                      <span className="font-mono">{token?.tokenCode || 'No active QR'}</span>
                      {earlyLeave ? ` · Guardian: ${earlyLeave.guardianName} (${earlyLeave.pickupTime})` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {ev ? (
                      <span className={`text-xs font-semibold ${ev.status === 'warning_wrong_stop' ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {ev.status === 'warning_wrong_stop' ? 'Wrong Stop Warning' : 'Confirmed'}
                      </span>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={!token}
                          onClick={() => token && handleScan(token.tokenCode, 'manual_token')}
                          className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer min-h-[36px]"
                        >
                          Verify QR
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReportMissing(stu)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 cursor-pointer min-h-[36px]"
                          title="Report missing student"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          Missing
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            {busStudents.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-500">
                No students assigned to this bus yet.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
