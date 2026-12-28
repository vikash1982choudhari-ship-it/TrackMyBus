import { useMemo, useState } from 'react';
import {
  BusFront,
  ClipboardCheck,
  FileCheck2,
  Megaphone,
  ShieldCheck,
  Star,
  UserCog,
  Users,
  Wallet,
  Wrench,
} from 'lucide-react';
import { LiveBusMap } from '../LiveBusMap.tsx';
import {
  DashboardCard,
  KpiCard,
  UnavailableModuleCard,
} from '../dashboard/DashboardPrimitives.tsx';
import { RoleBottomNav, type BottomNavItem } from '../dashboard/RoleBottomNav.tsx';
import type {
  AppSetting,
  Bus,
  EmergencyAlert,
  LiveGpsPacket,
  Route,
  Stop,
  Student,
  Trip,
} from '../../types/models.ts';

export interface SchoolOwnerDashboardProps {
  schoolName?: string;
  students: Student[];
  buses: Bus[];
  routes: Route[];
  stops: Stop[];
  trips: Trip[];
  alerts: EmergencyAlert[];
  livePackets: Record<string, LiveGpsPacket>;
  settings: AppSetting | null;
  mobilePreview?: boolean;
  onNavigateSection: (section: string) => void;
  onSendBroadcast?: (
    title: string,
    message: string,
    audience: 'all_parents' | 'staff' | 'admin'
  ) => Promise<void>;
}

/**
 * School Owner Dashboard.
 * Strictly zero invented revenue, school/bus fees, collection progress, ratings,
 * compliance, or operating cost figures. Unavailable modules state plainly that
 * no backend financial/compliance/rating module exists.
 */
export function SchoolOwnerDashboard({
  schoolName,
  students,
  buses,
  routes,
  stops,
  trips,
  alerts,
  livePackets,
  settings,
  mobilePreview = false,
  onNavigateSection,
  onSendBroadcast,
}: SchoolOwnerDashboardProps) {
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'overview' | 'map' | 'reports' | 'actions'>('overview');
  const [broadcastOpen, setBroadcastOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');

  const openAlerts = useMemo(() => alerts.filter((a) => a.status !== 'resolved'), [alerts]);
  const criticalAlerts = openAlerts.filter((a) => a.severity === 'critical' || a.type === 'sos');

  const safetyScoreLabel = useMemo(() => {
    if (trips.length === 0 && alerts.length === 0) return '—';
    const penalty = criticalAlerts.length * 20 + (openAlerts.length - criticalAlerts.length) * 5;
    return `${Math.max(0, 100 - penalty)}/100`;
  }, [trips.length, alerts.length, openAlerts.length, criticalAlerts.length]);

  const activeStudentsCount = useMemo(
    () => students.filter((s) => s.status !== 'inactive').length,
    [students]
  );

  const navItems: BottomNavItem[] = [
    { id: 'overview', label: 'Overview', icon: BusFront },
    { id: 'map', label: 'Fleet Map', icon: ShieldCheck },
    { id: 'reports', label: 'Governance', icon: FileCheck2 },
    { id: 'actions', label: 'Actions', icon: UserCog },
  ];

  const handleBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSendBroadcast || sending || !title.trim() || !message.trim()) return;
    setSending(true);
    try {
      await onSendBroadcast(title.trim(), message.trim(), 'staff');
      setTitle('');
      setMessage('');
      setBroadcastOpen(false);
      setNotice('Executive notice sent to school staff.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to send executive notice.');
    } finally {
      setSending(false);
    }
  };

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

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Total Fleet"
          value={buses.length}
          sublabel={`${routes.length} route${routes.length === 1 ? '' : 's'} configured`}
          icon={<BusFront className="w-4 h-4" />}
          tone="navy"
          onClick={() => onNavigateSection('fleet')}
        />
        <KpiCard
          label="Transport Revenue"
          value="N/A"
          sublabel="No billing module enabled"
          icon={<Wallet className="w-4 h-4" />}
          tone="default"
        />
        <KpiCard
          label="Active Students"
          value={activeStudentsCount}
          sublabel={`${students.length} total enrolled`}
          icon={<Users className="w-4 h-4" />}
          tone="green"
          onClick={() => onNavigateSection('students')}
        />
        <KpiCard
          label="Safety Score"
          value={safetyScoreLabel}
          sublabel={
            trips.length === 0 && alerts.length === 0
              ? 'No trips logged yet'
              : `${openAlerts.length} open alert${openAlerts.length === 1 ? '' : 's'}`
          }
          icon={<ShieldCheck className="w-4 h-4" />}
          tone={criticalAlerts.length > 0 ? 'red' : openAlerts.length > 0 ? 'amber' : 'green'}
        />
      </div>

      {/* Executive Actions */}
      <div className={`flex flex-wrap items-center gap-2.5 ${mobileTab !== 'actions' && mobileTab !== 'overview' ? 'hidden lg:flex' : ''}`}>
        <button
          type="button"
          onClick={() => onNavigateSection('accounts')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <UserCog className="w-4 h-4 text-amber-400" />
          Manage Principals &amp; Staff
        </button>
        <button
          type="button"
          onClick={() => onNavigateSection('fleet')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-bold cursor-pointer min-h-[42px]"
        >
          <BusFront className="w-4 h-4" />
          Fleet &amp; Routes
        </button>
        <button
          type="button"
          onClick={() => onNavigateSection('attendance')}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <ClipboardCheck className="w-4 h-4" />
          Attendance Reports
        </button>
        <button
          type="button"
          onClick={() => setBroadcastOpen((v) => !v)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold cursor-pointer min-h-[42px]"
        >
          <Megaphone className="w-4 h-4" />
          Executive Broadcast
        </button>
      </div>

      {broadcastOpen && (
        <DashboardCard title="Executive Notice to Staff" subtitle="Sends a real notification within your school tenant">
          <form onSubmit={handleBroadcast} className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <input
              required
              type="text"
              placeholder="Notice title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="md:col-span-3 px-3 py-2 border border-slate-200 rounded-lg"
            />
            <input
              required
              type="text"
              placeholder="Message for school leadership and staff..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="md:col-span-7 px-3 py-2 border border-slate-200 rounded-lg"
            />
            <button
              type="submit"
              disabled={sending || !onSendBroadcast}
              className="md:col-span-2 px-4 py-2 rounded-lg bg-[#0F172A] text-amber-400 font-bold hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              {sending ? 'Sending...' : 'Send'}
            </button>
          </form>
        </DashboardCard>
      )}

      {/* Group Operations Map */}
      <div className={mobileTab !== 'map' && mobileTab !== 'overview' ? 'hidden lg:block' : ''}>
        <DashboardCard
          title="Group Operations Map"
          subtitle={`${schoolName ? `${schoolName} · ` : ''}Live vehicle tracking from authenticated backend`}
        >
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
            heightClass="h-[420px]"
            onSelectBus={setSelectedBusId}
          />
        </DashboardCard>
      </div>

      {/* Honest Unavailable Modules (Zero fabricated fees, costs, compliance, or ratings) */}
      <div className={`grid grid-cols-1 md:grid-cols-2 gap-5 ${mobileTab !== 'reports' && mobileTab !== 'overview' ? 'hidden lg:grid' : ''}`}>
        <UnavailableModuleCard
          title="Revenue & Collection Progress"
          subtitle="Not supported in current backend"
          icon={<Wallet className="w-5 h-5" />}
          reason="TrackMyBus does not include school fee, bus fee, or online payment collection modules. No financial or revenue figures are tracked or displayed."
        />
        <UnavailableModuleCard
          title="Compliance Records"
          subtitle="Requires compliance & document API"
          icon={<FileCheck2 className="w-5 h-5" />}
          reason="No vehicle fitness certificate, insurance expiry, or permit compliance API exists in the current backend."
        />
        <UnavailableModuleCard
          title="Maintenance & Operating Costs"
          subtitle="Requires maintenance expense API"
          icon={<Wrench className="w-5 h-5" />}
          reason="No fuel, repair, or operating cost ledger is stored in the backend yet. Add a maintenance API to populate real cost records."
        />
        <UnavailableModuleCard
          title="Parent Rating"
          subtitle="Requires parent feedback API"
          icon={<Star className="w-5 h-5" />}
          reason="No parent satisfaction rating or survey data is collected by the current backend."
        />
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
