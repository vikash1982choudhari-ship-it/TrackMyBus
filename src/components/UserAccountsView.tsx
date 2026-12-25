import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  createManagedUser,
  deleteManagedUser,
  issueUserResetCode,
  listManagedUsers,
  updateManagedUser,
  type AppAuthRole,
  type AuthUser,
} from '../lib/authClient.ts';
import type { Conductor, Driver, Parent, SchoolStaff } from '../types/models.ts';

interface UserAccountsViewProps {
  currentUserId: string | null;
  hasBackendAdminSession: boolean;
  demoMode?: boolean;
  demoAccounts?: AuthUser[];
  onDemoCreateAccount?: (input: { userId: string; displayName: string; role: AppAuthRole; linkedEntityId?: string; phone?: string; email?: string }) => AuthUser;
  onDemoToggleStatus?: (userId: string) => AuthUser | null;
  onDemoDeleteAccount?: (userId: string) => void;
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
  principal: 'Principal',
  admin: 'Admin',
  teacher: 'Teacher',
  driver: 'Driver',
  conductor: 'Conductor',
  school_staff: 'School Staff',
  parent: 'Parent',
};

export function UserAccountsView({
  currentUserId,
  hasBackendAdminSession,
  demoMode = false,
  demoAccounts,
  onDemoCreateAccount,
  onDemoToggleStatus,
  onDemoDeleteAccount,
  schoolId,
  schoolName,
  schoolCode,
  drivers,
  conductors,
  staff,
  parents,
}: UserAccountsViewProps) {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Create form state
  const [newUserId, setNewUserId] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<AppAuthRole>('driver');
  const [newPassword, setNewPassword] = useState(() => generateStrongTempPassword());
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [linkedEntityId, setLinkedEntityId] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [creating, setCreating] = useState(false);

  // One-time revealed credential or reset code banner
  const [revealedCard, setRevealedCard] = useState<{
    title: string;
    userId: string;
    secretLabel: string;
    secretValue: string;
    note: string;
  } | null>(null);

  // Confirm delete inline state (avoid window.confirm)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    if (demoMode) {
      setUsers(demoAccounts || []);
      setLoading(false);
      return;
    }
    if (!hasBackendAdminSession) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const list = await listManagedUsers(schoolId);
      setUsers(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load user accounts.');
    } finally {
      setLoading(false);
    }
  }, [demoMode, demoAccounts, hasBackendAdminSession, schoolId]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${label} copied to clipboard.`);
    } catch {
      setNotice('Please copy the value manually.');
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setCreating(true);
    try {
      if (demoMode && onDemoCreateAccount) {
        const created = onDemoCreateAccount({
          userId: newUserId.trim(),
          displayName: newName.trim(),
          role: newRole,
          linkedEntityId: linkedEntityId || undefined,
          phone: newPhone.trim() || undefined,
          email: newEmail.trim() || undefined,
        });
        setUsers((prev) => [created, ...prev.filter((u) => u.userId !== created.userId)]);
        setRevealedCard({
          title: `Demo account created for ${created.displayName} [TEST DATA]`,
          userId: created.userId,
          secretLabel: 'Demo Temp Password (Not Required)',
          secretValue: newPassword,
          note: 'TEST DATA — Saved in browser demo storage only. Real authentication stays inactive while DEMO_MODE is true.',
        });
      } else {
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
        setRevealedCard({
          title: `Credentials created for ${created.displayName} (${ROLE_LABELS[created.role]})`,
          userId: created.userId,
          secretLabel: 'Temporary Password',
          secretValue: newPassword,
          note: 'Share securely with the user. Passwords are stored strictly hashed and cannot be viewed again.',
        });
      }
      setNewUserId('');
      setNewName('');
      setLinkedEntityId('');
      setNewPhone('');
      setNewEmail('');
      setNewPassword(generateStrongTempPassword());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create account.');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleStatus = async (acc: AuthUser) => {
    setError('');
    setNotice('');
    try {
      if (demoMode && onDemoToggleStatus) {
        const updated = onDemoToggleStatus(acc.userId);
        if (updated) {
          setUsers((prev) => prev.map((u) => (u.userId === updated.userId ? updated : u)));
          setNotice(`Demo account ${updated.userId} ${updated.status === 'active' ? 'activated' : 'suspended'} [TEST DATA].`);
        }
        return;
      }
      const nextStatus = acc.status === 'active' ? 'suspended' : 'active';
      const updated = await updateManagedUser(acc.userId, { status: nextStatus });
      setUsers((prev) => prev.map((u) => (u.userId === updated.userId ? updated : u)));
      setNotice(
        `Account ${updated.userId} ${nextStatus === 'active' ? 'reactivated' : 'suspended (active sessions revoked)'}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update account status.');
    }
  };

  const handleIssueResetCode = async (acc: AuthUser) => {
    setError('');
    setNotice('');
    try {
      if (demoMode) {
        setRevealedCard({
          title: `Simulated reset code for ${acc.userId} [TEST DATA]`,
          userId: acc.userId,
          secretLabel: 'Demo Reset Code',
          secretValue: `DEMO-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
          note: 'TEST DATA — Login & OTP are disabled in Demo Mode.',
        });
        return;
      }
      const res = await issueUserResetCode(acc.userId);
      setUsers((prev) => prev.map((u) => (u.userId === res.user.userId ? res.user : u)));
      setRevealedCard({
        title: `One-time reset code issued for ${res.userId}`,
        userId: res.userId,
        secretLabel: 'Reset Code (valid 15 min)',
        secretValue: res.resetCode,
        note: 'Share this single-use code with the user. They will enter it on the Login → Forgot Password screen.',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue reset code.');
    }
  };

  const handleDelete = async (userId: string) => {
    setError('');
    setNotice('');
    try {
      if (demoMode && onDemoDeleteAccount) {
        onDemoDeleteAccount(userId);
        setUsers((prev) => prev.filter((u) => u.userId !== userId));
        setConfirmDeleteId(null);
        setNotice(`Demo account ${userId} deleted [TEST DATA].`);
        return;
      }
      await deleteManagedUser(userId);
      setUsers((prev) => prev.filter((u) => u.userId !== userId));
      setConfirmDeleteId(null);
      setNotice(`Account ${userId} deleted permanently.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete account.');
    }
  };

  const pendingResets = users.filter((u) => u.resetRequestedAt);

  if (!demoMode && !hasBackendAdminSession) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 max-w-2xl">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <h2 className="font-display text-base font-bold text-amber-900">
              Sign in with your TrackMyBus Admin User ID to manage accounts
            </h2>
            <p className="mt-1.5 text-xs text-amber-800 leading-relaxed">
              You are currently viewing this workspace via Google Cloud Sync. To create or manage User IDs, hashed passwords, and one-time reset codes for Drivers, Conductors, School Staff, and Parents, log out and sign in using your TrackMyBus Admin User ID and password.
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
            User Accounts & Passwords
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {schoolName
              ? `Strictly scoped to ${schoolName}${schoolCode ? ` (${schoolCode})` : ''}. Accounts created here cannot access any other school.`
              : 'Create unique User IDs and hashed passwords for Admins, Drivers, Conductors, School Staff, and Parents.'}
          </p>
        </div>
        <button
          type="button"
          onClick={loadUsers}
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

      {/* One-time revealed credentials / reset code card */}
      {revealedCard && (
        <div className="rounded-2xl border border-blue-200 bg-blue-50/80 p-5 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-[#1E3A8A]">{revealedCard.title}</div>
              <p className="text-xs text-blue-800 mt-0.5">{revealedCard.note}</p>
            </div>
            <button
              type="button"
              onClick={() => setRevealedCard(null)}
              className="text-xs font-semibold text-blue-700 hover:text-[#1E3A8A] cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl bg-white border border-blue-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500">User ID</div>
                <div className="text-sm font-mono font-semibold text-slate-900 truncate">
                  {revealedCard.userId}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(revealedCard.userId, 'User ID')}
                className="p-1.5 text-slate-500 hover:text-[#1D4ED8] cursor-pointer"
                aria-label="Copy User ID"
              >
                <Copy className="w-4 h-4" />
              </button>
            </div>
            <div className="rounded-xl bg-white border border-blue-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-500">{revealedCard.secretLabel}</div>
                <div className="text-sm font-mono font-semibold text-[#1D4ED8] truncate">
                  {revealedCard.secretValue}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(revealedCard.secretValue, revealedCard.secretLabel)}
                className="p-1.5 text-slate-500 hover:text-[#1D4ED8] cursor-pointer"
                aria-label="Copy secret"
              >
                <Copy className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pending Forgot Password Requests */}
      {pendingResets.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2.5">
          <div className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
            <KeyRound className="w-4 h-4 text-amber-700" />
            Pending Password Reset Requests ({pendingResets.length})
          </div>
          <div className="space-y-2">
            {pendingResets.map((u) => (
              <div
                key={u.userId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white border border-amber-200 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-mono font-semibold text-slate-900">{u.userId}</span>
                  <span className="text-slate-500 ml-2">
                    {u.displayName} ({ROLE_LABELS[u.role]})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleIssueResetCode(u)}
                  className="px-3 py-1.5 rounded-lg bg-[#1D4ED8] text-white font-semibold hover:bg-[#1E40AF] cursor-pointer"
                >
                  Issue Reset Code
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create New User ID Form */}
      <form
        onSubmit={handleCreate}
        className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4"
      >
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <UserPlus className="w-4 h-4 text-[#1D4ED8]" />
          Create New User Account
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
              <option value="driver">Driver</option>
              <option value="conductor">Conductor</option>
              <option value="teacher">Teacher</option>
              <option value="school_staff">Authorized School Staff</option>
              <option value="parent">Parent</option>
              <option value="admin">Admin</option>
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
              Temporary Password
            </label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <input
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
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

          {newRole !== 'admin' && (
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
            Registered Accounts ({users.length})
          </div>
          <span className="text-[11px] text-slate-500">All passwords stored as salted scrypt hashes</span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading accounts...</div>
        ) : users.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No user accounts created yet. Use the form above to add Drivers, Conductors, School Staff, or Parents.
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
                          {acc.status === 'active' ? 'Active' : 'Suspended'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap tabular-nums">
                        {acc.lastLoginAt
                          ? new Date(acc.lastLoginAt).toLocaleString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : 'Never'}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleIssueResetCode(acc)}
                            className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-blue-50 hover:text-[#1D4ED8] font-medium cursor-pointer"
                            title="Issue 15-min password reset code"
                          >
                            Reset Code
                          </button>
                          {!isSelf && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(acc)}
                                className="px-2.5 py-1 rounded-md border border-slate-200 text-slate-700 hover:bg-slate-100 font-medium cursor-pointer"
                              >
                                {acc.status === 'active' ? 'Suspend' : 'Activate'}
                              </button>
                              {confirmDeleteId === acc.userId ? (
                                <button
                                  type="button"
                                  onClick={() => handleDelete(acc.userId)}
                                  className="px-2.5 py-1 rounded-md bg-red-600 text-white font-semibold hover:bg-red-700 cursor-pointer"
                                >
                                  Confirm Delete
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(acc.userId)}
                                  aria-label={`Delete ${acc.userId}`}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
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
    </div>
  );
}
