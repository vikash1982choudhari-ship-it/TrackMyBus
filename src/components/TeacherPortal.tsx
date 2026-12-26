import { useCallback, useEffect, useState } from 'react';
import { BookOpen, BusFront, CheckCircle2, Clock, ShieldCheck, Users } from 'lucide-react';
import { LiveBusMap } from './LiveBusMap.tsx';
import { SchoolBusMapMarker } from './map/SchoolBusMapMarker.tsx';
import { formatRelativeTime, getGpsFreshness } from '../lib/geo.ts';
import {
  createEarlyLeaveRequest,
  fetchEarlyLeaveRequests,
  reviewEarlyLeaveRequest,
} from '../lib/authClient.ts';
import type {
  AppSetting,
  AttendanceEvent,
  Bus,
  EarlyLeaveRequest,
  LiveGpsPacket,
  Route,
  School,
  Stop,
  Student,
} from '../types/models.ts';

interface TeacherPortalProps {
  school: School | null;
  teacherName: string;
  students: Student[];
  buses: Bus[];
  routes: Route[];
  stops: Stop[];
  attendance: AttendanceEvent[];
  livePackets: Record<string, LiveGpsPacket>;
  settings: AppSetting | null;
}

/**
 * Read-only Teacher Dashboard scoped strictly to the Teacher's school buses
 * and students. Displays the global yellow SchoolBusMapMarker live via the
 * shared GPS backend (WebSocket/SSE/HTTP).
 */
export function TeacherPortal({
  school,
  teacherName,
  students,
  buses,
  routes,
  stops,
  attendance,
  livePackets,
  settings,
}: TeacherPortalProps) {
  const [selectedBusId, setSelectedBusId] = useState<string | null>(buses[0]?.id || null);
  const [earlyLeaves, setEarlyLeaves] = useState<EarlyLeaveRequest[]>([]);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [leaveNotice, setLeaveNotice] = useState('');
  const [leaveError, setLeaveError] = useState('');
  const [leaveForm, setLeaveForm] = useState({
    studentId: students[0]?.id || '',
    guardianName: '',
    guardianRelation: 'Parent',
    guardianPhone: '',
    idVerified: false,
    idVerificationNote: '',
    pickupTime: '12:30',
    reason: '',
    leaveDate: new Date().toISOString().slice(0, 10),
  });

  const loadEarlyLeaves = useCallback(async () => {
    try {
      const items = await fetchEarlyLeaveRequests();
      setEarlyLeaves(items);
    } catch {
      // ignore if offline
    }
  }, []);

  useEffect(() => {
    void loadEarlyLeaves();
  }, [loadEarlyLeaves]);

  const routeById = new Map(routes.map((r) => [r.id, r]));
  const busById = new Map(buses.map((b) => [b.id, b]));
  const stopById = new Map(stops.map((s) => [s.id, s]));

  const liveCount = buses.filter((b) => {
    const pkt = livePackets[b.id];
    return getGpsFreshness(pkt?.updatedAt ?? b.lastGpsAt, settings?.staleThresholdSec || 45) === 'live';
  }).length;

  const arrivedCount = attendance.filter((a) => a.stage === 'school_arrival').length;
  const boardedCount = attendance.filter((a) => a.stage === 'morning_boarding').length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-[#1D4ED8] font-semibold">
            <BookOpen className="w-4 h-4" />
            <span>Teacher Live Transport View · {school?.name || 'School Fleet'}</span>
          </div>
          <h2 className="font-display text-xl font-bold text-slate-900 mt-1">
            Welcome, {teacherName}
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Track your school buses live on the map and check morning arrival status for assigned students.
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200">
            <div className="text-[11px] text-slate-500">Live Buses</div>
            <div className="font-mono font-bold text-emerald-700 text-base tabular-nums">
              {liveCount}/{buses.length}
            </div>
          </div>
          <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200">
            <div className="text-[11px] text-slate-500">Boarded</div>
            <div className="font-mono font-bold text-slate-900 text-base tabular-nums">
              {boardedCount}
            </div>
          </div>
          <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200">
            <div className="text-[11px] text-slate-500">At School</div>
            <div className="font-mono font-bold text-[#1D4ED8] text-base tabular-nums">
              {arrivedCount}
            </div>
          </div>
        </div>
      </div>

      {/* Live Map + School Buses Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8">
          <LiveBusMap
            buses={buses}
            livePackets={livePackets}
            routes={routes}
            stops={stops}
            selectedBusId={selectedBusId}
            schoolName={school?.name}
            activeProvider={settings?.activeProvider}
            routingProvider={settings?.routingProvider}
            autoFallbackToOsm={settings?.autoFallbackToOsm}
            osmTileUrl={settings?.osmTileUrl}
            osmAttribution={settings?.osmAttribution}
            osrmBaseUrl={settings?.osrmBaseUrl}
            staleThresholdSec={settings?.staleThresholdSec}
            heightClass="h-[440px]"
            onSelectBus={setSelectedBusId}
          />
        </div>

        <div className="lg:col-span-4 space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center gap-2 mb-3">
              <BusFront className="w-4 h-4 text-[#1E3A8A]" />
              <h3 className="text-sm font-semibold text-slate-900">
                School Buses ({buses.length})
              </h3>
            </div>
            <div className="divide-y divide-slate-100">
              {buses.map((bus) => {
                const pkt = livePackets[bus.id];
                const freshness = getGpsFreshness(
                  pkt?.updatedAt ?? bus.lastGpsAt,
                  settings?.staleThresholdSec || 45
                );
                const route = bus.routeId ? routeById.get(bus.routeId) : undefined;
                const isSelected = selectedBusId === bus.id;
                return (
                  <button
                    key={bus.id}
                    type="button"
                    onClick={() => setSelectedBusId(bus.id)}
                    className={`w-full py-2.5 px-2 flex items-center justify-between gap-2 text-left rounded-lg transition-colors cursor-pointer ${
                      isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <SchoolBusMapMarker
                        busNumber={bus.busNumber}
                        freshness={freshness}
                        gpsSource={pkt?.gpsSource}
                        driverState={pkt?.driverState}
                        isSelected={isSelected}
                        size="sm"
                        showLabel={false}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-bold text-slate-900">
                          {bus.busNumber}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {route?.name || bus.registrationNo}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`text-[11px] font-bold ${
                          pkt?.gpsSource === 'device_gps' && freshness === 'live'
                            ? 'text-emerald-700'
                            : freshness === 'live'
                            ? 'text-amber-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {pkt?.gpsSource === 'device_gps' && freshness === 'live'
                          ? 'LIVE GPS'
                          : freshness.toUpperCase()}
                      </div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {formatRelativeTime(pkt?.updatedAt ?? bus.lastGpsAt)}
                      </div>
                    </div>
                  </button>
                );
              })}
              {buses.length === 0 && (
                <p className="py-4 text-xs text-slate-500">No buses assigned to this school.</p>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center gap-2 mb-3">
              <Users className="w-4 h-4 text-emerald-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Student Boarding Status ({students.length})
              </h3>
            </div>
            <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {students.map((stu) => {
                const arrived = attendance.some(
                  (a) => a.studentId === stu.id && a.stage === 'school_arrival'
                );
                const boarded = attendance.some(
                  (a) => a.studentId === stu.id && a.stage === 'morning_boarding'
                );
                const bus = busById.get(stu.busId);
                const stop = stopById.get(stu.pickupStopId);
                return (
                  <div key={stu.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 truncate">{stu.fullName}</div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {stu.grade}-{stu.section} · {bus?.busNumber || '—'} · {stop?.name || 'Stop'}
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
                        arrived
                          ? 'text-emerald-700'
                          : boarded
                          ? 'text-amber-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {arrived ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <Clock className="w-3.5 h-3.5" />
                      )}
                      {arrived ? 'At School' : boarded ? 'On Bus' : 'Pending'}
                    </span>
                  </div>
                );
              })}
              {students.length === 0 && (
                <p className="py-4 text-xs text-slate-500">No students assigned yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Teacher Early Leave & Safe Handover */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-700" />
          <h3 className="text-sm font-semibold text-slate-900">
            Early Leave &amp; Safe Handover
          </h3>
        </div>
        {leaveNotice && <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">{leaveNotice}</div>}
        {leaveError && <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-2.5">{leaveError}</div>}

        <form
          className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs"
          onSubmit={async (e) => {
            e.preventDefault();
            const stu = students.find((s) => s.id === (leaveForm.studentId || students[0]?.id));
            if (!stu) {
              setLeaveError('Select a student first.');
              return;
            }
            setLeaveBusy(true);
            setLeaveError('');
            setLeaveNotice('');
            try {
              await createEarlyLeaveRequest({
                studentId: stu.id,
                studentName: stu.fullName,
                grade: stu.grade,
                section: stu.section,
                busId: stu.busId,
                parentUserId: stu.parentUids?.[0],
                guardianName: leaveForm.guardianName,
                guardianRelation: leaveForm.guardianRelation,
                guardianPhone: leaveForm.guardianPhone,
                idVerified: leaveForm.idVerified,
                idVerificationNote: leaveForm.idVerificationNote || undefined,
                pickupTime: leaveForm.pickupTime,
                reason: leaveForm.reason,
                leaveDate: leaveForm.leaveDate,
              });
              setLeaveForm({
                ...leaveForm,
                guardianName: '',
                guardianPhone: '',
                idVerified: false,
                idVerificationNote: '',
                reason: '',
              });
              setLeaveNotice(`Early leave request submitted for ${stu.fullName}. Pending Principal approval.`);
              await loadEarlyLeaves();
            } catch (err) {
              setLeaveError(err instanceof Error ? err.message : 'Unable to submit early leave request.');
            } finally {
              setLeaveBusy(false);
            }
          }}
        >
          <select
            value={leaveForm.studentId || students[0]?.id || ''}
            onChange={(e) => setLeaveForm({ ...leaveForm, studentId: e.target.value })}
            className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
          >
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.fullName} ({s.grade}-{s.section})
              </option>
            ))}
          </select>
          <input
            required
            placeholder="Authorized Guardian Name"
            value={leaveForm.guardianName}
            onChange={(e) => setLeaveForm({ ...leaveForm, guardianName: e.target.value })}
            className="px-3 py-2 border border-slate-200 rounded-lg"
          />
          <input
            required
            placeholder="Relation (e.g., Mother, Father, Uncle)"
            value={leaveForm.guardianRelation}
            onChange={(e) => setLeaveForm({ ...leaveForm, guardianRelation: e.target.value })}
            className="px-3 py-2 border border-slate-200 rounded-lg"
          />
          <input
            required
            placeholder="Guardian Phone (+91...)"
            value={leaveForm.guardianPhone}
            onChange={(e) => setLeaveForm({ ...leaveForm, guardianPhone: e.target.value })}
            className="px-3 py-2 border border-slate-200 rounded-lg"
          />
          <div className="flex gap-2">
            <input
              required
              type="date"
              value={leaveForm.leaveDate}
              onChange={(e) => setLeaveForm({ ...leaveForm, leaveDate: e.target.value })}
              className="flex-1 px-2 py-2 border border-slate-200 rounded-lg"
            />
            <input
              required
              type="time"
              value={leaveForm.pickupTime}
              onChange={(e) => setLeaveForm({ ...leaveForm, pickupTime: e.target.value })}
              className="w-28 px-2 py-2 border border-slate-200 rounded-lg"
            />
          </div>
          <input
            required
            placeholder="Reason for early leave"
            value={leaveForm.reason}
            onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })}
            className="px-3 py-2 border border-slate-200 rounded-lg"
          />
          <label className="flex items-center gap-2 md:col-span-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={leaveForm.idVerified}
              onChange={(e) => setLeaveForm({ ...leaveForm, idVerified: e.target.checked })}
              className="w-4 h-4 accent-emerald-700"
            />
            <span>Authorized Guardian ID verified physically at school gate</span>
          </label>
          <button
            type="submit"
            disabled={leaveBusy || students.length === 0}
            className="py-2 px-4 font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            Submit Early Leave Request
          </button>
        </form>

        <div className="divide-y divide-slate-100 text-xs pt-2">
          {earlyLeaves.map((r) => (
            <div key={r.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong className="text-slate-900">{r.studentName}</strong> · Guardian: {r.guardianName} ({r.guardianRelation}) · {r.leaveDate} {r.pickupTime}
                <div className="text-slate-500">{r.reason} · {r.idVerified ? 'ID Verified' : 'ID Pending'}{r.busRosterUpdated ? ' · Bus Roster Updated' : ''}</div>
              </div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-slate-100 font-bold text-[10px] uppercase">{r.status.replace('_', ' ')}</span>
                {r.status === 'approved' && r.idVerified && (
                  <button
                    type="button"
                    onClick={async () => {
                      await reviewEarlyLeaveRequest(r.id, { status: 'handed_over', idVerified: true });
                      await loadEarlyLeaves();
                    }}
                    className="px-2.5 py-1 bg-emerald-700 text-white rounded text-[11px] font-semibold cursor-pointer"
                  >
                    Mark Handed Over
                  </button>
                )}
              </div>
            </div>
          ))}
          {earlyLeaves.length === 0 && <p className="py-2 text-slate-500">No early leave entries today.</p>}
        </div>
      </div>
    </div>
  );
}
