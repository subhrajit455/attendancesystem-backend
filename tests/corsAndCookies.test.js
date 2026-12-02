const app = require('../src/app');
const { env } = require('../src/config/env');
const { getCookieOptions } = require('../src/utils/cookies');
const { startTestDb, stopTestDb, apiRequest } = require('./helpers/testDb');

describe('CORS Preflight & Cross-Site Cookie Configuration', () => {
  const originalNodeEnv = env.NODE_ENV;
  const originalCorsOrigins = [...env.CORS_ORIGINS];

  beforeAll(async () => {
    await startTestDb();
  });

  afterAll(async () => {
    env.NODE_ENV = originalNodeEnv;
    env.CORS_ORIGINS = originalCorsOrigins;
    await stopTestDb();
  });

  afterEach(() => {
    env.NODE_ENV = originalNodeEnv;
    env.CORS_ORIGINS = [...originalCorsOrigins];
  });

  test.each([
    'https://attendancesystem-frontend-admin.pages.dev',
    'https://8eae8f9b.attendancesystem-frontend-admin.pages.dev',
    'https://attendancesystem-frontend-staff.pages.dev',
    'https://a1b2c3d4.attendancesystem-frontend-staff.pages.dev',
  ])('allows production CORS preflight from %s', async (origin) => {
    env.NODE_ENV = 'production';
    env.CORS_ORIGINS = ['http://localhost:5174'];

    const res = await apiRequest(app)
      .options('/api/admin/auth/login')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'content-type,authorization,x-device-id'
      );

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  test('rejects disallowed origins in production without ACAO header', async () => {
    env.NODE_ENV = 'production';
    env.CORS_ORIGINS = [
      'https://attendancesystem-frontend-admin.pages.dev',
    ];

    const res = await apiRequest(app)
      .options('/api/admin/auth/login')
      .set('Origin', 'https://evil.example.com')
      .set('Access-Control-Request-Method', 'POST');

    expect(res.status).toBe(403);
    expect(res.body?.error?.code).toBe('CORS_ORIGIN_FORBIDDEN');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('builds cross-site secure cookies in production and lax cookies in non-production', () => {
    env.NODE_ENV = 'production';
    expect(getCookieOptions({ httpOnly: true, maxAge: 60000 })).toEqual({
      httpOnly: true,
      sameSite: 'none',
      secure: true,
      path: '/',
      maxAge: 60000,
    });

    env.NODE_ENV = 'test';
    expect(getCookieOptions({ httpOnly: false })).toEqual({
      httpOnly: false,
      sameSite: 'lax',
      secure: false,
      path: '/',
    });
  });
});
