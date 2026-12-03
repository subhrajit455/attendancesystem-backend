const app = require('../src/app');
const { env } = require('../src/config/env');
const { ensureSeedAdminAndSettings } = require('../src/seed/seedDefaultAdmin');
const { setTestClock, resetTestClock } = require('../src/utils/time');
const { validate, matchesCron } = require('../src/utils/cronScheduler');
const { createQrMatrix } = require('../src/utils/qrSvg');
const Staff = require('../src/models/Staff');
const Settings = require('../src/models/Settings');
const QrToken = require('../src/models/QrToken');
const ScanPass = require('../src/models/ScanPass');
const Attendance = require('../src/models/Attendance');
const AuditLog = require('../src/models/AuditLog');
const {
  startTestDb,
  clearTestDb,
  stopTestDb,
  apiRequest: request,
} = require('./helpers/testDb');

jest.setTimeout(60000);

describe('QR Scan + Staff ID & Password Attendance System — End-to-End Integration Suite', () => {
  beforeAll(async () => {
    await startTestDb();
  });

  afterAll(async () => {
    resetTestClock();
    await stopTestDb();
  });

  beforeEach(async () => {
    resetTestClock();
    await clearTestDb();
    await ensureSeedAdminAndSettings();
    await Settings.updateOne({ key: 'global' }, { $set: { standardWorkHours: 8 } });
  });

  async function loginAsAdmin() {
    const res = await request(app).post('/api/admin/auth/login').send({
      username: env.DEFAULT_ADMIN_USERNAME,
      password: env.DEFAULT_ADMIN_PASSWORD,
    });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    return res.body.token;
  }

  async function getFreshQrToken(adminToken) {
    const res = await request(app)
      .get('/api/admin/qr/current?rotate=true')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.qrSvg).toContain('<svg');
    expect(res.body.qrDataUrl).toContain('data:image/svg+xml;base64,');
    return res.body.token;
  }

  async function registerAndOnboardStaff(
    adminToken,
    {
      name = 'Rahul Sharma',
      staffId = 'S-014',
      phone = '9876543210',
      permanentPassword = 'RahulSecret#99',
      deviceId = 'phone-rahul-1',
    } = {}
  ) {
    const regRes = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name, staffId, phone });
    expect(regRes.status).toBe(201);
    const { temporaryPassword, staff } = regRes.body;

    const qrToken = await getFreshQrToken(adminToken);
    const redeemRes = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', deviceId)
      .send({ token: qrToken });
    expect(redeemRes.status).toBe(200);
    const passId = redeemRes.body.scanPass.passId;

    const loginRes = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', deviceId)
      .set('X-Scan-Pass', passId)
      .send({ staffId, password: temporaryPassword });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.mustChangePassword).toBe(true);

    const changeRes = await request(app)
      .post('/api/staff/auth/change-password')
      .set('X-Device-Id', deviceId)
      .set('X-Scan-Pass', passId)
      .send({
        passwordChangeToken: loginRes.body.passwordChangeToken,
        newPassword: permanentPassword,
        confirmPassword: permanentPassword,
      });
    expect(changeRes.status).toBe(200);
    expect(changeRes.body.mustChangePassword).toBe(false);

    return {
      staff,
      temporaryPassword,
      permanentPassword,
      sessionToken: changeRes.body.sessionToken,
      passId,
      deviceId,
    };
  }

  test('Phase 1, 2 & 3 + Test Case #1: First login with temporary password forces password change before Check In, hashes passwords, and shows Welcome greeting', async () => {
    // 9:02 AM IST on 2026-11-30 => 03:32:00 UTC
    setTestClock('2026-11-30T03:32:00.000Z');
    const adminToken = await loginAsAdmin();

    // Register S-014
    const regRes = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Rahul Verma', phone: '9800011122', staffId: 's-014' });

    expect(regRes.status).toBe(201);
    expect(regRes.body.staff.staffId).toBe('S-014');
    expect(regRes.body.staff.status).toBe('active');
    expect(regRes.body.staff.mustChangePassword).toBe(true);
    const tempPassword = regRes.body.temporaryPassword;
    expect(tempPassword).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    // Verify DB stores ONLY bcrypt hash, never plaintext, and audit log omits password
    const rawStaff = await Staff.findOne({ staffId: 'S-014' }).lean();
    expect(rawStaff.passwordHash).not.toBe(tempPassword);
    expect(rawStaff.passwordHash.startsWith('$2')).toBe(true);
    const createAudit = await AuditLog.findOne({ action: 'STAFF_CREATED' }).lean();
    expect(JSON.stringify(createAudit)).not.toContain(tempPassword);

    // Phase 2: Display QR creates 60s token and reuses it while unused & unexpired
    const qr1 = await request(app)
      .get('/api/admin/qr/current')
      .set('Authorization', `Bearer ${adminToken}`);
    const qr2 = await request(app)
      .get('/api/admin/qr/current')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(qr1.body.token).toBe(qr2.body.token);

    // Phase 3: Staff scans QR -> receives 3-min scan pass -> Display QR immediately rotates!
    const redeemRes = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'device-rahul')
      .send({ token: qr1.body.token });
    expect(redeemRes.status).toBe(200);
    expect(redeemRes.body.authenticated).toBe(false);
    const passId = redeemRes.body.scanPass.passId;

    const qrAfterScan = await request(app)
      .get('/api/admin/qr/current')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(qrAfterScan.body.token).not.toBe(qr1.body.token);

    // Login with temporary password -> forced password change, NO sessionToken yet
    const loginRes = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'device-rahul')
      .set('X-Scan-Pass', passId)
      .send({ staffId: 's-014', password: tempPassword });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.mustChangePassword).toBe(true);
    expect(loginRes.body.sessionToken).toBeUndefined();

    // Trying to bypass password change and call check-in with passwordChangeToken must fail
    const bypassAttempt = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${loginRes.body.passwordChangeToken}`)
      .set('X-Device-Id', 'device-rahul')
      .set('X-Scan-Pass', passId)
      .send({});
    expect(bypassAttempt.status).toBe(401);

    // Reject reusing the same temporary password
    const samePassAttempt = await request(app)
      .post('/api/staff/auth/change-password')
      .set('X-Device-Id', 'device-rahul')
      .set('X-Scan-Pass', passId)
      .send({
        passwordChangeToken: loginRes.body.passwordChangeToken,
        newPassword: tempPassword,
        confirmPassword: tempPassword,
      });
    expect(samePassAttempt.status).toBe(400);
    expect(samePassAttempt.body.error.code).toBe('PASSWORD_SAME_AS_OLD');

    // Reject short password (<8 chars)
    const shortPassAttempt = await request(app)
      .post('/api/staff/auth/change-password')
      .set('X-Device-Id', 'device-rahul')
      .set('X-Scan-Pass', passId)
      .send({
        passwordChangeToken: loginRes.body.passwordChangeToken,
        newPassword: 'short',
        confirmPassword: 'short',
      });
    expect(shortPassAttempt.status).toBe(400);
    expect(shortPassAttempt.body.error.code).toBe('PASSWORD_TOO_SHORT');

    // Valid new password -> clears mustChangePassword & issues 12h sessionToken
    const changeRes = await request(app)
      .post('/api/staff/auth/change-password')
      .set('X-Device-Id', 'device-rahul')
      .set('X-Scan-Pass', passId)
      .send({
        passwordChangeToken: loginRes.body.passwordChangeToken,
        newPassword: 'NewStrongPassword!1',
        confirmPassword: 'NewStrongPassword!1',
      });
    expect(changeRes.status).toBe(200);
    expect(changeRes.body.mustChangePassword).toBe(false);
    expect(changeRes.body.nextAction).toBe('CHECK_IN');
    expect(changeRes.body.sessionToken).toBeTruthy();

    // Tap Check In (even if client tries to spoof checkIn time to 8:00 AM, server clock 9:02 AM wins!)
    const checkInRes = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${changeRes.body.sessionToken}`)
      .set('X-Device-Id', 'device-rahul')
      .set('X-Scan-Pass', passId)
      .send({ checkIn: '2026-11-30T02:30:00.000Z' });

    expect(checkInRes.status).toBe(201);
    expect(checkInRes.body.message).toBe('Welcome, Rahul! Checked in at 9:02 AM.');
    expect(checkInRes.body.arrivalStatus).toBe('late');
    expect(new Date(checkInRes.body.attendance.checkIn).toISOString()).toBe(
      '2026-11-30T03:32:00.000Z'
    );
  });

  test('Phase 4 & 5 + Test Case #5: Valid 12h session skips login screen, shows Check Out, splits regular/extra hours (8h 28m), and expires next day', async () => {
    // Check-in at 9:02 AM IST
    setTestClock('2026-11-30T03:32:00.000Z');
    const adminToken = await loginAsAdmin();
    const onboarded = await registerAndOnboardStaff(adminToken);

    const checkIn1 = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .set('X-Scan-Pass', onboarded.passId)
      .send({});
    expect(checkIn1.status).toBe(201);

    // Same day 5:30 PM IST (12:00:00 UTC) => 8h 28m later, 12h session STILL valid!
    setTestClock('2026-11-30T12:00:00.000Z');
    const eveningQr = await getFreshQrToken(adminToken);

    // Scan QR with morning sessionToken -> goes straight to CHECK_OUT without login!
    const redeemEvening = await request(app)
      .post('/api/staff/qr/redeem')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .send({ token: eveningQr });

    expect(redeemEvening.status).toBe(200);
    expect(redeemEvening.body.authenticated).toBe(true);
    expect(redeemEvening.body.nextAction).toBe('CHECK_OUT');

    // Tap Check Out -> records 5:30 PM, 8h regular + 28m pending extra
    const checkOutRes = await request(app)
      .post('/api/staff/attendance/check-out')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .set('X-Scan-Pass', redeemEvening.body.scanPass.passId)
      .send({});

    expect(checkOutRes.status).toBe(200);
    expect(checkOutRes.body.message).toBe(
      'Checked out at 5:30 PM. Total time: 8h 28m.'
    );
    expect(checkOutRes.body.extraTimeNotice).toContain('waiting for admin approval');
    expect(checkOutRes.body.attendance.totalMinutes).toBe(508);
    expect(checkOutRes.body.attendance.regularMinutes).toBe(480);
    expect(checkOutRes.body.attendance.extraMinutes).toBe(28);
    expect(checkOutRes.body.attendance.regularHours).toBe(8);
    expect(checkOutRes.body.attendance.extraHours).toBe(0.47);
    expect(checkOutRes.body.attendance.extraHoursStatus).toBe('pending');

    // Next morning 9:00 AM IST (2026-12-01T03:30:00.000Z -> >23h later, 12h session expired!)
    setTestClock('2026-12-01T03:30:00.000Z');
    const freshAdminToken = await loginAsAdmin();
    const nextDayQr = await getFreshQrToken(freshAdminToken);

    const nextDayRedeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .send({ token: nextDayQr });
    expect(nextDayRedeem.status).toBe(200);
    expect(nextDayRedeem.body.authenticated).toBe(false);
    expect(nextDayRedeem.body.nextAction).toBe('LOGIN');

    const day2Login = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', onboarded.deviceId)
      .set('X-Scan-Pass', nextDayRedeem.body.scanPass.passId)
      .send({ staffId: 'S-014', password: onboarded.permanentPassword });
    expect(day2Login.status).toBe(200);
    expect(day2Login.body.mustChangePassword).toBe(false);
    expect(day2Login.body.nextAction).toBe('CHECK_IN');

    const day2CheckIn = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${day2Login.body.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .set('X-Scan-Pass', nextDayRedeem.body.scanPass.passId)
      .send({});
    expect(day2CheckIn.status).toBe(201);
    expect(day2CheckIn.body.message).toBe('Checked in at 9:00 AM.');
    expect(day2CheckIn.body.arrivalStatus).toBe('on_time');
  });

  test('Test Case #2: Wrong password 5 times locks account for 15 minutes, blocks correct password while locked, unlocks after 15m or via Admin Unlock', async () => {
    let baseMs = new Date('2026-11-30T03:30:00.000Z').getTime();
    setTestClock(() => new Date(baseMs));

    const adminToken = await loginAsAdmin();
    const onboarded = await registerAndOnboardStaff(adminToken);

    // Get fresh scan pass to test wrong passwords
    const qrToken = await getFreshQrToken(adminToken);
    const redeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'phone-lock-test')
      .send({ token: qrToken });
    const passId = redeem.body.scanPass.passId;

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const wrongRes = await request(app)
        .post('/api/staff/auth/login')
        .set('X-Device-Id', 'phone-lock-test')
        .set('X-Scan-Pass', passId)
        .send({ staffId: 'S-014', password: 'WrongPassword!' });
      expect(wrongRes.status).toBe(401);
      expect(wrongRes.body.error.code).toBe('INVALID_CREDENTIALS');
    }

    // 5th wrong attempt triggers 15-minute lockout
    const fifthRes = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'phone-lock-test')
      .set('X-Scan-Pass', passId)
      .send({ staffId: 'S-014', password: 'WrongPassword!' });
    expect(fifthRes.status).toBe(423);
    expect(fifthRes.body.error.code).toBe('ACCOUNT_LOCKED');

    // Even with CORRECT password 5 minutes later, account remains locked!
    baseMs += 5 * 60 * 1000;
    const qrWhileLocked = await getFreshQrToken(adminToken);
    const redeemLocked = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'phone-lock-test')
      .send({ token: qrWhileLocked });

    const blockedCorrectAttempt = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'phone-lock-test')
      .set('X-Scan-Pass', redeemLocked.body.scanPass.passId)
      .send({ staffId: 'S-014', password: onboarded.permanentPassword });
    expect(blockedCorrectAttempt.status).toBe(423);

    // Advance past 15 minutes total (+11 more minutes = +16m) -> auto-unlocks!
    baseMs += 11 * 60 * 1000;
    const qrAfter16m = await getFreshQrToken(adminToken);
    const redeemAfter16m = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'phone-lock-test')
      .send({ token: qrAfter16m });

    const unlockedLogin = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'phone-lock-test')
      .set('X-Scan-Pass', redeemAfter16m.body.scanPass.passId)
      .send({ staffId: 'S-014', password: onboarded.permanentPassword });
    expect(unlockedLogin.status).toBe(200);

    // Lock again and verify immediate Admin Unlock endpoint
    for (let i = 0; i < 5; i += 1) {
      await request(app)
        .post('/api/staff/auth/login')
        .set('X-Device-Id', 'phone-lock-test')
        .set('X-Scan-Pass', redeemAfter16m.body.scanPass.passId)
        .send({ staffId: 'S-014', password: 'BadPassword!' });
    }

    const unlockRes = await request(app)
      .post(`/api/admin/staff/${onboarded.staff._id}/unlock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Verified identity at entrance desk' });
    expect(unlockRes.status).toBe(200);

    const loginRightAfterAdminUnlock = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'phone-lock-test')
      .set('X-Scan-Pass', redeemAfter16m.body.scanPass.passId)
      .send({ staffId: 'S-014', password: onboarded.permanentPassword });
    expect(loginRightAfterAdminUnlock.status).toBe(200);
  });

  test('Test Case #3: Login or Check-In after 3-minute scan pass expires returns "Please scan the code again."', async () => {
    let currentMs = new Date('2026-11-30T03:30:00.000Z').getTime();
    setTestClock(() => new Date(currentMs));

    const adminToken = await loginAsAdmin();
    const onboarded = await registerAndOnboardStaff(adminToken);

    const qr = await getFreshQrToken(adminToken);
    const redeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'slow-phone')
      .send({ token: qr });
    expect(redeem.status).toBe(200);

    // Advance 3 minutes + 1 second (181s) -> scan pass expired
    currentMs += 181 * 1000;

    const lateLogin = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'slow-phone')
      .set('X-Scan-Pass', redeem.body.scanPass.passId)
      .send({ staffId: 'S-014', password: onboarded.permanentPassword });

    expect(lateLogin.status).toBe(401);
    expect(lateLogin.body.error.code).toBe('SCAN_PASS_EXPIRED');
    expect(lateLogin.body.error.message).toBe('Please scan the code again.');

    // Also test scan pass expiring right before Check-In tap -> nothing saved!
    const lateCheckIn = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', 'slow-phone')
      .set('X-Scan-Pass', redeem.body.scanPass.passId)
      .send({});
    expect(lateCheckIn.status).toBe(401);
    expect(lateCheckIn.body.error.message).toBe('Please scan the code again.');
    expect(await Attendance.countDocuments({})).toBe(0);
  });

  test('Test Case #4: Same QR scanned concurrently by two phones -> strictly only the first gets a scan pass', async () => {
    setTestClock('2026-11-30T03:30:00.000Z');
    const adminToken = await loginAsAdmin();
    const qrToken = await getFreshQrToken(adminToken);

    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/staff/qr/redeem')
        .set('X-Device-Id', 'phone-person-A')
        .send({ token: qrToken }),
      request(app)
        .post('/api/staff/qr/redeem')
        .set('X-Device-Id', 'phone-person-B')
        .send({ token: qrToken }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const loser = resA.status === 409 ? resA : resB;
    expect(loser.body.error.code).toBe('QR_ALREADY_USED');
    expect(loser.body.error.message.toLowerCase()).toContain('scan the new code');

    expect(await ScanPass.countDocuments({})).toBe(1);
  });

  test('Test Case #6: Double tap / concurrent Check-In requests create strictly ONE attendance record', async () => {
    setTestClock('2026-11-30T03:30:00.000Z');
    const adminToken = await loginAsAdmin();
    const onboarded = await registerAndOnboardStaff(adminToken);

    // Scenario A: Double-tap firing two parallel requests with the same scan pass
    const [tap1, tap2] = await Promise.all([
      request(app)
        .post('/api/staff/attendance/check-in')
        .set('Authorization', `Bearer ${onboarded.sessionToken}`)
        .set('X-Device-Id', onboarded.deviceId)
        .set('X-Scan-Pass', onboarded.passId)
        .send({}),
      request(app)
        .post('/api/staff/attendance/check-in')
        .set('Authorization', `Bearer ${onboarded.sessionToken}`)
        .set('X-Device-Id', onboarded.deviceId)
        .set('X-Scan-Pass', onboarded.passId)
        .send({}),
    ]);

    const successCount = [tap1, tap2].filter((r) => r.status === 201).length;
    expect(successCount).toBe(1);
    expect(await Attendance.countDocuments({ staff: onboarded.staff._id })).toBe(1);

    // Scenario B: Even with a brand-new scan pass while already checked in -> 409 ALREADY_CHECKED_IN
    const secondQr = await getFreshQrToken(adminToken);
    const secondRedeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .send({ token: secondQr });

    const duplicateSessionAttempt = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .set('X-Scan-Pass', secondRedeem.body.scanPass.passId)
      .send({});
    expect(duplicateSessionAttempt.status).toBe(409);
    expect(duplicateSessionAttempt.body.error.code).toBe('ALREADY_CHECKED_IN');
    expect(await Attendance.countDocuments({ staff: onboarded.staff._id })).toBe(1);
  });

  test('Test Case #7: Inactive staff is refused on login AND existing browser session is immediately revoked on deactivation or password reset', async () => {
    setTestClock('2026-11-30T03:30:00.000Z');
    const adminToken = await loginAsAdmin();
    const onboarded = await registerAndOnboardStaff(adminToken);

    // Deactivate S-014
    const deactRes = await request(app)
      .patch(`/api/admin/staff/${onboarded.staff._id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'inactive', reason: 'Staff member resigned' });
    expect(deactRes.status).toBe(200);

    // Existing morning sessionToken must now fail check-in
    const revokedSessionRes = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .set('X-Scan-Pass', onboarded.passId)
      .send({});
    expect([401, 403]).toContain(revokedSessionRes.status);

    // Fresh login attempt by inactive staff -> 403 ACCOUNT_INACTIVE with clear message
    const qr = await getFreshQrToken(adminToken);
    const redeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'leaver-phone')
      .send({ token: qr });

    const inactiveLogin = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'leaver-phone')
      .set('X-Scan-Pass', redeem.body.scanPass.passId)
      .send({ staffId: 'S-014', password: onboarded.permanentPassword });
    expect(inactiveLogin.status).toBe(403);
    expect(inactiveLogin.body.error.code).toBe('ACCOUNT_INACTIVE');
    expect(inactiveLogin.body.error.message.toLowerCase()).toContain('inactive');
  });

  test('Test Case #8: Forgot to check out -> Nightly job auto-closes session, flags needsReview, counts ZERO extra hours, and purges expired QR/passes', async () => {
    // Check in at 9:00 AM IST
    setTestClock('2026-11-30T03:30:00.000Z');
    const adminToken = await loginAsAdmin();
    const onboarded = await registerAndOnboardStaff(adminToken);

    await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${onboarded.sessionToken}`)
      .set('X-Device-Id', onboarded.deviceId)
      .set('X-Scan-Pass', onboarded.passId)
      .send({});

    // Create an extra unused QR token that will expire by nightfall
    await getFreshQrToken(adminToken);

    // Advance to 11:59 PM IST (18:29:00 UTC -> nearly 15 hours after check-in!)
    setTestClock('2026-11-30T18:29:00.000Z');
    expect(validate('59 23 * * *')).toBe(true);
    expect(matchesCron('59 23 * * *', new Date(2026, 10, 30, 23, 59, 0))).toBe(true);

    const freshAdminToken = await loginAsAdmin();
    const maintRes = await request(app)
      .post('/api/admin/maintenance/nightly-close')
      .set('Authorization', `Bearer ${freshAdminToken}`)
      .send({});

    expect(maintRes.status).toBe(200);
    expect(maintRes.body.autoClosedCount).toBe(1);
    expect(maintRes.body.deletedQrTokens).toBeGreaterThanOrEqual(2);
    expect(maintRes.body.deletedScanPasses).toBeGreaterThanOrEqual(1);

    const closedRecord = await Attendance.findOne({ staffId: 'S-014' }).lean();
    expect(closedRecord.status).toBe('auto_closed');
    expect(closedRecord.needsReview).toBe(true);
    expect(closedRecord.regularHours).toBe(8);
    expect(closedRecord.extraHours).toBe(0);
    expect(closedRecord.extraMinutes).toBe(0);
    expect(closedRecord.extraHoursStatus).toBe('none');
    expect(await QrToken.countDocuments({})).toBe(0);
    expect(await ScanPass.countDocuments({})).toBe(0);
  });

  test('Phase 8 Admin Workflows: Desk Entry, Edit with Required Reason, Extra Hours Approve/Reject/Adjust, Filtered CSV Export & Immutable Audit Log', async () => {
    setTestClock('2026-11-30T03:30:00.000Z');
    const adminToken = await loginAsAdmin();

    // Register S-020 (staff without phone)
    await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Meena Kumari', staffId: 'S-020' });

    // Desk check-in
    const deskIn = await request(app)
      .post('/api/admin/attendance/desk-check-in')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ staffId: 'S-020', notes: 'No smartphone; checked in at gate desk' });
    expect(deskIn.status).toBe(201);
    expect(deskIn.body.attendance.source).toBe('desk_entry');

    // Dashboard shows Meena in "Who Is In Now"
    const dashRes = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.stats.inNowCount).toBe(1);
    expect(dashRes.body.inNow[0].staffId).toBe('S-020');

    // Desk check-out 9.5 hours later (6:30 PM IST => 13:00:00 UTC) -> 8h regular + 1.5h extra
    setTestClock('2026-11-30T13:00:00.000Z');
    const deskOut = await request(app)
      .post('/api/admin/attendance/desk-check-out')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ staffId: 'S-020' });
    expect(deskOut.status).toBe(200);
    expect(deskOut.body.attendance.regularHours).toBe(8);
    expect(deskOut.body.attendance.extraHours).toBe(1.5);
    expect(deskOut.body.attendance.extraHoursStatus).toBe('pending');

    const recordId = deskOut.body.attendance._id;

    // Editing without reason MUST fail
    const editWithoutReason = await request(app)
      .patch(`/api/admin/attendance/${recordId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ notes: 'Silent edit attempt' });
    expect(editWithoutReason.status).toBe(400);
    expect(editWithoutReason.body.error.code).toBe('REASON_REQUIRED');

    // Editing with valid reason succeeds and logs oldValue + newValue + reason
    const editWithReason = await request(app)
      .patch(`/api/admin/attendance/${recordId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        notes: '=CMD|calc',
        reason: 'Added supervisor shift verification note',
      });
    expect(editWithReason.status).toBe(200);

    // Extra hours: approve -> adjust (requires reason) -> reject
    const approveRes = await request(app)
      .patch(`/api/admin/attendance/${recordId}/extra-hours`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'approve' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.attendance.extraHoursStatus).toBe('approved');
    expect(approveRes.body.attendance.approvedExtraHours).toBe(1.5);

    const adjustNoReason = await request(app)
      .patch(`/api/admin/attendance/${recordId}/extra-hours`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'adjust', adjustedHours: 1.0 });
    expect(adjustNoReason.status).toBe(400);

    const adjustWithReason = await request(app)
      .patch(`/api/admin/attendance/${recordId}/extra-hours`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        decision: 'adjust',
        adjustedHours: 1.0,
        reason: '30m dinner break deducted per shift policy',
      });
    expect(adjustWithReason.status).toBe(200);
    expect(adjustWithReason.body.attendance.extraHoursStatus).toBe('adjusted');
    expect(adjustWithReason.body.attendance.approvedExtraHours).toBe(1);

    // CSV Export (Detailed & Summary) — formula-injection sanitized & logged in audit_log
    const csvDetailed = await request(app)
      .get('/api/admin/reports/export-csv?type=detailed&staffId=S-020')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvDetailed.status).toBe(200);
    expect(csvDetailed.headers['content-type']).toContain('text/csv');
    expect(csvDetailed.text).toContain('S-020');
    expect(csvDetailed.text).toContain("'=CMD|calc"); // Formula injection neutralized!

    const csvSummary = await request(app)
      .get('/api/admin/reports/export-csv?type=summary&staffId=S-020')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvSummary.status).toBe(200);
    expect(csvSummary.text).toContain('Meena Kumari');
    expect(csvSummary.text).toContain('1.00'); // Total Approved Extra Hours

    // Verify Audit Log contains all actions AND is strictly immutable over HTTP & Mongoose
    const auditRes = await request(app)
      .get('/api/admin/audit-log')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(auditRes.status).toBe(200);
    const actions = auditRes.body.logs.map((l) => l.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'STAFF_CREATED',
        'DESK_CHECK_IN',
        'DESK_CHECK_OUT',
        'ATTENDANCE_EDITED',
        'EXTRA_HOURS_UPDATED',
        'CSV_EXPORT',
      ])
    );

    const sampleAuditId = auditRes.body.logs[0]._id;
    const httpDeleteAudit = await request(app)
      .delete(`/api/admin/audit-log/${sampleAuditId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(httpDeleteAudit.status).toBe(403);
    expect(httpDeleteAudit.body.error.code).toBe('AUDIT_LOG_IMMUTABLE');

    await expect(
      AuditLog.updateOne({ _id: sampleAuditId }, { $set: { reason: 'tampered' } })
    ).rejects.toThrow(/permanent and cannot be changed/i);

    await expect(
      AuditLog.deleteOne({ _id: sampleAuditId })
    ).rejects.toThrow(/permanent and cannot be changed/i);
  });

  test('Edge Cases: Boundary shift cutoffs, empty/malformed inputs, expired 60s QR, borrowed-phone account switch, password reset session revocation & QR matrix invariants', async () => {
    let clockMs = new Date('2026-11-30T03:30:59.000Z').getTime(); // 09:00:59 AM IST -> on_time!
    setTestClock(() => new Date(clockMs));

    const adminToken = await loginAsAdmin();

    // 1. QR Matrix ISO/IEC 18004 structural invariants
    const { matrix, size, version } = createQrMatrix(
      'http://localhost:5173/scan?t=abcdef0123456789abcdef0123456789'
    );
    expect(size).toBe(version * 4 + 17);
    expect(matrix[0][0]).toBe(true); // Top-left finder corner
    expect(matrix[0][size - 1]).toBe(true); // Top-right finder corner
    expect(matrix[size - 1][0]).toBe(true); // Bottom-left finder corner
    expect(matrix[size - 8][8]).toBe(true); // Mandatory dark module

    // 2. Empty, unknown, and expired QR tokens
    const emptyRedeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'dev-edge')
      .send({ token: '   ' });
    expect(emptyRedeem.status).toBe(400);
    expect(emptyRedeem.body.error.code).toBe('QR_MISSING');

    const unknownRedeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'dev-edge')
      .send({ token: 'nonexistent-token-123' });
    expect(unknownRedeem.status).toBe(400);
    expect(unknownRedeem.body.error.code).toBe('QR_INVALID');

    const expiringQr = await getFreshQrToken(adminToken);
    clockMs += 61 * 1000; // +61s -> QR expired!
    const expiredRedeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('X-Device-Id', 'dev-edge')
      .send({ token: expiringQr });
    expect(expiredRedeem.status).toBe(410);
    expect(expiredRedeem.body.error.code).toBe('QR_EXPIRED');

    // 3. Invalid & duplicate staff registration inputs
    const badStaffId = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Test', staffId: 'BAD/$ID!' });
    expect(badStaffId.status).toBe(400);
    expect(badStaffId.body.error.code).toBe('INVALID_STAFF_ID');

    // 4. Exact boundary cutoff: 09:00:59 AM IST = on_time, 09:01:00 AM IST = late
    clockMs = new Date('2026-11-30T03:30:59.000Z').getTime();
    const freshAdmin = await loginAsAdmin();
    const staffA = await registerAndOnboardStaff(freshAdmin, {
      name: 'Anita Roy',
      staffId: 'S-101',
      deviceId: 'shared-phone',
    });

    const dupStaff = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${freshAdmin}`)
      .send({ name: 'Duplicate', staffId: 'S-101' });
    expect(dupStaff.status).toBe(409);

    const onTimeCheckIn = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${staffA.sessionToken}`)
      .set('X-Device-Id', 'shared-phone')
      .set('X-Scan-Pass', staffA.passId)
      .send({});
    expect(onTimeCheckIn.status).toBe(201);
    expect(onTimeCheckIn.body.arrivalStatus).toBe('on_time');

    // 5. Borrowed phone scenario: Anita's 12h session is on 'shared-phone',
    //    but Vikram borrows 'shared-phone', scans a QR, logs in as S-102, and checks in at 09:01:00 AM (late)!
    clockMs = new Date('2026-11-30T03:31:00.000Z').getTime(); // 09:01:00 AM IST
    const staffB = await registerAndOnboardStaff(freshAdmin, {
      name: 'Vikram Das',
      staffId: 'S-102',
      deviceId: 'vikram-own-phone',
    });

    const borrowedQr = await getFreshQrToken(freshAdmin);
    const borrowedRedeem = await request(app)
      .post('/api/staff/qr/redeem')
      .set('Authorization', `Bearer ${staffA.sessionToken}`)
      .set('X-Device-Id', 'shared-phone')
      .send({ token: borrowedQr });
    expect(borrowedRedeem.body.staff.staffId).toBe('S-101');

    // Switch account on that scan pass by logging in as S-102
    const switchLogin = await request(app)
      .post('/api/staff/auth/login')
      .set('X-Device-Id', 'shared-phone')
      .set('X-Scan-Pass', borrowedRedeem.body.scanPass.passId)
      .send({ staffId: 'S-102', password: staffB.permanentPassword });
    expect(switchLogin.status).toBe(200);
    expect(switchLogin.body.staff.staffId).toBe('S-102');

    const vikramCheckIn = await request(app)
      .post('/api/staff/attendance/check-in')
      .set('Authorization', `Bearer ${switchLogin.body.sessionToken}`)
      .set('X-Device-Id', 'shared-phone')
      .set('X-Scan-Pass', borrowedRedeem.body.scanPass.passId)
      .send({});
    expect(vikramCheckIn.status).toBe(201);
    expect(vikramCheckIn.body.arrivalStatus).toBe('late');

    // 6. Password Reset immediately revokes Staff A's earlier 12h browser session
    const resetRes = await request(app)
      .post(`/api/admin/staff/${staffA.staff._id}/reset-password`)
      .set('Authorization', `Bearer ${freshAdmin}`)
      .send({});
    expect(resetRes.status).toBe(200);

    const sessionCheckAfterReset = await request(app)
      .get('/api/staff/session')
      .set('Authorization', `Bearer ${staffA.sessionToken}`);
    expect(sessionCheckAfterReset.body.authenticated).toBe(false);

    // 7. Manual attendance checkOut < checkIn & invalid settings validation
    const invalidManual = await request(app)
      .post('/api/admin/attendance/manual')
      .set('Authorization', `Bearer ${freshAdmin}`)
      .send({
        staffId: 'S-101',
        checkIn: '2026-11-30T10:00:00.000Z',
        checkOut: '2026-11-30T08:00:00.000Z',
        reason: 'Backwards timestamps test',
      });
    expect(invalidManual.status).toBe(400);
    expect(invalidManual.body.error.code).toBe('CHECK_OUT_BEFORE_CHECK_IN');

    const badSettings = await request(app)
      .put('/api/admin/settings')
      .set('Authorization', `Bearer ${freshAdmin}`)
      .send({ timezone: 'Invalid/Zone_Name' });
    expect(badSettings.status).toBe(400);
    expect(badSettings.body.code || badSettings.body.error.code).toBe('INVALID_TIMEZONE');

    // 8. Two-Frontend QR URL resolution (Admin Frontend :5174 -> Staff Frontend :5173, LAN IP mapping, malformed origin rejection)
    const qrFromAdminFrontend = await request(app)
      .get('/api/admin/qr/current?adminOrigin=http%3A%2F%2Flocalhost%3A5174')
      .set('Origin', 'http://localhost:5174')
      .set('Authorization', `Bearer ${freshAdmin}`);
    expect(qrFromAdminFrontend.status).toBe(200);
    expect(qrFromAdminFrontend.body.scanUrl).toMatch(
      /^http:\/\/localhost:5173\/scan\?t=/
    );

    const qrFromLanAdmin = await request(app)
      .get('/api/admin/qr/current?adminOrigin=http%3A%2F%2F192.168.1.50%3A5174')
      .set('Authorization', `Bearer ${freshAdmin}`);
    expect(qrFromLanAdmin.status).toBe(200);
    expect(qrFromLanAdmin.body.scanUrl).toMatch(
      /^http:\/\/192.168.1.50:5173\/scan\?t=/
    );

    const qrMalformedOrigin = await request(app)
      .get(
        '/api/admin/qr/current?staffOrigin=javascript%3Aalert(1)&adminOrigin=not-a-valid-url'
      )
      .set('Authorization', `Bearer ${freshAdmin}`);
    expect(qrMalformedOrigin.status).toBe(200);
    expect(qrMalformedOrigin.body.scanUrl).toMatch(
      /^http:\/\/localhost:5173\/scan\?t=/
    );

    // 9. Production SPA static fallback (separate Staff & Admin dist bundles + JS assets) vs 404 routes
    const staffSpaRes = await request(app).get('/scan?t=test123');
    expect(staffSpaRes.status).toBe(200);
    expect(staffSpaRes.headers['content-type']).toContain('text/html');
    expect(staffSpaRes.text).toContain('Staff Check-In');
    const staffAssetMatch = staffSpaRes.text.match(/\/assets\/[^"']+\.js/);
    expect(staffAssetMatch).toBeTruthy();
    const staffJsRes = await request(app).get(staffAssetMatch[0]);
    expect(staffJsRes.status).toBe(200);

    const adminSpaRes = await request(app).get('/admin/login');
    expect(adminSpaRes.status).toBe(200);
    expect(adminSpaRes.headers['content-type']).toContain('text/html');
    expect(adminSpaRes.text).toContain('Admin Panel');
    const adminAssetMatch = adminSpaRes.text.match(/\/assets\/[^"']+\.js/);
    expect(adminAssetMatch).toBeTruthy();
    const adminJsRes = await request(app).get(adminAssetMatch[0]);
    expect(adminJsRes.status).toBe(200);

    const missingAsset404 = await request(app).get('/assets/nonexistent-chunk.js');
    expect(missingAsset404.status).toBe(404);

    const api404 = await request(app).get('/api/unknown-route');
    expect(api404.status).toBe(404);
    expect(api404.body.error.code).toBe('NOT_FOUND');
  });
});
