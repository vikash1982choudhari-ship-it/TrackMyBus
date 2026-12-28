import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BookOpen,
  BusFront,
  CheckCircle2,
  MapPin,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { LiveBusMap } from './LiveBusMap.tsx';
import { SchoolBusMapMarker } from './map/SchoolBusMapMarker.tsx';
import {
  DashboardCard,
  EmptyState,
  KpiCard,
  StatusLabel,
  UnavailableModuleCard,
} from './dashboard/DashboardPrimitives.tsx';
import { RoleBottomNav, type BottomNavItem } from './dashboard/RoleBottomNav.tsx';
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

type BoardingFilter = 'all' | 'boarded' | 'pending' | 'absent';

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
  mobilePreview?: boolean;
  onRefresh?: () => Promise<void>;
  onNotifyTransport?: (title: string, message: string) => Promise<void>;
}

/**
 * Class Teacher Dashboard with class-wise student visibility, boarding filters,
 * class-scoped live bus map, Early Leave handover workflow, and honest
 * Parent Notes unavailable state.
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
  mobilePreview = false,
  onRefresh,
  onNotifyTransport,
}: TeacherPortalProps) {
  const classOptions = useMemo(() => {
    const keys = new Set<string>();
    for (const s of students) {
      if (s.grade || s.section) {
        keys.add(`${s.grade || 'Unassigned'}-${s.section || 'A'}`);
      }
    }
    return Array.from(keys).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }, [students]);

  const [selectedClass, setSelectedClass] = useState<string>('');
  const [boardingFilter, setBoardingFilter] = useState<BoardingFilter>('all');
  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'class' | 'map' | 'notes' | 'leave'>('class');
  const [earlyLeaves, setEarlyLeaves] = useState<EarlyLeaveRequest[]>([]);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [leaveNotice, setLeaveNotice] = useState('');
  const [leaveError, setLeaveError] = useState('');
  const [alertBusy, setAlertBusy] = useState(false);
  const [alertText, setAlertText] = useState('');
  const [acknowledgedNotice, setAcknowledgedNotice] = useState('');
  const [leaveForm, setLeaveForm] = useState({
    studentId: '',
    guardianName: '',
    guardianRelation: 'Parent',
    guardianPhone: '',
    idVerified: false,
    idVerificationNote: '',
    pickupTime: '12:30',
    reason: '',
    leaveDate: new Date().toISOString().slice(0, 10),
  });

  useEffect(() => {
    if (!selectedClass && classOptions.length > 0) {
      setSelectedClass(classOptions[0]);
    }
  }, [classOptions, selectedClass]);

  const loadEarlyLeaves = useCallback(async () => {
    try {
      const items = await fetchEarlyLeaveRequests();
      setEarlyLeaves(items);
    } catch {
      // keep existing items when offline
    }
  }, []);

  useEffect(() => {
    void loadEarlyLeaves();
  }, [loadEarlyLeaves]);

  const classStudents = useMemo(() => {
    if (!selectedClass) return students;
    return students.filter(
      (s) => `${s.grade || 'Unassigned'}-${s.section || 'A'}` === selectedClass
    );
  }, [students, selectedClass]);

  const classBusIds = useMemo(
    () => new Set(classStudents.map((s) => s.busId).filter(Boolean)),
    [classStudents]
  );

  const classBuses = useMemo(
    () => (classBusIds.size > 0 ? buses.filter((b) => classBusIds.has(b.id)) : []),
    [buses, classBusIds]
  );

  const routeById = useMemo(() => new Map(routes.map((r) => [r.id, r])), [routes]);
  const busById = useMemo(() => new Map(buses.map((b) => [b.id, b])), [buses]);
  const stopById = useMemo(() => new Map(stops.map((s) => [s.id, s])), [stops]);

  const classStudentRows = useMemo(() => {
    return classStudents.map((stu) => {
      const arrived = attendance.some(
        (a) => a.studentId === stu.id && a.stage === 'school_arrival' && a.status !== 'missing'
      );
      const boarded = attendance.some(
        (a) => a.studentId === stu.id && a.stage === 'morning_boarding' && a.status !== 'missing'
      );
      const markedMissing = attendance.some(
        (a) => a.studentId === stu.id && a.status === 'missing'
      );
      const absent = stu.status === 'on_leave' || markedMissing;
      const status: 'arrived' | 'boarded' | 'absent' | 'pending' = absent
        ? 'absent'
        : arrived
        ? 'arrived'
        : boarded
        ? 'boarded'
        : 'pending';
      return { student: stu, status };
    });
  }, [classStudents, attendance]);

  const onBusCount = classStudentRows.filter((r) => r.status === 'boarded').length;
  const arrivedCount = classStudentRows.filter((r) => r.status === 'arrived').length;
  const absentCount = classStudentRows.filter((r) => r.status === 'absent').length;
  const pendingCount = classStudentRows.filter((r) => r.status === 'pending').length;

  const filteredRows = useMemo(() => {
    if (boardingFilter === 'boarded') {
      return classStudentRows.filter((r) => r.status === 'boarded' || r.status === 'arrived');
    }
    if (boardingFilter === 'pending') {
      return classStudentRows.filter((r) => r.status === 'pending');
    }
    if (boardingFilter === 'absent') {
      return classStudentRows.filter((r) => r.status === 'absent');
    }
    return classStudentRows;
  }, [classStudentRows, boardingFilter]);

  const navItems: BottomNavItem[] = [
    { id: 'class', label: 'Class', icon: Users },
    { id: 'map', label: 'Map', icon: MapPin },
    { id: 'notes', label: 'Notes', icon: MessageSquare },
    { id: 'leave', label: 'Leave', icon: ShieldCheck },
  ];

  const handleNotifyTransport = async () => {
    if (!onNotifyTransport || !alertText.trim() || alertBusy) return;
    setAlertBusy(true);
    setAcknowledgedNotice('');
    try {
      await onNotifyTransport(
        `Class ${selectedClass || 'Update'} — ${teacherName}`,
        alertText.trim()
      );
      setAlertText('');
      setAcknowledgedNotice('Note sent to Transport Manager.');
    } catch (err) {
      setLeaveError(err instanceof Error ? err.message : 'Unable to notify transport team.');
    } finally {
      setAlertBusy(false);
    }
  };

  return (
    <div className="space-y-6 pb-20 lg:pb-6">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500 font-medium">
            <BookOpen className="w-4 h-4 text-amber-600" />
            <span>Class Teacher Dashboard</span>
            <span aria-hidden="true">·</span>
            <span>{school?.name || 'School Fleet'}</span>
          </div>
          <h2 className="font-display text-xl font-bold text-slate-900 mt-1">
            Welcome, {teacherName}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Class-wise boarding visibility only. Select your assigned class section below (persistent teacher-class binding API pending).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {classOptions.length > 0 && (
            <select
              aria-label="Select class"
              value={selectedClass}
              onChange={(e) => {
                setSelectedClass(e.target.value);
                setSelectedBusId(null);
              }}
              className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-xl bg-white text-slate-900 min-h-[42px]"
            >
              {classOptions.map((cls) => (
                <option key={cls} value={cls}>
                  Class {cls}
                </option>
              ))}
            </select>
          )}
          {onRefresh && (
            <button
              type="button"
              onClick={() => void onRefresh()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 cursor-pointer min-h-[42px]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-3 gap-4">
        <KpiCard
          label="Class Total"
          value={classStudents.length}
          sublabel={selectedClass ? `Class ${selectedClass}` : 'No classes'}
          icon={<Users className="w-4 h-4" />}
          tone="navy"
        />
        <KpiCard
          label="Students on Bus"
          value={onBusCount}
          sublabel={`${classBuses.length} class bus${classBuses.length === 1 ? '' : 'es'}`}
          icon={<BusFront className="w-4 h-4" />}
          tone={onBusCount > 0 ? 'amber' : 'default'}
        />
        <KpiCard
          label="Arrived at School"
          value={arrivedCount}
          sublabel={`${pendingCount} pending · ${absentCount} absent`}
          icon={<CheckCircle2 className="w-4 h-4" />}
          tone={arrivedCount > 0 ? 'green' : 'default'}
        />
      </div>

      {/* Class Bus Map + Boarding Status */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className={`lg:col-span-7 space-y-3 ${mobileTab !== 'map' && mobileTab !== 'class' ? 'hidden lg:block' : ''}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-bold text-slate-900">Class Bus Map</h3>
              <p className="text-xs text-slate-500">
                Scoped strictly to buses assigned to students in {selectedClass ? `Class ${selectedClass}` : 'your class'}
              </p>
            </div>
            <span className="text-xs font-mono text-slate-600 tabular-nums">
              {classBuses.length} bus{classBuses.length === 1 ? '' : 'es'}
            </span>
          </div>
          {classBuses.length > 0 ? (
            <LiveBusMap
              buses={classBuses}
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
              heightClass="h-[420px]"
              onSelectBus={setSelectedBusId}
            />
          ) : (
            <EmptyState
              icon={<BusFront className="w-7 h-7" />}
              title="No buses linked to this class"
              description="Once students in this class are assigned to a school bus, live GPS tracking will appear here."
            />
          )}

          {classBuses.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {classBuses.map((bus) => {
                const pkt = livePackets[bus.id];
                const freshness = getGpsFreshness(
                  pkt?.updatedAt ?? bus.lastGpsAt,
                  settings?.staleThresholdSec || 45
                );
                const route = bus.routeId ? routeById.get(bus.routeId) : undefined;
                return (
                  <button
                    key={bus.id}
                    type="button"
                    onClick={() => setSelectedBusId(bus.id)}
                    className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs cursor-pointer transition-colors ${
                      selectedBusId === bus.id
                        ? 'border-amber-400 bg-amber-50 text-slate-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <SchoolBusMapMarker
                      busNumber={bus.busNumber}
                      freshness={freshness}
                      gpsSource={pkt?.gpsSource}
                      driverState={pkt?.driverState}
                      size="sm"
                      showLabel={false}
                    />
                    <span className="font-mono font-bold">{bus.busNumber}</span>
                    <span className="text-[11px] text-slate-500">
                      {route?.name || formatRelativeTime(pkt?.updatedAt ?? bus.lastGpsAt)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className={`lg:col-span-5 space-y-5 ${mobileTab !== 'class' ? 'hidden lg:block' : ''}`}>
          <DashboardCard
            title={`Class Boarding (${filteredRows.length})`}
            subtitle={selectedClass ? `Class ${selectedClass} · Real QR attendance` : 'Select a class to inspect students'}
          >
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl mb-3 overflow-x-auto">
              {([
                { id: 'all', label: `All (${classStudentRows.length})` },
                { id: 'boarded', label: `Boarded (${onBusCount + arrivedCount})` },
                { id: 'pending', label: `Pending (${pendingCount})` },
                { id: 'absent', label: `Absent (${absentCount})` },
              ] as { id: BoardingFilter; label: string }[]).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setBoardingFilter(f.id)}
                  className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg whitespace-nowrap cursor-pointer transition-colors ${
                    boardingFilter === f.id
                      ? 'bg-[#0F172A] text-amber-400'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredRows.length === 0 ? (
              <EmptyState
                icon={<Users className="w-6 h-6" />}
                title="No students match this filter"
                description="No class student records match the selected boarding filter."
              />
            ) : (
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {filteredRows.map(({ student: stu, status }) => {
                  const bus = busById.get(stu.busId);
                  const stop = stopById.get(stu.pickupStopId);
                  return (
                    <div key={stu.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">{stu.fullName}</div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {stu.grade}-{stu.section} · {bus?.busNumber || 'No bus'} · {stop?.name || 'Stop'}
                        </div>
                      </div>
                      <StatusLabel
                        label={
                          status === 'arrived'
                            ? 'At School'
                            : status === 'boarded'
                            ? 'On Bus'
                            : status === 'absent'
                            ? 'Absent'
                            : 'Pending'
                        }
                        tone={
                          status === 'arrived'
                            ? 'green'
                            : status === 'boarded'
                            ? 'amber'
                            : status === 'absent'
                            ? 'red'
                            : 'default'
                        }
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </DashboardCard>
        </div>
      </div>

      {/* Parent Notes + Quick Controls */}
      <div className={`grid grid-cols-1 lg:grid-cols-2 gap-5 ${mobileTab !== 'notes' && mobileTab !== 'class' ? 'hidden lg:grid' : ''}`}>
        <UnavailableModuleCard
          title="Parent Notes & Acknowledge"
          subtitle="Requires persistent parent-notes API"
          icon={<MessageSquare className="w-5 h-5" />}
          reason="No parent-to-teacher notes collection or acknowledge endpoint exists in the current backend yet. Use Early Leave & Safe Handover below for authorized guardian requests."
        />

        <DashboardCard
          title="Quick Controls"
          subtitle="Send a real update to the school transport team"
          action={<Bell className="w-4 h-4 text-amber-600" />}
        >
          {acknowledgedNotice && (
            <div className="mb-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
              {acknowledgedNotice}
            </div>
          )}
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={alertText}
              onChange={(e) => setAlertText(e.target.value)}
              placeholder="Write a class transport note..."
              className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-xl"
            />
            <button
              type="button"
              disabled={alertBusy || !alertText.trim() || !onNotifyTransport}
              onClick={() => void handleNotifyTransport()}
              className="px-4 py-2 rounded-xl bg-[#0F172A] text-amber-400 text-xs font-semibold hover:bg-slate-800 disabled:opacity-40 cursor-pointer whitespace-nowrap min-h-[40px]"
            >
              {alertBusy ? 'Sending...' : 'Notify Transport'}
            </button>
          </div>
          {!onNotifyTransport && (
            <p className="text-[11px] text-slate-500 mt-2">
              Connect with an active Firestore session to send transport desk notifications.
            </p>
          )}
        </DashboardCard>
      </div>

      {/* Teacher Early Leave & Safe Handover (Preserved Existing Workflow) */}
      <div className={mobileTab !== 'leave' && mobileTab !== 'class' ? 'hidden lg:block' : ''}>
        <DashboardCard
          title="Early Leave & Safe Handover"
          subtitle="Existing verified guardian request and Principal approval workflow"
          action={<ShieldCheck className="w-4 h-4 text-emerald-700" />}
        >
          {leaveNotice && <div className="mb-3 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">{leaveNotice}</div>}
          {leaveError && <div className="mb-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-2.5">{leaveError}</div>}

          <form
            className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs"
            onSubmit={async (e) => {
              e.preventDefault();
              const stu = classStudents.find((s) => s.id === (leaveForm.studentId || classStudents[0]?.id));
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
              value={leaveForm.studentId || classStudents[0]?.id || ''}
              onChange={(e) => setLeaveForm({ ...leaveForm, studentId: e.target.value })}
              className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
            >
              {classStudents.map((s) => (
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
              disabled={leaveBusy || classStudents.length === 0}
              className="py-2 px-4 font-semibold bg-[#0F172A] text-amber-400 rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            >
              Submit Early Leave Request
            </button>
          </form>

          <div className="divide-y divide-slate-100 text-xs pt-4">
            {earlyLeaves.map((r) => (
              <div key={r.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-slate-900">{r.studentName}</strong> · Guardian: {r.guardianName} ({r.guardianRelation}) · {r.leaveDate} {r.pickupTime}
                  <div className="text-slate-500">{r.reason} · {r.idVerified ? 'ID Verified' : 'ID Pending'}{r.busRosterUpdated ? ' · Bus Roster Updated' : ''}</div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusLabel
                    label={r.status.replace('_', ' ')}
                    tone={r.status === 'handed_over' || r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}
                  />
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
