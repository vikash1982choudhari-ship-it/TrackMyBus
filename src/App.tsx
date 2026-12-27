import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  AlertTriangle,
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
  Navigation,
  QrCode,
  Settings,
  ShieldCheck,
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
import { apiUrl } from './config/runtime.ts';
import {
  checkForSelfHostedOtaUpdate,
  markOtaBundleReady,
  type OtaUpdateStatus,
} from './lib/otaUpdater.ts';
import { UpdateNoticeBanner } from './components/UpdateNoticeBanner.tsx';
import { TrackMyBusLogo } from './components/TrackMyBusLogo.tsx';
import { SplashScreen } from './components/SplashScreen.tsx';
import { AboutView } from './components/AboutView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { SignInScreen } from './components/SignInScreen.tsx';
import { ChangePasswordModal } from './components/ChangePasswordModal.tsx';
import { UserAccountsView } from './components/UserAccountsView.tsx';
import { AdminDashboard } from './components/AdminDashboard.tsx';
import { AdminManagement } from './components/AdminManagement.tsx';
import { DriverPortal } from './components/DriverPortal.tsx';
import { ConductorPortal } from './components/ConductorPortal.tsx';
import { ParentPortal } from './components/ParentPortal.tsx';
import { TeacherPortal } from './components/TeacherPortal.tsx';
import { ArchitectureView } from './components/ArchitectureView.tsx';
import { MapSettingsView } from './components/MapSettingsView.tsx';
import { SuperAdminPortal } from './components/SuperAdminPortal.tsx';

type PortalView = 'admin' | 'teacher' | 'driver' | 'conductor' | 'school_staff' | 'parent';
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
  admin: 'Administrator',
  teacher: 'Teacher',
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
  const [initAttempt, setInitAttempt] = useState(0);

  const [onSuperRoute, setOnSuperRoute] = useState<boolean>(() => isHiddenSuperAdminRoute());
  const [portal, setPortal] = useState<PortalView>('admin');
  const [adminSection, setAdminSection] = useState('dashboard');
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [otaStatus, setOtaStatus] = useState<OtaUpdateStatus>({ kind: 'idle' });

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
        setInitError('Startup timed out while connecting to TrackMyBus services.');
        setSplashPhase('error');
      }
    }, INIT_TIMEOUT_MS);

    try {
      const healthCheck = (async () => {
        const res = await fetch(apiUrl('/api/health'), { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`Service health check returned HTTP ${res.status}.`);
        }
      })();

      const fbAuthPromise = new Promise<User | null>((resolve, reject) => {
        try {
          const unsub = onAuthStateChanged(
            auth,
            (nextUser) => {
              setFirebaseUser(nextUser);
              resolve(nextUser);
            },
            (err) => {
              reject(err);
            }
          );
          authUnsubRef.current = unsub;
        } catch (err) {
          reject(err);
        }
      });

      const [, restoredBackendUser] = await Promise.all([
        fbAuthPromise,
        isReplay ? Promise.resolve(backendUser) : restoreSession(),
        isReplay ? Promise.resolve() : healthCheck,
        isReplay ? Promise.resolve() : testConnection(),
      ]);

      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);

      if (!isReplay) {
        setBackendUser(restoredBackendUser);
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
  const isAdminSession =
    effectiveRole === 'admin' ||
    effectiveRole === 'principal' ||
    effectiveRole === 'school_owner';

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

  // Route automatically to the authenticated role dashboard
  useEffect(() => {
    if (!authReady || !isAuthenticated || !effectiveRole || effectiveRole === 'super_admin') return;
    setPortal(
      effectiveRole === 'principal' || effectiveRole === 'school_owner'
        ? 'admin'
        : effectiveRole
    );
    setShowAboutModal(false);
    if (
      effectiveRole === 'admin' ||
      effectiveRole === 'principal' ||
      effectiveRole === 'school_owner'
    ) {
      setAdminSection((prev) => prev || 'dashboard');
    }
  }, [authReady, isAuthenticated, effectiveRole]);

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
      setPortal(
        user.role === 'principal' || user.role === 'school_owner'
          ? 'admin'
          : user.role
      );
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

  const handleSecureLogout = async () => {
    setMobileMenuOpen(false);
    setShowAboutModal(false);
    setShowChangePassword(false);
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

      {/* Sidebar (Desktop) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-4 flex items-center border-b border-slate-200">
          <TrackMyBusLogo
            size={36}
            withWordmark
            showTagline
            wordmarkClassName="text-base"
          />
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
          {portal === 'admin' && isAdminSession ? (
            ADMIN_NAV.map((item) => {
              const Icon = item.icon;
              const active = adminSection === item.id && !showAboutModal;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setAdminSection(item.id);
                    setShowAboutModal(false);
                  }}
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
            })
          ) : (
            <div className="px-3 py-2 text-xs text-slate-600 space-y-3 leading-relaxed">
              <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                {portal === 'teacher' && <BookOpen className="w-4 h-4 text-violet-700" />}
                {portal === 'driver' && <Navigation className="w-4 h-4 text-amber-600" />}
                {portal === 'conductor' && <QrCode className="w-4 h-4 text-emerald-700" />}
                {portal === 'school_staff' && <ShieldCheck className="w-4 h-4 text-emerald-700" />}
                {portal === 'parent' && <Users className="w-4 h-4 text-[#1D4ED8]" />}
                {portal === 'teacher'
                  ? 'Teacher Live View'
                  : portal === 'driver'
                  ? 'Driver Mobile View'
                  : portal === 'conductor'
                  ? 'Conductor QR View'
                  : portal === 'school_staff'
                  ? 'Gate Arrival View'
                  : 'Parent Live View'}
              </div>
              <p className="text-slate-500">
                {portal === 'parent'
                  ? 'Strictly scoped to your linked children and their assigned bus.'
                  : 'Mobile-friendly touch layout ready for field devices.'}
              </p>
              {backendUser && (
                <button
                  type="button"
                  onClick={() => setShowChangePassword(true)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  Change Password
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowAboutModal(true)}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Info className="w-3.5 h-3.5 text-[#1D4ED8]" />
                About {BRAND.name}
              </button>
            </div>
          )}
        </nav>

        {/* Account footer */}
        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={firebaseUser?.photoURL || AVATAR_IMG}
                alt={effectiveName}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
              />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">{effectiveName}</div>
                <div className="text-[11px] text-slate-500 truncate">
                  {effectiveSubtitle}
                  {effectiveAuthUser ? ` · ${effectiveAuthUser.userId}` : ''}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleSecureLogout}
              className="p-2 text-slate-500 hover:text-red-600 rounded-lg hover:bg-red-50 cursor-pointer shrink-0"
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
              className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 cursor-pointer"
            >
              <KeyRound className="w-3 h-3" />
              Change Password
            </button>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean Branded Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="lg:hidden p-2 text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer"
              aria-label="Toggle menu"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
            <div className="lg:hidden shrink-0">
              <TrackMyBusLogo size={32} />
            </div>
            <span className="font-display text-base font-semibold text-slate-900 truncate">
              {showAboutModal
                ? `About ${BRAND.name}`
                : portal === 'admin'
                ? ADMIN_NAV.find((n) => n.id === adminSection)?.label || 'Overview'
                : portal === 'teacher'
                ? `${BRAND.name} Teacher`
                : portal === 'driver'
                ? `${BRAND.name} Driver`
                : portal === 'conductor'
                ? `${BRAND.name} Conductor`
                : portal === 'school_staff'
                ? `${BRAND.name} Gate Staff`
                : `${BRAND.name} Parent`}
            </span>
          </div>

          <div className="flex items-center gap-2 text-xs shrink-0">
            <span className="hidden sm:inline font-medium text-slate-600">
              {effectiveAuthUser?.schoolName
                ? `${effectiveAuthUser.schoolName}${effectiveAuthUser.schoolCode ? ` (${effectiveAuthUser.schoolCode})` : ''}`
                : data.school?.name || BRAND.tagline}
            </span>
            {backendUser && (
              <button
                type="button"
                onClick={() => setShowChangePassword(true)}
                aria-label="Change Password"
                title="Change Password"
                className="p-2 text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (portal === 'admin' && isAdminSession) {
                  setAdminSection('about');
                  setShowAboutModal(false);
                } else {
                  setShowAboutModal((v) => !v);
                }
              }}
              aria-label={`About ${BRAND.name}`}
              title={`About ${BRAND.name}`}
              className="p-2 text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
            >
              <Info className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleSecureLogout}
              className="lg:hidden px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg cursor-pointer hover:bg-slate-50"
            >
              Logout
            </button>
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden bg-white border-b border-slate-200 p-4 space-y-3">
            <div className="pb-2 border-b border-slate-100 flex items-center justify-between gap-2">
              <TrackMyBusLogo size={34} withWordmark showTagline />
              <span className="text-[11px] font-medium text-slate-500">{effectiveSubtitle}</span>
            </div>
            {portal === 'admin' && isAdminSession ? (
              <div className="grid grid-cols-2 gap-1.5">
                {ADMIN_NAV.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setAdminSection(item.id);
                      setShowAboutModal(false);
                      setMobileMenuOpen(false);
                    }}
                    className={`text-left px-3 py-2 text-xs font-medium rounded-lg ${
                      adminSection === item.id && !showAboutModal
                        ? 'bg-[#1D4ED8] text-white'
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
                    setShowAboutModal(true);
                    setMobileMenuOpen(false);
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
          <div className="mx-4 lg:mx-8 mt-4 bg-slate-900 text-white text-xs rounded-xl px-4 py-3 flex items-center justify-between gap-3">
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-slate-300 hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {firebaseUser && data.dataError && (
          <div className="mx-4 lg:mx-8 mt-4 bg-red-50 border border-red-200 text-red-800 text-xs rounded-xl px-4 py-3">
            {data.dataError}
          </div>
        )}

        <UpdateNoticeBanner status={otaStatus} />

        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto">
          {showAboutModal ? (
            <AboutView
              onBack={() => setShowAboutModal(false)}
              onReplaySplash={handleReplaySplash}
            />
          ) : firebaseUser && data.loading ? (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
              ))}
            </div>
          ) : portal === 'admin' && isAdminSession ? (
            adminSection === 'dashboard' ? (
              <AdminDashboard
                roleLabel={
                  effectiveRole === 'school_owner'
                    ? 'School Owner'
                    : effectiveRole === 'principal'
                    ? 'Principal'
                    : 'School Admin'
                }
                schoolName={effectiveAuthUser?.schoolName || data.school?.name}
                students={data.students}
                parents={data.parents}
                buses={data.buses}
                drivers={data.drivers}
                conductors={data.conductors}
                routes={data.routes}
                stops={data.stops}
                trips={data.trips}
                attendance={data.attendance}
                alerts={data.alerts}
                livePackets={socket.liveBuses}
                settings={data.settings}
                onNavigateSection={setAdminSection}
                onUpdateAlert={data.updateAlertStatus}
              />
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
                onAddStop={data.addStop}
                onAddRoute={data.addRoute}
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
          ) : portal === 'teacher' && (isAdminSession || effectiveRole === 'teacher') ? (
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
            />
          ) : portal === 'driver' && (isAdminSession || effectiveRole === 'driver') ? (
            <DriverPortal
              schoolId={effectiveAuthUser?.schoolId}
              schoolName={effectiveAuthUser?.schoolName || data.school?.name}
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
