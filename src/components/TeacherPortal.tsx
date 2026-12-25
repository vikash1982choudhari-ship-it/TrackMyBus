import { useState } from 'react';
import { BookOpen, BusFront, CheckCircle2, Clock, Users } from 'lucide-react';
import { LiveBusMap } from './LiveBusMap.tsx';
import { SchoolBusMapMarker } from './map/SchoolBusMapMarker.tsx';
import { formatRelativeTime, getGpsFreshness } from '../lib/geo.ts';
import type {
  AppSetting,
  AttendanceEvent,
  Bus,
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
    </div>
  );
}
