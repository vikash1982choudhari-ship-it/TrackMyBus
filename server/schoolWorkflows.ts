import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import {
  appendAuditLog,
  getAccountsBySchool,
  requireAuth,
  requireSchoolAdmin,
  type AuthedRequest,
} from './auth.ts';
import {
  dispatchFcmPush,
  getPushConfigurationStatus,
  type PushCategory,
  type PushDispatchRecord,
  type StoredPushToken,
} from './pushService.ts';

export interface EarlyLeaveRecord {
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
  status: 'pending' | 'approved' | 'handed_over' | 'rejected';
  requestedByUserId: string;
  requestedByRole: string;
  requestedByName: string;
  reviewedByUserId?: string;
  reviewedByRole?: string;
  reviewedByName?: string;
  reviewNote?: string;
  busRosterUpdated: boolean;
  parentNotified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StopChangeRecord {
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
  status: 'pending' | 'approved' | 'rejected';
  reviewedByUserId?: string;
  reviewedByRole?: string;
  reviewedByName?: string;
  reviewNote?: string;
  effectiveAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConductorDelegationRecord {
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

interface WorkflowsStoreData {
  version: number;
  earlyLeaveRequests: Record<string, EarlyLeaveRecord>;
  stopChangeRequests: Record<string, StopChangeRecord>;
  pushTokens: Record<string, StoredPushToken>;
  pushDispatches: PushDispatchRecord[];
  processedQrIdempotencyKeys: Record<string, string>; // key -> recordedAt ISO
  conductorDelegations: Record<string, ConductorDelegationRecord>;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'workflows-store.json');

function loadStore(): WorkflowsStoreData {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      return {
        version: 1,
        earlyLeaveRequests: {},
        stopChangeRequests: {},
        pushTokens: {},
        pushDispatches: [],
        processedQrIdempotencyKeys: {},
        conductorDelegations: {},
      };
    }
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as Partial<WorkflowsStoreData>;
    return {
      version: 1,
      earlyLeaveRequests: parsed.earlyLeaveRequests && typeof parsed.earlyLeaveRequests === 'object' ? parsed.earlyLeaveRequests : {},
      stopChangeRequests: parsed.stopChangeRequests && typeof parsed.stopChangeRequests === 'object' ? parsed.stopChangeRequests : {},
      pushTokens: parsed.pushTokens && typeof parsed.pushTokens === 'object' ? parsed.pushTokens : {},
      pushDispatches: Array.isArray(parsed.pushDispatches) ? parsed.pushDispatches : [],
      processedQrIdempotencyKeys:
        parsed.processedQrIdempotencyKeys && typeof parsed.processedQrIdempotencyKeys === 'object'
          ? parsed.processedQrIdempotencyKeys
          : {},
      conductorDelegations:
        parsed.conductorDelegations && typeof parsed.conductorDelegations === 'object'
          ? parsed.conductorDelegations
          : {},
    };
  } catch {
    return {
      version: 1,
      earlyLeaveRequests: {},
      stopChangeRequests: {},
      pushTokens: {},
      pushDispatches: [],
      processedQrIdempotencyKeys: {},
      conductorDelegations: {},
    };
  }
}

let store: WorkflowsStoreData = loadStore();

function persistStore(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, STORE_PATH);
}

export function reloadWorkflowsStoreFromDisk(): {
  earlyLeaveRequests: number;
  stopChangeRequests: number;
  pushTokens: number;
  conductorDelegations: number;
} {
  store = loadStore();
  return {
    earlyLeaveRequests: Object.keys(store.earlyLeaveRequests).length,
    stopChangeRequests: Object.keys(store.stopChangeRequests).length,
    pushTokens: Object.keys(store.pushTokens).length,
    conductorDelegations: Object.keys(store.conductorDelegations).length,
  };
}

function canApproveSchoolRequest(role: string): boolean {
  return role === 'super_admin' || role === 'school_owner' || role === 'principal' || role === 'admin';
}

function canDelegateConductorRole(role: string): boolean {
  return role === 'super_admin' || role === 'school_owner' || role === 'principal';
}

function canCreateEarlyLeave(role: string): boolean {
  return canApproveSchoolRequest(role) || role === 'teacher' || role === 'school_staff';
}

function assertSchoolMatch(caller: { role: string; schoolId: string }, recordSchoolId: string): boolean {
  return caller.role === 'super_admin' || caller.schoolId === recordSchoolId;
}

const earlyLeaveCreateSchema = z.object({
  studentId: z.string().trim().min(1).max(128),
  studentName: z.string().trim().min(1).max(120),
  grade: z.string().trim().max(40).optional(),
  section: z.string().trim().max(20).optional(),
  busId: z.string().trim().max(128).optional(),
  parentUserId: z.string().trim().max(64).optional(),
  guardianName: z.string().trim().min(2).max(120),
  guardianRelation: z.string().trim().min(2).max(60),
  guardianPhone: z.string().trim().min(7).max(24),
  idVerified: z.boolean(),
  idVerificationNote: z.string().trim().max(240).optional(),
  pickupTime: z.string().trim().min(3).max(32),
  reason: z.string().trim().min(3).max(300),
  leaveDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  schoolId: z.string().trim().max(64).optional(),
});

const earlyLeaveReviewSchema = z.object({
  status: z.enum(['approved', 'handed_over', 'rejected']),
  idVerified: z.boolean().optional(),
  reviewNote: z.string().trim().max(300).optional(),
});

const stopChangeCreateSchema = z.object({
  studentId: z.string().trim().min(1).max(128),
  studentName: z.string().trim().min(1).max(120),
  currentPickupStopId: z.string().trim().min(1).max(128),
  currentDropStopId: z.string().trim().min(1).max(128),
  requestedPickupStopId: z.string().trim().min(1).max(128),
  requestedPickupStopName: z.string().trim().min(1).max(120),
  requestedDropStopId: z.string().trim().min(1).max(128),
  requestedDropStopName: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(3).max(300),
  schoolId: z.string().trim().max(64).optional(),
});

const stopChangeReviewSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  reviewNote: z.string().trim().max(300).optional(),
});

const pushTokenRegisterSchema = z.object({
  token: z.string().trim().min(10).max(512),
  platform: z.enum(['android', 'web', 'ios']),
  deviceLabel: z.string().trim().max(120).optional(),
});

const pushDispatchSchema = z.object({
  category: z.enum(['boarding', 'drop', 'approaching', 'delay', 'sos', 'early_leave', 'stop_change']),
  title: z.string().trim().min(1).max(140),
  body: z.string().trim().min(1).max(400),
  targetUserIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  studentId: z.string().trim().max(128).optional(),
  busId: z.string().trim().max(128).optional(),
  schoolId: z.string().trim().max(64).optional(),
});

const qrIdempotencySchema = z.object({
  idempotencyKey: z.string().trim().min(6).max(200),
});

const conductorDelegationCreateSchema = z.object({
  driverUserId: z.string().trim().min(2).max(64),
  driverName: z.string().trim().min(2).max(120),
  busId: z.string().trim().min(1).max(128),
  tripId: z.string().trim().max(128).optional(),
  reason: z.string().trim().min(3).max(240),
  durationHours: z.number().min(1).max(24).optional(),
});

export function createWorkflowsRouter(): Router {
  const router = Router();

  // ---------------- TEACHER EARLY LEAVE & SAFE HANDOVER ----------------

  router.get('/school/early-leaves', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const reqSchoolId = typeof req.query.schoolId === 'string' ? req.query.schoolId.trim() : undefined;
    if (caller.role !== 'super_admin' && reqSchoolId && reqSchoolId !== caller.schoolId) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const targetSchool = caller.role === 'super_admin' ? reqSchoolId : caller.schoolId;
    const items = Object.values(store.earlyLeaveRequests)
      .filter((r) => !targetSchool || r.schoolId === targetSchool)
      .filter((r) => (caller.role === 'parent' ? r.parentUserId === caller.userId : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ requests: items });
  });

  router.post('/school/early-leaves', requireAuth, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (!canCreateEarlyLeave(caller.role)) {
      res.status(403).json({ error: 'Only Teacher, School Staff, Principal, or School Owner can record early leave requests.' });
      return;
    }
    const parsed = earlyLeaveCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid early leave payload.' });
      return;
    }
    if (caller.role !== 'super_admin' && parsed.data.schoolId && parsed.data.schoolId !== caller.schoolId) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const schoolId = caller.role === 'super_admin' ? parsed.data.schoolId || 'school_primary' : caller.schoolId;
    const now = new Date().toISOString();
    const id = `elv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    const record: EarlyLeaveRecord = {
      id,
      schoolId,
      studentId: parsed.data.studentId,
      studentName: parsed.data.studentName,
      grade: parsed.data.grade,
      section: parsed.data.section,
      busId: parsed.data.busId,
      parentUserId: parsed.data.parentUserId,
      guardianName: parsed.data.guardianName,
      guardianRelation: parsed.data.guardianRelation,
      guardianPhone: parsed.data.guardianPhone,
      idVerified: parsed.data.idVerified,
      idVerificationNote: parsed.data.idVerificationNote,
      pickupTime: parsed.data.pickupTime,
      reason: parsed.data.reason,
      leaveDate: parsed.data.leaveDate,
      status: 'pending',
      requestedByUserId: caller.displayUserId,
      requestedByRole: caller.role,
      requestedByName: caller.displayName,
      busRosterUpdated: false,
      parentNotified: false,
      createdAt: now,
      updatedAt: now,
    };

    store.earlyLeaveRequests[id] = record;
    persistStore();
    appendAuditLog({
      schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: 'early_leave_requested',
      entityType: 'early_leave',
      entityId: id,
      summary: `Early leave requested for "${record.studentName}" by ${caller.displayName} (guardian: ${record.guardianName}, verified: ${record.idVerified}).`,
    });

    res.status(201).json({ request: record });
  });

  router.patch('/school/early-leaves/:id', requireAuth, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const record = store.earlyLeaveRequests[req.params.id];
    if (!record) {
      res.status(404).json({ error: 'Early leave request not found.' });
      return;
    }
    if (!assertSchoolMatch(caller, record.schoolId)) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    if (!canApproveSchoolRequest(caller.role) && !(caller.role === 'teacher' && req.body?.status === 'handed_over')) {
      res.status(403).json({ error: 'Principal, School Owner, or Administrator approval required.' });
      return;
    }
    const parsed = earlyLeaveReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid review payload.' });
      return;
    }
    if (parsed.data.status === 'handed_over' && !(parsed.data.idVerified ?? record.idVerified)) {
      res.status(400).json({ error: 'Authorized guardian ID verification is mandatory before safe handover.' });
      return;
    }

    record.status = parsed.data.status;
    if (parsed.data.idVerified !== undefined) record.idVerified = parsed.data.idVerified;
    record.reviewedByUserId = caller.displayUserId;
    record.reviewedByRole = caller.role;
    record.reviewedByName = caller.displayName;
    if (parsed.data.reviewNote !== undefined) record.reviewNote = parsed.data.reviewNote;
    if (parsed.data.status === 'approved' || parsed.data.status === 'handed_over') {
      record.busRosterUpdated = true;
      record.parentNotified = true;
    }
    record.updatedAt = new Date().toISOString();
    persistStore();

    // Attempt push dispatch to parent devices if parentUserId is known
    let pushResult: PushDispatchRecord | null = null;
    if (record.parentUserId && (record.status === 'approved' || record.status === 'handed_over' || record.status === 'rejected')) {
      const targetTokens = Object.values(store.pushTokens).filter(
        (t) => t.schoolId === record.schoolId && t.userId === record.parentUserId?.toLowerCase()
      );
      pushResult = await dispatchFcmPush({
        schoolId: record.schoolId,
        category: 'early_leave',
        title: `Early Leave ${record.status.replace('_', ' ').toUpperCase()}: ${record.studentName}`,
        body:
          record.status === 'handed_over'
            ? `${record.studentName} was safely handed over to ${record.guardianName} (${record.guardianRelation}) at ${record.pickupTime}. Bus roster updated.`
            : record.status === 'approved'
            ? `Early leave approved for ${record.studentName} at ${record.pickupTime}. Bus boarding disabled for today.`
            : `Early leave request for ${record.studentName} was rejected.`,
        targetUserIds: [record.parentUserId],
        tokens: targetTokens,
      });
      store.pushDispatches.unshift(pushResult);
      store.pushDispatches = store.pushDispatches.slice(0, 200);
      persistStore();
    }

    appendAuditLog({
      schoolId: record.schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: `early_leave_${record.status}`,
      entityType: 'early_leave',
      entityId: record.id,
      summary: `Early leave for "${record.studentName}" marked ${record.status} by ${caller.displayName}. Bus roster updated: ${record.busRosterUpdated}.`,
    });

    res.json({ request: record, pushDispatch: pushResult });
  });

  // ---------------- PARENT PERMANENT BUS STOP REQUEST / APPROVAL ----------------

  router.get('/school/stop-change-requests', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const reqSchoolId = typeof req.query.schoolId === 'string' ? req.query.schoolId.trim() : undefined;
    if (caller.role !== 'super_admin' && reqSchoolId && reqSchoolId !== caller.schoolId) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const targetSchool = caller.role === 'super_admin' ? reqSchoolId : caller.schoolId;
    const items = Object.values(store.stopChangeRequests)
      .filter((r) => !targetSchool || r.schoolId === targetSchool)
      .filter((r) => (caller.role === 'parent' ? r.parentUserId === caller.userId : true))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ requests: items });
  });

  router.post('/school/stop-change-requests', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (caller.role !== 'parent' && !canApproveSchoolRequest(caller.role)) {
      res.status(403).json({ error: 'Only Parents or School Administrators can submit stop change requests.' });
      return;
    }
    const parsed = stopChangeCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid stop change request.' });
      return;
    }
    if (caller.role !== 'super_admin' && parsed.data.schoolId && parsed.data.schoolId !== caller.schoolId) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const schoolId = caller.role === 'super_admin' ? parsed.data.schoolId || 'school_primary' : caller.schoolId;
    const now = new Date().toISOString();
    const id = `scr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // IMPORTANT: Never modifies the student's active permanent stop until Principal/Owner approves!
    const record: StopChangeRecord = {
      id,
      schoolId,
      studentId: parsed.data.studentId,
      studentName: parsed.data.studentName,
      parentUserId: caller.userId,
      parentName: caller.displayName,
      currentPickupStopId: parsed.data.currentPickupStopId,
      currentDropStopId: parsed.data.currentDropStopId,
      requestedPickupStopId: parsed.data.requestedPickupStopId,
      requestedPickupStopName: parsed.data.requestedPickupStopName,
      requestedDropStopId: parsed.data.requestedDropStopId,
      requestedDropStopName: parsed.data.requestedDropStopName,
      reason: parsed.data.reason,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };

    store.stopChangeRequests[id] = record;
    persistStore();
    appendAuditLog({
      schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: 'stop_change_requested',
      entityType: 'stop_change',
      entityId: id,
      summary: `Parent "${caller.displayName}" requested permanent stop change for "${record.studentName}" to "${record.requestedPickupStopName}" (pending Principal approval).`,
    });

    res.status(201).json({ request: record });
  });

  router.patch('/school/stop-change-requests/:id', requireSchoolAdmin, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const record = store.stopChangeRequests[req.params.id];
    if (!record) {
      res.status(404).json({ error: 'Stop change request not found.' });
      return;
    }
    if (!assertSchoolMatch(caller, record.schoolId)) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const parsed = stopChangeReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid review payload.' });
      return;
    }

    const now = new Date().toISOString();
    record.status = parsed.data.status;
    record.reviewedByUserId = caller.displayUserId;
    record.reviewedByRole = caller.role;
    record.reviewedByName = caller.displayName;
    record.reviewNote = parsed.data.reviewNote;
    if (parsed.data.status === 'approved') {
      record.effectiveAt = now;
    }
    record.updatedAt = now;
    persistStore();

    const targetTokens = Object.values(store.pushTokens).filter(
      (t) => t.schoolId === record.schoolId && t.userId === record.parentUserId
    );
    const pushResult = await dispatchFcmPush({
      schoolId: record.schoolId,
      category: 'stop_change',
      title: `Bus Stop Request ${record.status === 'approved' ? 'Approved' : 'Rejected'}`,
      body:
        record.status === 'approved'
          ? `${record.studentName}'s permanent bus stop has been updated to ${record.requestedPickupStopName}.`
          : `Stop change request for ${record.studentName} was rejected${record.reviewNote ? `: ${record.reviewNote}` : '.'}`,
      targetUserIds: [record.parentUserId],
      tokens: targetTokens,
    });
    store.pushDispatches.unshift(pushResult);
    store.pushDispatches = store.pushDispatches.slice(0, 200);
    persistStore();

    appendAuditLog({
      schoolId: record.schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: `stop_change_${record.status}`,
      entityType: 'stop_change',
      entityId: record.id,
      summary: `${caller.role} "${caller.displayName}" ${record.status} permanent stop change for "${record.studentName}".`,
    });

    res.json({ request: record, pushDispatch: pushResult });
  });

  // ---------------- PUSH NOTIFICATIONS (FCM) ----------------

  router.get('/push/status', requireAuth, (_req, res) => {
    res.json({
      ...getPushConfigurationStatus(),
      registeredDevicesTotal: Object.keys(store.pushTokens).length,
    });
  });

  router.post('/push/register-token', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const parsed = pushTokenRegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid push token payload.' });
      return;
    }
    const tokenKey = `${caller.userId}::${parsed.data.token.slice(0, 48)}`;
    const now = new Date().toISOString();
    const record: StoredPushToken = {
      id: tokenKey,
      schoolId: caller.schoolId,
      userId: caller.userId,
      role: caller.role,
      token: parsed.data.token,
      platform: parsed.data.platform,
      deviceLabel: parsed.data.deviceLabel,
      createdAt: store.pushTokens[tokenKey]?.createdAt || now,
      updatedAt: now,
    };
    store.pushTokens[tokenKey] = record;
    persistStore();
    res.status(201).json({ ok: true, registered: true, platform: record.platform });
  });

  router.delete('/push/unregister-token', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    let removed = 0;
    for (const [k, v] of Object.entries(store.pushTokens)) {
      if (v.userId === caller.userId && (!token || v.token === token)) {
        delete store.pushTokens[k];
        removed += 1;
      }
    }
    if (removed > 0) persistStore();
    res.json({ ok: true, removed });
  });

  router.post('/push/dispatch', requireAuth, async (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (
      caller.role !== 'super_admin' &&
      caller.role !== 'school_owner' &&
      caller.role !== 'principal' &&
      caller.role !== 'admin' &&
      caller.role !== 'driver' &&
      caller.role !== 'conductor' &&
      caller.role !== 'school_staff' &&
      caller.role !== 'teacher'
    ) {
      res.status(403).json({ error: 'Not authorized to dispatch push alerts.' });
      return;
    }
    const parsed = pushDispatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid push dispatch payload.' });
      return;
    }
    if (caller.role !== 'super_admin' && parsed.data.schoolId && parsed.data.schoolId !== caller.schoolId) {
      res.status(403).json({ error: 'Cross-school push dispatch denied.' });
      return;
    }
    const targetSchoolId =
      caller.role === 'super_admin' ? parsed.data.schoolId || caller.schoolId : caller.schoolId;
    const targets = (parsed.data.targetUserIds || []).map((id) => id.trim().toLowerCase());
    const matchingTokens = Object.values(store.pushTokens).filter((t) => {
      if (t.schoolId !== targetSchoolId) return false;
      if (targets.length === 0) return t.role === 'parent';
      return targets.includes(t.userId);
    });

    const record = await dispatchFcmPush({
      schoolId: targetSchoolId,
      category: parsed.data.category as PushCategory,
      title: parsed.data.title,
      body: parsed.data.body,
      targetUserIds: targets,
      tokens: matchingTokens,
      data: {
        ...(parsed.data.studentId ? { studentId: parsed.data.studentId } : {}),
        ...(parsed.data.busId ? { busId: parsed.data.busId } : {}),
      },
    });
    store.pushDispatches.unshift(record);
    store.pushDispatches = store.pushDispatches.slice(0, 200);
    persistStore();
    res.json({ dispatch: record });
  });

  // ---------------- OFFLINE QR IDEMPOTENCY LEDGER ----------------

  router.post('/school/qr/claim-idempotency', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const parsed = qrIdempotencySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid idempotencyKey.' });
      return;
    }
    const scopedKey = `${caller.schoolId}::${parsed.data.idempotencyKey}`;
    if (store.processedQrIdempotencyKeys[scopedKey]) {
      res.status(409).json({
        duplicate: true,
        recordedAt: store.processedQrIdempotencyKeys[scopedKey],
        error: 'Duplicate offline QR scan prevented.',
      });
      return;
    }
    const now = new Date().toISOString();
    store.processedQrIdempotencyKeys[scopedKey] = now;
    // Cap ledger size safely at 5000 recent keys
    const keys = Object.keys(store.processedQrIdempotencyKeys);
    if (keys.length > 5000) {
      for (const oldKey of keys.slice(0, keys.length - 5000)) {
        delete store.processedQrIdempotencyKeys[oldKey];
      }
    }
    persistStore();
    res.status(201).json({ duplicate: false, recordedAt: now });
  });

  // ---------------- TEMPORARY CONDUCTOR DELEGATION (PRINCIPAL / OWNER ONLY) ----------------

  function withLiveDelegationStatus(rec: ConductorDelegationRecord): ConductorDelegationRecord {
    if (rec.status === 'active' && Date.parse(rec.validUntil) <= Date.now()) {
      return { ...rec, status: 'expired' };
    }
    return rec;
  }

  router.get('/school/conductor-delegations', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    const reqSchoolId = typeof req.query.schoolId === 'string' ? req.query.schoolId.trim() : undefined;
    if (caller.role !== 'super_admin' && reqSchoolId && reqSchoolId !== caller.schoolId) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const targetSchoolId = caller.role === 'super_admin' ? reqSchoolId : caller.schoolId;
    const rows = Object.values(store.conductorDelegations)
      .filter((r) => !targetSchoolId || r.schoolId === targetSchoolId)
      .map(withLiveDelegationStatus)
      .filter((r) => {
        if (caller.role === 'driver') {
          return (
            r.driverUserId.toLowerCase() === caller.displayUserId.toLowerCase() &&
            r.status === 'active'
          );
        }
        return canApproveSchoolRequest(caller.role) || caller.role === 'conductor';
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    res.json({ delegations: rows });
  });

  router.post('/school/conductor-delegations', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (!canDelegateConductorRole(caller.role)) {
      res.status(403).json({
        error: 'Only an authorized Principal, School Owner, or Super Admin can grant temporary conductor QR permissions.',
      });
      return;
    }
    const parsed = conductorDelegationCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide driverUserId, driverName, busId, and reason (3-240 chars).' });
      return;
    }
    const targetSchoolId = caller.role === 'super_admin' ? undefined : caller.schoolId;
    const matchedDriver = getAccountsBySchool(targetSchoolId).find(
      (a) => a.displayUserId.toLowerCase() === parsed.data.driverUserId.toLowerCase()
    );
    if (!matchedDriver) {
      res.status(403).json({
        error: 'Driver account not found inside your school. Cross-school delegation is forbidden.',
      });
      return;
    }
    if (matchedDriver.role !== 'driver' || matchedDriver.status !== 'active') {
      res.status(400).json({
        error: 'Temporary conductor QR permissions can only be granted to an active driver account.',
      });
      return;
    }
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const durationHours = parsed.data.durationHours ?? 8;
    const validUntil = new Date(nowMs + durationHours * 60 * 60 * 1000).toISOString();
    const id = `del_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;

    const record: ConductorDelegationRecord = {
      id,
      schoolId: matchedDriver.schoolId,
      driverUserId: matchedDriver.displayUserId,
      driverName: matchedDriver.displayName || parsed.data.driverName,
      busId: parsed.data.busId,
      tripId: parsed.data.tripId || undefined,
      reason: parsed.data.reason,
      validUntil,
      status: 'active',
      grantedByUserId: caller.displayUserId,
      grantedByRole: caller.role,
      grantedByName: caller.displayName,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    store.conductorDelegations[id] = record;
    persistStore();

    appendAuditLog({
      schoolId: record.schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: 'conductor_delegation_granted',
      entityType: 'conductor_delegation',
      entityId: id,
      summary: `Granted temporary conductor QR permission to driver "${record.driverName}" (${record.driverUserId}) on bus ${record.busId} for ${durationHours}h. Reason: ${record.reason}`,
    });

    res.status(201).json({ delegation: record });
  });

  router.delete('/school/conductor-delegations/:id', requireAuth, (req, res) => {
    const caller = (req as AuthedRequest).authUser!;
    if (!canDelegateConductorRole(caller.role)) {
      res.status(403).json({
        error: 'Only an authorized Principal, School Owner, or Super Admin can revoke temporary conductor permissions.',
      });
      return;
    }
    const id = String(req.params.id || '').trim();
    const record = store.conductorDelegations[id];
    if (!record) {
      res.status(404).json({ error: 'Delegation record not found.' });
      return;
    }
    if (!assertSchoolMatch(caller, record.schoolId)) {
      res.status(403).json({ error: 'Cross-school access denied.' });
      return;
    }
    const nowIso = new Date().toISOString();
    record.status = 'revoked';
    record.revokedByUserId = caller.displayUserId;
    record.revokedAt = nowIso;
    record.updatedAt = nowIso;
    persistStore();

    appendAuditLog({
      schoolId: record.schoolId,
      actorUserId: caller.displayUserId,
      actorRole: caller.role,
      action: 'conductor_delegation_revoked',
      entityType: 'conductor_delegation',
      entityId: id,
      summary: `Revoked temporary conductor QR permission for driver "${record.driverName}" (${record.driverUserId}) on bus ${record.busId}.`,
    });

    res.json({ ok: true, delegation: record });
  });

  return router;
}
