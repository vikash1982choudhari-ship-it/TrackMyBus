import L from 'leaflet';
import { formatRelativeTime, headingToCardinal, type GpsFreshness } from '../../lib/geo.ts';
import type { GpsSourceType } from '../../types/models.ts';

export function escapeMapHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface SchoolBusMarkerData {
  busNumber: string;
  registrationNo?: string;
  routeName?: string;
  schoolName?: string;
  speedKmh?: number;
  heading?: number;
  accuracyMeters?: number | null;
  gpsSource?: GpsSourceType;
  driverState?: string;
  updatedAt?: unknown;
  freshness: GpsFreshness;
  isSelected?: boolean;
  size?: 'sm' | 'md';
}

function getStatusDotColor(
  freshness: GpsFreshness,
  gpsSource?: GpsSourceType,
  driverState?: string
): string {
  if (driverState === 'background') return '#F59E0B';
  if (gpsSource === 'device_gps' && freshness === 'live') return '#10B981';
  if (freshness === 'live') return '#D97706';
  if (freshness === 'stale') return '#94A3B8';
  return '#64748B';
}

/**
 * Raw SVG markup of the global TrackMyBus yellow school bus map icon.
 * Single source of truth used by Leaflet markers, Google Maps overlay,
 * and React dashboards so every role sees the exact same yellow school bus.
 */
export function getSchoolBusSvgMarkup(width = 38, height = 24): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 48 30" fill="none" aria-hidden="true">
    <!-- Roof beacon / sign -->
    <rect x="17" y="1" width="14" height="3.5" rx="1.5" fill="#1E3A8A"/>
    <!-- Main yellow school bus body -->
    <rect x="2" y="4" width="44" height="19" rx="5" fill="#FACC15" stroke="#1E3A8A" stroke-width="2.2"/>
    <!-- Bottom trim stripe -->
    <rect x="3" y="16" width="42" height="3" fill="#EAB308"/>
    <rect x="3" y="15.5" width="42" height="1.4" fill="#1E3A8A"/>
    <!-- Windows (TrackMyBus deep blue glass) -->
    <rect x="6" y="7" width="7" height="6.5" rx="1.4" fill="#1E3A8A"/>
    <rect x="15" y="7" width="7" height="6.5" rx="1.4" fill="#1E3A8A"/>
    <rect x="24" y="7" width="7" height="6.5" rx="1.4" fill="#1E3A8A"/>
    <!-- Front windshield -->
    <path d="M33.5 7H40.5C41.8807 7 43 8.11929 43 9.5V13.5H33.5V7Z" fill="#1D4ED8"/>
    <!-- Window highlight glints -->
    <line x1="7.5" y1="8.3" x2="10.2" y2="8.3" stroke="#93C5FD" stroke-width="1" stroke-linecap="round"/>
    <line x1="35" y1="8.4" x2="39.5" y2="8.4" stroke="#BFDBFE" stroke-width="1.1" stroke-linecap="round"/>
    <!-- Headlight & tail light -->
    <circle cx="44" cy="20" r="1.4" fill="#FFFFFF"/>
    <rect x="3.5" y="19.2" width="2.5" height="1.8" rx="0.6" fill="#EF4444"/>
    <!-- Front & rear wheels -->
    <circle cx="13" cy="24" r="4.5" fill="#0F172A" stroke="#FFFFFF" stroke-width="1.4"/>
    <circle cx="13" cy="24" r="1.6" fill="#CBD5E1"/>
    <circle cx="35" cy="24" r="4.5" fill="#0F172A" stroke="#FFFFFF" stroke-width="1.4"/>
    <circle cx="35" cy="24" r="1.6" fill="#CBD5E1"/>
  </svg>`;
}

/**
 * Shared React Component representing the TrackMyBus Yellow School Bus marker.
 * Used in GoogleMapsAdapter overlays, legend badges, and every role's fleet list.
 */
export function SchoolBusMapMarker({
  busNumber,
  freshness,
  gpsSource,
  driverState,
  isSelected = false,
  size = 'md',
  showLabel = true,
  onClick,
}: Pick<
  SchoolBusMarkerData,
  'busNumber' | 'freshness' | 'gpsSource' | 'driverState' | 'isSelected' | 'size'
> & {
  showLabel?: boolean;
  onClick?: () => void;
}) {
  const isRealLive = gpsSource === 'device_gps' && freshness === 'live' && driverState !== 'background';
  const dotColor = getStatusDotColor(freshness, gpsSource, driverState);
  const w = size === 'sm' ? 30 : 38;
  const h = size === 'sm' ? 19 : 24;

  const content = (
    <span
      className={`relative inline-flex flex-col items-center select-none ${
        onClick ? 'cursor-pointer' : ''
      }`}
    >
      {showLabel && (
        <span
          className={`mb-0.5 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none shadow-sm whitespace-nowrap ${
            isSelected
              ? 'bg-[#1E3A8A] text-white border-[#FACC15]'
              : 'bg-white text-[#1E3A8A] border-slate-300'
          }`}
        >
          <span
            className="inline-block h-1.5 w-1.5 rounded-full shrink-0"
            style={{ backgroundColor: dotColor }}
          />
          {busNumber}
        </span>
      )}
      <span
        className={`relative inline-flex items-center justify-center rounded-lg px-1 py-0.5 transition-transform ${
          isSelected
            ? 'scale-110 ring-2 ring-[#1D4ED8] bg-white/95 shadow-md'
            : 'bg-white/90 ring-1 ring-slate-200/90 shadow-sm hover:scale-105'
        }`}
      >
        {isRealLive && (
          <span
            aria-hidden="true"
            className="absolute -inset-1 rounded-xl border-2 border-emerald-500/60 animate-ping pointer-events-none"
          />
        )}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width={w}
          height={h}
          viewBox="0 0 48 30"
          fill="none"
          aria-label={`School Bus ${busNumber}`}
        >
          <rect x="17" y="1" width="14" height="3.5" rx="1.5" fill="#1E3A8A" />
          <rect x="2" y="4" width="44" height="19" rx="5" fill="#FACC15" stroke="#1E3A8A" strokeWidth="2.2" />
          <rect x="3" y="16" width="42" height="3" fill="#EAB308" />
          <rect x="3" y="15.5" width="42" height="1.4" fill="#1E3A8A" />
          <rect x="6" y="7" width="7" height="6.5" rx="1.4" fill="#1E3A8A" />
          <rect x="15" y="7" width="7" height="6.5" rx="1.4" fill="#1E3A8A" />
          <rect x="24" y="7" width="7" height="6.5" rx="1.4" fill="#1E3A8A" />
          <path d="M33.5 7H40.5C41.8807 7 43 8.11929 43 9.5V13.5H33.5V7Z" fill="#1D4ED8" />
          <line x1="7.5" y1="8.3" x2="10.2" y2="8.3" stroke="#93C5FD" strokeWidth="1" strokeLinecap="round" />
          <line x1="35" y1="8.4" x2="39.5" y2="8.4" stroke="#BFDBFE" strokeWidth="1.1" strokeLinecap="round" />
          <circle cx="44" cy="20" r="1.4" fill="#FFFFFF" />
          <rect x="3.5" y="19.2" width="2.5" height="1.8" rx="0.6" fill="#EF4444" />
          <circle cx="13" cy="24" r="4.5" fill="#0F172A" stroke="#FFFFFF" strokeWidth="1.4" />
          <circle cx="13" cy="24" r="1.6" fill="#CBD5E1" />
          <circle cx="35" cy="24" r="4.5" fill="#0F172A" stroke="#FFFFFF" strokeWidth="1.4" />
          <circle cx="35" cy="24" r="1.6" fill="#CBD5E1" />
        </svg>
      </span>
    </span>
  );

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="focus:outline-none">
        {content}
      </button>
    );
  }
  return content;
}

/**
 * Shared Leaflet DivIcon builder — guarantees EVERY OpenStreetMap view
 * across Super Admin, Principal, School Admin, Teacher, School Staff,
 * Driver, Conductor, and Parent displays the exact same yellow school bus.
 */
export function createSchoolBusLeafletIcon(data: SchoolBusMarkerData): L.DivIcon {
  const isRealLive =
    data.gpsSource === 'device_gps' &&
    data.freshness === 'live' &&
    data.driverState !== 'background';
  const dotColor = getStatusDotColor(data.freshness, data.gpsSource, data.driverState);
  const labelBg = data.isSelected ? '#1E3A8A' : '#FFFFFF';
  const labelColor = data.isSelected ? '#FFFFFF' : '#1E3A8A';
  const labelBorder = data.isSelected ? '#FACC15' : '#CBD5E1';
  const frameRing = data.isSelected
    ? 'box-shadow:0 0 0 2.5px #1D4ED8, 0 6px 16px rgba(15,23,42,0.28);transform:scale(1.08);'
    : 'box-shadow:0 0 0 1px rgba(30,58,138,0.18), 0 4px 12px rgba(15,23,42,0.22);';
  const pulseRing = isRealLive
    ? `<span style="position:absolute;inset:-4px;border-radius:11px;border:2px solid #10B981;opacity:0.7;pointer-events:none;"></span>`
    : '';

  const hasHeading =
    typeof data.heading === 'number' &&
    Number.isFinite(data.heading) &&
    ((data.speedKmh ?? 0) > 0.5 || data.heading > 0);
  const headingDeg = hasHeading ? Math.round(((data.heading! % 360) + 360) % 360) : 0;
  const headingArrow = hasHeading
    ? `<span title="Heading ${headingDeg}°" style="display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:9999px;background:#1E3A8A;color:#FACC15;font-size:9px;font-weight:900;line-height:1;transform:rotate(${headingDeg}deg);box-shadow:0 1px 3px rgba(15,23,42,0.3);">▲</span>`
    : '';

  const html = `<div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-88%);cursor:pointer;position:relative;">
    <div style="margin-bottom:2px;display:inline-flex;align-items:center;gap:4px;background:${labelBg};color:${labelColor};border:1.5px solid ${labelBorder};border-radius:6px;padding:1.5px 6px;font-size:10px;font-weight:700;font-family:'JetBrains Mono',monospace;white-space:nowrap;box-shadow:0 2px 6px rgba(15,23,42,0.18);line-height:1.15;">
      <span style="width:6px;height:6px;border-radius:9999px;background:${dotColor};display:inline-block;"></span>
      <span>${escapeMapHtml(data.busNumber)}</span>
      ${headingArrow}
    </div>
    <div style="position:relative;display:inline-flex;align-items:center;justify-content:center;background:rgba(255,255,255,0.94);border-radius:8px;padding:2px 4px;${frameRing}">
      ${pulseRing}
      ${getSchoolBusSvgMarkup(38, 24)}
    </div>
    <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:5px solid #1E3A8A;margin-top:-1px;"></div>
  </div>`;

  return L.divIcon({
    className: 'trackmybus-yellow-bus-marker',
    html,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

/**
 * Shared XSS-safe Popup HTML showing Bus Number, Route, Speed, GPS Source & Last GPS Update.
 */
export function buildSchoolBusPopupHtml(data: SchoolBusMarkerData): string {
  const isRealGps = data.gpsSource === 'device_gps';
  const statusLabel = isRealGps
    ? data.driverState === 'background'
      ? 'BACKGROUND'
      : data.freshness === 'live'
      ? 'LIVE REAL GPS'
      : data.freshness.toUpperCase()
    : data.freshness.toUpperCase();
  const statusColor =
    isRealGps && data.freshness === 'live' && data.driverState !== 'background'
      ? '#047857'
      : '#B45309';

  return `<div style="min-width:215px;font-family:'Public Sans',sans-serif;">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <div style="display:flex;align-items:center;gap:6px;">
        ${getSchoolBusSvgMarkup(26, 16)}
        <strong style="font-size:13px;color:#0F172A;font-family:'JetBrains Mono',monospace;">${escapeMapHtml(data.busNumber)}</strong>
      </div>
      <span style="font-size:10px;font-weight:700;color:${statusColor};font-family:'JetBrains Mono',monospace;">${escapeMapHtml(statusLabel)}</span>
    </div>
    ${data.schoolName ? `<div style="font-size:11px;color:#1E3A8A;font-weight:600;margin-top:4px;">${escapeMapHtml(data.schoolName)}</div>` : ''}
    <div style="font-size:11px;color:#334155;margin-top:4px;">
      <strong>Route:</strong> ${escapeMapHtml(data.routeName || 'Unassigned Route')}
    </div>
    ${data.registrationNo ? `<div style="font-size:11px;color:#64748B;">${escapeMapHtml(data.registrationNo)}</div>` : ''}
    <div style="font-size:11px;color:#0F172A;margin-top:6px;padding-top:6px;border-top:1px solid #E2E8F0;font-family:'JetBrains Mono',monospace;line-height:1.5;">
      Speed: ${Math.round((data.speedKmh ?? 0) * 10) / 10} km/h<br/>
      ${typeof data.heading === 'number' && Number.isFinite(data.heading) && ((data.speedKmh ?? 0) > 0.5 || data.heading > 0) ? `Direction: ${escapeMapHtml(headingToCardinal(data.heading))} (${Math.round(data.heading)}°)<br/>` : ''}
      ${typeof data.accuracyMeters === 'number' ? `Accuracy: ±${Math.round(data.accuracyMeters)} m<br/>` : ''}
      Source: ${isRealGps ? 'Real Mobile GPS' : 'Last Stored GPS'}<br/>
      Last GPS: ${escapeMapHtml(formatRelativeTime(data.updatedAt))}
    </div>
  </div>`;
}
