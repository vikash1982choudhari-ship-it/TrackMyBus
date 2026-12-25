import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Lock,
  Navigation,
  QrCode,
  ShieldCheck,
  Sparkles,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';
import {
  bootstrapFirstAdmin,
  completePasswordReset,
  fetchAuthStatus,
  loginWithCredentials,
  requestPasswordReset,
  type AppAuthRole,
  type AuthUser,
} from '../lib/authClient.ts';
import { BRAND } from '../config/brand.ts';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';
import { AboutView } from './AboutView.tsx';

type ScreenMode = 'login' | 'bootstrap' | 'forgot_request' | 'forgot_reset';

const ROLE_GUIDES: { id: AppAuthRole; label: string; icon: typeof ShieldCheck; hint: string }[] = [
  { id: 'principal', label: 'Principal', icon: ShieldCheck, hint: 'Full control of your own school' },
  { id: 'admin', label: 'Admin', icon: ShieldCheck, hint: 'Fleet, accounts & safety control' },
  { id: 'driver', label: 'Driver', icon: Navigation, hint: 'Trips, live GPS & SOS alerts' },
  { id: 'conductor', label: 'Conductor', icon: QrCode, hint: 'Boarding & drop QR scans' },
  { id: 'parent', label: 'Parent', icon: Users, hint: 'Track your own child’s bus' },
  { id: 'school_staff', label: 'Staff', icon: UserIcon, hint: 'School gate arrival check' },
];

interface SignInScreenProps {
  onCredentialLogin: (user: AuthUser) => void;
  onReplaySplash?: () => void;
}

export function SignInScreen({ onCredentialLogin, onReplaySplash }: SignInScreenProps) {
  const [mode, setMode] = useState<ScreenMode>('login');
  const [selectedRoleGuide, setSelectedRoleGuide] = useState<AppAuthRole>('principal');
  const [showAbout, setShowAbout] = useState(false);
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);

  // Login fields
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // First-run admin setup fields
  const [setupUserId, setSetupUserId] = useState('admin');
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [showSetupPassword, setShowSetupPassword] = useState(false);

  // Forgot / Reset password fields
  const [resetUserId, setResetUserId] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);

  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    fetchAuthStatus()
      .then((status) => {
        if (!active) return;
        setNeedsAdminSetup(status.needsAdminSetup);
      })
      .catch(() => {
        // Silent; login form remains usable
      });
    return () => {
      active = false;
    };
  }, []);

  const clearFeedback = () => {
    setError('');
    setNotice('');
  };

  const handleCredentialSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!userId.trim() || !password) {
      setError('Please enter both your User ID and password.');
      return;
    }
    setBusy(true);
    try {
      const user = await loginWithCredentials(userId.trim(), password);
      onCredentialLogin(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect User ID or password.');
    } finally {
      setBusy(false);
    }
  };

  const handleBootstrapSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (setupPassword.length < 8) {
      setError('Admin password must be at least 8 characters.');
      return;
    }
    if (setupPassword !== setupConfirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const user = await bootstrapFirstAdmin({
        userId: setupUserId.trim(),
        displayName: setupName.trim(),
        password: setupPassword,
        email: setupEmail.trim() || undefined,
      });
      setNeedsAdminSetup(false);
      onCredentialLogin(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create administrator account.');
    } finally {
      setBusy(false);
    }
  };

  const handleForgotSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (!resetUserId.trim()) {
      setError('Please enter your User ID.');
      return;
    }
    setBusy(true);
    try {
      const msg = await requestPasswordReset(resetUserId.trim());
      setNotice(msg);
      setMode('forgot_reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit reset request.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    clearFeedback();
    if (resetNewPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const msg = await completePasswordReset({
        userId: resetUserId.trim(),
        resetCode: resetCode.trim(),
        newPassword: resetNewPassword,
      });
      setUserId(resetUserId.trim());
      setPassword('');
      setResetCode('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setMode('login');
      setNotice(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired reset code.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    clearFeedback();
    setGoogleBusy(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.');
    } finally {
      setGoogleBusy(false);
    }
  };

  if (showAbout) {
    return (
      <div className="min-h-screen bg-white px-4 py-8 lg:px-8">
        <AboutView onBack={() => setShowAbout(false)} onReplaySplash={onReplaySplash} />
      </div>
    );
  }

  const activeGuide = ROLE_GUIDES.find((r) => r.id === selectedRoleGuide) || ROLE_GUIDES[0];

  return (
    <div className="relative min-h-screen bg-white flex flex-col items-center justify-center px-4 py-8 sm:px-6 overflow-hidden">
      {/* Subtle White + Blue + Yellow Brand Accents */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-[#1D4ED8] via-[#FACC15] to-[#1D4ED8] z-10"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed -top-32 -right-32 h-96 w-96 rounded-full bg-[#FACC15]/18 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none fixed -bottom-36 -left-32 h-[420px] w-[420px] rounded-full bg-[#1D4ED8]/10 blur-3xl"
      />

      <div className="relative z-10 w-full max-w-[440px]">
        {/* Official TrackMyBus Logo + Name + Tagline at Top */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="rounded-3xl bg-white p-2.5 shadow-[0_14px_38px_-12px_rgba(30,58,138,0.20)] ring-1 ring-blue-100">
            <TrackMyBusLogo size={76} />
          </div>
          <h1 className="mt-4 font-display text-3xl font-bold tracking-tight text-[#1E3A8A] leading-none">
            Track<span className="text-[#1D4ED8]">My</span>
            <span className="relative inline-block">
              Bus
              <span aria-hidden="true" className="block h-1 w-full rounded-full bg-[#FACC15] mt-1" />
            </span>
          </h1>
          <p className="mt-2 text-sm font-medium text-slate-600">{BRAND.tagline}</p>
        </div>

        {/* Clean White Login Card */}
        <div className="rounded-2xl bg-white border border-slate-200/90 shadow-[0_20px_50px_-20px_rgba(30,58,138,0.16)] p-6 sm:p-7">
          {/* First-Run Admin Setup Prompt Banner */}
          {needsAdminSetup && mode === 'login' && (
            <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
              <div className="font-semibold flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                First-time setup required
              </div>
              <p className="mt-1 text-amber-800 leading-relaxed">
                No admin account has been configured yet. Create the primary administrator User ID and password securely.
              </p>
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  setMode('bootstrap');
                }}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1E40AF] cursor-pointer"
              >
                Set Up Admin Account
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="mb-4 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 leading-relaxed"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          {mode === 'login' && (
            <>
              {/* Role Access Guide Strip (Backend enforces actual role authoritatively) */}
              <div className="mb-5">
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200/70">
                  {ROLE_GUIDES.map((r) => {
                    const active = selectedRoleGuide === r.id;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setSelectedRoleGuide(r.id)}
                        className={`px-1 py-1.5 text-[11px] font-semibold rounded-lg transition-colors cursor-pointer truncate ${
                          active
                            ? 'bg-white text-[#1E3A8A] shadow-xs ring-1 ring-blue-100'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {r.label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-center text-[11px] text-slate-500">
                  <span className="font-semibold text-[#1D4ED8]">{activeGuide.label}:</span>{' '}
                  {activeGuide.hint}
                </p>
              </div>

              <form onSubmit={handleCredentialSubmit} className="space-y-4" noValidate>
                <div>
                  <label
                    htmlFor="tmb-user-id"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    User ID / Username
                  </label>
                  <div className="relative">
                    <UserIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      id="tmb-user-id"
                      type="text"
                      autoComplete="username"
                      value={userId}
                      onChange={(e) => setUserId(e.target.value)}
                      placeholder="Enter your User ID"
                      className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none transition"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="tmb-password"
                      className="block text-xs font-semibold text-slate-700"
                    >
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        clearFeedback();
                        setResetUserId(userId);
                        setMode('forgot_request');
                      }}
                      className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E3A8A] cursor-pointer"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      id="tmb-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full rounded-xl border border-slate-300 bg-white pl-10 pr-11 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none transition"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] active:scale-[0.99] text-white font-semibold text-sm py-3 min-h-[46px] shadow-sm disabled:opacity-60 transition cursor-pointer"
                >
                  {busy ? 'Verifying credentials...' : 'Login'}
                </button>
              </form>

              <p className="mt-4 text-[11px] text-center text-slate-500 leading-relaxed">
                Principals, admins, drivers, conductors, staff, and parents use their unique User ID. Your school dashboard opens automatically based on your account role.
              </p>

              {/* Optional verified Google Sign-In for cloud Firestore owner sync */}
              <div className="mt-5 pt-5 border-t border-slate-200">
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={handleGoogleLogin}
                  className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs py-2.5 min-h-[42px] disabled:opacity-60 transition cursor-pointer"
                >
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.2-1.4 3.6-5.5 3.6-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.9 1.5l2.6-2.5C16.8 2.9 14.6 2 12 2 6.8 2 2.5 6.3 2.5 11.6S6.8 21.2 12 21.2c6.9 0 9.1-4.8 9.1-7.3 0-.5-.1-.9-.1-1.3H12z" />
                  </svg>
                  {googleBusy ? 'Connecting...' : 'Continue with Google (School Cloud Sync)'}
                </button>
              </div>
            </>
          )}

          {mode === 'bootstrap' && (
            <form onSubmit={handleBootstrapSubmit} className="space-y-4">
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  setMode('login');
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Login
              </button>

              <div>
                <h2 className="font-display text-lg font-bold text-[#1E3A8A]">
                  Set Up Primary Admin Account
                </h2>
                <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                  Choose a unique Admin User ID and strong password. This one-time setup locks automatically once created.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Admin User ID</label>
                <input
                  type="text"
                  required
                  value={setupUserId}
                  onChange={(e) => setSetupUserId(e.target.value)}
                  placeholder="e.g. admin"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  placeholder="Transport Administrator"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Admin Email <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <input
                  type="email"
                  value={setupEmail}
                  onChange={(e) => setSetupEmail(e.target.value)}
                  placeholder="admin@school.edu.in"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Password (min 8 chars)</label>
                <div className="relative">
                  <input
                    type={showSetupPassword ? 'text' : 'password'}
                    required
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    placeholder="Create a strong password"
                    className="w-full rounded-xl border border-slate-300 pl-3.5 pr-11 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSetupPassword((v) => !v)}
                    aria-label={showSetupPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showSetupPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm Password</label>
                <input
                  type={showSetupPassword ? 'text' : 'password'}
                  required
                  value={setupConfirm}
                  onChange={(e) => setSetupConfirm(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold text-sm py-3 min-h-[46px] disabled:opacity-60 cursor-pointer"
              >
                {busy ? 'Creating Admin Account...' : 'Create Admin Account & Login'}
              </button>
            </form>
          )}

          {mode === 'forgot_request' && (
            <form onSubmit={handleForgotSubmit} className="space-y-4">
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  setMode('login');
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Login
              </button>

              <div>
                <h2 className="font-display text-lg font-bold text-[#1E3A8A]">Forgot Password</h2>
                <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                  Enter your User ID to request a password reset. Your school administrator will issue a single-use 15-minute reset code.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">User ID / Username</label>
                <input
                  type="text"
                  required
                  value={resetUserId}
                  onChange={(e) => setResetUserId(e.target.value)}
                  placeholder="Enter your User ID"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold text-sm py-3 min-h-[46px] disabled:opacity-60 cursor-pointer"
              >
                {busy ? 'Submitting request...' : 'Request Reset Code'}
              </button>

              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  setMode('forgot_reset');
                }}
                className="w-full text-center text-xs font-semibold text-[#1D4ED8] hover:text-[#1E3A8A] cursor-pointer"
              >
                Already have a reset code? Reset password now
              </button>
            </form>
          )}

          {mode === 'forgot_reset' && (
            <form onSubmit={handleResetSubmit} className="space-y-4">
              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  setMode('login');
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Back to Login
              </button>

              <div>
                <h2 className="font-display text-lg font-bold text-[#1E3A8A]">Reset Your Password</h2>
                <p className="mt-1 text-xs text-slate-500 leading-relaxed">
                  Enter the one-time reset code provided by your school administrator along with your new password.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">User ID</label>
                <input
                  type="text"
                  required
                  value={resetUserId}
                  onChange={(e) => setResetUserId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">One-Time Reset Code</label>
                <input
                  type="text"
                  required
                  value={resetCode}
                  onChange={(e) => setResetCode(e.target.value.toUpperCase())}
                  placeholder="XXXX-XXXX"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-mono tracking-wider uppercase focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">New Password</label>
                <div className="relative">
                  <input
                    type={showResetPassword ? 'text' : 'password'}
                    required
                    value={resetNewPassword}
                    onChange={(e) => setResetNewPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full rounded-xl border border-slate-300 pl-3.5 pr-11 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPassword((v) => !v)}
                    aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    {showResetPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm New Password</label>
                <input
                  type={showResetPassword ? 'text' : 'password'}
                  required
                  value={resetConfirmPassword}
                  onChange={(e) => setResetConfirmPassword(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/20 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold text-sm py-3 min-h-[46px] disabled:opacity-60 cursor-pointer"
              >
                {busy ? 'Resetting password...' : 'Reset Password'}
              </button>
            </form>
          )}
        </div>

        {/* Clean Footer Actions */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-5 text-xs">
          <button
            type="button"
            onClick={() => setShowAbout(true)}
            className="inline-flex items-center gap-1.5 font-medium text-[#1D4ED8] hover:text-[#1E3A8A] cursor-pointer"
          >
            <Info className="w-3.5 h-3.5" />
            About {BRAND.name}
          </button>
          {onReplaySplash && (
            <button
              type="button"
              onClick={onReplaySplash}
              className="inline-flex items-center gap-1.5 font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#EAB308]" />
              Preview Splash
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
