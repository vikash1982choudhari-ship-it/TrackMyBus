import { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  BusFront,
  FlaskConical,
  Info,
  Navigation,
  QrCode,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
} from 'lucide-react';
import { BRAND } from '../config/brand.ts';
import { DEMO_ROLES, type DemoRoleDescriptor } from '../config/demo.ts';
import type { AppAuthRole } from '../lib/authClient.ts';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';
import { AboutView } from './AboutView.tsx';

interface DemoRoleSelectorProps {
  onSelectRole: (role: AppAuthRole) => void;
  onResetDemoData: () => void;
  onReplaySplash?: () => void;
}

const ROLE_ICONS: Record<AppAuthRole, typeof ShieldCheck> = {
  super_admin: ShieldCheck,
  principal: UserCheck,
  admin: BusFront,
  teacher: BookOpen,
  driver: Navigation,
  conductor: QrCode,
  parent: Users,
  school_staff: ShieldCheck,
};

export function DemoRoleSelector({
  onSelectRole,
  onResetDemoData,
  onReplaySplash,
}: DemoRoleSelectorProps) {
  const [showAbout, setShowAbout] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);

  if (showAbout) {
    return (
      <div className="min-h-screen bg-white px-4 py-8 lg:px-8">
        <AboutView onBack={() => setShowAbout(false)} onReplaySplash={onReplaySplash} />
      </div>
    );
  }

  const handleReset = () => {
    onResetDemoData();
    setResetNotice(true);
    window.setTimeout(() => setResetNotice(false), 3000);
  };

  return (
    <div className="relative min-h-screen bg-white flex flex-col items-center justify-center px-4 py-8 sm:px-6 overflow-hidden">
      {/* Subtle White + Blue + Yellow TrackMyBus Brand Accents */}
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

      <div className="relative z-10 w-full max-w-5xl">
        {/* Official TrackMyBus Branding */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="rounded-3xl bg-white p-2.5 shadow-[0_14px_38px_-12px_rgba(30,58,138,0.20)] ring-1 ring-blue-100">
            <TrackMyBusLogo size={72} />
          </div>
          <h1 className="mt-4 font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#1E3A8A] leading-none">
            Track<span className="text-[#1D4ED8]">My</span>
            <span className="relative inline-block">
              Bus
              <span aria-hidden="true" className="block h-1 w-full rounded-full bg-[#FACC15] mt-1" />
            </span>
          </h1>
          <p className="mt-2 text-sm font-medium text-slate-600">{BRAND.tagline}</p>

          {/* Clear Temporary Demo Mode Banner */}
          <div className="mt-4 inline-flex flex-wrap items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <FlaskConical className="w-4 h-4 text-amber-700 shrink-0" />
            <span className="font-bold">DEMO MODE · TEST DATA ONLY</span>
            <span className="text-amber-800">
              Select any role below to open its dashboard directly — no ID, password, or OTP required.
            </span>
          </div>
        </div>

        {/* 8 Direct Demo Role Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {DEMO_ROLES.map((item: DemoRoleDescriptor) => {
            const Icon = ROLE_ICONS[item.role];
            const isOwner = item.role === 'super_admin';
            return (
              <button
                key={item.role}
                type="button"
                onClick={() => onSelectRole(item.role)}
                className={`group text-left rounded-2xl bg-white border border-slate-200 hover:border-[#1D4ED8] hover:shadow-[0_14px_34px_-16px_rgba(29,78,216,0.28)] p-5 transition-all cursor-pointer flex flex-col ${
                  isOwner ? 'sm:col-span-2 lg:col-span-1 ring-1 ring-indigo-100' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`w-10 h-10 rounded-xl border ${item.accentBg} ${item.accentBorder} ${item.accentText} flex items-center justify-center shrink-0`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {item.shortTag}
                  </span>
                </div>

                <h2 className="mt-4 font-display text-base font-bold text-slate-900 group-hover:text-[#1D4ED8] transition-colors">
                  {item.label}
                </h2>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed flex-1">
                  {item.description}
                </p>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-[#1D4ED8]">
                  <span>Open Dashboard</span>
                  <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-1" />
                </div>
              </button>
            );
          })}
        </div>

        {/* Footer Controls */}
        <div className="mt-7 flex flex-wrap items-center justify-center gap-5 text-xs">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-[#1D4ED8] cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {resetNotice ? 'Demo data reset!' : 'Reset Demo Data'}
          </button>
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

        <p className="mt-4 text-center text-[11px] text-slate-400">
          All names, phone numbers, QR codes, GPS coordinates, and attendance logs in Demo Mode are synthetic TEST DATA.
          Set <span className="font-mono text-slate-500">VITE_DEMO_MODE=false</span> to restore full login and authentication.
        </p>
      </div>
    </div>
  );
}
