import { useState } from 'react';
import {
  Download,
  Pencil,
  Plus,
  QrCode,
  Send,
  Trash2,
  ArrowLeftRight,
} from 'lucide-react';
import { QrCodeModal } from './QrCodeModal.tsx';
import { SchoolRequestsPanel } from './SchoolRequestsPanel.tsx';
import { formatDateTime } from '../lib/geo.ts';
import { todayIsoDate } from '../lib/seedData.ts';
import type {
  AppSetting,
  AttendanceEvent,
  AuditLog,
  Bus,
  Conductor,
  Driver,
  EmergencyAlert,
  Parent,
  QrToken,
  Route,
  SchoolStaff,
  Stop,
  Student,
  StudentAssignment,
  Trip,
} from '../types/models.ts';

interface AdminManagementProps {
  section: string;
  students: Student[];
  parents: Parent[];
  drivers: Driver[];
  conductors: Conductor[];
  staff: SchoolStaff[];
  buses: Bus[];
  routes: Route[];
  stops: Stop[];
  qrTokens: QrToken[];
  trips: Trip[];
  attendance: AttendanceEvent[];
  alerts: EmergencyAlert[];
  auditLogs: AuditLog[];
  studentAssignments: StudentAssignment[];
  settings: AppSetting | null;
  onAddStudent: (data: any) => Promise<void>;
  onUpdateStudent?: (studentId: string, patch: Partial<Student>) => Promise<void>;
  onReassignStudent: (data: any) => Promise<void>;
  onDeleteStudent: (student: Student) => Promise<void>;
  onRegenerateQr: (student: Student) => Promise<void>;
  onRevokeQr: (token: QrToken, reason: string) => Promise<void>;
  onAddParent: (data: any) => Promise<void>;
  onAddBus: (data: any) => Promise<void>;
  onUpdateBus?: (busId: string, patch: Partial<Bus>) => Promise<void>;
  onDeleteBus?: (busId: string) => Promise<void>;
  onAddStop: (data: any) => Promise<void>;
  onUpdateStop?: (stopId: string, patch: Partial<Stop>) => Promise<void>;
  onDeleteStop?: (stopId: string) => Promise<void>;
  onAddRoute: (data: any) => Promise<void>;
  onUpdateRoute?: (routeId: string, patch: Partial<Route>) => Promise<void>;
  onDeleteRoute?: (routeId: string) => Promise<void>;
  onAddStaff: (kind: 'driver' | 'conductor' | 'school_staff', data: Record<string, string>) => Promise<void>;
  onCreateTrip: (data: any) => Promise<void>;
  onManualCorrect: (event: AttendanceEvent, newStatus: 'confirmed' | 'missing' | 'corrected', reason: string) => Promise<void>;
  onSendBroadcast: (title: string, message: string, audience: 'all_parents' | 'staff') => Promise<void>;
  onUpdateAlert: (alert: EmergencyAlert, status: 'acknowledged' | 'resolved', note: string) => Promise<void>;
  onSaveSettings: (data: any) => Promise<void>;
}

export function AdminManagement(props: AdminManagementProps) {
  const { section } = props;
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [qrStudent, setQrStudent] = useState<Student | null>(null);
  const [reassignTarget, setReassignTarget] = useState<Student | null>(null);
  const [editStudentTarget, setEditStudentTarget] = useState<Student | null>(null);
  const [editStudentForm, setEditStudentForm] = useState({ fullName: '', admissionNo: '', grade: '', section: '', parentId: '' });
  const [editBusTarget, setEditBusTarget] = useState<Bus | null>(null);
  const [editBusForm, setEditBusForm] = useState({ busNumber: '', registrationNo: '', capacity: '40', model: '', routeId: '', status: 'active' as Bus['status'] });
  const [editStopTarget, setEditStopTarget] = useState<Stop | null>(null);
  const [editStopForm, setEditStopForm] = useState({ code: '', name: '', landmark: '', lat: '', lng: '', scheduledMorningTime: '', scheduledAfternoonTime: '' });
  const [editRouteTarget, setEditRouteTarget] = useState<Route | null>(null);
  const [editRouteForm, setEditRouteForm] = useState({ code: '', name: '', shift: 'both' as Route['shift'], status: 'active' as Route['status'], stopIds: [] as string[] });
  const [savingFleet, setSavingFleet] = useState(false);

  // Forms
  const [stuForm, setStuForm] = useState({ admissionNo: '', fullName: '', grade: 'Grade 5', section: 'A', parentId: '', busId: '', routeId: '', pickupStopId: '', dropStopId: '' });
  const [reForm, setReForm] = useState({ newBusId: '', newRouteId: '', newPickupStopId: '', newDropStopId: '', effectiveMode: 'immediate' as 'immediate' | 'next_trip', reason: '' });
  const [busForm, setBusForm] = useState({ busNumber: '', registrationNo: '', capacity: '40', model: '' });
  const [stopForm, setStopForm] = useState({ code: '', name: '', landmark: '', lat: '28.545', lng: '77.195', scheduledMorningTime: '07:15', scheduledAfternoonTime: '14:20' });
  const [routeForm, setRouteForm] = useState({ code: '', name: '', shift: 'both' as 'morning' | 'afternoon' | 'both', stopIds: [] as string[] });
  const [personKind, setPersonKind] = useState<'parent' | 'driver' | 'conductor' | 'school_staff'>('parent');
  const [personForm, setPersonForm] = useState({ fullName: '', phone: '', extra1: '', extra2: '' });
  const [tripForm, setTripForm] = useState({ busId: '', routeId: '', driverId: '', conductorId: '', shift: 'morning' as 'morning' | 'afternoon', tripDate: todayIsoDate(), scheduledStart: '06:50', scheduledEnd: '07:45' });
  const [broadcastForm, setBroadcastForm] = useState({ title: '', message: '', audience: 'all_parents' as 'all_parents' | 'staff' });
  const [mapForm, setMapForm] = useState({
    osmTileUrl: props.settings?.osmTileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    osmAttribution: props.settings?.osmAttribution || '© OpenStreetMap contributors',
    osrmBaseUrl: props.settings?.osrmBaseUrl || 'https://router.project-osrm.org',
    gpsIntervalSec: String(props.settings?.gpsIntervalSec || 8),
    staleThresholdSec: String(props.settings?.staleThresholdSec || 45),
  });

  const stopMap = new Map(props.stops.map((s) => [s.id, s]));
  const busMap = new Map(props.buses.map((b) => [b.id, b]));
  const routeMap = new Map(props.routes.map((r) => [r.id, r]));
  const tokenMap = new Map(props.qrTokens.map((t) => [t.id, t]));

  const flash = (msg: string) => {
    setError('');
    setNotice(msg);
    setTimeout(() => setNotice(''), 4000);
  };

  const fail = (err: unknown) => {
    setNotice('');
    setError(err instanceof Error ? err.message : 'Operation failed.');
  };

  const exportAttendanceCsv = () => {
    const header = ['Student', 'Stage', 'Status', 'Source', 'Bus', 'Stop', 'Verified By', 'Time'].join(',');
    const rows = props.attendance.map((ev) => [
      `"${ev.studentName || ev.studentId}"`,
      ev.stage,
      ev.status,
      ev.scanSource,
      busMap.get(ev.busId)?.busNumber || ev.busId,
      `"${stopMap.get(ev.stopId)?.name || ev.stopId}"`,
      `"${ev.scannedByName || ev.scannedByRole}"`,
      `"${formatDateTime(ev.createdAt)}"`,
    ].join(','));
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trackmybus-attendance-${todayIsoDate()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {notice && <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl px-4 py-3">{notice}</div>}
      {error && <div className="bg-red-50 border border-red-200 text-red-900 text-xs rounded-xl px-4 py-3">{error}</div>}

      {/* STUDENTS & QR */}
      {section === 'students' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-base font-bold text-slate-900">Add Student & Issue Opaque QR Pass</h2>
            <form
              className="mt-4 grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await props.onAddStudent({
                    ...stuForm,
                    parentId: stuForm.parentId || props.parents[0]?.id || '',
                    busId: stuForm.busId || props.buses[0]?.id || '',
                    routeId: stuForm.routeId || props.routes[0]?.id || '',
                    pickupStopId: stuForm.pickupStopId || props.stops[0]?.id || '',
                    dropStopId: stuForm.dropStopId || props.stops[0]?.id || '',
                  });
                  setStuForm({ admissionNo: '', fullName: '', grade: 'Grade 5', section: 'A', parentId: '', busId: '', routeId: '', pickupStopId: '', dropStopId: '' });
                  flash('Student enrolled and opaque QR pass issued.');
                } catch (err) {
                  fail(err);
                }
              }}
            >
              <input required placeholder="Admission No" value={stuForm.admissionNo} onChange={(e) => setStuForm({ ...stuForm, admissionNo: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <input required placeholder="Student Full Name" value={stuForm.fullName} onChange={(e) => setStuForm({ ...stuForm, fullName: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <input required placeholder="Grade" value={stuForm.grade} onChange={(e) => setStuForm({ ...stuForm, grade: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <input required placeholder="Section" value={stuForm.section} onChange={(e) => setStuForm({ ...stuForm, section: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <select value={stuForm.parentId} onChange={(e) => setStuForm({ ...stuForm, parentId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="">Parent (default first)</option>
                {props.parents.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
              </select>
              <select value={stuForm.busId} onChange={(e) => setStuForm({ ...stuForm, busId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="">Bus</option>
                {props.buses.map((b) => <option key={b.id} value={b.id}>{b.busNumber}</option>)}
              </select>
              <select value={stuForm.routeId} onChange={(e) => setStuForm({ ...stuForm, routeId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="">Route</option>
                {props.routes.map((r) => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
              </select>
              <select value={stuForm.pickupStopId} onChange={(e) => setStuForm({ ...stuForm, pickupStopId: e.target.value, dropStopId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="">Pickup / Drop Stop</option>
                {props.stops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <button type="submit" className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 cursor-pointer md:col-span-2 lg:col-span-1">
                <Plus className="w-3.5 h-3.5" /> Enroll Student
              </button>
            </form>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                    <th className="py-3 px-4">Student</th>
                    <th className="py-3 px-4">Parent</th>
                    <th className="py-3 px-4">Bus & Route</th>
                    <th className="py-3 px-4">Pickup Stop</th>
                    <th className="py-3 px-4">QR Token</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {props.students.map((stu) => {
                    const tok = stu.qrTokenId ? tokenMap.get(stu.qrTokenId) : undefined;
                    return (
                      <tr key={stu.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{stu.fullName}</div>
                          <div className="text-slate-500">{stu.admissionNo} · {stu.grade}-{stu.section}</div>
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          <div>{stu.parentName || '—'}</div>
                          <div className="font-mono text-slate-500">{stu.parentPhone || ''}</div>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-800">
                          {busMap.get(stu.busId)?.busNumber || stu.busId} · {routeMap.get(stu.routeId)?.code || stu.routeId}
                        </td>
                        <td className="py-3 px-4 text-slate-700">{stopMap.get(stu.pickupStopId)?.name || stu.pickupStopId}</td>
                        <td className="py-3 px-4 font-mono">
                          <span className={tok?.status === 'active' ? 'text-emerald-700' : 'text-red-700'}>
                            {tok?.tokenCode || 'Missing'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button type="button" onClick={() => setQrStudent(stu)} className="px-2.5 py-1.5 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer inline-flex items-center gap-1">
                              <QrCode className="w-3.5 h-3.5" /> QR
                            </button>
                            {props.onUpdateStudent && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditStudentTarget(stu);
                                  setEditStudentForm({
                                    fullName: stu.fullName,
                                    admissionNo: stu.admissionNo,
                                    grade: stu.grade,
                                    section: stu.section,
                                    parentId: stu.parentId || '',
                                  });
                                }}
                                className="px-2.5 py-1.5 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer"
                              >
                                Edit
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setReassignTarget(stu);
                                setReForm({ newBusId: stu.busId, newRouteId: stu.routeId, newPickupStopId: stu.pickupStopId, newDropStopId: stu.dropStopId, effectiveMode: 'immediate', reason: '' });
                              }}
                              className="px-2.5 py-1.5 border border-slate-200 rounded-md hover:bg-slate-100 cursor-pointer inline-flex items-center gap-1"
                            >
                              <ArrowLeftRight className="w-3.5 h-3.5" /> Change Bus
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await props.onDeleteStudent(stu);
                                flash(`Deleted ${stu.fullName}`);
                              }}
                              className="p-1.5 text-red-600 border border-red-200 rounded-md hover:bg-red-50 cursor-pointer"
                              aria-label={`Delete ${stu.fullName}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {props.students.length === 0 && (
                    <tr><td colSpan={6} className="p-8 text-center text-slate-500">No students enrolled yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <SchoolRequestsPanel
            students={props.students}
            buses={props.buses}
            onApproveStopChange={async ({ studentId, newPickupStopId, newDropStopId, reason }) => {
              const stu = props.students.find((s) => s.id === studentId);
              if (!stu) return;
              await props.onReassignStudent({
                student: stu,
                newBusId: stu.busId,
                newRouteId: stu.routeId,
                newPickupStopId,
                newDropStopId,
                effectiveMode: 'immediate',
                reason,
              });
            }}
          />

          {props.studentAssignments.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <h3 className="text-sm font-semibold text-slate-900">Bus Change History</h3>
              <div className="mt-3 divide-y divide-slate-100 text-xs">
                {props.studentAssignments.map((a) => (
                  <div key={a.id} className="py-2.5 flex flex-wrap justify-between gap-2">
                    <span>
                      <strong>{a.studentName || a.studentId}</strong> moved to <span className="font-mono">{busMap.get(a.newBusId)?.busNumber || a.newBusId}</span> ({a.effectiveMode}) — {a.reason || 'Admin reassignment'}
                    </span>
                    <span className="text-slate-500 tabular-nums">{formatDateTime(a.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {editStudentTarget && props.onUpdateStudent && (
            <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await props.onUpdateStudent?.(editStudentTarget.id, editStudentForm);
                  setEditStudentTarget(null);
                  flash(`Updated ${editStudentForm.fullName}.`);
                }}
                className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4"
              >
                <h3 className="font-display text-base font-bold text-slate-900">Edit Student</h3>
                <div className="space-y-3">
                  <input required placeholder="Full Name" value={editStudentForm.fullName} onChange={(e) => setEditStudentForm((f) => ({ ...f, fullName: e.target.value }))} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                  <input required placeholder="Admission No" value={editStudentForm.admissionNo} onChange={(e) => setEditStudentForm((f) => ({ ...f, admissionNo: e.target.value }))} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                  <div className="grid grid-cols-2 gap-2">
                    <input required placeholder="Grade" value={editStudentForm.grade} onChange={(e) => setEditStudentForm((f) => ({ ...f, grade: e.target.value }))} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                    <input required placeholder="Section" value={editStudentForm.section} onChange={(e) => setEditStudentForm((f) => ({ ...f, section: e.target.value }))} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Linked Parent</label>
                    <select
                      value={editStudentForm.parentId}
                      onChange={(e) => setEditStudentForm((f) => ({ ...f, parentId: e.target.value }))}
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="">Keep current / Unassigned</option>
                      {props.parents.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.fullName} ({p.phone})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setEditStudentTarget(null)} className="px-4 py-2 text-xs border border-slate-200 rounded-lg cursor-pointer">Cancel</button>
                  <button type="submit" className="px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-lg cursor-pointer">Save Changes</button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* FLEET, ROUTES & STOPS */}
      {section === 'fleet' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-base font-bold text-slate-900">Buses ({props.buses.length})</h2>
            <form
              className="space-y-2.5"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await props.onAddBus({ ...busForm, capacity: Number(busForm.capacity) });
                  setBusForm({ busNumber: '', registrationNo: '', capacity: '40', model: '' });
                  flash('Bus registered.');
                } catch (err) { fail(err); }
              }}
            >
              <input required placeholder="Bus Number (e.g., BUS-03)" value={busForm.busNumber} onChange={(e) => setBusForm({ ...busForm, busNumber: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <input required placeholder="Registration No (e.g., DL 1PC 6099)" value={busForm.registrationNo} onChange={(e) => setBusForm({ ...busForm, registrationNo: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <div className="grid grid-cols-2 gap-2">
                <input required type="number" min="5" max="120" placeholder="Capacity" value={busForm.capacity} onChange={(e) => setBusForm({ ...busForm, capacity: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                <input placeholder="Model" value={busForm.model} onChange={(e) => setBusForm({ ...busForm, model: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              </div>
              <button type="submit" className="w-full py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer">Add Bus</button>
            </form>
            <div className="divide-y divide-slate-100 text-xs pt-2">
              {props.buses.map((b) => {
                const assignedCount = props.students.filter(
                  (s) => s.busId === b.id && s.status !== 'inactive'
                ).length;
                const isOverCapacity = assignedCount > b.capacity;
                const isNearCapacity = !isOverCapacity && b.capacity > 0 && assignedCount / b.capacity >= 0.9;
                return (
                  <div
                    key={b.id}
                    className={`py-2.5 flex items-center justify-between gap-2 ${
                      isOverCapacity ? 'bg-red-50 -mx-2 px-2 rounded-lg' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div>
                        <strong className="font-mono">{b.busNumber}</strong> · {b.registrationNo}
                      </div>
                      {isOverCapacity && (
                        <div className="text-[11px] font-bold text-red-700 mt-0.5">
                          OVER CAPACITY (+{assignedCount - b.capacity} over limit)
                        </div>
                      )}
                      {isNearCapacity && (
                        <div className="text-[11px] font-semibold text-amber-700 mt-0.5">
                          Near full ({assignedCount}/{b.capacity} seats)
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded font-semibold tabular-nums ${
                          isOverCapacity
                            ? 'bg-red-100 text-red-800 border border-red-200'
                            : isNearCapacity
                            ? 'bg-amber-100 text-amber-900 border border-amber-200'
                            : 'text-slate-600'
                        }`}
                      >
                        {assignedCount}/{b.capacity} seats
                      </span>
                      {props.onUpdateBus && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditBusTarget(b);
                            setEditBusForm({
                              busNumber: b.busNumber || '',
                              registrationNo: b.registrationNo || '',
                              capacity: String(b.capacity || 40),
                              model: b.model || '',
                              routeId: b.routeId || '',
                              status: b.status || 'active',
                            });
                          }}
                          aria-label={`Edit ${b.busNumber}`}
                          title="Edit bus"
                          className="p-1.5 text-slate-600 hover:text-[#1D4ED8] hover:bg-blue-50 rounded cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {props.onDeleteBus && (
                        <button type="button" onClick={() => void props.onDeleteBus?.(b.id)} aria-label={`Delete ${b.busNumber}`} className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-base font-bold text-slate-900">Stops ({props.stops.length})</h2>
            <form
              className="space-y-2.5"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await props.onAddStop(stopForm);
                  setStopForm({ code: '', name: '', landmark: '', lat: '28.545', lng: '77.195', scheduledMorningTime: '07:15', scheduledAfternoonTime: '14:20' });
                  flash('Bus stop created.');
                } catch (err) { fail(err); }
              }}
            >
              <div className="grid grid-cols-3 gap-2">
                <input required placeholder="Code" value={stopForm.code} onChange={(e) => setStopForm({ ...stopForm, code: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                <input required placeholder="Stop Name" value={stopForm.name} onChange={(e) => setStopForm({ ...stopForm, name: e.target.value })} className="col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input required placeholder="Latitude" value={stopForm.lat} onChange={(e) => setStopForm({ ...stopForm, lat: e.target.value })} className="px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg" />
                <input required placeholder="Longitude" value={stopForm.lng} onChange={(e) => setStopForm({ ...stopForm, lng: e.target.value })} className="px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg" />
              </div>
              <button type="submit" className="w-full py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer">Add Stop</button>
            </form>
            <div className="divide-y divide-slate-100 text-xs pt-2 max-h-64 overflow-y-auto">
              {props.stops.map((s) => (
                <div key={s.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{s.code} · {s.name}</div>
                    <div className="font-mono text-slate-500">{s.lat.toFixed(4)}, {s.lng.toFixed(4)}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {props.onUpdateStop && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditStopTarget(s);
                          setEditStopForm({
                            code: s.code || '',
                            name: s.name || '',
                            landmark: s.landmark || '',
                            lat: String(s.lat),
                            lng: String(s.lng),
                            scheduledMorningTime: s.scheduledMorningTime || '',
                            scheduledAfternoonTime: s.scheduledAfternoonTime || '',
                          });
                        }}
                        aria-label={`Edit ${s.name}`}
                        title="Edit stop"
                        className="p-1.5 text-slate-600 hover:text-[#1D4ED8] hover:bg-blue-50 rounded cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {props.onDeleteStop && (
                      <button type="button" onClick={() => void props.onDeleteStop?.(s.id)} aria-label={`Delete ${s.name}`} className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-base font-bold text-slate-900">Routes ({props.routes.length})</h2>
            <form
              className="space-y-2.5"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await props.onAddRoute({ ...routeForm, stopIds: routeForm.stopIds.length ? routeForm.stopIds : props.stops.slice(0, 3).map((s) => s.id) });
                  setRouteForm({ code: '', name: '', shift: 'both', stopIds: [] });
                  flash('Route saved.');
                } catch (err) { fail(err); }
              }}
            >
              <div className="grid grid-cols-3 gap-2">
                <input required placeholder="Code" value={routeForm.code} onChange={(e) => setRouteForm({ ...routeForm, code: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                <input required placeholder="Route Name" value={routeForm.name} onChange={(e) => setRouteForm({ ...routeForm, name: e.target.value })} className="col-span-2 px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              </div>
              <select value={routeForm.shift} onChange={(e) => setRouteForm({ ...routeForm, shift: e.target.value as any })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="both">Morning & Afternoon</option>
                <option value="morning">Morning Only</option>
                <option value="afternoon">Afternoon Only</option>
              </select>
              <button type="submit" className="w-full py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer">Create Route</button>
            </form>
            <div className="divide-y divide-slate-100 text-xs pt-2">
              {props.routes.map((r) => (
                <div key={r.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{r.code} · {r.name}</div>
                    <div className="text-slate-500">{r.stopIds.length} stops · {r.shift}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {props.onUpdateRoute && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditRouteTarget(r);
                          setEditRouteForm({
                            code: r.code || '',
                            name: r.name || '',
                            shift: r.shift || 'both',
                            status: r.status || 'active',
                            stopIds: Array.isArray(r.stopIds) ? [...r.stopIds] : [],
                          });
                        }}
                        aria-label={`Edit ${r.code}`}
                        title="Edit route"
                        className="p-1.5 text-slate-600 hover:text-[#1D4ED8] hover:bg-blue-50 rounded cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {props.onDeleteRoute && (
                      <button type="button" onClick={() => void props.onDeleteRoute?.(r.id)} aria-label={`Delete ${r.code}`} className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* PARENTS, DRIVERS, CONDUCTORS & STAFF */}
      {section === 'people' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-base font-bold text-slate-900">Register Parent or Staff Member</h2>
            <form
              className="mt-4 grid grid-cols-1 md:grid-cols-5 gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  if (personKind === 'parent') {
                    await props.onAddParent({ fullName: personForm.fullName, phone: personForm.phone, email: personForm.extra1, address: personForm.extra2 });
                  } else if (personKind === 'driver') {
                    await props.onAddStaff('driver', {
                      fullName: personForm.fullName,
                      phone: personForm.phone,
                      licenseNo: personForm.extra1 || 'DL01-PENDING',
                      ...(personForm.extra2 ? { licenseExpiry: personForm.extra2 } : {}),
                    });
                  } else if (personKind === 'conductor') {
                    await props.onAddStaff('conductor', { fullName: personForm.fullName, phone: personForm.phone, badgeNo: personForm.extra1 || 'CND-NEW' });
                  } else {
                    await props.onAddStaff('school_staff', { fullName: personForm.fullName, phone: personForm.phone, designation: personForm.extra1 || 'Gate Officer', gateName: personForm.extra2 || 'Main Gate A' });
                  }
                  setPersonForm({ fullName: '', phone: '', extra1: '', extra2: '' });
                  flash(`${personKind.replace('_', ' ')} registered.`);
                } catch (err) { fail(err); }
              }}
            >
              <select value={personKind} onChange={(e) => setPersonKind(e.target.value as any)} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="parent">Parent</option>
                <option value="driver">Driver</option>
                <option value="conductor">Conductor</option>
                <option value="school_staff">School Gate Staff</option>
              </select>
              <input required placeholder="Full Name" value={personForm.fullName} onChange={(e) => setPersonForm({ ...personForm, fullName: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <input required placeholder="Phone (+91 ...)" value={personForm.phone} onChange={(e) => setPersonForm({ ...personForm, phone: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <div className="flex gap-1.5">
                <input placeholder={personKind === 'driver' ? 'License No' : personKind === 'conductor' ? 'Badge No' : personKind === 'school_staff' ? 'Designation' : 'Email'} value={personForm.extra1} onChange={(e) => setPersonForm({ ...personForm, extra1: e.target.value })} className="flex-1 min-w-0 px-3 py-2 text-xs border border-slate-200 rounded-lg" />
                {personKind === 'driver' && (
                  <input
                    type="date"
                    title="Driver License Expiry Date"
                    value={personForm.extra2}
                    onChange={(e) => setPersonForm({ ...personForm, extra2: e.target.value })}
                    className="w-[126px] px-2 py-2 text-[11px] border border-slate-200 rounded-lg bg-white"
                  />
                )}
              </div>
              <button type="submit" className="py-2 px-4 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer">Save</button>
            </form>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {[
              { title: `Parents (${props.parents.length})`, rows: props.parents.map((p) => ({ id: p.id, name: p.fullName, sub: `${p.phone}${p.address ? ' · ' + p.address : ''}`, badge: null as null | { label: string; cls: string } })) },
              {
                title: `Drivers (${props.drivers.length})`,
                rows: props.drivers.map((d) => {
                  let badge: null | { label: string; cls: string } = null;
                  if (d.licenseExpiry) {
                    const expMs = new Date(`${d.licenseExpiry}T23:59:59`).getTime();
                    if (Number.isFinite(expMs)) {
                      const daysLeft = Math.ceil((expMs - Date.now()) / (1000 * 60 * 60 * 24));
                      if (daysLeft < 0) {
                        badge = { label: `LICENSE EXPIRED (${d.licenseExpiry})`, cls: 'bg-red-100 text-red-800 border-red-200' };
                      } else if (daysLeft <= 30) {
                        badge = { label: `EXPIRES IN ${daysLeft}d (${d.licenseExpiry})`, cls: 'bg-amber-100 text-amber-900 border-amber-200' };
                      }
                    }
                  }
                  return {
                    id: d.id,
                    name: d.fullName,
                    sub: `${d.phone} · License ${d.licenseNo}${d.licenseExpiry ? ` · Exp ${d.licenseExpiry}` : ''}`,
                    badge,
                  };
                }),
              },
              { title: `Conductors (${props.conductors.length})`, rows: props.conductors.map((c) => ({ id: c.id, name: c.fullName, sub: `${c.phone} · ${c.badgeNo || 'Active'}`, badge: null as null | { label: string; cls: string } })) },
              { title: `Gate Staff (${props.staff.length})`, rows: props.staff.map((s) => ({ id: s.id, name: s.fullName, sub: `${s.designation} · ${s.gateName}`, badge: null as null | { label: string; cls: string } })) },
            ].map((grp) => (
              <div key={grp.title} className="bg-white border border-slate-200 rounded-xl p-5">
                <h3 className="text-sm font-semibold text-slate-900">{grp.title}</h3>
                <div className="mt-3 divide-y divide-slate-100 text-xs">
                  {grp.rows.map((r) => (
                    <div key={r.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-900">{r.name}</div>
                        <div className="text-slate-500 mt-0.5">{r.sub}</div>
                      </div>
                      {r.badge && (
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-bold shrink-0 ${r.badge.cls}`}>
                          {r.badge.label}
                        </span>
                      )}
                    </div>
                  ))}
                  {grp.rows.length === 0 && <p className="py-3 text-slate-500">None registered yet.</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TRIPS & SCHEDULING */}
      {section === 'trips' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-base font-bold text-slate-900">Schedule New Trip (Overlap-Protected)</h2>
            <form
              className="mt-4 grid grid-cols-1 md:grid-cols-4 gap-3"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await props.onCreateTrip({
                    ...tripForm,
                    busId: tripForm.busId || props.buses[0]?.id || '',
                    routeId: tripForm.routeId || props.routes[0]?.id || '',
                    driverId: tripForm.driverId || props.drivers[0]?.id || '',
                    conductorId: tripForm.conductorId || props.conductors[0]?.id || '',
                  });
                  flash('Trip scheduled cleanly.');
                } catch (err) { fail(err); }
              }}
            >
              <select value={tripForm.busId} onChange={(e) => setTripForm({ ...tripForm, busId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                {props.buses.map((b) => <option key={b.id} value={b.id}>{b.busNumber}</option>)}
              </select>
              <select value={tripForm.routeId} onChange={(e) => setTripForm({ ...tripForm, routeId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                {props.routes.map((r) => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
              </select>
              <select value={tripForm.driverId} onChange={(e) => setTripForm({ ...tripForm, driverId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                {props.drivers.map((d) => <option key={d.id} value={d.id}>{d.fullName}</option>)}
              </select>
              <select value={tripForm.conductorId} onChange={(e) => setTripForm({ ...tripForm, conductorId: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                {props.conductors.map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
              </select>
              <input type="date" value={tripForm.tripDate} onChange={(e) => setTripForm({ ...tripForm, tripDate: e.target.value })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <select value={tripForm.shift} onChange={(e) => setTripForm({ ...tripForm, shift: e.target.value as any })} className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="morning">Morning</option>
                <option value="afternoon">Afternoon</option>
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input type="time" value={tripForm.scheduledStart} onChange={(e) => setTripForm({ ...tripForm, scheduledStart: e.target.value })} className="px-2 py-2 text-xs border border-slate-200 rounded-lg" />
                <input type="time" value={tripForm.scheduledEnd} onChange={(e) => setTripForm({ ...tripForm, scheduledEnd: e.target.value })} className="px-2 py-2 text-xs border border-slate-200 rounded-lg" />
              </div>
              <button type="submit" className="py-2 px-4 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer">Schedule Trip</button>
            </form>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
                  <th className="py-3 px-4">Date & Shift</th>
                  <th className="py-3 px-4">Bus</th>
                  <th className="py-3 px-4">Route</th>
                  <th className="py-3 px-4">Window</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.trips.map((t) => (
                  <tr key={t.id}>
                    <td className="py-3 px-4 font-mono">{t.tripDate} · {t.shift}</td>
                    <td className="py-3 px-4 font-mono font-semibold">{busMap.get(t.busId)?.busNumber || t.busId}</td>
                    <td className="py-3 px-4">{routeMap.get(t.routeId)?.name || t.routeId}</td>
                    <td className="py-3 px-4 font-mono text-slate-600">{t.scheduledStart || '—'} – {t.scheduledEnd || '—'}</td>
                    <td className="py-3 px-4 font-semibold capitalize">{t.status.replace('_', ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ATTENDANCE REPORTS */}
      {section === 'attendance' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">Attendance Logs & Reports</h2>
              <p className="text-xs text-slate-500 mt-0.5">Authorized manual overrides are permanently written to Audit Logs</p>
            </div>
            <button type="button" onClick={exportAttendanceCsv} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer">
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
                  <th className="py-3 px-4">Student</th>
                  <th className="py-3 px-4">Stage</th>
                  <th className="py-3 px-4">Stop</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Verified By</th>
                  <th className="py-3 px-4">Time</th>
                  <th className="py-3 px-4 text-right">Override</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {props.attendance.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-3 px-4 font-medium text-slate-900">{ev.studentName || ev.studentId}</td>
                    <td className="py-3 px-4 capitalize">{ev.stage.replace('_', ' ')}</td>
                    <td className="py-3 px-4">{stopMap.get(ev.stopId)?.name || ev.stopId}</td>
                    <td className="py-3 px-4 font-semibold">
                      <span className={ev.status === 'confirmed' ? 'text-emerald-700' : ev.status === 'warning_wrong_stop' ? 'text-amber-700' : 'text-slate-700'}>
                        {ev.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-600">{ev.scannedByName || ev.scannedByRole}</td>
                    <td className="py-3 px-4 tabular-nums text-slate-500">{formatDateTime(ev.createdAt)}</td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={async () => {
                          await props.onManualCorrect(ev, 'corrected', 'Verified manually by transport admin');
                          flash('Attendance corrected and logged.');
                        }}
                        className="px-2.5 py-1 border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        Mark Corrected
                      </button>
                    </td>
                  </tr>
                ))}
                {props.attendance.length === 0 && (
                  <tr><td colSpan={7} className="p-8 text-center text-slate-500">No attendance scans yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ALERTS & BROADCASTS */}
      {section === 'alerts' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold text-slate-900">Broadcast Notification</h2>
            <form
              className="space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                await props.onSendBroadcast(broadcastForm.title, broadcastForm.message, broadcastForm.audience);
                setBroadcastForm({ title: '', message: '', audience: 'all_parents' });
                flash('Notification dispatched.');
              }}
            >
              <select value={broadcastForm.audience} onChange={(e) => setBroadcastForm({ ...broadcastForm, audience: e.target.value as any })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white">
                <option value="all_parents">All Parents</option>
                <option value="staff">Drivers, Conductors & Gate Staff</option>
              </select>
              <input required placeholder="Headline" value={broadcastForm.title} onChange={(e) => setBroadcastForm({ ...broadcastForm, title: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <textarea required rows={3} placeholder="Safety notice or route update..." value={broadcastForm.message} onChange={(e) => setBroadcastForm({ ...broadcastForm, message: e.target.value })} className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg" />
              <button type="submit" className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer">
                <Send className="w-3.5 h-3.5" /> Send Broadcast
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-base font-bold text-slate-900">Emergency & Incident Log ({props.alerts.length})</h2>
            <div className="mt-3 divide-y divide-slate-100 text-xs">
              {props.alerts.map((a) => (
                <div key={a.id} className="py-3 flex flex-wrap justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900">{a.type.toUpperCase()} · {a.severity} · {a.status}</div>
                    <div className="text-slate-600 mt-0.5">{a.message}</div>
                    <div className="text-slate-400 mt-0.5">{a.reportedByName} ({a.reportedByRole}) · {formatDateTime(a.createdAt)}</div>
                  </div>
                  {a.status !== 'resolved' && (
                    <button type="button" onClick={() => props.onUpdateAlert(a, 'resolved', 'Cleared by admin')} className="px-3 py-1.5 h-fit text-xs font-medium bg-emerald-700 text-white rounded-md cursor-pointer">
                      Resolve
                    </button>
                  )}
                </div>
              ))}
              {props.alerts.length === 0 && <p className="py-4 text-slate-500">No emergency alerts recorded.</p>}
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOGS */}
      {section === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200">
            <h2 className="font-display text-base font-bold text-slate-900">Immutable Security & Activity Audit Logs</h2>
            <p className="text-xs text-slate-500 mt-0.5">Append-only trail enforced by database security rules</p>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {props.auditLogs.map((l) => (
              <div key={l.id} className="px-5 py-3 flex flex-wrap justify-between gap-2">
                <div>
                  <span className="font-mono font-semibold text-slate-900">{l.action}</span>
                  <span className="text-slate-500"> · {l.actorEmail || l.actorRole}</span>
                  <div className="text-slate-700 mt-0.5">{l.summary}</div>
                </div>
                <span className="text-slate-500 tabular-nums whitespace-nowrap">{formatDateTime(l.createdAt)}</span>
              </div>
            ))}
            {props.auditLogs.length === 0 && <p className="p-8 text-center text-slate-500">No audit entries yet.</p>}
          </div>
        </div>
      )}

      {/* MAP SETTINGS */}
      {section === 'settings' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl">
          <h2 className="font-display text-base font-bold text-slate-900">OpenStreetMap & GPS Provider Settings</h2>
          <p className="text-xs text-slate-600 mt-1">
            Configure your free OpenStreetMap tile server or self-hosted OSRM routing engine. No Google Maps API key is required.
          </p>
          <form
            className="mt-5 space-y-4 text-xs"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await props.onSaveSettings(mapForm);
                flash('Map provider configuration saved.');
              } catch (err) { fail(err); }
            }}
          >
            <div>
              <label className="block font-medium text-slate-700 mb-1">Tile URL Template</label>
              <input value={mapForm.osmTileUrl} onChange={(e) => setMapForm({ ...mapForm, osmTileUrl: e.target.value })} className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Attribution Notice</label>
              <input value={mapForm.osmAttribution} onChange={(e) => setMapForm({ ...mapForm, osmAttribution: e.target.value })} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">OSRM Routing Endpoint</label>
              <input value={mapForm.osrmBaseUrl} onChange={(e) => setMapForm({ ...mapForm, osrmBaseUrl: e.target.value })} className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block font-medium text-slate-700 mb-1">GPS Update Interval (sec)</label>
                <input type="number" min="3" max="60" value={mapForm.gpsIntervalSec} onChange={(e) => setMapForm({ ...mapForm, gpsIntervalSec: e.target.value })} className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Stale GPS Threshold (sec)</label>
                <input type="number" min="15" max="300" value={mapForm.staleThresholdSec} onChange={(e) => setMapForm({ ...mapForm, staleThresholdSec: e.target.value })} className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg" />
              </div>
            </div>
            <button type="submit" className="px-5 py-2.5 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer">Save Settings</button>
          </form>
        </div>
      )}

      {/* QR Code Modal */}
      {qrStudent && (
        <QrCodeModal
          student={qrStudent}
          bus={busMap.get(qrStudent.busId)}
          token={qrStudent.qrTokenId ? tokenMap.get(qrStudent.qrTokenId) : undefined}
          onClose={() => setQrStudent(null)}
          onRegenerate={async (stu) => {
            await props.onRegenerateQr(stu);
            flash(`Rotated QR token for ${stu.fullName}`);
          }}
          onRevoke={async (tok, reason) => {
            await props.onRevokeQr(tok, reason);
            flash('QR pass revoked.');
          }}
        />
      )}

      {/* Student Reassign Modal */}
      {reassignTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">Change Bus — {reassignTarget.fullName}</h3>
            <p className="text-xs text-slate-600">Updates the parent live app automatically and preserves historical attendance.</p>
            <div className="space-y-3 text-xs">
              <select value={reForm.newBusId} onChange={(e) => setReForm({ ...reForm, newBusId: e.target.value })} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                {props.buses.map((b) => <option key={b.id} value={b.id}>{b.busNumber}</option>)}
              </select>
              <select value={reForm.newRouteId} onChange={(e) => setReForm({ ...reForm, newRouteId: e.target.value })} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                {props.routes.map((r) => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
              </select>
              <select value={reForm.newPickupStopId} onChange={(e) => setReForm({ ...reForm, newPickupStopId: e.target.value, newDropStopId: e.target.value })} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                {props.stops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <select value={reForm.effectiveMode} onChange={(e) => setReForm({ ...reForm, effectiveMode: e.target.value as any })} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                <option value="immediate">Effective Immediately</option>
                <option value="next_trip">Effective From Next Trip</option>
              </select>
              <input placeholder="Reason (shown to parent)" value={reForm.reason} onChange={(e) => setReForm({ ...reForm, reason: e.target.value })} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setReassignTarget(null)} className="px-4 py-2 text-xs border border-slate-200 rounded-lg cursor-pointer">Cancel</button>
              <button
                type="button"
                onClick={async () => {
                  await props.onReassignStudent({ student: reassignTarget, ...reForm });
                  setReassignTarget(null);
                  flash(`Reassigned ${reassignTarget.fullName} and notified parent.`);
                }}
                className="px-4 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg cursor-pointer"
              >
                Save & Notify Parent
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Bus Modal */}
      {editBusTarget && props.onUpdateBus && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingFleet(true);
              try {
                await props.onUpdateBus?.(editBusTarget.id, {
                  busNumber: editBusForm.busNumber,
                  registrationNo: editBusForm.registrationNo,
                  capacity: Number(editBusForm.capacity),
                  model: editBusForm.model,
                  routeId: editBusForm.routeId,
                  status: editBusForm.status,
                });
                setEditBusTarget(null);
                flash(`Updated bus ${editBusForm.busNumber.toUpperCase()}.`);
              } catch (err) {
                fail(err);
              } finally {
                setSavingFleet(false);
              }
            }}
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4"
          >
            <h3 className="font-display text-base font-bold text-slate-900">Edit Bus</h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Bus Number</label>
                <input required value={editBusForm.busNumber} onChange={(e) => setEditBusForm((f) => ({ ...f, busNumber: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Registration No</label>
                <input required value={editBusForm.registrationNo} onChange={(e) => setEditBusForm((f) => ({ ...f, registrationNo: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Capacity</label>
                  <input required type="number" min="5" max="120" value={editBusForm.capacity} onChange={(e) => setEditBusForm((f) => ({ ...f, capacity: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Status</label>
                  <select value={editBusForm.status} onChange={(e) => setEditBusForm((f) => ({ ...f, status: e.target.value as Bus['status'] }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                    <option value="active">Active</option>
                    <option value="idle">Idle</option>
                    <option value="maintenance">Maintenance</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Model</label>
                <input value={editBusForm.model} onChange={(e) => setEditBusForm((f) => ({ ...f, model: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Assigned Route</label>
                <select value={editBusForm.routeId} onChange={(e) => setEditBusForm((f) => ({ ...f, routeId: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                  <option value="">Unassigned</option>
                  {props.routes.map((r) => (
                    <option key={r.id} value={r.id}>{r.code} · {r.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditBusTarget(null)} className="px-4 py-2 text-xs border border-slate-200 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={savingFleet} className="px-4 py-2 text-xs font-semibold bg-[#0F172A] text-amber-400 rounded-lg cursor-pointer disabled:opacity-60">
                {savingFleet ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Stop Modal */}
      {editStopTarget && props.onUpdateStop && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingFleet(true);
              try {
                await props.onUpdateStop?.(editStopTarget.id, {
                  code: editStopForm.code,
                  name: editStopForm.name,
                  landmark: editStopForm.landmark,
                  lat: Number(editStopForm.lat),
                  lng: Number(editStopForm.lng),
                  scheduledMorningTime: editStopForm.scheduledMorningTime,
                  scheduledAfternoonTime: editStopForm.scheduledAfternoonTime,
                });
                setEditStopTarget(null);
                flash(`Updated stop ${editStopForm.name}.`);
              } catch (err) {
                fail(err);
              } finally {
                setSavingFleet(false);
              }
            }}
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4"
          >
            <h3 className="font-display text-base font-bold text-slate-900">Edit Bus Stop</h3>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Code</label>
                  <input required value={editStopForm.code} onChange={(e) => setEditStopForm((f) => ({ ...f, code: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
                </div>
                <div className="col-span-2">
                  <label className="block font-semibold text-slate-600 mb-1">Stop Name</label>
                  <input required value={editStopForm.name} onChange={(e) => setEditStopForm((f) => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Landmark</label>
                <input value={editStopForm.landmark} onChange={(e) => setEditStopForm((f) => ({ ...f, landmark: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Latitude</label>
                  <input required type="number" step="any" value={editStopForm.lat} onChange={(e) => setEditStopForm((f) => ({ ...f, lat: e.target.value }))} className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Longitude</label>
                  <input required type="number" step="any" value={editStopForm.lng} onChange={(e) => setEditStopForm((f) => ({ ...f, lng: e.target.value }))} className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Morning Time</label>
                  <input placeholder="07:15" value={editStopForm.scheduledMorningTime} onChange={(e) => setEditStopForm((f) => ({ ...f, scheduledMorningTime: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Afternoon Time</label>
                  <input placeholder="14:20" value={editStopForm.scheduledAfternoonTime} onChange={(e) => setEditStopForm((f) => ({ ...f, scheduledAfternoonTime: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditStopTarget(null)} className="px-4 py-2 text-xs border border-slate-200 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={savingFleet} className="px-4 py-2 text-xs font-semibold bg-[#0F172A] text-amber-400 rounded-lg cursor-pointer disabled:opacity-60">
                {savingFleet ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Route Modal */}
      {editRouteTarget && props.onUpdateRoute && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingFleet(true);
              try {
                await props.onUpdateRoute?.(editRouteTarget.id, {
                  code: editRouteForm.code,
                  name: editRouteForm.name,
                  shift: editRouteForm.shift,
                  status: editRouteForm.status,
                  stopIds: editRouteForm.stopIds,
                });
                setEditRouteTarget(null);
                flash(`Updated route ${editRouteForm.code.toUpperCase()}.`);
              } catch (err) {
                fail(err);
              } finally {
                setSavingFleet(false);
              }
            }}
            className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <h3 className="font-display text-base font-bold text-slate-900">Edit Route</h3>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Code</label>
                  <input required value={editRouteForm.code} onChange={(e) => setEditRouteForm((f) => ({ ...f, code: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
                </div>
                <div className="col-span-2">
                  <label className="block font-semibold text-slate-600 mb-1">Route Name</label>
                  <input required value={editRouteForm.name} onChange={(e) => setEditRouteForm((f) => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Shift</label>
                  <select value={editRouteForm.shift} onChange={(e) => setEditRouteForm((f) => ({ ...f, shift: e.target.value as Route['shift'] }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                    <option value="both">Morning & Afternoon</option>
                    <option value="morning">Morning Only</option>
                    <option value="afternoon">Afternoon Only</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Status</label>
                  <select value={editRouteForm.status} onChange={(e) => setEditRouteForm((f) => ({ ...f, status: e.target.value as Route['status'] }))} className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white">
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Stops on Route ({editRouteForm.stopIds.length})</label>
                <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {props.stops.length === 0 ? (
                    <div className="p-3 text-slate-500">No stops registered yet.</div>
                  ) : (
                    props.stops.map((st) => {
                      const checked = editRouteForm.stopIds.includes(st.id);
                      return (
                        <label key={st.id} className="flex items-center gap-2 px-3 py-2 hover:bg-slate-50 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setEditRouteForm((f) => ({
                                ...f,
                                stopIds: e.target.checked
                                  ? [...f.stopIds, st.id].slice(0, 30)
                                  : f.stopIds.filter((id) => id !== st.id),
                              }));
                            }}
                          />
                          <span className="truncate">{st.code} · {st.name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditRouteTarget(null)} className="px-4 py-2 text-xs border border-slate-200 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={savingFleet} className="px-4 py-2 text-xs font-semibold bg-[#0F172A] text-amber-400 rounded-lg cursor-pointer disabled:opacity-60">
                {savingFleet ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
