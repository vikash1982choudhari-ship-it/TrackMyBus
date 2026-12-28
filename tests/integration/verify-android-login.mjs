import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

const ORIG_CWD = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-and-login-'));

let server;
try {
  // Isolate auth store inside temp dir so real data/auth-store.json is NEVER touched
  process.chdir(tmpDir);
  process.env.SUPER_ADMIN_USER_ID = 'android_test_owner';
  process.env.SUPER_ADMIN_PASSWORD = 'StrongTestPassword!99';

  const authMod = await import('../../server/auth.ts');
  const app = express();
  app.set('trust proxy', 1);

  // Mirror server.ts CORS normalization logic
  const ALLOWED = new Set([
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
    'ionic://localhost',
    'http://localhost:3000',
  ]);
  const normalizeOrigin = (origin) => {
    const trimmed = origin.trim().replace(/\/+$/, '');
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'capacitor:' || u.protocol === 'ionic:') {
        return `${u.protocol}//${u.hostname.toLowerCase()}`;
      }
      return u.origin.toLowerCase();
    } catch {
      return trimmed.toLowerCase();
    }
  };
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!ALLOWED.has(normalizeOrigin(origin))) {
        res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Requested-With');
      res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json());
  app.use('/api', authMod.createAuthRouter());
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. CORS preflight accepts Android Capacitor origins (incl. :443 normalization) & rejects unknown origins
  await test('CORS allows Capacitor Android origins and blocks untrusted origins', async () => {
    for (const origin of [
      'https://localhost',
      'https://localhost:443',
      'capacitor://localhost',
      'ionic://localhost',
    ]) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type,Authorization,X-Requested-With',
        },
      });
      assert.equal(res.status, 204, `Expected 204 for ${origin}`);
      assert.equal(res.headers.get('access-control-allow-origin'), origin);
      assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
      assert.match(res.headers.get('access-control-expose-headers') || '', /Retry-After/);
    }

    const evil = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-attacker.example' },
    });
    assert.equal(evil.status, 403);
  });

  // 2. Android APK HTTPS login returns valid user + Bearer token and omits Partitioned cookie on native origin
  await test('Android origin valid login returns Bearer token + exact role without Partitioned cookie', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'https://localhost',
        'X-Forwarded-Proto': 'https',
        'X-Requested-With': 'TrackMyBus',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        userId: 'android_test_owner',
        password: 'StrongTestPassword!99',
      }),
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('SameSite=None'), 'HTTPS cross-origin cookie needs SameSite=None');
    assert.ok(setCookie.includes('Secure'), 'HTTPS cross-origin cookie needs Secure');
    assert.ok(!setCookie.includes('Partitioned'), 'Native Android origin must omit Partitioned attribute');

    const body = await res.json();
    assert.ok(body.accessToken && typeof body.accessToken === 'string');
    assert.equal(body.user?.role, 'super_admin');

    // Simulate Android WebView with third-party cookies BLOCKED (no Cookie header, Bearer token ONLY)
    const sessionOk = await fetch(`${baseUrl}/api/auth/session`, {
      headers: {
        Origin: 'https://localhost',
        Authorization: `Bearer ${body.accessToken}`,
        'X-Requested-With': 'TrackMyBus',
      },
    });
    assert.equal(sessionOk.status, 200);
    const sessionBody = await sessionOk.json();
    assert.equal(sessionBody.user?.role, 'super_admin');

    // Logout using Bearer token only
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Origin: 'https://localhost',
        Authorization: `Bearer ${body.accessToken}`,
        'X-Requested-With': 'TrackMyBus',
      },
    });
    assert.equal(logoutRes.status, 200);

    // Token is revoked immediately
    const sessionAfter = await fetch(`${baseUrl}/api/auth/session`, {
      headers: {
        Origin: 'https://localhost',
        Authorization: `Bearer ${body.accessToken}`,
      },
    });
    assert.equal(sessionAfter.status, 401);
  });

  // 3. Invalid password from Android origin returns 401 with clean message
  await test('Android origin invalid password returns HTTP 401 without leaking details', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'https://localhost',
        'X-Requested-With': 'TrackMyBus',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        userId: 'android_test_owner',
        password: 'WrongPassword123',
      }),
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.user, undefined);
    assert.equal(body.accessToken, undefined);
    assert.match(body.error, /Invalid User ID or password/i);
  });

  // 4. Web origin keeps Partitioned cookie on HTTPS
  await test('Browser HTTPS cross-origin login keeps Partitioned attribute', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:3000',
        'X-Forwarded-Proto': 'https',
        'X-Requested-With': 'TrackMyBus',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        userId: 'android_test_owner',
        password: 'StrongTestPassword!99',
      }),
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('Partitioned'));
  });

  // 5. Runtime guards for Android native platform (simulated window.location)
  await test('runtime.ts blocks missing, HTTP, localhost, and placeholder URLs on native Android and uses credentials=omit', () => {
    const rtSrc = fs.readFileSync(path.join(ORIG_CWD, 'src/config/runtime.ts'), 'utf8');
    assert.ok(rtSrc.includes("if (parsed.protocol !== 'https:') return false;"));
    assert.ok(rtSrc.includes("host !== '0.0.0.0'"));
    assert.ok(rtSrc.includes("host !== '::1'"));
    assert.ok(rtSrc.includes("if (isNativePlatform()) return 'omit';"));
    assert.ok(rtSrc.includes('export function getApiDiagnosticTarget()'));
  });

  // 6. authClient handles AbortError timeout, offline state, and never leaks password in errors
  await test('authClient differentiates timeout, offline, and network errors without leaking secrets', async () => {
    const authClient = await import('../../src/lib/authClient.ts');
    const origFetch = globalThis.fetch;
    const origNavigator = globalThis.navigator;
    try {
      globalThis.fetch = async () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        throw e;
      };
      await assert.rejects(
        () => authClient.loginWithCredentials('secret_user', 'TopSecretPass!77'),
        (err) => {
          assert.match(err.message, /timed out/i);
          assert.ok(!err.message.includes('TopSecretPass!77'));
          return true;
        }
      );

      Object.defineProperty(globalThis, 'navigator', {
        value: { onLine: false },
        configurable: true,
      });
      globalThis.fetch = async () => {
        throw new TypeError('Failed to fetch');
      };
      await assert.rejects(
        () => authClient.loginWithCredentials('secret_user', 'TopSecretPass!77'),
        (err) => {
          assert.match(err.message, /No internet connection/i);
          assert.ok(!err.message.includes('TopSecretPass!77'));
          return true;
        }
      );
    } finally {
      globalThis.fetch = origFetch;
      if (origNavigator !== undefined) {
        Object.defineProperty(globalThis, 'navigator', {
          value: origNavigator,
          configurable: true,
        });
      }
    }
  });

  console.log(`\nALL ${passed}/${passed} ANDROID LOGIN & CORS TESTS PASSED.`);
} finally {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  process.chdir(ORIG_CWD);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
