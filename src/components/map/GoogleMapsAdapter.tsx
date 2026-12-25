import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { Bus, LiveGpsPacket, Route, Stop } from '../../types/models.ts';
import { formatRelativeTime, getGpsFreshness } from '../../lib/geo.ts';
import { apiUrl } from '../../config/runtime.ts';
import { SchoolBusMapMarker } from './SchoolBusMapMarker.tsx';

interface GoogleMapsAdapterProps {
  buses: Bus[];
  livePackets: Record<string, LiveGpsPacket>;
  routes: Route[];
  stops: Stop[];
  selectedBusId?: string | null;
  highlightStopId?: string | null;
  schoolName?: string;
  staleThresholdSec: number;
  heightClass: string;
  onProviderError: (reason: string) => void;
}

/**
 * Server-proxied Google Maps Adapter.
 * Renders the global shared yellow SchoolBusMapMarker overlay instead of
 * plain Google orange pins so every map provider displays the exact same
 * school bus icon and tap popup details.
 */
export function GoogleMapsAdapter({
  buses,
  livePackets,
  routes,
  stops,
  selectedBusId,
  highlightStopId,
  schoolName,
  staleThresholdSec,
  heightClass,
  onProviderError,
}: GoogleMapsAdapterProps) {
  const [statusChecked, setStatusChecked] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [zoom, setZoom] = useState(13);
  const [popupBusId, setPopupBusId] = useState<string | null>(null);

  const routeById = useMemo(() => new Map(routes.map((r) => [r.id, r])), [routes]);

  const center = useMemo(() => {
    const selected = selectedBusId ? buses.find((b) => b.id === selectedBusId) : buses[0];
    if (selected) {
      const live = livePackets[selected.id];
      const lat = live?.lat ?? selected.lastLat;
      const lng = live?.lng ?? selected.lastLng;
      if (typeof lat === 'number' && typeof lng === 'number') return { lat, lng };
    }
    if (stops[0]) return { lat: stops[0].lat, lng: stops[0].lng };
    return { lat: 28.5494, lng: 77.2001 };
  }, [buses, livePackets, stops, selectedBusId]);

  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/api/maps/google-status'))
      .then((r) => r.json())
      .then((data: { configured?: boolean; allowed?: boolean; usage?: { dailyLimitReached?: boolean; monthlyLimitReached?: boolean } }) => {
        if (cancelled) return;
        if (!data.configured) {
          const msg = 'Google Maps server key (GOOGLE_MAPS_API_KEY) is not configured yet.';
          setErrorMsg(msg);
          onProviderError(msg);
        } else if (!data.allowed) {
          const msg = data.usage?.dailyLimitReached
            ? 'Google Maps daily usage limit reached.'
            : 'Google Maps monthly usage limit reached.';
          setErrorMsg(msg);
          onProviderError(msg);
        }
        setStatusChecked(true);
      })
      .catch(() => {
        if (cancelled) return;
        const msg = 'Unable to reach Google Maps server gateway.';
        setErrorMsg(msg);
        onProviderError(msg);
        setStatusChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [onProviderError]);

  // Only include the highlighted pickup stop pin on the static image —
  // bus icons are always rendered with our shared yellow SchoolBusMapMarker overlay.
  const markersParam = useMemo(() => {
    if (!highlightStopId) return '';
    const s = stops.find((x) => x.id === highlightStopId);
    if (!s) return '';
    return `color:green|label:S|${s.lat.toFixed(5)},${s.lng.toFixed(5)}`;
  }, [stops, highlightStopId]);

  const imgSrc = apiUrl(
    `/api/maps/google-static?lat=${center.lat.toFixed(5)}&lng=${center.lng.toFixed(5)}&zoom=${zoom}${
      markersParam ? `&markers=${encodeURIComponent(markersParam)}` : ''
    }`
  );

  if (errorMsg) {
    return (
      <div className={`w-full ${heightClass} bg-slate-50 border border-amber-200 rounded-t-xl flex flex-col items-center justify-center p-6 text-center`}>
        <AlertTriangle className="w-7 h-7 text-amber-600" />
        <div className="mt-3 text-sm font-semibold text-slate-900">Google Maps Unavailable</div>
        <p className="mt-1 text-xs text-slate-600 max-w-md">{errorMsg}</p>
      </div>
    );
  }

  const popupBus = popupBusId ? buses.find((b) => b.id === popupBusId) : null;
  const popupPkt = popupBus ? livePackets[popupBus.id] : undefined;
  const popupRoute = popupBus
    ? (popupPkt?.routeId ? routeById.get(popupPkt.routeId) : undefined) ||
      (popupBus.routeId ? routeById.get(popupBus.routeId) : undefined)
    : undefined;

  return (
    <div className={`relative w-full ${heightClass} bg-slate-100 overflow-hidden`}>
      {statusChecked && (
        <img
          src={imgSrc}
          alt="Google Maps live bus view"
          className="w-full h-full object-cover"
          onError={() => {
            const msg = 'Google Maps tile request failed or quota was exceeded.';
            setErrorMsg(msg);
            onProviderError(msg);
          }}
        />
      )}

      {/* Zoom controls */}
      <div className="absolute top-3 right-3 flex flex-col gap-1 z-20">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(18, z + 1))}
          className="w-8 h-8 bg-white border border-slate-200 rounded-md text-sm font-bold text-slate-800 shadow-xs cursor-pointer hover:bg-slate-50"
          aria-label="Zoom in"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(8, z - 1))}
          className="w-8 h-8 bg-white border border-slate-200 rounded-md text-sm font-bold text-slate-800 shadow-xs cursor-pointer hover:bg-slate-50"
          aria-label="Zoom out"
        >
          −
        </button>
      </div>

      {/* Global Yellow School Bus Marker Overlay */}
      <div className="absolute bottom-3 left-3 flex flex-wrap items-end gap-2 max-w-[85%] z-10">
        {buses.slice(0, 6).map((b) => {
          const pkt = livePackets[b.id];
          const freshness = getGpsFreshness(pkt?.updatedAt ?? b.lastGpsAt, staleThresholdSec);
          return (
            <SchoolBusMapMarker
              key={b.id}
              busNumber={b.busNumber}
              freshness={freshness}
              gpsSource={pkt?.gpsSource}
              driverState={pkt?.driverState}
              isSelected={popupBusId === b.id || selectedBusId === b.id}
              onClick={() => setPopupBusId((cur) => (cur === b.id ? null : b.id))}
            />
          );
        })}
      </div>

      {/* Interactive Bus Popup Card */}
      {popupBus && (
        <div className="absolute top-3 left-3 z-20 w-60 bg-white/95 backdrop-blur-xs border border-slate-200 rounded-xl shadow-lg p-3 text-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="font-mono font-bold text-slate-900">{popupBus.busNumber}</div>
            <button
              type="button"
              onClick={() => setPopupBusId(null)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Close bus popup"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {schoolName && <div className="text-[11px] font-semibold text-[#1E3A8A] mt-0.5">{schoolName}</div>}
          <div className="text-[11px] text-slate-600 mt-1">
            <span className="font-semibold text-slate-800">Route:</span>{' '}
            {popupRoute ? `${popupRoute.code} · ${popupRoute.name}` : 'Unassigned'}
          </div>
          <div className="mt-2 pt-2 border-t border-slate-100 font-mono text-[11px] text-slate-800 space-y-0.5">
            <div>Speed: {Math.round((popupPkt?.speedKmh ?? popupBus.lastSpeedKmh ?? 0) * 10) / 10} km/h</div>
            <div>Last GPS: {formatRelativeTime(popupPkt?.updatedAt ?? popupBus.lastGpsAt)}</div>
          </div>
        </div>
      )}
    </div>
  );
}
