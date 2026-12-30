import { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, INITIAL_ADMIN_EMAIL, OperationType } from '../lib/firebase.ts';
import { generateOpaqueQrToken } from '../lib/seedData.ts';
import type {
  AlertSeverity,
  AlertType,
  AppNotification,
  AppSetting,
  AttendanceEvent,
  AttendanceStage,
  AuditLog,
  Bus,
  Conductor,
  Driver,
  EmergencyAlert,
  NotificationType,
  Parent,
  QrToken,
  Route,
  ScanSource,
  School,
  SchoolStaff,
  Stop,
  Student,
  StudentAssignment,
  Trip,
  UserRole,
} from '../types/models.ts';

export interface ScanValidationResult {
  ok: boolean;
  status: 'confirmed' | 'warning_wrong_stop' | 'rejected';
  title: string;
  message: string;
  studentName?: string;
}

const VALID_USER_ROLES = new Set<UserRole>([
  'super_admin',
  'school_owner',
  'principal',
  'admin',
  'teacher',
  'driver',
  'conductor',
  'school_staff',
  'parent',
]);

function extractValidRole(data: unknown): UserRole | null {
  if (!data || typeof data !== 'object') return null;
  const candidate = (data as Record<string, unknown>).role;
  return typeof candidate === 'string' && VALID_USER_ROLES.has(candidate as UserRole)
    ? (candidate as UserRole)
    : null;
}

export function useSchoolData(user: User | null, authReady: boolean, schoolId?: string) {
  const activeSchoolId = schoolId && schoolId !== 'platform' ? schoolId : 'school_primary';
  const [role, setRole] = useState<UserRole | null>(null);
  const [roleReady, setRoleReady] = useState(false);
  const [roleError, setRoleError] = useState('');
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dataError, setDataError] = useState('');

  const [school, setSchool] = useState<School | null>(null);
  const [settings, setSettings] = useState<AppSetting | null>(null);
  const [parents, setParents] = useState<Parent[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [conductors, setConductors] = useState<Conductor[]>([]);
  const [staff, setStaff] = useState<SchoolStaff[]>([]);
  const [buses, setBuses] = useState<Bus[]>([]);
  const [stops, setStops] = useState<Stop[]>([]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [qrTokens, setQrTokens] = useState<QrToken[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [attendance, setAttendance] = useState<AttendanceEvent[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [alerts, setAlerts] = useState<EmergencyAlert[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [studentAssignments, setStudentAssignments] = useState<StudentAssignment[]>([]);

  const uid = user?.uid ?? null;
  const email = user?.email ?? '';

  // Resolve user role authoritatively without defaulting missing profiles to any role
  useEffect(() => {
    if (!authReady) return;
    if (!uid) {
      setLoading(false);
      setIsAdminUser(false);
      setRole(null);
      setRoleError('');
      setRoleReady(true);
      return;
    }

    let cancelled = false;
    setRoleReady(false);
    setRoleError('');
    const adminEmailMatch = Boolean(user?.emailVerified && email === INITIAL_ADMIN_EMAIL);
    if (adminEmailMatch) {
      setIsAdminUser(true);
      setRole('admin');
      setRoleReady(true);
      return;
    }

    getDoc(doc(db, 'users', uid))
      .then((snap) => {
        if (cancelled) return;
        if (!snap || !snap.exists()) {
          setIsAdminUser(false);
          setRole(null);
          setRoleError('User profile is missing. Please ask your school administrator to configure your account.');
          setRoleReady(true);
          setLoading(false);
          return;
        }
        const fetchedRole = extractValidRole(snap.data());
        if (!fetchedRole) {
          setIsAdminUser(false);
          setRole(null);
          setRoleError('User role is missing or invalid in your profile. Please contact your school administrator.');
          setRoleReady(true);
          setLoading(false);
          return;
        }
        setRole(fetchedRole);
        setIsAdminUser(
          fetchedRole === 'admin' ||
            fetchedRole === 'principal' ||
            fetchedRole === 'school_owner' ||
            fetchedRole === 'super_admin'
        );
        setRoleError('');
        setRoleReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setIsAdminUser(false);
        setRole(null);
        setRoleError('Unable to verify your user role profile. Please check your connection and try again.');
        setRoleReady(true);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, uid, email, user?.emailVerified, user?.displayName, activeSchoolId]);

  // One-time load for reference collections & live listeners for real-time operational data
  useEffect(() => {
    if (!authReady || !uid || !roleReady || !role) return;
    setLoading(true);
    setDataError('');

    const unsubs: (() => void)[] = [];

    const loadReference = async () => {
      try {
        const [schoolsSnap, settingsSnap, stopsSnap, routesSnap, driversSnap, conductorsSnap] = await Promise.all([
          getDocs(query(collection(db, 'schools'), where('schoolId', '==', activeSchoolId), limit(1))),
          getDocs(query(collection(db, 'settings'), limit(5))),
          getDocs(query(collection(db, 'stops'), where('schoolId', '==', activeSchoolId), limit(100))),
          getDocs(query(collection(db, 'routes'), where('schoolId', '==', activeSchoolId), limit(50))),
          getDocs(query(collection(db, 'drivers'), where('schoolId', '==', activeSchoolId), limit(50))),
          getDocs(query(collection(db, 'conductors'), where('schoolId', '==', activeSchoolId), limit(50))),
        ]);
        if (!schoolsSnap.empty) {
          setSchool({ id: schoolsSnap.docs[0].id, ...(schoolsSnap.docs[0].data() as Omit<School, 'id'>) });
        }
        if (!settingsSnap.empty) {
          setSettings({ id: settingsSnap.docs[0].id, ...(settingsSnap.docs[0].data() as Omit<AppSetting, 'id'>) });
        }
        setStops(stopsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Stop, 'id'>) })));
        setRoutes(routesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Route, 'id'>) })));
        setDrivers(driversSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Driver, 'id'>) })));
        setConductors(conductorsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Conductor, 'id'>) })));

        if (isAdminUser) {
          const [parentsSnap, staffSnap, qrSnap, assignSnap] = await Promise.all([
            getDocs(query(collection(db, 'parents'), where('schoolId', '==', activeSchoolId), limit(100))),
            getDocs(query(collection(db, 'school_staff'), where('schoolId', '==', activeSchoolId), limit(50))),
            getDocs(query(collection(db, 'qr_tokens'), where('schoolId', '==', activeSchoolId), limit(150))),
            getDocs(query(collection(db, 'student_assignments'), where('schoolId', '==', activeSchoolId), limit(100))),
          ]);
          setParents(parentsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Parent, 'id'>) })));
          setStaff(staffSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SchoolStaff, 'id'>) })));
          setQrTokens(qrSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QrToken, 'id'>) })));
          setStudentAssignments(assignSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StudentAssignment, 'id'>) })));
        } else {
          const myParents = await getDocs(query(collection(db, 'parents'), where('uid', '==', uid), limit(5)));
          setParents(myParents.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Parent, 'id'>) })));
        }
      } catch (err) {
        setDataError(err instanceof Error ? err.message : 'Unable to load school transport data.');
      } finally {
        setLoading(false);
      }
    };

    loadReference();

    // Live listeners (strictly bounded, school-isolated, and role-scoped)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'settings'), limit(5)),
        (snap) => {
          if (!snap.empty) {
            setSettings({ id: snap.docs[0].id, ...(snap.docs[0].data() as Omit<AppSetting, 'id'>) });
          }
        },
        (err) => console.warn('Settings listener:', err.message)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'buses'), where('schoolId', '==', activeSchoolId), limit(50)),
        (snap) => setBuses(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Bus, 'id'>) }))),
        (err) => console.warn('Buses listener:', err.message)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'trips'), where('schoolId', '==', activeSchoolId), limit(60)),
        (snap) => setTrips(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Trip, 'id'>) }))),
        (err) => console.warn('Trips listener:', err.message)
      )
    );

    // Strictly isolated student query for non-admin parents
    const isSchoolStaffRole =
      isAdminUser || role === 'teacher' || role === 'driver' || role === 'conductor' || role === 'school_staff';
    const studentQuery = isSchoolStaffRole
      ? query(collection(db, 'students'), where('schoolId', '==', activeSchoolId), limit(150))
      : query(collection(db, 'students'), where('parentUids', 'array-contains', uid), limit(15));
    unsubs.push(
      onSnapshot(
        studentQuery,
        (snap) => setStudents(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Student, 'id'>) }))),
        (err) => console.warn('Students listener:', err.message)
      )
    );

    // Strictly isolated attendance query for parents
    const attendanceQuery = isSchoolStaffRole
      ? query(collection(db, 'attendance_events'), where('schoolId', '==', activeSchoolId), limit(150))
      : query(collection(db, 'attendance_events'), where('parentUids', 'array-contains', uid), limit(60));
    unsubs.push(
      onSnapshot(
        attendanceQuery,
        (snap) => setAttendance(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AttendanceEvent, 'id'>) }))),
        (err) => console.warn('Attendance listener:', err.message)
      )
    );

    // Strictly isolated notifications query for parents
    const notifQuery = isSchoolStaffRole
      ? query(collection(db, 'notifications'), where('schoolId', '==', activeSchoolId), limit(100))
      : query(collection(db, 'notifications'), where('parentUids', 'array-contains', uid), limit(40));
    unsubs.push(
      onSnapshot(
        notifQuery,
        (snap) => setNotifications(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AppNotification, 'id'>) }))),
        (err) => console.warn('Notifications listener:', err.message)
      )
    );

    if (isAdminUser) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'emergency_alerts'), where('schoolId', '==', activeSchoolId), limit(80)),
          (snap) => setAlerts(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<EmergencyAlert, 'id'>) }))),
          (err) => console.warn('Alerts listener:', err.message)
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'audit_logs'), where('schoolId', '==', activeSchoolId), limit(100)),
          (snap) => setAuditLogs(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }))),
          (err) => console.warn('Audit listener:', err.message)
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [authReady, uid, roleReady, isAdminUser, role, activeSchoolId]);

  const refreshReferenceData = useCallback(async () => {
    if (!uid) return;
    const [schoolsSnap, settingsSnap, stopsSnap, routesSnap, driversSnap, conductorsSnap] = await Promise.all([
      getDocs(query(collection(db, 'schools'), where('schoolId', '==', activeSchoolId), limit(1))),
      getDocs(query(collection(db, 'settings'), limit(5))),
      getDocs(query(collection(db, 'stops'), where('schoolId', '==', activeSchoolId), limit(100))),
      getDocs(query(collection(db, 'routes'), where('schoolId', '==', activeSchoolId), limit(50))),
      getDocs(query(collection(db, 'drivers'), where('schoolId', '==', activeSchoolId), limit(50))),
      getDocs(query(collection(db, 'conductors'), where('schoolId', '==', activeSchoolId), limit(50))),
    ]);
    if (!schoolsSnap.empty) {
      setSchool({ id: schoolsSnap.docs[0].id, ...(schoolsSnap.docs[0].data() as Omit<School, 'id'>) });
    }
    if (!settingsSnap.empty) {
      setSettings({ id: settingsSnap.docs[0].id, ...(settingsSnap.docs[0].data() as Omit<AppSetting, 'id'>) });
    }
    setStops(stopsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Stop, 'id'>) })));
    setRoutes(routesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Route, 'id'>) })));
    setDrivers(driversSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Driver, 'id'>) })));
    setConductors(conductorsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Conductor, 'id'>) })));
    if (isAdminUser) {
      const [parentsSnap, staffSnap, qrSnap, assignSnap] = await Promise.all([
        getDocs(query(collection(db, 'parents'), where('schoolId', '==', activeSchoolId), limit(100))),
        getDocs(query(collection(db, 'school_staff'), where('schoolId', '==', activeSchoolId), limit(50))),
        getDocs(query(collection(db, 'qr_tokens'), where('schoolId', '==', activeSchoolId), limit(150))),
        getDocs(query(collection(db, 'student_assignments'), where('schoolId', '==', activeSchoolId), limit(100))),
      ]);
      setParents(parentsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Parent, 'id'>) })));
      setStaff(staffSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SchoolStaff, 'id'>) })));
      setQrTokens(qrSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QrToken, 'id'>) })));
      setStudentAssignments(assignSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<StudentAssignment, 'id'>) })));
    }
  }, [uid, isAdminUser, activeSchoolId]);

  const writeAudit = useCallback(
    async (action: string, entityType: string, entityId: string, summary: string, actorRole?: string) => {
      if (!uid) return;
      try {
        const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await setDoc(doc(db, 'audit_logs', logId), {
          schoolId: activeSchoolId,
          actorUid: uid,
          actorEmail: email,
          actorRole: actorRole || role || 'unknown',
          action,
          entityType,
          entityId,
          summary: summary.slice(0, 295),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        console.warn('Audit log write skipped:', err);
      }
    },
    [uid, email, role]
  );

  const createNotification = useCallback(
    async (params: {
      type: NotificationType;
      title: string;
      message: string;
      audience: 'parent' | 'all_parents' | 'staff' | 'admin';
      parentUids?: string[];
      studentId?: string;
      busId?: string;
      tripId?: string;
    }) => {
      try {
        const id = `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await setDoc(doc(db, 'notifications', id), {
          schoolId: activeSchoolId,
          type: params.type,
          title: params.title.slice(0, 138),
          message: params.message.slice(0, 395),
          audience: params.audience,
          ...(params.parentUids && params.parentUids.length > 0 ? { parentUids: params.parentUids.slice(0, 4) } : {}),
          ...(params.studentId ? { studentId: params.studentId } : {}),
          ...(params.busId ? { busId: params.busId } : {}),
          ...(params.tripId ? { tripId: params.tripId } : {}),
          readByUids: [],
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'notifications');
      }
    },
    []
  );

  const createAlert = useCallback(
    async (params: {
      type: AlertType;
      severity: AlertSeverity;
      message: string;
      busId?: string;
      tripId?: string;
      studentId?: string;
      lat?: number;
      lng?: number;
      reportedByRole?: string;
      reportedByName?: string;
    }) => {
      if (!uid) return;
      const id = `alt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      try {
        await setDoc(doc(db, 'emergency_alerts', id), {
          schoolId: activeSchoolId,
          type: params.type,
          severity: params.severity,
          ...(params.busId ? { busId: params.busId } : {}),
          ...(params.tripId ? { tripId: params.tripId } : {}),
          ...(params.studentId ? { studentId: params.studentId } : {}),
          reportedByUid: uid,
          reportedByName: params.reportedByName || user?.displayName || email,
          reportedByRole: params.reportedByRole || role || 'unknown',
          message: params.message.slice(0, 355),
          ...(typeof params.lat === 'number' ? { lat: params.lat } : {}),
          ...(typeof params.lng === 'number' ? { lng: params.lng } : {}),
          status: 'open',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await writeAudit(`alert_${params.type}`, 'emergency_alert', id, params.message, params.reportedByRole);
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `emergency_alerts/${id}`);
      }
    },
    [uid, user?.displayName, email, role, writeAudit]
  );

  const updateAlertStatus = useCallback(
    async (alert: EmergencyAlert, status: 'acknowledged' | 'resolved', note: string) => {
      try {
        await updateDoc(doc(db, 'emergency_alerts', alert.id), {
          status,
          resolutionNote: note.slice(0, 235),
          updatedAt: serverTimestamp(),
        });
        await writeAudit(`alert_${status}`, 'emergency_alert', alert.id, `${status.toUpperCase()}: ${note || alert.message}`);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `emergency_alerts/${alert.id}`);
      }
    },
    [writeAudit]
  );

  // Add Student + Auto-issue Opaque QR Token
  const addStudent = useCallback(
    async (input: {
      admissionNo: string;
      fullName: string;
      grade: string;
      section: string;
      rollNo?: string;
      bloodGroup?: string;
      parentId: string;
      busId: string;
      routeId: string;
      pickupStopId: string;
      dropStopId: string;
    }) => {
      if (!uid) return;
      const parent = parents.find((p) => p.id === input.parentId);
      const studentId = `stu_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const tokenId = `qr_${studentId}`;
      const tokenCode = generateOpaqueQrToken(studentId);
      const batch = writeBatch(db);
      const ts = serverTimestamp();

      batch.set(doc(db, 'students', studentId), {
        schoolId: activeSchoolId,
        admissionNo: input.admissionNo.trim(),
        fullName: input.fullName.trim(),
        grade: input.grade.trim(),
        section: input.section.trim(),
        rollNo: (input.rollNo || '').trim(),
        bloodGroup: (input.bloodGroup || '').trim(),
        parentId: input.parentId,
        parentName: parent?.fullName || '',
        parentPhone: parent?.phone || '',
        parentUids: parent?.uid ? [parent.uid] : [],
        busId: input.busId,
        routeId: input.routeId,
        pickupStopId: input.pickupStopId,
        dropStopId: input.dropStopId,
        qrTokenId: tokenId,
        status: 'active',
        createdAt: ts,
        updatedAt: ts,
      });

      batch.set(doc(db, 'qr_tokens', tokenId), {
        schoolId: activeSchoolId,
        tokenCode,
        studentId,
        busId: input.busId,
        status: 'active',
        issuedByUid: uid,
        createdAt: ts,
        updatedAt: ts,
      });

      try {
        await batch.commit();
        await writeAudit('student_created', 'student', studentId, `Added student ${input.fullName} (${input.admissionNo}) with opaque QR token.`);
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `students/${studentId}`);
      }
    },
    [uid, parents, writeAudit, refreshReferenceData]
  );

  // Reassign Student Bus / Stop + Preserve History + Notify Parent
  const reassignStudentBus = useCallback(
    async (params: {
      student: Student;
      newBusId: string;
      newRouteId: string;
      newPickupStopId: string;
      newDropStopId: string;
      effectiveMode: 'immediate' | 'next_trip';
      reason: string;
    }) => {
      if (!uid) return;
      const { student, newBusId, newRouteId, newPickupStopId, newDropStopId, effectiveMode, reason } = params;
      const assignId = `sba_${Date.now()}`;
      const newBus = buses.find((b) => b.id === newBusId);
      const newStop = stops.find((s) => s.id === newPickupStopId);
      const batch = writeBatch(db);
      const ts = serverTimestamp();

      batch.set(doc(db, 'student_assignments', assignId), {
        schoolId: activeSchoolId,
        studentId: student.id,
        studentName: student.fullName,
        previousBusId: student.busId,
        newBusId,
        previousRouteId: student.routeId,
        newRouteId,
        previousPickupStopId: student.pickupStopId,
        newPickupStopId,
        previousDropStopId: student.dropStopId,
        newDropStopId,
        effectiveMode,
        reason: reason.slice(0, 235),
        changedByUid: uid,
        createdAt: ts,
      });

      batch.update(doc(db, 'students', student.id), {
        busId: newBusId,
        routeId: newRouteId,
        pickupStopId: newPickupStopId,
        dropStopId: newDropStopId,
        updatedAt: ts,
      });

      if (student.qrTokenId) {
        batch.update(doc(db, 'qr_tokens', student.qrTokenId), {
          busId: newBusId,
          updatedAt: ts,
        });
      }

      try {
        await batch.commit();
        await createNotification({
          type: 'bus_changed',
          title: `Bus Updated for ${student.fullName}`,
          message: `Assigned to ${newBus?.busNumber || newBusId} at ${newStop?.name || 'updated stop'} (${effectiveMode === 'immediate' ? 'effective immediately' : 'effective next trip'}). ${reason}`,
          audience: 'parent',
          parentUids: student.parentUids || [],
          studentId: student.id,
          busId: newBusId,
        });
        await writeAudit(
          'student_bus_reassigned',
          'student',
          student.id,
          `Reassigned ${student.fullName} to ${newBus?.busNumber || newBusId} (${effectiveMode}). Reason: ${reason}`
        );
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `students/${student.id}`);
      }
    },
    [uid, buses, stops, createNotification, writeAudit, refreshReferenceData]
  );

  const updateStudent = useCallback(
    async (studentId: string, patch: Partial<Student>) => {
      if (!uid) return;
      const existing = students.find((s) => s.id === studentId);
      const nextPayload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (patch.fullName !== undefined) nextPayload.fullName = patch.fullName.trim();
      if (patch.admissionNo !== undefined) nextPayload.admissionNo = patch.admissionNo.trim();
      if (patch.grade !== undefined) nextPayload.grade = patch.grade.trim();
      if (patch.section !== undefined) nextPayload.section = patch.section.trim();
      if (patch.status !== undefined) nextPayload.status = patch.status;

      let parentRelinked = false;
      if (patch.parentId !== undefined && patch.parentId !== existing?.parentId) {
        const nextParent = parents.find((p) => p.id === patch.parentId);
        nextPayload.parentId = patch.parentId;
        nextPayload.parentName = nextParent?.fullName || '';
        nextPayload.parentPhone = nextParent?.phone || '';
        nextPayload.parentUids = nextParent?.uid ? [nextParent.uid] : [];
        parentRelinked = true;
      }

      try {
        await updateDoc(doc(db, 'students', studentId), nextPayload);
        await writeAudit(
          parentRelinked ? 'student_parent_relinked' : 'student_updated',
          'student',
          studentId,
          parentRelinked
            ? `Re-linked student ${patch.fullName || existing?.fullName || studentId} to parent ${String(nextPayload.parentName || patch.parentId || '')}.`
            : `Updated student details for ${patch.fullName || existing?.fullName || studentId}.`
        );
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `students/${studentId}`);
      }
    },
    [uid, students, parents, writeAudit, refreshReferenceData]
  );

  const deleteStudent = useCallback(
    async (student: Student) => {
      try {
        await deleteDoc(doc(db, 'students', student.id));
        await writeAudit('student_deleted', 'student', student.id, `Removed student ${student.fullName} (${student.admissionNo}).`);
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `students/${student.id}`);
      }
    },
    [writeAudit]
  );

  const regenerateQrToken = useCallback(
    async (student: Student) => {
      if (!uid) return;
      const newTokenId = `qr_${student.id}_${Date.now().toString(36)}`;
      const newCode = generateOpaqueQrToken(student.id);
      const batch = writeBatch(db);
      const ts = serverTimestamp();

      if (student.qrTokenId) {
        batch.update(doc(db, 'qr_tokens', student.qrTokenId), {
          status: 'revoked',
          revokeReason: 'Rotated by administrator',
          updatedAt: ts,
        });
      }
      batch.set(doc(db, 'qr_tokens', newTokenId), {
        schoolId: activeSchoolId,
        tokenCode: newCode,
        studentId: student.id,
        busId: student.busId,
        status: 'active',
        issuedByUid: uid,
        createdAt: ts,
        updatedAt: ts,
      });
      batch.update(doc(db, 'students', student.id), {
        qrTokenId: newTokenId,
        updatedAt: ts,
      });

      try {
        await batch.commit();
        await writeAudit('qr_rotated', 'qr_token', newTokenId, `Rotated opaque QR token for ${student.fullName}.`);
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `qr_tokens/${newTokenId}`);
      }
    },
    [uid, writeAudit, refreshReferenceData]
  );

  const revokeQrToken = useCallback(
    async (token: QrToken, reason: string) => {
      try {
        await updateDoc(doc(db, 'qr_tokens', token.id), {
          status: 'revoked',
          revokeReason: reason.slice(0, 195),
          updatedAt: serverTimestamp(),
        });
        await writeAudit('qr_revoked', 'qr_token', token.id, `Revoked QR token ${token.tokenCode}: ${reason}`);
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `qr_tokens/${token.id}`);
      }
    },
    [writeAudit, refreshReferenceData]
  );

  // Full 6-check QR Security Verification + Attendance Write + Instant Parent Notification
  const verifyAndRecordQrScan = useCallback(
    async (params: {
      tokenCode: string;
      stage: AttendanceStage;
      tripId: string;
      busId: string;
      stopId: string;
      source: ScanSource;
      scannedByRole: 'conductor' | 'school_staff' | 'admin';
      scannedByName: string;
      note?: string;
    }): Promise<ScanValidationResult> => {
      if (!uid) return { ok: false, status: 'rejected', title: 'Sign-In Required', message: 'Authenticate before recording attendance.' };

      const normalized = params.tokenCode.trim().toUpperCase();
      // 1. Invalid token lookup
      const tokenDoc = qrTokens.find((t) => t.tokenCode.toUpperCase() === normalized);
      if (!tokenDoc) {
        return {
          ok: false,
          status: 'rejected',
          title: 'Invalid QR Code Rejected',
          message: `Token "${normalized}" is not recognized in the school registry.`,
        };
      }

      // 2. Revoked token rejection
      if (tokenDoc.status === 'revoked') {
        await createAlert({
          type: 'qr_issue',
          severity: 'high',
          busId: params.busId,
          tripId: params.tripId,
          studentId: tokenDoc.studentId,
          message: `Revoked QR token ${tokenDoc.tokenCode} presented during ${params.stage.replace('_', ' ')}.`,
          reportedByRole: params.scannedByRole,
          reportedByName: params.scannedByName,
        });
        return {
          ok: false,
          status: 'rejected',
          title: 'Revoked QR Token Rejected',
          message: `This pass was revoked (${tokenDoc.revokeReason || 'security hold'}). Request an updated pass from admin.`,
        };
      }

      const student = students.find((s) => s.id === tokenDoc.studentId);
      if (!student) {
        return {
          ok: false,
          status: 'rejected',
          title: 'Student Not Found',
          message: 'QR token does not map to an active student profile.',
        };
      }

      // 3. Wrong bus check
      if (student.busId !== params.busId && params.stage !== 'school_arrival') {
        await createAlert({
          type: 'qr_issue',
          severity: 'high',
          busId: params.busId,
          tripId: params.tripId,
          studentId: student.id,
          message: `Wrong bus scan: ${student.fullName} is assigned to another bus.`,
          reportedByRole: params.scannedByRole,
          reportedByName: params.scannedByName,
        });
        return {
          ok: false,
          status: 'rejected',
          title: 'Wrong Bus Alert',
          message: `${student.fullName} is NOT assigned to this bus. Please contact the transport desk immediately.`,
          studentName: student.fullName,
        };
      }

      // 3b. Wrong route check
      const tripDoc = trips.find((t) => t.id === params.tripId);
      if (
        tripDoc &&
        student.routeId &&
        tripDoc.routeId &&
        student.routeId !== tripDoc.routeId &&
        params.stage !== 'school_arrival'
      ) {
        await createAlert({
          type: 'qr_issue',
          severity: 'high',
          busId: params.busId,
          tripId: params.tripId,
          studentId: student.id,
          message: `Wrong route scan: ${student.fullName} is assigned to route ${student.routeId}, not trip route ${tripDoc.routeId}.`,
          reportedByRole: params.scannedByRole,
          reportedByName: params.scannedByName,
        });
        return {
          ok: false,
          status: 'rejected',
          title: 'Wrong Route Alert',
          message: `${student.fullName} is NOT assigned to this route. Please verify with the transport desk before boarding.`,
          studentName: student.fullName,
        };
      }

      // 4. Duplicate scan prevention (deterministic ID)
      const eventId = `${params.tripId}_${student.id}_${params.stage}`;
      const alreadyRecorded = attendance.some((a) => a.id === eventId);
      if (alreadyRecorded) {
        return {
          ok: false,
          status: 'rejected',
          title: 'Duplicate Scan Blocked',
          message: `${student.fullName} already has a confirmed ${params.stage.replace('_', ' ')} scan on this trip.`,
          studentName: student.fullName,
        };
      }

      // 5. Wrong stop drop-off warning
      const expectedStopId = params.stage === 'student_drop' ? student.dropStopId : student.pickupStopId;
      const isWrongStop = params.stage === 'student_drop' && params.stopId !== expectedStopId;
      const finalStatus = isWrongStop ? 'warning_wrong_stop' : 'confirmed';

      try {
        await setDoc(doc(db, 'attendance_events', eventId), {
          schoolId: activeSchoolId,
          tripId: params.tripId,
          studentId: student.id,
          studentName: student.fullName,
          busId: params.busId,
          stopId: params.stopId,
          expectedStopId,
          parentUids: student.parentUids || [],
          stage: params.stage,
          status: finalStatus,
          scanSource: params.source,
          qrTokenId: tokenDoc.id,
          scannedByUid: uid,
          scannedByRole: params.scannedByRole,
          scannedByName: params.scannedByName,
          note: (params.note || (isWrongStop ? 'Dropped at non-designated stop — parent notified.' : '')).slice(0, 235),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const stopName = stops.find((s) => s.id === params.stopId)?.name || params.stopId;
        const stageLabels: Record<AttendanceStage, string> = {
          morning_boarding: 'Boarded Morning Bus',
          school_arrival: 'Arrived Safely at School',
          afternoon_boarding: 'Boarded Return Bus',
          student_drop: isWrongStop ? 'Dropped at Alternate Stop' : 'Safely Dropped at Stop',
        };

        // 6. Instant parent notification
        await createNotification({
          type: params.stage,
          title: `${student.fullName}: ${stageLabels[params.stage]}`,
          message: `Verified via QR scan by ${params.scannedByName} at ${stopName}.${isWrongStop ? ' Warning: stop differs from designated drop stop.' : ''}`,
          audience: 'parent',
          parentUids: student.parentUids || [],
          studentId: student.id,
          busId: params.busId,
          tripId: params.tripId,
        });

        await writeAudit(
          `attendance_${params.stage}`,
          'attendance_event',
          eventId,
          `${student.fullName} — ${stageLabels[params.stage]} at ${stopName} (${params.source}).`,
          params.scannedByRole
        );

        return {
          ok: true,
          status: finalStatus,
          title: isWrongStop ? 'Recorded with Wrong Stop Warning' : stageLabels[params.stage],
          message: `${student.fullName} verified at ${stopName}. Parent notification sent.`,
          studentName: student.fullName,
        };
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `attendance_events/${eventId}`);
      }
    },
    [uid, qrTokens, students, trips, attendance, stops, createAlert, createNotification, writeAudit]
  );

  const manualCorrectAttendance = useCallback(
    async (event: AttendanceEvent, newStatus: 'confirmed' | 'missing' | 'corrected', reason: string) => {
      try {
        await updateDoc(doc(db, 'attendance_events', event.id), {
          status: newStatus,
          scanSource: 'admin_correction',
          note: reason.slice(0, 235),
          updatedAt: serverTimestamp(),
        });
        await writeAudit(
          'attendance_manual_correction',
          'attendance_event',
          event.id,
          `Manual override to ${newStatus} for ${event.studentName || event.studentId}: ${reason}`
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `attendance_events/${event.id}`);
      }
    },
    [writeAudit]
  );

  const addParent = useCallback(
    async (input: { fullName: string; phone: string; email?: string; address?: string }) => {
      const id = `par_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'parents', id), {
        schoolId: activeSchoolId,
        fullName: input.fullName.trim(),
        phone: input.phone.trim(),
        email: (input.email || '').trim(),
        address: (input.address || '').trim(),
        preferredLanguage: 'en',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await writeAudit('parent_created', 'parent', id, `Added parent ${input.fullName}.`);
      await refreshReferenceData();
    },
    [writeAudit, refreshReferenceData]
  );

  const addBus = useCallback(
    async (input: { busNumber: string; registrationNo: string; capacity: number; model?: string; routeId?: string; driverId?: string; conductorId?: string }) => {
      const id = `bus_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'buses', id), {
        schoolId: activeSchoolId,
        busNumber: input.busNumber.trim().toUpperCase(),
        registrationNo: input.registrationNo.trim().toUpperCase(),
        capacity: Number(input.capacity),
        model: (input.model || '').trim(),
        routeId: input.routeId || '',
        driverId: input.driverId || '',
        conductorId: input.conductorId || '',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await writeAudit('bus_created', 'bus', id, `Registered bus ${input.busNumber} (${input.registrationNo}).`);
    },
    [writeAudit]
  );

  const addStop = useCallback(
    async (input: { code: string; name: string; landmark?: string; lat: number; lng: number; scheduledMorningTime?: string; scheduledAfternoonTime?: string }) => {
      const id = `stop_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'stops', id), {
        schoolId: activeSchoolId,
        code: input.code.trim().toUpperCase(),
        name: input.name.trim(),
        landmark: (input.landmark || '').trim(),
        lat: Number(input.lat),
        lng: Number(input.lng),
        scheduledMorningTime: input.scheduledMorningTime || '',
        scheduledAfternoonTime: input.scheduledAfternoonTime || '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await writeAudit('stop_created', 'stop', id, `Added bus stop ${input.name} (${input.code}).`);
      await refreshReferenceData();
    },
    [writeAudit, refreshReferenceData]
  );

  const addRoute = useCallback(
    async (input: { code: string; name: string; shift: 'morning' | 'afternoon' | 'both'; stopIds: string[]; distanceKm?: number; estimatedMinutes?: number }) => {
      const id = `route_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'routes', id), {
        schoolId: activeSchoolId,
        code: input.code.trim().toUpperCase(),
        name: input.name.trim(),
        shift: input.shift,
        stopIds: input.stopIds.slice(0, 30),
        distanceKm: Number(input.distanceKm || 0),
        estimatedMinutes: Number(input.estimatedMinutes || 0),
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await writeAudit('route_created', 'route', id, `Created route ${input.code}: ${input.name}.`);
      await refreshReferenceData();
    },
    [writeAudit, refreshReferenceData]
  );

  const updateBus = useCallback(
    async (
      busId: string,
      patch: {
        busNumber?: string;
        registrationNo?: string;
        capacity?: number;
        model?: string;
        routeId?: string;
        driverId?: string;
        conductorId?: string;
        status?: Bus['status'];
      }
    ) => {
      const nextPayload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (patch.busNumber !== undefined) nextPayload.busNumber = patch.busNumber.trim().toUpperCase();
      if (patch.registrationNo !== undefined) nextPayload.registrationNo = patch.registrationNo.trim().toUpperCase();
      if (patch.capacity !== undefined) {
        const cap = Number(patch.capacity);
        if (!Number.isFinite(cap) || cap < 5 || cap > 120) {
          throw new Error('Bus capacity must be between 5 and 120 seats.');
        }
        nextPayload.capacity = cap;
      }
      if (patch.model !== undefined) nextPayload.model = patch.model.trim();
      if (patch.routeId !== undefined) nextPayload.routeId = patch.routeId.trim();
      if (patch.driverId !== undefined) nextPayload.driverId = patch.driverId.trim();
      if (patch.conductorId !== undefined) nextPayload.conductorId = patch.conductorId.trim();
      if (patch.status !== undefined) nextPayload.status = patch.status;
      try {
        await updateDoc(doc(db, 'buses', busId), nextPayload);
        await writeAudit('bus_updated', 'bus', busId, `Updated bus ${String(nextPayload.busNumber || busId)}.`);
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `buses/${busId}`);
      }
    },
    [writeAudit, refreshReferenceData]
  );

  const updateStop = useCallback(
    async (
      stopId: string,
      patch: {
        code?: string;
        name?: string;
        landmark?: string;
        lat?: number;
        lng?: number;
        scheduledMorningTime?: string;
        scheduledAfternoonTime?: string;
      }
    ) => {
      const nextPayload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (patch.code !== undefined) nextPayload.code = patch.code.trim().toUpperCase();
      if (patch.name !== undefined) nextPayload.name = patch.name.trim();
      if (patch.landmark !== undefined) nextPayload.landmark = patch.landmark.trim();
      if (patch.lat !== undefined) {
        const lat = Number(patch.lat);
        if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
          throw new Error('Latitude must be between -90 and 90.');
        }
        nextPayload.lat = lat;
      }
      if (patch.lng !== undefined) {
        const lng = Number(patch.lng);
        if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
          throw new Error('Longitude must be between -180 and 180.');
        }
        nextPayload.lng = lng;
      }
      if (patch.scheduledMorningTime !== undefined) nextPayload.scheduledMorningTime = patch.scheduledMorningTime.trim();
      if (patch.scheduledAfternoonTime !== undefined) nextPayload.scheduledAfternoonTime = patch.scheduledAfternoonTime.trim();
      try {
        await updateDoc(doc(db, 'stops', stopId), nextPayload);
        await writeAudit('stop_updated', 'stop', stopId, `Updated stop ${String(nextPayload.name || nextPayload.code || stopId)}.`);
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `stops/${stopId}`);
      }
    },
    [writeAudit, refreshReferenceData]
  );

  const updateRoute = useCallback(
    async (
      routeId: string,
      patch: {
        code?: string;
        name?: string;
        shift?: 'morning' | 'afternoon' | 'both';
        stopIds?: string[];
        distanceKm?: number;
        estimatedMinutes?: number;
        status?: 'active' | 'inactive';
      }
    ) => {
      const nextPayload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (patch.code !== undefined) nextPayload.code = patch.code.trim().toUpperCase();
      if (patch.name !== undefined) nextPayload.name = patch.name.trim();
      if (patch.shift !== undefined) nextPayload.shift = patch.shift;
      if (patch.stopIds !== undefined) nextPayload.stopIds = patch.stopIds.slice(0, 30);
      if (patch.distanceKm !== undefined) nextPayload.distanceKm = Math.max(0, Math.min(200, Number(patch.distanceKm) || 0));
      if (patch.estimatedMinutes !== undefined) nextPayload.estimatedMinutes = Math.max(0, Math.min(300, Number(patch.estimatedMinutes) || 0));
      if (patch.status !== undefined) nextPayload.status = patch.status;
      try {
        await updateDoc(doc(db, 'routes', routeId), nextPayload);
        await writeAudit('route_updated', 'route', routeId, `Updated route ${String(nextPayload.code || routeId)}.`);
        await refreshReferenceData();
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `routes/${routeId}`);
      }
    },
    [writeAudit, refreshReferenceData]
  );

  const addStaffMember = useCallback(
    async (kind: 'driver' | 'conductor' | 'school_staff', data: Record<string, string>) => {
      const colName = kind === 'driver' ? 'drivers' : kind === 'conductor' ? 'conductors' : 'school_staff';
      const id = `${kind.slice(0, 3)}_${Date.now().toString(36)}`;
      await setDoc(doc(db, colName, id), {
        schoolId: activeSchoolId,
        ...data,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await writeAudit(`${kind}_created`, kind, id, `Added ${kind.replace('_', ' ')}: ${data.fullName}.`);
      await refreshReferenceData();
    },
    [writeAudit, refreshReferenceData]
  );

  const createTrip = useCallback(
    async (input: { busId: string; routeId: string; driverId: string; conductorId: string; shift: 'morning' | 'afternoon'; tripDate: string; scheduledStart: string; scheduledEnd: string }) => {
      // Prevent overlapping trips for the same bus on the same date & shift
      const overlap = trips.some(
        (t) =>
          t.busId === input.busId &&
          t.tripDate === input.tripDate &&
          t.shift === input.shift &&
          t.status !== 'completed'
      );
      if (overlap) {
        throw new Error('This bus already has an active or scheduled trip for the selected date and shift.');
      }
      const id = `trip_${Date.now().toString(36)}`;
      await setDoc(doc(db, 'trips', id), {
        schoolId: activeSchoolId,
        ...input,
        status: 'scheduled',
        currentStopIndex: 0,
        notifiedKeys: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await writeAudit('trip_scheduled', 'trip', id, `Scheduled ${input.shift} trip for ${input.tripDate} (${input.scheduledStart}–${input.scheduledEnd}).`);
    },
    [trips, writeAudit]
  );

  const saveMapSettings = useCallback(
    async (input: {
      activeProvider?: 'osm' | 'google';
      defaultProvider?: 'osm' | 'google';
      routingProvider?: 'osrm' | 'google' | 'direct';
      osmTileUrl: string;
      osmAttribution: string;
      osrmBaseUrl: string;
      selfHostedTileMode?: boolean;
      selfHostedOsrmMode?: boolean;
      autoFallbackToOsm?: boolean;
      googleDailyLimit?: number;
      googleMonthlyLimit?: number;
      googleAlertThresholdPct?: number;
      gpsIntervalSec: number;
      staleThresholdSec: number;
    }) => {
      if (!uid) return;
      const activeProvider = input.activeProvider || 'osm';
      const routingProvider = input.routingProvider || 'osrm';
      await setDoc(doc(db, 'settings', 'map_config'), {
        activeProvider,
        defaultProvider: input.defaultProvider || 'osm',
        routingProvider,
        osmTileUrl: input.osmTileUrl.trim(),
        osmAttribution: input.osmAttribution.trim(),
        osrmBaseUrl: input.osrmBaseUrl.trim(),
        selfHostedTileMode: Boolean(input.selfHostedTileMode),
        selfHostedOsrmMode: Boolean(input.selfHostedOsrmMode),
        autoFallbackToOsm: input.autoFallbackToOsm ?? true,
        googleDailyLimit: Number(input.googleDailyLimit || 1000),
        googleMonthlyLimit: Number(input.googleMonthlyLimit || 25000),
        googleAlertThresholdPct: Number(input.googleAlertThresholdPct || 80),
        gpsIntervalSec: Number(input.gpsIntervalSec),
        staleThresholdSec: Number(input.staleThresholdSec),
        updatedByUid: uid,
        updatedAt: serverTimestamp(),
      });
      await writeAudit(
        'map_provider_updated',
        'settings',
        'map_config',
        `Set active map provider to ${activeProvider.toUpperCase()} with ${routingProvider.toUpperCase()} routing (auto-fallback: ${input.autoFallbackToOsm ?? true}).`
      );
      await refreshReferenceData();
    },
    [uid, writeAudit, refreshReferenceData]
  );

  return {
    role,
    roleReady,
    roleError,
    isAdminUser,
    loading,
    dataError,
    school,
    settings,
    parents,
    students,
    drivers,
    conductors,
    staff,
    buses,
    stops,
    routes,
    qrTokens,
    trips,
    attendance,
    notifications,
    alerts,
    auditLogs,
    studentAssignments,
    refreshReferenceData,
    writeAudit,
    createNotification,
    createAlert,
    updateAlertStatus,
    addStudent,
    updateStudent,
    reassignStudentBus,
    deleteStudent,
    regenerateQrToken,
    revokeQrToken,
    verifyAndRecordQrScan,
    manualCorrectAttendance,
    addParent,
    addBus,
    updateBus,
    addStop,
    updateStop,
    addRoute,
    updateRoute,
    addStaffMember,
    createTrip,
    saveMapSettings,
  };
}
