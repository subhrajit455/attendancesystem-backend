const app = require('../src/app');
const { env } = require('../src/config/env');
const { ensureSeedAdminAndSettings } = require('../src/seed/seedDefaultAdmin');
const { setTestClock, resetTestClock } = require('../src/utils/time');
const {
  startTestDb,
  clearTestDb,
  stopTestDb,
  apiRequest: request,
} = require('./helpers/testDb');

jest.setTimeout(60000);

describe('Staff Salary / Minute & Check-In/Out Salary Calculation', () => {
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
  });

  async function loginAsAdmin() {
    const res = await request(app).post('/api/admin/auth/login').send({
      username: env.DEFAULT_ADMIN_USERNAME,
      password: env.DEFAULT_ADMIN_PASSWORD,
    });
    expect(res.status).toBe(200);
    return res.body.token;
  }

  test('registers staff with salaryPerMinute, rejects negative rates, and calculates short & overtime session salaries', async () => {
    const adminToken = await loginAsAdmin();

    // Reject negative salary/min
    const badRes = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bad Rate',
        staffId: 'S-BAD',
        salaryPerMinute: -5,
      });
    expect(badRes.status).toBe(400);
    expect(badRes.body.error.code).toBe('INVALID_SALARY_PER_MINUTE');

    // Register staff with ₹10/min
    const regRes = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Rahul Verma',
        staffId: 'RAHUL123',
        phone: '9800011122',
        salaryPerMinute: 10,
      });
    expect(regRes.status).toBe(201);
    expect(regRes.body.staff.salaryPerMinute).toBe(10);

    // 1. Short 3-minute desk session (1:20 PM -> 1:23 PM = 3m * ₹10 = ₹30)
    setTestClock('2026-12-02T07:50:00.000Z'); // 1:20 PM IST
    const deskIn = await request(app)
      .post('/api/admin/attendance/desk-check-in')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ staffId: 'RAHUL123' });
    expect(deskIn.status).toBe(201);

    setTestClock('2026-12-02T07:53:00.000Z'); // 1:23 PM IST
    const deskOut = await request(app)
      .post('/api/admin/attendance/desk-check-out')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ staffId: 'RAHUL123' });
    expect(deskOut.status).toBe(200);
    expect(deskOut.body.attendance.payableMinutes).toBe(3);
    expect(deskOut.body.attendance.totalSalary).toBe(30);

    // 2. Manual overtime session: 9h 30m (480m reg + 90m extra) * ₹10/min
    const manualRes = await request(app)
      .post('/api/admin/attendance/manual')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        staffId: 'RAHUL123',
        checkIn: '2026-12-01T03:30:00.000Z', // 09:00 IST
        checkOut: '2026-12-01T13:00:00.000Z', // 18:30 IST (570 min)
        reason: 'Recorded full overtime shift',
      });
    expect(manualRes.status).toBe(201);
    const overtimeId = manualRes.body.attendance._id;
    expect(manualRes.body.attendance.payableMinutes).toBe(480);
    expect(manualRes.body.attendance.totalSalary).toBe(4800);
    expect(manualRes.body.attendance.pendingExtraMinutes).toBe(90);
    expect(manualRes.body.attendance.pendingExtraSalary).toBe(900);

    // Approve extra hours -> 570m * ₹10 = ₹5,700
    const approveRes = await request(app)
      .patch(`/api/admin/attendance/${overtimeId}/extra-hours`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'approve' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.attendance.payableMinutes).toBe(570);
    expect(approveRes.body.attendance.totalSalary).toBe(5700);
    expect(approveRes.body.attendance.pendingExtraMinutes).toBe(0);

    // Adjust extra hours to 0.5h (30m) -> 510m * ₹10 = ₹5,100
    const adjustRes = await request(app)
      .patch(`/api/admin/attendance/${overtimeId}/extra-hours`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        decision: 'adjust',
        adjustedHours: 0.5,
        reason: '30m break deducted',
      });
    expect(adjustRes.status).toBe(200);
    expect(adjustRes.body.attendance.payableMinutes).toBe(510);
    expect(adjustRes.body.attendance.totalSalary).toBe(5100);

    // Reject extra hours -> 480m * ₹10 = ₹4,800
    const rejectRes = await request(app)
      .patch(`/api/admin/attendance/${overtimeId}/extra-hours`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'reject' });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.attendance.payableMinutes).toBe(480);
    expect(rejectRes.body.attendance.totalSalary).toBe(4800);

    // Verify GET /api/admin/attendance aggregates totals across both sessions (3m + 480m = 483m -> ₹4,830)
    const listRes = await request(app)
      .get('/api/admin/attendance?staffId=RAHUL123')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.totals.totalPayableMinutes).toBe(483);
    expect(listRes.body.totals.totalSalary).toBe(4830);

    // Verify Reports Preview & CSV include salary totals
    const previewRes = await request(app)
      .get('/api/admin/reports/preview?staffId=RAHUL123')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.summary[0].salaryPerMinute).toBe(10);
    expect(previewRes.body.summary[0].totalPayableMinutes).toBe(483);
    expect(previewRes.body.summary[0].totalSalary).toBe(4830);

    const summaryCsv = await request(app)
      .get('/api/admin/reports/export-csv?type=summary&staffId=RAHUL123')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(summaryCsv.status).toBe(200);
    expect(summaryCsv.text).toContain('Total Salary');
    expect(summaryCsv.text).toContain('4830.00');
  });

  test('updates salaryPerMinute for existing staff and applies it to unrated sessions', async () => {
    const adminToken = await loginAsAdmin();

    // Register staff without initial salary/min (defaults to 0)
    const regRes = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Test Staff',
        staffId: 'TEST123',
      });
    expect(regRes.status).toBe(201);
    expect(regRes.body.staff.salaryPerMinute).toBe(0);

    // Record 10-minute manual session while rate was 0
    await request(app)
      .post('/api/admin/attendance/manual')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        staffId: 'TEST123',
        checkIn: '2026-12-02T04:00:00.000Z',
        checkOut: '2026-12-02T04:10:00.000Z',
        reason: '10m test shift',
      });

    // Update salary/min to ₹2.5/min
    const patchSalary = await request(app)
      .patch(`/api/admin/staff/${regRes.body.staff._id}/salary`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ salaryPerMinute: 2.5 });
    expect(patchSalary.status).toBe(200);
    expect(patchSalary.body.staff.salaryPerMinute).toBe(2.5);

    // Unrated session now calculates 10m * ₹2.5 = ₹25
    const listRes = await request(app)
      .get('/api/admin/attendance?staffId=TEST123')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.records[0].salaryPerMinute).toBe(2.5);
    expect(listRes.body.records[0].payableMinutes).toBe(10);
    expect(listRes.body.records[0].totalSalary).toBe(25);
  });
});
