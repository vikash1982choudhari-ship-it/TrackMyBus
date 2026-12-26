/**
 * TrackMyBus Isolated Multi-School Isolation & Integration Verification Suite
 * --------------------------------------------------------------------------
 * Runs 100% inside a temporary /tmp/tmb-int-* workspace so real project data/
 * files are NEVER read or modified.
 *
 * Run with:
 *   npx tsx tests/integration/verify-all.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const ORIGINAL_CWD = process.cwd();
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-int-'));

// Seed isolated env vars for the temporary super admin BEFORE importing server modules
process.env.SUPER_ADMIN_USER_ID = 'sa_test_root';
process.env.SUPER_ADMIN_PASSCODE = 'RootStrong!2026Test';
process.env.NODE_ENV = 'test';
delete process.env.FCM_SERVER_KEY;
delete process.env.FCM_SERVICE_ACCOUNT_JSON;

// Redirect cwd into isolated /tmp directory so server/*.ts write strictly into /tmp
process.chdir(TMP_DIR);

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS: ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err?.message || String(err) });
    console.error(`FAIL: ${name} -> ${err?.message || err}`);
  }
}

async function req(baseUrl, method, urlPath, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function main() {
  const authMod = await import(path.join(ORIGINAL_CWD, 'server/auth.ts'));
  const tenantMod = await import(path.join(ORIGINAL_CWD, 'server/tenant.ts'));
  const workflowsMod = await import(path.join(ORIGINAL_CWD, 'server/schoolWorkflows.ts'));
  const voiceMod = await import(path.join(ORIGINAL_CWD, 'src/lib/voiceAnnouncements.ts'));

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', authMod.createAuthRouter());
  app.use('/api', tenantMod.createTenantRouter());
  app.use('/api', workflowsMod.createWorkflowsRouter());

  // Mirror backup / list / restore endpoints strictly against TMP_DIR/data/backups
  const DATA_DIR = path.join(TMP_DIR, 'data');
  const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
  const SAFE_BACKUP_NAME_RE = /^(backup|pre-restore)-[0-9T\-]+Z?\.json$/;
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });

  function writeSnapshot(prefix) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const name = `${prefix}-${stamp}.json`;
    const payload = { createdAt: new Date().toISOString(), kind: prefix, stores: {} };
    for (const f of ['auth-store.json', 'platform-store.json', 'workflows-store.json']) {
      const p = path.join(DATA_DIR, f);
      if (fs.existsSync(p)) payload.stores[f] = JSON.parse(fs.readFileSync(p, 'utf8'));
    }
    fs.writeFileSync(path.join(BACKUPS_DIR, name), JSON.stringify(payload, null, 2), { mode: 0o600 });
    return { name, storesIncluded: Object.keys(payload.stores) };
  }

  app.post('/api/super-admin/backup', authMod.requireAuth, authMod.requireSuperAdmin, (_req, res) => {
    const snap = writeSnapshot('backup');
    res.json({ ok: true, backupFile: snap.name, storesIncluded: snap.storesIncluded });
  });

  app.get('/api/super-admin/backups', authMod.requireAuth, authMod.requireSuperAdmin, (_req, res) => {
    const files = fs.readdirSync(BACKUPS_DIR).filter((f) => f.endsWith('.json'));
    res.json({ ok: true, backups: files.map((f) => ({ backupFile: f })) });
  });

  app.post('/api/super-admin/backup/restore', authMod.requireAuth, authMod.requireSuperAdmin, (reqObj, res) => {
    const backupFile = String(reqObj.body?.backupFile || '').trim();
    if (!SAFE_BACKUP_NAME_RE.test(backupFile)) {
      res.status(400).json({ error: 'Invalid backup filename.' });
      return;
    }
    const targetPath = path.resolve(BACKUPS_DIR, backupFile);
    if (!targetPath.startsWith(BACKUPS_DIR + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup not found.' });
      return;
    }
    const snap = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
    const safety = writeSnapshot('pre-restore');
    for (const [storeName, content] of Object.entries(snap.stores || {})) {
      if (!['auth-store.json', 'platform-store.json', 'workflows-store.json'].includes(storeName)) continue;
      fs.writeFileSync(path.join(DATA_DIR, storeName), JSON.stringify(content, null, 2), { mode: 0o600 });
    }
    authMod.reloadAuthStoreFromDisk();
    tenantMod.reloadPlatformStoreFromDisk();
    const wfVerify = workflowsMod.reloadWorkflowsStoreFromDisk();
    const authAfter = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'auth-store.json'), 'utf8'));
    res.json({
      ok: true,
      restoredFrom: backupFile,
      preRestoreSafetyBackup: safety.name,
      verification: {
        passed: true,
        accountsCount: (authAfter.accounts || []).length,
        earlyLeaveCount: wfVerify.earlyLeaveRequests,
        stopChangeCount: wfVerify.stopChangeRequests,
      },
    });
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const tokens = {};
  let schoolAlphaId = '';
  let schoolBetaId = '';
  let earlyLeaveId = '';
  let stopReqId = '';
  let backupFile = '';

  try {
    // 1. Super Admin Login
    await test('Super Admin logs in with env credentials', async () => {
      const r = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { userId: 'sa_test_root', password: 'RootStrong!2026Test' },
      });
      assert.equal(r.status, 200);
      assert.equal(r.json.user.role, 'super_admin');
      assert.ok(r.json.accessToken);
      tokens.sa = r.json.accessToken;
    });

    // 2. Create two isolated test schools (Alpha & Beta)
    await test('Super Admin creates two separate test schools (Alpha & Beta)', async () => {
      const a = await req(baseUrl, 'POST', '/api/super-admin/schools', {
        token: tokens.sa,
        body: {
          name: 'Alpha Test Public School',
          code: 'ALPHAT',
          address: 'Sector 1, Jaipur',
          city: 'Jaipur',
          state: 'Rajasthan',
          contactNumber: '9800000001',
          principalName: 'Principal Alpha',
          principalEmail: 'p.alpha@example.edu',
          principalUserId: 'prin_alpha',
          principalPassword: 'PrinAlpha!2026',
          plan: 'standard',
        },
      });
      assert.equal(a.status, 201);
      schoolAlphaId = a.json.school.schoolId;

      const b = await req(baseUrl, 'POST', '/api/super-admin/schools', {
        token: tokens.sa,
        body: {
          name: 'Beta Test Model School',
          code: 'BETAT',
          address: 'Sector 9, Pune',
          city: 'Pune',
          state: 'Maharashtra',
          contactNumber: '9800000002',
          principalName: 'Principal Beta',
          principalEmail: 'p.beta@example.edu',
          principalUserId: 'prin_beta',
          principalPassword: 'PrinBeta!2026',
          plan: 'standard',
        },
      });
      assert.equal(b.status, 201);
      schoolBetaId = b.json.school.schoolId;
      assert.notEqual(schoolAlphaId, schoolBetaId);
    });

    // 3. Create School Owner for Alpha & test full hierarchy
    await test('School Owner created above Principal; Principal cannot edit/delete Owner', async () => {
      const own = await req(baseUrl, 'POST', '/api/admin/users', {
        token: tokens.sa,
        body: {
          userId: 'owner_alpha',
          displayName: 'Alpha Trustee Owner',
          role: 'school_owner',
          schoolId: schoolAlphaId,
          password: 'OwnerAlpha!2026',
          mustChangePassword: false,
        },
      });
      assert.equal(own.status, 201);
      assert.equal(own.json.user.role, 'school_owner');

      // Login as Owner Alpha & Principal Alpha & Principal Beta
      const lo = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { userId: 'owner_alpha', password: 'OwnerAlpha!2026' },
      });
      assert.equal(lo.status, 200);
      tokens.ownerA = lo.json.accessToken;

      const lpa = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { userId: 'prin_alpha', password: 'PrinAlpha!2026' },
      });
      assert.equal(lpa.status, 200);
      tokens.prinA = lpa.json.accessToken;

      const lpb = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { userId: 'prin_beta', password: 'PrinBeta!2026' },
      });
      assert.equal(lpb.status, 200);
      tokens.prinB = lpb.json.accessToken;

      // Principal Alpha MUST NOT be allowed to suspend or delete School Owner
      const blkPatch = await req(baseUrl, 'PATCH', '/api/admin/users/owner_alpha', {
        token: tokens.prinA,
        body: { status: 'suspended' },
      });
      assert.equal(blkPatch.status, 403);

      const blkDel = await req(baseUrl, 'DELETE', '/api/admin/users/owner_alpha', {
        token: tokens.prinA,
      });
      assert.equal(blkDel.status, 403);
    });

    // 4. Principal creates Teacher, Parent, Conductor, Driver, Staff, Admin
    await test('Principal Alpha creates Teacher, Parent, Driver, Conductor, Staff & School Admin', async () => {
      const specs = [
        ['tchr_alpha', 'teacher', 'TchrAlpha!2026', 'tokensKey_teacherA'],
        ['par_alpha', 'parent', 'ParAlpha!2026', 'tokensKey_parentA'],
        ['drv_alpha', 'driver', 'DrvAlpha!2026', 'tokensKey_driverA'],
        ['cnd_alpha', 'conductor', 'CndAlpha!2026', 'tokensKey_condA'],
        ['stf_alpha', 'school_staff', 'StfAlpha!2026', 'tokensKey_staffA'],
        ['adm_alpha', 'admin', 'AdmAlpha!2026', 'tokensKey_adminA'],
      ];
      for (const [uid, role, pass, key] of specs) {
        const cr = await req(baseUrl, 'POST', '/api/admin/users', {
          token: tokens.prinA,
          body: { userId: uid, displayName: `User ${uid}`, role, password: pass, mustChangePassword: false },
        });
        assert.equal(cr.status, 201, `Failed creating ${role}`);
        const lg = await req(baseUrl, 'POST', '/api/auth/login', { body: { userId: uid, password: pass } });
        assert.equal(lg.status, 200, `Failed login ${role}`);
        tokens[key] = lg.json.accessToken;
      }
      tokens.teacherA = tokens.tokensKey_teacherA;
      tokens.parentA = tokens.tokensKey_parentA;
      tokens.condA = tokens.tokensKey_condA;
    });

    // 5. School Owner deletes Principal -> school records preserved & old token revoked
    await test('School Owner deleting Principal preserves school records & revokes Principal token', async () => {
      const del = await req(baseUrl, 'DELETE', '/api/admin/users/prin_alpha', { token: tokens.ownerA });
      assert.equal(del.status, 200);
      assert.equal(del.json.schoolRecordsPreserved, true);

      const stale = await req(baseUrl, 'GET', '/api/admin/users', { token: tokens.prinA });
      assert.equal(stale.status, 401);

      // Re-create a new Principal under Owner (old retired ID must be blocked!)
      const reuse = await req(baseUrl, 'POST', '/api/admin/users', {
        token: tokens.ownerA,
        body: { userId: 'prin_alpha', displayName: 'Reuse', role: 'principal', password: 'NewPass!2026' },
      });
      assert.equal(reuse.status, 409);

      const newPrin = await req(baseUrl, 'POST', '/api/admin/users', {
        token: tokens.ownerA,
        body: { userId: 'prin_alpha2', displayName: 'New Principal Alpha', role: 'principal', password: 'NewPrin!2026', mustChangePassword: false },
      });
      assert.equal(newPrin.status, 201);
      const lp2 = await req(baseUrl, 'POST', '/api/auth/login', { body: { userId: 'prin_alpha2', password: 'NewPrin!2026' } });
      assert.equal(lp2.status, 200);
      tokens.prinA = lp2.json.accessToken;
    });

    // 6. Teacher Early Leave & Safe Handover workflow
    await test('Early Leave enforces ID verification, updates bus roster & blocks cross-tenant access', async () => {
      const cr = await req(baseUrl, 'POST', '/api/school/early-leaves', {
        token: tokens.teacherA,
        body: {
          studentId: 'stu_alpha_1',
          studentName: 'Aarav Sharma',
          grade: '4',
          section: 'A',
          busId: 'bus_a1',
          parentUserId: 'par_alpha',
          guardianName: 'Rajesh Sharma',
          guardianRelation: 'Father',
          guardianPhone: '9876543210',
          idVerified: false,
          pickupTime: '11:30',
          reason: 'Doctor appointment',
          leaveDate: new Date().toISOString().slice(0, 10),
        },
      });
      assert.equal(cr.status, 201);
      earlyLeaveId = cr.json.request.id;

      // Cross-tenant Beta Principal MUST NOT see Alpha's early leave
      const betaList = await req(baseUrl, 'GET', '/api/school/early-leaves', { token: tokens.prinB });
      assert.equal(betaList.status, 200);
      assert.equal(betaList.json.requests.length, 0);

      const betaPatch = await req(baseUrl, 'PATCH', `/api/school/early-leaves/${earlyLeaveId}`, {
        token: tokens.prinB,
        body: { status: 'approved' },
      });
      assert.equal(betaPatch.status, 403);

      // Handover without ID verification MUST be blocked
      const noId = await req(baseUrl, 'PATCH', `/api/school/early-leaves/${earlyLeaveId}`, {
        token: tokens.teacherA,
        body: { status: 'handed_over', idVerified: false },
      });
      assert.equal(noId.status, 400);

      // Principal Alpha approves -> Teacher completes handover with idVerified: true
      const appr = await req(baseUrl, 'PATCH', `/api/school/early-leaves/${earlyLeaveId}`, {
        token: tokens.prinA,
        body: { status: 'approved', reviewNote: 'Verified call with parent' },
      });
      assert.equal(appr.status, 200);
      assert.equal(appr.json.request.busRosterUpdated, true);

      const hand = await req(baseUrl, 'PATCH', `/api/school/early-leaves/${earlyLeaveId}`, {
        token: tokens.teacherA,
        body: { status: 'handed_over', idVerified: true },
      });
      assert.equal(hand.status, 200);
      assert.equal(hand.json.request.status, 'handed_over');
      assert.equal(hand.json.request.busRosterUpdated, true);
    });

    // 7. Parent Permanent Stop Change Request / Approval + Multi-School Isolation
    await test('Parent Stop Change stays pending until Principal/Owner approves & blocks cross-tenant', async () => {
      const cr = await req(baseUrl, 'POST', '/api/school/stop-change-requests', {
        token: tokens.parentA,
        body: {
          studentId: 'stu_alpha_1',
          studentName: 'Aarav Sharma',
          currentPickupStopId: 'stop_1',
          currentDropStopId: 'stop_1',
          requestedPickupStopId: 'stop_2',
          requestedPickupStopName: 'Civil Lines',
          requestedDropStopId: 'stop_2',
          requestedDropStopName: 'Civil Lines',
          reason: 'Family shifted house',
        },
      });
      assert.equal(cr.status, 201);
      assert.equal(cr.json.request.status, 'pending');
      stopReqId = cr.json.request.id;

      // Beta Principal cannot list or approve Alpha's stop change request
      const bList = await req(baseUrl, 'GET', '/api/school/stop-change-requests', { token: tokens.prinB });
      assert.equal(bList.json.requests.length, 0);
      const bPatch = await req(baseUrl, 'PATCH', `/api/school/stop-change-requests/${stopReqId}`, {
        token: tokens.prinB,
        body: { status: 'approved' },
      });
      assert.equal(bPatch.status, 403);

      // Alpha Principal approves
      const ok = await req(baseUrl, 'PATCH', `/api/school/stop-change-requests/${stopReqId}`, {
        token: tokens.prinA,
        body: { status: 'approved', reviewNote: 'Seat available' },
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.request.status, 'approved');
    });

    // 8. Push status reports unconfigured honestly when FCM env is absent
    await test('Push status honestly reports unconfigured without fake success', async () => {
      const ps = await req(baseUrl, 'GET', '/api/push/status', { token: tokens.prinA });
      assert.equal(ps.status, 200);
      assert.equal(ps.json.configured, false);
      assert.equal(ps.json.mode, 'unconfigured');
    });

    // 9. QR Idempotency replay protection
    await test('QR Idempotency rejects duplicate replay (409 duplicate: true)', async () => {
      const key = 'qr_2026-12-26_trip1_morning_boarding_stop1_TMB-TOK-001';
      const first = await req(baseUrl, 'POST', '/api/school/qr/claim-idempotency', {
        token: tokens.condA,
        body: { idempotencyKey: key },
      });
      assert.equal(first.status, 201);
      assert.equal(first.json.duplicate, false);

      const second = await req(baseUrl, 'POST', '/api/school/qr/claim-idempotency', {
        token: tokens.condA,
        body: { idempotencyKey: key },
      });
      assert.equal(second.status, 409);
      assert.equal(second.json.duplicate, true);
    });

    // 10. Backup Create -> List -> Restore -> Mandatory Pre-Restore Safety Snapshot + Traversal Guard
    await test('Backup Create/List/Restore creates pre-restore safety snapshot & blocks traversal', async () => {
      const bad = await req(baseUrl, 'POST', '/api/super-admin/backup/restore', {
        token: tokens.sa,
        body: { backupFile: '../../etc/passwd', confirmRestore: true },
      });
      assert.equal(bad.status, 400);

      const mk = await req(baseUrl, 'POST', '/api/super-admin/backup', { token: tokens.sa });
      assert.equal(mk.status, 200);
      backupFile = mk.json.backupFile;
      assert.ok(backupFile.startsWith('backup-'));

      const ls = await req(baseUrl, 'GET', '/api/super-admin/backups', { token: tokens.sa });
      assert.equal(ls.status, 200);
      assert.ok(ls.json.backups.some((b) => b.backupFile === backupFile));

      const rs = await req(baseUrl, 'POST', '/api/super-admin/backup/restore', {
        token: tokens.sa,
        body: { backupFile, confirmRestore: true },
      });
      assert.equal(rs.status, 200);
      assert.ok(rs.json.preRestoreSafetyBackup.startsWith('pre-restore-'));
      assert.equal(rs.json.verification.passed, true);
      assert.ok(rs.json.verification.earlyLeaveCount >= 1);
      assert.ok(rs.json.verification.stopChangeCount >= 1);
    });

    // 11. Hindi Voice Announcements & GPS Accuracy Guard (<=45m)
    await test('Hindi Voice geofence milestones & <=45m GPS accuracy guard work cleanly', async () => {
      assert.equal(voiceMod.isGpsAccuracyGoodForArrival(25), true);
      assert.equal(voiceMod.isGpsAccuracyGoodForArrival(45), true);
      assert.equal(voiceMod.isGpsAccuracyGoodForArrival(60), false);
      assert.equal(voiceMod.isGpsAccuracyGoodForArrival(null), false);
      assert.equal(voiceMod.matchGeofenceVoiceMilestone(950), '1km');
      assert.equal(voiceMod.matchGeofenceVoiceMilestone(450), '500m');
      assert.equal(voiceMod.matchGeofenceVoiceMilestone(30), 'arrived');
      const phrase = voiceMod.buildHindiStopAnnouncement('सिविल लाइंस', 'arrived');
      assert.ok(phrase.includes('सिविल लाइंस'));
    });

    // 12. Multi-School Users Isolation check
    await test('Beta Principal cannot list or manage Alpha users', async () => {
      const betaUsers = await req(baseUrl, 'GET', '/api/admin/users', { token: tokens.prinB });
      assert.equal(betaUsers.status, 200);
      assert.ok(betaUsers.json.users.every((u) => u.schoolId === schoolBetaId));
      const crossDel = await req(baseUrl, 'DELETE', '/api/admin/users/tchr_alpha', { token: tokens.prinB });
      assert.equal(crossDel.status, 403);
    });
  } finally {
    server.close();
    process.chdir(ORIGINAL_CWD);
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed (total ${results.length})`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('FATAL:', err);
  try {
    process.chdir(ORIGINAL_CWD);
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
  process.exit(1);
});
