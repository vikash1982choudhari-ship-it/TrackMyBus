import { apiUrl } from '../config/runtime.ts';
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
