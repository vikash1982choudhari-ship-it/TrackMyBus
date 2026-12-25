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
import { seedSampleSchoolData } from './lib/seedData.ts';
import {
  logoutSession,
  restoreSession,
  syncTenantMetrics,
  type AppAuthRole,
  type AuthUser,
} from './lib/authClient.ts';
import { useSchoolData } from './hooks/useSchoolData.ts';
import { useDemoSchoolData } from './hooks/useDemoSchoolData.ts';
import { useLiveSocket } from './hooks/useLiveSocket.ts';
import { BRAND } from './config/brand.ts';
import { apiUrl } from './config/runtime.ts';
import { DEMO_MODE, DEMO_SCHOOL_ID, buildDemoAuthUser } from './config/demo.ts';
import {
  checkForSelfHostedOtaUpdate,
  markOtaBundleReady,
  type OtaUpdateStatus,
} from './lib/otaUpdater.ts';
import { UpdateNoticeBanner } from './components/UpdateNoticeBanner.tsx';
import { DemoRoleSelector } from './components/DemoRoleSelector.tsx';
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
  const [demoRole, setDemoRole] = useState<AppAuthRole | null>(() => {
    if (!DEMO_MODE || typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('demoRole');
    const allowed: AppAuthRole[] = [
      'super_admin',
      'principal',
      'admin',
      'teacher',
      'driver',
      'conductor',
      'parent',
      'school_staff',
    ];
    return raw && allowed.includes(raw as AppAuthRole) ? (raw as AppAuthRole) : null;
  });
  const [demoBusId] = useState<string | undefined>(() => {
    if (!DEMO_MODE || typeof window === 'undefined') return undefined;
    const raw = new URLSearchParams(window.location.search).get('busId');
    return raw && /^demo_bus_[1-3]$/.test(raw) ? raw : undefined;
  });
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
      DEMO_MODE
        ? 'Loading TrackMyBus Demo Workspace...'
        : isReplay
        ? 'Launching TrackMyBus...'
        : 'Restoring secure session...'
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

      if (DEMO_MODE) {
        // Temporary Demo Mode: skip login/session/Firebase auth blocking on startup
        if (!isReplay) {
          await healthCheck.catch(() => {
            // Allow offline demo testing even if health check is slow
          });
        }
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        setAuthReady(true);
      } else {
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
      }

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

  const prodData = useSchoolData(DEMO_MODE ? null : firebaseUser, authReady && !DEMO_MODE);
  const demoData = useDemoSchoolData(demoRole || 'admin');
  const data = DEMO_MODE ? demoData : prodData;
  const activeDemoUser = useMemo(
    () => (DEMO_MODE && demoRole ? buildDemoAuthUser(demoRole) : null),
    [demoRole]
  );

  // Authoritative role resolution: Demo Mode uses selected demoRole; production uses backend/Firebase auth
  const effectiveAuthUser = DEMO_MODE ? activeDemoUser : backendUser;
  const isAuthenticated = DEMO_MODE
    ? Boolean(demoRole)
    : Boolean(backendUser || firebaseUser);
  const effectiveRole: AppAuthRole = DEMO_MODE
    ? demoRole || 'admin'
    : backendUser
    ? backendUser.role
    : prodData.isAdminUser
    ? 'admin'
    : 'parent';
  const isAdminSession = effectiveRole === 'admin' || effectiveRole === 'principal';

  // Route automatically to the authenticated / selected role dashboard
  useEffect(() => {
    if (!authReady || !isAuthenticated || effectiveRole === 'super_admin') return;
    setPortal(effectiveRole === 'principal' ? 'admin' : effectiveRole);
    setShowAboutModal(false);
    if (effectiveRole === 'admin' || effectiveRole === 'principal') {
      setAdminSection((prev) => prev || 'dashboard');
    }
  }, [authReady, isAuthenticated, effectiveRole]);

  // Sync live Firestore counts to the backend so Super Admin overview stays current
  useEffect(() => {
    if (
      DEMO_MODE ||
      !authReady ||
      !firebaseUser ||
      !backendUser ||
      (backendUser.role !== 'principal' && backendUser.role !== 'admin') ||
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

  const allowedBusIds = useMemo(() => {
    if (portal === 'parent' || effectiveRole === 'parent') {
      return Array.from(new Set(data.students.map((s) => s.busId).filter(Boolean)));
    }
    if (
      isAdminSession ||
      effectiveRole === 'super_admin' ||
      effectiveRole === 'teacher' ||
      effectiveRole === 'school_staff' ||
      effectiveRole === 'driver' ||
      effectiveRole === 'conductor'
    ) {
      return data.buses.map((b) => b.id);
    }
    return Array.from(new Set(data.students.map((s) => s.busId).filter(Boolean)));
  }, [isAdminSession, effectiveRole, portal, data.buses, data.students]);

  const socket = useLiveSocket(
    isAdminSession ? portal : effectiveRole,
    allowedBusIds,
    Boolean(isAuthenticated && authReady),
    {
      demoMode: DEMO_MODE,
      demoSchoolId: DEMO_SCHOOL_ID,
      schoolId: DEMO_MODE
        ? effectiveRole === 'super_admin'
          ? undefined
          : DEMO_SCHOOL_ID
        : effectiveRole === 'super_admin'
        ? undefined
        : effectiveAuthUser?.schoolId,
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
    setBackendUser(user);
    if (user.role !== 'super_admin') {
      setPortal(user.role === 'principal' ? 'admin' : user.role);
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
    if (DEMO_MODE) {
      setDemoRole(null);
      setPortal('admin');
      setAdminSection('dashboard');
      setToast(null);
      return;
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

  // DEMO MODE: Splash Screen -> Demo Role Selector -> Selected Dashboard
  if (DEMO_MODE) {
    if (!demoRole) {
      return (
        <>
          {splashOverlay}
          <DemoRoleSelector
            onSelectRole={(role) => {
              setDemoRole(role);
              setPortal(role === 'principal' || role === 'super_admin' ? 'admin' : role);
              setAdminSection('dashboard');
              setShowAboutModal(false);
              setToast(`DEMO MODE: Opened ${ROLE_LABELS[role]} dashboard (TEST DATA).`);
            }}
            onResetDemoData={() => {
              demoData.resetDemoData();
              setToast('Demo records reset to default TEST DATA.');
            }}
            onReplaySplash={handleReplaySplash}
          />
        </>
      );
    }

    if (demoRole === 'super_admin') {
      return (
        <>
          {splashOverlay}
          <SuperAdminPortal
            demoMode
            currentUser={activeDemoUser}
            livePackets={socket.liveBuses}
            buses={demoData.buses}
            routes={demoData.routes}
            stops={demoData.stops}
            settings={demoData.settings}
            onAuthenticated={() => {}}
            onUserUpdated={() => {}}
            onLoggedOut={() => setDemoRole(null)}
            onExitToPublicLogin={() => setDemoRole(null)}
          />
        </>
      );
    }
  }

  // PRODUCTION AUTH: Hidden protected Super Admin Platform Console route
  if (!DEMO_MODE && (onSuperRoute || backendUser?.role === 'super_admin')) {
    return (
      <>
        {splashOverlay}
        <SuperAdminPortal
          currentUser={backendUser}
          livePackets={socket.liveBuses}
          buses={data.buses}
          routes={data.routes}
          stops={data.stops}
          settings={data.settings}
          onAuthenticated={(user) => {
            setBackendUser(user);
            setToast(`Welcome, ${user.displayName} (Platform Owner).`);
          }}
          onUserUpdated={(updated) => setBackendUser(updated)}
          onLoggedOut={() => {
            setBackendUser(null);
            setToast(null);
          }}
          onExitToPublicLogin={() => {
            if (backendUser?.role === 'super_admin') {
              void handleSecureLogout().then(handleExitSuperRoute);
            } else {
              handleExitSuperRoute();
            }
          }}
        />
      </>
    );
  }

  if (!DEMO_MODE && !isAuthenticated) {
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

  const handleSeed = async () => {
    if (!firebaseUser) {
      setToast('Connect via Google Cloud Sync to seed Firestore sample records.');
      return;
    }
    const res = await seedSampleSchoolData(
      firebaseUser.uid,
      firebaseUser.email || '',
      firebaseUser.displayName || 'Transport Administrator'
    );
    setToast(res.message);
    await data.refreshReferenceData();
  };

  const effectiveUid = effectiveAuthUser?.userId || firebaseUser?.uid || 'user';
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
      {!DEMO_MODE && backendUser && (backendUser.mustChangePassword || showChangePassword) && (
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

        {/* Workspace Switcher ONLY for verified Admin role */}
        {isAdminSession && (
          <div className="p-4 border-b border-slate-200">
            <div className="text-xs font-medium text-slate-500 mb-2">Role Workspace</div>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { id: 'admin', label: 'Admin' },
                { id: 'teacher', label: 'Teacher' },
                { id: 'driver', label: 'Driver' },
                { id: 'conductor', label: 'Conductor' },
                { id: 'school_staff', label: 'Gate Staff' },
                { id: 'parent', label: 'Parent' },
              ].map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setPortal(r.id as PortalView);
                    setShowAboutModal(false);
                  }}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    portal === r.id
                      ? 'bg-[#1D4ED8] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        )}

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
              {!DEMO_MODE && backendUser && (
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
              aria-label={DEMO_MODE ? 'Switch Role' : 'Logout'}
              title={DEMO_MODE ? 'Switch Role' : 'Logout'}
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
          {!DEMO_MODE && backendUser && isAdminSession && (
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
            {!DEMO_MODE && backendUser && (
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
              {DEMO_MODE ? 'Switch Role' : 'Logout'}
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
            {isAdminSession && (
              <div className="flex flex-wrap gap-1.5">
                {(['admin', 'teacher', 'driver', 'conductor', 'school_staff', 'parent'] as PortalView[]).map(
                  (r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => {
                        setPortal(r);
                        setShowAboutModal(false);
                        setMobileMenuOpen(false);
                      }}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize ${
                        portal === r ? 'bg-[#1D4ED8] text-white' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {r.replace('_', ' ')}
                    </button>
                  )
                )}
              </div>
            )}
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
                {!DEMO_MODE && backendUser && (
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

        {/* Persistent Temporary Demo Mode Strip */}
        {DEMO_MODE && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 lg:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
            <div>
              <span className="font-bold">DEMO MODE · TEST DATA</span>
              <span className="ml-2 text-amber-800">
                Sample students/buses are synthetic TEST DATA. Real Mobile GPS streams live across phones via the backend server.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  demoData.resetDemoData();
                  setToast('Demo records reset to default TEST DATA.');
                }}
                className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-medium hover:bg-amber-100 cursor-pointer"
              >
                Reset Data
              </button>
              <button
                type="button"
                onClick={() => setDemoRole(null)}
                className="px-2.5 py-1 rounded-lg bg-[#1D4ED8] text-white font-semibold hover:bg-[#1E40AF] cursor-pointer"
              >
                Switch Role
              </button>
            </div>
          </div>
        )}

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
                roleLabel={effectiveRole === 'principal' ? 'Principal' : 'School Admin'}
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
                onSeedData={
                  DEMO_MODE
                    ? async () => {
                        demoData.resetDemoData();
                        setToast('Demo records reset to default TEST DATA.');
                      }
                    : handleSeed
                }
                onNavigateSection={setAdminSection}
                onUpdateAlert={data.updateAlertStatus}
              />
            ) : adminSection === 'accounts' ? (
              <UserAccountsView
                demoMode={DEMO_MODE}
                demoAccounts={demoData.demoAccounts}
                onDemoCreateAccount={demoData.addDemoAccount}
                onDemoToggleStatus={demoData.toggleDemoAccountStatus}
                onDemoDeleteAccount={demoData.deleteDemoAccount}
                currentUserId={effectiveAuthUser?.userId || null}
                hasBackendAdminSession={
                  effectiveAuthUser?.role === 'admin' || effectiveAuthUser?.role === 'principal'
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
                onUpdateStudent={DEMO_MODE ? demoData.updateStudent : undefined}
                onReassignStudent={data.reassignStudentBus}
                onDeleteStudent={data.deleteStudent}
                onRegenerateQr={data.regenerateQrToken}
                onRevokeQr={data.revokeQrToken}
                onAddParent={data.addParent}
                onAddBus={data.addBus}
                onDeleteBus={DEMO_MODE ? demoData.deleteBus : undefined}
                onAddStop={data.addStop}
                onDeleteStop={DEMO_MODE ? demoData.deleteStop : undefined}
                onAddRoute={data.addRoute}
                onDeleteRoute={DEMO_MODE ? demoData.deleteRoute : undefined}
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
              demoMode={DEMO_MODE}
              initialBusId={demoBusId}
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
              onDemoUpdateTrip={DEMO_MODE ? demoData.updateTrip : undefined}
              onDemoUpdateBus={DEMO_MODE ? demoData.updateBus : undefined}
              userUid={effectiveUid}
              userName={effectiveName}
              buses={data.buses}
              routes={data.routes}
              stops={data.stops}
              drivers={data.drivers}
              trips={data.trips}
              students={data.students}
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
              demoMode={DEMO_MODE}
              mode={isAdminSession ? portal : effectiveRole === 'school_staff' ? 'school_staff' : 'conductor'}
              staffName={effectiveName}
              schoolName={effectiveAuthUser?.schoolName || data.school?.name}
              buses={data.buses}
              routes={data.routes}
              stops={data.stops}
              trips={data.trips}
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
              demoMode={DEMO_MODE}
              initialBusId={demoBusId}
              transportMode={socket.transportMode}
              isOnline={socket.isOnline}
              lastServerSyncAt={socket.lastServerSyncAt}
              onRefreshLive={socket.refreshLiveState}
              school={data.school}
              childrenList={
                DEMO_MODE
                  ? data.students.filter((s) => s.parentId === 'demo_par_1' || s.parentUids?.includes('demo.parent'))
                  : data.students
              }
              buses={data.buses}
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
