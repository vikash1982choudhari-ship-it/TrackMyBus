import { apiUrl, getApiCredentialsMode } from '../config/runtime.ts';
import { getAccessToken } from './authClient.ts';
import type { Stop } from '../types/models.ts';

export const DEFAULT_OSM_TILE_URL =
  import.meta.env.VITE_OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
export const DEFAULT_OSM_ATTRIBUTION =
  import.meta.env.VITE_OSM_ATTRIBUTION || '© OpenStreetMap contributors';
export const DEFAULT_OSRM_BASE_URL =
  import.meta.env.VITE_OSRM_BASE_URL || 'https://router.project-osrm.org';

/** Haversine distance in meters between two WGS84 coordinates */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/** Bearing in degrees from point 1 to point 2 */
export function bearingDegrees(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  return Math.round((toDeg(Math.atan2(y, x)) + 360) % 360);
}

/** Format distance cleanly in metres or kilometres */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `${meters} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

/** Compute ETA in minutes assuming city school bus average speed (min 15 km/h floor) */
export function estimateEtaMinutes(meters: number, speedKmh?: number): number {
  if (meters <= 80) return 0;
  const effectiveSpeed = speedKmh && speedKmh >= 12 ? Math.min(speedKmh, 50) : 22;
  const hours = meters / 1000 / effectiveSpeed;
  return Math.max(1, Math.round(hours * 60));
}

export type GpsFreshness = 'live' | 'stale' | 'offline';

export function getTimestampMs(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'object' && value !== null) {
    const ts = value as { toMillis?: () => number; seconds?: number };
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  }
  return null;
}

export function getGpsFreshness(lastGpsAt: unknown, staleThresholdSec = 45): GpsFreshness {
  const ms = getTimestampMs(lastGpsAt);
  if (!ms) return 'offline';
  const ageSec = (Date.now() - ms) / 1000;
  if (ageSec <= staleThresholdSec) return 'live';
  if (ageSec <= 300) return 'stale';
  return 'offline';
}

export function formatRelativeTime(value: unknown): string {
  const ms = getTimestampMs(value);
  if (!ms) return 'No GPS yet';
  const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  return `${diffHr}h ago`;
}

export function formatDateTime(value: unknown): string {
  const ms = getTimestampMs(value);
  if (!ms) return '—';
  return new Date(ms).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface ProximityMilestone {
  key: '2km' | '1km' | '500m' | 'arrived';
  thresholdM: number;
  notificationType: 'approaching_2km' | 'approaching_1km' | 'approaching_500m' | 'arrived_stop';
  label: string;
}

export const PROXIMITY_MILESTONES: ProximityMilestone[] = [
  { key: 'arrived', thresholdM: 120, notificationType: 'arrived_stop', label: 'reached the stop' },
  { key: '500m', thresholdM: 500, notificationType: 'approaching_500m', label: '500 m away' },
  { key: '1km', thresholdM: 1000, notificationType: 'approaching_1km', label: '1 km away' },
  { key: '2km', thresholdM: 2000, notificationType: 'approaching_2km', label: '2 km away' },
];

export function matchProximityMilestone(distM: number): ProximityMilestone | null {
  for (const m of PROXIMITY_MILESTONES) {
    if (distM <= m.thresholdM) return m;
  }
  return null;
}

/** Fetch route polyline from server's unified routing proxy (OSRM / Google Directions / direct line fallback) */
export async function fetchOsrmRoute(
  stops: Stop[],
  osrmBaseUrl?: string,
  routingProvider: 'osrm' | 'google' | 'direct' = 'osrm'
): Promise<[number, number][]> {
  if (stops.length < 2 || routingProvider === 'direct') return stops.map((s) => [s.lat, s.lng]);
  const coords = stops.map((s) => `${s.lng},${s.lat}`).join(';');
  try {
    const params = new URLSearchParams({ coords, routingProvider });
    if (osrmBaseUrl) params.set('baseUrl', osrmBaseUrl);
    const res = await fetch(apiUrl(`/api/osrm/route?${params.toString()}`));
    if (!res.ok) throw new Error('Routing unavailable');
    const data = await res.json();
    const geom = data?.routes?.[0]?.geometry?.coordinates;
    if (Array.isArray(geom) && geom.length > 1) {
      return geom.map((pt: [number, number]) => [pt[1], pt[0]]);
    }
  } catch {
    // Graceful fallback to direct stop coordinates
  }
  return stops.map((s) => [s.lat, s.lng]);
}

/** Convert GPS bearing in degrees (0-360) to cardinal compass label */
export function headingToCardinal(deg?: number | null): string {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return '—';
  const normalized = ((deg % 360) + 360) % 360;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(normalized / 45) % 8];
}

/** Shortest distance in meters from point P to segment AB using local equirectangular projection */
export function distanceToSegmentMeters(
  pLat: number,
  pLng: number,
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number
): number {
  const refLatRad = (((aLat + bLat) / 2) * Math.PI) / 180;
  const metersPerDegLat = 111_320;
  const metersPerDegLng = 111_320 * Math.cos(refLatRad);
  const ax = (aLng - pLng) * metersPerDegLng;
  const ay = (aLat - pLat) * metersPerDegLat;
  const bx = (bLng - pLng) * metersPerDegLng;
  const by = (bLat - pLat) * metersPerDegLat;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.round(Math.hypot(ax, ay));
  const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
  return Math.round(Math.hypot(ax + t * dx, ay + t * dy));
}

/** Shortest distance in meters from current GPS position to an ordered list of route stops/points */
export function distanceToRouteMeters(
  lat: number,
  lng: number,
  routePoints: ReadonlyArray<{ lat: number; lng: number }>
): number | null {
  if (routePoints.length === 0) return null;
  if (routePoints.length === 1) {
    return distanceMeters(lat, lng, routePoints[0].lat, routePoints[0].lng);
  }
  let best = Infinity;
  for (let i = 0; i < routePoints.length - 1; i += 1) {
    const d = distanceToSegmentMeters(
      lat,
      lng,
      routePoints[i].lat,
      routePoints[i].lng,
      routePoints[i + 1].lat,
      routePoints[i + 1].lng
    );
    if (d < best) best = d;
  }
  return Number.isFinite(best) ? best : null;
}

export interface GeocodedPlace {
  lat: number;
  lng: number;
  displayName: string;
  type: string;
}

function buildGeoAuthHeaders(): HeadersInit {
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Free policy-compliant forward geocoding via backend Nominatim proxy (rate limited <1 req/s + cached) */
export async function geocodeAddress(query: string, countrycodes = 'in'): Promise<GeocodedPlace[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];
  const params = new URLSearchParams({ q: trimmed, countrycodes });
  const res = await fetch(apiUrl(`/api/maps/geocode?${params.toString()}`), {
    headers: buildGeoAuthHeaders(),
    credentials: getApiCredentialsMode(),
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: GeocodedPlace[] };
  return Array.isArray(data.results) ? data.results : [];
}

/** Free policy-compliant reverse geocoding via backend Nominatim proxy (rate limited <1 req/s + cached) */
export async function reverseGeocodeCoords(lat: number, lng: number): Promise<string | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
  const res = await fetch(apiUrl(`/api/maps/reverse-geocode?${params.toString()}`), {
    headers: buildGeoAuthHeaders(),
    credentials: getApiCredentialsMode(),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { displayName?: string };
  return data.displayName || null;
}
