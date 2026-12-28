import type { ReactNode } from 'react';
import { AlertTriangle, WifiOff, RefreshCw, X } from 'lucide-react';

export type MetricTone = 'default' | 'amber' | 'green' | 'red' | 'navy';

const TONE_VALUE_CLASSES: Record<MetricTone, string> = {
  default: 'text-slate-900',
  navy: 'text-[#0F172A]',
  amber: 'text-amber-700',
  green: 'text-emerald-700',
  red: 'text-red-700',
};

const TONE_ICON_CLASSES: Record<MetricTone, string> = {
  default: 'bg-slate-100 text-slate-700',
  navy: 'bg-[#0F172A] text-amber-400',
  amber: 'bg-amber-50 text-amber-700',
  green: 'bg-emerald-50 text-emerald-700',
  red: 'bg-red-50 text-red-700',
};

export function KpiCard({
  label,
  value,
  sublabel,
  icon,
  tone = 'default',
  onClick,
}: {
  label: string;
  value: string | number;
  sublabel?: string;
  icon?: ReactNode;
  tone?: MetricTone;
  onClick?: () => void;
}) {
  const inner = (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="text-xs font-medium text-slate-500 truncate">{label}</div>
        <div className={`mt-1.5 font-display text-2xl font-bold tabular-nums leading-tight ${TONE_VALUE_CLASSES[tone]}`}>
          {value}
        </div>
        {sublabel && (
          <div className="mt-1 text-[11px] text-slate-500 truncate">{sublabel}</div>
        )}
      </div>
      {icon && (
        <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${TONE_ICON_CLASSES[tone]}`}>
          {icon}
        </div>
      )}
    </div>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="w-full text-left bg-white border border-slate-200 rounded-2xl p-4 hover:border-amber-400 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
      >
        {inner}
      </button>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-4">
      {inner}
    </div>
  );
}

/**
 * Unboxed semantic status label with explicit text (never hue-only, zero pill clutter).
 */
export function StatusLabel({
  label,
  tone = 'default',
  liveDot = false,
}: {
  label: string;
  tone?: 'default' | 'green' | 'amber' | 'red' | 'navy';
  liveDot?: boolean;
}) {
  const textClass =
    tone === 'green'
      ? 'text-emerald-700'
      : tone === 'amber'
      ? 'text-amber-700'
      : tone === 'red'
      ? 'text-red-700'
      : tone === 'navy'
      ? 'text-[#0F172A]'
      : 'text-slate-600';

  const dotClass =
    tone === 'green'
      ? 'bg-emerald-600'
      : tone === 'amber'
      ? 'bg-amber-500'
      : tone === 'red'
      ? 'bg-red-600'
      : 'bg-slate-400';

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap ${textClass}`}>
      {liveDot && <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

export function DashboardCard({
  title,
  subtitle,
  action,
  children,
  className = '',
}: {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`bg-white border border-slate-200 rounded-2xl p-5 ${className}`}>
      {(title || action) && (
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            {title && <h2 className="font-display text-sm font-bold text-slate-900">{title}</h2>}
            {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-5 py-7 text-center flex flex-col items-center gap-2">
      {icon && <div className="text-slate-400">{icon}</div>}
      <div className="text-sm font-semibold text-slate-800">{title}</div>
      <p className="text-xs text-slate-500 max-w-md leading-relaxed">{description}</p>
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function UnavailableModuleCard({
  title,
  subtitle,
  icon,
  reason,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  reason: string;
}) {
  return (
    <DashboardCard title={title} subtitle={subtitle}>
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/80 p-4 flex items-start gap-3">
        {icon && <div className="text-slate-400 shrink-0 mt-0.5">{icon}</div>}
        <div className="min-w-0 text-xs">
          <div className="font-semibold text-slate-700">Not connected</div>
          <p className="text-slate-500 mt-0.5 leading-relaxed">{reason}</p>
        </div>
      </div>
    </DashboardCard>
  );
}

export function ProgressBar({
  label,
  value,
  max,
  tone = 'green',
  hint,
}: {
  label: string;
  value: number;
  max: number;
  tone?: 'green' | 'amber' | 'red' | 'navy';
  hint?: string;
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, Math.round((value / max) * 100))) : 0;
  const fillClass =
    tone === 'green'
      ? 'bg-emerald-600'
      : tone === 'amber'
      ? 'bg-amber-500'
      : tone === 'red'
      ? 'bg-red-600'
      : 'bg-[#0F172A]';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-slate-700">{label}</span>
        <span className="font-mono font-semibold text-slate-900 tabular-nums">
          {value}/{max} · {pct}%
        </span>
      </div>
      <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-300 ${fillClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {hint && <div className="text-[11px] text-slate-500">{hint}</div>}
    </div>
  );
}

export function OfflineStatusBanner({
  isOnline,
  reconnecting,
  onRetry,
}: {
  isOnline: boolean;
  reconnecting?: boolean;
  onRetry?: () => void;
}) {
  if (isOnline && !reconnecting) return null;

  return (
    <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-red-900">
      <div className="flex items-center gap-2 min-w-0">
        <WifiOff className="w-4 h-4 shrink-0 text-red-600" />
        <span>
          {!isOnline
            ? 'You are offline. Showing last synced records; live updates will resume automatically when internet returns.'
            : 'Reconnecting to live GPS stream...'}
        </span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700 cursor-pointer whitespace-nowrap"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      )}
    </div>
  );
}

export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'red',
  busy = false,
  children,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'red' | 'amber' | 'navy';
  busy?: boolean;
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;

  const confirmBtnClass =
    tone === 'red'
      ? 'bg-red-600 hover:bg-red-700 text-white'
      : tone === 'amber'
      ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
      : 'bg-[#0F172A] hover:bg-slate-800 text-white';

  const iconBgClass =
    tone === 'red'
      ? 'bg-red-50 text-red-600'
      : tone === 'amber'
      ? 'bg-amber-50 text-amber-700'
      : 'bg-slate-100 text-slate-800';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${iconBgClass}`}>
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-slate-900">{title}</h3>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">{description}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {children}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="px-4 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-xl hover:bg-slate-50 cursor-pointer min-h-[42px]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer min-h-[42px] disabled:opacity-50 ${confirmBtnClass}`}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
