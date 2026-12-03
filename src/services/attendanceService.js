const Attendance = require('../models/Attendance');
const Staff = require('../models/Staff');
const { getSettings } = require('./settingsService');
const { consumeScanPassAtomically } = require('./qrService');
const { assertStaffEligible } = require('./staffAuthService');
const { recordAudit } = require('./auditService');
const {
  now,
  formatDateKey,
  formatTimeDisplay,
  evaluateArrivalStatus,
  calculateDurationSplit,
} = require('../utils/time');
const {
  resolveSnapshotMonthlySalary,
  resolveSnapshotRate,
  calculateAttendanceSalary,
} = require('../utils/salary');
const { AppError } = require('../utils/errors');

async function staffCheckIn({ staff, settings, passId, deviceId }) {
  assertStaffEligible(staff, settings, { allowPasswordChangePending: false });

  // Pre-check open session before consuming scan pass
  const existingOpen = await Attendance.findOne({
    staff: staff._id,
    checkOut: null,
  });
  if (existingOpen) {
    throw new AppError(
      409,
      'ALREADY_CHECKED_IN',
      'You already have an open check-in session.',
      'Scan the QR code to Check Out instead, or speak to the admin if a correction is needed.'
    );
  }

  // Atomically consume the 3-minute scan pass (prevents double-tap replay)
  await consumeScanPassAtomically({
    passId,
    deviceId,
    staffId: staff._id,
    action: 'check_in',
  });

  const checkInTime = now();
  const timezone = settings.timezone || 'Asia/Kolkata';
  const dateKey = formatDateKey(checkInTime, timezone);
  const arrivalStatus = evaluateArrivalStatus(checkInTime, {
    shiftStartTime: settings.shiftStartTime,
    gracePeriodMinutes: settings.gracePeriodMinutes,
    timezone,
  });

  let attendance;
  try {
    attendance = await Attendance.create({
      staff: staff._id,
      staffId: staff.staffId,
      staffName: staff.name,
      date: dateKey,
      checkIn: checkInTime,
      checkOut: null,
      monthlyTotalSalary: resolveSnapshotMonthlySalary(staff.totalSalary),
      salaryPerMinute: resolveSnapshotRate(staff.salaryPerMinute),
      payableMinutes: 0,
      totalSalary: 0,
      arrivalStatus,
      status: 'checked_in',
      needsReview: false,
      source: 'qr_scan',
    });
  } catch (err) {
    if (err && err.code === 11000) {
      throw new AppError(
        409,
        'ALREADY_CHECKED_IN',
        'You are already checked in.',
        'Only one open session is allowed per staff member.'
      );
    }
    throw err;
  }

  const isFirstEverCheckIn = !staff.hasCheckedInBefore;
  if (isFirstEverCheckIn) {
    await Staff.updateOne(
      { _id: staff._id },
      { $set: { hasCheckedInBefore: true } }
    );
  }

  const firstName = staff.name.trim().split(/\s+/)[0];
  const formattedTime = formatTimeDisplay(checkInTime, timezone);
  const message = isFirstEverCheckIn
    ? `Welcome, ${firstName}! Checked in at ${formattedTime}.`
    : `Checked in at ${formattedTime}.`;

  return {
    attendance,
    message,
    formattedTime,
    arrivalStatus,
    isFirstEverCheckIn,
    serverTime: checkInTime,
  };
}

async function staffCheckOut({ staff, settings, passId, deviceId }) {
  assertStaffEligible(staff, settings, { allowPasswordChangePending: false });

  const openSession = await Attendance.findOne({
    staff: staff._id,
    checkOut: null,
  });

  if (!openSession) {
    throw new AppError(
      409,
      'NO_OPEN_SESSION',
      'No open check-in session was found for your account.',
      'If you have not checked in yet today, scan the QR code to check in.'
    );
  }

  await consumeScanPassAtomically({
    passId,
    deviceId,
    staffId: staff._id,
    action: 'check_out',
  });

  const checkOutTime = now();
  const timezone = settings.timezone || 'Asia/Kolkata';
  const split = calculateDurationSplit(openSession.checkIn, checkOutTime, {
    standardWorkHours: settings.standardWorkHours || 12,
    allowExtraHours: true,
  });

  const hasExtra = split.extraMinutes > 0;
  const snapshotMonthly = resolveSnapshotMonthlySalary(
    staff.totalSalary,
    openSession.monthlyTotalSalary
  );
  const snapshotRate = resolveSnapshotRate(
    staff.salaryPerMinute,
    openSession.salaryPerMinute
  );
  const salaryCalc = calculateAttendanceSalary(
    {
      date: openSession.date,
      checkIn: openSession.checkIn,
      checkOut: checkOutTime,
      status: 'checked_out',
      totalMinutes: split.totalMinutes,
      regularMinutes: split.regularMinutes,
      extraMinutes: split.extraMinutes,
      extraHoursStatus: hasExtra ? 'pending' : 'none',
      approvedExtraHours: hasExtra ? null : 0,
      monthlyTotalSalary: snapshotMonthly,
      salaryPerMinute: snapshotRate,
      advancePaid: openSession.advancePaid || 0,
    },
    {
      fallbackMonthlySalary: staff.totalSalary,
      fallbackSalaryPerMinute: staff.salaryPerMinute,
      standardWorkHours: settings.standardWorkHours || 12,
    }
  );

  const updated = await Attendance.findOneAndUpdate(
    { _id: openSession._id, checkOut: null },
    {
      $set: {
        checkOut: checkOutTime,
        status: 'checked_out',
        totalMinutes: split.totalMinutes,
        regularMinutes: split.regularMinutes,
        extraMinutes: split.extraMinutes,
        regularHours: split.regularHours,
        extraHours: split.extraHours,
        extraHoursStatus: hasExtra ? 'pending' : 'none',
        approvedExtraHours: hasExtra ? null : 0,
        monthlyTotalSalary: snapshotMonthly,
        salaryPerMinute: snapshotRate,
        payableMinutes: salaryCalc.payableMinutes,
        totalSalary: salaryCalc.totalSalary,
      },
    },
    { new: true }
  );

  if (!updated) {
    throw new AppError(
      409,
      'SESSION_ALREADY_CLOSED',
      'Your session was already checked out.',
      'No further action is required.'
    );
  }

  const formattedTime = formatTimeDisplay(checkOutTime, timezone);
  const message = `Checked out at ${formattedTime}. Total time: ${split.formattedTotal}.`;
  const extraTimeNotice = hasExtra
    ? `Extra time (${split.formattedExtra}) is waiting for admin approval.`
    : null;

  return {
    attendance: updated,
    message,
    extraTimeNotice,
    formattedTime,
    duration: split,
    serverTime: checkOutTime,
  };
}

async function adminDeskCheckIn({ staffId, adminUsername, notes = '' }) {
  const settings = await getSettings();
  const normalizedId = String(staffId || '')
    .trim()
    .toUpperCase();
  const staff = await Staff.findOne({ staffId: normalizedId });

  if (!staff) {
    throw new AppError(
      404,
      'STAFF_NOT_FOUND',
      `Staff member "${normalizedId}" not found.`,
      'Verify the Staff ID or register the staff member first.'
    );
  }
  if (staff.status !== 'active') {
    throw new AppError(
      403,
      'ACCOUNT_INACTIVE',
      `Cannot check in inactive staff member "${staff.staffId}".`,
      'Reactivate the staff account first if they have returned.'
    );
  }

  const existingOpen = await Attendance.findOne({
    staff: staff._id,
    checkOut: null,
  });
  if (existingOpen) {
    throw new AppError(
      409,
      'ALREADY_CHECKED_IN',
      `${staff.name} (${staff.staffId}) already has an open session.`,
      'Use Desk Check Out when they leave.'
    );
  }

  const checkInTime = now();
  const timezone = settings.timezone || 'Asia/Kolkata';
  const dateKey = formatDateKey(checkInTime, timezone);
  const arrivalStatus = evaluateArrivalStatus(checkInTime, {
    shiftStartTime: settings.shiftStartTime,
    gracePeriodMinutes: settings.gracePeriodMinutes,
    timezone,
  });

  const attendance = await Attendance.create({
    staff: staff._id,
    staffId: staff.staffId,
    staffName: staff.name,
    date: dateKey,
    checkIn: checkInTime,
    checkOut: null,
    monthlyTotalSalary: resolveSnapshotMonthlySalary(staff.totalSalary),
    salaryPerMinute: resolveSnapshotRate(staff.salaryPerMinute),
    payableMinutes: 0,
    totalSalary: 0,
    arrivalStatus,
    status: 'checked_in',
    needsReview: false,
    source: 'desk_entry',
    notes: notes || 'Desk entry check-in (staff without phone)',
  });

  if (!staff.hasCheckedInBefore) {
    staff.hasCheckedInBefore = true;
    await staff.save();
  }

  await recordAudit({
    admin: adminUsername,
    action: 'DESK_CHECK_IN',
    targetType: 'attendance',
    targetId: String(attendance._id),
    oldValue: null,
    newValue: {
      staffId: staff.staffId,
      checkIn: checkInTime,
      arrivalStatus,
      source: 'desk_entry',
    },
    reason: notes || 'Desk check-in for staff without phone',
  });

  return attendance;
}

async function adminDeskCheckOut({ staffId, adminUsername, notes = '' }) {
  const settings = await getSettings();
  const normalizedId = String(staffId || '')
    .trim()
    .toUpperCase();
  const staff = await Staff.findOne({ staffId: normalizedId });

  if (!staff) {
    throw new AppError(
      404,
      'STAFF_NOT_FOUND',
      `Staff member "${normalizedId}" not found.`,
      'Verify the Staff ID.'
    );
  }

  const openSession = await Attendance.findOne({
    staff: staff._id,
    checkOut: null,
  });

  if (!openSession) {
    throw new AppError(
      409,
      'NO_OPEN_SESSION',
      `${staff.name} (${staff.staffId}) does not have an open check-in session.`,
      'Check them in first or add a manual attendance record.'
    );
  }

  const oldSnapshot = openSession.toObject();
  const checkOutTime = now();
  const split = calculateDurationSplit(openSession.checkIn, checkOutTime, {
    standardWorkHours: settings.standardWorkHours || 12,
    allowExtraHours: true,
  });
  const hasExtra = split.extraMinutes > 0;
  const snapshotMonthly = resolveSnapshotMonthlySalary(
    staff.totalSalary,
    openSession.monthlyTotalSalary
  );
  const snapshotRate = resolveSnapshotRate(
    staff.salaryPerMinute,
    openSession.salaryPerMinute
  );
  const salaryCalc = calculateAttendanceSalary(
    {
      date: openSession.date,
      checkIn: openSession.checkIn,
      checkOut: checkOutTime,
      status: 'checked_out',
      totalMinutes: split.totalMinutes,
      regularMinutes: split.regularMinutes,
      extraMinutes: split.extraMinutes,
      extraHoursStatus: hasExtra ? 'pending' : 'none',
      approvedExtraHours: hasExtra ? null : 0,
      monthlyTotalSalary: snapshotMonthly,
      salaryPerMinute: snapshotRate,
      advancePaid: openSession.advancePaid || 0,
    },
    {
      fallbackMonthlySalary: staff.totalSalary,
      fallbackSalaryPerMinute: staff.salaryPerMinute,
      standardWorkHours: settings.standardWorkHours || 12,
    }
  );

  openSession.checkOut = checkOutTime;
  openSession.status = 'checked_out';
  openSession.totalMinutes = split.totalMinutes;
  openSession.regularMinutes = split.regularMinutes;
  openSession.extraMinutes = split.extraMinutes;
  openSession.regularHours = split.regularHours;
  openSession.extraHours = split.extraHours;
  openSession.extraHoursStatus = hasExtra ? 'pending' : 'none';
  openSession.approvedExtraHours = hasExtra ? null : 0;
  openSession.monthlyTotalSalary = snapshotMonthly;
  openSession.salaryPerMinute = snapshotRate;
  openSession.payableMinutes = salaryCalc.payableMinutes;
  openSession.totalSalary = salaryCalc.totalSalary;
  if (notes) {
    openSession.notes = openSession.notes
      ? `${openSession.notes} | ${notes}`
      : notes;
  }
  await openSession.save();

  await recordAudit({
    admin: adminUsername,
    action: 'DESK_CHECK_OUT',
    targetType: 'attendance',
    targetId: String(openSession._id),
    oldValue: {
      status: oldSnapshot.status,
      checkOut: oldSnapshot.checkOut,
    },
    newValue: {
      staffId: staff.staffId,
      checkOut: checkOutTime,
      totalMinutes: split.totalMinutes,
      regularHours: split.regularHours,
      extraHours: split.extraHours,
      source: openSession.source,
    },
    reason: notes || 'Desk check-out for staff without phone',
  });

  return openSession;
}

module.exports = {
  staffCheckIn,
  staffCheckOut,
  adminDeskCheckIn,
  adminDeskCheckOut,
};
