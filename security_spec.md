# Security Specification — SafeRide India

## 1. Core Data Invariants
1. **Parent Data Isolation**: A parent may ONLY read students, attendance events, and notifications where their verified Firebase Auth `uid` is present in `parentUids`. They can never list unrelated students or other parents' records.
2. **No PII in QR Tokens**: `qr_tokens` documents store only opaque `tokenCode`, `studentId`, `busId`, and `status` (`active | revoked`). Student names, addresses, phone numbers, and grades never appear in QR payloads.
3. **Immutable Audit Trail**: `audit_logs` records can only be created with `actorUid == request.auth.uid` and `createdAt == request.time`, and can never be updated or deleted by any client.
4. **Role Escalation Prevention**: Only verified admins (`vikash1982choudhari@gmail.com` or existing `/admins/{uid}` docs) can create or mutate `/admins/{uid}`, `/schools/{schoolId}`, `/settings/{settingId}`, or staff assignments.
5. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps on create/update must equal `request.time`.
6. **Zero Orphan Writes & Strict Keys**: Every collection validates document IDs (`isValidId`) and enforces exact allowed keys via `hasAll` / `hasOnly` on create and `affectedKeys().hasOnly()` on update.

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read of `/students`
2. Unverified email spoof of admin email (`email_verified: false`) writing to `/buses`
3. Parent A attempting `list` query on `/students` without `parentUids` filter
4. Parent A attempting `get` on Student B (different `parentUids`)
5. Parent attempting to create a document in `/admins/{uid}` (role escalation)
6. Driver attempting to delete a `/students/{studentId}` record
7. Shadow update injecting `isVerified: true` into `/students/{studentId}`
8. Forged `actorUid` on `/audit_logs/{logId}` creation
9. Oversized document ID (`> 128` chars) in `/buses/{busId}`
10. Client-forged past timestamp in `/attendance_events/{eventId}.createdAt`
11. Modifying an existing `/audit_logs/{logId}` document
12. Conductor setting `qr_tokens` document with arbitrary PII field `studentPhone`
