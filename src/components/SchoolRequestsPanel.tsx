import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock, MapPin, ShieldCheck, UserCheck, XCircle } from 'lucide-react';
import {
  fetchConductorDelegations,
  fetchEarlyLeaveRequests,
  fetchStopChangeRequests,
  grantConductorDelegation,
  revokeConductorDelegation,
  reviewEarlyLeaveRequest,
  reviewStopChangeRequest,
} from '../lib/authClient.ts';
import type { Bus, ConductorDelegation, EarlyLeaveRequest, StopChangeRequest, Student } from '../types/models.ts';

interface SchoolRequestsPanelProps {
  students: Student[];
  buses?: Bus[];
  onApproveStopChange?: (params: {
    studentId: string;
    newPickupStopId: string;
    newDropStopId: string;
    reason: string;
  }) => Promise<void>;
}

export function SchoolRequestsPanel({
  students,
  buses = [],
  onApproveStopChange,
}: SchoolRequestsPanelProps) {
  const [earlyLeaves, setEarlyLeaves] = useState<EarlyLeaveRequest[]>([]);
  const [stopRequests, setStopRequests] = useState<StopChangeRequest[]>([]);
  const [delegations, setDelegations] = useState<ConductorDelegation[]>([]);
  const [delForm, setDelForm] = useState({
    driverUserId: '',
    driverName: '',
    busId: '',
    durationHours: '8',
    reason: '',
  });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string>('');
  const [error, setError] = useState<string>('');

  const loadAll = useCallback(async () => {
    try {
      const [el, sc, dl] = await Promise.all([
        fetchEarlyLeaveRequests().catch(() => []),
        fetchStopChangeRequests().catch(() => []),
        fetchConductorDelegations().catch(() => []),
      ]);
      setEarlyLeaves(el);
      setStopRequests(sc);
      setDelegations(dl);
    } catch {
      // keep silent if backend session not active
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleGrantDelegation = async () => {
    if (!delForm.driverUserId.trim() || !delForm.busId.trim() || delForm.reason.trim().length < 3) {
      setError('कृपया Driver User ID, Bus, और कम से कम 3 अक्षरों का कारण दर्ज करें।');
      return;
    }
    setBusyId('grant_delegation');
    setError('');
    setMessage('');
    try {
      await grantConductorDelegation({
        driverUserId: delForm.driverUserId.trim(),
        driverName: delForm.driverName.trim() || delForm.driverUserId.trim(),
        busId: delForm.busId.trim(),
        reason: delForm.reason.trim(),
        durationHours: Math.min(24, Math.max(1, Number(delForm.durationHours) || 8)),
      });
      setDelForm({ driverUserId: '', driverName: '', busId: '', durationHours: '8', reason: '' });
      setMessage('अस्थायी Conductor QR अनुमति प्रदान कर दी गई और Audit Log में दर्ज हो गई।');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to grant delegation.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeDelegation = async (id: string) => {
    setBusyId(id);
    setError('');
    setMessage('');
    try {
      await revokeConductorDelegation(id);
      setMessage('अस्थायी Conductor अनुमति रद्द कर दी गई और Audit Log में दर्ज हो गई।');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke delegation.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewEarlyLeave = async (
    req: EarlyLeaveRequest,
    status: 'approved' | 'handed_over' | 'rejected'
  ) => {
    setBusyId(req.id);
    setError('');
    setMessage('');
    try {
      await reviewEarlyLeaveRequest(req.id, {
        status,
        idVerified: status === 'handed_over' ? true : req.idVerified,
      });
      setMessage(
        status === 'handed_over'
          ? `Safe handover recorded for ${req.studentName}. Bus roster updated & parent notified.`
          : status === 'approved'
          ? `Early leave approved for ${req.studentName}. Bus roster updated & parent notified.`
          : `Early leave rejected for ${req.studentName}.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update early leave request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewStopChange = async (
    req: StopChangeRequest,
    status: 'approved' | 'rejected'
  ) => {
    setBusyId(req.id);
    setError('');
    setMessage('');
    try {
      await reviewStopChangeRequest(req.id, { status });
      if (status === 'approved' && onApproveStopChange) {
        const stu = students.find((s) => s.id === req.studentId);
        if (stu) {
          await onApproveStopChange({
            studentId: req.studentId,
            newPickupStopId: req.requestedPickupStopId,
            newDropStopId: req.requestedDropStopId,
            reason: `Approved parent permanent stop request (${req.reason})`,
          });
        }
      }
      setMessage(
        status === 'approved'
          ? `Permanent bus stop approved for ${req.studentName} → ${req.requestedPickupStopName}.`
          : `Permanent bus stop request rejected for ${req.studentName}.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to review stop change request.');
    } finally {
      setBusyId(null);
    }
  };

  const pendingEarlyCount = earlyLeaves.filter((r) => r.status === 'pending').length;
  const pendingStopCount = stopRequests.filter((r) => r.status === 'pending').length;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Early Leave & Safe Handover Approvals */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              Early Leave &amp; Safe Handover ({earlyLeaves.length})
            </h3>
          </div>
          {pendingEarlyCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900">
              {pendingEarlyCount} Pending
            </span>
          )}
        </div>

        {message && <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2">{message}</div>}
        {error && <div className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg p-2">{error}</div>}

        <div className="divide-y divide-slate-100 text-xs max-h-72 overflow-y-auto">
          {earlyLeaves.map((r) => (
            <div key={r.id} className="py-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-slate-900">{r.studentName}</strong>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                    r.status === 'handed_over'
                      ? 'bg-emerald-100 text-emerald-800'
                      : r.status === 'approved'
                      ? 'bg-blue-100 text-blue-800'
                      : r.status === 'rejected'
                      ? 'bg-red-100 text-red-800'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {r.status.replace('_', ' ')}
                </span>
              </div>
              <div className="text-slate-600">
                Guardian: <strong>{r.guardianName}</strong> ({r.guardianRelation}) · {r.guardianPhone} ·{' '}
                {r.idVerified ? 'ID Verified' : 'ID Pending'}
              </div>
              <div className="text-slate-500">
                {r.leaveDate} at {r.pickupTime} · Reason: {r.reason}
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {r.status === 'pending' && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => void handleReviewEarlyLeave(r, 'approved')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-emerald-700 text-white rounded hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3 h-3" /> Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => void handleReviewEarlyLeave(r, 'rejected')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border border-red-200 text-red-700 rounded hover:bg-red-50 disabled:opacity-40 cursor-pointer"
                    >
                      <XCircle className="w-3 h-3" /> Reject
                    </button>
                  </>
                )}
                {r.status === 'approved' && (
                  <button
                    type="button"
                    disabled={busyId === r.id || !r.idVerified}
                    onClick={() => void handleReviewEarlyLeave(r, 'handed_over')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-slate-900 text-white rounded hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  >
                    <UserCheck className="w-3 h-3" /> Confirm Safe Handover
                  </button>
                )}
              </div>
            </div>
          ))}
          {earlyLeaves.length === 0 && (
            <p className="py-4 text-slate-500">No early leave requests recorded yet.</p>
          )}
        </div>
      </div>

      {/* Parent Permanent Bus Stop Change Requests */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#1E3A8A]" />
            <h3 className="text-sm font-semibold text-slate-900">
              Parent Permanent Bus Stop Requests ({stopRequests.length})
            </h3>
          </div>
          {pendingStopCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900">
              {pendingStopCount} Pending
            </span>
          )}
        </div>

        <div className="divide-y divide-slate-100 text-xs max-h-72 overflow-y-auto">
          {stopRequests.map((r) => (
            <div key={r.id} className="py-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-slate-900">{r.studentName}</strong>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                    r.status === 'approved'
                      ? 'bg-emerald-100 text-emerald-800'
                      : r.status === 'rejected'
                      ? 'bg-red-100 text-red-800'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {r.status}
                </span>
              </div>
              <div className="text-slate-600">
                Requested by <strong>{r.parentName}</strong> → Stop: <strong>{r.requestedPickupStopName}</strong>
              </div>
              <div className="text-slate-500">Reason: {r.reason}</div>
              {r.status === 'pending' ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => void handleReviewStopChange(r, 'approved')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-emerald-700 text-white rounded hover:bg-emerald-800 disabled:opacity-40 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3 h-3" /> Approve &amp; Apply Stop
                  </button>
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => void handleReviewStopChange(r, 'rejected')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border border-red-200 text-red-700 rounded hover:bg-red-50 disabled:opacity-40 cursor-pointer"
                  >
                    <XCircle className="w-3 h-3" /> Reject
                  </button>
                </div>
              ) : (
                <div className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                  <Clock className="w-3 h-3" /> Reviewed by {r.reviewedByName || 'Administrator'}
                </div>
              )}
            </div>
          ))}
          {stopRequests.length === 0 && (
            <p className="py-4 text-slate-500">No permanent bus stop change requests yet.</p>
          )}
        </div>
      </div>

      {/* Principal-only Temporary Conductor Delegation for Driver */}
      <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Temporary Conductor QR Delegation (Principal / Owner Only)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            कंडक्टर अनुपस्थित होने पर केवल अधिकृत Principal/School Owner सीमित समय (अधिकतम 24 घंटे) के लिए Driver को QR अनुमति दे सकता है। हर अनुमति व रद्दीकरण Audit Log में दर्ज होता है।
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 text-xs">
          <input
            type="text"
            placeholder="Driver User ID"
            value={delForm.driverUserId}
            onChange={(e) => setDelForm((f) => ({ ...f, driverUserId: e.target.value }))}
            className="px-3 py-2 border border-slate-200 rounded-lg"
          />
          <select
            value={delForm.busId}
            onChange={(e) => setDelForm((f) => ({ ...f, busId: e.target.value }))}
            className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
          >
            <option value="">Select Bus</option>
            {buses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.busNumber} ({b.registrationNo})
              </option>
            ))}
          </select>
          <select
            value={delForm.durationHours}
            onChange={(e) => setDelForm((f) => ({ ...f, durationHours: e.target.value }))}
            className="px-3 py-2 border border-slate-200 rounded-lg bg-white"
          >
            <option value="4">4 घंटे</option>
            <option value="8">8 घंटे</option>
            <option value="12">12 घंटे</option>
            <option value="24">24 घंटे</option>
          </select>
          <input
            type="text"
            placeholder="Reason (e.g. Conductor on leave)"
            value={delForm.reason}
            onChange={(e) => setDelForm((f) => ({ ...f, reason: e.target.value }))}
            className="px-3 py-2 border border-slate-200 rounded-lg"
          />
          <button
            type="button"
            disabled={busyId === 'grant_delegation'}
            onClick={() => void handleGrantDelegation()}
            className="px-3 py-2 bg-[#1E3A8A] text-white font-semibold rounded-lg hover:bg-blue-900 disabled:opacity-40 cursor-pointer"
          >
            Grant Permission
          </button>
        </div>
        <div className="divide-y divide-slate-100 text-xs max-h-48 overflow-y-auto">
          {delegations.map((d) => (
            <div key={d.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong className="text-slate-900">{d.driverName}</strong> ({d.driverUserId}) · Bus {d.busId} ·{' '}
                <span className="text-slate-500">Valid until {new Date(d.validUntil).toLocaleString('en-IN')}</span>
                <div className="text-slate-500">Reason: {d.reason} · By: {d.grantedByName} ({d.grantedByRole})</div>
              </div>
              <div className="flex items-center gap-2">
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${d.status === 'active' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>
                  {d.status}
                </span>
                {d.status === 'active' && (
                  <button
                    type="button"
                    disabled={busyId === d.id}
                    onClick={() => void handleRevokeDelegation(d.id)}
                    className="px-2 py-1 text-[11px] font-semibold border border-red-200 text-red-700 rounded hover:bg-red-50 disabled:opacity-40 cursor-pointer"
                  >
                    Revoke
                  </button>
                )}
              </div>
            </div>
          ))}
          {delegations.length === 0 && (
            <p className="py-3 text-slate-500">कोई अस्थायी Conductor अनुमति सक्रिय नहीं है।</p>
          )}
        </div>
      </div>
    </div>
  );
}
