import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Minimal import.meta.env polyfill for runtime.ts when executed via tsx in Node
const {
  ALLOWED_AUTH_ROLES,
  assertValidAuthUser,
  clearMemoryToken,
  getAccessToken,
  isAllowedAuthRole,
  isValidAuthUser,
  loginWithCredentials,
  restoreSession,
} = await import('../../src/lib/authClient.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

const originalFetch = globalThis.fetch;

function mockJsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function mockHtmlResponse(status, html) {
  return new Response(html, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

try {
  // 1. Valid roles accepted cleanly
  await test('Valid auth roles are all recognized without defaults', () => {
    const expected = [
      'super_admin',
      'school_owner',
      'principal',
      'admin',
      'teacher',
      'driver',
      'conductor',
      'school_staff',
      'parent',
    ];
    for (const r of expected) {
      assert.equal(isAllowedAuthRole(r), true, `Expected valid role: ${r}`);
      assert.equal(ALLOWED_AUTH_ROLES.has(r), true);
      assert.equal(isValidAuthUser({ userId: `u_${r}`, role: r }), true);
    }
    assert.equal(isAllowedAuthRole('unknown'), false);
    assert.equal(isAllowedAuthRole('toString'), false);
    assert.equal(isAllowedAuthRole('constructor'), false);
    assert.equal(isAllowedAuthRole('__proto__'), false);
    assert.equal(isAllowedAuthRole(undefined), false);
    assert.equal(isAllowedAuthRole(null), false);
    assert.equal(isAllowedAuthRole(''), false);
  });

  // 2. Missing user object rejected safely (never throws undefined.role)
  await test('loginWithCredentials rejects missing/null/undefined user safely', async () => {
    const badPayloads = [
      {},
      { accessToken: 'tok_no_user' },
      { user: null, accessToken: 'tok_null' },
      { user: undefined, accessToken: 'tok_undef' },
      { user: 'not-an-object', accessToken: 'tok_str' },
      { user: [], accessToken: 'tok_arr' },
    ];
    for (const payload of badPayloads) {
      globalThis.fetch = async () => mockJsonResponse(200, payload);
      await assert.rejects(
        () => loginWithCredentials('demo_user', 'secret123'),
        (err) => {
          assert.ok(err instanceof Error);
          assert.ok(!err.message.includes("reading 'role'"), `Raw TypeError leaked: ${err.message}`);
          assert.match(err.message, /Invalid authentication response/i);
          return true;
        }
      );
      assert.equal(getAccessToken(), null);
    }
  });

  // 3. Missing profile/role rejected safely (NO default parent or super_admin!)
  await test('loginWithCredentials rejects missing or invalid role without defaulting', async () => {
    const badUsers = [
      { userId: 'u1' },
      { userId: 'u1', role: undefined },
      { userId: 'u1', role: null },
      { userId: 'u1', role: '' },
      { userId: 'u1', role: 'guest' },
      { userId: 'u1', role: 'toString' },
      { userId: '   ', role: 'parent' },
      { role: 'super_admin' },
    ];
    for (const user of badUsers) {
      globalThis.fetch = async () => mockJsonResponse(200, { user, accessToken: 'tok_bad' });
      await assert.rejects(
        () => loginWithCredentials('u1', 'pass123'),
        (err) => {
          assert.ok(err instanceof Error);
          assert.ok(!err.message.includes("reading 'role'"));
          assert.match(err.message, /Invalid authentication response/i);
          return true;
        }
      );
      assert.equal(getAccessToken(), null);
    }
  });

  // 4. Valid login returns exact user role and stores in-memory token
  await test('loginWithCredentials succeeds for valid role and stores token in memory', async () => {
    clearMemoryToken();
    const validUser = {
      userId: 'principal_01',
      displayName: 'Test Principal',
      role: 'principal',
      schoolId: 'school_test',
      permissions: [],
      status: 'active',
      mustChangePassword: false,
      hasActiveResetCode: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    globalThis.fetch = async () =>
      mockJsonResponse(200, { user: validUser, accessToken: 'mem_tok_123' });
    const returned = await loginWithCredentials('principal_01', 'ValidPass!1');
    assert.equal(returned.userId, 'principal_01');
    assert.equal(returned.role, 'principal');
    assert.equal(getAccessToken(), 'mem_tok_123');
    clearMemoryToken();
  });

  // 5. Failed login (401, 403, 500) + HTML fallback + network error
  await test('loginWithCredentials handles 401/403/500, HTML fallback, and network error cleanly', async () => {
    globalThis.fetch = async () =>
      mockJsonResponse(401, { error: 'Invalid User ID or password.' });
    await assert.rejects(
      () => loginWithCredentials('u1', 'wrong'),
      /Invalid User ID or password/
    );

    globalThis.fetch = async () =>
      mockJsonResponse(403, { error: 'This account has been suspended.' });
    await assert.rejects(
      () => loginWithCredentials('u1', 'pass'),
      /suspended/
    );

    globalThis.fetch = async () => mockJsonResponse(500, { error: 'Internal server error.' });
    await assert.rejects(
      () => loginWithCredentials('u1', 'pass'),
      /Internal server error/
    );

    globalThis.fetch = async () => mockHtmlResponse(200, '<!doctype html><html><body>SPA</body></html>');
    await assert.rejects(
      () => loginWithCredentials('u1', 'pass'),
      /non-JSON response \(HTML\)/i
    );

    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    await assert.rejects(
      () => loginWithCredentials('u1', 'pass'),
      /Unable to reach TrackMyBus backend server/i
    );
  });

  // 6. restoreSession safely returns null & clears token on missing/invalid payload
  await test('restoreSession returns null and clears token when session user/role is invalid', async () => {
    const cases = [
      () => mockJsonResponse(401, { error: 'No active session.' }),
      () => mockJsonResponse(200, {}),
      () => mockJsonResponse(200, { user: null }),
      () => mockJsonResponse(200, { user: { userId: 'u1' } }),
      () => mockJsonResponse(200, { user: { userId: 'u1', role: 'invalid' } }),
      () => mockHtmlResponse(200, '<html></html>'),
    ];
    for (const responder of cases) {
      globalThis.fetch = async () => responder();
      const restored = await restoreSession();
      assert.equal(restored, null);
      assert.equal(getAccessToken(), null);
    }
  });

  // 7. assertValidAuthUser helper throws clear error on undefined
  await test('assertValidAuthUser never throws raw undefined.role TypeError', () => {
    assert.throws(
      () => assertValidAuthUser(undefined, 'login'),
      /Invalid authentication response from server during login/
    );
    assert.throws(
      () => assertValidAuthUser(null, 'profile'),
      /Invalid authentication response from server during profile/
    );
  });

  // 8. Static regression guard confirming useSchoolData & App no longer default missing roles to 'parent'
  await test('Source guards confirm no silent default parent role or unsafe data.role access', () => {
    const hookSrc = fs.readFileSync(path.resolve('src/hooks/useSchoolData.ts'), 'utf8');
    assert.ok(!hookSrc.includes('data.role ||'), 'useSchoolData must not read data.role without null/type check');
    assert.ok(!hookSrc.includes("useState<UserRole>('parent')"), 'useSchoolData must not default role state to parent');
    assert.ok(hookSrc.includes('function extractValidRole'), 'useSchoolData must validate role via extractValidRole');
    assert.ok(!hookSrc.includes("role: 'parent'"), 'useSchoolData must not auto-create parent Firestore doc on missing profile');

    const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    assert.ok(appSrc.includes('Account Role Unavailable'), 'App must block dashboard access when role is missing/invalid');
    assert.ok(appSrc.includes('Object.prototype.hasOwnProperty.call(ROLE_LABELS, user.role)'), 'App must safely verify ROLE_LABELS own property');
    assert.ok(appSrc.includes('isValidAuthUser(backendUser)'), 'App must validate backendUser before reading role');
  });

  console.log(`\nALL ${passed}/${passed} LOGIN & ROLE SAFETY TESTS PASSED.`);
} finally {
  globalThis.fetch = originalFetch;
  clearMemoryToken();
}
