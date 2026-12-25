import type { Bus, LiveGpsPacket, MapProviderId, Route, RoutingProviderId, Stop } from '../../types/models.ts';

export interface UnifiedMapConfig {
  activeProvider: MapProviderId;
  defaultProvider: MapProviderId;
  routingProvider: RoutingProviderId;
  osmTileUrl: string;
  osmAttribution: string;
  osrmBaseUrl: string;
  autoFallbackToOsm: boolean;
  staleThresholdSec: number;
}

export interface UserPinMarker {
  lat: number;
  lng: number;
  label: string;
}

export interface UnifiedMapProps {
  buses: Bus[];
  livePackets: Record<string, LiveGpsPacket>;
  routes: Route[];
  stops: Stop[];
  selectedBusId?: string | null;
  highlightStopId?: string | null;
  schoolName?: string;
  userPin?: UserPinMarker | null;
  followSelectedBus?: boolean;
  config?: Partial<UnifiedMapConfig>;
  osmTileUrl?: string;
  osmAttribution?: string;
  osrmBaseUrl?: string;
  activeProvider?: MapProviderId;
  routingProvider?: RoutingProviderId;
  autoFallbackToOsm?: boolean;
  staleThresholdSec?: number;
  heightClass?: string;
  onSelectBus?: (busId: string) => void;
}
