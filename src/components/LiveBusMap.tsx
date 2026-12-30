import { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { AlertTriangle, Crosshair } from 'lucide-react';
import type { MapProviderId, Stop } from '../types/models.ts';
import type { UnifiedMapProps } from './map/MapProviderTypes.ts';
import { apiUrl } from '../config/runtime.ts';
import { GoogleMapsAdapter } from './map/GoogleMapsAdapter.tsx';
import {
  buildSchoolBusPopupHtml,
  createSchoolBusLeafletIcon,
  escapeMapHtml,
  SchoolBusMapMarker,
} from './map/SchoolBusMapMarker.tsx';
import {
  DEFAULT_OSM_ATTRIBUTION,
  DEFAULT_OSM_TILE_URL,
  distanceMeters,
  fetchOsrmRoute,
  getGpsFreshness,
} from '../lib/geo.ts';

function escapeHtml(str: string): string {
  return escapeMapHtml(str);
}

/**
 * Unified Map Provider Host used across Admin, Driver, Conductor, and Parent screens.
 * Supports smooth live marker updates, real GPS accuracy circles, breadcrumb trails,
 * optional Parent phone pin, and auto-follow when testing real mobile GPS.
 */
export function LiveBusMap({
  buses,
  livePackets,
  routes,
  stops,
  selectedBusId,
  highlightStopId,
  schoolName,
  userPin,
  followSelectedBus = false,
  config,
  osmTileUrl,
  osmAttribution,
  osrmBaseUrl,
  activeProvider,
  routingProvider,
  autoFallbackToOsm,
  staleThresholdSec = 45,
  heightClass = 'h-[440px]',
  onSelectBus,
}: UnifiedMapProps) {
  const desiredProvider: MapProviderId = activeProvider ?? config?.activeProvider ?? 'osm';
  const effectiveRouting = routingProvider ?? config?.routingProvider ?? 'osrm';
  const allowFallback = autoFallbackToOsm ?? config?.autoFallbackToOsm ?? true;
  const effectiveStale = staleThresholdSec ?? config?.staleThresholdSec ?? 45;
  const activeTileUrl = osmTileUrl || config?.osmTileUrl || DEFAULT_OSM_TILE_URL;
  const activeAttribution = osmAttribution || config?.osmAttribution || DEFAULT_OSM_ATTRIBUTION;
  const activeOsrmUrl = osrmBaseUrl || config?.osrmBaseUrl;

  const [fallbackActive, setFallbackActive] = useState(false);
  const [providerError, setProviderError] = useState('');
  const [tileErrorCount, setTileErrorCount] = useState(0);
  const [routeSourceLabel, setRouteSourceLabel] = useState('OpenStreetMap');
  const [autoFollow, setAutoFollow] = useState(followSelectedBus);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const stopLayerRef = useRef<L.LayerGroup | null>(null);
  const trailLayerRef = useRef<L.LayerGroup | null>(null);
  const dynamicLayerRef = useRef<L.LayerGroup | null>(null);

  const busMarkersRef = useRef<Map<string, L.Marker>>(new Map());
  const accuracyCirclesRef = useRef<Map<string, L.Circle>>(new Map());
  const userPinMarkerRef = useRef<L.Marker | null>(null);
  const fittedRef = useRef(false);
  const centeredRealGpsForRef = useRef<string>('');
  const usageLoggedRef = useRef<string>('');

  useEffect(() => {
    setAutoFollow(followSelectedBus);
  }, [followSelectedBus]);

  useEffect(() => {
    setFallbackActive(false);
    setProviderError('');
    setTileErrorCount(0);
  }, [desiredProvider, activeTileUrl]);

  const effectiveProvider: MapProviderId =
    desiredProvider === 'google' && fallbackActive && allowFallback ? 'osm' : desiredProvider;

  useEffect(() => {
    const key = `${effectiveProvider}_${new Date().toISOString().slice(0, 16)}`;
    if (usageLoggedRef.current === key) return;
    usageLoggedRef.current = key;
    if (effectiveProvider === 'osm') {
      fetch(apiUrl('/api/maps/usage'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'osm', count: 1 }),
      }).catch(() => {});
    }
  }, [effectiveProvider]);

  const handleGoogleError = useCallback(
    (reason: string) => {
      setProviderError(reason);
      if (allowFallback) {
        setFallbackActive(true);
      }
    },
    [allowFallback]
  );

  // Initialize Leaflet map once
  useEffect(() => {
    if (effectiveProvider !== 'osm' || !containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [28.545, 77.195],
      zoom: 13,
      zoomControl: true,
      attributionControl: true,
    });

    const layer = L.tileLayer(activeTileUrl, {
      attribution: activeAttribution,
      maxZoom: 19,
    });
    layer.on('tileerror', () => {
      setTileErrorCount((c) => c + 1);
    });
    layer.addTo(map);

    tileLayerRef.current = layer;
    routeLayerRef.current = L.layerGroup().addTo(map);
    trailLayerRef.current = L.layerGroup().addTo(map);
    stopLayerRef.current = L.layerGroup().addTo(map);
    dynamicLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const busMarkers = busMarkersRef.current;
    const accuracyCircles = accuracyCirclesRef.current;

    return () => {
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      routeLayerRef.current = null;
      trailLayerRef.current = null;
      stopLayerRef.current = null;
      dynamicLayerRef.current = null;
      busMarkers.clear();
      accuracyCircles.clear();
      userPinMarkerRef.current = null;
      fittedRef.current = false;
      centeredRealGpsForRef.current = '';
    };
  }, [effectiveProvider]);

  // Update tile URL if school admin changes OpenStreetMap tile endpoint
  useEffect(() => {
    const map = mapRef.current;
    if (effectiveProvider !== 'osm' || !map) return;
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current);
    }
    setTileErrorCount(0);
    const layer = L.tileLayer(activeTileUrl, {
      attribution: activeAttribution,
      maxZoom: 19,
    });
    layer.on('tileerror', () => {
      setTileErrorCount((c) => c + 1);
    });
    layer.addTo(map);
    tileLayerRef.current = layer;
  }, [effectiveProvider, activeTileUrl, activeAttribution]);

  // Draw route polylines
  useEffect(() => {
    const layer = routeLayerRef.current;
    if (effectiveProvider !== 'osm' || !layer) return;
    layer.clearLayers();
    if (routes.length === 0 || stops.length === 0) return;

    let cancelled = false;
    const stopMap = new Map(stops.map((s) => [s.id, s]));
    const routePalette = ['#0F172A', '#0D6E52', '#B45309', '#1D4ED8'];

    Promise.all(
      routes.map(async (route, idx) => {
        const orderedStops = route.stopIds
          .map((id) => stopMap.get(id))
          .filter((s): s is Stop => Boolean(s));
        if (orderedStops.length < 2) return null;
        const pts = await fetchOsrmRoute(orderedStops, activeOsrmUrl, effectiveRouting);
        return {
          route,
          pts,
          color: routePalette[idx % routePalette.length],
          isRoad: pts.length > orderedStops.length,
        };
      })
    ).then((results) => {
      if (cancelled || !routeLayerRef.current) return;
      let anyRoad = false;
      for (const r of results) {
        if (!r) continue;
        if (r.isRoad) anyRoad = true;
        L.polyline(r.pts, {
          color: r.color,
          weight: 4,
          opacity: 0.65,
          dashArray: r.isRoad ? undefined : '8, 6',
        })
          .bindTooltip(`${escapeHtml(r.route.code)} · ${escapeHtml(r.route.name)}`)
          .addTo(routeLayerRef.current);
      }
      const routeLabel =
        effectiveRouting === 'direct'
          ? 'Direct Route Line'
          : effectiveRouting === 'google'
          ? anyRoad
            ? 'Google Directions'
            : 'Direct Fallback'
          : anyRoad
          ? 'OSRM Road Routing'
          : 'Direct Fallback';
      setRouteSourceLabel(`OpenStreetMap · ${routeLabel}`);
    });

    return () => {
      cancelled = true;
    };
  }, [effectiveProvider, routes, stops, activeOsrmUrl, effectiveRouting]);

  // Draw stop markers independently (avoids flickering when live bus updates)
  useEffect(() => {
    const layer = stopLayerRef.current;
    if (effectiveProvider !== 'osm' || !layer) return;
    layer.clearLayers();

    stops.forEach((stop, idx) => {
      const isHighlighted = highlightStopId === stop.id;
      const isCampus = stop.code.startsWith('CMP');
      const bg = isCampus ? '#0D6E52' : isHighlighted ? '#D97706' : '#FFFFFF';
      const border = isCampus ? '#064E3B' : isHighlighted ? '#92400E' : '#334155';
      const text = isCampus || isHighlighted ? '#FFFFFF' : '#0F172A';
      const size = isHighlighted || isCampus ? 28 : 22;

      const icon = L.divIcon({
        className: 'saferide-stop-marker',
        html: `<div style="width:${size}px;height:${size}px;border-radius:9999px;background:${bg};border:2px solid ${border};color:${text};display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;font-family:'JetBrains Mono',monospace;box-shadow:0 2px 6px rgba(15,23,42,0.18);">${isCampus ? 'S' : idx + 1}</div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });

      L.marker([stop.lat, stop.lng], { icon })
        .bindPopup(
          `<div style="min-width:170px;font-family:'Public Sans',sans-serif;">
            <div style="font-weight:600;color:#0F172A;font-size:13px;">${escapeHtml(stop.name)}</div>
            <div style="color:#475569;font-size:11px;margin-top:2px;">${escapeHtml(stop.code)}${stop.landmark ? ' · ' + escapeHtml(stop.landmark) : ''}</div>
            ${stop.scheduledMorningTime ? `<div style="color:#0F172A;font-size:11px;margin-top:6px;font-family:'JetBrains Mono',monospace;">AM ${escapeHtml(stop.scheduledMorningTime)} · PM ${escapeHtml(stop.scheduledAfternoonTime || '—')}</div>` : ''}
          </div>`
        )
        .addTo(layer);
    });
  }, [effectiveProvider, stops, highlightStopId]);

  // Smoothly update bus markers, live accuracy rings, breadcrumb trails, and optional user pin
  useEffect(() => {
    const map = mapRef.current;
    const dynLayer = dynamicLayerRef.current;
    const trailLayer = trailLayerRef.current;
    if (effectiveProvider !== 'osm' || !map || !dynLayer || !trailLayer) return;

    trailLayer.clearLayers();
    const activeIds = new Set<string>();
    const boundsPts: [number, number][] = stops.map((s) => [s.lat, s.lng]);

    const routeById = new Map(routes.map((r) => [r.id, r]));

    buses.forEach((bus) => {
      const live = livePackets[bus.id];
      const lat = live?.lat ?? bus.lastLat;
      const lng = live?.lng ?? bus.lastLng;
      if (typeof lat !== 'number' || typeof lng !== 'number') return;

      activeIds.add(bus.id);
      const isRealGps = live?.gpsSource === 'device_gps';
      const freshness = getGpsFreshness(live?.updatedAt ?? bus.lastGpsAt, effectiveStale);
      const isSelected = selectedBusId === bus.id;
      const speed = live?.speedKmh ?? bus.lastSpeedKmh ?? 0;
      const updatedTime = live?.updatedAt ?? bus.lastGpsAt;
      const routeObj = (live?.routeId ? routeById.get(live.routeId) : undefined) || (bus.routeId ? routeById.get(bus.routeId) : undefined);

      const markerData = {
        busNumber: bus.busNumber,
        registrationNo: bus.registrationNo,
        routeName: routeObj ? `${routeObj.code} · ${routeObj.name}` : undefined,
        schoolName,
        speedKmh: speed,
        heading: live?.heading ?? bus.lastHeading ?? 0,
        accuracyMeters: live?.accuracyMeters ?? null,
        gpsSource: live?.gpsSource,
        driverState: live?.driverState,
        updatedAt: updatedTime,
        freshness,
        isSelected,
      };

      const popupHtml = buildSchoolBusPopupHtml(markerData);
      const icon = createSchoolBusLeafletIcon(markerData);
      const existingMarker = busMarkersRef.current.get(bus.id);
      if (existingMarker) {
        existingMarker.setLatLng([lat, lng]);
        existingMarker.setIcon(icon);
        existingMarker.setPopupContent(popupHtml);
      } else {
        const marker = L.marker([lat, lng], { icon, zIndexOffset: 600 })
          .bindPopup(popupHtml)
          .addTo(dynLayer);
        if (onSelectBus) {
          marker.on('click', () => onSelectBus(bus.id));
        }
        busMarkersRef.current.set(bus.id, marker);
      }

      // Live accuracy circle when real GPS provides accuracy
      const existingCircle = accuracyCirclesRef.current.get(bus.id);
      const showAccuracy = isRealGps && typeof live?.accuracyMeters === 'number' && live.accuracyMeters > 0;
      if (showAccuracy) {
        const clampedRadius = Math.min(live.accuracyMeters!, 1000);
        if (existingCircle) {
          existingCircle.setLatLng([lat, lng]);
          existingCircle.setRadius(clampedRadius);
        } else {
          const circle = L.circle([lat, lng], {
            radius: clampedRadius,
            color: '#10B981',
            weight: 1.5,
            opacity: 0.65,
            fillColor: '#10B981',
            fillOpacity: 0.14,
          }).addTo(dynLayer);
          accuracyCirclesRef.current.set(bus.id, circle);
        }
      } else if (existingCircle) {
        dynLayer.removeLayer(existingCircle);
        accuracyCirclesRef.current.delete(bus.id);
      }

      // Live breadcrumb trail polyline
      if (live?.trail && live.trail.length > 1) {
        const trailCoords: [number, number][] = live.trail.map((pt) => [pt.lat, pt.lng]);
        L.polyline(trailCoords, {
          color: isRealGps ? '#059669' : '#D97706',
          weight: 4,
          opacity: 0.85,
          dashArray: isRealGps ? undefined : '6, 6',
        }).addTo(trailLayer);
      }

      boundsPts.push([lat, lng]);
    });

    // Cleanup removed buses
    for (const [id, marker] of busMarkersRef.current.entries()) {
      if (!activeIds.has(id)) {
        dynLayer.removeLayer(marker);
        busMarkersRef.current.delete(id);
      }
    }
    for (const [id, circle] of accuracyCirclesRef.current.entries()) {
      if (!activeIds.has(id)) {
        dynLayer.removeLayer(circle);
        accuracyCirclesRef.current.delete(id);
      }
    }

    // Optional Parent/User phone pin marker
    if (userPin) {
      const pinIcon = L.divIcon({
        className: 'saferide-user-pin',
        html: `<div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);">
          <div style="background:#1D4ED8;color:#FFFFFF;border:2px solid #FFFFFF;border-radius:9999px;padding:2px 8px;font-size:10px;font-weight:700;font-family:'Public Sans',sans-serif;box-shadow:0 3px 8px rgba(29,78,216,0.35);white-space:nowrap;">${escapeHtml(userPin.label)}</div>
          <div style="width:10px;height:10px;border-radius:9999px;background:#1D4ED8;border:2px solid #FFFFFF;margin-top:2px;"></div>
        </div>`,
        iconSize: [0, 0],
        iconAnchor: [0, 0],
      });
      if (userPinMarkerRef.current) {
        userPinMarkerRef.current.setLatLng([userPin.lat, userPin.lng]);
        userPinMarkerRef.current.setIcon(pinIcon);
      } else {
        userPinMarkerRef.current = L.marker([userPin.lat, userPin.lng], {
          icon: pinIcon,
          zIndexOffset: 550,
        }).addTo(dynLayer);
      }
      boundsPts.push([userPin.lat, userPin.lng]);
    } else if (userPinMarkerRef.current) {
      dynLayer.removeLayer(userPinMarkerRef.current);
      userPinMarkerRef.current = null;
    }

    // Smart camera centering when real mobile GPS arrives for the selected bus:
    const selBus = selectedBusId ? buses.find((b) => b.id === selectedBusId) : buses[0];
    const selLive = selBus ? livePackets[selBus.id] : undefined;
    if (selBus && selLive && selLive.gpsSource === 'device_gps') {
      const firstStop = stops[0];
      const farFromRoute =
        !firstStop || distanceMeters(selLive.lat, selLive.lng, firstStop.lat, firstStop.lng) > 50_000;
      const focusKey = `${selBus.id}_real_${selLive.tripId}`;
      if (centeredRealGpsForRef.current !== focusKey) {
        centeredRealGpsForRef.current = focusKey;
        fittedRef.current = true;
        if (userPin && farFromRoute) {
          map.fitBounds(
            L.latLngBounds([
              [selLive.lat, selLive.lng],
              [userPin.lat, userPin.lng],
            ]),
            { padding: [54, 54], maxZoom: 17 }
          );
        } else {
          map.setView([selLive.lat, selLive.lng], 17, { animate: true });
        }
        return;
      }
      if (autoFollow) {
        map.panTo([selLive.lat, selLive.lng], { animate: true, duration: 0.45 });
        return;
      }
    }

    if (!fittedRef.current && boundsPts.length > 0) {
      map.fitBounds(L.latLngBounds(boundsPts), { padding: [36, 36], maxZoom: 15 });
      fittedRef.current = true;
    }
  }, [
    effectiveProvider,
    buses,
    livePackets,
    routes,
    stops,
    selectedBusId,
    schoolName,
    userPin,
    autoFollow,
    effectiveStale,
    onSelectBus,
  ]);

  const handleFocusBus = () => {
    const map = mapRef.current;
    if (!map) return;
    const bus = selectedBusId ? buses.find((b) => b.id === selectedBusId) : buses[0];
    if (!bus) return;
    const live = livePackets[bus.id];
    const lat = live?.lat ?? bus.lastLat;
    const lng = live?.lng ?? bus.lastLng;
    if (typeof lat === 'number' && typeof lng === 'number') {
      map.setView([lat, lng], 17, { animate: true });
    }
  };

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    setAutoFollow(false);
    const bus = selectedBusId ? buses.find((b) => b.id === selectedBusId) : buses[0];
    const live = bus ? livePackets[bus.id] : undefined;
    if (live?.gpsSource === 'device_gps' && userPin) {
      map.fitBounds(
        L.latLngBounds([
          [live.lat, live.lng],
          [userPin.lat, userPin.lng],
        ]),
        { padding: [54, 54], maxZoom: 17 }
      );
      return;
    }
    if (live?.gpsSource === 'device_gps') {
      map.setView([live.lat, live.lng], 17, { animate: true });
      return;
    }
    const pts: [number, number][] = stops.map((s) => [s.lat, s.lng]);
    if (pts.length > 0) {
      map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 14 });
    }
  };

  const activeSelBus = selectedBusId ? buses.find((b) => b.id === selectedBusId) : buses[0];
  const activeSelLive = activeSelBus ? livePackets[activeSelBus.id] : undefined;
  const activeSourceTag =
    activeSelLive?.gpsSource === 'device_gps' ? 'Real Mobile GPS' : 'Waiting for Live GPS';

  return (
    <div className="relative bg-white border border-slate-200 rounded-xl overflow-hidden">
      {(providerError || tileErrorCount >= 4) && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              {providerError
                ? `${providerError}${fallbackActive ? ' Showing OpenStreetMap fallback automatically.' : ''}`
                : 'Some map tiles failed to load. Check your tile URL or self-hosted server in Map Settings.'}
            </span>
          </div>
          {desiredProvider === 'google' && !fallbackActive && (
            <button
              type="button"
              onClick={() => setFallbackActive(true)}
              className="px-2 py-1 text-xs font-semibold bg-white border border-amber-300 rounded cursor-pointer whitespace-nowrap shrink-0"
            >
              Use OpenStreetMap
            </button>
          )}
        </div>
      )}

      {effectiveProvider === 'google' ? (
        <GoogleMapsAdapter
          buses={buses}
          livePackets={livePackets}
          routes={routes}
          stops={stops}
          selectedBusId={selectedBusId}
          highlightStopId={highlightStopId}
          schoolName={schoolName}
          staleThresholdSec={effectiveStale}
          heightClass={heightClass}
          onProviderError={handleGoogleError}
        />
      ) : (
        <div ref={containerRef} className={`w-full ${heightClass}`} />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-white border-t border-slate-200 text-xs text-slate-600">
        <div className="flex flex-wrap items-center gap-2">
          <SchoolBusMapMarker
            busNumber="BUS"
            freshness="live"
            gpsSource={activeSelLive?.gpsSource}
            size="sm"
            showLabel={false}
          />
          <span className="font-medium text-slate-800">
            {effectiveProvider === 'google'
              ? `Google Maps · ${effectiveRouting.toUpperCase()} Routing`
              : routeSourceLabel}
          </span>
          <span aria-hidden="true">·</span>
          <span
            className={`font-semibold ${
              activeSelLive?.gpsSource === 'device_gps' ? 'text-emerald-700' : 'text-slate-500'
            }`}
          >
            {activeSourceTag}
          </span>
          {fallbackActive && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-700 font-medium">Fallback active</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1 text-[11px] text-slate-600">
            <span className="inline-block w-3 h-0.5 bg-slate-800 rounded" />
            Planned Route
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
            <span className="inline-block w-3 h-0.5 bg-emerald-600 rounded" />
            Actual GPS
          </span>
        </div>
        {effectiveProvider === 'osm' && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setAutoFollow((v) => !v);
                handleFocusBus();
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                autoFollow
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Crosshair className="w-3 h-3" />
              {autoFollow ? 'Following Bus' : 'Follow Bus'}
            </button>
            <button
              type="button"
              onClick={handleRecenter}
              className="px-2.5 py-1 text-xs font-medium text-slate-800 border border-slate-200 rounded-md hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Fit View
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
