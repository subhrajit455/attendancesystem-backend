const Staff = require('../models/Staff');
<<<<<<< HEAD
const { getSettings } = require('../services/settingsService');
const { formatDateKey, now } = require('./time');
const { AppError } = require('./errors');

const DAY_MS = 24 * 60 * 60 * 1000;

function parseMonthlySalary(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 0;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AppError(
      400,
      'INVALID_TOTAL_SALARY',
      'Total salary must be a valid non-negative number.',
      'Enter 0 or a positive total monthly salary amount (for example 15000).'
    );
  }
  return Number(parsed.toFixed(2));
}

=======
const { AppError } = require('./errors');

>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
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

<<<<<<< HEAD
function parseAdvanceAmount(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 0;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AppError(
      400,
      'INVALID_ADVANCE_AMOUNT',
      'Advance payment must be a valid non-negative amount.',
      'Enter 0 or a positive rupee amount.'
    );
  }
  return Number(parsed.toFixed(2));
}

function parseJoiningDate(value, timezone = 'Asia/Kolkata') {
  if (value === undefined || value === null || String(value).trim() === '') {
    return formatDateKey(now(), timezone);
  }
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (
      check.getUTCFullYear() === y &&
      check.getUTCMonth() === m - 1 &&
      check.getUTCDate() === d
    ) {
      return raw;
    }
  }
  const parsedDate = new Date(raw);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new AppError(
      400,
      'INVALID_JOINING_DATE',
      'Joining date must be a valid calendar date (YYYY-MM-DD).',
      'Choose a valid joining date.'
    );
  }
  return formatDateKey(parsedDate, timezone);
}

function parseDateKeyParts(dateKey) {
  if (typeof dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    const [year, month, day] = dateKey.split('-').map(Number);
    return {
      year,
      month,
      day,
      utcMs: Date.UTC(year, month - 1, day),
    };
  }
  const fallback = new Date(dateKey || Date.now());
  const y = fallback.getUTCFullYear();
  const m = fallback.getUTCMonth() + 1;
  const d = fallback.getUTCDate();
  return {
    year: y,
    month: m,
    day: d,
    utcMs: Date.UTC(y, m - 1, d),
  };
}

function formatUtcMsToDateKey(utcMs) {
  const d = new Date(utcMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate()
  )}`;
}

function getDaysInCalendarMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addCalendarMonthsClamped(joinYear, joinMonth, joinDay, monthsToAdd) {
  const totalMonths = joinYear * 12 + (joinMonth - 1) + monthsToAdd;
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  const maxDay = getDaysInCalendarMonth(year, month);
  const day = Math.min(joinDay, maxDay);
  const utcMs = Date.UTC(year, month - 1, day);
  return {
    year,
    month,
    day,
    daysInMonth: maxDay,
    utcMs,
    dateKey: formatUtcMsToDateKey(utcMs),
  };
}

/**
 * Compute Weekly Pay Date (7-day cycle from joiningDate) and Monthly Pay Date
 * (calendar month cycle from joiningDate respecting 28/29/30/31-day months).
 */
function computePayScheduleDates(joiningDateKey, referenceDateKey) {
  const join = parseDateKeyParts(joiningDateKey);
  const ref = parseDateKeyParts(referenceDateKey || joiningDateKey);

  // Weekly cycle: every 7 calendar days anchored on joiningDate
  const diffDays = Math.floor((ref.utcMs - join.utcMs) / DAY_MS);
  const weekCycleNumber = diffDays >= 0 ? Math.floor(diffDays / 7) + 1 : 1;
  const weeklyPayUtcMs = join.utcMs + weekCycleNumber * 7 * DAY_MS;
  const weeklyPayDate = formatUtcMsToDateKey(weeklyPayUtcMs);

  // Monthly cycle: calendar month boundaries anchored on joiningDate (28/29/30/31 days)
  let monthCycleNumber = 1;
  if (ref.utcMs >= join.utcMs) {
    const approxMonths =
      (ref.year - join.year) * 12 + (ref.month - join.month);
    monthCycleNumber = Math.max(1, approxMonths);
    while (
      addCalendarMonthsClamped(
        join.year,
        join.month,
        join.day,
        monthCycleNumber
      ).utcMs <= ref.utcMs
    ) {
      monthCycleNumber += 1;
    }
  }

  const cycleStart = addCalendarMonthsClamped(
    join.year,
    join.month,
    join.day,
    monthCycleNumber - 1
  );
  const cycleEnd = addCalendarMonthsClamped(
    join.year,
    join.month,
    join.day,
    monthCycleNumber
  );
  const monthlyCycleDays = Math.round(
    (cycleEnd.utcMs - cycleStart.utcMs) / DAY_MS
  );

  return {
    joiningDate: formatUtcMsToDateKey(join.utcMs),
    weeklyPayDate,
    weekCycleNumber,
    monthlyPayDate: cycleEnd.dateKey,
    monthCycleNumber,
    monthlyCycleDays,
  };
}

function resolveSnapshotMonthlySalary(staffMonthlySalary, existingSnapshot = null) {
  const staffMonthly = Number(staffMonthlySalary || 0);
  if (Number.isFinite(staffMonthly) && staffMonthly > 0) {
    return Number(staffMonthly.toFixed(2));
  }
  if (
    existingSnapshot !== null &&
    existingSnapshot !== undefined &&
    Number.isFinite(Number(existingSnapshot)) &&
    Number(existingSnapshot) > 0
  ) {
    return Number(Number(existingSnapshot).toFixed(2));
  }
  return null;
}

=======
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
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

<<<<<<< HEAD
function calculateAttendanceSalary(
  record,
  {
    fallbackMonthlySalary = 0,
    fallbackSalaryPerMinute = 0,
    standardWorkHours = 8,
  } = {}
) {
  const dateParts = parseDateKeyParts(
    (record && record.date) || (record && record.checkIn) || now()
  );
  const daysInMonth = getDaysInCalendarMonth(dateParts.year, dateParts.month);
  const safeStandardHours = Math.max(1, Number(standardWorkHours) || 8);
  const monthlyStandardHours = daysInMonth * safeStandardHours;

  const effectiveMonthlySalary =
    record &&
    record.monthlySalary !== null &&
    record.monthlySalary !== undefined &&
    Number(record.monthlySalary) > 0
      ? Number(record.monthlySalary)
      : Number(fallbackMonthlySalary || 0);

  const legacyPerMinute =
=======
function calculateAttendanceSalary(record, fallbackSalaryPerMinute = 0) {
  const snapshotRate =
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
    record &&
    record.salaryPerMinute !== null &&
    record.salaryPerMinute !== undefined &&
    Number(record.salaryPerMinute) > 0
      ? Number(record.salaryPerMinute)
      : Number(fallbackSalaryPerMinute || 0);

<<<<<<< HEAD
  let hourlyRate = 0;
  let salaryPerMinute = 0;
  let monthlySalary = 0;

  if (Number.isFinite(effectiveMonthlySalary) && effectiveMonthlySalary > 0) {
    monthlySalary = Number(effectiveMonthlySalary.toFixed(2));
    hourlyRate = monthlySalary / monthlyStandardHours;
    salaryPerMinute = Number((hourlyRate / 60).toFixed(4));
  } else if (Number.isFinite(legacyPerMinute) && legacyPerMinute > 0) {
    salaryPerMinute = Number(legacyPerMinute.toFixed(4));
    hourlyRate = salaryPerMinute * 60;
    monthlySalary = Number((hourlyRate * monthlyStandardHours).toFixed(2));
  }

  const roundedHourlyRate = Number(hourlyRate.toFixed(2));
  const advancePaid = Math.max(
    0,
    Number(Number((record && record.advancePaid) || 0).toFixed(2))
  );

  if (!record || !record.checkOut || record.status === 'checked_in') {
    const advanceStatus = advancePaid > 0 ? 'extra_paid' : 'none';
    return {
      monthlySalary,
      daysInMonth,
      standardWorkHours: safeStandardHours,
      hourlyRate: roundedHourlyRate,
=======
  const salaryPerMinute =
    Number.isFinite(snapshotRate) && snapshotRate >= 0
      ? Number(snapshotRate.toFixed(4))
      : 0;

  if (!record || !record.checkOut || record.status === 'checked_in') {
    return {
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
      salaryPerMinute,
      elapsedSeconds: 0,
      workedMinutes: 0,
      regularMinutes: 0,
      approvedExtraMinutes: 0,
      pendingExtraMinutes: 0,
      payableMinutes: 0,
<<<<<<< HEAD
      payableHours: 0,
      approvedExtraHoursValue: 0,
      pendingExtraHours: 0,
=======
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
      regularSalary: 0,
      extraSalary: 0,
      pendingExtraSalary: 0,
      totalSalary: 0,
<<<<<<< HEAD
      advancePaid,
      advanceStatus,
      remainingSalary: 0,
      extraAdvancePaid: advancePaid > 0 ? advancePaid : 0,
=======
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
    };
  }

  const startMs = new Date(record.checkIn).getTime();
  const endMs = new Date(record.checkOut).getTime();
  const elapsedSeconds =
    Number.isFinite(startMs) && Number.isFinite(endMs)
      ? Math.max(0, Math.floor((endMs - startMs) / 1000))
      : 0;

<<<<<<< HEAD
  const workedMinutes = Math.max(
    0,
    Math.floor(Number(record.totalMinutes) || 0)
  );
=======
  const workedMinutes = Math.max(0, Math.floor(Number(record.totalMinutes) || 0));
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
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
<<<<<<< HEAD
  const payableHours = Number((payableMinutes / 60).toFixed(2));
  const approvedExtraHoursValue = Number(
    (approvedExtraMinutes / 60).toFixed(2)
  );
  const pendingExtraHours = Number((pendingExtraMinutes / 60).toFixed(2));

  // Calculate directly from exact hours (minutes / 60 * unrounded hourlyRate) so full days/months have zero rounding drift
  const regularSalary = Number(((regularMinutes / 60) * hourlyRate).toFixed(2));
  const extraSalary = Number(
    ((approvedExtraMinutes / 60) * hourlyRate).toFixed(2)
  );
  const pendingExtraSalary = Number(
    ((pendingExtraMinutes / 60) * hourlyRate).toFixed(2)
  );
  const totalSalary = Number(((payableMinutes / 60) * hourlyRate).toFixed(2));

  let advanceStatus = 'none';
  let remainingSalary = totalSalary;
  let extraAdvancePaid = 0;

  if (advancePaid > 0) {
    if (advancePaid <= totalSalary) {
      advanceStatus = 'within_salary';
      remainingSalary = Number((totalSalary - advancePaid).toFixed(2));
    } else {
      advanceStatus = 'extra_paid';
      remainingSalary = 0;
      extraAdvancePaid = Number((advancePaid - totalSalary).toFixed(2));
    }
  }

  return {
    monthlySalary,
    daysInMonth,
    standardWorkHours: safeStandardHours,
    hourlyRate: roundedHourlyRate,
=======
  const regularSalary = Number((regularMinutes * salaryPerMinute).toFixed(2));
  const extraSalary = Number((approvedExtraMinutes * salaryPerMinute).toFixed(2));
  const pendingExtraSalary = Number(
    (pendingExtraMinutes * salaryPerMinute).toFixed(2)
  );
  const totalSalary = Number((payableMinutes * salaryPerMinute).toFixed(2));

  return {
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
    salaryPerMinute,
    elapsedSeconds,
    workedMinutes,
    regularMinutes,
    approvedExtraMinutes,
    pendingExtraMinutes,
    payableMinutes,
<<<<<<< HEAD
    payableHours,
    approvedExtraHoursValue,
    pendingExtraHours,
=======
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
    regularSalary,
    extraSalary,
    pendingExtraSalary,
    totalSalary,
<<<<<<< HEAD
    advancePaid,
    advanceStatus,
    remainingSalary,
    extraAdvancePaid,
  };
}

async function enrichAttendanceRecordsWithSalary(records = [], settingsArg = null) {
  const settings = settingsArg || (await getSettings());
  const timezone = settings.timezone || 'Asia/Kolkata';
  const standardWorkHours = Number(settings.standardWorkHours || 8);

=======
  };
}

async function enrichAttendanceRecordsWithSalary(records = []) {
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
  if (!Array.isArray(records) || records.length === 0) {
    return {
      records: [],
      totals: {
        totalSessions: 0,
        completedSessions: 0,
        totalPayableMinutes: 0,
<<<<<<< HEAD
        totalPayableHours: 0,
        totalPendingExtraMinutes: 0,
        totalSalary: 0,
        totalPendingExtraSalary: 0,
        totalAdvancePaid: 0,
        totalExtraAdvancePaid: 0,
=======
        totalPendingExtraMinutes: 0,
        totalSalary: 0,
        totalPendingExtraSalary: 0,
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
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

<<<<<<< HEAD
  const staffByStaffId = new Map(staffDocs.map((s) => [s.staffId, s]));
=======
  const rateByStaffId = new Map(
    staffDocs.map((s) => [s.staffId, Number(s.salaryPerMinute || 0)])
  );
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9

  let completedSessions = 0;
  let totalPayableMinutes = 0;
  let totalPendingExtraMinutes = 0;
  let totalSalary = 0;
  let totalPendingExtraSalary = 0;
<<<<<<< HEAD
  let totalAdvancePaid = 0;
  let totalExtraAdvancePaid = 0;

  const enriched = records.map((doc) => {
    const obj = typeof doc.toJSON === 'function' ? doc.toJSON() : { ...doc };
    const staffDoc = staffByStaffId.get(obj.staffId) || null;
    const fallbackMonthlySalary = staffDoc
      ? Number(staffDoc.monthlySalary || 0)
      : 0;
    const fallbackSalaryPerMinute = staffDoc
      ? Number(staffDoc.salaryPerMinute || 0)
      : 0;

    const joiningDateKey =
      (staffDoc && staffDoc.joiningDate) ||
      (staffDoc && staffDoc.createdAt
        ? formatDateKey(staffDoc.createdAt, timezone)
        : obj.date || formatDateKey(now(), timezone));

    const calc = calculateAttendanceSalary(obj, {
      fallbackMonthlySalary,
      fallbackSalaryPerMinute,
      standardWorkHours,
    });
    const schedule = computePayScheduleDates(joiningDateKey, obj.date);
=======

  const enriched = records.map((doc) => {
    const obj = typeof doc.toJSON === 'function' ? doc.toJSON() : { ...doc };
    const fallbackRate = rateByStaffId.get(obj.staffId) || 0;
    const calc = calculateAttendanceSalary(obj, fallbackRate);
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9

    if (obj.checkOut && obj.status !== 'checked_in') {
      completedSessions += 1;
    }
    totalPayableMinutes += calc.payableMinutes;
    totalPendingExtraMinutes += calc.pendingExtraMinutes;
    totalSalary += calc.totalSalary;
    totalPendingExtraSalary += calc.pendingExtraSalary;
<<<<<<< HEAD
    totalAdvancePaid += calc.advancePaid;
    totalExtraAdvancePaid += calc.extraAdvancePaid;

    return {
      ...obj,
      monthlySalary: calc.monthlySalary,
      daysInMonth: calc.daysInMonth,
      standardWorkHours: calc.standardWorkHours,
      hourlyRate: calc.hourlyRate,
      salaryPerMinute: calc.salaryPerMinute,
      elapsedSeconds: calc.elapsedSeconds,
      payableMinutes: calc.payableMinutes,
      payableHours: calc.payableHours,
      approvedExtraMinutes: calc.approvedExtraMinutes,
      approvedExtraHoursValue: calc.approvedExtraHoursValue,
      pendingExtraMinutes: calc.pendingExtraMinutes,
      pendingExtraHours: calc.pendingExtraHours,
=======

    return {
      ...obj,
      salaryPerMinute: calc.salaryPerMinute,
      elapsedSeconds: calc.elapsedSeconds,
      payableMinutes: calc.payableMinutes,
      approvedExtraMinutes: calc.approvedExtraMinutes,
      pendingExtraMinutes: calc.pendingExtraMinutes,
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
      regularSalary: calc.regularSalary,
      extraSalary: calc.extraSalary,
      pendingExtraSalary: calc.pendingExtraSalary,
      totalSalary: calc.totalSalary,
<<<<<<< HEAD
      advancePaid: calc.advancePaid,
      advanceNotes: obj.advanceNotes || '',
      advanceStatus: calc.advanceStatus,
      remainingSalary: calc.remainingSalary,
      extraAdvancePaid: calc.extraAdvancePaid,
      joiningDate: schedule.joiningDate,
      weeklyPayDate: schedule.weeklyPayDate,
      weekCycleNumber: schedule.weekCycleNumber,
      monthlyPayDate: schedule.monthlyPayDate,
      monthCycleNumber: schedule.monthCycleNumber,
      monthlyCycleDays: schedule.monthlyCycleDays,
=======
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
    };
  });

  return {
    records: enriched,
    totals: {
      totalSessions: enriched.length,
      completedSessions,
      totalPayableMinutes,
<<<<<<< HEAD
      totalPayableHours: Number((totalPayableMinutes / 60).toFixed(2)),
      totalPendingExtraMinutes,
      totalSalary: Number(totalSalary.toFixed(2)),
      totalPendingExtraSalary: Number(totalPendingExtraSalary.toFixed(2)),
      totalAdvancePaid: Number(totalAdvancePaid.toFixed(2)),
      totalExtraAdvancePaid: Number(totalExtraAdvancePaid.toFixed(2)),
=======
      totalPendingExtraMinutes,
      totalSalary: Number(totalSalary.toFixed(2)),
      totalPendingExtraSalary: Number(totalPendingExtraSalary.toFixed(2)),
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
    },
  };
}

module.exports = {
<<<<<<< HEAD
  parseMonthlySalary,
  parseSalaryPerMinute,
  parseAdvanceAmount,
  parseJoiningDate,
  getDaysInCalendarMonth,
  computePayScheduleDates,
  resolveSnapshotMonthlySalary,
=======
  parseSalaryPerMinute,
>>>>>>> d008f561aa6477571f270be48d09e470a59a3ce9
  resolveSnapshotRate,
  calculateAttendanceSalary,
  enrichAttendanceRecordsWithSalary,
};
