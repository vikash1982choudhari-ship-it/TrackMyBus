import type { AppAuthRole } from '../../lib/authClient.ts';

export type DashboardPortalView =
  | 'school_owner'
  | 'principal'
  | 'admin'
  | 'teacher'
  | 'driver'
  | 'conductor'
  | 'school_staff'
  | 'parent';

export interface RoleSwitchOption {
  id: DashboardPortalView;
  label: string;
  shortLabel: string;
}

const ROLE_SWITCH_META: Record<DashboardPortalView, RoleSwitchOption> = {
  school_owner: { id: 'school_owner', label: 'School Owner', shortLabel: 'Owner' },
  principal: { id: 'principal', label: 'Principal', shortLabel: 'Principal' },
  admin: { id: 'admin', label: 'Transport Manager', shortLabel: 'Manager' },
  teacher: { id: 'teacher', label: 'Class Teacher', shortLabel: 'Teacher' },
  driver: { id: 'driver', label: 'Driver', shortLabel: 'Driver' },
  conductor: { id: 'conductor', label: 'Conductor', shortLabel: 'Conductor' },
  school_staff: { id: 'school_staff', label: 'Gate Staff', shortLabel: 'Gate Staff' },
  parent: { id: 'parent', label: 'Parent', shortLabel: 'Parent' },
};

/**
 * Returns the list of dashboard views an authenticated role is explicitly
 * authorized to switch between within their OWN school tenant.
 *
 * Security invariants:
 * - Single-role field users (teacher, driver, conductor, school_staff, parent)
 *   receive an empty array and MUST NEVER see a role switcher.
 * - super_admin is isolated to the minimal Platform Owner console.
 * - Lower management roles can never escalate to higher roles.
 */
export function getAuthorizedSwitchViews(role: AppAuthRole | null): RoleSwitchOption[] {
  if (!role) return [];
  switch (role) {
    case 'school_owner':
      return [
        ROLE_SWITCH_META.school_owner,
        ROLE_SWITCH_META.principal,
        ROLE_SWITCH_META.admin,
        ROLE_SWITCH_META.teacher,
        ROLE_SWITCH_META.driver,
        ROLE_SWITCH_META.conductor,
        ROLE_SWITCH_META.school_staff,
        ROLE_SWITCH_META.parent,
      ];
    case 'principal':
      return [
        ROLE_SWITCH_META.principal,
        ROLE_SWITCH_META.admin,
        ROLE_SWITCH_META.teacher,
        ROLE_SWITCH_META.driver,
        ROLE_SWITCH_META.conductor,
        ROLE_SWITCH_META.school_staff,
        ROLE_SWITCH_META.parent,
      ];
    case 'admin':
      return [
        ROLE_SWITCH_META.admin,
        ROLE_SWITCH_META.driver,
        ROLE_SWITCH_META.conductor,
        ROLE_SWITCH_META.school_staff,
      ];
    default:
      return [];
  }
}

export function canSwitchToView(role: AppAuthRole | null, target: DashboardPortalView): boolean {
  if (!role) return false;
  if (role === target) return true;
  return getAuthorizedSwitchViews(role).some((opt) => opt.id === target);
}

export function isManagementRole(role: AppAuthRole | null): boolean {
  return role === 'school_owner' || role === 'principal' || role === 'admin';
}

export function getHomePortalForRole(role: AppAuthRole): DashboardPortalView | null {
  if (role === 'super_admin') return null;
  return role;
}
