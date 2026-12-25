import { useCallback, useEffect, useState } from 'react';
import {
  DEMO_SCHOOL_CODE,
  DEMO_SCHOOL_ID,
  DEMO_SCHOOL_NAME,
  DEMO_STORAGE_KEY,
} from '../config/demo.ts';
import {
  buildInitialDemoSchoolState,
  createDemoQrCode,
  type DemoSchoolState,
} from '../lib/demoData.ts';
import type { ScanValidationResult } from './useSchoolData.ts';
import type {
  AlertSeverity,
  AlertType,
  AttendanceEvent,
  AttendanceStage,
  Bus,
  EmergencyAlert,
  NotificationType,
  QrToken,
  ScanSource,
  Student,
  Trip,
} from '../types/models.ts';
import type { AppAuthRole, AuthUser } from '../lib/authClient.ts';

function loadInitialDemoState(): DemoSchoolState {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DemoSchoolState;
      if (parsed && parsed.school && Array.isArray(parsed.students) && Array.isArray(parsed.buses)) {
        return parsed;
      }
    }
  } catch {
    // Fallback to clean synthetic state
  }
  return buildInitialDemoSchoolState();
}

export function useDemoSchoolData(activeRole: AppAuthRole) {
  const [state, setState] = useState<DemoSchoolState>(() => loadInitialDemoState());

  useEffect(() => {
    try {
      localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota issues in restricted browsers
    }
  }, [state]);

  const appendLog = useCallback(
    (prev: DemoSchoolState, action: string, entityType: string, entityId: string, summary: string) => [
      {
        id: `demo_log_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        schoolId: DEMO_SCHOOL_ID,
        actorUid: `demo.${activeRole}`,
        actorEmail: `demo.${activeRole}@demo.invalid`,
        actorRole: activeRole,
        action,
        entityType,
        entityId,
        summary: `TEST DATA — ${summary}`,
        createdAt: new Date().toISOString(),
      },
      ...prev.auditLogs,
    ].slice(0, 120),
    [activeRole]
  );

  const resetDemoData = useCallback(() => {
    const fresh = buildInitialDemoSchoolState();
    setState(fresh);
    try {
      localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(fresh));
    } catch {
      // ignore
    }
  }, []);

  const refreshReferenceData = useCallback(async () => {
    // No-op in Demo Mode (state is local and already live)
  }, []);

  const writeAudit = useCallback(
    async (action: string, entityType: string, entityId: string, summary: string) => {
      setState((prev) => ({
        ...prev,
        auditLogs: appendLog(prev, action, entityType, entityId, summary),
      }));
    },
    [appendLog]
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
      const id = `demo_ntf_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      setState((prev) => ({
        ...prev,
        notifications: [
          {
            id,
            schoolId: DEMO_SCHOOL_ID,
            type: params.type,
            title: `${params.title} [TEST DATA]`,
            message: params.message,
            audience: params.audience,
            parentUids: params.parentUids || [],
            studentId: params.studentId,
            busId: params.busId,
            tripId: params.tripId,
            readByUids: [],
            createdAt: new Date().toISOString(),
          },
          ...prev.notifications,
        ].slice(0, 80),
      }));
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
      const id = `demo_alt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      setState((prev) => ({
        ...prev,
        alerts: [
          {
            id,
            schoolId: DEMO_SCHOOL_ID,
            type: params.type,
            severity: params.severity,
            busId: params.busId,
            tripId: params.tripId,
            studentId: params.studentId,
            reportedByUid: `demo.${params.reportedByRole || activeRole}`,
            reportedByName: params.reportedByName || `Demo ${activeRole}`,
            reportedByRole: params.reportedByRole || activeRole,
            message: `TEST DATA — ${params.message}`,
            lat: params.lat,
            lng: params.lng,
            status: 'open',
            createdAt: new Date().toISOString(),
          },
          ...prev.alerts,
        ],
        auditLogs: appendLog(prev, `alert_${params.type}`, 'emergency_alert', id, params.message),
      }));
    },
    [activeRole, appendLog]
  );

  const updateAlertStatus = useCallback(
    async (alert: EmergencyAlert, status: 'acknowledged' | 'resolved', note: string) => {
      setState((prev) => ({
        ...prev,
        alerts: prev.alerts.map((a) =>
          a.id === alert.id
            ? { ...a, status, resolutionNote: note, updatedAt: new Date().toISOString() }
            : a
        ),
        auditLogs: appendLog(
          prev,
          `alert_${status}`,
          'emergency_alert',
          alert.id,
          `${status.toUpperCase()}: ${note || alert.message}`
        ),
      }));
    },
    [appendLog]
  );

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
      const studentId = `demo_stu_${Date.now().toString(36)}`;
      const tokenId = `demo_qr_${studentId}`;
      const tokenCode = createDemoQrCode(input.fullName);
      setState((prev) => {
        const parent = prev.parents.find((p) => p.id === input.parentId);
        const newStudent: Student = {
          id: studentId,
          schoolId: DEMO_SCHOOL_ID,
          admissionNo: input.admissionNo.trim(),
          fullName: input.fullName.trim(),
          grade: input.grade.trim(),
          section: input.section.trim(),
          rollNo: input.rollNo?.trim() || '',
          bloodGroup: input.bloodGroup?.trim() || '',
          parentId: input.parentId,
          parentName: parent?.fullName || 'Demo Parent',
          parentPhone: parent?.phone || '+91 90000 00000',
          parentUids: parent?.uid ? [parent.uid] : [],
          busId: input.busId,
          routeId: input.routeId,
          pickupStopId: input.pickupStopId,
          dropStopId: input.dropStopId,
          qrTokenId: tokenId,
          status: 'active',
        };
        const newToken: QrToken = {
          id: tokenId,
          schoolId: DEMO_SCHOOL_ID,
          tokenCode,
          studentId,
          busId: input.busId,
          status: 'active',
          issuedByUid: 'demo.admin',
        };
        return {
          ...prev,
          students: [newStudent, ...prev.students],
          qrTokens: [newToken, ...prev.qrTokens],
          auditLogs: appendLog(
            prev,
            'student_created',
            'student',
            studentId,
            `Added demo student ${newStudent.fullName} with QR ${tokenCode}.`
          ),
        };
      });
    },
    [appendLog]
  );

  const updateStudent = useCallback(
    async (studentId: string, patch: Partial<Student>) => {
      setState((prev) => ({
        ...prev,
        students: prev.students.map((s) => (s.id === studentId ? { ...s, ...patch } : s)),
        auditLogs: appendLog(prev, 'student_updated', 'student', studentId, `Updated demo student record.`),
      }));
    },
    [appendLog]
  );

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
      const { student, newBusId, newRouteId, newPickupStopId, newDropStopId, effectiveMode, reason } = params;
      setState((prev) => {
        const bus = prev.buses.find((b) => b.id === newBusId);
        const stop = prev.stops.find((s) => s.id === newPickupStopId);
        return {
          ...prev,
          students: prev.students.map((s) =>
            s.id === student.id
              ? {
                  ...s,
                  busId: newBusId,
                  routeId: newRouteId,
                  pickupStopId: newPickupStopId,
                  dropStopId: newDropStopId,
                }
              : s
          ),
          qrTokens: prev.qrTokens.map((t) =>
            t.id === student.qrTokenId ? { ...t, busId: newBusId } : t
          ),
          studentAssignments: [
            {
              id: `demo_asg_${Date.now()}`,
              schoolId: DEMO_SCHOOL_ID,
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
              reason,
              changedByUid: `demo.${activeRole}`,
              createdAt: new Date().toISOString(),
            },
            ...prev.studentAssignments,
          ],
          notifications: [
            {
              id: `demo_ntf_${Date.now()}`,
              schoolId: DEMO_SCHOOL_ID,
              type: 'bus_changed',
              title: `Bus Updated for ${student.fullName} [TEST DATA]`,
              message: `Assigned to ${bus?.busNumber || newBusId} at ${stop?.name || 'updated stop'}. ${reason}`,
              audience: 'parent',
              parentUids: student.parentUids || [],
              studentId: student.id,
              busId: newBusId,
              readByUids: [],
              createdAt: new Date().toISOString(),
            },
            ...prev.notifications,
          ],
          auditLogs: appendLog(
            prev,
            'student_bus_reassigned',
            'student',
            student.id,
            `Reassigned ${student.fullName} to ${bus?.busNumber || newBusId}.`
          ),
        };
      });
    },
    [activeRole, appendLog]
  );

  const deleteStudent = useCallback(
    async (student: Student) => {
      setState((prev) => ({
        ...prev,
        students: prev.students.filter((s) => s.id !== student.id),
        qrTokens: prev.qrTokens.filter((t) => t.studentId !== student.id),
        auditLogs: appendLog(prev, 'student_deleted', 'student', student.id, `Deleted demo student ${student.fullName}.`),
      }));
    },
    [appendLog]
  );

  const regenerateQrToken = useCallback(
    async (student: Student) => {
      const newTokenId = `demo_qr_${student.id}_${Date.now().toString(36)}`;
      const tokenCode = createDemoQrCode(student.fullName);
      setState((prev) => ({
        ...prev,
        qrTokens: [
          {
            id: newTokenId,
            schoolId: DEMO_SCHOOL_ID,
            tokenCode,
            studentId: student.id,
            busId: student.busId,
            status: 'active' as const,
            issuedByUid: 'demo.admin',
          },
          ...prev.qrTokens.map((t) =>
            t.id === student.qrTokenId
              ? { ...t, status: 'revoked' as const, revokeReason: 'Rotated in demo mode' }
              : t
          ),
        ],
        students: prev.students.map((s) =>
          s.id === student.id ? { ...s, qrTokenId: newTokenId } : s
        ),
        auditLogs: appendLog(prev, 'qr_rotated', 'qr_token', newTokenId, `Rotated demo QR pass for ${student.fullName}.`),
      }));
    },
    [appendLog]
  );

  const revokeQrToken = useCallback(
    async (token: QrToken, reason: string) => {
      setState((prev) => ({
        ...prev,
        qrTokens: prev.qrTokens.map((t) =>
          t.id === token.id ? { ...t, status: 'revoked', revokeReason: reason } : t
        ),
        auditLogs: appendLog(prev, 'qr_revoked', 'qr_token', token.id, `Revoked demo QR ${token.tokenCode}: ${reason}`),
      }));
    },
    [appendLog]
  );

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
      const normalized = params.tokenCode.trim().toUpperCase();
      const tokenDoc = state.qrTokens.find((t) => t.tokenCode.toUpperCase() === normalized);
      if (!tokenDoc) {
        return {
          ok: false,
          status: 'rejected',
          title: 'Invalid QR Code Rejected [TEST DATA]',
          message: `Demo token "${normalized}" is not in the sample student registry.`,
        };
      }
      if (tokenDoc.status === 'revoked') {
        await createAlert({
          type: 'qr_issue',
          severity: 'high',
          busId: params.busId,
          tripId: params.tripId,
          studentId: tokenDoc.studentId,
          message: `Revoked demo QR ${tokenDoc.tokenCode} scanned during ${params.stage.replace('_', ' ')}.`,
          reportedByRole: params.scannedByRole,
          reportedByName: params.scannedByName,
        });
        return {
          ok: false,
          status: 'rejected',
          title: 'Revoked QR Token Rejected [TEST DATA]',
          message: `This sample pass is revoked (${tokenDoc.revokeReason || 'security hold'}).`,
        };
      }
      const student = state.students.find((s) => s.id === tokenDoc.studentId);
      if (!student) {
        return {
          ok: false,
          status: 'rejected',
          title: 'Student Not Found',
          message: 'Demo QR token does not match any active student.',
        };
      }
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
          title: 'Wrong Bus Alert [TEST DATA]',
          message: `${student.fullName} is assigned to a different demo bus.`,
          studentName: student.fullName,
        };
      }
      const eventId = `${params.tripId}_${student.id}_${params.stage}`;
      if (state.attendance.some((a) => a.id === eventId)) {
        return {
          ok: false,
          status: 'rejected',
          title: 'Duplicate Scan Blocked [TEST DATA]',
          message: `${student.fullName} already has a confirmed ${params.stage.replace('_', ' ')} scan on this trip.`,
          studentName: student.fullName,
        };
      }
      const expectedStopId = params.stage === 'student_drop' ? student.dropStopId : student.pickupStopId;
      const isWrongStop = params.stage === 'student_drop' && params.stopId !== expectedStopId;
      const finalStatus = isWrongStop ? 'warning_wrong_stop' : 'confirmed';
      const stopName = state.stops.find((s) => s.id === params.stopId)?.name || params.stopId;
      const stageLabels: Record<AttendanceStage, string> = {
        morning_boarding: 'Boarded Morning Bus',
        school_arrival: 'Arrived Safely at School',
        afternoon_boarding: 'Boarded Return Bus',
        student_drop: isWrongStop ? 'Dropped at Alternate Stop' : 'Safely Dropped at Stop',
      };

      const newEvent: AttendanceEvent = {
        id: eventId,
        schoolId: DEMO_SCHOOL_ID,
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
        scannedByUid: `demo.${params.scannedByRole}`,
        scannedByRole: params.scannedByRole,
        scannedByName: params.scannedByName,
        note: params.note || 'TEST DATA — Demo QR attendance scan',
        createdAt: new Date().toISOString(),
      };

      setState((prev) => ({
        ...prev,
        attendance: [newEvent, ...prev.attendance],
        notifications: [
          {
            id: `demo_ntf_${Date.now()}`,
            schoolId: DEMO_SCHOOL_ID,
            type: params.stage,
            title: `${student.fullName}: ${stageLabels[params.stage]} [TEST DATA]`,
            message: `Demo QR scan at ${stopName} by ${params.scannedByName}.`,
            audience: 'parent' as const,
            parentUids: student.parentUids || [],
            studentId: student.id,
            busId: params.busId,
            tripId: params.tripId,
            readByUids: [],
            createdAt: new Date().toISOString(),
          },
          ...prev.notifications,
        ].slice(0, 80),
        auditLogs: appendLog(
          prev,
          `attendance_${params.stage}`,
          'attendance_event',
          eventId,
          `${student.fullName} — ${stageLabels[params.stage]} at ${stopName}.`
        ),
      }));

      return {
        ok: true,
        status: finalStatus,
        title: `${stageLabels[params.stage]} [TEST DATA]`,
        message: `${student.fullName} verified at ${stopName}. Demo parent notification added.`,
        studentName: student.fullName,
      };
    },
    [state.qrTokens, state.students, state.attendance, state.stops, createAlert, appendLog]
  );

  const manualCorrectAttendance = useCallback(
    async (event: AttendanceEvent, newStatus: 'confirmed' | 'missing' | 'corrected', reason: string) => {
      setState((prev) => ({
        ...prev,
        attendance: prev.attendance.map((a) =>
          a.id === event.id
            ? { ...a, status: newStatus, scanSource: 'admin_correction', note: `TEST DATA — ${reason}` }
            : a
        ),
        auditLogs: appendLog(prev, 'attendance_manual_correction', 'attendance_event', event.id, `Override to ${newStatus}: ${reason}`),
      }));
    },
    [appendLog]
  );

  const addParent = useCallback(
    async (input: { fullName: string; phone: string; email?: string; address?: string }) => {
      const id = `demo_par_${Date.now().toString(36)}`;
      setState((prev) => ({
        ...prev,
        parents: [
          {
            id,
            schoolId: DEMO_SCHOOL_ID,
            fullName: input.fullName.trim(),
            phone: input.phone.trim(),
            email: input.email?.trim() || '',
            address: input.address?.trim() || '',
            preferredLanguage: 'en',
          },
          ...prev.parents,
        ],
        auditLogs: appendLog(prev, 'parent_created', 'parent', id, `Added demo parent ${input.fullName}.`),
      }));
    },
    [appendLog]
  );

  const deleteParent = useCallback(
    async (parentId: string) => {
      setState((prev) => ({
        ...prev,
        parents: prev.parents.filter((p) => p.id !== parentId),
        auditLogs: appendLog(prev, 'parent_deleted', 'parent', parentId, 'Removed demo parent record.'),
      }));
    },
    [appendLog]
  );

  const addBus = useCallback(
    async (input: { busNumber: string; registrationNo: string; capacity: number; model?: string; routeId?: string; driverId?: string; conductorId?: string }) => {
      const id = `demo_bus_${Date.now().toString(36)}`;
      setState((prev) => ({
        ...prev,
        buses: [
          {
            id,
            schoolId: DEMO_SCHOOL_ID,
            busNumber: input.busNumber.trim().toUpperCase(),
            registrationNo: input.registrationNo.trim().toUpperCase(),
            capacity: Number(input.capacity),
            model: input.model?.trim() || '',
            routeId: input.routeId || '',
            driverId: input.driverId || '',
            conductorId: input.conductorId || '',
            status: 'active',
          },
          ...prev.buses,
        ],
        auditLogs: appendLog(prev, 'bus_created', 'bus', id, `Added demo bus ${input.busNumber}.`),
      }));
    },
    [appendLog]
  );

  const updateBus = useCallback(async (busId: string, patch: Partial<Bus>) => {
    setState((prev) => ({
      ...prev,
      buses: prev.buses.map((b) => (b.id === busId ? { ...b, ...patch } : b)),
    }));
  }, []);

  const deleteBus = useCallback(
    async (busId: string) => {
      setState((prev) => ({
        ...prev,
        buses: prev.buses.filter((b) => b.id !== busId),
        auditLogs: appendLog(prev, 'bus_deleted', 'bus', busId, 'Removed demo bus.'),
      }));
    },
    [appendLog]
  );

  const addStop = useCallback(
    async (input: { code: string; name: string; landmark?: string; lat: number; lng: number; scheduledMorningTime?: string; scheduledAfternoonTime?: string }) => {
      const id = `demo_stop_${Date.now().toString(36)}`;
      setState((prev) => ({
        ...prev,
        stops: [
          ...prev.stops,
          {
            id,
            schoolId: DEMO_SCHOOL_ID,
            code: input.code.trim().toUpperCase(),
            name: input.name.trim(),
            landmark: input.landmark?.trim() || '',
            lat: Number(input.lat),
            lng: Number(input.lng),
            scheduledMorningTime: input.scheduledMorningTime || '',
            scheduledAfternoonTime: input.scheduledAfternoonTime || '',
          },
        ],
        auditLogs: appendLog(prev, 'stop_created', 'stop', id, `Added demo stop ${input.name}.`),
      }));
    },
    [appendLog]
  );

  const deleteStop = useCallback(
    async (stopId: string) => {
      setState((prev) => ({
        ...prev,
        stops: prev.stops.filter((s) => s.id !== stopId),
        auditLogs: appendLog(prev, 'stop_deleted', 'stop', stopId, 'Removed demo stop.'),
      }));
    },
    [appendLog]
  );

  const addRoute = useCallback(
    async (input: { code: string; name: string; shift: 'morning' | 'afternoon' | 'both'; stopIds: string[]; distanceKm?: number; estimatedMinutes?: number }) => {
      const id = `demo_route_${Date.now().toString(36)}`;
      setState((prev) => ({
        ...prev,
        routes: [
          ...prev.routes,
          {
            id,
            schoolId: DEMO_SCHOOL_ID,
            code: input.code.trim().toUpperCase(),
            name: input.name.trim(),
            shift: input.shift,
            stopIds: input.stopIds.slice(0, 30),
            distanceKm: Number(input.distanceKm || 0),
            estimatedMinutes: Number(input.estimatedMinutes || 0),
            status: 'active',
          },
        ],
        auditLogs: appendLog(prev, 'route_created', 'route', id, `Created demo route ${input.code}.`),
      }));
    },
    [appendLog]
  );

  const deleteRoute = useCallback(
    async (routeId: string) => {
      setState((prev) => ({
        ...prev,
        routes: prev.routes.filter((r) => r.id !== routeId),
        auditLogs: appendLog(prev, 'route_deleted', 'route', routeId, 'Removed demo route.'),
      }));
    },
    [appendLog]
  );

  const addStaffMember = useCallback(
    async (kind: 'driver' | 'conductor' | 'school_staff', data: Record<string, string>) => {
      const id = `demo_${kind.slice(0, 3)}_${Date.now().toString(36)}`;
      setState((prev) => ({
        ...prev,
        drivers:
          kind === 'driver'
            ? [{ id, schoolId: DEMO_SCHOOL_ID, fullName: data.fullName, phone: data.phone, licenseNo: data.licenseNo || 'DL-DEMO', status: 'active' }, ...prev.drivers]
            : prev.drivers,
        conductors:
          kind === 'conductor'
            ? [{ id, schoolId: DEMO_SCHOOL_ID, fullName: data.fullName, phone: data.phone, badgeNo: data.badgeNo || 'CND-DEMO', status: 'active' }, ...prev.conductors]
            : prev.conductors,
        staff:
          kind === 'school_staff'
            ? [{ id, schoolId: DEMO_SCHOOL_ID, fullName: data.fullName, phone: data.phone, designation: data.designation || 'Staff', gateName: data.gateName || 'Main Gate', status: 'active' }, ...prev.staff]
            : prev.staff,
        auditLogs: appendLog(prev, `${kind}_created`, kind, id, `Added demo ${kind}: ${data.fullName}.`),
      }));
    },
    [appendLog]
  );

  const createTrip = useCallback(
    async (input: { busId: string; routeId: string; driverId: string; conductorId: string; shift: 'morning' | 'afternoon'; tripDate: string; scheduledStart: string; scheduledEnd: string }) => {
      const id = `demo_trip_${Date.now().toString(36)}`;
      setState((prev) => ({
        ...prev,
        trips: [
          {
            id,
            schoolId: DEMO_SCHOOL_ID,
            ...input,
            status: 'scheduled',
            currentStopIndex: 0,
            notifiedKeys: [],
          },
          ...prev.trips,
        ],
        auditLogs: appendLog(prev, 'trip_scheduled', 'trip', id, `Scheduled demo ${input.shift} trip.`),
      }));
    },
    [appendLog]
  );

  const updateTrip = useCallback(async (tripId: string, patch: Partial<Trip>) => {
    setState((prev) => ({
      ...prev,
      trips: prev.trips.map((t) => (t.id === tripId ? { ...t, ...patch } : t)),
    }));
  }, []);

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
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          ...input,
          activeProvider: input.activeProvider || 'osm',
          routingProvider: input.routingProvider || 'osrm',
          updatedAt: new Date().toISOString(),
        },
        auditLogs: appendLog(
          prev,
          'map_provider_updated',
          'settings',
          'demo_map_config',
          `Switched demo map provider to ${(input.activeProvider || 'osm').toUpperCase()}.`
        ),
      }));
    },
    [appendLog]
  );

  // Synthetic user account management for Demo Mode UserAccountsView
  const addDemoAccount = useCallback((input: { userId: string; displayName: string; role: AppAuthRole; linkedEntityId?: string; phone?: string; email?: string }): AuthUser => {
    const now = new Date().toISOString();
    const created: AuthUser = {
      userId: input.userId,
      displayName: input.displayName,
      role: input.role,
      schoolId: DEMO_SCHOOL_ID,
      schoolName: DEMO_SCHOOL_NAME,
      schoolCode: DEMO_SCHOOL_CODE,
      status: 'active',
      linkedEntityId: input.linkedEntityId,
      phone: input.phone,
      email: input.email,
      mustChangePassword: false,
      hasActiveResetCode: false,
      createdAt: now,
      updatedAt: now,
    };
    setState((prev) => ({
      ...prev,
      demoAccounts: [created, ...prev.demoAccounts.filter((u) => u.userId.toLowerCase() !== created.userId.toLowerCase())],
      auditLogs: appendLog(prev, 'demo_account_created', 'user', created.userId, `Created demo ${created.role} account.`),
    }));
    return created;
  }, [appendLog]);

  const toggleDemoAccountStatus = useCallback((userId: string): AuthUser | null => {
    let updated: AuthUser | null = null;
    setState((prev) => ({
      ...prev,
      demoAccounts: prev.demoAccounts.map((u) => {
        if (u.userId !== userId) return u;
        updated = { ...u, status: u.status === 'active' ? 'suspended' : 'active', updatedAt: new Date().toISOString() };
        return updated;
      }),
    }));
    return updated;
  }, []);

  const deleteDemoAccount = useCallback((userId: string) => {
    setState((prev) => ({
      ...prev,
      demoAccounts: prev.demoAccounts.filter((u) => u.userId !== userId),
    }));
  }, []);

  return {
    role: activeRole,
    isAdminUser: activeRole === 'admin' || activeRole === 'principal' || activeRole === 'super_admin',
    loading: false,
    dataError: '',
    ...state,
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
    deleteParent,
    addBus,
    updateBus,
    deleteBus,
    addStop,
    deleteStop,
    addRoute,
    deleteRoute,
    addStaffMember,
    createTrip,
    updateTrip,
    saveMapSettings,
    resetDemoData,
    addDemoAccount,
    toggleDemoAccountStatus,
    deleteDemoAccount,
  };
}
