const Staff = require('../models/Staff');
const { AppError } = require('./errors');

function parseSalaryPerMinute(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 0;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AppError(
      400,
      'INVALID_SALARY_PER_MINUTE',
      'Salary per minute must be a valid non-negative number.',
      'Enter 0 or a positive amount per minute (for example 2.5).'
    );
  }
  return Number(parsed.toFixed(4));
}

function resolveSnapshotRate(staffSalaryPerMinute, existingSnapshot = null) {
  const staffRate = Number(staffSalaryPerMinute || 0);
  if (Number.isFinite(staffRate) && staffRate > 0) {
    return Number(staffRate.toFixed(4));
  }
  if (
    existingSnapshot !== null &&
    existingSnapshot !== undefined &&
    Number.isFinite(Number(existingSnapshot)) &&
    Number(existingSnapshot) > 0
  ) {
    return Number(Number(existingSnapshot).toFixed(4));
  }
  return null;
}

function calculateAttendanceSalary(record, fallbackSalaryPerMinute = 0) {
  const snapshotRate =
    record &&
    record.salaryPerMinute !== null &&
    record.salaryPerMinute !== undefined &&
    Number(record.salaryPerMinute) > 0
      ? Number(record.salaryPerMinute)
      : Number(fallbackSalaryPerMinute || 0);

  const salaryPerMinute =
    Number.isFinite(snapshotRate) && snapshotRate >= 0
      ? Number(snapshotRate.toFixed(4))
      : 0;

  if (!record || !record.checkOut || record.status === 'checked_in') {
    return {
      salaryPerMinute,
      elapsedSeconds: 0,
      workedMinutes: 0,
      regularMinutes: 0,
      approvedExtraMinutes: 0,
      pendingExtraMinutes: 0,
      payableMinutes: 0,
      regularSalary: 0,
      extraSalary: 0,
      pendingExtraSalary: 0,
      totalSalary: 0,
    };
  }

  const startMs = new Date(record.checkIn).getTime();
  const endMs = new Date(record.checkOut).getTime();
  const elapsedSeconds =
    Number.isFinite(startMs) && Number.isFinite(endMs)
      ? Math.max(0, Math.floor((endMs - startMs) / 1000))
      : 0;

  const workedMinutes = Math.max(0, Math.floor(Number(record.totalMinutes) || 0));
  const regularMinutes = Math.max(
    0,
    Math.floor(Number(record.regularMinutes) || 0)
  );
  const rawExtraMinutes = Math.max(
    0,
    Math.floor(Number(record.extraMinutes) || 0)
  );

  let approvedExtraMinutes = 0;
  let pendingExtraMinutes = 0;

  if (record.status !== 'auto_closed') {
    if (record.extraHoursStatus === 'approved') {
      approvedExtraMinutes = rawExtraMinutes;
    } else if (record.extraHoursStatus === 'adjusted') {
      approvedExtraMinutes = Math.max(
        0,
        Math.round(Number(record.approvedExtraHours || 0) * 60)
      );
    } else if (record.extraHoursStatus === 'pending') {
      pendingExtraMinutes = rawExtraMinutes;
    }
  }

  const payableMinutes = regularMinutes + approvedExtraMinutes;
  const regularSalary = Number((regularMinutes * salaryPerMinute).toFixed(2));
  const extraSalary = Number((approvedExtraMinutes * salaryPerMinute).toFixed(2));
  const pendingExtraSalary = Number(
    (pendingExtraMinutes * salaryPerMinute).toFixed(2)
  );
  const totalSalary = Number((payableMinutes * salaryPerMinute).toFixed(2));

  return {
    salaryPerMinute,
    elapsedSeconds,
    workedMinutes,
    regularMinutes,
    approvedExtraMinutes,
    pendingExtraMinutes,
    payableMinutes,
    regularSalary,
    extraSalary,
    pendingExtraSalary,
    totalSalary,
  };
}

async function enrichAttendanceRecordsWithSalary(records = []) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      records: [],
      totals: {
        totalSessions: 0,
        completedSessions: 0,
        totalPayableMinutes: 0,
        totalPendingExtraMinutes: 0,
        totalSalary: 0,
        totalPendingExtraSalary: 0,
      },
    };
  }

  const staffIds = Array.from(
    new Set(records.map((r) => r.staffId).filter(Boolean))
  );
  const staffDocs =
    staffIds.length > 0
      ? await Staff.find({ staffId: { $in: staffIds } })
      : [];

  const rateByStaffId = new Map(
    staffDocs.map((s) => [s.staffId, Number(s.salaryPerMinute || 0)])
  );

  let completedSessions = 0;
  let totalPayableMinutes = 0;
  let totalPendingExtraMinutes = 0;
  let totalSalary = 0;
  let totalPendingExtraSalary = 0;

  const enriched = records.map((doc) => {
    const obj = typeof doc.toJSON === 'function' ? doc.toJSON() : { ...doc };
    const fallbackRate = rateByStaffId.get(obj.staffId) || 0;
    const calc = calculateAttendanceSalary(obj, fallbackRate);

    if (obj.checkOut && obj.status !== 'checked_in') {
      completedSessions += 1;
    }
    totalPayableMinutes += calc.payableMinutes;
    totalPendingExtraMinutes += calc.pendingExtraMinutes;
    totalSalary += calc.totalSalary;
    totalPendingExtraSalary += calc.pendingExtraSalary;

    return {
      ...obj,
      salaryPerMinute: calc.salaryPerMinute,
      elapsedSeconds: calc.elapsedSeconds,
      payableMinutes: calc.payableMinutes,
      approvedExtraMinutes: calc.approvedExtraMinutes,
      pendingExtraMinutes: calc.pendingExtraMinutes,
      regularSalary: calc.regularSalary,
      extraSalary: calc.extraSalary,
      pendingExtraSalary: calc.pendingExtraSalary,
      totalSalary: calc.totalSalary,
    };
  });

  return {
    records: enriched,
    totals: {
      totalSessions: enriched.length,
      completedSessions,
      totalPayableMinutes,
      totalPendingExtraMinutes,
      totalSalary: Number(totalSalary.toFixed(2)),
      totalPendingExtraSalary: Number(totalPendingExtraSalary.toFixed(2)),
    },
  };
}

module.exports = {
  parseSalaryPerMinute,
  resolveSnapshotRate,
  calculateAttendanceSalary,
  enrichAttendanceRecordsWithSalary,
};
