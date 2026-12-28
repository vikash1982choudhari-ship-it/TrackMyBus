/**
 * TrackMyBus Firestore Rules Audit, Two-School Isolation, FCM HTTP v1 & Android Wiring Suite
 * -------------------------------------------------------------------------------------------
 * Runs 100% locally in isolated /tmp workspaces. NEVER touches real data/ or live Firestore.
 *
 * Run with:
 *   npx tsx tests/integration/verify-firestore-rules.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import express from 'express';

const ORIGINAL_CWD = process.cwd();
const RULES_PATH = path.join(ORIGINAL_CWD, 'firestore.rules');
const results = [];
const warnings = [];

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

function extractMatchBlock(rulesText, collectionPath) {
  const escaped = collectionPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`match\\s+/${escaped}/\\{[^}]+\\}\\s*\\{`);
  const m = re.exec(rulesText);
  if (!m) return null;
  let depth = 0;
  let start = m.index + m[0].length - 1;
  for (let i = start; i < rulesText.length; i++) {
    if (rulesText[i] === '{') depth++;
    else if (rulesText[i] === '}') {
      depth--;
      if (depth === 0) return rulesText.slice(m.index, i + 1);
    }
  }
  return null;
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

async function runFirestoreStaticAudit() {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');

  await test('Firestore rules use v2, balanced braces, global default-deny & zero "if true"', async () => {
    assert.ok(/rules_version\s*=\s*'2'\s*;/.test(rules), 'rules_version v2 missing');
    assert.ok(
      /match\s+\/\{document=\*\*\}\s*\{\s*allow\s+read,\s*write:\s*if\s+false;\s*\}/.test(rules),
      'Global default-deny rule missing'
    );
    assert.ok(!/allow\s+[^;]+:\s*if\s+true\s*;/.test(rules), 'Unsafe allow ...: if true found!');

    let open = 0;
    let close = 0;
    for (const ch of rules) {
      if (ch === '{') open++;
      if (ch === '}') close++;
    }
    assert.equal(open, close, `Unbalanced braces: {=${open}, }=${close}`);
  });

  await test('All 27 tenant-scoped collections exist and enforce cross-school scoping', async () => {
    const tenantCollections = [
      'schools',
      'principals',
      'school_users',
      'retired_user_ids',
      'school_settings',
      'school_subscriptions',
      'users',
      'parents',
      'students',
      'drivers',
      'conductors',
      'school_staff',
      'buses',
      'stops',
      'routes',
      'qr_tokens',
      'trips',
      'gps_locations',
      'attendance_events',
      'notifications',
      'emergency_alerts',
      'student_assignments',
      'bus_assignments',
      'audit_logs',
      'early_leave_requests',
      'stop_change_requests',
      'push_tokens',
    ];

    for (const col of tenantCollections) {
      const block = extractMatchBlock(rules, col);
      assert.ok(block, `Missing match block for /${col}`);
      const hasSchoolScope =
        block.includes('belongsToMySchool') ||
        block.includes('getUserSchoolId()') ||
        (col === 'push_tokens' && block.includes('belongsToMySchool') && block.includes('existing().uid == request.auth.uid'));
      assert.ok(hasSchoolScope, `Collection /${col} lacks school isolation check!`);
    }
  });

  await test('Hierarchy, retired IDs, early leave, stop change & push token rules hardened', async () => {
    const suBlock = extractMatchBlock(rules, 'school_users');
    assert.ok(suBlock.includes('isSchoolOwnerOrSuper()'), 'school_users missing school_owner rule');
    assert.ok(suBlock.includes("'school_owner', 'principal'"), 'principal must be blocked from modifying principal/school_owner');

    const retiredBlock = extractMatchBlock(rules, 'retired_user_ids');
    assert.ok(/allow\s+update,\s*delete:\s*if\s+false;/.test(retiredBlock), 'retired_user_ids must be immutable');
    assert.ok(suBlock.includes('isUserIdNotRetired('), 'school_users create must check isUserIdNotRetired');

    const elBlock = extractMatchBlock(rules, 'early_leave_requests');
    assert.ok(elBlock.includes("incoming().idVerified == true"), 'early_leave handover must require idVerified == true');
    assert.ok(/allow\s+delete:\s*if\s+false;/.test(elBlock), 'early_leave_requests delete must be forbidden');

    const scBlock = extractMatchBlock(rules, 'stop_change_requests');
    assert.ok(scBlock.includes("incoming().status == 'pending'"), 'stop_change create must start pending');
    assert.ok(scBlock.includes('isAdmin() && belongsToMySchool(existing().schoolId)'), 'stop_change update must require same-school admin');

    const ptBlock = extractMatchBlock(rules, 'push_tokens');
    assert.ok(ptBlock.includes('allow list: if isSuperAdmin();'), 'push_tokens list must be super_admin only');
    assert.ok(ptBlock.includes('existing().uid == request.auth.uid'), 'push_tokens get must be owner only');

    // Hardened /settings and /admins rules verification
    const settingsBlockHard = extractMatchBlock(rules, 'settings');
    assert.ok(settingsBlockHard.includes('isSuperAdmin()') && !settingsBlockHard.includes('isAdmin()'), '/settings writes must be strictly isSuperAdmin()');

    const adminsBlockHard = extractMatchBlock(rules, 'admins');
    assert.ok(adminsBlockHard.includes('resource.data.schoolId == getUserSchoolId()'), '/admins list must be scoped to same school or isSuperAdmin()');
    assert.ok(adminsBlockHard.includes('belongsToMySchool(existing().schoolId)'), '/admins get must enforce same-school isolation');
  });

  // Record honest review advisories for non-tenant collections (should now be 0!)
  const settingsBlock = extractMatchBlock(rules, 'settings');
  if (settingsBlock && settingsBlock.includes('isAdmin()') && !settingsBlock.includes('isSuperAdmin()')) {
    warnings.push('Advisory: /settings allow create, update currently permits any isAdmin().');
  }
  const adminsBlock = extractMatchBlock(rules, 'admins');
  if (adminsBlock && adminsBlock.includes('allow list: if isAdmin();')) {
    warnings.push('Advisory: /admins allow list permits any isAdmin().');
  }
}

async function runTwoSchoolBackendIsolation() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-iso-'));
  process.env.SUPER_ADMIN_USER_ID = 'sa_iso_root';
  process.env.SUPER_ADMIN_PASSCODE = 'IsoRoot!2026Strong';
  process.env.NODE_ENV = 'test';
  delete process.env.FCM_SERVER_KEY;
  delete process.env.FCM_SERVICE_ACCOUNT_JSON;

  process.chdir(tmpDir);
  let server;
  try {
    const authMod = await import(path.join(ORIGINAL_CWD, 'server/auth.ts'));
    const tenantMod = await import(path.join(ORIGINAL_CWD, 'server/tenant.ts'));
    const workflowsMod = await import(path.join(ORIGINAL_CWD, 'server/schoolWorkflows.ts'));
    const gpsMod = await import(path.join(ORIGINAL_CWD, 'server/gpsRelay.ts'));

    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use('/api', authMod.createAuthRouter());
    app.use('/api', tenantMod.createTenantRouter());
    app.use('/api', workflowsMod.createWorkflowsRouter());
    app.use('/api', gpsMod.createGpsRelayHub().router);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    await test('Two-school runtime isolation (Alpha vs Beta) across users, GPS, workflows & push tokens', async () => {
      const saLogin = await req(baseUrl, 'POST', '/api/auth/login', {
        body: { userId: 'sa_iso_root', password: 'IsoRoot!2026Strong' },
      });
      assert.equal(saLogin.status, 200);
      const saTok = saLogin.json.accessToken;

      const sA = await req(baseUrl, 'POST', '/api/super-admin/schools', {
        token: saTok,
        body: {
          name: 'Alpha Isolation School',
          code: 'ISOA',
          address: 'Sector 1, Jaipur',
          city: 'Jaipur',
          state: 'Rajasthan',
          contactNumber: '9800000011',
          principalName: 'P Alpha',
          principalEmail: 'pa@iso.edu',
          principalUserId: 'iso_prin_a',
          principalPassword: 'IsoPrinA!2026',
          plan: 'standard',
        },
      });
      assert.equal(sA.status, 201, JSON.stringify(sA.json));
      const schA = sA.json.school.schoolId;

      const sB = await req(baseUrl, 'POST', '/api/super-admin/schools', {
        token: saTok,
        body: {
          name: 'Beta Isolation School',
          code: 'ISOB',
          address: 'Sector 2, Indore',
          city: 'Indore',
          state: 'MP',
          contactNumber: '9800000022',
          principalName: 'P Beta',
          principalEmail: 'pb@iso.edu',
          principalUserId: 'iso_prin_b',
          principalPassword: 'IsoPrinB!2026',
          plan: 'standard',
        },
      });
      assert.equal(sB.status, 201, JSON.stringify(sB.json));
      const schB = sB.json.school.schoolId;

      const ownA = await req(baseUrl, 'POST', '/api/admin/users', {
        token: saTok,
        body: { userId: 'iso_owner_a', displayName: 'Owner A', role: 'school_owner', schoolId: schA, password: 'IsoOwnerA!2026', mustChangePassword: false },
      });
      assert.equal(ownA.status, 201);

      const tokOwnerA = (await req(baseUrl, 'POST', '/api/auth/login', { body: { userId: 'iso_owner_a', password: 'IsoOwnerA!2026' } })).json.accessToken;
      const tokPrinA = (await req(baseUrl, 'POST', '/api/auth/login', { body: { userId: 'iso_prin_a', password: 'IsoPrinA!2026' } })).json.accessToken;
      const tokPrinB = (await req(baseUrl, 'POST', '/api/auth/login', { body: { userId: 'iso_prin_b', password: 'IsoPrinB!2026' } })).json.accessToken;

      // Principal Alpha CANNOT escalate or create school_owner
      const esc = await req(baseUrl, 'POST', '/api/admin/users', {
        token: tokPrinA,
        body: { userId: 'fake_owner', displayName: 'Fake', role: 'school_owner', password: 'FakePass!2026' },
      });
      assert.equal(esc.status, 403);

      // Register push token for Alpha, then confirm Beta cannot trigger push to Alpha devices
      const ptA = await req(baseUrl, 'POST', '/api/push/register-token', {
        token: tokPrinA,
        body: { token: 'synthetic_alpha_fcm_token_00001', platform: 'android', deviceLabel: 'Alpha Test Phone' },
      });
      assert.equal(ptA.status, 201, `register-token: ${JSON.stringify(ptA.json)}`);

      const betaPush = await req(baseUrl, 'POST', '/api/push/dispatch', {
        token: tokPrinB,
        body: {
          category: 'delay',
          title: 'Cross-school test',
          body: 'Should not reach Alpha devices',
          targetUserIds: ['iso_prin_a'],
        },
      });
      assert.ok(
        betaPush.status === 403 || (betaPush.status === 200 && betaPush.json?.dispatch?.deviceCount === 0),
        `Beta leaked Alpha push tokens! status=${betaPush.status} body=${JSON.stringify(betaPush.json)}`
      );

      // School Owner CAN post GPS update (verifying WRITE_ALLOWED_ROLES fix!)
      const gpsOwner = await req(baseUrl, 'POST', '/api/gps/update', {
        token: tokOwnerA,
        body: {
          schoolId: schA,
          busId: 'bus_iso_a1',
          tripId: 'trip_iso_a1',
          gpsSource: 'device_gps',
          lat: 26.9124,
          lng: 75.7873,
          speedKmh: 28,
          accuracyMeters: 12,
        },
      });
      assert.equal(gpsOwner.status, 200, `gpsOwner: ${JSON.stringify(gpsOwner.json)}`);

      // Beta Principal attempting to read Alpha GPS state MUST NOT receive Alpha bus
      const betaGps = await req(baseUrl, 'GET', `/api/gps/state?schoolId=${encodeURIComponent(schA)}`, {
        token: tokPrinB,
      });
      assert.ok(
        betaGps.status === 403 || (betaGps.status === 200 && !(betaGps.json?.buses?.bus_iso_a1)),
        `Beta accessed Alpha GPS state! status=${betaGps.status}`
      );

      // Beta Principal attempting to delete Alpha Principal MUST return 403
      const crossDel = await req(baseUrl, 'DELETE', '/api/admin/users/iso_prin_a', { token: tokPrinB });
      assert.equal(crossDel.status, 403);

      // Early leave cross-school isolation
      const elA = await req(baseUrl, 'POST', '/api/school/early-leaves', {
        token: tokPrinA,
        body: {
          studentId: 'stu_a1',
          studentName: 'Alpha Student',
          guardianName: 'Guardian A',
          guardianRelation: 'Mother',
          guardianPhone: '9800011122',
          idVerified: true,
          pickupTime: '12:00',
          reason: 'Clinic visit',
          leaveDate: new Date().toISOString().slice(0, 10),
        },
      });
      assert.equal(elA.status, 201);
      const betaElList = await req(baseUrl, 'GET', '/api/school/early-leaves', { token: tokPrinB });
      assert.equal(betaElList.status, 200);
      assert.equal(betaElList.json.requests.length, 0);
      const betaElPatch = await req(baseUrl, 'PATCH', `/api/school/early-leaves/${elA.json.request.id}`, {
        token: tokPrinB,
        body: { status: 'approved' },
      });
      assert.equal(betaElPatch.status, 403);

      // Temporary Conductor Delegation: Principal-only, same-school active driver only, audit logged, revocable
      const drvA = await req(baseUrl, 'POST', '/api/admin/users', {
        token: tokPrinA,
        body: { userId: 'iso_drv_a', displayName: 'Driver Alpha', role: 'driver', password: 'IsoDrvA!2026', mustChangePassword: false },
      });
      assert.equal(drvA.status, 201);
      const tokDrvA = (await req(baseUrl, 'POST', '/api/auth/login', { body: { userId: 'iso_drv_a', password: 'IsoDrvA!2026' } })).json.accessToken;

      // Driver cannot self-grant delegation
      const selfDel = await req(baseUrl, 'POST', '/api/school/conductor-delegations', {
        token: tokDrvA,
        body: { driverUserId: 'iso_drv_a', driverName: 'Driver Alpha', busId: 'bus_iso_a1', reason: 'Self attempt', durationHours: 4 },
      });
      assert.equal(selfDel.status, 403);

      // Beta Principal cannot delegate Alpha driver
      const crossDelGrant = await req(baseUrl, 'POST', '/api/school/conductor-delegations', {
        token: tokPrinB,
        body: { driverUserId: 'iso_drv_a', driverName: 'Driver Alpha', busId: 'bus_iso_a1', reason: 'Cross school attempt', durationHours: 4 },
      });
      assert.equal(crossDelGrant.status, 403);

      // Alpha Principal grants delegation -> Driver sees it -> Alpha Principal revokes -> audit logs recorded
      const granted = await req(baseUrl, 'POST', '/api/school/conductor-delegations', {
        token: tokPrinA,
        body: { driverUserId: 'iso_drv_a', driverName: 'Driver Alpha', busId: 'bus_iso_a1', reason: 'Conductor on medical leave', durationHours: 6 },
      });
      assert.equal(granted.status, 201, JSON.stringify(granted.json));
      const delId = granted.json.delegation.id;

      const drvSee = await req(baseUrl, 'GET', '/api/school/conductor-delegations', { token: tokDrvA });
      assert.equal(drvSee.status, 200);
      assert.equal(drvSee.json.delegations.length, 1);

      const betaRevoke = await req(baseUrl, 'DELETE', `/api/school/conductor-delegations/${delId}`, { token: tokPrinB });
      assert.equal(betaRevoke.status, 403);

      const revoked = await req(baseUrl, 'DELETE', `/api/school/conductor-delegations/${delId}`, { token: tokPrinA });
      assert.equal(revoked.status, 200);
      assert.equal(revoked.json.delegation.status, 'revoked');

      const logsA = await req(baseUrl, 'GET', '/api/tenant/audit-logs', { token: tokPrinA });
      assert.equal(logsA.status, 200);
      assert.ok(logsA.json.logs.some((l) => l.action === 'conductor_delegation_granted'));
      assert.ok(logsA.json.logs.some((l) => l.action === 'conductor_delegation_revoked'));
    });
  } finally {
    if (server) server.close();
    process.chdir(ORIGINAL_CWD);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runFcmHttpV1UnitTests() {
  const pushMod = await import(path.join(ORIGINAL_CWD, 'server/pushService.ts'));

  await test('FCM HTTP v1 handles unconfigured, invalid JSON, sent, partial & network errors honestly', async () => {
    delete process.env.FCM_SERVICE_ACCOUNT_JSON;
    delete process.env.FCM_SERVER_KEY;

    const stEmpty = pushMod.getPushConfigurationStatus();
    assert.equal(stEmpty.configured, false);
    assert.equal(stEmpty.mode, 'unconfigured');

    const missRes = await pushMod.dispatchFcmPush({
      schoolId: 'sch_a',
      category: 'sos',
      title: 'Test SOS',
      body: 'No credentials test',
      targetUserIds: ['u1'],
      tokens: [{ id: 't1', schoolId: 'sch_a', userId: 'u1', role: 'parent', token: 'tok_1', platform: 'android', createdAt: '', updatedAt: '' }],
    });
    assert.equal(missRes.deliveryStatus, 'credentials_missing');

    // Malformed secret
    process.env.FCM_SERVICE_ACCOUNT_JSON = '{not-valid-json';
    const stBad = pushMod.getPushConfigurationStatus();
    assert.equal(stBad.configured, false);
    assert.ok(stBad.missingEnvHint.includes('invalid JSON'));

    // Synthetic ephemeral RSA keypair (NOT a real credential!)
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    process.env.FCM_SERVICE_ACCOUNT_JSON = Buffer.from(
      JSON.stringify({
        project_id: 'synthetic-test-proj',
        client_email: 'synthetic-bot@synthetic-test-proj.iam.gserviceaccount.com',
        private_key: privateKey,
        token_uri: 'https://oauth2.synthetic.local/token',
      })
    ).toString('base64');

    const stV1 = pushMod.getPushConfigurationStatus();
    assert.equal(stV1.configured, true);
    assert.equal(stV1.mode, 'fcm_v1_configured');

    const origFetch = globalThis.fetch;
    try {
      let callIdx = 0;
      const calls = [];
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), method: init?.method, auth: init?.headers?.Authorization });
        if (String(url).includes('oauth2.synthetic.local')) {
          return new Response(JSON.stringify({ access_token: 'mock_oauth_tok', expires_in: 3600 }), { status: 200 });
        }
        callIdx++;
        if (callIdx === 1) return new Response(JSON.stringify({ name: 'projects/synthetic-test-proj/messages/1' }), { status: 200 });
        return new Response(JSON.stringify({ error: 'UNREGISTERED' }), { status: 404 });
      };

      const partialRes = await pushMod.dispatchFcmPush({
        schoolId: 'sch_a',
        category: 'sos',
        title: 'SOS Test',
        body: 'Two devices test',
        targetUserIds: ['u1', 'u2'],
        tokens: [
          { id: 't1', schoolId: 'sch_a', userId: 'u1', role: 'parent', token: 'dev_tok_1', platform: 'android', createdAt: '', updatedAt: '' },
          { id: 't2', schoolId: 'sch_a', userId: 'u2', role: 'parent', token: 'dev_tok_2', platform: 'android', createdAt: '', updatedAt: '' },
        ],
      });
      assert.equal(partialRes.deliveryStatus, 'partial');
      assert.ok(calls.some((c) => c.url.includes('fcm.googleapis.com/v1/projects/synthetic-test-proj/messages:send')));
      assert.ok(calls.some((c) => c.auth === 'Bearer mock_oauth_tok'));

      // Network failure must return failed, never sent
      globalThis.fetch = async () => {
        throw new Error('ECONNREFUSED synthetic');
      };
      const failRes = await pushMod.dispatchFcmPush({
        schoolId: 'sch_a',
        category: 'delay',
        title: 'Delay Test',
        body: 'Network fail test',
        targetUserIds: ['u1'],
        tokens: [{ id: 't1', schoolId: 'sch_a', userId: 'u1', role: 'parent', token: 'dev_tok_1', platform: 'android', createdAt: '', updatedAt: '' }],
      });
      assert.equal(failRes.deliveryStatus, 'failed');
    } finally {
      globalThis.fetch = origFetch;
      delete process.env.FCM_SERVICE_ACCOUNT_JSON;
    }
  });
}

async function runConfigureAndroidDryRun() {
  await test('scripts/configure-android.mjs wires Kotlin GPS + conditional FCM Gradle plugin cleanly', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-and-'));
    try {
      // Copy minimal inputs expected by configure-android.mjs
      fs.copyFileSync(path.join(ORIGINAL_CWD, 'version.json'), path.join(tmpRoot, 'version.json'));
      fs.mkdirSync(path.join(tmpRoot, 'scripts', 'android-native'), { recursive: true });
      fs.copyFileSync(path.join(ORIGINAL_CWD, 'scripts', 'configure-android.mjs'), path.join(tmpRoot, 'scripts', 'configure-android.mjs'));
      for (const f of fs.readdirSync(path.join(ORIGINAL_CWD, 'scripts', 'android-native'))) {
        fs.copyFileSync(path.join(ORIGINAL_CWD, 'scripts', 'android-native', f), path.join(tmpRoot, 'scripts', 'android-native', f));
      }

      const appDir = path.join(tmpRoot, 'android', 'app');
      const mainJavaDir = path.join(appDir, 'src', 'main', 'java', 'com', 'trackmybus', 'app');
      const resValuesDir = path.join(appDir, 'src', 'main', 'res', 'values');
      fs.mkdirSync(mainJavaDir, { recursive: true });
      fs.mkdirSync(resValuesDir, { recursive: true });

      fs.writeFileSync(
        path.join(tmpRoot, 'android', 'build.gradle'),
        `buildscript { dependencies { classpath 'com.android.tools.build:gradle:8.5.0' } }\n`
      );
      fs.writeFileSync(
        path.join(appDir, 'build.gradle'),
        `apply plugin: 'com.android.application'\nandroid { defaultConfig { applicationId "com.old.id" } buildTypes { release { } } }\n`
      );
      fs.writeFileSync(
        path.join(appDir, 'src', 'main', 'AndroidManifest.xml'),
        `<manifest package="com.trackmybus.app">\n  <application>\n    <activity android:name=".MainActivity" />\n  </application>\n</manifest>\n`
      );
      fs.writeFileSync(
        path.join(mainJavaDir, 'MainActivity.java'),
        `package com.trackmybus.app;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n`
      );
      fs.writeFileSync(
        path.join(resValuesDir, 'strings.xml'),
        `<resources><string name="app_name">Old</string><string name="title_activity_main">Old</string><string name="package_name">old</string><string name="custom_url_scheme">old</string></resources>\n`
      );

      // Run 1: WITHOUT google-services.json
      execFileSync('node', ['scripts/configure-android.mjs'], { cwd: tmpRoot });
      const manifest1 = fs.readFileSync(path.join(appDir, 'src', 'main', 'AndroidManifest.xml'), 'utf8');
      const mainJava1 = fs.readFileSync(path.join(mainJavaDir, 'MainActivity.java'), 'utf8');
      const appGradle1 = fs.readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
      assert.ok(manifest1.includes('TrackMyBusLocationService'));
      assert.ok(manifest1.includes('TrackMyBusBootReceiver'));
      assert.ok(manifest1.includes('QUICKBOOT_POWERON'));
      assert.ok(manifest1.includes('FOREGROUND_SERVICE_LOCATION'));
      assert.ok(mainJava1.includes('registerPlugin(TrackMyBusLocationPlugin.class);'));
      assert.ok(appGradle1.includes("apply plugin: 'kotlin-android'"));
      assert.ok(!appGradle1.includes('com.google.gms.google-services'), 'FCM plugin must NOT be applied without google-services.json');

      // Run 2: WITH synthetic google-services.json (verify conditional FCM Gradle plugin + idempotency)
      fs.writeFileSync(path.join(appDir, 'google-services.json'), JSON.stringify({ project_info: { project_id: 'synthetic' } }));
      execFileSync('node', ['scripts/configure-android.mjs'], { cwd: tmpRoot });
      const appGradle2 = fs.readFileSync(path.join(appDir, 'build.gradle'), 'utf8');
      const rootGradle2 = fs.readFileSync(path.join(tmpRoot, 'android', 'build.gradle'), 'utf8');
      assert.ok(appGradle2.includes("apply plugin: 'com.google.gms.google-services'"));
      assert.ok(appGradle2.includes('firebase-messaging'));
      assert.ok(rootGradle2.includes('com.google.gms:google-services:4.4.2'));
      assert.ok(rootGradle2.includes('kotlin-gradle-plugin:1.9.24'));

      // Run 3: Capacitor 9 / AGP 9.4.1 template (built-in Kotlin + existing google-services plugin)
      const tmpAgp9 = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-agp9-'));
      try {
        fs.copyFileSync(path.join(ORIGINAL_CWD, 'version.json'), path.join(tmpAgp9, 'version.json'));
        fs.mkdirSync(path.join(tmpAgp9, 'scripts', 'android-native'), { recursive: true });
        fs.copyFileSync(path.join(ORIGINAL_CWD, 'scripts', 'configure-android.mjs'), path.join(tmpAgp9, 'scripts', 'configure-android.mjs'));
        for (const f of fs.readdirSync(path.join(ORIGINAL_CWD, 'scripts', 'android-native'))) {
          fs.copyFileSync(path.join(ORIGINAL_CWD, 'scripts', 'android-native', f), path.join(tmpAgp9, 'scripts', 'android-native', f));
        }
        const app9 = path.join(tmpAgp9, 'android', 'app');
        const mainJava9 = path.join(app9, 'src', 'main', 'java', 'com', 'trackmybus', 'app');
        fs.mkdirSync(mainJava9, { recursive: true });
        fs.mkdirSync(path.join(app9, 'src', 'main', 'res', 'values'), { recursive: true });
        fs.writeFileSync(
          path.join(tmpAgp9, 'android', 'build.gradle'),
          `buildscript { dependencies { classpath 'com.android.tools.build:gradle:9.4.1'\n classpath 'com.google.gms:google-services:4.5.0' } }\n`
        );
        fs.writeFileSync(
          path.join(app9, 'build.gradle'),
          `apply plugin: 'com.android.application'\nandroid { defaultConfig { applicationId "com.getcapacitor.app" } buildTypes { release { minifyEnabled true } } }\ntry { def s = file('google-services.json'); if (s.text) { apply plugin: 'com.google.gms.google-services' } } catch (Exception e) {}\n`
        );
        fs.writeFileSync(path.join(app9, 'proguard-rules.pro'), '# Default\n');
        fs.writeFileSync(path.join(app9, 'src', 'main', 'AndroidManifest.xml'), `<manifest><application><activity android:name=".MainActivity" /></application></manifest>\n`);
        fs.writeFileSync(path.join(mainJava9, 'MainActivity.java'), `package com.trackmybus.app;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n`);
        fs.writeFileSync(path.join(app9, 'src', 'main', 'res', 'values', 'strings.xml'), `<resources><string name="app_name">Old</string><string name="title_activity_main">Old</string><string name="package_name">old</string><string name="custom_url_scheme">old</string></resources>\n`);
        fs.writeFileSync(path.join(app9, 'google-services.json'), JSON.stringify({ project_info: { project_id: 'gen-lang-client-0637910326' }, client: [{ client_info: { android_client_info: { package_name: 'com.trackmybus.app' } } }] }));

        execFileSync('node', ['scripts/configure-android.mjs'], { cwd: tmpAgp9 });
        const root9 = fs.readFileSync(path.join(tmpAgp9, 'android', 'build.gradle'), 'utf8');
        const appG9 = fs.readFileSync(path.join(app9, 'build.gradle'), 'utf8');
        const pg9 = fs.readFileSync(path.join(app9, 'proguard-rules.pro'), 'utf8');
        assert.ok(!root9.includes('kotlin-gradle-plugin'), 'AGP 9 must NOT receive legacy kotlin-gradle-plugin');
        assert.ok(!appG9.includes("apply plugin: 'kotlin-android'"), 'AGP 9 must NOT receive legacy kotlin-android');
        assert.equal((appG9.match(/apply plugin: 'com\.google\.gms\.google-services'/g) || []).length, 1, 'google-services plugin must NOT be duplicated');
        assert.ok(appG9.includes('firebase-messaging'));
        assert.ok(appG9.includes('applicationId "com.trackmybus.app"'));
        assert.ok(pg9.includes('TrackMyBusLocationPlugin'));
      } finally {
        fs.rmSync(tmpAgp9, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
}

async function main() {
  await runFirestoreStaticAudit();
  await runTwoSchoolBackendIsolation();
  await runFcmHttpV1UnitTests();
  await runConfigureAndroidDryRun();

  if (warnings.length > 0) {
    console.log('\nADVISORIES:');
    for (const w of warnings) console.log(`  - ${w}`);
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed (total ${results.length})`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
