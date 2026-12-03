const app = require('../src/app');
const { env } = require('../src/config/env');
const { ensureSeedAdminAndSettings } = require('../src/seed/seedDefaultAdmin');
const { setTestClock, resetTestClock } = require('../src/utils/time');
const { computePayScheduleDates } = require('../src/utils/salary');
const {
  startTestDb,
  clearTestDb,
  stopTestDb,
  apiRequest: request,
} = require('./helpers/testDb');

jest.setTimeout(60000);

describe('Total Salary (Hours + Calendar Month), Advance Pay & Pay Dates', () => {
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

  test('calculates hourly & overtime salary from Total Salary (30d vs 31d month), tracks green/red Advance Pay, and computes Weekly/Monthly Pay Dates', async () => {
    const adminToken = await loginAsAdmin();

    // Reject negative totalSalary
    const badRes = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Bad Salary',
        staffId: 'S-BAD',
        totalSalary: -1000,
      });
    expect(badRes.status).toBe(400);
    expect(badRes.body.error.code).toBe('INVALID_TOTAL_SALARY');

    // Register staff with Total Monthly Salary = ₹36,000, Joining Date = 2026-11-10 (30-day November)
    // In November (30 days * 12h = 360h), hourlyRate = 36000 / 360 = ₹100/hr!
    const regRes = await request(app)
      .post('/api/admin/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Rahul Verma',
        staffId: 'RAHUL123',
        phone: '9800011122',
        totalSalary: 36000,
        joiningDate: '2026-11-10',
      });
    expect(regRes.status).toBe(201);
    expect(regRes.body.staff.totalSalary).toBe(36000);
    expect(regRes.body.staff.joiningDate).toBe('2026-11-10');

    // Manual shift in November (30d month): 14 hours (12h reg + 2h extra) @ ₹100/hr
    // Regular = ₹1,200, Pending Extra = ₹200 -> Approved = ₹1,400!
    const novShift = await request(app)
      .post('/api/admin/attendance/manual')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        staffId: 'RAHUL123',
        checkIn: '2026-11-12T03:30:00.000Z', // 09:00 IST on 2026-11-12
        checkOut: '2026-11-12T17:30:00.000Z', // 23:00 IST (14h = 840m)
        reason: '14h November shift',
      });
    expect(novShift.status).toBe(201);
    const attId = novShift.body.attendance._id;
    expect(novShift.body.attendance.daysInMonth).toBe(30);
    expect(novShift.body.attendance.standardWorkHours).toBe(12);
    expect(novShift.body.attendance.hourlyRate).toBe(100);
    expect(novShift.body.attendance.totalSalary).toBe(1200); // 12h regular confirmed
    expect(novShift.body.attendance.pendingExtraSalary).toBe(200); // 2h pending
    // Joining 2026-11-10 -> Weekly pay = 2026-11-17, Monthly pay = 2026-12-10 (30d cycle)
    expect(novShift.body.attendance.weeklyPayDate).toBe('2026-11-17');
    expect(novShift.body.attendance.monthlyPayDate).toBe('2026-12-10');
    expect(novShift.body.attendance.monthlyCycleDays).toBe(30);

    // Approve 2h extra -> Total Salary becomes ₹1,400!
    const approveRes = await request(app)
      .patch(`/api/admin/attendance/${attId}/extra-hours`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'approve' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.attendance.totalSalary).toBe(1400);
    expect(approveRes.body.attendance.extraSalary).toBe(200);

    // Advance Pay Case 1: Salary = ₹1,400, Admin pays ₹500 -> GREEN ('within_salary', remaining ₹900)
    const advGreen = await request(app)
      .patch(`/api/admin/attendance/${attId}/advance-pay`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ advancePaid: 500, note: 'Half advance' });
    expect(advGreen.status).toBe(200);
    expect(advGreen.body.attendance.advancePaid).toBe(500);
    expect(advGreen.body.attendance.advanceStatus).toBe('within_salary');
    expect(advGreen.body.attendance.remainingSalary).toBe(900);
    expect(advGreen.body.attendance.extraAdvancePaid).toBe(0);

    // Advance Pay Case 2: Salary = ₹1,400, Admin pays ₹1,500 -> RED ('extra_paid', ₹100 extra paid)
    const advRed = await request(app)
      .patch(`/api/admin/attendance/${attId}/advance-pay`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ advancePaid: 1500, note: 'Extra advance given' });
    expect(advRed.status).toBe(200);
    expect(advRed.body.attendance.advancePaid).toBe(1500);
    expect(advRed.body.attendance.advanceStatus).toBe('extra_paid');
    expect(advRed.body.attendance.remainingSalary).toBe(0);
    expect(advRed.body.attendance.extraAdvancePaid).toBe(100);

    // 31-day December calendar check: 2026-12-15 shift has 31 days in month & next monthly pay 2027-01-10 (31d cycle)
    const decShift = await request(app)
      .post('/api/admin/attendance/manual')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        staffId: 'RAHUL123',
        checkIn: '2026-12-15T03:30:00.000Z',
        checkOut: '2026-12-15T15:30:00.000Z', // 12h shift in 31d month -> 36000 / 31 = ₹1,161.29
        reason: '12h December shift',
      });
    expect(decShift.status).toBe(201);
    expect(decShift.body.attendance.daysInMonth).toBe(31);
    expect(decShift.body.attendance.totalSalary).toBe(1161.29);
    expect(decShift.body.attendance.monthlyPayDate).toBe('2027-01-10');
    expect(decShift.body.attendance.monthlyCycleDays).toBe(31);
  });

  test('clamps end-of-month joining dates accurately across 28/29/30/31-day calendar months', () => {
    // Joined Jan 31, 2026 -> 1st monthly pay in 28-day Feb 2026 is 2026-02-28 (28d cycle)
    const feb2026 = computePayScheduleDates('2026-01-31', '2026-02-10');
    expect(feb2026.weeklyPayDate).toBe('2026-02-14');
    expect(feb2026.monthlyPayDate).toBe('2026-02-28');
    expect(feb2026.monthlyCycleDays).toBe(28);

    // Joined Dec 2, 2026 -> 1st weekly pay = 2026-12-09, 1st monthly pay = 2027-01-02 (31d cycle)
    const dec2026 = computePayScheduleDates('2026-12-02', '2026-12-02');
    expect(dec2026.weeklyPayDate).toBe('2026-12-09');
    expect(dec2026.monthlyPayDate).toBe('2027-01-02');
    expect(dec2026.monthlyCycleDays).toBe(31);
  });
});
