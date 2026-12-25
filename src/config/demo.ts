import type { AppAuthRole, AuthUser } from '../lib/authClient.ts';

/**
 * TEMPORARY DEMO MODE SWITCH
 * ------------------------------------------------------------------
 * Set VITE_DEMO_MODE="false" (in .env or build environment) OR change
 * the default below to `false` to immediately restore full login,
 * password hashing, reset codes, hidden Super Admin route, and
 * server/Firestore authorization checks.
 *
 * All authentication modules (SignInScreen, ChangePasswordModal,
 * server/auth.ts, server/tenant.ts, firestore.rules) remain intact
 * and are NOT deleted.
 */
const envDemoFlag = import.meta.env.VITE_DEMO_MODE as string | undefined;
export const DEMO_MODE = envDemoFlag !== undefined ? envDemoFlag !== 'false' : true;

export const DEMO_STORAGE_KEY = 'tmb_demo_state_v1';
export const DEMO_SUPER_STORAGE_KEY = 'tmb_demo_platform_v1';

export interface DemoRoleDescriptor {
  role: AppAuthRole;
  label: string;
  shortTag: string;
  description: string;
  accountName: string;
  userId: string;
  accentBg: string;
  accentText: string;
  accentBorder: string;
}

export const DEMO_SCHOOL_ID = 'demo_sch_vda_01';
export const DEMO_SCHOOL_CODE = 'VDA-DEMO';
export const DEMO_SCHOOL_NAME = 'Vidyashram Demo Academy';

export const DEMO_ROLES: DemoRoleDescriptor[] = [
  {
    role: 'super_admin',
    label: 'Super Admin',
    shortTag: 'Platform Owner',
    description: 'Manage multiple demo schools, Principal accounts, subscriptions, global maps & audit logs.',
    accountName: 'Demo Platform Owner',
    userId: 'demo.superadmin',
    accentBg: 'bg-indigo-50',
    accentText: 'text-indigo-700',
    accentBorder: 'border-indigo-200',
  },
  {
    role: 'principal',
    label: 'Principal',
    shortTag: 'School Head',
    description: 'Full control of Vidyashram Demo Academy — fleet, students, staff, reports & alerts.',
    accountName: 'Dr. Meera Kulkarni [DEMO]',
    userId: 'demo.principal',
    accentBg: 'bg-blue-50',
    accentText: 'text-[#1D4ED8]',
    accentBorder: 'border-blue-200',
  },
  {
    role: 'admin',
    label: 'School Admin',
    shortTag: 'Transport Desk',
    description: 'Manage demo buses, routes, stops, QR passes, user accounts, attendance & broadcasts.',
    accountName: 'Transport Admin [DEMO]',
    userId: 'demo.admin',
    accentBg: 'bg-sky-50',
    accentText: 'text-sky-700',
    accentBorder: 'border-sky-200',
  },
  {
    role: 'teacher',
    label: 'Teacher',
    shortTag: 'Class Monitor',
    description: 'View live school buses on map with yellow bus markers and check student morning arrival status.',
    accountName: 'Ms. Priya Nair [DEMO]',
    userId: 'demo.teacher',
    accentBg: 'bg-violet-50',
    accentText: 'text-violet-700',
    accentBorder: 'border-violet-200',
  },
  {
    role: 'driver',
    label: 'Driver',
    shortTag: 'Bus DEMO-01',
    description: 'Start/end trips, run simulated GPS along stops, report delay/breakdown & trigger SOS.',
    accountName: 'Ramesh Yadav [DEMO]',
    userId: 'demo.driver',
    accentBg: 'bg-amber-50',
    accentText: 'text-amber-700',
    accentBorder: 'border-amber-200',
  },
  {
    role: 'conductor',
    label: 'Conductor',
    shortTag: 'QR Boarding',
    description: 'Scan demo student QR codes for boarding/drop, test invalid/wrong-bus alerts & offline sync.',
    accountName: 'Suresh Kumar [DEMO]',
    userId: 'demo.conductor',
    accentBg: 'bg-emerald-50',
    accentText: 'text-emerald-700',
    accentBorder: 'border-emerald-200',
  },
  {
    role: 'parent',
    label: 'Parent',
    shortTag: '2 Demo Children',
    description: 'Track demo child’s bus live on map, view ETA, boarding attendance & safety notifications.',
    accountName: 'Anita Sharma [DEMO]',
    userId: 'demo.parent',
    accentBg: 'bg-yellow-50',
    accentText: 'text-yellow-800',
    accentBorder: 'border-yellow-200',
  },
  {
    role: 'school_staff',
    label: 'School Staff',
    shortTag: 'Gate Arrival',
    description: 'Verify student QR passes at Campus Gate A arrival bay and monitor arrival alerts.',
    accountName: 'Gate Coordinator [DEMO]',
    userId: 'demo.staff',
    accentBg: 'bg-teal-50',
    accentText: 'text-teal-700',
    accentBorder: 'border-teal-200',
  },
];

export function buildDemoAuthUser(role: AppAuthRole): AuthUser {
  const meta = DEMO_ROLES.find((r) => r.role === role) || DEMO_ROLES[2];
  const now = new Date().toISOString();
  return {
    userId: meta.userId,
    displayName: meta.accountName,
    role,
    schoolId: role === 'super_admin' ? 'platform' : DEMO_SCHOOL_ID,
    schoolName: role === 'super_admin' ? 'TrackMyBus Platform' : DEMO_SCHOOL_NAME,
    schoolCode: role === 'super_admin' ? 'PLATFORM' : DEMO_SCHOOL_CODE,
    status: 'active',
    linkedEntityId:
      role === 'parent'
        ? 'demo_par_1'
        : role === 'driver'
        ? 'demo_drv_1'
        : role === 'conductor'
        ? 'demo_cnd_1'
        : role === 'school_staff' || role === 'teacher'
        ? 'demo_stf_1'
        : undefined,
    email: `${meta.userId}@demo.invalid`,
    phone: '+91 90000 00000',
    mustChangePassword: false,
    hasActiveResetCode: false,
    lastLoginAt: now,
    createdAt: now,
    updatedAt: now,
  };
}
