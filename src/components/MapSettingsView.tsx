import { useEffect, useState } from 'react';
import { apiUrl } from '../config/runtime.ts';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  MapPin,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  AppSetting,
  MapBackendConfig,
  MapConnectionTestResponse,
  MapProviderId,
  RoutingProviderId,
} from '../types/models.ts';

interface MapSettingsViewProps {
  settings: AppSetting | null;
  onSaveSettings: (input: {
    activeProvider: MapProviderId;
    defaultProvider: MapProviderId;
    routingProvider: RoutingProviderId;
    osmTileUrl: string;
    osmAttribution: string;
    osrmBaseUrl: string;
    selfHostedTileMode: boolean;
    selfHostedOsrmMode: boolean;
    autoFallbackToOsm: boolean;
    googleDailyLimit: number;
    googleMonthlyLimit: number;
    googleAlertThresholdPct: number;
    gpsIntervalSec: number;
    staleThresholdSec: number;
  }) => Promise<void>;
  onProviderBroadcast: (provider: MapProviderId, routing: RoutingProviderId) => void;
}

export function MapSettingsView({
  settings,
  onSaveSettings,
  onProviderBroadcast,
}: MapSettingsViewProps) {
  const [backendConfig, setBackendConfig] = useState<MapBackendConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<MapConnectionTestResponse | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [form, setForm] = useState({
    activeProvider: (settings?.activeProvider || 'osm') as MapProviderId,
    defaultProvider: 'osm' as MapProviderId,
    routingProvider: (settings?.routingProvider || 'osrm') as RoutingProviderId,
    osmTileUrl: settings?.osmTileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    osmAttribution: settings?.osmAttribution || '© OpenStreetMap contributors',
    osrmBaseUrl: settings?.osrmBaseUrl || 'https://router.project-osrm.org',
    selfHostedTileMode: settings?.selfHostedTileMode ?? false,
    selfHostedOsrmMode: settings?.selfHostedOsrmMode ?? false,
    autoFallbackToOsm: settings?.autoFallbackToOsm ?? true,
    googleDailyLimit: String(settings?.googleDailyLimit || 1000),
    googleMonthlyLimit: String(settings?.googleMonthlyLimit || 25000),
    googleAlertThresholdPct: String(settings?.googleAlertThresholdPct || 80),
    gpsIntervalSec: String(settings?.gpsIntervalSec || 8),
    staleThresholdSec: String(settings?.staleThresholdSec || 45),
  });

  useEffect(() => {
    if (!settings) return;
    setForm({
      activeProvider: (settings.activeProvider || 'osm') as MapProviderId,
      defaultProvider: 'osm',
      routingProvider: (settings.routingProvider || 'osrm') as RoutingProviderId,
      osmTileUrl: settings.osmTileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      osmAttribution: settings.osmAttribution || '© OpenStreetMap contributors',
      osrmBaseUrl: settings.osrmBaseUrl || 'https://router.project-osrm.org',
      selfHostedTileMode: settings.selfHostedTileMode ?? false,
      selfHostedOsrmMode: settings.selfHostedOsrmMode ?? false,
      autoFallbackToOsm: settings.autoFallbackToOsm ?? true,
      googleDailyLimit: String(settings.googleDailyLimit || 1000),
      googleMonthlyLimit: String(settings.googleMonthlyLimit || 25000),
      googleAlertThresholdPct: String(settings.googleAlertThresholdPct || 80),
      gpsIntervalSec: String(settings.gpsIntervalSec || 8),
      staleThresholdSec: String(settings.staleThresholdSec || 45),
    });
  }, [settings]);

  const loadBackendStatus = async () => {
    setLoadingConfig(true);
    try {
      const q = new URLSearchParams({
        dailyLimit: form.googleDailyLimit,
        monthlyLimit: form.googleMonthlyLimit,
        alertThresholdPct: form.googleAlertThresholdPct,
      });
      const res = await fetch(apiUrl(`/api/maps/config?${q.toString()}`));
      if (res.ok) {
        setBackendConfig((await res.json()) as MapBackendConfig);
      }
    } catch {
      // keep existing status
    } finally {
      setLoadingConfig(false);
    }
  };

  useEffect(() => {
    loadBackendStatus();
  }, []);

  const handleTestConnection = async () => {
    setTesting(true);
    setError('');
    setTestResult(null);
    try {
      const res = await fetch(apiUrl('/api/maps/test'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: form.activeProvider,
          routingProvider: form.routingProvider,
          osmTileUrl: form.osmTileUrl,
          osrmBaseUrl: form.osrmBaseUrl,
        }),
      });
      if (!res.ok) throw new Error('Connection test endpoint failed.');
      const data = (await res.json()) as MapConnectionTestResponse;
      setTestResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run map connection test.');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await onSaveSettings({
        activeProvider: form.activeProvider,
        defaultProvider: 'osm',
        routingProvider: form.routingProvider,
        osmTileUrl: form.osmTileUrl,
        osmAttribution: form.osmAttribution,
        osrmBaseUrl: form.osrmBaseUrl,
        selfHostedTileMode: form.selfHostedTileMode,
        selfHostedOsrmMode: form.selfHostedOsrmMode,
        autoFallbackToOsm: form.autoFallbackToOsm,
        googleDailyLimit: Math.max(10, Number(form.googleDailyLimit) || 1000),
        googleMonthlyLimit: Math.max(100, Number(form.googleMonthlyLimit) || 25000),
        googleAlertThresholdPct: Math.min(100, Math.max(10, Number(form.googleAlertThresholdPct) || 80)),
        gpsIntervalSec: Math.min(60, Math.max(3, Number(form.gpsIntervalSec) || 8)),
        staleThresholdSec: Math.min(300, Math.max(15, Number(form.staleThresholdSec) || 45)),
      });
      onProviderBroadcast(form.activeProvider, form.routingProvider);
      setNotice(
        `Applied ${form.activeProvider === 'osm' ? 'OpenStreetMap' : 'Google Maps'} with ${form.routingProvider.toUpperCase()} routing across Admin, Driver, Conductor, and Parent apps.`
      );
      await loadBackendStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save map settings.');
    } finally {
      setSaving(false);
    }
  };

  const usage = backendConfig?.usage;
  const googleConfigured = Boolean(backendConfig?.googleMapsKeyConfigured);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Map Provider Management & Switching</h2>
          <p className="text-sm text-slate-600 mt-0.5 max-w-2xl">
            Switch between OpenStreetMap (default) and Google Maps without affecting student records, GPS history, QR attendance, or trip schedules.
          </p>
        </div>

        <button
          type="button"
          onClick={handleTestConnection}
          disabled={testing}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold border border-slate-300 bg-white text-slate-900 rounded-lg hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
          {testing ? 'Testing...' : 'Test Map Connection'}
        </button>
      </div>

      {notice && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs rounded-xl px-4 py-3 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-900 text-xs rounded-xl px-4 py-3 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Provider Status Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Active Display Provider</div>
          <div className="mt-1 font-display text-lg font-bold text-slate-900">
            {form.activeProvider === 'osm' ? 'OpenStreetMap' : 'Google Maps'}
          </div>
          <div className="mt-1 text-xs text-slate-600">
            Default: OpenStreetMap · Fallback: {form.autoFallbackToOsm ? 'Enabled' : 'Manual'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Active Routing Service</div>
          <div className="mt-1 font-display text-lg font-bold text-slate-900">
            {form.routingProvider === 'osrm'
              ? form.selfHostedOsrmMode
                ? 'Self-Hosted OSRM'
                : 'OSRM Engine'
              : form.routingProvider === 'google'
              ? 'Google Directions'
              : 'Direct Line (No API)'}
          </div>
          <div className="mt-1 text-xs text-slate-600">Decoupled from map tile display</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="text-xs text-slate-500">Google Maps Server Secret</div>
          <div className={`mt-1 font-display text-lg font-bold ${googleConfigured ? 'text-emerald-700' : 'text-amber-700'}`}>
            {loadingConfig ? 'Checking...' : googleConfigured ? 'Configured' : 'Not Configured'}
          </div>
          <div className="mt-1 text-xs text-slate-600 font-mono">
            env: GOOGLE_MAPS_API_KEY
          </div>
        </div>
      </div>

      {/* Live Connection Test Diagnostics */}
      {testResult && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[
            { title: `Display Check (${testResult.provider === 'osm' ? 'OpenStreetMap' : 'Google Maps'})`, data: testResult.displayCheck },
            { title: `Routing Check (${testResult.routingProvider.toUpperCase()})`, data: testResult.routingCheck },
          ].map((item) => (
            <div
              key={item.title}
              className={`rounded-xl border p-4 text-xs ${
                item.data.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className="flex items-center gap-1.5">
                  {item.data.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                  {item.title}
                </span>
                <span className="font-mono tabular-nums">
                  {item.data.latencyMs > 0 ? `${item.data.latencyMs} ms` : item.data.status}
                </span>
              </div>
              <p className="mt-1.5">{item.data.message}</p>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Settings Form */}
        <form onSubmit={handleSave} className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          {/* Active Provider Toggle */}
          <div>
            <label className="block text-sm font-semibold text-slate-900">Active Map Provider</label>
            <p className="text-xs text-slate-500 mt-0.5">
              Changes apply instantly to Admin, Driver, Conductor, and Parent map screens.
            </p>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: 'osm' as MapProviderId,
                  title: 'OpenStreetMap (Default)',
                  desc: 'Free & open-source via Leaflet.js (web) and Flutter Map / MapLibre (mobile). Self-hosted tile ready.',
                },
                {
                  id: 'google' as MapProviderId,
                  title: 'Google Maps',
                  desc: 'Server-proxied activation using GOOGLE_MAPS_API_KEY env secret with strict daily/monthly billing caps.',
                },
              ].map((opt) => {
                const active = form.activeProvider === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setForm({ ...form, activeProvider: opt.id })}
                    className={`text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                      active ? 'border-slate-900 bg-slate-50' : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                        <MapPin className="w-4 h-4 text-amber-600" />
                        {opt.title}
                      </span>
                      <span className={`text-xs font-mono ${active ? 'text-emerald-700 font-semibold' : 'text-slate-400'}`}>
                        {active ? 'ACTIVE' : 'SELECT'}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* OpenStreetMap Tile & Self-Hosted Config */}
          <div className="pt-5 border-t border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">OpenStreetMap Tile Server</h3>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.selfHostedTileMode}
                  onChange={(e) => setForm({ ...form, selfHostedTileMode: e.target.checked })}
                  className="rounded border-slate-300"
                />
                Self-hosted tile server mode (recommended for production)
              </label>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Tile URL Template</label>
                <input
                  required
                  value={form.osmTileUrl}
                  onChange={(e) => setForm({ ...form, osmTileUrl: e.target.value })}
                  placeholder="https://tiles.yourschool.in/{z}/{x}/{y}.png"
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Required Attribution Notice</label>
                <input
                  required
                  value={form.osmAttribution}
                  onChange={(e) => setForm({ ...form, osmAttribution: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg"
                />
              </div>
            </div>
          </div>

          {/* Routing Provider Config */}
          <div className="pt-5 border-t border-slate-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Routing & Directions Service</h3>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.selfHostedOsrmMode}
                  onChange={(e) => setForm({ ...form, selfHostedOsrmMode: e.target.checked })}
                  className="rounded border-slate-300"
                />
                Self-hosted OSRM instance
              </label>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Routing Provider</label>
                <select
                  value={form.routingProvider}
                  onChange={(e) => setForm({ ...form, routingProvider: e.target.value as RoutingProviderId })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg bg-white"
                >
                  <option value="osrm">OSRM (Open Source Routing Machine)</option>
                  <option value="google">Google Directions (Server Proxy)</option>
                  <option value="direct">Direct Stop-to-Stop (Zero External API)</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">OSRM Base URL</label>
                <input
                  required
                  value={form.osrmBaseUrl}
                  onChange={(e) => setForm({ ...form, osrmBaseUrl: e.target.value })}
                  placeholder="https://osrm.yourschool.in"
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg"
                />
              </div>
            </div>
          </div>

          {/* Google Maps Key Security & Billing Limits */}
          <div className="pt-5 border-t border-slate-200 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Google Maps Cost Controls & Server Security</h3>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-xs text-slate-700 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <div>
                To protect billing and prevent exposed credentials, Google Maps API keys are never entered in browser forms or shipped in frontend code. Configure <span className="font-mono font-semibold">GOOGLE_MAPS_API_KEY</span> securely in server environment Secrets (and list custom self-hosted hostnames in <span className="font-mono">MAP_ALLOWED_HOSTS</span>).
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Daily Request Limit</label>
                <input
                  type="number"
                  min="10"
                  max="1000000"
                  value={form.googleDailyLimit}
                  onChange={(e) => setForm({ ...form, googleDailyLimit: e.target.value })}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Monthly Request Limit</label>
                <input
                  type="number"
                  min="100"
                  max="30000000"
                  value={form.googleMonthlyLimit}
                  onChange={(e) => setForm({ ...form, googleMonthlyLimit: e.target.value })}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Billing Alert Threshold (%)</label>
                <input
                  type="number"
                  min="10"
                  max="100"
                  value={form.googleAlertThresholdPct}
                  onChange={(e) => setForm({ ...form, googleAlertThresholdPct: e.target.value })}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">GPS Broadcast Interval (sec)</label>
                <input
                  type="number"
                  min="3"
                  max="60"
                  value={form.gpsIntervalSec}
                  onChange={(e) => setForm({ ...form, gpsIntervalSec: e.target.value })}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg tabular-nums"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Stale GPS Threshold (sec)</label>
                <input
                  type="number"
                  min="15"
                  max="300"
                  value={form.staleThresholdSec}
                  onChange={(e) => setForm({ ...form, staleThresholdSec: e.target.value })}
                  className="w-full px-3 py-2 font-mono border border-slate-200 rounded-lg tabular-nums"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.autoFallbackToOsm}
                onChange={(e) => setForm({ ...form, autoFallbackToOsm: e.target.checked })}
                className="rounded border-slate-300"
              />
              Automatically fall back to OpenStreetMap if Google Maps is unavailable, unconfigured, or reaches its cap
            </label>
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              All coordinates stay in standard WGS84 latitude/longitude.
            </span>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save & Apply Settings'}
            </button>
          </div>
        </form>

        {/* Right: Usage Monitor & Mobile Parity Notes */}
        <div className="lg:col-span-4 space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-slate-700" />
                Usage & Cost Guard
              </h3>
              <button
                type="button"
                onClick={loadBackendStatus}
                className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Refresh
              </button>
            </div>

            {usage ? (
              <div className="space-y-4 text-xs">
                <div className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-slate-600">OpenStreetMap loads (today / month)</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {usage.osmLoadsDay} / {usage.osmLoadsMonth}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">OSRM route requests (today / month)</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {usage.osrmRoutesDay} / {usage.osrmRoutesMonth}
                    </span>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 space-y-2.5">
                  <div>
                    <div className="flex justify-between mb-1">
                      <span className="text-slate-600">Google daily quota</span>
                      <span className="font-mono tabular-nums">
                        {usage.googleDailyTotal} / {usage.dailyLimit} ({usage.dailyPct}%)
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${usage.dailyPct >= usage.alertThresholdPct ? 'bg-red-600' : 'bg-emerald-700'}`}
                        style={{ width: `${Math.min(100, usage.dailyPct)}%` }}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between mb-1">
                      <span className="text-slate-600">Google monthly quota</span>
                      <span className="font-mono tabular-nums">
                        {usage.googleMonthlyTotal} / {usage.monthlyLimit} ({usage.monthlyPct}%)
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${usage.monthlyPct >= usage.alertThresholdPct ? 'bg-red-600' : 'bg-slate-900'}`}
                        style={{ width: `${Math.min(100, usage.monthlyPct)}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex justify-between pt-1">
                    <span className="text-slate-600">Est. Google monthly cost</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      ${usage.estimatedMonthlyUsd.toFixed(2)}
                    </span>
                  </div>
                  {usage.billingAlertTriggered && (
                    <div className="p-2.5 bg-red-50 border border-red-200 text-red-800 rounded-lg">
                      Billing alert threshold reached ({usage.alertThresholdPct}%). Auto-fallback to OpenStreetMap protects cost.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">Loading provider usage metrics...</p>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 text-xs text-slate-600 space-y-2.5 leading-relaxed">
            <h3 className="text-sm font-semibold text-slate-900">Allowlisted Self-Hosted Hosts</h3>
            <div className="space-y-1">
              <div className="font-medium text-slate-700">Tile hosts</div>
              <div className="font-mono text-[11px] text-slate-500 break-all">
                {(backendConfig?.allowlistedTileHosts || ['tile.openstreetmap.org']).join(', ')}
              </div>
            </div>
            <div className="space-y-1 pt-2 border-t border-slate-100">
              <div className="font-medium text-slate-700">OSRM routing hosts</div>
              <div className="font-mono text-[11px] text-slate-500 break-all">
                {(backendConfig?.allowlistedOsrmHosts || ['router.project-osrm.org']).join(', ')}
              </div>
            </div>
            <p className="pt-2 border-t border-slate-100 text-slate-500">
              For Flutter mobile apps, pull <span className="font-mono">/api/maps/config</span> and Firestore <span className="font-mono">settings/map_config</span> so Flutter Map / MapLibre and Google Maps Flutter follow the same admin toggle.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
