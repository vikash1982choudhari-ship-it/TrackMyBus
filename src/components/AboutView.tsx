import { useState } from 'react';
import {
  ArrowLeft,
  Download,
  MapPin,
  QrCode,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { BRAND } from '../config/brand.ts';
import { TrackMyBusLogo } from './TrackMyBusLogo.tsx';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface AboutViewProps {
  onBack?: () => void;
  onReplaySplash?: () => void;
}

export function AboutView({ onBack, onReplaySplash }: AboutViewProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back
        </button>
      )}

      {/* Brand Identity Hero Card */}
      <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white p-6 sm:p-8">
        <div
          aria-hidden="true"
          className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-[#1D4ED8] via-[#FACC15] to-[#1D4ED8]"
        />
        <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6 text-center sm:text-left">
          <div className="rounded-2xl bg-slate-50 p-3 ring-1 ring-blue-100 shrink-0 shadow-xs">
            <TrackMyBusLogo size={96} />
          </div>

          <div className="flex-1 min-w-0 space-y-2.5">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#1D4ED8]">
              <span>Official Application</span>
              <span className="text-slate-300">·</span>
              <span className="font-mono text-slate-600">v{BRAND.version}</span>
            </div>

            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#1E3A8A]">
              Track<span className="text-[#1D4ED8]">My</span>Bus
            </h1>
            <p className="text-sm sm:text-base font-medium text-slate-600">
              {BRAND.tagline}
            </p>
            <p className="text-xs sm:text-sm text-slate-500 max-w-2xl leading-relaxed">
              A unified school transport and student safety platform built for Indian schools—connecting administrators, drivers, conductors, gate staff, and parents with live GPS tracking, verified QR attendance, and instant proximity alerts.
            </p>

            <div className="pt-2 flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
              {!isInstalled && isInstallable && (
                <button
                  type="button"
                  onClick={install}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] transition cursor-pointer"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  Install TrackMyBus App
                </button>
              )}
              {!isInstalled && !isInstallable && isIOS && (
                <button
                  type="button"
                  onClick={() => setShowIosGuide(true)}
                  className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-[#1E3A8A] hover:bg-blue-100 transition cursor-pointer"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  Install on iPhone / iPad
                </button>
              )}
              {onReplaySplash && (
                <button
                  type="button"
                  onClick={onReplaySplash}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#EAB308]" />
                  Preview Splash Screen
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Core Capabilities */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="w-9 h-9 rounded-lg bg-blue-50 text-[#1D4ED8] flex items-center justify-center">
            <MapPin className="w-5 h-5" />
          </div>
          <h2 className="mt-3 font-display text-sm font-semibold text-slate-900">
            Live Multi-Provider Maps
          </h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            OpenStreetMap default with self-hosted tile & OSRM support, plus optional server-proxied Google Maps switching and automatic fallback.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="w-9 h-9 rounded-lg bg-amber-50 text-amber-700 flex items-center justify-center">
            <QrCode className="w-5 h-5" />
          </div>
          <h2 className="mt-3 font-display text-sm font-semibold text-slate-900">
            4-Stage QR Verification
          </h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            Morning boarding, independent school gate arrival scan, afternoon return boarding, and safe drop-off confirmation with offline sync support.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h2 className="mt-3 font-display text-sm font-semibold text-slate-900">
            Role & Parent Data Isolation
          </h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            Database-enforced access rules guarantee parents view only their own linked children, assigned buses, stops, and safety alerts.
          </p>
        </div>
      </div>

      {/* Brand Palette & Official Identity */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="font-display text-base font-semibold text-slate-900">
          Official Brand Palette
        </h2>
        <p className="mt-1 text-xs text-slate-500">
          Consistent yellow, blue, and white visual identity shared across the splash screen, Android app icon, logins, headers, and this About screen.
        </p>

        <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { name: 'Bus Yellow', hex: BRAND.colors.yellow, swatch: 'bg-[#FACC15]' },
            { name: 'Pin Blue', hex: BRAND.colors.blue, swatch: 'bg-[#1D4ED8]' },
            { name: 'Deep Navy', hex: BRAND.colors.deepBlue, swatch: 'bg-[#1E3A8A]' },
            { name: 'Pure White', hex: BRAND.colors.white, swatch: 'bg-white border border-slate-200' },
          ].map((c) => (
            <div key={c.hex} className="rounded-lg border border-slate-200 p-3 flex items-center gap-3">
              <div className={`w-9 h-9 rounded-md shrink-0 ${c.swatch}`} />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 truncate">{c.name}</div>
                <div className="text-[11px] font-mono text-slate-500">{c.hex}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Android & Web Icon Asset Kit */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Android App Icon & Web Branding Assets
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              High-resolution icons ready for Android Studio Adaptive Icons, Play Store listing, Web Manifest, and iOS Home Screen.
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            manifest.json linked
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {BRAND.assets.map((asset) => (
            <div
              key={asset.href}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 p-1.5 flex items-center justify-center shrink-0">
                  <img
                    src={asset.href}
                    alt={asset.label}
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 truncate">
                    {asset.label}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">{asset.size}</div>
                  <div className="text-[11px] text-slate-500 truncate">{asset.usage}</div>
                </div>
              </div>
              <a
                href={asset.href}
                download
                aria-label={`Download ${asset.label}`}
                className="p-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:text-[#1D4ED8] hover:border-blue-200 shrink-0 transition"
              >
                <Download className="w-3.5 h-3.5" />
              </a>
            </div>
          ))}
        </div>
      </div>

      {/* Reference note */}
      <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 leading-relaxed">
        <strong>Logo Asset Note:</strong> All screens pull from a single centralized asset ({BRAND.logoSrc}). If you upload your original logo file in chat, it can be dropped in directly and re-exported into every Android and web icon size automatically without altering any application screen.
      </div>

      {showIosGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl border border-slate-200">
            <div className="flex items-center gap-3">
              <TrackMyBusLogo size={40} />
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Install {BRAND.name} on iOS
                </h3>
                <p className="text-xs text-slate-500">{BRAND.tagline}</p>
              </div>
            </div>
            <ol className="mt-4 space-y-2 text-xs text-slate-600 list-decimal list-inside leading-relaxed">
              <li>Tap the <strong>Share</strong> icon in Safari&apos;s toolbar.</li>
              <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
              <li>Confirm the name <strong>{BRAND.name}</strong> and tap <strong>Add</strong>.</li>
            </ol>
            <button
              type="button"
              onClick={() => setShowIosGuide(false)}
              className="mt-5 w-full rounded-xl bg-[#1D4ED8] py-2.5 text-xs font-semibold text-white hover:bg-[#1E40AF] cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
