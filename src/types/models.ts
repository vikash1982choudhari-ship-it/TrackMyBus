import type { Timestamp } from 'firebase/firestore';

export type UserRole =
  | 'super_admin'
  | 'school_owner'
  | 'principal'
  | 'admin'
  | 'teacher'
  | 'driver'
  | 'conductor'
  | 'school_staff'
  | 'parent';

export type TripStatus = 'scheduled' | 'in_progress' | 'delayed' | 'breakdown' | 'completed';

export type AttendanceStage =
  | 'morning_boarding'
  | 'school_arrival'
  | 'afternoon_boarding'
  | 'student_drop';

export type AttendanceStatus = 'confirmed' | 'warning_wrong_stop' | 'missing' | 'corrected';

export type ScanSource = 'qr_camera' | 'manual_token' | 'offline_sync' | 'admin_correction';

export type AlertType = 'sos' | 'breakdown' | 'delay' | 'missing_student' | 'qr_issue';

export type AlertSeverity = 'critical' | 'high' | 'medium';

export type AlertStatus = 'open' | 'acknowledged' | 'resolved';

export type NotificationType =
  | 'approaching_2km'
  | 'approaching_1km'
  | 'approaching_500m'
  | 'arrived_stop'
  | 'morning_boarding'
  | 'school_arrival'
  | 'afternoon_boarding'
  | 'student_drop'
  | 'bus_changed'
  | 'delay'
  | 'breakdown'
  | 'emergency_sos'
  | 'missing_student'
  | 'qr_issue'
  | 'admin_broadcast';

export interface School {
  id: string;
  schoolId: string;
  name: string;
  code: string;
  city: string;
  state: string;
  phone?: string;
  email?: string;
  campusLat: number;
  campusLng: number;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Parent {
  id: string;
  schoolId: string;
  uid?: string;
  fullName: string;
  phone: string;
  email?: string;
  address?: string;
  preferredLanguage?: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Student {
  id: string;
  schoolId: string;
  admissionNo: string;
  fullName: string;
  grade: string;
  section: string;
  rollNo?: string;
  bloodGroup?: string;
  parentId: string;
  parentName?: string;
  parentPhone?: string;
  parentUids?: string[];
  busId: string;
  routeId: string;
  pickupStopId: string;
  dropStopId: string;
  qrTokenId?: string;
  status: 'active' | 'inactive' | 'on_leave';
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Driver {
  id: string;
  schoolId: string;
  uid?: string;
  fullName: string;
  phone: string;
  licenseNo: string;
  licenseExpiry?: string;
  assignedBusId?: string;
  status: 'active' | 'off_duty' | 'suspended';
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Conductor {
  id: string;
  schoolId: string;
  uid?: string;
  fullName: string;
  phone: string;
  badgeNo?: string;
  assignedBusId?: string;
  status: 'active' | 'off_duty' | 'suspended';
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface SchoolStaff {
  id: string;
  schoolId: string;
  uid?: string;
  fullName: string;
  phone?: string;
  designation: string;
  gateName: string;
  status: 'active' | 'inactive';
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Bus {
  id: string;
  schoolId: string;
  busNumber: string;
  registrationNo: string;
  capacity: number;
  model?: string;
  routeId?: string;
  driverId?: string;
  conductorId?: string;
  status: 'active' | 'in_trip' | 'maintenance' | 'idle';
  lastLat?: number;
  lastLng?: number;
  lastSpeedKmh?: number;
  lastHeading?: number;
  lastGpsAt?: Timestamp | string | null;
  activeTripId?: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Stop {
  id: string;
  schoolId: string;
  code: string;
  name: string;
  landmark?: string;
  lat: number;
  lng: number;
  scheduledMorningTime?: string;
  scheduledAfternoonTime?: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Route {
  id: string;
  schoolId: string;
  code: string;
  name: string;
  shift: 'morning' | 'afternoon' | 'both';
  distanceKm?: number;
  estimatedMinutes?: number;
  stopIds: string[];
  status: 'active' | 'inactive';
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface QrToken {
  id: string;
  schoolId: string;
  tokenCode: string;
  studentId: string;
  busId: string;
  status: 'active' | 'revoked';
  issuedByUid: string;
  revokeReason?: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface Trip {
  id: string;
  schoolId: string;
  busId: string;
  routeId: string;
  driverId: string;
  conductorId: string;
  shift: 'morning' | 'afternoon';
  tripDate: string;
  scheduledStart?: string;
  scheduledEnd?: string;
  status: TripStatus;
  currentLat?: number;
  currentLng?: number;
  lastSpeedKmh?: number;
  lastHeading?: number;
  currentStopIndex?: number;
  notifiedKeys?: string[];
  delayMinutes?: number;
  delayReason?: string;
  lastGpsAt?: Timestamp | string | null;
  startedAt?: Timestamp | string | null;
  endedAt?: Timestamp | string | null;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface AttendanceEvent {
  id: string;
  schoolId: string;
  tripId: string;
  studentId: string;
  studentName?: string;
  busId: string;
  stopId: string;
  expectedStopId?: string;
  parentUids?: string[];
  stage: AttendanceStage;
  status: AttendanceStatus;
  scanSource: ScanSource;
  qrTokenId?: string;
  scannedByUid: string;
  scannedByRole: string;
  scannedByName?: string;
  note?: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface AppNotification {
  id: string;
  schoolId: string;
  type: NotificationType;
  title: string;
  message: string;
  parentUids?: string[];
  audience: 'parent' | 'all_parents' | 'staff' | 'admin';
  studentId?: string;
  busId?: string;
  tripId?: string;
  readByUids?: string[];
  createdAt?: Timestamp | string | null;
}

export interface EmergencyAlert {
  id: string;
  schoolId: string;
  type: AlertType;
  severity: AlertSeverity;
  busId?: string;
  tripId?: string;
  studentId?: string;
  reportedByUid: string;
  reportedByName?: string;
  reportedByRole: string;
  message: string;
  lat?: number;
  lng?: number;
  status: AlertStatus;
  resolutionNote?: string;
  createdAt?: Timestamp | string | null;
  updatedAt?: Timestamp | string | null;
}

export interface StudentAssignment {
  id: string;
  schoolId: string;
  studentId: string;
  studentName?: string;
  previousBusId?: string;
  newBusId: string;
  previousRouteId?: string;
  newRouteId: string;
  previousPickupStopId?: string;
  newPickupStopId?: string;
  previousDropStopId?: string;
  newDropStopId?: string;
  effectiveMode: 'immediate' | 'next_trip';
  reason?: string;
  changedByUid: string;
  createdAt?: Timestamp | string | null;
}

export interface AuditLog {
  id: string;
  schoolId: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  createdAt?: Timestamp | string | null;
}

export type MapProviderId = 'osm' | 'google';
export type RoutingProviderId = 'osrm' | 'google' | 'direct';

export interface AppSetting {
  id: string;
  activeProvider?: MapProviderId;
  defaultProvider?: MapProviderId;
  routingProvider?: RoutingProviderId;
  osmTileUrl: string;
  osmAttribution?: string;
  osrmBaseUrl: string;
  selfHostedTileMode?: boolean;
  selfHostedOsrmMode?: boolean;
  autoFallbackToOsm?: boolean;
  googleDailyLimit?: number;
  googleMonthlyLimit?: number;
  googleAlertThresholdPct?: number;
  gpsIntervalSec: number;
  staleThresholdSec: number;
  updatedByUid?: string;
  updatedAt?: Timestamp | string | null;
}

export interface MapUsageSummary {
  osmLoadsDay: number;
  osmLoadsMonth: number;
  osrmRoutesDay: number;
  osrmRoutesMonth: number;
  googleLoadsDay: number;
  googleLoadsMonth: number;
  googleRoutesDay: number;
  googleRoutesMonth: number;
  googleDailyTotal: number;
  googleMonthlyTotal: number;
  dailyLimit: number;
  monthlyLimit: number;
  alertThresholdPct: number;
  dailyPct: number;
  monthlyPct: number;
  dailyLimitReached: boolean;
  monthlyLimitReached: boolean;
  billingAlertTriggered: boolean;
  estimatedMonthlyUsd: number;
  lastUpdated: string;
}

export interface MapBackendConfig {
  defaultProvider: MapProviderId;
  defaultOsmTileUrl: string;
  defaultOsmAttribution: string;
  defaultOsrmBaseUrl: string;
  googleMapsKeyConfigured: boolean;
  googleMapsEnvVar: string;
  allowlistedTileHosts: string[];
  allowlistedOsrmHosts: string[];
  usage: MapUsageSummary;
}

export interface MapProviderCheckResult {
  ok: boolean;
  status: string;
  latencyMs: number;
  message: string;
}

export interface MapConnectionTestResponse {
  provider: MapProviderId;
  routingProvider: RoutingProviderId;
  displayCheck: MapProviderCheckResult;
  routingCheck: MapProviderCheckResult;
  testedAt: string;
}

export type GpsSourceType = 'device_gps';
export type DriverGpsState =
  | 'idle'
  | 'requesting'
  | 'active'
  | 'background'
  | 'offline'
  | 'permission_denied'
  | 'gps_off'
  | 'stopped';

export interface GpsTrailPoint {
  lat: number;
  lng: number;
  accuracyMeters: number | null;
  speedKmh: number;
  heading: number;
  recordedAt: string;
  gpsSource: GpsSourceType;
}

export interface LiveGpsPacket {
  schoolId?: string;
  busId: string;
  tripId: string;
  routeId?: string;
  lat: number;
  lng: number;
  accuracyMeters?: number | null;
  speedKmh: number;
  heading: number;
  status: string;
  gpsSource?: GpsSourceType;
  driverState?: DriverGpsState;
  deviceLabel?: string;
  recordedAt?: string;
  serverReceivedAt?: string;
  updatedAt: string;
  trail?: GpsTrailPoint[];
}

export interface OfflineAttendanceQueueItem {
  id: string;
  idempotencyKey?: string;
  tokenCode: string;
  stage: AttendanceStage;
  stopId: string;
  tripId: string;
  busId: string;
  queuedAt: string;
  note?: string;
}

export type EarlyLeaveStatus = 'pending' | 'approved' | 'handed_over' | 'rejected';

export interface EarlyLeaveRequest {
  id: string;
  schoolId: string;
  studentId: string;
  studentName: string;
  grade?: string;
  section?: string;
  busId?: string;
  parentUserId?: string;
  guardianName: string;
  guardianRelation: string;
  guardianPhone: string;
  idVerified: boolean;
  idVerificationNote?: string;
  pickupTime: string;
  reason: string;
  leaveDate: string;
  status: EarlyLeaveStatus;
  requestedByUserId: string;
  requestedByRole: string;
  requestedByName: string;
  reviewedByUserId?: string;
  reviewedByRole?: string;
  reviewedByName?: string;
  reviewNote?: string;
  busRosterUpdated?: boolean;
  parentNotified?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type StopChangeStatus = 'pending' | 'approved' | 'rejected';

export interface StopChangeRequest {
  id: string;
  schoolId: string;
  studentId: string;
  studentName: string;
  parentUserId: string;
  parentName: string;
  currentPickupStopId: string;
  currentDropStopId: string;
  requestedPickupStopId: string;
  requestedPickupStopName: string;
  requestedDropStopId: string;
  requestedDropStopName: string;
  reason: string;
  status: StopChangeStatus;
  reviewedByUserId?: string;
  reviewedByRole?: string;
  reviewedByName?: string;
  reviewNote?: string;
  effectiveAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PushDispatchSummary {
  id: string;
  schoolId: string;
  category: 'boarding' | 'drop' | 'approaching' | 'delay' | 'sos' | 'early_leave' | 'stop_change';
  title: string;
  body: string;
  targetUserIds: string[];
  deviceCount: number;
  deliveryStatus: 'sent' | 'partial' | 'credentials_missing' | 'no_devices' | 'failed';
  createdAt: string;
}

export interface ConductorDelegation {
  id: string;
  schoolId: string;
  driverUserId: string;
  driverName: string;
  busId: string;
  tripId?: string;
  reason: string;
  validUntil: string;
  status: 'active' | 'revoked' | 'expired';
  grantedByUserId: string;
  grantedByRole: string;
  grantedByName: string;
  revokedByUserId?: string;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}
