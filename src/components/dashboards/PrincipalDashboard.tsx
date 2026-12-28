import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BusFront,
  CheckCircle2,
  ClipboardCheck,
  Megaphone,
  ShieldCheck,
  Users,
  Video,
} from 'lucide-react';
import { LiveBusMap } from '../LiveBusMap.tsx';
import {
  DashboardCard,
  EmptyState,
  KpiCard,
  ProgressBar,
  StatusLabel,
  UnavailableModuleCard,
} from '../dashboard/DashboardPrimitives.tsx';
import { RoleBottomNav, type BottomNavItem } from '../dashboard/RoleBottomNav.tsx';
import { getGpsFreshness } from '../../lib/geo.ts';
import type {
  AppSetting,
  AttendanceEvent,
  Bus,
  EmergencyAlert,
  LiveGpsPacket,
  Route,
  Stop,
  Student,
  Trip,
} from '../../types/models.ts';

export interface PrincipalDashboardProps {
  schoolName?: string;
  students: Student[];
  buses: Bus[];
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

export function PrincipalDashboard({
  schoolName,
  students,
  buses,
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
}: PrincipalDashboardProps) {
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'overview' | 'map' | 'alerts' | 'reports'>('overview');
  const [broadcastAudience, setBroadcastAudience] = useState<'admin' | 'staff' | 'all_parents' | null>(null);
  const [broadcastTitle, setBroadcastTitle] = useState('');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [broadcastBusy, setBroadcastBusy] = useState(false);
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const operationalBuses = useMemo(
    () =>
      buses.filter(
        (b) =>
          b.status === 'active' ||
          b.status === 'in_trip' ||
          getGpsFreshness(
            livePackets[b.id]?.updatedAt ?? b.lastGpsAt,
            settings?.staleThresholdSec || 45
          ) === 'live'
      ).length,
    [buses, livePackets, settings?.staleThresholdSec]
  );

  const activeTrips = useMemo(
    () =>
      trips.filter(
        (t) =>
          t.status === 'in_progress' || t.status === 'delayed' || t.status === 'breakdown'
      ),
    [trips]
  );

  const onTimeArrivalPct = useMemo(() => {
    if (activeTrips.length === 0) return '—';
    const onTime = activeTrips.filter((t) => t.status === 'in_progress').length;
    return `${Math.round((onTime / activeTrips.length) * 100)}%`;
  }, [activeTrips]);

  const studentsLiveCount = useMemo(() => {
    const ids = new Set(
      attendance
        .filter((a) => a.stage === 'morning_boarding' || a.stage === 'afternoon_boarding')
        .map((a) => a.studentId)
    );
    return ids.size;
  }, [attendance]);

  const arrivedIds = useMemo(
    () =>
      new Set(
        attendance
          .filter((a) => a.stage === 'school_arrival' && a.status !== 'missing')
          .map((a) => a.studentId)
      ),
    [attendance]
  );

  const openAlerts = useMemo(() => alerts.filter((a) => a.status !== 'resolved'), [alerts]);
  const criticalCount = openAlerts.filter((a) => a.severity === 'critical' || a.type === 'sos').length;

  const dailySummary = useMemo(
    () => ({
      morningBoarded: attendance.filter((a) => a.stage === 'morning_boarding').length,
      schoolArrival: attendance.filter((a) => a.stage === 'school_arrival').length,
      afternoonBoarded: attendance.filter((a) => a.stage === 'afternoon_boarding').length,
      dropped: attendance.filter((a) => a.stage === 'student_drop').length,
      completedTrips: trips.filter((t) => t.status === 'completed').length,
    }),
    [attendance, trips]
  );

  const openComposer = (audience: 'admin' | 'staff' | 'all_parents') => {
    setBroadcastAudience(audience);
    setNotice('');
  };

  const handleBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSendBroadcast || !broadcastAudience || broadcastBusy) return;
    if (!broadcastTitle.trim() || !broadcastMessage.trim()) return;
    setBroadcastBusy(true);
    try {
      await onSendBroadcast(broadcastTitle.trim(), broadcastMessage.trim(), broadcastAudience);
      setBroadcastTitle('');
      setBroadcastMessage('');
      setBroadcastAudience(null);
      setNotice('Broadcast dispatched successfully.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to send broadcast.');
    } finally {
      setBroadcastBusy(false);
    }
  };

  const handleAlert = async (alert: EmergencyAlert, status: 'acknowledged' | 'resolved') => {
    if (busyAlertId) return;
    setBusyAlertId(alert.id);
    try {
      await onUpdateAlert(alert, status, `${status} by Principal`);
      setNotice(`Alert ${status}.`);
    } finally {
      setBusyAlertId(null);
    }
  };

  const navItems: BottomNavItem[] = [
    { id: 'overview', label: 'Overview', icon: BusFront },
    { id: 'map', label: 'Campus Map', icon: ShieldCheck },
    { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
    { id: 'reports', label: 'Reports', icon: ClipboardCheck },
  ];

  return (
    <div className="space-y-6 pb-20 lg:pb-6">
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="font-semibold cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Fleet Operational"
          value={`${operationalBuses}/${buses.length}`}
          sublabel={`${routes.length} configured route${routes.length === 1 ? '' : 's'}`}
          icon={<BusFront className="w-4 h-4" />}
          tone={operationalBuses > 0 ? 'green' : 'navy'}
          onClick={() => onNavigateSection('fleet')}
        />
        <KpiCard
          label="On-Time Arrival"
          value={onTimeArrivalPct}
          sublabel={activeTrips.length > 0 ? `${activeTrips.length} active trip(s)` : 'No active trips'}
          icon={<CheckCircle2 className="w-4 h-4" />}
          tone={activeTrips.some((t) => t.status === 'delayed') ? 'amber' : 'green'}
        />
        <KpiCard
          label="Students Live"
          value={studentsLiveCount}
          sublabel={`${arrivedIds.size} arrived at campus`}
          icon={<Users className="w-4 h-4" />}
          tone="navy"
          onClick={() => onNavigateSection('students')}
        />
        <KpiCard
          label="Safety Status"
          value={criticalCount > 0 ? 'SOS Active' : openAlerts.length > 0 ? 'Attention' : 'Safe'}
          sublabel={`${openAlerts.length} open alert${openAlerts.length === 1 ? '' : 's'}`}
          icon={<ShieldCheck className="w-4 h-4" />}
          tone={criticalCount > 0 ? 'red' : openAlerts.length > 0 ? 'amber' : 'green'}
          onClick={() => onNavigateSection('alerts')}
        />
      </div>

      {/* Principal Actions */}
      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => openComposer('admin')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-bold cursor-pointer min-h-[42px]"
        >
          <Bell className="w-4 h-4" />
          Notify Transport Manager
        </button>
        <button
          type="button"
          onClick={() => openComposer('staff')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <Megaphone className="w-4 h-4" />
          Broadcast
        </button>
        <button
          type="button"
          onClick={() => openComposer('all_parents')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <Megaphone className="w-4 h-4 text-amber-400" />
          School-Wide Broadcast
        </button>
        <button
          type="button"
          onClick={() => onNavigateSection('fleet')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <BusFront className="w-4 h-4" />
          Fleet Manager
        </button>
      </div>

      {broadcastAudience && (
        <DashboardCard
          title={
            broadcastAudience === 'admin'
              ? 'Notify Transport Manager'
              : broadcastAudience === 'all_parents'
              ? 'School-Wide Broadcast'
              : 'Staff Broadcast'
          }
          subtitle="Dispatches a live notice through the existing notification system"
        >
          <form onSubmit={handleBroadcast} className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <input
              required
              type="text"
              placeholder="Title"
              value={broadcastTitle}
              onChange={(e) => setBroadcastTitle(e.target.value)}
              className="md:col-span-3 px-3 py-2 border border-slate-200 rounded-lg"
            />
            <input
              required
              type="text"
              placeholder="Message..."
              value={broadcastMessage}
              onChange={(e) => setBroadcastMessage(e.target.value)}
              className="md:col-span-6 px-3 py-2 border border-slate-200 rounded-lg"
            />
            <button
              type="submit"
              disabled={broadcastBusy || !onSendBroadcast}
              className="md:col-span-2 px-4 py-2 rounded-lg bg-[#0F172A] text-amber-400 font-bold hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              {broadcastBusy ? 'Sending...' : 'Send'}
            </button>
            <button
              type="button"
              onClick={() => setBroadcastAudience(null)}
              className="md:col-span-1 px-3 py-2 rounded-lg border border-slate-300 text-slate-700 cursor-pointer"
            >
              Cancel
            </button>
          </form>
        </DashboardCard>
      )}

      {/* Arrival Progress Bar */}
      <DashboardCard
        title="Campus Arrival Progress"
        subtitle="Verified school-arrival QR confirmations vs total registered students"
      >
        <ProgressBar
          label="Students Arrived at School"
          value={arrivedIds.size}
          max={students.length}
          tone={arrivedIds.size > 0 ? 'green' : 'navy'}
          hint={
            students.length === 0
              ? 'No students registered yet.'
              : `${studentsLiveCount} students have boarding events recorded today.`
          }
        />
      </DashboardCard>

      {/* Converging Fleet Map + Alerts & CCTV */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className={`lg:col-span-7 space-y-2.5 ${mobileTab !== 'map' && mobileTab !== 'overview' ? 'hidden lg:block' : ''}`}>
          <div>
            <h2 className="font-display text-sm font-bold text-slate-900">
              Campus Converging Fleet Map
            </h2>
            <p className="text-xs text-slate-500">
              {schoolName ? `${schoolName} · ` : ''}Live positions synced from authenticated GPS stream
            </p>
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
            heightClass="h-[430px]"
            onSelectBus={setSelectedBusId}
          />
        </div>

        <div className={`lg:col-span-5 space-y-5 ${mobileTab !== 'alerts' && mobileTab !== 'overview' ? 'hidden lg:block' : ''}`}>
          <DashboardCard
            title={`Safety Alerts (${openAlerts.length})`}
            action={
              <button
                type="button"
                onClick={() => onNavigateSection('alerts')}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Open queue
              </button>
            }
          >
            {openAlerts.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="w-6 h-6 text-emerald-600" />}
                title="All clear"
                description="No open emergency or delay alerts across school buses."
              />
            ) : (
              <div className="divide-y divide-slate-100">
                {openAlerts.slice(0, 4).map((alert) => (
                  <div key={alert.id} className="py-3 text-xs space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {alert.type.replace('_', ' ').toUpperCase()}
                      </span>
                      <StatusLabel
                        label={alert.status}
                        tone={alert.severity === 'critical' ? 'red' : 'amber'}
                      />
                    </div>
                    <p className="text-slate-600">{alert.message}</p>
                    <div className="flex gap-2">
                      {alert.status === 'open' && (
                        <button
                          type="button"
                          disabled={busyAlertId === alert.id}
                          onClick={() => void handleAlert(alert, 'acknowledged')}
                          className="px-3 py-1 text-[11px] font-semibold border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                        >
                          Acknowledge
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyAlertId === alert.id}
                        onClick={() => void handleAlert(alert, 'resolved')}
                        className="px-3 py-1 text-[11px] font-semibold bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 cursor-pointer"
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
            title="Live CCTV Feed"
            subtitle="Authorized camera streams only"
            icon={<Video className="w-5 h-5" />}
            reason="No authorized CCTV stream URL or camera gateway API is configured for this school. Video feeds will only appear once an authorized school camera integration is connected."
          />
        </div>
      </div>

      {/* Daily Reports Summary */}
      <div className={mobileTab !== 'reports' && mobileTab !== 'overview' ? 'hidden lg:block' : ''}>
        <DashboardCard
          title="Daily Reports Summary"
          subtitle="Real attendance events and trip status recorded in Firestore"
          action={
            <button
              type="button"
              onClick={() => onNavigateSection('attendance')}
              className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Full Attendance Log
            </button>
          }
        >
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
            {[
              { label: 'AM Boarded', value: dailySummary.morningBoarded },
              { label: 'School Arrival', value: dailySummary.schoolArrival },
              { label: 'PM Boarded', value: dailySummary.afternoonBoarded },
              { label: 'Dropped', value: dailySummary.dropped },
              { label: 'Completed Trips', value: dailySummary.completedTrips },
            ].map((item) => (
              <div key={item.label} className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <div className="text-[11px] text-slate-500">{item.label}</div>
                <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
                  {item.value}
                </div>
              </div>
            ))}
          </div>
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
