import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Lock,
  User as UserIcon,
} from 'lucide-react';
import {
  loginWithCredentials,
  type AuthUser,
} from '../lib/authClient.ts';
import { BRAND } from '../config/brand.ts';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';

interface SignInScreenProps {
  onCredentialLogin: (user: AuthUser) => void;
  onReplaySplash?: () => void;
  startupWarning?: string | null;
}

export function SignInScreen({ onCredentialLogin, startupWarning }: SignInScreenProps) {
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleCredentialSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!userId.trim() || !password) {
      setError('Please enter both your User ID and password.');
      return;
    }
    setBusy(true);
    try {
      const user = await loginWithCredentials(userId.trim(), password);
      setPassword('');
      onCredentialLogin(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid User ID or password.');
    } finally {
      setBusy(false);
    }
  };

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
        {/* Official TrackMyBus Logo + Name + Tagline */}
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

        {/* Clean White Login Card: User ID, Password (Show/Hide), Login Button ONLY */}
        <div className="rounded-2xl bg-white border border-slate-200/90 shadow-[0_20px_50px_-20px_rgba(30,58,138,0.16)] p-6 sm:p-7">
          {(error || startupWarning) && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error || startupWarning}</span>
            </div>
          )}

          <form onSubmit={handleCredentialSubmit} className="space-y-4" noValidate>
            <div>
              <label
                htmlFor="tmb-user-id"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                User ID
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
              <label
                htmlFor="tmb-password"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Password
              </label>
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
              {busy ? 'Signing in...' : 'Login'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
