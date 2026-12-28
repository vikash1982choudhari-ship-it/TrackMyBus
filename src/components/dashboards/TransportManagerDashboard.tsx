import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BusFront,
  CheckCircle2,
  MapPin,
  Megaphone,
  Route as RouteIcon,
  ShieldCheck,
  UserPlus,
  Users,
  Wrench,
} from 'lucide-react';
import { LiveBusMap } from '../LiveBusMap.tsx';
import { SchoolBusMapMarker } from '../map/SchoolBusMapMarker.tsx';
import {
  DashboardCard,
  EmptyState,
  KpiCard,
  StatusLabel,
  UnavailableModuleCard,
} from '../dashboard/DashboardPrimitives.tsx';
import { RoleBottomNav, type BottomNavItem } from '../dashboard/RoleBottomNav.tsx';
import { formatRelativeTime, getGpsFreshness } from '../../lib/geo.ts';
import type {
  AppSetting,
  AttendanceEvent,
  Bus,
  Driver,
  EmergencyAlert,
  LiveGpsPacket,
  Route,
  Stop,
  Student,
  Trip,
} from '../../types/models.ts';

type FleetFilter = 'all' | 'delayed' | 'sos' | 'idle';

export interface TransportManagerDashboardProps {
  schoolName?: string;
  students: Student[];
  buses: Bus[];
  drivers: Driver[];
  routes: Route[];
  stops: Stop[];
  trips: Trip[];
  attendance: AttendanceEvent[];
  alerts: EmergencyAlert[];
  livePackets: Record<string, LiveGpsPacket>;
  settings: AppSetting | null;
  mobilePreview?: boolean;
  onNavigateSection: (section: string) => void;
  onUpdateAlert: (
    alert: EmergencyAlert,
    status: 'acknowledged' | 'resolved',
    note: string
  ) => Promise<void>;
  onSendBroadcast?: (
    title: string,
    message: string,
    audience: 'all_parents' | 'staff' | 'admin'
  ) => Promise<void>;
}

export function TransportManagerDashboard({
  schoolName,
  students,
  buses,
  drivers,
  routes,
  stops,
  trips,
  attendance,
  alerts,
  livePackets,
  settings,
  mobilePreview = false,
  onNavigateSection,
  onUpdateAlert,
  onSendBroadcast,
}: TransportManagerDashboardProps) {
  const [fleetFilter, setFleetFilter] = useState<FleetFilter>('all');
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'overview' | 'map' | 'alerts' | 'fleet'>('overview');
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [broadcastAudience, setBroadcastAudience] = useState<'all_parents' | 'staff'>('all_parents');
  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);
  const [broadcastBusy, setBroadcastBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  const driverById = useMemo(() => new Map(drivers.map((d) => [d.id, d])), [drivers]);
  const routeById = useMemo(() => new Map(routes.map((r) => [r.id, r])), [routes]);

  const activeTrips = useMemo(
    () =>
      trips.filter(
        (t) =>
          t.status === 'in_progress' || t.status === 'delayed' || t.status === 'breakdown'
      ),
    [trips]
  );

  const openAlerts = useMemo(
    () => alerts.filter((a) => a.status !== 'resolved'),
    [alerts]
  );

  const sosBusIds = useMemo(
    () =>
      new Set(
        openAlerts
          .filter((a) => (a.type === 'sos' || a.severity === 'critical') && a.busId)
          .map((a) => a.busId as string)
      ),
    [openAlerts]
  );

  const delayedBusIds = useMemo(
    () =>
      new Set([
        ...trips
          .filter((t) => t.status === 'delayed' || t.status === 'breakdown')
          .map((t) => t.busId),
        ...openAlerts.filter((a) => a.type === 'delay' && a.busId).map((a) => a.busId as string),
      ]),
    [trips, openAlerts]
  );

  const activeBusIds = useMemo(
    () =>
      new Set([
        ...activeTrips.map((t) => t.busId),
        ...buses
          .filter(
            (b) =>
              getGpsFreshness(
                livePackets[b.id]?.updatedAt ?? b.lastGpsAt,
                settings?.staleThresholdSec || 45
              ) === 'live'
          )
          .map((b) => b.id),
      ]),
    [activeTrips, buses, livePackets, settings?.staleThresholdSec]
  );

  const filteredBuses = useMemo(() => {
    if (fleetFilter === 'delayed') return buses.filter((b) => delayedBusIds.has(b.id));
    if (fleetFilter === 'sos') return buses.filter((b) => sosBusIds.has(b.id));
    if (fleetFilter === 'idle') return buses.filter((b) => !activeBusIds.has(b.id));
    return buses;
  }, [buses, fleetFilter, delayedBusIds, sosBusIds, activeBusIds]);

  const onTimeRate = useMemo(() => {
    if (activeTrips.length === 0) return '—';
    const onTime = activeTrips.filter((t) => t.status === 'in_progress').length;
    return `${Math.round((onTime / activeTrips.length) * 100)}%`;
  }, [activeTrips]);

  const studentsLiveCount = useMemo(() => {
    const boarded = new Set(
      attendance
        .filter((a) => a.stage === 'morning_boarding' || a.stage === 'afternoon_boarding')
        .map((a) => a.studentId)
    );
    return boarded.size;
  }, [attendance]);

  const safetyLabel =
    sosBusIds.size > 0
      ? 'SOS Active'
      : openAlerts.length > 0
      ? `${openAlerts.length} Alert${openAlerts.length === 1 ? '' : 's'}`
      : buses.length === 0
      ? 'No Fleet'
      : 'Clear';

  const handleAlertAction = async (
    alert: EmergencyAlert,
    status: 'acknowledged' | 'resolved',
    note: string
  ) => {
    if (busyAlertId) return;
    setBusyAlertId(alert.id);
    setFeedback('');
    try {
      await onUpdateAlert(alert, status, note);
      setFeedback(`Alert marked ${status}.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to update alert.');
    } finally {
      setBusyAlertId(null);
    }
  };

  const handleBroadcastSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSendBroadcast || broadcastBusy) return;
    if (!broadcastTitle.trim() || !broadcastMessage.trim()) return;
    setBroadcastBusy(true);
    setFeedback('');
    try {
      await onSendBroadcast(
        broadcastTitle.trim(),
        broadcastMessage.trim(),
        broadcastAudience
      );
      setBroadcastTitle('');
      setBroadcastMessage('');
      setBroadcastOpen(false);
      setFeedback('Broadcast dispatched to selected audience.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to dispatch broadcast.');
    } finally {
      setBroadcastBusy(false);
    }
  };

  const navItems: BottomNavItem[] = [
    { id: 'overview', label: 'Overview', icon: BusFront },
    { id: 'map', label: 'Map', icon: MapPin },
    { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
    { id: 'fleet', label: 'Fleet', icon: RouteIcon },
  ];

  return (
    <div className="space-y-6 pb-20 lg:pb-6">
      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
            {feedback}
          </span>
          <button
            type="button"
            onClick={() => setFeedback('')}
            className="text-emerald-800 font-semibold cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Active Buses"
          value={`${activeBusIds.size}/${buses.length}`}
          sublabel={`${activeTrips.length} active trip${activeTrips.length === 1 ? '' : 's'}`}
          icon={<BusFront className="w-4 h-4" />}
          tone={activeBusIds.size > 0 ? 'green' : 'navy'}
          onClick={() => onNavigateSection('fleet')}
        />
        <KpiCard
          label="On-Time Rate"
          value={onTimeRate}
          sublabel={activeTrips.length > 0 ? 'From live trip status' : 'No active trips'}
          icon={<CheckCircle2 className="w-4 h-4" />}
          tone={delayedBusIds.size > 0 ? 'amber' : 'green'}
        />
        <KpiCard
          label="Students Live"
          value={studentsLiveCount}
          sublabel={`${students.length} total registered`}
          icon={<Users className="w-4 h-4" />}
          tone="navy"
          onClick={() => onNavigateSection('students')}
        />
        <KpiCard
          label="Fleet Safety"
          value={safetyLabel}
          sublabel={`${openAlerts.length} open alert${openAlerts.length === 1 ? '' : 's'}`}
          icon={<ShieldCheck className="w-4 h-4" />}
          tone={sosBusIds.size > 0 ? 'red' : openAlerts.length > 0 ? 'amber' : 'green'}
          onClick={() => onNavigateSection('alerts')}
        />
      </div>

      {/* Quick Operational Controls */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => {
            setBroadcastAudience('all_parents');
            setBroadcastOpen((v) => !v);
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-bold cursor-pointer min-h-[42px]"
        >
          <Bell className="w-4 h-4" />
          Notify Parents
        </button>
        <button
          type="button"
          onClick={() => onNavigateSection('people')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <UserPlus className="w-4 h-4" />
          Assign Driver
        </button>
        <button
          type="button"
          onClick={() => {
            setBroadcastAudience('staff');
            setBroadcastOpen(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <Megaphone className="w-4 h-4" />
          Broadcast
        </button>
        <button
          type="button"
          onClick={() => onNavigateSection('fleet')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <RouteIcon className="w-4 h-4" />
          Route Planner
        </button>
      </div>

      {/* Inline Broadcast Composer */}
      {broadcastOpen && (
        <DashboardCard
          title={broadcastAudience === 'all_parents' ? 'Notify Parents' : 'Fleet Broadcast'}
          subtitle="Sends a real notification through the connected school backend"
        >
          <form onSubmit={handleBroadcastSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <select
              value={broadcastAudience}
              onChange={(e) => setBroadcastAudience(e.target.value as 'all_parents' | 'staff')}
              className="md:col-span-2 px-3 py-2 border border-slate-200 rounded-lg bg-white"
            >
              <option value="all_parents">All Parents</option>
              <option value="staff">Transport Crew</option>
            </select>
            <input
              required
              type="text"
              placeholder="Notice title"
              value={broadcastTitle}
              onChange={(e) => setBroadcastTitle(e.target.value)}
              className="md:col-span-3 px-3 py-2 border border-slate-200 rounded-lg"
            />
            <input
              required
              type="text"
              placeholder="Message for parents or crew..."
              value={broadcastMessage}
              onChange={(e) => setBroadcastMessage(e.target.value)}
              className="md:col-span-5 px-3 py-2 border border-slate-200 rounded-lg"
            />
            <button
              type="submit"
              disabled={broadcastBusy || !onSendBroadcast}
              className="md:col-span-2 px-4 py-2 rounded-lg bg-[#0F172A] text-amber-400 font-bold hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              {broadcastBusy ? 'Sending...' : 'Send Notice'}
            </button>
          </form>
        </DashboardCard>
      )}

      {/* Multi-Bus Live Map + Live Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className={`lg:col-span-8 space-y-3 ${mobileTab !== 'map' && mobileTab !== 'overview' ? 'hidden lg:block' : ''}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900">
                Multi-Bus Live Map
              </h2>
              <p className="text-xs text-slate-500">
                {schoolName ? `${schoolName} · ` : ''}Filter live vehicles by real GPS & alert state
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl">
              {([
                { id: 'all', label: `All (${buses.length})` },
                { id: 'delayed', label: `Delayed (${delayedBusIds.size})` },
                { id: 'sos', label: `SOS (${sosBusIds.size})` },
                { id: 'idle', label: `Idle (${Math.max(0, buses.length - activeBusIds.size)})` },
              ] as { id: FleetFilter; label: string }[]).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFleetFilter(tab.id);
                    setSelectedBusId(null);
                  }}
                  className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg whitespace-nowrap cursor-pointer transition-colors ${
                    fleetFilter === tab.id
                      ? 'bg-[#0F172A] text-amber-400 shadow-sm'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <LiveBusMap
            buses={filteredBuses}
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
            heightClass="h-[440px]"
            onSelectBus={setSelectedBusId}
          />
        </div>

        <div className={`lg:col-span-4 space-y-5 ${mobileTab !== 'alerts' && mobileTab !== 'overview' ? 'hidden lg:block' : ''}`}>
          <DashboardCard
            title={`Live Alerts (${openAlerts.length})`}
            action={
              <button
                type="button"
                onClick={() => onNavigateSection('alerts')}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                View all
              </button>
            }
          >
            {openAlerts.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="w-6 h-6 text-emerald-600" />}
                title="No open alerts"
                description="All active school buses and routes currently report zero open emergency or delay alerts."
              />
            ) : (
              <div className="divide-y divide-slate-100">
                {openAlerts.slice(0, 5).map((alert) => (
                  <div key={alert.id} className="py-3 text-xs space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-slate-900 flex items-center gap-1.5">
                        <AlertTriangle
                          className={`w-3.5 h-3.5 shrink-0 ${
                            alert.severity === 'critical' ? 'text-red-600' : 'text-amber-600'
                          }`}
                        />
                        {alert.type.replace('_', ' ').toUpperCase()}
                      </span>
                      <StatusLabel
                        label={alert.status}
                        tone={alert.severity === 'critical' ? 'red' : 'amber'}
                      />
                    </div>
                    <p className="text-slate-600 leading-relaxed">{alert.message}</p>
                    <div className="flex gap-2">
                      {alert.status === 'open' && (
                        <button
                          type="button"
                          disabled={busyAlertId === alert.id}
                          onClick={() =>
                            void handleAlertAction(
                              alert,
                              'acknowledged',
                              'Acknowledged by Transport Manager'
                            )
                          }
                          className="px-3 py-1.5 text-[11px] font-semibold border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                        >
                          Acknowledge
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyAlertId === alert.id}
                        onClick={() =>
                          void handleAlertAction(
                            alert,
                            'resolved',
                            'Resolved by Transport Manager'
                          )
                        }
                        className="px-3 py-1.5 text-[11px] font-semibold bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
                      >
                        Resolve
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </DashboardCard>

          <UnavailableModuleCard
            title="Fuel & Maintenance"
            subtitle="Requires new fleet maintenance API"
            icon={<Wrench className="w-5 h-5" />}
            reason="No fuel log, odometer, or service ledger collection exists in the current backend yet. Records will appear once the maintenance module API is added."
          />
        </div>
      </div>

      {/* Fleet Monitoring Table */}
      <div className={mobileTab !== 'fleet' && mobileTab !== 'overview' ? 'hidden lg:block' : ''}>
        <DashboardCard
          title={`Fleet Monitoring (${filteredBuses.length})`}
          subtitle="Real-time bus status, assigned driver, route, and GPS freshness"
          action={
            <button
              type="button"
              onClick={() => onNavigateSection('fleet')}
              className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Manage Fleet
            </button>
          }
        >
          {filteredBuses.length === 0 ? (
            <EmptyState
              icon={<BusFront className="w-7 h-7" />}
              title="No matching buses"
              description="Adjust your fleet filter or add buses in Fleet Management to monitor vehicles here."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-semibold">
                    <th className="py-2.5 px-3">Bus</th>
                    <th className="py-2.5 px-3">Driver</th>
                    <th className="py-2.5 px-3">Route</th>
                    <th className="py-2.5 px-3">GPS Status</th>
                    <th className="py-2.5 px-3 text-right">Speed</th>
                    <th className="py-2.5 px-3 text-right">Last Update</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBuses.map((bus) => {
                    const pkt = livePackets[bus.id];
                    const freshness = getGpsFreshness(
                      pkt?.updatedAt ?? bus.lastGpsAt,
                      settings?.staleThresholdSec || 45
                    );
                    const driver = bus.driverId ? driverById.get(bus.driverId) : undefined;
                    const route = bus.routeId ? routeById.get(bus.routeId) : undefined;
                    const isSos = sosBusIds.has(bus.id);
                    const isDelayed = delayedBusIds.has(bus.id);
                    return (
                      <tr
                        key={bus.id}
                        onClick={() => setSelectedBusId(bus.id)}
                        className={`cursor-pointer transition-colors ${
                          selectedBusId === bus.id ? 'bg-amber-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2">
                            <SchoolBusMapMarker
                              busNumber={bus.busNumber}
                              freshness={freshness}
                              gpsSource={pkt?.gpsSource}
                              driverState={pkt?.driverState}
                              size="sm"
                              showLabel={false}
                            />
                            <div>
                              <div className="font-mono font-bold text-slate-900">{bus.busNumber}</div>
                              <div className="text-[11px] text-slate-500">{bus.registrationNo}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-700">{driver?.fullName || 'Unassigned'}</td>
                        <td className="py-3 px-3 text-slate-700">{route?.name || 'Unassigned'}</td>
                        <td className="py-3 px-3">
                          <StatusLabel
                            label={
                              isSos
                                ? 'SOS Alert'
                                : isDelayed
                                ? 'Delayed'
                                : freshness === 'live'
                                ? 'Active GPS'
                                : freshness === 'stale'
                                ? 'Stale Signal'
                                : 'Offline'
                            }
                            tone={
                              isSos || isDelayed
                                ? 'red'
                                : freshness === 'live'
                                ? 'green'
                                : freshness === 'stale'
                                ? 'amber'
                                : 'default'
                            }
                            liveDot={freshness === 'live'}
                          />
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                          {typeof (pkt?.speedKmh ?? bus.lastSpeedKmh) === 'number'
                            ? `${pkt?.speedKmh ?? bus.lastSpeedKmh} km/h`
                            : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500">
                          {formatRelativeTime(pkt?.updatedAt ?? bus.lastGpsAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </DashboardCard>
      </div>

      <RoleBottomNav
        items={navItems}
        activeId={mobileTab}
        onSelect={(id) => setMobileTab(id as typeof mobileTab)}
        mobilePreview={mobilePreview}
      />
    </div>
  );
}
