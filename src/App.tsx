import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  BusFront,
  CalendarClock,
  ClipboardCheck,
  FileCode2,
  History,
  Info,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  Navigation,
  QrCode,
  Settings,
  ShieldCheck,
  Smartphone,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { auth, logOut, testConnection } from './lib/firebase.ts';
import {
  isAllowedAuthRole,
  isValidAuthUser,
  logoutSession,
  restoreSession,
  syncTenantMetrics,
  type AppAuthRole,
  type AuthUser,
} from './lib/authClient.ts';
import { useSchoolData } from './hooks/useSchoolData.ts';
import { useLiveSocket } from './hooks/useLiveSocket.ts';
import { BRAND } from './config/brand.ts';
import { apiUrl, getApiConfigError, getApiCredentialsMode, getApiDiagnosticTarget } from './config/runtime.ts';
import {
  checkForSelfHostedOtaUpdate,
  markOtaBundleReady,
  type OtaUpdateStatus,
} from './lib/otaUpdater.ts';
import { stopNativeForegroundService } from './lib/nativeLocationBridge.ts';
import {
  clearNavState,
  exitNativeApp,
  loadNavState,
  saveNavState,
  subscribeAndroidBackButton,
} from './lib/nativeNavigation.ts';
import { UpdateNoticeBanner } from './components/UpdateNoticeBanner.tsx';
import { TrackMyBusLogo } from './components/TrackMyBusLogo.tsx';
import { SplashScreen } from './components/SplashScreen.tsx';
import { AboutView } from './components/AboutView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { SignInScreen } from './components/SignInScreen.tsx';
import { ChangePasswordModal } from './components/ChangePasswordModal.tsx';
import { UserAccountsView } from './components/UserAccountsView.tsx';
import { AdminManagement } from './components/AdminManagement.tsx';
import { DriverPortal } from './components/DriverPortal.tsx';
import { ConductorPortal } from './components/ConductorPortal.tsx';
import { ParentPortal } from './components/ParentPortal.tsx';
import { TeacherPortal } from './components/TeacherPortal.tsx';
import { TransportManagerDashboard } from './components/dashboards/TransportManagerDashboard.tsx';
import { PrincipalDashboard } from './components/dashboards/PrincipalDashboard.tsx';
import { SchoolOwnerDashboard } from './components/dashboards/SchoolOwnerDashboard.tsx';
import { OfflineStatusBanner } from './components/dashboard/DashboardPrimitives.tsx';
import { ExitConfirmModal } from './components/dashboard/ExitConfirmModal.tsx';
import {
  canSwitchToView,
  getAuthorizedSwitchViews,
  isManagementRole,
  type DashboardPortalView,
} from './components/dashboard/roleAccess.ts';
import { ArchitectureView } from './components/ArchitectureView.tsx';
import { MapSettingsView } from './components/MapSettingsView.tsx';
import { SuperAdminPortal } from './components/SuperAdminPortal.tsx';

type PortalView = DashboardPortalView;
type SplashPhase = 'loading' | 'error' | 'exiting' | 'hidden';

function isHiddenSuperAdminRoute(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.pathname === '/super-admin' ||
    window.location.pathname.startsWith('/super-admin/') ||
    window.location.hash.startsWith('#/super-admin')
  );
}

const ADMIN_NAV = [
  { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { id: 'accounts', label: 'User Accounts', icon: UserCog },
  { id: 'students', label: 'Students & QR', icon: QrCode },
  { id: 'fleet', label: 'Buses & Routes', icon: BusFront },
  { id: 'people', label: 'Parents & Crew', icon: Users },
  { id: 'trips', label: 'Trips Schedule', icon: CalendarClock },
  { id: 'attendance', label: 'Attendance', icon: ClipboardCheck },
  { id: 'alerts', label: 'Alerts & Notices', icon: AlertTriangle },
  { id: 'audit', label: 'Audit Logs', icon: History },
  { id: 'architecture', label: 'System Blueprint', icon: FileCode2 },
  { id: 'settings', label: 'Map Settings', icon: Settings },
  { id: 'about', label: `About ${BRAND.name}`, icon: Info },
];

const ROLE_LABELS: Record<AppAuthRole, string> = {
  super_admin: 'Platform Owner',
  school_owner: 'School Owner',
  principal: 'Principal',
  admin: 'Transport Manager',
  teacher: 'Class Teacher',
  driver: 'Driver',
  conductor: 'Conductor',
  school_staff: 'School Staff',
  parent: 'Parent',
};

const AVATAR_IMG = '/src/assets/images/transport_coordinator_avatar_1798006090198.jpg';
const MIN_SPLASH_MS = 600;
const INIT_TIMEOUT_MS = 8500;

function AppInner() {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [backendUser, setBackendUser] = useState<AuthUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [splashPhase, setSplashPhase] = useState<SplashPhase>('loading');
  const [splashStatus, setSplashStatus] = useState('Initializing live tracking services...');
  const [initError, setInitError] = useState<string | null>(null);
  const [startupWarning, setStartupWarning] = useState<string | null>(null);
  const [initAttempt, setInitAttempt] = useState(0);

  const [onSuperRoute, setOnSuperRoute] = useState<boolean>(() => isHiddenSuperAdminRoute());
  const [portal, setPortal] = useState<PortalView>('admin');
  const [adminSection, setAdminSection] = useState('dashboard');
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showExitModal, setShowExitModal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobilePreview, setMobilePreview] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [otaStatus, setOtaStatus] = useState<OtaUpdateStatus>({ kind: 'idle' });
  const navHistoryRef = useRef<Array<{ portal: PortalView; adminSection: string }>>([]);
  const navInitializedForRef = useRef<string | null>(null);

  // Confirm to Capacitor OTA updater that this bundle mounted cleanly (prevents auto-rollback)
  useEffect(() => {
    void markOtaBundleReady();
    const timer = window.setTimeout(() => {
      void checkForSelfHostedOtaUpdate().then((status) => {
        if (status.kind !== 'idle') setOtaStatus(status);
      });
    }, 3500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    const syncRoute = () => setOnSuperRoute(isHiddenSuperAdminRoute());
    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);
    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
    };
  }, []);

  const authUnsubRef = useRef<(() => void) | null>(null);
  const mountedAtRef = useRef<number>(Date.now());

  const runInitialization = useCallback(async (isReplay = false) => {
    mountedAtRef.current = Date.now();
    setSplashPhase('loading');
    setInitError(null);
    setStartupWarning(null);
    setSplashStatus(
      isReplay ? 'Launching TrackMyBus...' : 'Restoring secure session...'
    );

    if (authUnsubRef.current) {
      authUnsubRef.current();
      authUnsubRef.current = null;
    }

    let settled = false;
    const timeoutId = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        setStartupWarning(
          `Backend server (${getApiDiagnosticTarget()}) is taking longer than expected to respond. You can try logging in once it wakes up.`
        );
        setAuthReady(true);
        setSplashPhase('exiting');
      }
    }, INIT_TIMEOUT_MS);

    try {
      const apiConfigError = getApiConfigError();
      const healthCheck = (async (): Promise<string | null> => {
        if (apiConfigError) return apiConfigError;
        const hcCtrl = new AbortController();
        const hcTimer = window.setTimeout(() => hcCtrl.abort(), 12000);
        try {
          const res = await fetch(apiUrl('/api/health'), {
            cache: 'no-store',
            credentials: getApiCredentialsMode(),
            signal: hcCtrl.signal,
          });
          if (!res.ok) {
            return `Backend health check returned HTTP ${res.status} (${getApiDiagnosticTarget()}).`;
          }
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (!ct.includes('application/json')) {
            return `Backend (${getApiDiagnosticTarget()}) returned non-JSON HTML. Verify VITE_API_BASE_URL for this Android APK build.`;
          }
          return null;
        } catch (err) {
          if (err instanceof Error && err.name === 'AbortError') {
            return `Backend server (${getApiDiagnosticTarget()}) is still starting up. Please wait a moment and try logging in.`;
          }
          return `Unable to reach backend (${getApiDiagnosticTarget()}). Check your internet connection and HTTPS backend URL.`;
        } finally {
          window.clearTimeout(hcTimer);
        }
      })();

      const fbAuthPromise = new Promise<User | null>((resolve) => {
        let fbSettled = false;
        const fbTimer = window.setTimeout(() => {
          if (!fbSettled) {
            fbSettled = true;
            resolve(null);
          }
        }, 4000);
        try {
          const unsub = onAuthStateChanged(
            auth,
            (nextUser) => {
              setFirebaseUser(nextUser);
              if (!fbSettled) {
                fbSettled = true;
                window.clearTimeout(fbTimer);
                resolve(nextUser);
              }
            },
            () => {
              if (!fbSettled) {
                fbSettled = true;
                window.clearTimeout(fbTimer);
                resolve(null);
              }
            }
          );
          authUnsubRef.current = unsub;
        } catch {
          if (!fbSettled) {
            fbSettled = true;
            window.clearTimeout(fbTimer);
            resolve(null);
          }
        }
      });

      const [, restoredBackendUser, healthWarning] = await Promise.all([
        fbAuthPromise,
        isReplay || apiConfigError ? Promise.resolve(isReplay ? backendUser : null) : restoreSession(),
        isReplay ? Promise.resolve(null) : healthCheck,
        isReplay ? Promise.resolve() : testConnection(),
      ]);

      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);

      if (!isReplay) {
        setBackendUser(restoredBackendUser);
      }
      if (healthWarning) {
        setStartupWarning(healthWarning);
      }
      setAuthReady(true);

      const elapsed = Date.now() - mountedAtRef.current;
      const remaining = Math.max(0, MIN_SPLASH_MS - elapsed);
      setSplashStatus('Ready');
      window.setTimeout(() => {
        setSplashPhase('exiting');
      }, remaining);
    } catch (err) {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      setInitError(
        err instanceof Error
          ? err.message
          : 'Unable to reach TrackMyBus backend services.'
      );
      setSplashPhase('error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void runInitialization(false);
    return () => {
      if (authUnsubRef.current) {
        authUnsubRef.current();
        authUnsubRef.current = null;
      }
    };
  }, [runInitialization, initAttempt]);

  const data = useSchoolData(firebaseUser, authReady, backendUser?.schoolId);

  // Authoritative role resolution strictly from verified backend session or verified Firebase role profile.
  // Never assign a default or fallback role when user/profile/role is missing or invalid.
  const effectiveAuthUser = isValidAuthUser(backendUser) ? backendUser : null;
  const isAuthenticated = Boolean(effectiveAuthUser || firebaseUser);
  const effectiveRole: AppAuthRole | null = effectiveAuthUser
    ? effectiveAuthUser.role
    : data.roleReady && isAllowedAuthRole(data.role)
    ? data.role
    : null;
  const isAdminSession = isManagementRole(effectiveRole);
  const authorizedSwitchViews = useMemo(
    () => getAuthorizedSwitchViews(effectiveRole),
    [effectiveRole]
  );
  const isDashboardPortal =
    portal === 'school_owner' || portal === 'principal' || portal === 'admin';

  // Prevent URL tampering: non-super-admin users can never remain on /super-admin routes
  useEffect(() => {
    if (!authReady || !onSuperRoute) return;
    if (effectiveRole !== 'super_admin') {
      if (window.location.hash.startsWith('#/super-admin')) {
        window.location.hash = '';
      }
      if (window.location.pathname.startsWith('/super-admin')) {
        window.history.replaceState({}, '', '/');
      }
      setOnSuperRoute(false);
    }
  }, [authReady, onSuperRoute, effectiveRole]);

  // Route automatically to the authenticated role dashboard (restoring last valid section on browser refresh)
  useEffect(() => {
    if (!authReady || !isAuthenticated || !effectiveRole || effectiveRole === 'super_admin') return;
    const sessionKey = effectiveAuthUser?.userId || firebaseUser?.uid || effectiveRole;
    if (navInitializedForRef.current === sessionKey) return;
    navInitializedForRef.current = sessionKey;
    const saved = loadNavState(sessionKey);
    if (saved && isAllowedAuthRole(saved.portal) && saved.portal !== 'super_admin' && canSwitchToView(effectiveRole, saved.portal as PortalView)) {
      setPortal(saved.portal as PortalView);
      const validSection = ADMIN_NAV.some((n) => n.id === saved.adminSection) ? saved.adminSection : 'dashboard';
      setAdminSection(isManagementRole(effectiveRole) ? validSection : 'dashboard');
    } else {
      setPortal(effectiveRole);
      setAdminSection('dashboard');
    }
    setShowAboutModal(false);
  }, [authReady, isAuthenticated, effectiveRole, effectiveAuthUser?.userId, firebaseUser?.uid]);

  // Persist current view across browser refreshes (never ends session)
  useEffect(() => {
    if (!authReady || !isAuthenticated || !effectiveRole || effectiveRole === 'super_admin') return;
    const sessionKey = effectiveAuthUser?.userId || firebaseUser?.uid || '';
    if (!sessionKey) return;
    saveNavState(sessionKey, { portal, adminSection });
  }, [authReady, isAuthenticated, effectiveRole, effectiveAuthUser?.userId, firebaseUser?.uid, portal, adminSection]);

  // Sync live Firestore counts to the backend so Super Admin overview stays current
  useEffect(() => {
    if (
      !authReady ||
      !firebaseUser ||
      !effectiveAuthUser ||
      (effectiveAuthUser.role !== 'school_owner' &&
        effectiveAuthUser.role !== 'principal' &&
        effectiveAuthUser.role !== 'admin') ||
      data.loading
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      void syncTenantMetrics({
        students: data.students.length,
        parents: data.parents.length,
        buses: data.buses.length,
        drivers: data.drivers.length,
        conductors: data.conductors.length,
        routes: data.routes.length,
        activeTrips: data.trips.filter(
          (t) =>
            t.status === 'in_progress' ||
            t.status === 'delayed' ||
            t.status === 'breakdown'
        ).length,
        openAlerts: data.alerts.filter((a) => a.status === 'open').length,
      }).catch(() => {
        // Silent background metric sync
      });
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [
    authReady,
    firebaseUser,
    backendUser,
    data.loading,
    data.students.length,
    data.parents.length,
    data.buses.length,
    data.drivers.length,
    data.conductors.length,
    data.routes.length,
    data.trips,
    data.alerts,
  ]);

  const effectiveUid = effectiveAuthUser?.userId || firebaseUser?.uid || 'user';
  const linkedEntityId = effectiveAuthUser?.linkedEntityId || '';

  // Strictly scoped records for driver, conductor, and parent accounts
  const parentChildren = useMemo(() => {
    if (effectiveRole !== 'parent') return data.students;
    return data.students.filter(
      (s) =>
        (Array.isArray(s.parentUids) &&
          (s.parentUids.includes(effectiveUid) ||
            (firebaseUser?.uid ? s.parentUids.includes(firebaseUser.uid) : false))) ||
        (linkedEntityId && s.parentId === linkedEntityId)
    );
  }, [effectiveRole, data.students, effectiveUid, firebaseUser?.uid, linkedEntityId]);

  const scopedBuses = useMemo(() => {
    if (effectiveRole === 'driver') {
      const myDriverIds = new Set(
        data.drivers
          .filter(
            (d) =>
              d.uid === effectiveUid ||
              (firebaseUser?.uid ? d.uid === firebaseUser.uid : false) ||
              (linkedEntityId && d.id === linkedEntityId)
          )
          .map((d) => d.id)
      );
      if (linkedEntityId) myDriverIds.add(linkedEntityId);
      const myAssignedBusIds = new Set(
        data.drivers
          .filter((d) => myDriverIds.has(d.id))
          .map((d) => d.assignedBusId)
          .filter(Boolean)
      );
      return data.buses.filter(
        (b) => (b.driverId && myDriverIds.has(b.driverId)) || myAssignedBusIds.has(b.id)
      );
    }
    if (effectiveRole === 'conductor') {
      const myConductorIds = new Set(
        data.conductors
          .filter(
            (c) =>
              c.uid === effectiveUid ||
              (firebaseUser?.uid ? c.uid === firebaseUser.uid : false) ||
              (linkedEntityId && c.id === linkedEntityId)
          )
          .map((c) => c.id)
      );
      if (linkedEntityId) myConductorIds.add(linkedEntityId);
      const myAssignedBusIds = new Set(
        data.conductors
          .filter((c) => myConductorIds.has(c.id))
          .map((c) => c.assignedBusId)
          .filter(Boolean)
      );
      return data.buses.filter(
        (b) => (b.conductorId && myConductorIds.has(b.conductorId)) || myAssignedBusIds.has(b.id)
      );
    }
    if (effectiveRole === 'parent') {
      const childBusIds = new Set(parentChildren.map((s) => s.busId).filter(Boolean));
      return data.buses.filter((b) => childBusIds.has(b.id));
    }
    return data.buses;
  }, [
    effectiveRole,
    effectiveUid,
    firebaseUser?.uid,
    linkedEntityId,
    data.drivers,
    data.conductors,
    data.buses,
    parentChildren,
  ]);

  const scopedTrips = useMemo(() => {
    if (effectiveRole === 'driver' || effectiveRole === 'conductor' || effectiveRole === 'parent') {
      const busIdSet = new Set(scopedBuses.map((b) => b.id));
      return data.trips.filter((t) => busIdSet.has(t.busId));
    }
    return data.trips;
  }, [effectiveRole, scopedBuses, data.trips]);

  const allowedBusIds = useMemo(() => {
    if (effectiveRole === 'super_admin') {
      return data.buses.map((b) => b.id);
    }
    return scopedBuses.map((b) => b.id);
  }, [effectiveRole, data.buses, scopedBuses]);

  const socket = useLiveSocket(
    isAdminSession ? portal : effectiveRole || 'parent',
    allowedBusIds,
    Boolean(isAuthenticated && authReady && effectiveRole),
    {
      schoolId: effectiveRole === 'super_admin' ? undefined : effectiveAuthUser?.schoolId,
    }
  );

  useEffect(() => {
    if (!socket.lastEvent?.title) return;
    setToast(
      `${socket.lastEvent.title}${socket.lastEvent.message ? ' — ' + socket.lastEvent.message : ''}`
    );
    const t = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(t);
  }, [socket.lastEvent]);

  const handleCredentialLogin = (user: AuthUser) => {
    if (
      !isValidAuthUser(user) ||
      !Object.prototype.hasOwnProperty.call(ROLE_LABELS, user.role)
    ) {
      setToast('Login response was invalid (missing or unrecognized user role). Please verify backend configuration and try again.');
      return;
    }
    setBackendUser(user);
    if (user.role !== 'super_admin') {
      setPortal(user.role);
      setAdminSection('dashboard');
    }
    setShowAboutModal(false);
    setToast(`Welcome, ${user.displayName} (${ROLE_LABELS[user.role]}).`);
  };

  const handleExitSuperRoute = () => {
    if (window.location.hash.startsWith('#/super-admin')) {
      window.location.hash = '';
    }
    if (window.location.pathname.startsWith('/super-admin')) {
      window.history.pushState({}, '', '/');
    }
    setOnSuperRoute(false);
  };

  const isAtHomeDashboard =
    !showAboutModal &&
    !showChangePassword &&
    !mobileMenuOpen &&
    effectiveRole !== null &&
    portal === effectiveRole &&
    (!isDashboardPortal || adminSection === 'dashboard');

  const navigateTo = useCallback(
    (next: { portal?: PortalView; adminSection?: string; showAbout?: boolean; showPassword?: boolean }) => {
      const nextPortal = next.portal ?? portal;
      const nextSection = next.adminSection ?? adminSection;
      const nextAbout = next.showAbout ?? false;
      const nextPassword = next.showPassword ?? false;
      const changed =
        nextPortal !== portal ||
        nextSection !== adminSection ||
        nextAbout !== showAboutModal ||
        nextPassword !== showChangePassword;
      if (changed) {
        if (nextPortal !== portal || nextSection !== adminSection) {
          navHistoryRef.current = [
            ...navHistoryRef.current.slice(-24),
            { portal, adminSection },
          ];
        }
        try {
          window.history.pushState({ tmbInternalNav: true }, '', window.location.href);
        } catch {
          // Ignore restricted history state environments
        }
      }
      setPortal(nextPortal);
      setAdminSection(nextSection);
      setShowAboutModal(nextAbout);
      setShowChangePassword(nextPassword);
      setShowExitModal(false);
      setMobileMenuOpen(false);
    },
    [portal, adminSection, showAboutModal, showChangePassword]
  );

  const goToDashboard = useCallback(() => {
    if (!effectiveRole || effectiveRole === 'super_admin') return;
    navHistoryRef.current = [];
    setPortal(effectiveRole);
    setAdminSection('dashboard');
    setShowAboutModal(false);
    setShowChangePassword(false);
    setShowExitModal(false);
    setMobileMenuOpen(false);
  }, [effectiveRole]);

  const handleBackNavigation = useCallback(() => {
    if (mobileMenuOpen) {
      setMobileMenuOpen(false);
      return;
    }
    if (showExitModal) {
      setShowExitModal(false);
      return;
    }
    if (showChangePassword && !backendUser?.mustChangePassword) {
      setShowChangePassword(false);
      return;
    }
    if (showAboutModal) {
      setShowAboutModal(false);
      return;
    }
    const prev = navHistoryRef.current.pop();
    if (prev && effectiveRole && canSwitchToView(effectiveRole, prev.portal)) {
      setPortal(prev.portal);
      setAdminSection(prev.adminSection);
      return;
    }
    if (effectiveRole && effectiveRole !== 'super_admin') {
      const onSubSection = isDashboardPortal && adminSection !== 'dashboard';
      const onSwitchedPortal = portal !== effectiveRole;
      if (onSubSection || onSwitchedPortal) {
        setPortal(effectiveRole);
        setAdminSection('dashboard');
        return;
      }
    }
    setShowExitModal(true);
  }, [
    mobileMenuOpen,
    showExitModal,
    showChangePassword,
    backendUser?.mustChangePassword,
    showAboutModal,
    effectiveRole,
    isDashboardPortal,
    adminSection,
    portal,
  ]);

  const handleBackRef = useRef(handleBackNavigation);
  handleBackRef.current = handleBackNavigation;

  // Bind Android hardware/system Back button & browser popstate safely while authenticated
  useEffect(() => {
    if (!authReady || !isAuthenticated || !effectiveRole || effectiveRole === 'super_admin') return;
    try {
      window.history.pushState({ tmbRootGuard: true }, '', window.location.href);
    } catch {
      // Ignore restricted history state environments
    }
    const onPopState = () => {
      if (isHiddenSuperAdminRoute()) return;
      handleBackRef.current();
      try {
        window.history.pushState({ tmbRootGuard: true }, '', window.location.href);
      } catch {
        // Ignore restricted history state environments
      }
    };
    window.addEventListener('popstate', onPopState);
    const unsubNative = subscribeAndroidBackButton(() => {
      handleBackRef.current();
    });
    return () => {
      window.removeEventListener('popstate', onPopState);
      unsubNative();
    };
  }, [authReady, isAuthenticated, effectiveRole]);

  const handleSecureLogout = async () => {
    setMobileMenuOpen(false);
    setShowAboutModal(false);
    setShowChangePassword(false);
    setShowExitModal(false);
    navHistoryRef.current = [];
    navInitializedForRef.current = null;
    clearNavState(effectiveAuthUser?.userId || firebaseUser?.uid);
    try {
      await stopNativeForegroundService();
    } catch {
      // Ignore if native GPS service plugin is unavailable or already stopped
    }
    try {
      await logoutSession();
    } catch {
      // Clear local session state regardless
    }
    if (firebaseUser) {
      try {
        await logOut();
      } catch {
        // Ignore firebase logout edge case
      }
    }
    setBackendUser(null);
    setFirebaseUser(null);
    setPortal('admin');
    setAdminSection('dashboard');
    setToast(null);
  };

  const handleRetryInit = () => {
    setInitAttempt((n) => n + 1);
  };

  const handleReplaySplash = () => {
    void runInitialization(true);
  };

  const splashOverlay =
    splashPhase !== 'hidden' ? (
      <SplashScreen
        phase={splashPhase}
        statusText={splashStatus}
        errorMessage={initError}
        onRetry={handleRetryInit}
        onExited={() => setSplashPhase('hidden')}
      />
    ) : null;

  if (!authReady || splashPhase === 'error') {
    return splashOverlay;
  }

  // Unauthenticated users ALWAYS see the single unified Login screen (even at /super-admin)
  if (!isAuthenticated) {
    return (
      <>
        {splashOverlay}
        <SignInScreen
          onCredentialLogin={handleCredentialLogin}
          onReplaySplash={handleReplaySplash}
          startupWarning={startupWarning}
        />
      </>
    );
  }

  // Block navigation if an authenticated session has no valid verified role (no default role assigned)
  if (!effectiveRole) {
    if (firebaseUser && !effectiveAuthUser && !data.roleReady) {
      return (
        <>
          {splashOverlay}
          <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 text-center space-y-3">
              <div className="text-sm font-semibold text-slate-900">Verifying account role...</div>
              <p className="text-xs text-slate-500">Checking your TrackMyBus profile permissions securely.</p>
            </div>
          </div>
        </>
      );
    }
    return (
      <>
        {splashOverlay}
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-red-200 rounded-2xl p-6 space-y-4">
            <div className="flex items-start gap-2.5 text-red-700">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <h1 className="text-sm font-semibold text-slate-900">Account Role Unavailable</h1>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  {data.roleError ||
                    'Your login profile is missing a valid role. For security, TrackMyBus does not assign a default role.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleSecureLogout}
              className="w-full rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold py-2.5 cursor-pointer"
            >
              Return to Login
            </button>
          </div>
        </div>
      </>
    );
  }

  // Only verified Super Admin sessions can ever open the Platform Owner Console
  if (effectiveRole === 'super_admin' && effectiveAuthUser) {
    return (
      <>
        {splashOverlay}
        <SuperAdminPortal
          currentUser={effectiveAuthUser}
          livePackets={socket.liveBuses}
          buses={data.buses}
          routes={data.routes}
          stops={data.stops}
          settings={data.settings}
          onAuthenticated={(user) => {
            if (!isValidAuthUser(user) || user.role !== 'super_admin') {
              setToast('Invalid Super Admin authentication response.');
              return;
            }
            setBackendUser(user);
            setToast(`Welcome, ${user.displayName} (Platform Owner).`);
          }}
          onUserUpdated={(updated) => {
            if (isValidAuthUser(updated)) {
              setBackendUser(updated);
            }
          }}
          onLoggedOut={() => {
            setBackendUser(null);
            setToast(null);
          }}
          onExitToPublicLogin={() => {
            void handleSecureLogout().then(handleExitSuperRoute);
          }}
        />
      </>
    );
  }

  const effectiveName =
    effectiveAuthUser?.displayName ||
    firebaseUser?.displayName ||
    firebaseUser?.email?.split('@')[0] ||
    'User';
  const effectiveSubtitle = ROLE_LABELS[effectiveRole];

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {splashOverlay}

      {/* Forced or Voluntary Change Password Modal */}
      {backendUser && (backendUser.mustChangePassword || showChangePassword) && (
        <ChangePasswordModal
          user={backendUser}
          forced={backendUser.mustChangePassword}
          onSuccess={(updated) => {
            setBackendUser(updated);
            setShowChangePassword(false);
            setToast('Password updated securely.');
          }}
          onClose={() => setShowChangePassword(false)}
        />
      )}

      {/* Exit Confirmation Modal for Android Back Press on Home Dashboard */}
      <ExitConfirmModal
        open={showExitModal}
        onCancel={() => setShowExitModal(false)}
        onConfirmExit={() => {
          setShowExitModal(false);
          const exited = exitNativeApp();
          if (!exited) {
            setToast('You are on your home Dashboard. Use Logout to sign out.');
          }
        }}
      />

      {/* Sidebar (Desktop) — Dark Navy Locked Design System */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 bg-[#0F172A] text-white border-r border-slate-800 shrink-0">
        <div className="h-16 px-4 flex items-center border-b border-slate-800">
          <TrackMyBusLogo
            size={36}
            withWordmark
            showTagline
            wordmarkClassName="text-base text-white"
          />
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
          {isDashboardPortal && isAdminSession ? (
            ADMIN_NAV.map((item) => {
              const Icon = item.icon;
              const active = adminSection === item.id && !showAboutModal;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    navigateTo({ adminSection: item.id, showAbout: false });
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors cursor-pointer ${
                    active
                      ? 'bg-amber-400 text-slate-950 font-semibold'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })
          ) : (
            <div className="px-3 py-2 text-xs text-slate-300 space-y-3 leading-relaxed">
              <div className="font-semibold text-white flex items-center gap-1.5">
                {portal === 'teacher' && <BookOpen className="w-4 h-4 text-amber-400" />}
                {portal === 'driver' && <Navigation className="w-4 h-4 text-amber-400" />}
                {portal === 'conductor' && <QrCode className="w-4 h-4 text-emerald-400" />}
                {portal === 'school_staff' && <ShieldCheck className="w-4 h-4 text-emerald-400" />}
                {portal === 'parent' && <Users className="w-4 h-4 text-amber-400" />}
                {portal === 'teacher'
                  ? 'Class Teacher View'
                  : portal === 'driver'
                  ? 'Driver Mobile View'
                  : portal === 'conductor'
                  ? 'Conductor QR View'
                  : portal === 'school_staff'
                  ? 'Gate Arrival View'
                  : 'Parent Live View'}
              </div>
              <p className="text-slate-400">
                {portal === 'parent'
                  ? 'Strictly scoped to your linked children and their assigned bus.'
                  : 'Mobile-first touch layout ready for field devices.'}
              </p>
              {backendUser && (
                <button
                  type="button"
                  onClick={() => setShowChangePassword(true)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-white/10 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                  Change Password
                </button>
              )}
              <button
                type="button"
                onClick={() => navigateTo({ showAbout: true })}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                <Info className="w-3.5 h-3.5 text-amber-400" />
                About {BRAND.name}
              </button>
            </div>
          )}
        </nav>

        {/* Account footer */}
        <div className="p-4 border-t border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={firebaseUser?.photoURL || AVATAR_IMG}
                alt={effectiveName}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-full object-cover border border-slate-700 shrink-0"
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">{effectiveName}</div>
                <div className="text-[11px] text-slate-400 truncate">
                  {effectiveSubtitle}
                  {effectiveAuthUser ? ` · ${effectiveAuthUser.userId}` : ''}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleSecureLogout}
              className="p-2 text-slate-400 hover:text-red-400 rounded-lg hover:bg-white/10 cursor-pointer shrink-0"
              aria-label="Logout"
              title="Logout"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
          {backendUser && isAdminSession && (
            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-slate-200 bg-white/5 border border-slate-700 rounded-lg hover:bg-white/10 cursor-pointer"
            >
              <KeyRound className="w-3 h-3 text-amber-400" />
              Change Password
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Mobile-First Dark Navy Header with Left Back, Center Title, Right Dashboard + Safe Area */}
        <header className="bg-[#0F172A] text-white border-b border-slate-800 sticky top-0 z-30 pt-[env(safe-area-inset-top)]">
          <div className="h-16 px-2.5 sm:px-4 lg:px-6 flex items-center justify-between gap-2">
            {/* LEFT: Back Button */}
            <button
              type="button"
              onClick={handleBackNavigation}
              aria-label={isAtHomeDashboard ? 'Back (exit confirmation)' : 'Go back to previous page'}
              title={isAtHomeDashboard ? 'Exit confirmation' : 'Back'}
              className="min-w-[44px] min-h-[44px] px-2.5 inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-800/80 border border-slate-700 text-amber-400 hover:bg-slate-700 active:scale-[0.98] transition-all cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
              <span className="hidden sm:inline text-xs font-semibold text-white">Back</span>
            </button>

            {/* CENTER: Centered App Name / Page Title */}
            <div className="flex-1 min-w-0 flex flex-col items-center justify-center text-center px-1">
              <div className="flex items-center justify-center gap-1.5 min-w-0 max-w-full">
                <span className="font-display text-sm sm:text-base font-bold text-white truncate">
                  {showAboutModal
                    ? `About ${BRAND.name}`
                    : isDashboardPortal
                    ? adminSection === 'dashboard'
                      ? ROLE_LABELS[portal]
                      : ADMIN_NAV.find((n) => n.id === adminSection)?.label || 'Overview'
                    : ROLE_LABELS[portal]}
                </span>
              </div>
              <span className="text-[10px] font-medium text-amber-400/90 truncate max-w-full leading-tight">
                {BRAND.name}
                {effectiveAuthUser?.schoolName ? ` · ${effectiveAuthUser.schoolName}` : ''}
              </span>
            </div>

            {/* RIGHT: Dashboard Button */}
            <button
              type="button"
              onClick={goToDashboard}
              aria-label="Go to Dashboard"
              title="Dashboard"
              className={`min-w-[44px] min-h-[44px] px-2.5 inline-flex items-center justify-center gap-1.5 rounded-xl border transition-all active:scale-[0.98] cursor-pointer shrink-0 ${
                isAtHomeDashboard
                  ? 'bg-amber-400 border-amber-400 text-slate-950 font-bold'
                  : 'bg-slate-800/80 border-amber-400/50 text-amber-400 hover:bg-amber-400 hover:text-slate-950'
              }`}
            >
              <LayoutDashboard className="w-5 h-5" />
              <span className="hidden sm:inline text-xs font-semibold">Dashboard</span>
            </button>
          </div>

          {/* Compact Secondary Toolbar (Menu, Role Switcher, Account Controls — never crowds main header) */}
          <div className="px-3 sm:px-4 lg:px-6 pb-2.5 flex items-center justify-between gap-2 text-xs border-t border-slate-800/70 pt-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen((v) => !v)}
                className="lg:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 hover:bg-slate-700 cursor-pointer shrink-0"
                aria-label="Toggle menu"
              >
                {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
                <span className="font-medium">Menu</span>
              </button>

              {/* Authorized-Only Top Role Switcher (never rendered for unauthorized roles) */}
              {authorizedSwitchViews.length > 0 && (
                <select
                  aria-label="Switch authorized dashboard view"
                  value={portal}
                  onChange={(e) => {
                    const next = e.target.value as PortalView;
                    if (!canSwitchToView(effectiveRole, next)) return;
                    navigateTo({
                      portal: next,
                      adminSection:
                        next === 'school_owner' || next === 'principal' || next === 'admin'
                          ? 'dashboard'
                          : adminSection,
                      showAbout: false,
                    });
                  }}
                  className="px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 border border-slate-700 text-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400 cursor-pointer max-w-[165px] truncate"
                >
                  {authorizedSwitchViews.map((opt) => (
                    <option key={opt.id} value={opt.id} className="bg-[#0F172A] text-white">
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}

              <span className="hidden lg:inline font-medium text-slate-400 truncate max-w-[260px]">
                {effectiveAuthUser?.schoolName
                  ? `${effectiveAuthUser.schoolName}${effectiveAuthUser.schoolCode ? ` (${effectiveAuthUser.schoolCode})` : ''}`
                  : data.school?.name || BRAND.tagline}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Desktop Mobile-Frame Preview Toggle */}
              <button
                type="button"
                onClick={() => setMobilePreview((v) => !v)}
                aria-label={mobilePreview ? 'Switch to full desktop view' : 'Switch to mobile preview frame'}
                title={mobilePreview ? 'Desktop view' : 'Mobile preview'}
                className={`hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  mobilePreview
                    ? 'bg-amber-400 border-amber-400 text-slate-950'
                    : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                }`}
              >
                {mobilePreview ? <Monitor className="w-3.5 h-3.5" /> : <Smartphone className="w-3.5 h-3.5" />}
                <span>{mobilePreview ? 'Desktop' : 'Mobile'}</span>
              </button>

              {backendUser && (
                <button
                  type="button"
                  onClick={() => setShowChangePassword(true)}
                  aria-label="Change Password"
                  title="Change Password"
                  className="p-1.5 text-slate-300 hover:text-amber-400 hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (isDashboardPortal && isAdminSession) {
                    navigateTo({ adminSection: 'about', showAbout: false });
                  } else {
                    navigateTo({ showAbout: !showAboutModal });
                  }
                }}
                aria-label={`About ${BRAND.name}`}
                title={`About ${BRAND.name}`}
                className="p-1.5 text-slate-300 hover:text-amber-400 hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
              >
                <Info className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleSecureLogout}
                className="lg:hidden px-2.5 py-1.5 text-xs font-semibold text-amber-400 border border-slate-700 rounded-lg cursor-pointer hover:bg-white/10"
              >
                Logout
              </button>
            </div>
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden bg-white border-b border-slate-200 p-4 space-y-3 shadow-sm">
            <div className="pb-2 border-b border-slate-100 flex items-center justify-between gap-2">
              <TrackMyBusLogo size={34} withWordmark showTagline />
              <span className="text-[11px] font-medium text-slate-500">{effectiveSubtitle}</span>
            </div>
            {isDashboardPortal && isAdminSession ? (
              <div className="grid grid-cols-2 gap-1.5">
                {ADMIN_NAV.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      navigateTo({ adminSection: item.id, showAbout: false });
                    }}
                    className={`text-left px-3 py-2 text-xs font-medium rounded-lg ${
                      adminSection === item.id && !showAboutModal
                        ? 'bg-[#0F172A] text-amber-400'
                        : 'bg-slate-50 text-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                {backendUser && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowChangePassword(true);
                      setMobileMenuOpen(false);
                    }}
                    className="text-left px-3 py-2 text-xs font-medium rounded-lg bg-slate-50 text-slate-700"
                  >
                    Change Password
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    navigateTo({ showAbout: true });
                  }}
                  className="text-left px-3 py-2 text-xs font-medium rounded-lg bg-slate-50 text-slate-700"
                >
                  About {BRAND.name}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Toast Notification */}
        {toast && (
          <div className="mx-4 lg:mx-8 mt-4 bg-[#0F172A] text-white text-xs rounded-xl px-4 py-3 flex items-center justify-between gap-3">
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-amber-400 hover:text-amber-300 font-semibold cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="mx-4 lg:mx-8 mt-4">
          <OfflineStatusBanner
            isOnline={socket.isOnline}
            reconnecting={socket.serverSyncState === 'retrying'}
            onRetry={socket.refreshLiveState}
          />
        </div>

        {firebaseUser && data.dataError && (
          <div className="mx-4 lg:mx-8 mt-4 bg-red-50 border border-red-200 text-red-800 text-xs rounded-xl px-4 py-3">
            {data.dataError}
          </div>
        )}

        <UpdateNoticeBanner status={otaStatus} />

        <main
          className={`flex-1 w-full mx-auto transition-all ${
            mobilePreview
              ? 'max-w-[430px] my-6 px-3 py-4 rounded-[28px] border-4 border-[#0F172A] bg-slate-50 shadow-2xl overflow-hidden'
              : 'p-4 lg:p-8 max-w-[1440px]'
          }`}
        >
          {showAboutModal ? (
            <AboutView
              onBack={handleBackNavigation}
              onReplaySplash={handleReplaySplash}
            />
          ) : firebaseUser && data.loading ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-24 bg-white border border-slate-200 rounded-2xl animate-pulse" />
              ))}
            </div>
          ) : isDashboardPortal && isAdminSession ? (
            adminSection === 'dashboard' ? (
              portal === 'school_owner' && canSwitchToView(effectiveRole, 'school_owner') ? (
                <SchoolOwnerDashboard
                  schoolName={effectiveAuthUser?.schoolName || data.school?.name}
                  students={data.students}
                  buses={data.buses}
                  routes={data.routes}
                  stops={data.stops}
                  trips={data.trips}
                  alerts={data.alerts}
                  livePackets={socket.liveBuses}
                  settings={data.settings}
                  mobilePreview={mobilePreview}
                  onNavigateSection={(sec) => navigateTo({ adminSection: sec, showAbout: false })}
                  onSendBroadcast={async (title, message, audience) => {
                    await data.createNotification({
                      type: 'admin_broadcast',
                      title,
                      message,
                      audience,
                    });
                    socket.broadcastEvent({ type: 'notification:new', title, message });
                  }}
                />
              ) : portal === 'principal' && canSwitchToView(effectiveRole, 'principal') ? (
                <PrincipalDashboard
                  schoolName={effectiveAuthUser?.schoolName || data.school?.name}
                  students={data.students}
                  buses={data.buses}
                  routes={data.routes}
                  stops={data.stops}
                  trips={data.trips}
                  attendance={data.attendance}
                  alerts={data.alerts}
                  livePackets={socket.liveBuses}
                  settings={data.settings}
                  mobilePreview={mobilePreview}
                  onNavigateSection={(sec) => navigateTo({ adminSection: sec, showAbout: false })}
                  onUpdateAlert={data.updateAlertStatus}
                  onSendBroadcast={async (title, message, audience) => {
                    await data.createNotification({
                      type: 'admin_broadcast',
                      title,
                      message,
                      audience,
                    });
                    socket.broadcastEvent({ type: 'notification:new', title, message });
                  }}
                />
              ) : (
                <TransportManagerDashboard
                  schoolName={effectiveAuthUser?.schoolName || data.school?.name}
                  students={data.students}
                  buses={data.buses}
                  drivers={data.drivers}
                  routes={data.routes}
                  stops={data.stops}
                  trips={data.trips}
                  attendance={data.attendance}
                  alerts={data.alerts}
                  livePackets={socket.liveBuses}
                  settings={data.settings}
                  mobilePreview={mobilePreview}
                  onNavigateSection={(sec) => navigateTo({ adminSection: sec, showAbout: false })}
                  onUpdateAlert={data.updateAlertStatus}
                  onSendBroadcast={async (title, message, audience) => {
                    await data.createNotification({
                      type: 'admin_broadcast',
                      title,
                      message,
                      audience,
                    });
                    socket.broadcastEvent({ type: 'notification:new', title, message });
                  }}
                />
              )
            ) : adminSection === 'accounts' ? (
              <UserAccountsView
                currentUserId={effectiveAuthUser?.userId || null}
                hasBackendAdminSession={
                  effectiveAuthUser?.role === 'admin' ||
                  effectiveAuthUser?.role === 'principal' ||
                  effectiveAuthUser?.role === 'school_owner'
                }
                schoolId={effectiveAuthUser?.schoolId}
                schoolName={effectiveAuthUser?.schoolName || data.school?.name}
                schoolCode={effectiveAuthUser?.schoolCode}
                drivers={data.drivers}
                conductors={data.conductors}
                staff={data.staff}
                parents={data.parents}
              />
            ) : adminSection === 'architecture' ? (
              <ArchitectureView />
            ) : adminSection === 'about' ? (
              <AboutView onReplaySplash={handleReplaySplash} />
            ) : adminSection === 'settings' ? (
              <MapSettingsView
                settings={data.settings}
                onSaveSettings={data.saveMapSettings}
                onProviderBroadcast={(provider, routing) => {
                  socket.broadcastEvent({
                    type: 'map:provider_changed',
                    title: 'Map Provider Updated',
                    message: `Switched active display to ${provider === 'osm' ? 'OpenStreetMap' : 'Google Maps'} (${routing.toUpperCase()} routing).`,
                  });
                }}
              />
            ) : (
              <AdminManagement
                section={adminSection}
                students={data.students}
                parents={data.parents}
                drivers={data.drivers}
                conductors={data.conductors}
                staff={data.staff}
                buses={data.buses}
                routes={data.routes}
                stops={data.stops}
                qrTokens={data.qrTokens}
                trips={data.trips}
                attendance={data.attendance}
                alerts={data.alerts}
                auditLogs={data.auditLogs}
                studentAssignments={data.studentAssignments}
                settings={data.settings}
                onAddStudent={data.addStudent}
                onUpdateStudent={data.updateStudent}
                onReassignStudent={data.reassignStudentBus}
                onDeleteStudent={data.deleteStudent}
                onRegenerateQr={data.regenerateQrToken}
                onRevokeQr={data.revokeQrToken}
                onAddParent={data.addParent}
                onAddBus={data.addBus}
                onUpdateBus={data.updateBus}
                onAddStop={data.addStop}
                onUpdateStop={data.updateStop}
                onAddRoute={data.addRoute}
                onUpdateRoute={data.updateRoute}
                onAddStaff={data.addStaffMember}
                onCreateTrip={data.createTrip}
                onManualCorrect={data.manualCorrectAttendance}
                onSendBroadcast={async (title, message, audience) => {
                  await data.createNotification({
                    type: 'admin_broadcast',
                    title,
                    message,
                    audience,
                  });
                  socket.broadcastEvent({ type: 'notification:new', title, message });
                }}
                onUpdateAlert={data.updateAlertStatus}
                onSaveSettings={data.saveMapSettings}
              />
            )
          ) : portal === 'teacher' && canSwitchToView(effectiveRole, 'teacher') ? (
            <TeacherPortal
              school={data.school}
              teacherName={effectiveName}
              students={data.students}
              buses={data.buses}
              routes={data.routes}
              stops={data.stops}
              attendance={data.attendance}
              livePackets={socket.liveBuses}
              settings={data.settings}
              mobilePreview={mobilePreview}
              onRefresh={data.refreshReferenceData}
              onNotifyTransport={async (title, message) => {
                await data.createNotification({
                  type: 'admin_broadcast',
                  title,
                  message,
                  audience: 'admin',
                });
                socket.broadcastEvent({ type: 'notification:new', title, message });
              }}
            />
          ) : portal === 'driver' && canSwitchToView(effectiveRole, 'driver') ? (
            <DriverPortal
              schoolId={effectiveAuthUser?.schoolId}
              schoolName={effectiveAuthUser?.schoolName || data.school?.name}
              schoolPhone={data.school?.phone}
              transportMode={socket.transportMode}
              serverSyncState={socket.serverSyncState}
              retryCount={socket.retryCount}
              queuedCount={socket.queuedCount}
              lastHttpStatus={socket.lastHttpStatus}
              lastConfirmedPostAt={socket.lastConfirmedPostAt}
              isOnline={socket.isOnline}
              lastServerSyncAt={socket.lastServerSyncAt}
              lastSendError={socket.lastSendError}
              hasPendingFix={socket.hasPendingFix}
              onRetrySync={socket.retryQueuedSync}
              mobilePreview={mobilePreview}
              verifyAndRecordQrScan={data.verifyAndRecordQrScan}
              userUid={effectiveUid}
              userName={effectiveName}
              buses={scopedBuses}
              routes={data.routes}
              stops={data.stops}
              drivers={data.drivers}
              trips={scopedTrips}
              students={data.students}
              attendance={data.attendance}
              livePackets={socket.liveBuses}
              settings={data.settings}
              sendGpsUpdate={socket.sendGpsUpdate}
              reportDriverState={socket.reportDriverState}
              broadcastEvent={socket.broadcastEvent}
              createNotification={data.createNotification}
              createAlert={data.createAlert}
            />
          ) : (portal === 'conductor' || portal === 'school_staff') &&
            (isAdminSession || effectiveRole === 'conductor' || effectiveRole === 'school_staff') ? (
            <ConductorPortal
              mode={isAdminSession ? portal : effectiveRole === 'school_staff' ? 'school_staff' : 'conductor'}
              staffName={effectiveName}
              schoolName={effectiveAuthUser?.schoolName || data.school?.name}
              buses={effectiveRole === 'conductor' ? scopedBuses : data.buses}
              routes={data.routes}
              stops={data.stops}
              trips={effectiveRole === 'conductor' ? scopedTrips : data.trips}
              students={data.students}
              qrTokens={data.qrTokens}
              attendance={data.attendance}
              livePackets={socket.liveBuses}
              settings={data.settings}
              verifyAndRecordQrScan={data.verifyAndRecordQrScan}
              createAlert={data.createAlert}
              broadcastEvent={socket.broadcastEvent}
            />
          ) : (
            <ParentPortal
              transportMode={socket.transportMode}
              isOnline={socket.isOnline}
              lastServerSyncAt={socket.lastServerSyncAt}
              onRefreshLive={socket.refreshLiveState}
              school={data.school}
              childrenList={parentChildren}
              buses={scopedBuses}
              routes={data.routes}
              stops={data.stops}
              drivers={data.drivers}
              conductors={data.conductors}
              attendance={data.attendance}
              notifications={data.notifications}
              livePackets={socket.liveBuses}
              settings={data.settings}
            />
          )}
        </main>

        {/* Quiet Dark Navy Footer */}
        <footer className="bg-[#0F172A] text-slate-400 border-t border-slate-800 px-4 lg:px-8 py-3 text-[11px] flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong className="text-amber-400 font-semibold">{BRAND.name}</strong> · {BRAND.tagline}
          </span>
          <span className="truncate">
            {effectiveAuthUser?.schoolName || data.school?.name || 'School Fleet Portal'} · {effectiveSubtitle}
          </span>
        </footer>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppInner />
    </ErrorBoundary>
  );
}
