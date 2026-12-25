import { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { BRAND } from '../config/brand.ts';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';

interface SplashScreenProps {
  phase: 'loading' | 'error' | 'exiting';
  statusText?: string;
  errorMessage?: string | null;
  onRetry?: () => void;
  onExited?: () => void;
}

export function SplashScreen({
  phase,
  statusText = 'Initializing live tracking services...',
  errorMessage,
  onRetry,
  onExited,
}: SplashScreenProps) {
  const [exitedNotified, setExitedNotified] = useState(false);

  useEffect(() => {
    if (phase !== 'exiting' || exitedNotified) return;
    const t = window.setTimeout(() => {
      setExitedNotified(true);
      onExited?.();
    }, 360);
    return () => window.clearTimeout(t);
  }, [phase, exitedNotified, onExited]);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={`${BRAND.name} — ${BRAND.tagline}`}
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-between bg-white px-6 py-10 overflow-hidden select-none transition-opacity duration-300 ease-out ${
        phase === 'exiting' ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Subtle white + blue + yellow ambient geometric design elements */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-28 -right-28 h-80 w-80 rounded-full bg-[#FACC15]/20 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-32 -left-28 h-96 w-96 rounded-full bg-[#1D4ED8]/10 blur-3xl"
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 160"
        preserveAspectRatio="none"
        className="pointer-events-none absolute bottom-0 left-0 right-0 h-24 w-full text-[#1D4ED8]/[0.05]"
      >
        <path
          fill="currentColor"
          d="M0,96 C240,150 480,30 720,88 C960,146 1200,40 1440,80 L1440,160 L0,160 Z"
        />
      </svg>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#1D4ED8] via-[#FACC15] to-[#1D4ED8]"
      />

      {/* Top spacer for optically balanced center */}
      <div className="h-6 shrink-0" />

      {/* Center Hero Brand Lockup */}
      <div className="relative z-10 flex flex-col items-center text-center max-w-sm w-full">
        {/* Soft pulsing location ring behind logo */}
        <div className="relative flex items-center justify-center">
          <span
            aria-hidden="true"
            className={`absolute h-36 w-36 sm:h-40 sm:w-40 rounded-full bg-[#1D4ED8]/10 ${
              phase === 'loading' ? 'tmb-splash-pulse' : 'opacity-40'
            }`}
          />
          <span
            aria-hidden="true"
            className="absolute h-28 w-28 sm:h-32 sm:w-32 rounded-full bg-[#FACC15]/20"
          />
          <div className="relative tmb-splash-logo rounded-3xl bg-white p-3.5 sm:p-4 shadow-[0_16px_44px_-12px_rgba(30,58,138,0.22)] ring-1 ring-blue-100">
            <TrackMyBusLogo
              size={108}
              className="w-24 h-24 sm:w-[116px] sm:h-[116px] md:w-[128px] md:h-[128px]"
            />
          </div>
        </div>

        {/* App Name & Tagline */}
        <div className="mt-7 tmb-splash-wordmark">
          <h1 className="font-display text-4xl sm:text-[42px] font-bold tracking-tight text-[#1E3A8A] leading-none">
            Track<span className="text-[#1D4ED8]">My</span>
            <span className="relative inline-block">
              Bus
              <span
                aria-hidden="true"
                className="block h-1 w-full rounded-full bg-[#FACC15] mt-1"
              />
            </span>
          </h1>
          <p className="mt-3 text-sm sm:text-base font-medium tracking-wide text-slate-600">
            {BRAND.tagline}
          </p>
        </div>

        {/* Dynamic Loading / Error Retry Block */}
        <div className="mt-9 w-full min-h-[76px] flex flex-col items-center justify-center">
          {phase === 'error' ? (
            <div className="w-full max-w-xs rounded-2xl border border-red-200 bg-red-50/90 p-4 text-center shadow-xs">
              <div className="flex items-center justify-center gap-1.5 text-sm font-semibold text-red-700">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Unable to start {BRAND.name}</span>
              </div>
              <p className="mt-1.5 text-xs text-red-600 leading-relaxed">
                {errorMessage || 'Please check your internet connection and try again.'}
              </p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-3.5 inline-flex items-center justify-center gap-2 rounded-xl bg-[#1D4ED8] px-5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-[#1E40AF] active:scale-[0.98] transition cursor-pointer min-h-[40px]"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 w-48 sm:w-56">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 ring-1 ring-slate-200/70">
                <div className="h-full w-2/5 rounded-full bg-gradient-to-r from-[#1D4ED8] via-[#2563EB] to-[#FACC15] tmb-splash-progress" />
              </div>
              <span className="text-xs font-medium text-slate-500">
                {statusText}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Bottom subtle branding footer */}
      <div className="relative z-10 flex flex-col items-center gap-1 text-center shrink-0">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#FACC15]" />
          <span>Safe School Transit Platform</span>
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#1D4ED8]" />
        </div>
      </div>
    </div>
  );
}
