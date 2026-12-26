import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Building2,
  BusFront,
  CheckCircle2,
  ClipboardList,
  Database,
  Edit3,
  Eye,
  EyeOff,
  FileBarChart2,
  Globe2,
  History,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  User as UserIcon,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  approveRegistrationRequest,
  bootstrapSuperAdmin,
  createManagedUser,
  createSchoolWithPrincipal,
  createServerBackup,
  fetchRegistrationRequests,
  fetchSuperAdminOverview,
  fetchSuperAdminStatus,
  fetchSystemAuditLogs,
  listServerBackups,
  loginAsSuperAdmin,
  logoutSession,
  rejectRegistrationRequest,
  restoreServerBackup,
  savePlatformSettings,
  updateManagedSchool,
  updateManagedUser,
  type AuthUser,
  type BackupMetadata,
  type BackupRestoreResponse,
  type ManagedSchool,
  type PlatformAuditLogItem,
  type PlatformSettings,
  type SchoolRegistrationRequestItem,
  type SuperAdminOverview,
} from '../lib/authClient.ts';
import { BRAND } from '../config/brand.ts';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';
import { ChangePasswordModal } from './ChangePasswordModal.tsx';
import { LiveBusMap } from './LiveBusMap.tsx';
import { SchoolBusMapMarker } from './map/SchoolBusMapMarker.tsx';
import { formatRelativeTime, getGpsFreshness } from '../lib/geo.ts';
import type { AppSetting, Bus, LiveGpsPacket, Route, Stop } from '../types/models.ts';

type SuperTab = 'overview' | 'requests' | 'schools' | 'reports' | 'settings' | 'backups' | 'audit';

interface SuperAdminPortalProps {
  currentUser: AuthUser | null;
  livePackets?: Record<string, LiveGpsPacket>;
  buses?: Bus[];
  routes?: Route[];
  stops?: Stop[];
  settings?: AppSetting | null;
  onAuthenticated: (user: AuthUser) => void;
  onUserUpdated: (user: AuthUser) => void;
  onLoggedOut: () => void;
  onExitToPublicLogin: () => void;
}

function generateStrongTempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$';
  const buf = new Uint32Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

const PLAN_DEFAULTS = {
  starter: { maxBuses: 5, maxStudents: 250, fee: 2999 },
  standard: { maxBuses: 20, maxStudents: 1200, fee: 7999 },
  enterprise: { maxBuses: 100, maxStudents: 10000, fee: 19999 },
} as const;

const NAV_ITEMS: { id: SuperTab; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: 'Platform Overview', icon: LayoutDashboard },
  { id: 'requests', label: 'Registration Requests', icon: ClipboardList },
  { id: 'schools', label: 'School Management', icon: Building2 },
  { id: 'reports', label: 'School-Wise Reports', icon: FileBarChart2 },
  { id: 'settings', label: 'Platform & Map Settings', icon: Globe2 },
  { id: 'backups', label: 'Backup & Restore', icon: Database },
  { id: 'audit', label: 'System Audit Logs', icon: History },
];

export function SuperAdminPortal({
  currentUser,
  livePackets = {},
  buses = [],
  routes = [],
  stops = [],
  settings = null,
  onAuthenticated,
  onUserUpdated,
  onLoggedOut,
  onExitToPublicLogin,
}: SuperAdminPortalProps) {
  const isSuperAuthed = currentUser?.role === 'super_admin';

  // Gate state
  const [statusLoading, setStatusLoading] = useState(!isSuperAuthed);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [gateMode, setGateMode] = useState<'login' | 'setup'>('login');
  const [loginUserId, setLoginUserId] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [setupUserId, setSetupUserId] = useState('superadmin');
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [gateBusy, setGateBusy] = useState(false);
  const [gateError, setGateError] = useState('');

  // Authenticated state
  const [activeTab, setActiveTab] = useState<SuperTab>('overview');
  const [overview, setOverview] = useState<SuperAdminOverview | null>(null);
  const [logs, setLogs] = useState<PlatformAuditLogItem[]>([]);
  const [auditSchoolFilter, setAuditSchoolFilter] = useState('');
  const [mapSchoolFilter, setMapSchoolFilter] = useState<string>('all');
  const [mapSelectedBusId, setMapSelectedBusId] = useState<string | null>(null);
  const [reportFilter, setReportFilter] = useState<'all' | 'active' | 'inactive' | 'suspended'>('all');
  const [schoolSearch, setSchoolSearch] = useState('');
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showChangePassword, setShowChangePassword] = useState(false);

  // Create school form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [creatingSchool, setCreatingSchool] = useState(false);
  const [schoolForm, setSchoolForm] = useState({
    name: '',
    code: '',
    address: '',
    city: '',
    state: '',
    contactNumber: '',
    email: '',
    logoUrl: '',
    principalName: '',
    principalEmail: '',
    principalUserId: '',
    principalPassword: '',
    plan: 'standard' as 'starter' | 'standard' | 'enterprise',
  });
  const [showPrincipalPass, setShowPrincipalPass] = useState(false);

  // Direct Principal password update modal state (never echoed in plain text)
  const [passwordSchool, setPasswordSchool] = useState<ManagedSchool | null>(null);
  const [principalNewPassword, setPrincipalNewPassword] = useState('');
  const [showPrincipalNewPass, setShowPrincipalNewPass] = useState(false);
  const [savingPrincipalPass, setSavingPrincipalPass] = useState(false);

  // Edit school drawer/modal
  const [editingSchool, setEditingSchool] = useState<ManagedSchool | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editForm, setEditForm] = useState({
    name: '',
    code: '',
    address: '',
    city: '',
    state: '',
    contactNumber: '',
    email: '',
    logoUrl: '',
    principalName: '',
    principalEmail: '',
    status: 'active' as 'active' | 'inactive' | 'suspended',
    plan: 'standard' as 'starter' | 'standard' | 'enterprise',
    subscriptionStatus: 'active' as 'active' | 'trial' | 'past_due' | 'cancelled',
    maxBuses: 20,
    maxStudents: 1200,
    monthlyFeeInr: 7999,
    renewalDate: '',
  });

  // Platform settings draft
  const [settingsDraft, setSettingsDraft] = useState<PlatformSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // School registration requests state
  const [requests, setRequests] = useState<SchoolRegistrationRequestItem[]>([]);
  const [requestBusyId, setRequestBusyId] = useState<string | null>(null);
  const [requestPlanById, setRequestPlanById] = useState<Record<string, 'starter' | 'standard' | 'enterprise'>>({});
  const [requestNoteById, setRequestNoteById] = useState<Record<string, string>>({});

  // Backup & Restore state
  const [backups, setBackups] = useState<BackupMetadata[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<BackupMetadata | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [lastRestoreResult, setLastRestoreResult] = useState<BackupRestoreResponse | null>(null);

  // Create School Owner modal state
  const [ownerSchool, setOwnerSchool] = useState<ManagedSchool | null>(null);
  const [ownerForm, setOwnerForm] = useState({
    userId: '',
    displayName: '',
    email: '',
    phone: '',
    password: '',
  });
  const [showOwnerPass, setShowOwnerPass] = useState(false);
  const [savingOwner, setSavingOwner] = useState(false);

  useEffect(() => {
    if (isSuperAuthed) return;
    let active = true;
    setStatusLoading(true);
    fetchSuperAdminStatus()
      .then((res) => {
        if (!active) return;
        setNeedsSetup(res.needsSetup);
        setGateMode(res.needsSetup ? 'setup' : 'login');
      })
      .catch(() => {
        if (!active) return;
        setGateError('Unable to reach Platform Owner authentication service.');
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isSuperAuthed]);

  const loadOverview = useCallback(async () => {
    if (!isSuperAuthed) return;
    setLoadingData(true);
    setError('');
    try {
      const data = await fetchSuperAdminOverview();
      setOverview(data);
      setSettingsDraft(data.platformSettings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load platform overview.');
    } finally {
      setLoadingData(false);
    }
  }, [isSuperAuthed]);

  const loadLogs = useCallback(
    async (schoolFilter = auditSchoolFilter) => {
      if (!isSuperAuthed) return;
      try {
        const list = await fetchSystemAuditLogs(schoolFilter || undefined);
        setLogs(list);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load system audit logs.');
      }
    },
    [isSuperAuthed, auditSchoolFilter]
  );

  const loadRequests = useCallback(async () => {
    if (!isSuperAuthed) return;
    try {
      const list = await fetchRegistrationRequests();
      setRequests(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load school registration requests.');
    }
  }, [isSuperAuthed]);

  const loadBackups = useCallback(async () => {
    if (!isSuperAuthed) return;
    setBackupsLoading(true);
    try {
      const list = await listServerBackups();
      setBackups(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load server backups.');
    } finally {
      setBackupsLoading(false);
    }
  }, [isSuperAuthed]);

  useEffect(() => {
    if (!isSuperAuthed) return;
    void loadOverview();
    void loadLogs('');
    void loadRequests();
    void loadBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuperAuthed]);

  const handleSuperLogin = async (e: FormEvent) => {
    e.preventDefault();
    setGateError('');
    if (!loginUserId.trim() || !loginPassword) {
      setGateError('Enter both your Super Admin User ID and password.');
      return;
    }
    setGateBusy(true);
    try {
      const user = await loginAsSuperAdmin(loginUserId.trim(), loginPassword);
      setLoginPassword('');
      onAuthenticated(user);
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Invalid Super Admin credentials.');
    } finally {
      setGateBusy(false);
    }
  };

  const handleSuperSetup = async (e: FormEvent) => {
    e.preventDefault();
    setGateError('');
    if (setupPassword.length < 10) {
      setGateError('Super Admin password must be at least 10 characters.');
      return;
    }
    if (setupPassword !== setupConfirm) {
      setGateError('Passwords do not match.');
      return;
    }
    setGateBusy(true);
    try {
      const user = await bootstrapSuperAdmin({
        userId: setupUserId.trim(),
        displayName: setupName.trim(),
        password: setupPassword,
        email: setupEmail.trim() || undefined,
      });
      setNeedsSetup(false);
      setSetupPassword('');
      setSetupConfirm('');
      onAuthenticated(user);
    } catch (err) {
      setGateError(err instanceof Error ? err.message : 'Could not initialize Super Admin account.');
    } finally {
      setGateBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await logoutSession();
    } catch {
      // Clear local state regardless
    }
    setOverview(null);
    setLogs([]);
    setRequests([]);
    onLoggedOut();
  };

  const handleApproveRequest = async (reqItem: SchoolRegistrationRequestItem) => {
    setError('');
    setNotice('');
    setRequestBusyId(reqItem.requestId);
    try {
      const plan = requestPlanById[reqItem.requestId] || 'standard';
      const note = requestNoteById[reqItem.requestId]?.trim() || undefined;
      const res = await approveRegistrationRequest(reqItem.requestId, {
        plan,
        reviewNote: note,
      });
      setNotice(
        `Approved "${res.school.name}" (${res.school.code}). Principal account "${res.principal.userId}" is now active.`
      );
      await Promise.all([loadOverview(), loadLogs(), loadRequests()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve school registration request.');
    } finally {
      setRequestBusyId(null);
    }
  };

  const handleRejectRequest = async (reqItem: SchoolRegistrationRequestItem) => {
    setError('');
    setNotice('');
    setRequestBusyId(reqItem.requestId);
    try {
      const note = requestNoteById[reqItem.requestId]?.trim() || undefined;
      await rejectRegistrationRequest(reqItem.requestId, note);
      setNotice(`Rejected registration request for "${reqItem.schoolName}".`);
      await Promise.all([loadOverview(), loadLogs(), loadRequests()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reject school registration request.');
    } finally {
      setRequestBusyId(null);
    }
  };

  const handleCreateSchool = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setCreatingSchool(true);
    try {
      const res = await createSchoolWithPrincipal({
        name: schoolForm.name.trim(),
        code: schoolForm.code.trim().toUpperCase(),
        address: schoolForm.address.trim(),
        city: schoolForm.city.trim(),
        state: schoolForm.state.trim(),
        contactNumber: schoolForm.contactNumber.trim(),
        email: schoolForm.email.trim() || undefined,
        logoUrl: schoolForm.logoUrl.trim() || undefined,
        principalName: schoolForm.principalName.trim(),
        principalEmail: schoolForm.principalEmail.trim(),
        principalUserId: schoolForm.principalUserId.trim(),
        principalPassword: schoolForm.principalPassword,
        plan: schoolForm.plan,
      });

      setNotice(
        `School "${res.school.name}" (${res.school.code}) created with Principal User ID "${res.principal.userId}". Password is stored securely hashed and hidden.`
      );
      await Promise.all([loadOverview(), loadLogs()]);

      setSchoolForm({
        name: '',
        code: '',
        address: '',
        city: '',
        state: '',
        contactNumber: '',
        email: '',
        logoUrl: '',
        principalName: '',
        principalEmail: '',
        principalUserId: '',
        principalPassword: '',
        plan: 'standard',
      });
      setShowCreateForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register school.');
    } finally {
      setCreatingSchool(false);
    }
  };

  const openEditSchool = (school: ManagedSchool) => {
    setEditingSchool(school);
    setEditForm({
      name: school.name,
      code: school.code,
      address: school.address,
      city: school.city,
      state: school.state,
      contactNumber: school.contactNumber,
      email: school.email || '',
      logoUrl: school.logoUrl || '',
      principalName: school.principalName,
      principalEmail: school.principalEmail || '',
      status: school.status,
      plan: school.subscription?.plan || 'standard',
      subscriptionStatus: school.subscription?.status || 'active',
      maxBuses: school.subscription?.maxBuses ?? 20,
      maxStudents: school.subscription?.maxStudents ?? 1200,
      monthlyFeeInr: school.subscription?.monthlyFeeInr ?? 7999,
      renewalDate: school.subscription?.renewalDate || '',
    });
  };

  const handleSaveSchoolEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingSchool) return;
    setEditSaving(true);
    setError('');
    setNotice('');
    try {
      const updated = await updateManagedSchool(editingSchool.schoolId, {
        ...editForm,
        maxBuses: Number(editForm.maxBuses),
        maxStudents: Number(editForm.maxStudents),
        monthlyFeeInr: Number(editForm.monthlyFeeInr),
      });
      setEditingSchool(null);
      setNotice(`Updated "${updated.name}" (${updated.status}).`);
      await Promise.all([loadOverview(), loadLogs()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update school.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleQuickToggleStatus = async (school: ManagedSchool) => {
    const nextStatus = school.status === 'active' ? 'inactive' : 'active';
    setError('');
    setNotice('');
    try {
      await updateManagedSchool(school.schoolId, { status: nextStatus });
      setNotice(
        nextStatus === 'active'
          ? `"${school.name}" reactivated.`
          : `"${school.name}" deactivated and all active school sessions revoked.`
      );
      await Promise.all([loadOverview(), loadLogs()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update school status.');
    }
  };

  const openPrincipalPasswordModal = (school: ManagedSchool) => {
    setError('');
    setNotice('');
    setPasswordSchool(school);
    setPrincipalNewPassword('');
    setShowPrincipalNewPass(false);
  };

  const closePrincipalPasswordModal = () => {
    setPasswordSchool(null);
    setPrincipalNewPassword('');
    setShowPrincipalNewPass(false);
  };

  const handleSetPrincipalPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!passwordSchool) return;
    setError('');
    setNotice('');
    if (principalNewPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setSavingPrincipalPass(true);
    try {
      await updateManagedUser(passwordSchool.principalUserId, {
        newPassword: principalNewPassword,
        mustChangePassword: false,
      });
      const updatedUserId = passwordSchool.principalUserId;
      const updatedSchoolName = passwordSchool.name;
      closePrincipalPasswordModal();
      setNotice(
        `Password updated securely for Principal "${updatedUserId}" (${updatedSchoolName}). Stored hashed; active sessions revoked.`
      );
      await loadLogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update Principal password.');
    } finally {
      setSavingPrincipalPass(false);
    }
  };

  const handleSavePlatformSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settingsDraft) return;
    setSavingSettings(true);
    setError('');
    setNotice('');
    try {
      const saved = await savePlatformSettings(settingsDraft);
      setSettingsDraft(saved);
      setOverview((prev) => (prev ? { ...prev, platformSettings: saved } : prev));
      setNotice('Global platform and map provider settings saved.');
      await loadLogs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save platform settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCreateBackup = async () => {
    setError('');
    setNotice('');
    setCreatingBackup(true);
    try {
      const res = await createServerBackup();
      setNotice(`Backup created: ${res.backupFile} (${res.storesIncluded.join(', ')})`);
      await Promise.all([loadBackups(), loadLogs()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup creation failed.');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    setError('');
    setNotice('');
    setRestoringBackup(true);
    try {
      const res = await restoreServerBackup(restoreTarget.backupFile);
      setLastRestoreResult(res);
      setRestoreTarget(null);
      setNotice(
        `Restored from ${res.restoredFrom}. Safety pre-restore snapshot saved as ${res.preRestoreSafetyBackup}.`
      );
      await Promise.all([loadBackups(), loadOverview(), loadLogs()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backup restore failed.');
    } finally {
      setRestoringBackup(false);
    }
  };

  const openOwnerModal = (school: ManagedSchool) => {
    setError('');
    setNotice('');
    setOwnerSchool(school);
    setOwnerForm({
      userId: `owner.${school.code.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12)}`,
      displayName: '',
      email: school.email || '',
      phone: school.contactNumber || '',
      password: '',
    });
    setShowOwnerPass(false);
  };

  const handleCreateSchoolOwner = async (e: FormEvent) => {
    e.preventDefault();
    if (!ownerSchool) return;
    if (ownerForm.password.length < 8) {
      setError('School Owner password must be at least 8 characters.');
      return;
    }
    setSavingOwner(true);
    setError('');
    setNotice('');
    try {
      const created = await createManagedUser({
        userId: ownerForm.userId.trim(),
        displayName: ownerForm.displayName.trim(),
        role: 'school_owner',
        schoolId: ownerSchool.schoolId,
        password: ownerForm.password,
        email: ownerForm.email.trim() || undefined,
        phone: ownerForm.phone.trim() || undefined,
        mustChangePassword: false,
      });
      setOwnerSchool(null);
      setNotice(
        `School Owner "${created.userId}" created for "${ownerSchool.name}". Owner holds permanent control over school records and can manage Principals.`
      );
      await Promise.all([loadOverview(), loadLogs()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create School Owner account.');
    } finally {
      setSavingOwner(false);
    }
  };

  const schools = overview?.schools || [];

  const filteredSchools = useMemo(() => {
    const q = schoolSearch.trim().toLowerCase();
    if (!q) return schools;
    return schools.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q) ||
        s.city.toLowerCase().includes(q) ||
        s.principalName.toLowerCase().includes(q) ||
        s.principalUserId.toLowerCase().includes(q)
    );
  }, [schools, schoolSearch]);

  const reportSchools = useMemo(() => {
    if (reportFilter === 'all') return schools;
    return schools.filter((s) => s.status === reportFilter);
  }, [schools, reportFilter]);

  const chartData = useMemo(
    () =>
      schools.slice(0, 10).map((s) => ({
        name: s.code || s.name.slice(0, 10),
        Students: s.counts.students,
        Buses: s.counts.buses,
        Crew: s.counts.drivers + s.counts.conductors,
      })),
    [schools]
  );

  const mapFilteredBuses = useMemo(
    () =>
      mapSchoolFilter === 'all'
        ? buses
        : buses.filter((b) => b.schoolId === mapSchoolFilter),
    [buses, mapSchoolFilter]
  );

  const mapFilteredRoutes = useMemo(
    () =>
      mapSchoolFilter === 'all'
        ? routes
        : routes.filter((r) => r.schoolId === mapSchoolFilter),
    [routes, mapSchoolFilter]
  );

  const mapFilteredStops = useMemo(
    () =>
      mapSchoolFilter === 'all'
        ? stops
        : stops.filter((s) => s.schoolId === mapSchoolFilter),
    [stops, mapSchoolFilter]
  );

  const mapSchoolName = useMemo(() => {
    if (mapSchoolFilter === 'all') return 'All TrackMyBus Schools';
    return schools.find((s) => s.schoolId === mapSchoolFilter)?.name;
  }, [schools, mapSchoolFilter]);

  // Protected Super Admin Login / One-Time Setup Gate
  if (!isSuperAuthed) {
    return (
      <div className="relative min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 py-8 overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none fixed top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-[#1E3A8A] via-[#FACC15] to-[#1D4ED8]"
        />
        <div className="relative z-10 w-full max-w-[440px]">
          <div className="flex flex-col items-center text-center mb-6">
            <div className="rounded-3xl bg-white p-2.5 shadow-[0_14px_38px_-12px_rgba(30,58,138,0.20)] ring-1 ring-blue-100">
              <TrackMyBusLogo size={68} />
            </div>
            <h1 className="mt-4 font-display text-2xl font-bold tracking-tight text-[#1E3A8A]">
              {BRAND.name} Platform Console
            </h1>
            <p className="mt-1 text-xs font-medium text-slate-600">
              Protected Owner Access · Multi-School Administration
            </p>
          </div>

          <div className="rounded-2xl bg-white border border-slate-200 shadow-[0_20px_50px_-20px_rgba(30,58,138,0.16)] p-6 sm:p-7">
            <div className="mb-4 flex items-center gap-2 text-xs font-semibold text-[#1E3A8A]">
              <ShieldCheck className="w-4 h-4 text-[#1D4ED8]" />
              {gateMode === 'setup'
                ? 'One-Time Platform Owner Initialization'
                : 'Super Admin Authentication'}
            </div>

            {gateError && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{gateError}</span>
              </div>
            )}

            {statusLoading ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Verifying protected route status...
              </div>
            ) : gateMode === 'setup' && needsSetup ? (
              <form onSubmit={handleSuperSetup} className="space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  No Platform Owner account exists yet. Create the primary Super Admin credentials below. This setup screen locks automatically once saved.
                </p>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Super Admin User ID
                  </label>
                  <input
                    type="text"
                    required
                    value={setupUserId}
                    onChange={(e) => setSetupUserId(e.target.value)}
                    placeholder="superadmin"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    placeholder="Platform Owner"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    type="email"
                    value={setupEmail}
                    onChange={(e) => setSetupEmail(e.target.value)}
                    placeholder="owner@trackmybus.in"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Strong Password (min 10 chars)
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      placeholder="Create a strong owner password"
                      className="w-full rounded-xl border border-slate-300 pl-3.5 pr-11 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Confirm Password
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={setupConfirm}
                    onChange={(e) => setSetupConfirm(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={gateBusy}
                  className="w-full rounded-xl bg-[#1E3A8A] hover:bg-[#1D4ED8] text-white font-semibold text-sm py-3 disabled:opacity-60 cursor-pointer"
                >
                  {gateBusy ? 'Creating Owner Account...' : 'Create Super Admin & Open Console'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleSuperLogin} className="space-y-4">
                <div>
                  <label
                    htmlFor="sa-user-id"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Super Admin User ID
                  </label>
                  <div className="relative">
                    <UserIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      id="sa-user-id"
                      type="text"
                      autoComplete="username"
                      value={loginUserId}
                      onChange={(e) => setLoginUserId(e.target.value)}
                      placeholder="Enter Super Admin ID"
                      className="w-full rounded-xl border border-slate-300 pl-10 pr-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor="sa-password"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      id="sa-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Enter owner password"
                      className="w-full rounded-xl border border-slate-300 pl-10 pr-11 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={gateBusy}
                  className="w-full rounded-xl bg-[#1E3A8A] hover:bg-[#1D4ED8] text-white font-semibold text-sm py-3 disabled:opacity-60 cursor-pointer"
                >
                  {gateBusy ? 'Authenticating...' : 'Sign In to Platform Console'}
                </button>
              </form>
            )}
          </div>

          <div className="mt-5 text-center">
            <button
              type="button"
              onClick={onExitToPublicLogin}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-[#1D4ED8] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to School Login
            </button>
          </div>
        </div>
      </div>
    );
  }

  const totals = overview?.totals || {
    totalSchools: 0,
    activeSchools: 0,
    totalStudents: 0,
    totalBuses: 0,
    totalDrivers: 0,
    totalConductors: 0,
    totalRoutes: 0,
    activeTrips: 0,
    openAlerts: 0,
    totalUserAccounts: 0,
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {currentUser && (currentUser.mustChangePassword || showChangePassword) && (
        <ChangePasswordModal
          user={currentUser}
          forced={currentUser.mustChangePassword}
          onSuccess={(updated) => {
            onUserUpdated(updated);
            setShowChangePassword(false);
            setNotice('Platform Owner password updated securely.');
          }}
          onClose={() => setShowChangePassword(false)}
        />
      )}

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-4 flex items-center border-b border-slate-200">
          <TrackMyBusLogo size={34} withWordmark wordmarkClassName="text-base" />
        </div>
        <div className="px-4 py-3 border-b border-slate-100 bg-blue-50/50">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#1E3A8A] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[#1D4ED8]" />
            Platform Owner
          </div>
          <div className="text-xs text-slate-600 mt-0.5">Centralized Multi-School Control</div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const pendingCount =
              item.id === 'requests'
                ? overview?.totals.pendingRegistrationRequests ??
                  requests.filter((r) => r.status === 'pending').length
                : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-sm font-medium rounded-lg transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1D4ED8] text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {pendingCount > 0 && (
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${
                      active ? 'bg-white text-[#1D4ED8]' : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {currentUser?.displayName || 'Platform Owner'}
              </div>
              <div className="text-[11px] text-slate-500 font-mono truncate">
                {currentUser?.userId || 'superadmin'}
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="p-2 text-slate-500 hover:text-red-600 rounded-lg hover:bg-red-50 cursor-pointer"
              title="Logout"
              aria-label="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setShowChangePassword(true)}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
          >
            <KeyRound className="w-3 h-3" />
            Change Password
          </button>
          <button
            type="button"
            onClick={onExitToPublicLogin}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-[#1D4ED8] bg-blue-50/70 border border-blue-100 rounded-lg hover:bg-blue-50 cursor-pointer"
          >
            <ArrowLeft className="w-3 h-3" />
            Public School Login
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <div className="lg:hidden">
              <TrackMyBusLogo size={30} />
            </div>
            <div>
              <h1 className="font-display text-base font-bold text-slate-900 truncate">
                {NAV_ITEMS.find((i) => i.id === activeTab)?.label}
              </h1>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void loadOverview();
                void loadLogs();
                void loadRequests();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="lg:hidden px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Logout
            </button>
          </div>
        </header>

        {/* Mobile Tab Strip */}
        <div className="lg:hidden bg-white border-b border-slate-200 px-3 py-2 flex gap-1.5 overflow-x-auto">
          {NAV_ITEMS.map((item) => {
            const pendingCount =
              item.id === 'requests'
                ? overview?.totals.pendingRegistrationRequests ??
                  requests.filter((r) => r.status === 'pending').length
                : 0;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5 ${
                  activeTab === item.id
                    ? 'bg-[#1D4ED8] text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                <span>{item.label}</span>
                {pendingCount > 0 && (
                  <span
                    className={`px-1.5 py-0.5 text-[10px] font-bold rounded ${
                      activeTab === item.id ? 'bg-white text-[#1D4ED8]' : 'bg-amber-200 text-amber-900'
                    }`}
                  >
                    {pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto space-y-6">
          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="flex items-start justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{notice}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice('')}
                className="text-emerald-700 font-semibold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* OVERVIEW TAB */}
          {activeTab === 'overview' && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  {
                    label: 'Registered Schools',
                    value: totals.totalSchools,
                    sub: `${totals.activeSchools} active`,
                    icon: Building2,
                    tint: 'text-[#1D4ED8] bg-blue-50',
                  },
                  {
                    label: 'Total Students',
                    value: totals.totalStudents,
                    sub: 'Across all schools',
                    icon: Users,
                    tint: 'text-emerald-700 bg-emerald-50',
                  },
                  {
                    label: 'Total Buses',
                    value: totals.totalBuses,
                    sub: `${totals.totalRoutes} routes configured`,
                    icon: BusFront,
                    tint: 'text-amber-700 bg-amber-50',
                  },
                  {
                    label: 'Active Trips',
                    value: totals.activeTrips,
                    sub: `${totals.openAlerts} open alerts`,
                    icon: Activity,
                    tint: totals.openAlerts > 0 ? 'text-red-700 bg-red-50' : 'text-[#1E3A8A] bg-blue-50',
                  },
                  {
                    label: 'Drivers',
                    value: totals.totalDrivers,
                    sub: 'Assigned fleet drivers',
                    icon: UserIcon,
                    tint: 'text-slate-700 bg-slate-100',
                  },
                  {
                    label: 'Conductors',
                    value: totals.totalConductors,
                    sub: 'QR attendance crew',
                    icon: ShieldCheck,
                    tint: 'text-slate-700 bg-slate-100',
                  },
                  {
                    label: 'User Accounts',
                    value: totals.totalUserAccounts,
                    sub: 'Verified platform logins',
                    icon: KeyRound,
                    tint: 'text-[#1D4ED8] bg-blue-50',
                  },
                  {
                    label: 'Open Safety Alerts',
                    value: totals.openAlerts,
                    sub: 'Platform-wide queue',
                    icon: AlertTriangle,
                    tint: totals.openAlerts > 0 ? 'text-red-700 bg-red-50' : 'text-emerald-700 bg-emerald-50',
                  },
                ].map((kpi) => {
                  const Icon = kpi.icon;
                  return (
                    <div
                      key={kpi.label}
                      className="rounded-2xl bg-white border border-slate-200 p-4 flex items-start justify-between gap-3"
                    >
                      <div>
                        <div className="text-xs font-medium text-slate-500">{kpi.label}</div>
                        <div className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                          {kpi.value}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">{kpi.sub}</div>
                      </div>
                      <div className={`p-2 rounded-xl shrink-0 ${kpi.tint}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Platform Live Fleet Map */}
              <div className="rounded-2xl bg-white border border-slate-200 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-sm font-bold text-slate-900">
                      Platform Live Fleet Map
                    </h2>
                    <p className="text-xs text-slate-500">
                      Real-time yellow school bus markers across authorized TrackMyBus schools
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Filter map by school"
                      value={mapSchoolFilter}
                      onChange={(e) => {
                        setMapSchoolFilter(e.target.value);
                        setMapSelectedBusId(null);
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                    >
                      <option value="all">All Schools ({buses.length} buses)</option>
                      {schools.map((s) => {
                        const count = buses.filter((b) => b.schoolId === s.schoolId).length;
                        return (
                          <option key={s.schoolId} value={s.schoolId}>
                            {s.code} — {s.name} ({count})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                </div>

                {mapFilteredBuses.length > 0 ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      {mapFilteredBuses.map((bus) => {
                        const pkt = livePackets[bus.id];
                        const freshness = getGpsFreshness(
                          pkt?.updatedAt ?? bus.lastGpsAt,
                          settings?.staleThresholdSec || 45
                        );
                        const isSelected = mapSelectedBusId === bus.id;
                        return (
                          <button
                            key={bus.id}
                            type="button"
                            onClick={() => setMapSelectedBusId(bus.id)}
                            className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                              isSelected
                                ? 'border-[#1D4ED8] bg-blue-50 text-[#1E3A8A]'
                                : 'border-slate-200 bg-slate-50/70 text-slate-800 hover:bg-slate-100'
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
                              {formatRelativeTime(pkt?.updatedAt ?? bus.lastGpsAt)}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <LiveBusMap
                      buses={mapFilteredBuses}
                      livePackets={livePackets}
                      routes={mapFilteredRoutes}
                      stops={mapFilteredStops}
                      selectedBusId={mapSelectedBusId}
                      schoolName={mapSchoolName}
                      activeProvider={settings?.activeProvider ?? overview?.platformSettings.activeProvider}
                      routingProvider={settings?.routingProvider ?? overview?.platformSettings.routingProvider}
                      autoFallbackToOsm={settings?.autoFallbackToOsm ?? overview?.platformSettings.autoFallbackToOsm}
                      osmTileUrl={settings?.osmTileUrl ?? overview?.platformSettings.osmTileUrl}
                      osmAttribution={settings?.osmAttribution ?? overview?.platformSettings.osmAttribution}
                      osrmBaseUrl={settings?.osrmBaseUrl ?? overview?.platformSettings.osrmBaseUrl}
                      staleThresholdSec={settings?.staleThresholdSec}
                      heightClass="h-[380px]"
                      onSelectBus={setMapSelectedBusId}
                    />
                  </>
                ) : (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
                    No active fleet buses match this school filter yet.
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
                <div className="xl:col-span-3 rounded-2xl bg-white border border-slate-200 p-5">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h2 className="font-display text-sm font-bold text-slate-900">
                        School Fleet Comparison
                      </h2>
                      <p className="text-xs text-slate-500">
                        Students, buses, and crew count across registered schools
                      </p>
                    </div>
                  </div>
                  {chartData.length === 0 ? (
                    <div className="h-64 flex flex-col items-center justify-center text-center text-xs text-slate-500 gap-3">
                      <Building2 className="w-8 h-8 text-slate-300" />
                      <p>No schools registered yet. Register your first school to view live metrics.</p>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('schools');
                          setShowCreateForm(true);
                        }}
                        className="px-4 py-2 rounded-lg bg-[#1D4ED8] text-white font-semibold cursor-pointer hover:bg-[#1E40AF]"
                      >
                        Register First School
                      </button>
                    </div>
                  ) : (
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={chartData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                          <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                          <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                          <Tooltip />
                          <Legend wrapperStyle={{ fontSize: '12px' }} />
                          <Bar dataKey="Students" fill="#1D4ED8" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="Buses" fill="#FACC15" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="Crew" fill="#0F766E" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                <div className="xl:col-span-2 rounded-2xl bg-white border border-slate-200 p-5 flex flex-col">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h2 className="font-display text-sm font-bold text-slate-900">
                        Global Map Configuration
                      </h2>
                      <p className="text-xs text-slate-500">Applies across TrackMyBus tenants</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveTab('settings')}
                      className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E3A8A] cursor-pointer"
                    >
                      Configure
                    </button>
                  </div>
                  <div className="space-y-3 text-xs">
                    <div className="flex justify-between py-2 border-b border-slate-100">
                      <span className="text-slate-500">Active Map Provider</span>
                      <span className="font-semibold text-slate-900 uppercase">
                        {overview?.platformSettings.activeProvider === 'google'
                          ? 'Google Maps'
                          : 'OpenStreetMap (OSM)'}
                      </span>
                    </div>
                    <div className="flex justify-between py-2 border-b border-slate-100">
                      <span className="text-slate-500">Routing Engine</span>
                      <span className="font-semibold text-slate-900 uppercase">
                        {overview?.platformSettings.routingProvider || 'osrm'}
                      </span>
                    </div>
                    <div className="flex justify-between py-2 border-b border-slate-100">
                      <span className="text-slate-500">Auto-Fallback to OSM</span>
                      <span className="font-semibold text-emerald-700">
                        {overview?.platformSettings.autoFallbackToOsm ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    <div className="flex justify-between py-2 border-b border-slate-100">
                      <span className="text-slate-500">School Map Override</span>
                      <span className="font-semibold text-slate-900">
                        {overview?.platformSettings.allowSchoolMapOverride ? 'Allowed' : 'Locked Global'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('schools');
                      setShowCreateForm(true);
                    }}
                    className="mt-auto pt-4 inline-flex items-center justify-center gap-2 w-full rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold text-xs py-2.5 cursor-pointer"
                  >
                    <PlusCircle className="w-4 h-4" />
                    Register New School
                  </button>
                </div>
              </div>

              {/* Quick School List */}
              {schools.length > 0 && (
                <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="font-display text-sm font-bold text-slate-900">
                      Registered Schools Summary
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab('schools')}
                      className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E3A8A] cursor-pointer"
                    >
                      Manage All
                    </button>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                          <th className="py-3 px-4 font-semibold">School</th>
                          <th className="py-3 px-4 font-semibold">City</th>
                          <th className="py-3 px-4 font-semibold">Principal</th>
                          <th className="py-3 px-4 font-semibold">Students</th>
                          <th className="py-3 px-4 font-semibold">Buses</th>
                          <th className="py-3 px-4 font-semibold">Plan</th>
                          <th className="py-3 px-4 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {schools.map((s) => (
                          <tr key={s.schoolId} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4">
                              <div className="font-semibold text-slate-900">{s.name}</div>
                              <div className="font-mono text-[11px] text-slate-500">{s.code}</div>
                            </td>
                            <td className="py-3 px-4 text-slate-700">{s.city}, {s.state}</td>
                            <td className="py-3 px-4">
                              <div className="text-slate-800">{s.principalName}</div>
                              <div className="font-mono text-[11px] text-slate-500">{s.principalUserId}</div>
                            </td>
                            <td className="py-3 px-4 tabular-nums font-medium">{s.counts.students}</td>
                            <td className="py-3 px-4 tabular-nums font-medium">{s.counts.buses}</td>
                            <td className="py-3 px-4 capitalize text-slate-700">{s.subscription?.plan || 'standard'}</td>
                            <td className="py-3 px-4">
                              <span
                                className={`font-semibold capitalize ${
                                  s.status === 'active'
                                    ? 'text-emerald-700'
                                    : s.status === 'suspended'
                                    ? 'text-red-600'
                                    : 'text-slate-500'
                                }`}
                              >
                                {s.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {/* SCHOOL REGISTRATION REQUESTS TAB */}
          {activeTab === 'requests' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-[#1E3A8A]">
                    Pending & Reviewed School Registrations
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Approve verified schools to activate their isolated workspace and Principal login immediately.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void loadRequests()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh Requests
                </button>
              </div>

              {requests.length === 0 ? (
                <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center space-y-2">
                  <ClipboardList className="w-8 h-8 text-slate-300 mx-auto" />
                  <div className="text-sm font-semibold text-slate-800">
                    No school registration requests yet
                  </div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    When a school submits the public registration form on the login screen, it will appear here for Super Admin verification and approval.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {requests.map((reqItem) => {
                    const isBusy = requestBusyId === reqItem.requestId;
                    const selectedPlan = requestPlanById[reqItem.requestId] || 'standard';
                    const reviewNote = requestNoteById[reqItem.requestId] || '';
                    return (
                      <div
                        key={reqItem.requestId}
                        className="rounded-2xl bg-white border border-slate-200 p-5 space-y-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="text-sm font-bold text-slate-900">
                                {reqItem.schoolName}
                              </h3>
                              <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                                {reqItem.schoolCode}
                              </span>
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded uppercase ${
                                  reqItem.status === 'pending'
                                    ? 'bg-amber-100 text-amber-800'
                                    : reqItem.status === 'approved'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-red-100 text-red-700'
                                }`}
                              >
                                {reqItem.status}
                              </span>
                            </div>
                            <p className="text-xs text-slate-500">
                              {reqItem.address}, {reqItem.city}, {reqItem.state}
                            </p>
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Submitted {formatRelativeTime(reqItem.createdAt)}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs bg-slate-50 rounded-xl p-3 border border-slate-100">
                          <div>
                            <span className="text-slate-400 block text-[10px] uppercase font-semibold">
                              Principal Name
                            </span>
                            <span className="font-semibold text-slate-800">
                              {reqItem.principalName}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 block text-[10px] uppercase font-semibold">
                              Principal User ID
                            </span>
                            <span className="font-mono font-semibold text-slate-800">
                              {reqItem.principalUserId}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 block text-[10px] uppercase font-semibold">
                              Principal Email
                            </span>
                            <span className="text-slate-700 break-all">
                              {reqItem.principalEmail}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 block text-[10px] uppercase font-semibold">
                              Contact Phone
                            </span>
                            <span className="text-slate-700">{reqItem.contactNumber}</span>
                          </div>
                        </div>

                        {reqItem.status === 'pending' ? (
                          <div className="flex flex-wrap items-end gap-3 pt-1">
                            <div>
                              <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                                Assign Plan
                              </label>
                              <select
                                value={selectedPlan}
                                onChange={(e) =>
                                  setRequestPlanById((prev) => ({
                                    ...prev,
                                    [reqItem.requestId]: e.target.value as
                                      | 'starter'
                                      | 'standard'
                                      | 'enterprise',
                                  }))
                                }
                                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                              >
                                <option value="starter">Starter (5 buses / 250 students)</option>
                                <option value="standard">Standard (20 buses / 1200 students)</option>
                                <option value="enterprise">Enterprise (100 buses / 10000 students)</option>
                              </select>
                            </div>
                            <div className="flex-1 min-w-[200px]">
                              <label className="block text-[10px] font-semibold uppercase text-slate-500 mb-1">
                                Review Note (optional)
                              </label>
                              <input
                                type="text"
                                value={reviewNote}
                                onChange={(e) =>
                                  setRequestNoteById((prev) => ({
                                    ...prev,
                                    [reqItem.requestId]: e.target.value,
                                  }))
                                }
                                placeholder="Verification remark or rejection reason..."
                                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleApproveRequest(reqItem)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold text-xs px-4 py-2 cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {isBusy ? 'Working...' : 'Approve & Activate'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleRejectRequest(reqItem)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-60 text-red-700 font-semibold text-xs px-3.5 py-2 cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Reject
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-3">
                            <span>
                              Reviewed {reqItem.reviewedAt ? formatRelativeTime(reqItem.reviewedAt) : 'recently'}
                            </span>
                            {reqItem.reviewNote && (
                              <span className="italic text-slate-600">"{reqItem.reviewNote}"</span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* SCHOOL MANAGEMENT TAB */}
          {activeTab === 'schools' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  type="search"
                  value={schoolSearch}
                  onChange={(e) => setSchoolSearch(e.target.value)}
                  placeholder="Search school name, code, city, or Principal..."
                  className="w-full sm:w-80 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowCreateForm((v) => !v)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold text-xs px-4 py-2.5 cursor-pointer"
                >
                  <PlusCircle className="w-4 h-4" />
                  {showCreateForm ? 'Close Form' : 'Register New School'}
                </button>
              </div>

              {showCreateForm && (
                <form
                  onSubmit={handleCreateSchool}
                  className="rounded-2xl bg-white border border-slate-200 p-6 space-y-5"
                >
                  <div>
                    <h2 className="font-display text-base font-bold text-[#1E3A8A]">
                      Register School & Create Principal Account
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Creates an isolated school workspace, subscription record, and unique Principal login atomically.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">School Name *</label>
                      <input
                        type="text"
                        required
                        value={schoolForm.name}
                        onChange={(e) => setSchoolForm((f) => ({ ...f, name: e.target.value }))}
                        placeholder="e.g. Delhi Public School, Pune"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">School Code *</label>
                      <input
                        type="text"
                        required
                        value={schoolForm.code}
                        onChange={(e) =>
                          setSchoolForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))
                        }
                        placeholder="e.g. DPS-PNQ"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Subscription Plan</label>
                      <select
                        value={schoolForm.plan}
                        onChange={(e) =>
                          setSchoolForm((f) => ({
                            ...f,
                            plan: e.target.value as 'starter' | 'standard' | 'enterprise',
                          }))
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      >
                        <option value="starter">Starter (5 buses, 250 students)</option>
                        <option value="standard">Standard (20 buses, 1,200 students)</option>
                        <option value="enterprise">Enterprise (100 buses, 10,000 students)</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">School Address *</label>
                      <input
                        type="text"
                        required
                        value={schoolForm.address}
                        onChange={(e) => setSchoolForm((f) => ({ ...f, address: e.target.value }))}
                        placeholder="Street address, area, PIN code"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Number *</label>
                      <input
                        type="text"
                        required
                        value={schoolForm.contactNumber}
                        onChange={(e) =>
                          setSchoolForm((f) => ({ ...f, contactNumber: e.target.value }))
                        }
                        placeholder="+91 20 XXXXXXXX"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">City *</label>
                      <input
                        type="text"
                        required
                        value={schoolForm.city}
                        onChange={(e) => setSchoolForm((f) => ({ ...f, city: e.target.value }))}
                        placeholder="Pune"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">State *</label>
                      <input
                        type="text"
                        required
                        value={schoolForm.state}
                        onChange={(e) => setSchoolForm((f) => ({ ...f, state: e.target.value }))}
                        placeholder="Maharashtra"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        School Email <span className="font-normal text-slate-400">(optional)</span>
                      </label>
                      <input
                        type="email"
                        value={schoolForm.email}
                        onChange={(e) => setSchoolForm((f) => ({ ...f, email: e.target.value }))}
                        placeholder="office@school.edu.in"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2 lg:col-span-3">
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        School Logo URL <span className="font-normal text-slate-400">(optional https:// URL)</span>
                      </label>
                      <input
                        type="url"
                        value={schoolForm.logoUrl}
                        onChange={(e) => setSchoolForm((f) => ({ ...f, logoUrl: e.target.value }))}
                        placeholder="https://..."
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="border-t border-slate-200 pt-4">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                      School Principal Account Credentials
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Principal Name *</label>
                        <input
                          type="text"
                          required
                          value={schoolForm.principalName}
                          onChange={(e) =>
                            setSchoolForm((f) => ({ ...f, principalName: e.target.value }))
                          }
                          placeholder="Dr. Meera Kulkarni"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Principal Email *</label>
                        <input
                          type="email"
                          required
                          value={schoolForm.principalEmail}
                          onChange={(e) =>
                            setSchoolForm((f) => ({ ...f, principalEmail: e.target.value }))
                          }
                          placeholder="principal@school.edu.in"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Principal User ID *</label>
                        <input
                          type="text"
                          required
                          value={schoolForm.principalUserId}
                          onChange={(e) =>
                            setSchoolForm((f) => ({ ...f, principalUserId: e.target.value }))
                          }
                          placeholder="e.g. principal.dps"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-[#1D4ED8] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Temporary Password *</label>
                        <div className="flex gap-1.5">
                          <div className="relative flex-1">
                            <input
                              type={showPrincipalPass ? 'text' : 'password'}
                              required
                              value={schoolForm.principalPassword}
                              onChange={(e) =>
                                setSchoolForm((f) => ({
                                  ...f,
                                  principalPassword: e.target.value,
                                }))
                              }
                              className="w-full rounded-lg border border-slate-300 pl-3 pr-8 py-2 text-sm font-mono focus:border-[#1D4ED8] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPrincipalPass((v) => !v)}
                              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                              aria-label="Toggle password visibility"
                            >
                              {showPrincipalPass ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setSchoolForm((f) => ({
                                ...f,
                                principalPassword: generateStrongTempPassword(),
                              }));
                              setShowPrincipalPass(true);
                            }}
                            className="px-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            Gen
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCreateForm(false)}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={creatingSchool}
                      className="px-5 py-2 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                    >
                      {creatingSchool ? 'Creating School...' : 'Create School & Principal'}
                    </button>
                  </div>
                </form>
              )}

              {/* Schools Directory Table */}
              <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div className="text-sm font-bold text-slate-900">
                    All Registered Schools ({filteredSchools.length})
                  </div>
                </div>
                {filteredSchools.length === 0 ? (
                  <div className="p-10 text-center text-xs text-slate-500">
                    No schools match your filter yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                          <th className="py-3 px-4 font-semibold">School / Code</th>
                          <th className="py-3 px-4 font-semibold">Location & Contact</th>
                          <th className="py-3 px-4 font-semibold">Principal Login</th>
                          <th className="py-3 px-4 font-semibold">Subscription</th>
                          <th className="py-3 px-4 font-semibold">Status</th>
                          <th className="py-3 px-4 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredSchools.map((s) => (
                          <tr key={s.schoolId} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2.5">
                                {s.logoUrl ? (
                                  <img
                                    src={s.logoUrl}
                                    alt={s.name}
                                    className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0"
                                  />
                                ) : (
                                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-[#1D4ED8] flex items-center justify-center font-bold text-[11px] shrink-0">
                                    {s.code.slice(0, 3)}
                                  </div>
                                )}
                                <div>
                                  <div className="font-semibold text-slate-900">{s.name}</div>
                                  <div className="font-mono text-[11px] text-slate-500">
                                    {s.code} · {s.schoolId}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="text-slate-800">{s.city}, {s.state}</div>
                              <div className="text-[11px] text-slate-500">{s.contactNumber}</div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-medium text-slate-800">{s.principalName}</div>
                              <div className="font-mono text-[11px] text-[#1D4ED8]">{s.principalUserId}</div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="capitalize font-semibold text-slate-800">
                                {s.subscription?.plan || 'standard'}
                              </div>
                              <div className="text-[11px] text-slate-500 capitalize">
                                {s.subscription?.status || 'active'} · ₹{s.subscription?.monthlyFeeInr ?? 0}/mo
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`font-semibold capitalize ${
                                  s.status === 'active'
                                    ? 'text-emerald-700'
                                    : s.status === 'suspended'
                                    ? 'text-red-600'
                                    : 'text-slate-500'
                                }`}
                              >
                                {s.status}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEditSchool(s)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-100 font-medium cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openOwnerModal(s)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-blue-200 bg-blue-50/70 text-[#1E3A8A] hover:bg-blue-100 font-medium cursor-pointer"
                                  title="Create School Owner account"
                                >
                                  <UserPlus className="w-3 h-3" />
                                  Owner
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openPrincipalPasswordModal(s)}
                                  className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-blue-50 hover:text-[#1D4ED8] font-medium cursor-pointer"
                                >
                                  Set Password
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleQuickToggleStatus(s)}
                                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                                    s.status === 'active'
                                      ? 'border border-amber-200 text-amber-800 hover:bg-amber-50'
                                      : 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  }`}
                                >
                                  {s.status === 'active' ? 'Deactivate' : 'Activate'}
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* REPORTS TAB */}
          {activeTab === 'reports' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">
                    School-Wise Utilization & Safety Reports
                  </h2>
                  <p className="text-xs text-slate-500">
                    Fleet capacity, active trips, accounts, and subscription renewal tracking.
                  </p>
                </div>
                <div className="flex gap-1.5 bg-white border border-slate-200 rounded-xl p-1">
                  {(['all', 'active', 'inactive', 'suspended'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setReportFilter(status)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize cursor-pointer ${
                        reportFilter === status
                          ? 'bg-[#1D4ED8] text-white'
                          : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {status}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4 font-semibold">School</th>
                        <th className="py-3 px-4 font-semibold">Students / Limit</th>
                        <th className="py-3 px-4 font-semibold">Buses / Limit</th>
                        <th className="py-3 px-4 font-semibold">Drivers & Crew</th>
                        <th className="py-3 px-4 font-semibold">Active Trips</th>
                        <th className="py-3 px-4 font-semibold">Open Alerts</th>
                        <th className="py-3 px-4 font-semibold">Renewal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reportSchools.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-500">
                            No schools found for this status filter.
                          </td>
                        </tr>
                      ) : (
                        reportSchools.map((s) => (
                          <tr key={s.schoolId} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4">
                              <div className="font-semibold text-slate-900">{s.name}</div>
                              <div className="text-[11px] text-slate-500 capitalize">
                                {s.code} · {s.subscription?.plan || 'standard'}
                              </div>
                            </td>
                            <td className="py-3 px-4 tabular-nums">
                              {s.counts.students} / {s.subscription?.maxStudents ?? '—'}
                            </td>
                            <td className="py-3 px-4 tabular-nums">
                              {s.counts.buses} / {s.subscription?.maxBuses ?? '—'}
                            </td>
                            <td className="py-3 px-4 tabular-nums">
                              {s.counts.drivers}D · {s.counts.conductors}C · {s.counts.staff}S
                            </td>
                            <td className="py-3 px-4 tabular-nums font-medium">{s.counts.activeTrips}</td>
                            <td className="py-3 px-4 tabular-nums">
                              <span
                                className={
                                  s.counts.openAlerts > 0
                                    ? 'font-bold text-red-600'
                                    : 'text-emerald-700'
                                }
                              >
                                {s.counts.openAlerts}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-slate-600 tabular-nums">
                              {s.subscription?.renewalDate
                                ? new Date(s.subscription.renewalDate).toLocaleDateString('en-IN')
                                : '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* PLATFORM & MAP SETTINGS TAB */}
          {activeTab === 'settings' && settingsDraft && (
            <form
              onSubmit={handleSavePlatformSettings}
              className="rounded-2xl bg-white border border-slate-200 p-6 space-y-6 max-w-4xl"
            >
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Global Platform & Map Provider Settings
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Control map rendering, routing services, and usage limits centrally across all registered schools.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Active Map Provider
                  </label>
                  <select
                    value={settingsDraft.activeProvider}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        activeProvider: e.target.value as 'osm' | 'google',
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                  >
                    <option value="osm">OpenStreetMap (Default)</option>
                    <option value="google">Google Maps (Server-Proxied)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Provider
                  </label>
                  <select
                    value={settingsDraft.defaultProvider}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        defaultProvider: e.target.value as 'osm' | 'google',
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                  >
                    <option value="osm">OpenStreetMap (OSM)</option>
                    <option value="google">Google Maps</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Global Routing Provider
                  </label>
                  <select
                    value={settingsDraft.routingProvider}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        routingProvider: e.target.value as 'osrm' | 'google' | 'direct',
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                  >
                    <option value="osrm">Self-Hosted OSRM</option>
                    <option value="google">Google Routes API</option>
                    <option value="direct">Direct Line Fallback</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Self-Hosted OSM Tile URL
                  </label>
                  <input
                    type="text"
                    value={settingsDraft.osmTileUrl}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, osmTileUrl: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-[#1D4ED8] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Self-Hosted OSRM Base URL
                  </label>
                  <input
                    type="text"
                    value={settingsDraft.osrmBaseUrl}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, osrmBaseUrl: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono focus:border-[#1D4ED8] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    OSM Attribution Text
                  </label>
                  <input
                    type="text"
                    value={settingsDraft.osmAttribution}
                    onChange={(e) =>
                      setSettingsDraft({ ...settingsDraft, osmAttribution: e.target.value })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-200 pt-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Google Daily Request Limit
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={settingsDraft.googleDailyLimit}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        googleDailyLimit: Number(e.target.value),
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-[#1D4ED8] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Google Monthly Limit
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={settingsDraft.googleMonthlyLimit}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        googleMonthlyLimit: Number(e.target.value),
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-[#1D4ED8] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Billing Alert Threshold (%)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={settingsDraft.googleAlertThresholdPct}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        googleAlertThresholdPct: Number(e.target.value),
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-[#1D4ED8] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Platform Notice / Maintenance Banner <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <input
                  type="text"
                  value={settingsDraft.maintenanceBanner}
                  onChange={(e) =>
                    setSettingsDraft({ ...settingsDraft, maintenanceBanner: e.target.value })
                  }
                  placeholder="Optional notice displayed to school administrators"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap gap-6">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.autoFallbackToOsm}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        autoFallbackToOsm: e.target.checked,
                      })
                    }
                    className="accent-[#1D4ED8]"
                  />
                  Auto-fallback to OpenStreetMap if Google Maps fails or hits limits
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.allowSchoolMapOverride}
                    onChange={(e) =>
                      setSettingsDraft({
                        ...settingsDraft,
                        allowSchoolMapOverride: e.target.checked,
                      })
                    }
                    className="accent-[#1D4ED8]"
                  />
                  Allow individual schools to override map provider
                </label>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="px-6 py-2.5 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingSettings ? 'Saving...' : 'Save Global Settings'}
                </button>
              </div>
            </form>
          )}

          {/* BACKUP & RESTORE TAB */}
          {activeTab === 'backups' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Server Backup &amp; Verified Restore
                  </h2>
                  <p className="text-xs text-slate-500">
                    Every restore validates auth-store integrity, automatically saves a mandatory pre-restore safety backup, reloads live memory, and verifies record counts.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadBackups()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${backupsLoading ? 'animate-spin' : ''}`} />
                    Refresh List
                  </button>
                  <button
                    type="button"
                    disabled={creatingBackup}
                    onClick={() => void handleCreateBackup()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    <Database className="w-3.5 h-3.5" />
                    {creatingBackup ? 'Creating Backup...' : 'Create Backup Now'}
                  </button>
                </div>
              </div>

              {lastRestoreResult && (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 space-y-2 text-xs text-emerald-950">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                      Post-Restore Verification Passed
                    </span>
                    <button
                      type="button"
                      onClick={() => setLastRestoreResult(null)}
                      className="text-emerald-700 font-semibold cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 tabular-nums">
                    <div>Accounts: <strong>{lastRestoreResult.verification.accountsCount}</strong></div>
                    <div>Retired IDs: <strong>{lastRestoreResult.verification.retiredUserIdsCount}</strong></div>
                    <div>Schools: <strong>{lastRestoreResult.verification.schoolsCount}</strong></div>
                    <div>Early Leaves: <strong>{lastRestoreResult.verification.earlyLeaveCount}</strong></div>
                    <div>Stop Requests: <strong>{lastRestoreResult.verification.stopChangeCount}</strong></div>
                  </div>
                  <div className="text-[11px] text-emerald-800 font-mono">
                    Restored: {lastRestoreResult.restoredFrom} · Safety Snapshot: {lastRestoreResult.preRestoreSafetyBackup}
                  </div>
                </div>
              )}

              <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4 font-semibold">Snapshot File</th>
                        <th className="py-3 px-4 font-semibold">Type</th>
                        <th className="py-3 px-4 font-semibold">Stores Included</th>
                        <th className="py-3 px-4 font-semibold">Size</th>
                        <th className="py-3 px-4 font-semibold">Created</th>
                        <th className="py-3 px-4 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {backups.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-10 text-center text-slate-500">
                            No server backups recorded yet. Click "Create Backup Now" to capture a snapshot.
                          </td>
                        </tr>
                      ) : (
                        backups.map((b) => (
                          <tr key={b.backupFile} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4 font-mono font-semibold text-slate-900">
                              {b.backupFile}
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  b.kind === 'pre-restore'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-blue-100 text-[#1E3A8A]'
                                }`}
                              >
                                {b.kind === 'pre-restore' ? 'Safety Snapshot' : 'Manual Backup'}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-slate-600 font-mono text-[11px]">
                              {b.storesIncluded.join(', ')}
                            </td>
                            <td className="py-3 px-4 tabular-nums text-slate-600">
                              {(b.sizeBytes / 1024).toFixed(1)} KB
                            </td>
                            <td className="py-3 px-4 text-slate-600 whitespace-nowrap tabular-nums">
                              {new Date(b.createdAt).toLocaleString('en-IN')}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setRestoreTarget(b)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 font-semibold cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                Restore
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* SYSTEM AUDIT LOGS TAB */}
          {activeTab === 'audit' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">
                    System-Wide Audit Logs
                  </h2>
                  <p className="text-xs text-slate-500">
                    Immutable record of school creation, Principal credentials, cross-tenant blocks, and settings changes.
                  </p>
                </div>
                <select
                  value={auditSchoolFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setAuditSchoolFilter(next);
                    void loadLogs(next);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
                >
                  <option value="">All Schools & Platform</option>
                  <option value="platform">Platform Only</option>
                  {schools.map((s) => (
                    <option key={s.schoolId} value={s.schoolId}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4 font-semibold">Timestamp</th>
                        <th className="py-3 px-4 font-semibold">School</th>
                        <th className="py-3 px-4 font-semibold">Actor</th>
                        <th className="py-3 px-4 font-semibold">Action</th>
                        <th className="py-3 px-4 font-semibold">Summary</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {logs.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500">
                            No audit entries recorded yet.
                          </td>
                        </tr>
                      ) : (
                        logs.map((log) => (
                          <tr key={log.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-4 text-slate-500 whitespace-nowrap tabular-nums">
                              {new Date(log.createdAt).toLocaleString('en-IN', {
                                day: '2-digit',
                                month: 'short',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                              {log.schoolId}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <span className="font-mono font-semibold text-slate-900">
                                {log.actorUserId}
                              </span>
                              <span className="ml-1.5 text-[10px] text-slate-500">
                                ({log.actorRole})
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-[#1D4ED8] whitespace-nowrap">
                              {log.action}
                            </td>
                            <td className="py-3 px-4 text-slate-700">{log.summary}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Edit School Modal */}
      {editingSchool && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-bold text-[#1E3A8A]">
                  Edit School & Subscription
                </h2>
                <p className="text-xs text-slate-500 font-mono">{editingSchool.schoolId}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSchool(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                aria-label="Close edit modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSchoolEdit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">School Name</label>
                  <input
                    type="text"
                    required
                    value={editForm.name}
                    onChange={(e) => setEditForm((f) => ({ ...f, name: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">School Code</label>
                  <input
                    type="text"
                    required
                    value={editForm.code}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Account Status</label>
                  <select
                    value={editForm.status}
                    onChange={(e) =>
                      setEditForm((f) => ({
                        ...f,
                        status: e.target.value as 'active' | 'inactive' | 'suspended',
                      }))
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive (revokes sessions)</option>
                    <option value="suspended">Suspended (revokes sessions)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Number</label>
                  <input
                    type="text"
                    required
                    value={editForm.contactNumber}
                    onChange={(e) => setEditForm((f) => ({ ...f, contactNumber: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Address</label>
                  <input
                    type="text"
                    required
                    value={editForm.address}
                    onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
                  <input
                    type="text"
                    required
                    value={editForm.city}
                    onChange={(e) => setEditForm((f) => ({ ...f, city: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">State</label>
                  <input
                    type="text"
                    required
                    value={editForm.state}
                    onChange={(e) => setEditForm((f) => ({ ...f, state: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Principal Name</label>
                  <input
                    type="text"
                    required
                    value={editForm.principalName}
                    onChange={(e) => setEditForm((f) => ({ ...f, principalName: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Principal Email</label>
                  <input
                    type="email"
                    value={editForm.principalEmail}
                    onChange={(e) => setEditForm((f) => ({ ...f, principalEmail: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="border-t border-slate-200 pt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Plan</label>
                  <select
                    value={editForm.plan}
                    onChange={(e) => {
                      const plan = e.target.value as 'starter' | 'standard' | 'enterprise';
                      const d = PLAN_DEFAULTS[plan];
                      setEditForm((f) => ({
                        ...f,
                        plan,
                        maxBuses: d.maxBuses,
                        maxStudents: d.maxStudents,
                        monthlyFeeInr: d.fee,
                      }));
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="starter">Starter</option>
                    <option value="standard">Standard</option>
                    <option value="enterprise">Enterprise</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Sub. Status</label>
                  <select
                    value={editForm.subscriptionStatus}
                    onChange={(e) =>
                      setEditForm((f) => ({
                        ...f,
                        subscriptionStatus: e.target.value as
                          | 'active'
                          | 'trial'
                          | 'past_due'
                          | 'cancelled',
                      }))
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="active">Active</option>
                    <option value="trial">Trial</option>
                    <option value="past_due">Past Due</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Max Buses</label>
                  <input
                    type="number"
                    min={1}
                    value={editForm.maxBuses}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, maxBuses: Number(e.target.value) }))
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Fee (₹/mo)</label>
                  <input
                    type="number"
                    min={0}
                    value={editForm.monthlyFeeInr}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, monthlyFeeInr: Number(e.target.value) }))
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs tabular-nums"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingSchool(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSaving}
                  className="px-5 py-2 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {editSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Set Principal Password Modal */}
      {passwordSchool && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Set Principal Password
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {passwordSchool.name} ·{' '}
                  <span className="font-mono font-semibold text-slate-700">
                    {passwordSchool.principalUserId}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={closePrincipalPasswordModal}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Enter a new password for this Principal account. It will be saved strictly as a salted scrypt hash and never displayed again. Active sessions for this account will be revoked immediately.
            </p>

            <form onSubmit={handleSetPrincipalPassword} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  New Password
                </label>
                <div className="relative">
                  <input
                    type={showPrincipalNewPass ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={principalNewPassword}
                    onChange={(e) => setPrincipalNewPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    autoComplete="new-password"
                    className="w-full rounded-xl border border-slate-300 pl-3.5 pr-10 py-2.5 text-sm font-mono focus:border-[#1D4ED8] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPrincipalNewPass((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label={showPrincipalNewPass ? 'Hide password' : 'Show password'}
                  >
                    {showPrincipalNewPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={closePrincipalPasswordModal}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPrincipalPass}
                  className="px-5 py-2 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingPrincipalPass ? 'Saving...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Restore Backup Confirmation Modal */}
      {restoreTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-amber-900">
                  Confirm Backup Restore
                </h2>
                <p className="text-xs font-mono text-slate-600 mt-0.5">{restoreTarget.backupFile}</p>
              </div>
              <button
                type="button"
                onClick={() => setRestoreTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close restore modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-700 leading-relaxed">
              Before restoring, TrackMyBus will automatically create a mandatory <strong>pre-restore safety snapshot</strong> of the current live data. Auth-store integrity will be validated before overwriting, and record counts will be verified after live reload.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={restoringBackup}
                onClick={() => setRestoreTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoringBackup}
                onClick={() => void handleConfirmRestore()}
                className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {restoringBackup ? 'Restoring & Verifying...' : 'Restore With Safety Backup'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create School Owner Modal */}
      {ownerSchool && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-[#1E3A8A]">
                  Create School Owner Account
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {ownerSchool.name} ({ownerSchool.code})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOwnerSchool(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close owner modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              The <strong>School Owner</strong> sits above the Principal in the school hierarchy. Deleting or replacing a Principal never deletes school data owned by the School Owner.
            </p>
            <form onSubmit={handleCreateSchoolOwner} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Owner User ID *</label>
                <input
                  type="text"
                  required
                  value={ownerForm.userId}
                  onChange={(e) => setOwnerForm((f) => ({ ...f, userId: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={ownerForm.displayName}
                  onChange={(e) => setOwnerForm((f) => ({ ...f, displayName: e.target.value }))}
                  placeholder="School Owner / Trustee Name"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    value={ownerForm.email}
                    onChange={(e) => setOwnerForm((f) => ({ ...f, email: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={ownerForm.phone}
                    onChange={(e) => setOwnerForm((f) => ({ ...f, phone: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Initial Password *</label>
                <div className="flex gap-1.5">
                  <div className="relative flex-1">
                    <input
                      type={showOwnerPass ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={ownerForm.password}
                      onChange={(e) => setOwnerForm((f) => ({ ...f, password: e.target.value }))}
                      className="w-full rounded-lg border border-slate-300 pl-3 pr-9 py-2 text-sm font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowOwnerPass((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                      aria-label={showOwnerPass ? 'Hide password' : 'Show password'}
                    >
                      {showOwnerPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOwnerForm((f) => ({ ...f, password: generateStrongTempPassword() }));
                      setShowOwnerPass(true);
                    }}
                    className="px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Gen
                  </button>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOwnerSchool(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingOwner}
                  className="px-5 py-2 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingOwner ? 'Creating...' : 'Create School Owner'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
