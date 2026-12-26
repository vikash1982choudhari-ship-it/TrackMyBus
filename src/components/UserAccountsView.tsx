import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  History,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  createManagedUser,
  deleteManagedUser,
  fetchTenantAuditLogs,
  listManagedUsers,
  listRetiredUserIds,
  updateManagedUser,
  type AppAuthRole,
  type AuthUser,
  type PlatformAuditLogItem,
  type RetiredUserRecord,
} from '../lib/authClient.ts';
import type { Conductor, Driver, Parent, SchoolStaff } from '../types/models.ts';

interface UserAccountsViewProps {
  currentUserId: string | null;
  hasBackendAdminSession: boolean;
  schoolId?: string;
  schoolName?: string;
  schoolCode?: string;
  drivers: Driver[];
  conductors: Conductor[];
  staff: SchoolStaff[];
  parents: Parent[];
}

function generateStrongTempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$';
  const buf = new Uint32Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

const ROLE_LABELS: Record<AppAuthRole, string> = {
  super_admin: 'Platform Owner',
  school_owner: 'School Owner',
  principal: 'Principal',
  admin: 'School Admin',
  teacher: 'Teacher',
  driver: 'Driver',
  conductor: 'Conductor',
  school_staff: 'School Staff',
  parent: 'Parent',
};

const AUDIT_LABELS: Record<string, { label: string; tone: string }> = {
  user_created: { label: 'Created', tone: 'text-emerald-700' },
  user_updated: { label: 'Edited', tone: 'text-[#1D4ED8]' },
  user_password_updated: { label: 'Password Set', tone: 'text-[#1D4ED8]' },
  user_deactivated: { label: 'Deactivated', tone: 'text-amber-700' },
  user_activated: { label: 'Activated', tone: 'text-emerald-700' },
  user_deleted: { label: 'Deleted & Retired', tone: 'text-red-700' },
  cross_tenant_blocked: { label: 'Cross-School Blocked', tone: 'text-red-700' },
};

function formatShortDateTime(iso?: string): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function UserAccountsView({
  currentUserId,
  hasBackendAdminSession,
  schoolId,
  schoolName,
  schoolCode,
  drivers,
  conductors,
  staff,
  parents,
}: UserAccountsViewProps) {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [retiredIds, setRetiredIds] = useState<RetiredUserRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<PlatformAuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Create form state
  const [newUserId, setNewUserId] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<AppAuthRole>('driver');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [linkedEntityId, setLinkedEntityId] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [creating, setCreating] = useState(false);

  // Edit user panel state
  const [editTarget, setEditTarget] = useState<AuthUser | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<AppAuthRole>('driver');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editLinkedEntityId, setEditLinkedEntityId] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Direct admin password update panel state (never echoed in plain text)
  const [passwordTarget, setPasswordTarget] = useState<AuthUser | null>(null);
  const [directNewPassword, setDirectNewPassword] = useState('');
  const [showDirectPassword, setShowDirectPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  // Confirm delete inline modal state (avoid window.confirm)
  const [deleteTarget, setDeleteTarget] = useState<AuthUser | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(async () => {
    if (!hasBackendAdminSession) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [userList, retiredList, logs] = await Promise.all([
        listManagedUsers(schoolId),
        listRetiredUserIds(schoolId),
        fetchTenantAuditLogs(),
      ]);
      setUsers(userList);
      setRetiredIds(retiredList);
      setAuditLogs(
        logs.filter(
          (l) =>
            l.entityType === 'user' ||
            l.entityType === 'user_list' ||
            l.entityType === 'retired_user_ids' ||
            l.action.startsWith('user_') ||
            l.action === 'cross_tenant_blocked'
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load school user accounts.');
    } finally {
      setLoading(false);
    }
  }, [hasBackendAdminSession, schoolId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setCreating(true);
    try {
      const created = await createManagedUser({
        userId: newUserId.trim(),
        displayName: newName.trim(),
        role: newRole,
        schoolId: schoolId || undefined,
        password: newPassword,
        linkedEntityId: linkedEntityId || undefined,
        phone: newPhone.trim() || undefined,
        email: newEmail.trim() || undefined,
        mustChangePassword: mustChange,
      });
      setUsers((prev) => [...prev, created]);
      setNotice(
        `Account "${created.userId}" (${ROLE_LABELS[created.role]}) created. Password saved securely hashed and hidden from dashboards.`
      );
      setNewUserId('');
      setNewName('');
      setLinkedEntityId('');
      setNewPhone('');
      setNewEmail('');
      setNewPassword('');
      setShowNewPassword(false);
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create account.');
    } finally {
      setCreating(false);
    }
  };

  const openEditUser = (acc: AuthUser) => {
    setError('');
    setNotice('');
    setPasswordTarget(null);
    setEditTarget(acc);
    setEditName(acc.displayName);
    setEditRole(acc.role);
    setEditPhone(acc.phone || '');
    setEditEmail(acc.email || '');
    setEditLinkedEntityId(acc.linkedEntityId || '');
  };

  const closeEditUser = () => {
    setEditTarget(null);
    setEditName('');
    setEditPhone('');
    setEditEmail('');
    setEditLinkedEntityId('');
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setError('');
    setNotice('');
    setSavingEdit(true);
    try {
      const updated = await updateManagedUser(editTarget.userId, {
        displayName: editName.trim(),
        role: editRole,
        phone: editPhone.trim(),
        email: editEmail.trim(),
        linkedEntityId: editLinkedEntityId,
      });
      setUsers((prev) => prev.map((u) => (u.userId === updated.userId ? updated : u)));
      closeEditUser();
      setNotice(`Updated account "${updated.userId}" (${ROLE_LABELS[updated.role]}).`);
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update account.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleStatus = async (acc: AuthUser) => {
    setError('');
    setNotice('');
    try {
      const nextStatus = acc.status === 'active' ? 'suspended' : 'active';
      const updated = await updateManagedUser(acc.userId, { status: nextStatus });
      setUsers((prev) => prev.map((u) => (u.userId === updated.userId ? updated : u)));
      setNotice(
        nextStatus === 'active'
          ? `Account "${updated.userId}" reactivated and allowed to sign in.`
          : `Account "${updated.userId}" deactivated. Login blocked and all active sessions/streams revoked immediately.`
      );
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update account status.');
    }
  };

  const openSetPassword = (acc: AuthUser) => {
    setError('');
    setNotice('');
    setEditTarget(null);
    setPasswordTarget(acc);
    setDirectNewPassword('');
    setShowDirectPassword(false);
  };

  const closeSetPassword = () => {
    setPasswordTarget(null);
    setDirectNewPassword('');
    setShowDirectPassword(false);
  };

  const handleSetUserPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!passwordTarget) return;
    setError('');
    setNotice('');
    if (directNewPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    setSavingPassword(true);
    try {
      const updated = await updateManagedUser(passwordTarget.userId, {
        newPassword: directNewPassword,
        mustChangePassword: false,
      });
      setUsers((prev) => prev.map((u) => (u.userId === updated.userId ? updated : u)));
      closeSetPassword();
      setNotice(
        `Password updated securely for "${updated.userId}" (stored hashed). Active sessions revoked.`
      );
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update password.');
    } finally {
      setSavingPassword(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setError('');
    setNotice('');
    setDeleting(true);
    try {
      const res = await deleteManagedUser(deleteTarget.userId);
      const removed = deleteTarget;
      setUsers((prev) => prev.filter((u) => u.userId !== removed.userId));
      if (passwordTarget?.userId === removed.userId) closeSetPassword();
      if (editTarget?.userId === removed.userId) closeEditUser();
      setDeleteTarget(null);
      setNotice(
        res.preservedChildRecords
          ? `Parent account "${removed.userId}" permanently deleted and ID retired (cannot be reused). All linked children's student records are preserved safely and can be re-linked to a new parent account in Students.`
          : `Account "${removed.userId}" permanently deleted. User ID is retired permanently and cannot be reused; all active sessions revoked.`
      );
      void loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete account.');
    } finally {
      setDeleting(false);
    }
  };

  if (!hasBackendAdminSession) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 max-w-2xl">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-amber-900">
              Sign in with your TrackMyBus Principal or Admin User ID to manage accounts
            </h2>
            <p className="mt-1.5 text-xs text-amber-800 leading-relaxed">
              To create, edit, deactivate, reactivate, or permanently delete school accounts (`School Admin`, `Teacher`, `Driver`, `Conductor`, `Parent`, `School Staff`) with audit logging and permanent ID retirement, sign in using your TrackMyBus Principal or School Admin User ID and password.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">
            School User Management
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {schoolName
              ? `Strictly scoped to ${schoolName}${schoolCode ? ` (${schoolCode})` : ''}. Deleted IDs are permanently retired and cannot be reused.`
              : 'Create, edit, deactivate, activate, and permanently delete school-scoped accounts.'}
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {/* Edit User Panel */}
      {editTarget && (
        <form
          onSubmit={handleSaveEdit}
          className="rounded-2xl border border-blue-200 bg-blue-50/70 p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-[#1E3A8A]">
              <Edit3 className="w-4 h-4 shrink-0" />
              <span>
                Edit Account <span className="font-mono">{editTarget.userId}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={closeEditUser}
              className="p-1 text-blue-700 hover:text-[#1E3A8A] cursor-pointer"
              aria-label="Close edit form"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Role</label>
              <select
                value={editRole}
                onChange={(e) => {
                  setEditRole(e.target.value as AppAuthRole);
                  setEditLinkedEntityId('');
                }}
                className="w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
              >
                <option value="driver">Driver</option>
                <option value="conductor">Conductor</option>
                <option value="teacher">Teacher</option>
                <option value="school_staff">School Staff</option>
                <option value="parent">Parent</option>
                <option value="admin">School Admin</option>
                {users.some(
                  (u) => u.userId.toLowerCase() === currentUserId?.toLowerCase() && (u.role === 'school_owner' || u.role === 'super_admin')
                ) && <option value="principal">Principal</option>}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Phone</label>
              <input
                type="text"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                placeholder="+91 98XXXXXXXX"
                className="w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">Email</label>
              <input
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                placeholder="optional@school.edu"
                className="w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
              />
            </div>
          </div>

          {editRole !== 'admin' && editRole !== 'teacher' && (
            <div className="max-w-sm">
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Link Record <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <select
                value={editLinkedEntityId}
                onChange={(e) => setEditLinkedEntityId(e.target.value)}
                className="w-full rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs focus:border-[#1D4ED8] focus:outline-none"
              >
                <option value="">None</option>
                {editRole === 'driver' &&
                  drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fullName} ({d.phone})
                    </option>
                  ))}
                {editRole === 'conductor' &&
                  conductors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.fullName} ({c.phone})
                    </option>
                  ))}
                {editRole === 'school_staff' &&
                  staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName} — {s.gateName}
                    </option>
                  ))}
                {editRole === 'parent' &&
                  parents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName} ({p.phone})
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={closeEditUser}
              className="px-3.5 py-2 rounded-lg border border-blue-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="px-4 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
            >
              {savingEdit ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      )}

      {/* Admin-only Direct Set Password Panel */}
      {passwordTarget && (
        <form
          onSubmit={handleSetUserPassword}
          className="rounded-2xl border border-blue-200 bg-blue-50/70 p-5 space-y-3"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-bold text-[#1E3A8A]">
              <KeyRound className="w-4 h-4 shrink-0" />
              <span>
                Set New Password for{' '}
                <span className="font-mono">{passwordTarget.userId}</span> ({ROLE_LABELS[passwordTarget.role]})
              </span>
            </div>
            <button
              type="button"
              onClick={closeSetPassword}
              className="p-1 text-blue-700 hover:text-[#1E3A8A] cursor-pointer"
              aria-label="Close password form"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[11px] text-blue-800">
            The new password will be stored strictly as a salted scrypt hash and never displayed again. Active sessions for this user will be revoked immediately.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <input
                type={showDirectPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={directNewPassword}
                onChange={(e) => setDirectNewPassword(e.target.value)}
                placeholder="Enter new password (min 8 characters)"
                autoComplete="new-password"
                className="w-full rounded-lg border border-blue-200 bg-white pl-3 pr-9 py-2 text-sm font-mono focus:border-[#1D4ED8] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowDirectPassword((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label={showDirectPassword ? 'Hide password' : 'Show password'}
              >
                {showDirectPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <button
              type="button"
              onClick={closeSetPassword}
              className="px-3.5 py-2 rounded-lg border border-blue-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savingPassword}
              className="px-4 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
            >
              {savingPassword ? 'Saving...' : 'Update Password'}
            </button>
          </div>
        </form>
      )}

      {/* Create New User ID Form */}
      <form
        onSubmit={handleCreate}
        className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
      >
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <UserPlus className="w-4 h-4 text-[#1D4ED8]" />
          Create New School User Account
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Role</label>
            <select
              value={newRole}
              onChange={(e) => {
                setNewRole(e.target.value as AppAuthRole);
                setLinkedEntityId('');
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
            >
              <option value="teacher">Teacher</option>
              <option value="driver">Driver</option>
              <option value="conductor">Conductor</option>
              <option value="parent">Parent</option>
              <option value="admin">School Admin</option>
              <option value="school_staff">Authorized School Staff</option>
              {users.some(
                (u) => u.userId.toLowerCase() === currentUserId?.toLowerCase() && (u.role === 'school_owner' || u.role === 'super_admin')
              ) && <option value="principal">Principal</option>}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Unique User ID
            </label>
            <input
              type="text"
              required
              value={newUserId}
              onChange={(e) => setNewUserId(e.target.value)}
              placeholder="e.g. drv.rajesh / par.sharma"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Full name"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Initial Password
            </label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <input
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 8 characters"
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-slate-300 pl-3 pr-9 py-2 text-sm font-mono focus:border-[#1D4ED8] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Toggle password visibility"
                >
                  {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setNewPassword(generateStrongTempPassword());
                  setShowNewPassword(true);
                }}
                title="Generate strong password"
                className="px-2.5 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Gen
              </button>
            </div>
          </div>

          {newRole !== 'admin' && newRole !== 'teacher' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Link Record <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <select
                value={linkedEntityId}
                onChange={(e) => setLinkedEntityId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
              >
                <option value="">None</option>
                {newRole === 'driver' &&
                  drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.fullName} ({d.phone})
                    </option>
                  ))}
                {newRole === 'conductor' &&
                  conductors.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.fullName} ({c.phone})
                    </option>
                  ))}
                {newRole === 'school_staff' &&
                  staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName} — {s.gateName}
                    </option>
                  ))}
                {newRole === 'parent' &&
                  parents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName} ({p.phone})
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Mobile / Contact <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <input
              type="text"
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              placeholder="+91 98XXXXXXXX"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Email <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <input
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="name@school.edu"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={mustChange}
              onChange={(e) => setMustChange(e.target.checked)}
              className="rounded border-slate-300 accent-[#1D4ED8]"
            />
            Require password change on first login
          </label>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center gap-2 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-semibold text-xs px-5 py-2.5 disabled:opacity-60 cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            {creating ? 'Creating...' : 'Create Account'}
          </button>
        </div>
      </form>

      {/* Accounts Table */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Users className="w-4 h-4 text-[#1D4ED8]" />
            School Accounts ({users.length})
          </div>
          <span className="text-[11px] text-slate-500">All passwords stored as salted scrypt hashes</span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading accounts...</div>
        ) : users.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No user accounts created yet. Use the form above to add Teachers, Drivers, Conductors, Parents, School Admins, or Staff.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider text-[10px]">
                  <th className="py-3 px-4 font-semibold">User ID</th>
                  <th className="py-3 px-4 font-semibold">Name</th>
                  <th className="py-3 px-4 font-semibold">Role</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">Last Login</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((acc) => {
                  const isSelf = currentUserId?.toLowerCase() === acc.userId.toLowerCase();
                  const callerIsOwner = users.some(
                    (u) => u.userId.toLowerCase() === currentUserId?.toLowerCase() && (u.role === 'school_owner' || u.role === 'super_admin')
                  );
                  const isProtectedRole =
                    acc.role === 'super_admin' ||
                    acc.role === 'school_owner' ||
                    (!callerIsOwner && acc.role === 'principal');
                  return (
                    <tr key={acc.userId} className="hover:bg-slate-50/60">
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                        {acc.userId}
                        {isSelf && (
                          <span className="ml-1.5 text-[10px] font-sans font-semibold text-[#1D4ED8]">
                            (You)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-800 whitespace-nowrap">
                        <div>{acc.displayName}</div>
                        {(acc.phone || acc.email) && (
                          <div className="text-[11px] text-slate-500">
                            {acc.phone || acc.email}
                          </div>
                        )}
                        {acc.mustChangePassword && (
                          <div className="text-[10px] text-amber-700 font-medium">
                            Must change password
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-700 whitespace-nowrap">
                        {ROLE_LABELS[acc.role]}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            acc.status === 'active' ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {acc.status === 'active' ? 'Active' : 'Deactivated'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap tabular-nums">
                        {formatShortDateTime(acc.lastLoginAt)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {!isProtectedRole ? (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditUser(acc)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-100 font-medium cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => openSetPassword(acc)}
                                className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-blue-50 hover:text-[#1D4ED8] font-medium cursor-pointer"
                                title="Set new password directly"
                              >
                                Set Password
                              </button>
                              {!isSelf && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleToggleStatus(acc)}
                                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                                      acc.status === 'active'
                                        ? 'border border-amber-200 text-amber-800 hover:bg-amber-50'
                                        : 'border border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                                    }`}
                                  >
                                    {acc.status === 'active' ? 'Deactivate' : 'Activate'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteTarget(acc)}
                                    aria-label={`Delete ${acc.userId}`}
                                    className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                                    title="Permanently delete & retire User ID"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              Managed by Super Admin
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Permanently Retired User IDs */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Ban className="w-4 h-4 text-red-600" />
            Permanently Retired User IDs ({retiredIds.length})
          </div>
          <span className="text-[11px] text-slate-500">Cannot be reassigned or used to sign in</span>
        </div>
        {retiredIds.length === 0 ? (
          <div className="p-5 text-xs text-slate-500">
            No deleted or retired User IDs in this school yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-4 font-semibold">Retired User ID</th>
                  <th className="py-2.5 px-4 font-semibold">Name / Role</th>
                  <th className="py-2.5 px-4 font-semibold">Deleted By</th>
                  <th className="py-2.5 px-4 font-semibold">Deleted At</th>
                  <th className="py-2.5 px-4 font-semibold">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {retiredIds.map((r) => (
                  <tr key={r.userId}>
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-700 line-through">
                      {r.displayUserId}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700">
                      {r.displayName} · {ROLE_LABELS[r.role]}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">{r.deletedByUserId}</td>
                    <td className="py-2.5 px-4 text-slate-500 tabular-nums">
                      {formatShortDateTime(r.deletedAt)}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">
                      {r.childRecordsPreserved ? 'Student records preserved for re-linking' : 'ID permanently blocked'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* School User Audit Trail */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <History className="w-4 h-4 text-[#1D4ED8]" />
            School User Management Audit Log ({auditLogs.length})
          </div>
          <span className="text-[11px] text-slate-500">Scoped exclusively to your school</span>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-5 text-xs text-slate-500">No user management audit events recorded yet.</div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {auditLogs.slice(0, 60).map((log) => {
              const meta = AUDIT_LABELS[log.action] || { label: log.action, tone: 'text-slate-700' };
              return (
                <div key={log.id} className="px-5 py-3 flex flex-wrap items-start justify-between gap-2 text-xs">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`font-semibold ${meta.tone}`}>{meta.label}</span>
                      <span className="font-mono text-slate-700">{log.entityId}</span>
                      <span className="text-slate-400">by {log.actorUserId}</span>
                    </div>
                    <p className="text-slate-600">{log.summary}</p>
                  </div>
                  <span className="text-slate-400 tabular-nums whitespace-nowrap">
                    {formatShortDateTime(log.createdAt)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Permanent Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Permanently Delete Account
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  <span className="font-mono font-semibold text-slate-800">{deleteTarget.userId}</span>{' '}
                  · {deleteTarget.displayName} ({ROLE_LABELS[deleteTarget.role]})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close confirmation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800 space-y-1.5 leading-relaxed">
              <p>
                <strong>Immediate session revocation:</strong> Any active login sessions, tokens, live GPS streams, and WebSocket connections for this user will be terminated immediately.
              </p>
              <p>
                <strong>Permanent ID retirement:</strong> User ID{' '}
                <span className="font-mono font-semibold">{deleteTarget.userId}</span> can never be used to log in again and cannot be assigned to another person. A new User ID and password will be required if access is needed later.
              </p>
            </div>

            {deleteTarget.role === 'parent' && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900 leading-relaxed">
                <strong>Children&apos;s Student Records Protected:</strong> Deleting this Parent account will <strong>NOT</strong> delete any linked student record. Children&apos;s records remain safe and can be re-linked to a new Parent account from the <strong>Students</strong> section.
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'Deleting...' : 'Delete & Retire ID'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
