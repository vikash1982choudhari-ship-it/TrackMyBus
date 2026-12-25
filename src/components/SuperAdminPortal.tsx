import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Building2,
  BusFront,
  CheckCircle2,
  Copy,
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
  ShieldCheck,
  User as UserIcon,
  Users,
  X,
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
  bootstrapSuperAdmin,
  createSchoolWithPrincipal,
  fetchSuperAdminOverview,
  fetchSuperAdminStatus,
  fetchSystemAuditLogs,
  issuePrincipalResetCode,
  loginAsSuperAdmin,
  logoutSession,
  savePlatformSettings,
  updateManagedSchool,
  type AuthUser,
  type ManagedSchool,
  type PlatformAuditLogItem,
  type PlatformSettings,
  type SuperAdminOverview,
} from '../lib/authClient.ts';
import { BRAND } from '../config/brand.ts';
import { DEMO_SUPER_STORAGE_KEY } from '../config/demo.ts';
import { buildInitialDemoPlatformState, type DemoPlatformState } from '../lib/demoData.ts';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';
import { ChangePasswordModal } from './ChangePasswordModal.tsx';
import { LiveBusMap } from './LiveBusMap.tsx';
import { SchoolBusMapMarker } from './map/SchoolBusMapMarker.tsx';
import { formatRelativeTime, getGpsFreshness } from '../lib/geo.ts';
import type { AppSetting, Bus, LiveGpsPacket, Route, Stop } from '../types/models.ts';

type SuperTab = 'overview' | 'schools' | 'reports' | 'settings' | 'audit';

interface SuperAdminPortalProps {
  currentUser: AuthUser | null;
  demoMode?: boolean;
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
  { id: 'schools', label: 'School Management', icon: Building2 },
  { id: 'reports', label: 'School-Wise Reports', icon: FileBarChart2 },
  { id: 'settings', label: 'Platform & Map Settings', icon: Globe2 },
  { id: 'audit', label: 'System Audit Logs', icon: History },
];

function loadDemoPlatformState(): DemoPlatformState {
  try {
    const raw = localStorage.getItem(DEMO_SUPER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoPlatformState;
      if (parsed && Array.isArray(parsed.schools) && parsed.platformSettings) {
        return parsed;
      }
    }
  } catch {
    // Fallback cleanly
  }
  return buildInitialDemoPlatformState();
}

function computeDemoOverview(state: DemoPlatformState): SuperAdminOverview {
  const totals = state.schools.reduce(
    (acc, s) => {
      acc.totalSchools += 1;
      if (s.status === 'active') acc.activeSchools += 1;
      acc.totalStudents += s.counts.students;
      acc.totalBuses += s.counts.buses;
      acc.totalDrivers += s.counts.drivers;
      acc.totalConductors += s.counts.conductors;
      acc.totalRoutes += s.counts.routes;
      acc.activeTrips += s.counts.activeTrips;
      acc.openAlerts += s.counts.openAlerts;
      acc.totalUserAccounts += s.counts.userAccounts;
      return acc;
    },
    {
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
    }
  );
  return { totals, schools: state.schools, platformSettings: state.platformSettings };
}

export function SuperAdminPortal({
  currentUser,
  demoMode = false,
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
  const isSuperAuthed = demoMode || currentUser?.role === 'super_admin';
  const [demoState, setDemoState] = useState<DemoPlatformState>(() =>
    demoMode ? loadDemoPlatformState() : buildInitialDemoPlatformState()
  );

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
    principalPassword: generateStrongTempPassword(),
    plan: 'standard' as 'starter' | 'standard' | 'enterprise',
  });
  const [showPrincipalPass, setShowPrincipalPass] = useState(false);

  // Revealed one-time credentials card
  const [revealedCard, setRevealedCard] = useState<{
    title: string;
    schoolCode?: string;
    userId: string;
    secretLabel: string;
    secretValue: string;
    note: string;
  } | null>(null);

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

  useEffect(() => {
    if (!demoMode) return;
    try {
      localStorage.setItem(DEMO_SUPER_STORAGE_KEY, JSON.stringify(demoState));
    } catch {
      // ignore storage quota
    }
  }, [demoMode, demoState]);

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
    if (demoMode) {
      const ov = computeDemoOverview(demoState);
      setOverview(ov);
      setSettingsDraft(ov.platformSettings);
      return;
    }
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
  }, [isSuperAuthed, demoMode, demoState]);

  const loadLogs = useCallback(
    async (schoolFilter = auditSchoolFilter) => {
      if (!isSuperAuthed) return;
      if (demoMode) {
        setLogs(
          schoolFilter
            ? demoState.auditLogs.filter((l) => l.schoolId === schoolFilter)
            : demoState.auditLogs
        );
        return;
      }
      try {
        const list = await fetchSystemAuditLogs(schoolFilter || undefined);
        setLogs(list);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load system audit logs.');
      }
    },
    [isSuperAuthed, demoMode, demoState.auditLogs, auditSchoolFilter]
  );

  useEffect(() => {
    if (!isSuperAuthed) return;
    void loadOverview();
    void loadLogs('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSuperAuthed, demoMode]);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copied to clipboard.`);
    } catch {
      setNotice('Please copy the value manually.');
    }
  };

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
    if (demoMode) {
      onExitToPublicLogin();
      return;
    }
    try {
      await logoutSession();
    } catch {
      // Clear local state regardless
    }
    setOverview(null);
    setLogs([]);
    onLoggedOut();
  };

  const handleCreateSchool = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setCreatingSchool(true);
    try {
      if (demoMode) {
        const now = new Date().toISOString();
        const plan = schoolForm.plan;
        const defaults = PLAN_DEFAULTS[plan];
        const newSchool: ManagedSchool = {
          schoolId: `demo_sch_${Date.now().toString(36)}`,
          name: `${schoolForm.name.trim()} [TEST DATA]`,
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
          status: 'active',
          campusLat: 28.55,
          campusLng: 77.2,
          createdAt: now,
          updatedAt: now,
          subscription: {
            schoolId: `demo_sch_${Date.now().toString(36)}`,
            plan,
            status: 'active',
            maxBuses: defaults.maxBuses,
            maxStudents: defaults.maxStudents,
            monthlyFeeInr: defaults.fee,
            renewalDate: new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10),
            updatedAt: now,
          },
          counts: { students: 0, parents: 0, buses: 0, drivers: 0, conductors: 0, routes: 0, activeTrips: 0, openAlerts: 0, userAccounts: 1, staff: 0 },
        };
        const nextLog: PlatformAuditLogItem = {
          id: `demo_plog_${Date.now()}`,
          schoolId: newSchool.schoolId,
          actorUserId: 'demo.superadmin',
          actorRole: 'super_admin',
          action: 'demo_school_created',
          entityType: 'school',
          entityId: newSchool.schoolId,
          summary: `TEST DATA — Registered demo school "${newSchool.name}" (${newSchool.code}).`,
          createdAt: now,
        };
        const nextState: DemoPlatformState = {
          ...demoState,
          schools: [newSchool, ...demoState.schools],
          auditLogs: [nextLog, ...demoState.auditLogs],
        };
        setDemoState(nextState);
        setOverview(computeDemoOverview(nextState));
        setLogs(auditSchoolFilter ? nextState.auditLogs.filter((l) => l.schoolId === auditSchoolFilter) : nextState.auditLogs);
        setRevealedCard({
          title: `Demo school "${newSchool.name}" created [TEST DATA]`,
          schoolCode: newSchool.code,
          userId: newSchool.principalUserId,
          secretLabel: 'Demo Temp Password',
          secretValue: schoolForm.principalPassword,
          note: 'Simulated credential preview in Demo Mode only. Nothing is persisted to production auth.',
        });
      } else {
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

        setRevealedCard({
          title: `School "${res.school.name}" registered & Principal login created`,
          schoolCode: res.school.code,
          userId: res.principal.userId,
          secretLabel: 'Principal Temporary Password',
          secretValue: schoolForm.principalPassword,
          note: 'Share these credentials securely with the School Principal. The Principal must change their password on first login.',
        });
        await Promise.all([loadOverview(), loadLogs()]);
      }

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
        principalPassword: generateStrongTempPassword(),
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
      if (demoMode) {
        const now = new Date().toISOString();
        const nextSchools = demoState.schools.map((s) =>
          s.schoolId === editingSchool.schoolId
            ? {
                ...s,
                name: editForm.name,
                code: editForm.code,
                address: editForm.address,
                city: editForm.city,
                state: editForm.state,
                contactNumber: editForm.contactNumber,
                email: editForm.email,
                logoUrl: editForm.logoUrl,
                principalName: editForm.principalName,
                principalEmail: editForm.principalEmail,
                status: editForm.status,
                updatedAt: now,
                subscription: {
                  schoolId: s.schoolId,
                  plan: editForm.plan,
                  status: editForm.subscriptionStatus,
                  maxBuses: Number(editForm.maxBuses),
                  maxStudents: Number(editForm.maxStudents),
                  monthlyFeeInr: Number(editForm.monthlyFeeInr),
                  renewalDate: editForm.renewalDate || s.subscription?.renewalDate || '',
                  updatedAt: now,
                },
              }
            : s
        );
        const nextState: DemoPlatformState = {
          ...demoState,
          schools: nextSchools,
          auditLogs: [
            {
              id: `demo_plog_${Date.now()}`,
              schoolId: editingSchool.schoolId,
              actorUserId: 'demo.superadmin',
              actorRole: 'super_admin',
              action: 'demo_school_updated',
              entityType: 'school',
              entityId: editingSchool.schoolId,
              summary: `TEST DATA — Updated demo school "${editForm.name}".`,
              createdAt: now,
            },
            ...demoState.auditLogs,
          ],
        };
        setDemoState(nextState);
        setOverview(computeDemoOverview(nextState));
        setLogs(auditSchoolFilter ? nextState.auditLogs.filter((l) => l.schoolId === auditSchoolFilter) : nextState.auditLogs);
        setEditingSchool(null);
        setNotice(`Updated "${editForm.name}" (TEST DATA).`);
      } else {
        const updated = await updateManagedSchool(editingSchool.schoolId, {
          ...editForm,
          maxBuses: Number(editForm.maxBuses),
          maxStudents: Number(editForm.maxStudents),
          monthlyFeeInr: Number(editForm.monthlyFeeInr),
        });
        setEditingSchool(null);
        setNotice(`Updated "${updated.name}" (${updated.status}).`);
        await Promise.all([loadOverview(), loadLogs()]);
      }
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
      if (demoMode) {
        const nextState: DemoPlatformState = {
          ...demoState,
          schools: demoState.schools.map((s) =>
            s.schoolId === school.schoolId ? { ...s, status: nextStatus, updatedAt: new Date().toISOString() } : s
          ),
        };
        setDemoState(nextState);
        setOverview(computeDemoOverview(nextState));
        setNotice(`"${school.name}" set to ${nextStatus} (TEST DATA).`);
      } else {
        await updateManagedSchool(school.schoolId, { status: nextStatus });
        setNotice(
          nextStatus === 'active'
            ? `"${school.name}" reactivated.`
            : `"${school.name}" deactivated and all active school sessions revoked.`
        );
        await Promise.all([loadOverview(), loadLogs()]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update school status.');
    }
  };

  const handleIssuePrincipalReset = async (school: ManagedSchool) => {
    setError('');
    setNotice('');
    try {
      if (demoMode) {
        const fakeCode = `DEMO-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        setRevealedCard({
          title: `Simulated Principal reset code for "${school.name}" [TEST DATA]`,
          schoolCode: school.code,
          userId: school.principalUserId,
          secretLabel: 'Demo Reset Code',
          secretValue: fakeCode,
          note: 'TEST DATA — In Demo Mode, no login or OTP is required.',
        });
      } else {
        const res = await issuePrincipalResetCode(school.schoolId);
        setRevealedCard({
          title: `One-time Principal reset code for "${school.name}"`,
          schoolCode: school.code,
          userId: res.userId,
          secretLabel: 'Reset Code (valid 15 min)',
          secretValue: res.resetCode,
          note: 'Share this single-use code with the Principal to reset their password on the normal TrackMyBus login screen.',
        });
        await loadLogs();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not issue Principal reset code.');
    }
  };

  const handleSavePlatformSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settingsDraft) return;
    setSavingSettings(true);
    setError('');
    setNotice('');
    try {
      if (demoMode) {
        const saved = { ...settingsDraft, updatedAt: new Date().toISOString() };
        const nextState: DemoPlatformState = {
          ...demoState,
          platformSettings: saved,
        };
        setDemoState(nextState);
        setOverview(computeDemoOverview(nextState));
        setSettingsDraft(saved);
        setNotice('Demo global platform settings updated locally (TEST DATA).');
      } else {
        const saved = await savePlatformSettings(settingsDraft);
        setSettingsDraft(saved);
        setOverview((prev) => (prev ? { ...prev, platformSettings: saved } : prev));
        setNotice('Global platform and map provider settings saved.');
        await loadLogs();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save platform settings.');
    } finally {
      setSavingSettings(false);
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
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1D4ED8] text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900 truncate">
                {currentUser?.displayName || 'Demo Platform Owner'}
              </div>
              <div className="text-[11px] text-slate-500 font-mono truncate">
                {currentUser?.userId || 'demo.superadmin'}
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="p-2 text-slate-500 hover:text-red-600 rounded-lg hover:bg-red-50 cursor-pointer"
              title={demoMode ? 'Switch Role' : 'Logout'}
              aria-label={demoMode ? 'Switch Role' : 'Logout'}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
          {!demoMode && (
            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
            >
              <KeyRound className="w-3 h-3" />
              Change Password
            </button>
          )}
          <button
            type="button"
            onClick={onExitToPublicLogin}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-[#1D4ED8] bg-blue-50/70 border border-blue-100 rounded-lg hover:bg-blue-50 cursor-pointer"
          >
            <ArrowLeft className="w-3 h-3" />
            {demoMode ? 'Switch Demo Role' : 'Public School Login'}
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
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap cursor-pointer ${
                activeTab === item.id
                  ? 'bg-[#1D4ED8] text-white'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto space-y-6">
          {demoMode && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-bold">DEMO MODE · TEST DATA</span> — Authentication is temporarily disabled for testing. All schools, metrics, and audit entries are synthetic browser demo data.
              </div>
              <button
                type="button"
                onClick={onExitToPublicLogin}
                className="px-3 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-semibold hover:bg-amber-100 cursor-pointer"
              >
                Switch Role
              </button>
            </div>
          )}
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

          {/* One-Time Revealed Credentials / Reset Code Card */}
          {revealedCard && (
            <div className="rounded-2xl border border-blue-200 bg-blue-50/80 p-5 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-[#1E3A8A]">{revealedCard.title}</div>
                  <p className="text-xs text-blue-800 mt-0.5">{revealedCard.note}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setRevealedCard(null)}
                  className="text-xs font-semibold text-blue-700 hover:text-[#1E3A8A] cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {revealedCard.schoolCode && (
                  <div className="rounded-xl bg-white border border-blue-200 px-3.5 py-2.5">
                    <div className="text-[11px] text-slate-500">School Code</div>
                    <div className="text-sm font-mono font-bold text-slate-900">
                      {revealedCard.schoolCode}
                    </div>
                  </div>
                )}
                <div className="rounded-xl bg-white border border-blue-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500">Principal User ID</div>
                    <div className="text-sm font-mono font-bold text-slate-900 truncate">
                      {revealedCard.userId}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(revealedCard.userId, 'Principal User ID')}
                    className="p-1.5 text-slate-500 hover:text-[#1D4ED8] cursor-pointer"
                    aria-label="Copy User ID"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
                <div className="rounded-xl bg-white border border-blue-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[11px] text-slate-500">{revealedCard.secretLabel}</div>
                    <div className="text-sm font-mono font-bold text-[#1D4ED8] truncate">
                      {revealedCard.secretValue}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(revealedCard.secretValue, revealedCard.secretLabel)
                    }
                    className="p-1.5 text-slate-500 hover:text-[#1D4ED8] cursor-pointer"
                    aria-label="Copy secret"
                  >
                    <Copy className="w-4 h-4" />
                  </button>
                </div>
              </div>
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
                                  onClick={() => handleIssuePrincipalReset(s)}
                                  className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-blue-50 hover:text-[#1D4ED8] font-medium cursor-pointer"
                                >
                                  Reset Principal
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
    </div>
  );
}
