import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, BusFront, QrCode, UserCog } from 'lucide-react';
import { LiveBusMap } from './LiveBusMap.tsx';
import { SchoolBusMapMarker } from './map/SchoolBusMapMarker.tsx';
import { formatRelativeTime, getGpsFreshness } from '../lib/geo.ts';
import type {
  AppSetting,
  AttendanceEvent,
  Bus,
  Conductor,
  Driver,
  EmergencyAlert,
  LiveGpsPacket,
  Parent,
  Route,
  Stop,
  Student,
  Trip,
} from '../types/models.ts';

interface AdminDashboardProps {
  roleLabel?: 'School Owner' | 'Principal' | 'School Admin';
  schoolName?: string;
  students: Student[];
  parents: Parent[];
  buses: Bus[];
  drivers: Driver[];
  conductors: Conductor[];
  routes: Route[];
  stops: Stop[];
  trips: Trip[];
  attendance: AttendanceEvent[];
  alerts: EmergencyAlert[];
  livePackets: Record<string, LiveGpsPacket>;
  settings: AppSetting | null;
  onNavigateSection: (section: string) => void;
  onUpdateAlert: (alert: EmergencyAlert, status: 'acknowledged' | 'resolved', note: string) => Promise<void>;
}

export function AdminDashboard({
  roleLabel = 'School Admin',
  schoolName,
  students,
  parents,
  buses,
  drivers,
  conductors,
  routes,
  stops,
  trips,
  attendance,
  alerts,
  livePackets,
  settings,
  onNavigateSection,
  onUpdateAlert,
}: AdminDashboardProps) {
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);

  const activeTrips = trips.filter((t) => t.status === 'in_progress' || t.status === 'delayed' || t.status === 'breakdown');
  const openAlerts = alerts.filter((a) => a.status !== 'resolved');

  const stageCounts = [
    { stage: 'AM Board', count: attendance.filter((a) => a.stage === 'morning_boarding').length },
    { stage: 'At School', count: attendance.filter((a) => a.stage === 'school_arrival').length },
    { stage: 'PM Board', count: attendance.filter((a) => a.stage === 'afternoon_boarding').length },
    { stage: 'Dropped', count: attendance.filter((a) => a.stage === 'student_drop').length },
  ];

  const isEmpty = buses.length === 0 && students.length === 0;

  return (
    <div className="space-y-6">
      {/* Real School Setup Guide when workspace has no records yet */}
      {isEmpty && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-xl">
            <h2 className="font-display text-lg font-bold text-slate-900">
              Start adding your real school transport records
            </h2>
            <p className="text-sm text-slate-600 mt-1 leading-relaxed">
              Your school workspace is ready. Add your buses, routes, stops, drivers, conductors, teachers, parents, and students with live QR passes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onNavigateSection('fleet')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-lg hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
            >
              <BusFront className="w-3.5 h-3.5" />
              Add Buses & Routes
            </button>
            <button
              type="button"
              onClick={() => onNavigateSection('students')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <QrCode className="w-3.5 h-3.5" />
              Add Students & QR
            </button>
            <button
              type="button"
              onClick={() => onNavigateSection('accounts')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <UserCog className="w-3.5 h-3.5" />
              Create Accounts
            </button>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        {[
          { label: 'Students', value: students.length, target: 'students' },
          { label: 'Parents', value: parents.length, target: 'people' },
          { label: 'Buses', value: buses.length, target: 'fleet' },
          { label: 'Drivers', value: drivers.length, target: 'people' },
          { label: 'Conductors', value: conductors.length, target: 'people' },
          { label: 'Active Trips', value: activeTrips.length, target: 'trips' },
        ].map((kpi) => (
          <button
            key={kpi.label}
            type="button"
            onClick={() => onNavigateSection(kpi.target)}
            className="text-left bg-white border border-slate-200 rounded-xl p-4 hover:border-slate-300 transition-colors cursor-pointer"
          >
            <div className="text-xs text-slate-500">{kpi.label}</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {kpi.value}
            </div>
          </button>
        ))}
      </div>

      {/* Live Fleet Map + Right Status Stack */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div>
              <h3 className="font-display text-sm font-bold text-slate-900">
                {roleLabel} Live Fleet Map
              </h3>
              <p className="text-xs text-slate-500">
                {schoolName ? `${schoolName} · ` : ''}Live yellow school bus markers synced from real backend GPS
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600">
              <SchoolBusMapMarker
                busNumber=""
                freshness="live"
                gpsSource="device_gps"
                size="sm"
                showLabel={false}
              />
              <span>{buses.length} Bus{buses.length === 1 ? '' : 'es'}</span>
            </div>
          </div>
          <LiveBusMap
            buses={buses}
            livePackets={livePackets}
            routes={routes}
            stops={stops}
            selectedBusId={selectedBusId}
            schoolName={schoolName}
            activeProvider={settings?.activeProvider}
            routingProvider={settings?.routingProvider}
            autoFallbackToOsm={settings?.autoFallbackToOsm}
            osmTileUrl={settings?.osmTileUrl}
            osmAttribution={settings?.osmAttribution}
            osrmBaseUrl={settings?.osrmBaseUrl}
            staleThresholdSec={settings?.staleThresholdSec}
            heightClass="h-[460px]"
            onSelectBus={setSelectedBusId}
          />
        </div>

        <div className="lg:col-span-4 space-y-5">
          {/* Open Emergency Alerts */}
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Safety Alerts ({openAlerts.length})</h3>
              <button
                type="button"
                onClick={() => onNavigateSection('alerts')}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                View all
              </button>
            </div>
            <div className="mt-3 divide-y divide-slate-100">
              {openAlerts.slice(0, 4).map((alert) => (
                <div key={alert.id} className="py-3 text-xs space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <AlertTriangle className={`w-3.5 h-3.5 shrink-0 ${alert.severity === 'critical' ? 'text-red-600' : 'text-amber-600'}`} />
                      {alert.type.replace('_', ' ').toUpperCase()}
                    </span>
                    <span className="text-slate-500 capitalize">{alert.status}</span>
                  </div>
                  <p className="text-slate-600 leading-relaxed">{alert.message}</p>
                  <div className="flex gap-2 pt-1">
                    {alert.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => onUpdateAlert(alert, 'acknowledged', 'Acknowledged by control desk')}
                        className="px-2.5 py-1 text-xs font-medium border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                      >
                        Acknowledge
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onUpdateAlert(alert, 'resolved', 'Resolved by transport admin')}
                      className="px-2.5 py-1 text-xs font-medium bg-emerald-700 text-white rounded-md hover:bg-emerald-800 cursor-pointer"
                    >
                      Resolve
                    </button>
                  </div>
                </div>
              ))}
              {openAlerts.length === 0 && (
                <p className="py-4 text-xs text-slate-500">All buses and routes operating with zero open alerts.</p>
              )}
            </div>
          </div>

          {/* Bus Freshness List */}
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-sm font-semibold text-slate-900">Fleet GPS Health</h3>
            <div className="mt-3 divide-y divide-slate-100">
              {buses.map((bus) => {
                const pkt = livePackets[bus.id];
                const freshness = getGpsFreshness(pkt?.updatedAt ?? bus.lastGpsAt, settings?.staleThresholdSec || 45);
                return (
                  <button
                    key={bus.id}
                    type="button"
                    onClick={() => setSelectedBusId(bus.id)}
                    className={`w-full py-2.5 flex items-center justify-between gap-2 text-left rounded-md px-1.5 cursor-pointer transition-colors ${
                      selectedBusId === bus.id ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <SchoolBusMapMarker
                        busNumber={bus.busNumber}
                        freshness={freshness}
                        gpsSource={pkt?.gpsSource}
                        driverState={pkt?.driverState}
                        isSelected={selectedBusId === bus.id}
                        size="sm"
                        showLabel={false}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-semibold text-slate-900">{bus.busNumber}</div>
                        <div className="text-xs text-slate-500 truncate">{bus.registrationNo}</div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className={`text-xs font-semibold ${pkt?.gpsSource === 'device_gps' && freshness === 'live' ? 'text-emerald-700' : freshness === 'live' ? 'text-amber-700' : freshness === 'stale' ? 'text-amber-700' : 'text-slate-500'}`}>
                        {pkt?.gpsSource === 'device_gps' && freshness === 'live' ? 'LIVE GPS' : freshness.toUpperCase()}
                      </div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {formatRelativeTime(pkt?.updatedAt ?? bus.lastGpsAt)}
                      </div>
                    </div>
                  </button>
                );
              })}
              {buses.length === 0 && <p className="py-3 text-xs text-slate-500">No buses registered yet.</p>}
            </div>
          </div>
        </div>
      </div>

      {/* Attendance Stages Chart */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Four-Stage QR Attendance Breakdown</h3>
            <p className="text-xs text-slate-500">Morning boarding, gate-staff school arrival, return boarding, and stop drop confirmations</p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateSection('attendance')}
            className="text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
          >
            Open reports
          </button>
        </div>
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={stageCounts} margin={{ top: 8, right: 16, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
              <XAxis dataKey="stage" tick={{ fill: '#475569', fontSize: 12 }} axisLine={{ stroke: '#E2E8F0' }} tickLine={false} />
              <YAxis allowDecimals={false} tick={{ fill: '#475569', fontSize: 12 }} axisLine={false} tickLine={false} />
              <Tooltip
                contentStyle={{ backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', borderRadius: '8px', fontSize: '12px' }}
              />
              <Bar dataKey="count" fill="#0F172A" radius={[6, 6, 0, 0]} maxBarSize={48} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
