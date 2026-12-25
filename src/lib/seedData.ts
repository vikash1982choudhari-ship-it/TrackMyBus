import {
  doc,
  getDoc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase.ts';

export const DEFAULT_SCHOOL_ID = 'school_delhi_public_01';

/** Generate an opaque, PII-free QR token string */
export function generateOpaqueQrToken(studentId: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const suffix = studentId.slice(-4).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  return `SRQ-${suffix}-${rand}`;
}

export function todayIsoDate(): string {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

/**
 * Explicitly triggered one-time setup seed for an Indian school corridor in South Delhi.
 * Guarded by /meta/seed_status sentinel so it never runs automatically or duplicates data.
 */
export async function seedSampleSchoolData(adminUid: string, adminEmail: string, adminName: string): Promise<{ seeded: boolean; message: string }> {
  const sentinelRef = doc(db, 'meta', 'seed_status');
  try {
    const snap = await getDoc(sentinelRef);
    if (snap.exists() && snap.data()?.seeded === true) {
      return { seeded: false, message: 'Sample school transport data is already initialized.' };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'meta/seed_status');
  }

  const batch = writeBatch(db);
  const ts = serverTimestamp();
  const today = todayIsoDate();

  // School
  batch.set(doc(db, 'schools', DEFAULT_SCHOOL_ID), {
    schoolId: DEFAULT_SCHOOL_ID,
    name: 'Vidyashram Public School, South Delhi',
    code: 'VPS-DL-01',
    city: 'New Delhi',
    state: 'Delhi',
    phone: '+91 11 2685 4100',
    email: 'transport@vidyashramdelhi.edu.in',
    campusLat: 28.5494,
    campusLng: 77.2001,
    createdAt: ts,
    updatedAt: ts,
  });

  // Admin doc
  batch.set(doc(db, 'admins', adminUid), {
    uid: adminUid,
    email: adminEmail,
    fullName: adminName,
    schoolId: DEFAULT_SCHOOL_ID,
    createdAt: ts,
  });

  // User profile
  batch.set(doc(db, 'users', adminUid), {
    uid: adminUid,
    displayName: adminName,
    role: 'admin',
    schoolId: DEFAULT_SCHOOL_ID,
    createdAt: ts,
    updatedAt: ts,
  });

  // Settings
  batch.set(doc(db, 'settings', 'map_config'), {
    osmTileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    osmAttribution: '© OpenStreetMap contributors',
    osrmBaseUrl: 'https://router.project-osrm.org',
    gpsIntervalSec: 8,
    staleThresholdSec: 45,
    updatedByUid: adminUid,
    updatedAt: ts,
  });

  // Real South Delhi bus stops (OpenStreetMap accurate coordinates)
  const stops = [
    { id: 'stop_saket', code: 'SKT-01', name: 'Saket Select City Gate', landmark: 'Near District Centre', lat: 28.5286, lng: 77.2189, scheduledMorningTime: '06:55', scheduledAfternoonTime: '14:40' },
    { id: 'stop_malviya', code: 'MLV-02', name: 'Malviya Nagar Metro', landmark: 'Gate 3 Exit', lat: 28.5281, lng: 77.2057, scheduledMorningTime: '07:05', scheduledAfternoonTime: '14:30' },
    { id: 'stop_panchsheel', code: 'PNC-03', name: 'Panchsheel Enclave Club', landmark: 'Outer Ring Road', lat: 28.5401, lng: 77.2121, scheduledMorningTime: '07:14', scheduledAfternoonTime: '14:20' },
    { id: 'stop_hauzkhas', code: 'HZK-04', name: 'Hauz Khas Enclave', landmark: 'Aurobindo Marg Crossing', lat: 28.5494, lng: 77.2001, scheduledMorningTime: '07:22', scheduledAfternoonTime: '14:12' },
    { id: 'stop_greenpark', code: 'GPK-05', name: 'Green Park Main Market', landmark: 'Near Metro Gate 2', lat: 28.5597, lng: 77.2066, scheduledMorningTime: '07:28', scheduledAfternoonTime: '14:04' },
    { id: 'stop_vasantvihar', code: 'VSV-06', name: 'Vasant Vihar Poorvi Marg', landmark: 'Priya Complex Signal', lat: 28.5579, lng: 77.1592, scheduledMorningTime: '07:02', scheduledAfternoonTime: '14:35' },
    { id: 'stop_munirka', code: 'MNK-07', name: 'Munirka DDA Flats', landmark: 'Baba Gangnath Marg', lat: 28.5561, lng: 77.1745, scheduledMorningTime: '07:12', scheduledAfternoonTime: '14:24' },
    { id: 'stop_campus', code: 'CMP-00', name: 'Vidyashram Main Campus Gate', landmark: 'Gate A Arrival Bay', lat: 28.5494, lng: 77.2001, scheduledMorningTime: '07:40', scheduledAfternoonTime: '13:55' },
  ];
  for (const s of stops) {
    batch.set(doc(db, 'stops', s.id), { schoolId: DEFAULT_SCHOOL_ID, ...s, createdAt: ts, updatedAt: ts });
  }

  // Routes
  batch.set(doc(db, 'routes', 'route_south_a'), {
    schoolId: DEFAULT_SCHOOL_ID,
    code: 'R-01',
    name: 'Saket — Malviya Nagar — Campus',
    shift: 'both',
    distanceKm: 8.4,
    estimatedMinutes: 38,
    stopIds: ['stop_saket', 'stop_malviya', 'stop_panchsheel', 'stop_greenpark', 'stop_campus'],
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  });

  batch.set(doc(db, 'routes', 'route_west_b'), {
    schoolId: DEFAULT_SCHOOL_ID,
    code: 'R-02',
    name: 'Vasant Vihar — Munirka — Campus',
    shift: 'both',
    distanceKm: 6.9,
    estimatedMinutes: 32,
    stopIds: ['stop_vasantvihar', 'stop_munirka', 'stop_hauzkhas', 'stop_campus'],
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  });

  // Drivers
  batch.set(doc(db, 'drivers', 'drv_rajesh'), {
    schoolId: DEFAULT_SCHOOL_ID,
    fullName: 'Rajesh Kumar Yadav',
    phone: '+91 98112 44019',
    licenseNo: 'DL03-2016009812',
    licenseExpiry: '2029-08-30',
    assignedBusId: 'bus_01',
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  });
  batch.set(doc(db, 'drivers', 'drv_mahesh'), {
    schoolId: DEFAULT_SCHOOL_ID,
    fullName: 'Mahesh Singh Negi',
    phone: '+91 98710 62314',
    licenseNo: 'DL09-2018004511',
    licenseExpiry: '2028-11-15',
    assignedBusId: 'bus_02',
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  });

  // Conductors
  batch.set(doc(db, 'conductors', 'cnd_suresh'), {
    schoolId: DEFAULT_SCHOOL_ID,
    fullName: 'Suresh Tiwari',
    phone: '+91 99104 71288',
    badgeNo: 'CND-104',
    assignedBusId: 'bus_01',
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  });
  batch.set(doc(db, 'conductors', 'cnd_anita'), {
    schoolId: DEFAULT_SCHOOL_ID,
    fullName: 'Anita Sharma',
    phone: '+91 98188 55209',
    badgeNo: 'CND-108',
    assignedBusId: 'bus_02',
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  });

  // School Staff
  batch.set(doc(db, 'school_staff', 'stf_prakash'), {
    schoolId: DEFAULT_SCHOOL_ID,
    fullName: 'Prakash Nair',
    phone: '+91 98100 33921',
    designation: 'Transport Gate Officer',
    gateName: 'Main Gate A',
    status: 'active',
    createdAt: ts,
    updatedAt: ts,
  });

  // Buses
  batch.set(doc(db, 'buses', 'bus_01'), {
    schoolId: DEFAULT_SCHOOL_ID,
    busNumber: 'BUS-01',
    registrationNo: 'DL 1PC 4821',
    capacity: 42,
    model: 'Tata Starbus Ultra 42S',
    routeId: 'route_south_a',
    driverId: 'drv_rajesh',
    conductorId: 'cnd_suresh',
    status: 'active',
    lastLat: 28.5286,
    lastLng: 77.2189,
    lastSpeedKmh: 0,
    lastHeading: 0,
    activeTripId: 'trip_01_am',
    createdAt: ts,
    updatedAt: ts,
  });
  batch.set(doc(db, 'buses', 'bus_02'), {
    schoolId: DEFAULT_SCHOOL_ID,
    busNumber: 'BUS-02',
    registrationNo: 'DL 1PC 5109',
    capacity: 36,
    model: 'Ashok Leyland Sunshine 36S',
    routeId: 'route_west_b',
    driverId: 'drv_mahesh',
    conductorId: 'cnd_anita',
    status: 'active',
    lastLat: 28.5579,
    lastLng: 77.1592,
    lastSpeedKmh: 0,
    lastHeading: 0,
    activeTripId: 'trip_02_am',
    createdAt: ts,
    updatedAt: ts,
  });

  // Parents (link adminUid on first parent so admin can preview multi-child Parent App cleanly)
  batch.set(doc(db, 'parents', 'par_verma'), {
    schoolId: DEFAULT_SCHOOL_ID,
    uid: adminUid,
    fullName: 'Vikram Verma',
    phone: '+91 98111 22334',
    email: adminEmail,
    address: 'Block C-42, Saket, New Delhi',
    preferredLanguage: 'en',
    createdAt: ts,
    updatedAt: ts,
  });
  batch.set(doc(db, 'parents', 'par_iyer'), {
    schoolId: DEFAULT_SCHOOL_ID,
    fullName: 'Meenakshi Iyer',
    phone: '+91 98204 88102',
    email: 'meenakshi.iyer@example.in',
    address: 'B-18, Vasant Vihar, New Delhi',
    preferredLanguage: 'en',
    createdAt: ts,
    updatedAt: ts,
  });

  // Students (multi-child parent example: Aarav & Diya Verma on different grades/stops or same bus)
  const sampleStudents = [
    {
      id: 'stu_aarav',
      admissionNo: 'VPS-2026-101',
      fullName: 'Aarav Verma',
      grade: 'Grade 6',
      section: 'A',
      rollNo: '04',
      bloodGroup: 'B+',
      parentId: 'par_verma',
      parentName: 'Vikram Verma',
      parentPhone: '+91 98111 22334',
      parentUids: [adminUid],
      busId: 'bus_01',
      routeId: 'route_south_a',
      pickupStopId: 'stop_saket',
      dropStopId: 'stop_saket',
    },
    {
      id: 'stu_diya',
      admissionNo: 'VPS-2026-102',
      fullName: 'Diya Verma',
      grade: 'Grade 2',
      section: 'B',
      rollNo: '11',
      bloodGroup: 'B+',
      parentId: 'par_verma',
      parentName: 'Vikram Verma',
      parentPhone: '+91 98111 22334',
      parentUids: [adminUid],
      busId: 'bus_01',
      routeId: 'route_south_a',
      pickupStopId: 'stop_malviya',
      dropStopId: 'stop_malviya',
    },
    {
      id: 'stu_rohan',
      admissionNo: 'VPS-2026-103',
      fullName: 'Rohan Iyer',
      grade: 'Grade 8',
      section: 'C',
      rollNo: '19',
      bloodGroup: 'O+',
      parentId: 'par_iyer',
      parentName: 'Meenakshi Iyer',
      parentPhone: '+91 98204 88102',
      parentUids: [],
      busId: 'bus_02',
      routeId: 'route_west_b',
      pickupStopId: 'stop_vasantvihar',
      dropStopId: 'stop_vasantvihar',
    },
    {
      id: 'stu_kavya',
      admissionNo: 'VPS-2026-104',
      fullName: 'Kavya Nair',
      grade: 'Grade 4',
      section: 'A',
      rollNo: '08',
      bloodGroup: 'A+',
      parentId: 'par_iyer',
      parentName: 'Meenakshi Iyer',
      parentPhone: '+91 98204 88102',
      parentUids: [],
      busId: 'bus_01',
      routeId: 'route_south_a',
      pickupStopId: 'stop_panchsheel',
      dropStopId: 'stop_panchsheel',
    },
    {
      id: 'stu_kabir',
      admissionNo: 'VPS-2026-105',
      fullName: 'Kabir Malhotra',
      grade: 'Grade 7',
      section: 'B',
      rollNo: '15',
      bloodGroup: 'AB+',
      parentId: 'par_iyer',
      parentName: 'Meenakshi Iyer',
      parentPhone: '+91 98204 88102',
      parentUids: [],
      busId: 'bus_02',
      routeId: 'route_west_b',
      pickupStopId: 'stop_munirka',
      dropStopId: 'stop_munirka',
    },
  ];

  for (const stu of sampleStudents) {
    const tokenId = `qr_${stu.id}`;
    const tokenCode = generateOpaqueQrToken(stu.id);
    batch.set(doc(db, 'students', stu.id), {
      schoolId: DEFAULT_SCHOOL_ID,
      ...stu,
      qrTokenId: tokenId,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    });
    // Zero-PII QR Token
    batch.set(doc(db, 'qr_tokens', tokenId), {
      schoolId: DEFAULT_SCHOOL_ID,
      tokenCode,
      studentId: stu.id,
      busId: stu.busId,
      status: 'active',
      issuedByUid: adminUid,
      createdAt: ts,
      updatedAt: ts,
    });
  }

  // Scheduled Trips for Today
  batch.set(doc(db, 'trips', 'trip_01_am'), {
    schoolId: DEFAULT_SCHOOL_ID,
    busId: 'bus_01',
    routeId: 'route_south_a',
    driverId: 'drv_rajesh',
    conductorId: 'cnd_suresh',
    shift: 'morning',
    tripDate: today,
    scheduledStart: '06:50',
    scheduledEnd: '07:45',
    status: 'scheduled',
    currentLat: 28.5286,
    currentLng: 77.2189,
    lastSpeedKmh: 0,
    lastHeading: 0,
    currentStopIndex: 0,
    notifiedKeys: [],
    createdAt: ts,
    updatedAt: ts,
  });

  batch.set(doc(db, 'trips', 'trip_02_am'), {
    schoolId: DEFAULT_SCHOOL_ID,
    busId: 'bus_02',
    routeId: 'route_west_b',
    driverId: 'drv_mahesh',
    conductorId: 'cnd_anita',
    shift: 'morning',
    tripDate: today,
    scheduledStart: '06:55',
    scheduledEnd: '07:40',
    status: 'scheduled',
    currentLat: 28.5579,
    currentLng: 77.1592,
    lastSpeedKmh: 0,
    lastHeading: 0,
    currentStopIndex: 0,
    notifiedKeys: [],
    createdAt: ts,
    updatedAt: ts,
  });

  // Audit Log
  batch.set(doc(db, 'audit_logs', `log_init_${Date.now()}`), {
    schoolId: DEFAULT_SCHOOL_ID,
    actorUid: adminUid,
    actorEmail: adminEmail,
    actorRole: 'admin',
    action: 'workspace_initialized',
    entityType: 'school',
    entityId: DEFAULT_SCHOOL_ID,
    summary: 'Initialized South Delhi school corridor with 2 routes, 8 stops, 2 buses, and 5 students with opaque QR tokens.',
    createdAt: ts,
  });

  // Sentinel preventing repeated seeds
  batch.set(sentinelRef, {
    seeded: true,
    seededByUid: adminUid,
    createdAt: ts,
  });

  try {
    await batch.commit();
    return { seeded: true, message: 'Sample Indian school transport records initialized successfully.' };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'batch_seed');
  }
}
