const express = require('express');
const Admin = require('../models/Admin');
const Staff = require('../models/Staff');
const Attendance = require('../models/Attendance');
const AuditLog = require('../models/AuditLog');
const { env } = require('../config/env');
const { AppError, asyncHandler } = require('../utils/errors');
const { getCookieOptions } = require('../utils/cookies');
const {
  now,
  formatDateKey,
  evaluateArrivalStatus,
  calculateDurationSplit,
} = require('../utils/time');
const {
  generateTemporaryPassword,
  hashPassword,
  verifyPassword,
} = require('../utils/password');
const {
  buildDetailedAttendanceCsv,
  buildSummaryAttendanceCsv,
} = require('../utils/csv');
const {
  parseMonthlySalary,
  parseSalaryPerMinute,
  parseAdvanceAmount,
  parseJoiningDate,
  computePayScheduleDates,
  resolveSnapshotMonthlySalary,
  resolveSnapshotRate,
  calculateAttendanceSalary,
  enrichAttendanceRecordsWithSalary,
} = require('../utils/salary');
const { signJwtWithServerClock } = require('../services/staffAuthService');
const { getOrCreateDisplayQrToken } = require('../services/qrService');
const { getSettings, updateSettings } = require('../services/settingsService');
const { recordAudit } = require('../services/auditService');
const {
  adminDeskCheckIn,
  adminDeskCheckOut,
} = require('../services/attendanceService');
const { runNightlyMaintenance } = require('../services/maintenanceService');
const { requireAdmin } = require('../middleware/authMiddleware');

const router = express.Router();

function buildAttendanceFilter(query = {}) {
  const filter = {};
  if (query.from || query.to) {
    filter.date = {};
    if (query.from) filter.date.$gte = String(query.from).trim();
    if (query.to) filter.date.$lte = String(query.to).trim();
  }
  if (query.staffId) {
    filter.staffId = String(query.staffId).trim().toUpperCase();
  }
  if (query.status) {
    filter.status = String(query.status).trim();
  }
  if (query.arrivalStatus) {
    filter.arrivalStatus = String(query.arrivalStatus).trim();
  }
  if (query.extraHoursStatus) {
    filter.extraHoursStatus = String(query.extraHoursStatus).trim();
  }
  if (query.source) {
    filter.source = String(query.source).trim();
  }
  if (query.needsReview === 'true') {
    filter.needsReview = true;
  } else if (query.needsReview === 'false') {
    filter.needsReview = false;
  }
  return filter;
}

// Admin Login
router.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      throw new AppError(
        400,
        'MISSING_CREDENTIALS',
        'Please enter administrator username and password.',
        'Provide your admin username and password.'
      );
    }

    const admin = await Admin.findOne({
      username: String(username).trim().toLowerCase(),
    });
    if (!admin || !(await verifyPassword(password, admin.passwordHash))) {
      throw new AppError(
        401,
        'INVALID_ADMIN_CREDENTIALS',
        'Invalid administrator username or password.',
        'Check your credentials and try again.'
      );
    }

    const { token, expiresAt } = signJwtWithServerClock(
      {
        sub: String(admin._id),
        username: admin.username,
        purpose: 'admin_session',
      },
      env.JWT_ADMIN_SECRET,
      12 * 3600
    );

    res.cookie(
      'admin_session',
      token,
      getCookieOptions({ httpOnly: true, maxAge: 12 * 3600 * 1000 })
    );

    res.json({
      success: true,
      token,
      expiresAt,
      admin: admin.toJSON(),
      serverTime: now(),
    });
  })
);

router.post(
  '/auth/logout',
  asyncHandler(async (_req, res) => {
    res.clearCookie('admin_session', getCookieOptions({ httpOnly: true }));
    res.json({ success: true, serverTime: now() });
  })
);

router.get(
  '/auth/me',
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json({
      success: true,
      admin: req.admin.toJSON(),
      serverTime: now(),
    });
  })
);

// Phase 2: Display QR endpoint (creates & rotates 60s single-use QR token pointing to Staff Frontend)
router.get(
  '/qr/current',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const staffOrigin = req.query.staffOrigin || undefined;
    const adminOrigin =
      req.query.adminOrigin || req.headers.origin || undefined;
    const forceRotate = req.query.rotate === 'true';
    const qrPayload = await getOrCreateDisplayQrToken({
      staffOrigin,
      adminOrigin,
      forceRotate,
    });
    res.json({
      success: true,
      ...qrPayload,
    });
  })
);

// Phase 8 Admin Dashboard: who is in now, late today, needs review
router.get(
  '/dashboard',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const settings = await getSettings();
    const currentNow = now();
    const todayDate = formatDateKey(currentNow, settings.timezone);

    const [
      inNow,
      lateToday,
      needsReview,
      pendingExtraHours,
      activeStaffCount,
      totalStaffCount,
    ] = await Promise.all([
      Attendance.find({ checkOut: null }).sort({ checkIn: -1 }),
      Attendance.find({ date: todayDate, arrivalStatus: 'late' }).sort({
        checkIn: -1,
      }),
      Attendance.find({ needsReview: true }).sort({ checkIn: -1 }),
      Attendance.find({ extraHoursStatus: 'pending' }).sort({ checkOut: -1 }),
      Staff.countDocuments({ status: 'active' }),
      Staff.countDocuments({}),
    ]);

    res.json({
      success: true,
      serverTime: currentNow,
      todayDate,
      timezone: settings.timezone,
      stats: {
        inNowCount: inNow.length,
        lateTodayCount: lateToday.length,
        needsReviewCount: needsReview.length,
        pendingExtraHoursCount: pendingExtraHours.length,
        activeStaffCount,
        totalStaffCount,
      },
      inNow,
      lateToday,
      needsReview,
      pendingExtraHours,
    });
  })
);

// Phase 1: List Staff
router.get(
  '/staff',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const currentNow = now();
    const query = {};
    if (req.query.status === 'active' || req.query.status === 'inactive') {
      query.status = req.query.status;
    } else if (req.query.status === 'locked') {
      query.lockedUntil = { $gt: currentNow };
    }

    if (req.query.search && String(req.query.search).trim()) {
      const escaped = String(req.query.search)
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      query.$or = [{ name: regex }, { staffId: regex }, { phone: regex }];
    }

    const [staffDocs, openSessions, settings] = await Promise.all([
      Staff.find(query).sort({ staffId: 1 }),
      Attendance.find({ checkOut: null }, { staff: 1, checkIn: 1, source: 1 }),
      getSettings(),
    ]);

    const timezone = settings.timezone || 'Asia/Kolkata';
    const todayKey = formatDateKey(currentNow, timezone);

    const openMap = new Map(
      openSessions.map((s) => [String(s.staff), s])
    );

    const staff = staffDocs.map((doc) => {
      const obj = doc.toJSON();
      const open = openMap.get(String(doc._id)) || null;
      const effectiveJoiningDate =
        obj.joiningDate ||
        (doc.createdAt ? formatDateKey(doc.createdAt, timezone) : todayKey);
      const schedule = computePayScheduleDates(effectiveJoiningDate, todayKey);
      return {
        ...obj,
        joiningDate: schedule.joiningDate,
        weeklyPayDate: schedule.weeklyPayDate,
        weekCycleNumber: schedule.weekCycleNumber,
        monthlyPayDate: schedule.monthlyPayDate,
        monthCycleNumber: schedule.monthCycleNumber,
        monthlyCycleDays: schedule.monthlyCycleDays,
        standardWorkHours: Number(settings.standardWorkHours || 12),
        isLocked: Boolean(doc.lockedUntil && doc.lockedUntil > currentNow),
        hasOpenSession: Boolean(open),
        openSession: open,
      };
    });

    res.json({
      success: true,
      staff,
      serverTime: currentNow,
    });
  })
);

// Phase 1: Register Staff (generates one-time temporary password, stores hash only)
router.post(
  '/staff',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const {
      name,
      phone = '',
      staffId,
      totalSalary,
      monthlySalary,
      salaryPerMinute,
      joiningDate,
    } = req.body || {};
    const settings = await getSettings();
    const cleanName = String(name || '').trim();
    const cleanStaffId = String(staffId || '')
      .trim()
      .toUpperCase();
    const cleanPhone = String(phone || '').trim();
    const cleanTotalSalary = parseMonthlySalary(totalSalary ?? monthlySalary);
    const cleanSalaryPerMinute = parseSalaryPerMinute(salaryPerMinute);
    const cleanJoiningDate = parseJoiningDate(
      joiningDate,
      settings.timezone || 'Asia/Kolkata'
    );

    if (!cleanName) {
      throw new AppError(
        400,
        'NAME_REQUIRED',
        'Staff member name is required.',
        'Enter the full name of the staff member.'
      );
    }
    if (!cleanStaffId || !/^[A-Z0-9_-]{2,24}$/.test(cleanStaffId)) {
      throw new AppError(
        400,
        'INVALID_STAFF_ID',
        'A valid Staff ID is required (for example S-014).',
        'Use letters, numbers, hyphens, or underscores (2 to 24 characters).'
      );
    }

    const existing = await Staff.findOne({ staffId: cleanStaffId });
    if (existing) {
      throw new AppError(
        409,
        'DUPLICATE_STAFF_ID',
        `Staff ID "${cleanStaffId}" is already registered.`,
        'Choose a unique Staff ID (for example S-015).'
      );
    }

    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hashPassword(temporaryPassword);

    const staff = await Staff.create({
      name: cleanName,
      phone: cleanPhone,
      totalSalary: cleanTotalSalary,
      salaryPerMinute: cleanSalaryPerMinute,
      joiningDate: cleanJoiningDate,
      staffId: cleanStaffId,
      passwordHash,
      status: 'active',
      mustChangePassword: true,
      failedAttempts: 0,
      lockedUntil: null,
    });

    await recordAudit({
      admin: req.admin.username,
      action: 'STAFF_CREATED',
      targetType: 'staff',
      targetId: staff.staffId,
      oldValue: null,
      newValue: {
        staffId: staff.staffId,
        name: staff.name,
        phone: staff.phone,
        totalSalary: staff.totalSalary,
        salaryPerMinute: staff.salaryPerMinute,
        joiningDate: staff.joiningDate,
        status: staff.status,
        mustChangePassword: true,
      },
      reason: 'Initial staff registration',
    });

    const schedule = computePayScheduleDates(
      staff.joiningDate,
      formatDateKey(now(), settings.timezone || 'Asia/Kolkata')
    );

    res.status(201).json({
      success: true,
      staff: {
        ...staff.toJSON(),
        weeklyPayDate: schedule.weeklyPayDate,
        monthlyPayDate: schedule.monthlyPayDate,
        monthlyCycleDays: schedule.monthlyCycleDays,
      },
      temporaryPassword, // Returned ONCE only; never persisted in plaintext
      serverTime: now(),
    });
  })
);

// Update Staff Total Salary / Joining Date / Rate
router.patch(
  '/staff/:id/salary',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const {
      name,
      totalSalary,
      monthlySalary,
      salaryPerMinute,
      joiningDate,
      reason = '',
    } = req.body || {};
    const settings = await getSettings();

    const staff = await Staff.findById(req.params.id);
    if (!staff) {
      throw new AppError(
        404,
        'STAFF_NOT_FOUND',
        'Staff member not found.',
        'Refresh the staff list and try again.'
      );
    }

    const oldState = {
      name: staff.name,
      totalSalary: Number(staff.totalSalary || 0),
      salaryPerMinute: Number(staff.salaryPerMinute || 0),
      joiningDate: staff.joiningDate || null,
    };

    if (name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) {
        throw new AppError(
          400,
          'NAME_REQUIRED',
          'Staff member name is required.',
          'Enter the full name of the staff member.'
        );
      }
      staff.name = cleanName;
    }
    if (totalSalary !== undefined || monthlySalary !== undefined) {
      staff.totalSalary = parseMonthlySalary(totalSalary ?? monthlySalary);
    }
    if (salaryPerMinute !== undefined) {
      staff.salaryPerMinute = parseSalaryPerMinute(salaryPerMinute);
    }
    if (joiningDate !== undefined) {
      staff.joiningDate = parseJoiningDate(
        joiningDate,
        settings.timezone || 'Asia/Kolkata'
      );
    }

    await staff.save();

    await recordAudit({
      admin: req.admin.username,
      action: 'STAFF_SALARY_UPDATED',
      targetType: 'staff',
      targetId: staff.staffId,
      oldValue: oldState,
      newValue: {
        name: staff.name,
        totalSalary: staff.totalSalary,
        salaryPerMinute: staff.salaryPerMinute,
        joiningDate: staff.joiningDate,
      },
      reason:
        String(reason || '').trim() ||
        `Updated payroll details for ${staff.staffId}`,
    });

    const todayKey = formatDateKey(now(), settings.timezone || 'Asia/Kolkata');
    const effectiveJoiningDate =
      staff.joiningDate ||
      (staff.createdAt
        ? formatDateKey(staff.createdAt, settings.timezone || 'Asia/Kolkata')
        : todayKey);
    const schedule = computePayScheduleDates(effectiveJoiningDate, todayKey);

    res.json({
      success: true,
      staff: {
        ...staff.toJSON(),
        joiningDate: schedule.joiningDate,
        weeklyPayDate: schedule.weeklyPayDate,
        weekCycleNumber: schedule.weekCycleNumber,
        monthlyPayDate: schedule.monthlyPayDate,
        monthCycleNumber: schedule.monthCycleNumber,
        monthlyCycleDays: schedule.monthlyCycleDays,
        standardWorkHours: Number(settings.standardWorkHours || 12),
      },
      serverTime: now(),
    });
  })
);

// Phase 7: Reset Password (issues new temporary password, forces change on next login)
router.post(
  '/staff/:id/reset-password',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const staff = await Staff.findById(req.params.id);
    if (!staff) {
      throw new AppError(
        404,
        'STAFF_NOT_FOUND',
        'Staff member not found.',
        'Refresh the staff list and try again.'
      );
    }

    const temporaryPassword = generateTemporaryPassword();
    staff.passwordHash = await hashPassword(temporaryPassword);
    staff.mustChangePassword = true;
    staff.failedAttempts = 0;
    staff.lockedUntil = null;
    staff.sessionVersion += 1; // Immediately revokes existing browser sessions
    await staff.save();

    await recordAudit({
      admin: req.admin.username,
      action: 'PASSWORD_RESET',
      targetType: 'staff',
      targetId: staff.staffId,
      oldValue: { mustChangePassword: false },
      newValue: {
        staffId: staff.staffId,
        mustChangePassword: true,
        failedAttempts: 0,
        lockedUntil: null,
      },
      reason: (req.body && req.body.reason) || 'Admin password reset',
    });

    res.json({
      success: true,
      staff: staff.toJSON(),
      temporaryPassword, // Shown once for face-to-face / printed handover
      serverTime: now(),
    });
  })
);

// Phase 7: Admin Unlock Locked Account
router.post(
  '/staff/:id/unlock',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const staff = await Staff.findById(req.params.id);
    if (!staff) {
      throw new AppError(
        404,
        'STAFF_NOT_FOUND',
        'Staff member not found.',
        'Refresh the staff list and try again.'
      );
    }

    const oldState = {
      failedAttempts: staff.failedAttempts,
      lockedUntil: staff.lockedUntil,
    };

    staff.failedAttempts = 0;
    staff.lockedUntil = null;
    await staff.save();

    await recordAudit({
      admin: req.admin.username,
      action: 'STAFF_UNLOCKED',
      targetType: 'staff',
      targetId: staff.staffId,
      oldValue: oldState,
      newValue: { failedAttempts: 0, lockedUntil: null },
      reason: (req.body && req.body.reason) || 'Unlocked by administrator',
    });

    res.json({
      success: true,
      staff: staff.toJSON(),
      serverTime: now(),
    });
  })
);

// Phase 7: Activate / Deactivate Staff Account
router.patch(
  '/staff/:id/status',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { status, reason = '' } = req.body || {};
    if (status !== 'active' && status !== 'inactive') {
      throw new AppError(
        400,
        'INVALID_STATUS',
        'Status must be either "active" or "inactive".',
        'Choose Active or Inactive.'
      );
    }

    const staff = await Staff.findById(req.params.id);
    if (!staff) {
      throw new AppError(
        404,
        'STAFF_NOT_FOUND',
        'Staff member not found.',
        'Refresh the staff list and try again.'
      );
    }

    const oldStatus = staff.status;
    staff.status = status;
    if (status === 'inactive') {
      staff.sessionVersion += 1; // Immediately invalidate open login sessions
    }
    await staff.save();

    await recordAudit({
      admin: req.admin.username,
      action: 'STAFF_STATUS_CHANGED',
      targetType: 'staff',
      targetId: staff.staffId,
      oldValue: { status: oldStatus },
      newValue: { status: staff.status },
      reason: reason || `Status changed from ${oldStatus} to ${status}`,
    });

    res.json({
      success: true,
      staff: staff.toJSON(),
      serverTime: now(),
    });
  })
);

// Special Situation: Desk Check-In / Desk Check-Out (staff without phone)
router.post(
  '/attendance/desk-check-in',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { staffId, notes = '' } = req.body || {};
    const attendance = await adminDeskCheckIn({
      staffId,
      adminUsername: req.admin.username,
      notes,
    });
    res.status(201).json({
      success: true,
      attendance,
      serverTime: now(),
    });
  })
);

router.post(
  '/attendance/desk-check-out',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { staffId, notes = '' } = req.body || {};
    const attendance = await adminDeskCheckOut({
      staffId,
      adminUsername: req.admin.username,
      notes,
    });
    res.json({
      success: true,
      attendance,
      serverTime: now(),
    });
  })
);

// Phase 8 Admin Attendance List & Filtering
router.get(
  '/attendance',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const filter = buildAttendanceFilter(req.query);
    const rawRecords = await Attendance.find(filter).sort({ checkIn: -1 });
    const { records, totals } =
      await enrichAttendanceRecordsWithSalary(rawRecords);
    res.json({
      success: true,
      count: records.length,
      records,
      totals,
      serverTime: now(),
    });
  })
);

// Phase 8 Admin: Add Manual Attendance Entry (requires reason, audited)
router.post(
  '/attendance/manual',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const {
      staffId,
      checkIn,
      checkOut = null,
      arrivalStatus: customArrivalStatus,
      reason,
      notes = '',
    } = req.body || {};

    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new AppError(
        400,
        'REASON_REQUIRED',
        'A reason is required when adding a manual attendance entry.',
        'Enter why this manual attendance record is being created.'
      );
    }

    const normalizedId = String(staffId || '')
      .trim()
      .toUpperCase();
    const staff = await Staff.findOne({ staffId: normalizedId });
    if (!staff) {
      throw new AppError(
        404,
        'STAFF_NOT_FOUND',
        `Staff member "${normalizedId}" not found.`,
        'Select a valid registered staff member.'
      );
    }

    const checkInDate = new Date(checkIn);
    if (!checkIn || Number.isNaN(checkInDate.getTime())) {
      throw new AppError(
        400,
        'INVALID_CHECK_IN',
        'A valid check-in date and time is required.',
        'Provide a valid check-in timestamp.'
      );
    }

    let checkOutDate = null;
    if (checkOut) {
      checkOutDate = new Date(checkOut);
      if (Number.isNaN(checkOutDate.getTime())) {
        throw new AppError(
          400,
          'INVALID_CHECK_OUT',
          'Check-out timestamp is invalid.',
          'Provide a valid check-out timestamp or leave it empty for an open session.'
        );
      }
      if (checkOutDate < checkInDate) {
        throw new AppError(
          400,
          'CHECK_OUT_BEFORE_CHECK_IN',
          'Check-out time cannot be earlier than check-in time.',
          'Ensure check-out is after check-in.'
        );
      }
    } else {
      const existingOpen = await Attendance.findOne({
        staff: staff._id,
        checkOut: null,
      });
      if (existingOpen) {
        throw new AppError(
          409,
          'ALREADY_CHECKED_IN',
          `${staff.name} (${staff.staffId}) already has an open session.`,
          'Close the existing open session or include a check-out time.'
        );
      }
    }

    const settings = await getSettings();
    const dateKey = formatDateKey(checkInDate, settings.timezone);
    const arrivalStatus =
      customArrivalStatus === 'on_time' || customArrivalStatus === 'late'
        ? customArrivalStatus
        : evaluateArrivalStatus(checkInDate, {
            shiftStartTime: settings.shiftStartTime,
            gracePeriodMinutes: settings.gracePeriodMinutes,
            timezone: settings.timezone,
          });

    let split = {
      totalMinutes: 0,
      regularMinutes: 0,
      extraMinutes: 0,
      regularHours: 0,
      extraHours: 0,
    };
    if (checkOutDate) {
      split = calculateDurationSplit(checkInDate, checkOutDate, {
        standardWorkHours: settings.standardWorkHours || 12,
        allowExtraHours: true,
      });
    }

    const hasExtra = split.extraMinutes > 0;
    const snapshotMonthly = resolveSnapshotMonthlySalary(staff.totalSalary);
    const snapshotRate = resolveSnapshotRate(staff.salaryPerMinute);
    const nextStatus = checkOutDate ? 'checked_out' : 'checked_in';
    const nextExtraStatus = checkOutDate ? (hasExtra ? 'pending' : 'none') : 'none';
    const nextApprovedExtra = checkOutDate ? (hasExtra ? null : 0) : null;
    const salaryCalc = calculateAttendanceSalary(
      {
        date: dateKey,
        checkIn: checkInDate,
        checkOut: checkOutDate,
        status: nextStatus,
        totalMinutes: split.totalMinutes,
        regularMinutes: split.regularMinutes,
        extraMinutes: split.extraMinutes,
        extraHoursStatus: nextExtraStatus,
        approvedExtraHours: nextApprovedExtra,
        monthlyTotalSalary: snapshotMonthly,
        salaryPerMinute: snapshotRate,
      },
      {
        fallbackMonthlySalary: staff.totalSalary,
        fallbackSalaryPerMinute: staff.salaryPerMinute,
        standardWorkHours: settings.standardWorkHours || 12,
      }
    );

    const record = await Attendance.create({
      staff: staff._id,
      staffId: staff.staffId,
      staffName: staff.name,
      date: dateKey,
      checkIn: checkInDate,
      checkOut: checkOutDate,
      totalMinutes: split.totalMinutes,
      regularMinutes: split.regularMinutes,
      extraMinutes: split.extraMinutes,
      regularHours: split.regularHours,
      extraHours: split.extraHours,
      monthlyTotalSalary: snapshotMonthly,
      salaryPerMinute: snapshotRate,
      payableMinutes: salaryCalc.payableMinutes,
      totalSalary: salaryCalc.totalSalary,
      approvedExtraHours: nextApprovedExtra,
      extraHoursStatus: nextExtraStatus,
      arrivalStatus,
      status: nextStatus,
      needsReview: false,
      source: 'manual_admin',
      notes: notes || cleanReason,
    });

    await recordAudit({
      admin: req.admin.username,
      action: 'MANUAL_ATTENDANCE_ADDED',
      targetType: 'attendance',
      targetId: String(record._id),
      oldValue: null,
      newValue: {
        staffId: record.staffId,
        date: record.date,
        checkIn: record.checkIn,
        checkOut: record.checkOut,
        regularHours: record.regularHours,
        extraHours: record.extraHours,
        payableMinutes: record.payableMinutes,
        totalSalary: record.totalSalary,
        source: 'manual_admin',
      },
      reason: cleanReason,
    });

    const { records: enriched } = await enrichAttendanceRecordsWithSalary([
      record,
    ]);

    res.status(201).json({
      success: true,
      attendance: enriched[0],
      serverTime: now(),
    });
  })
);

// Phase 8 & Special Situation: Edit Attendance Record (reason REQUIRED, saved in audit_log)
router.patch(
  '/attendance/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { checkIn, checkOut, arrivalStatus, needsReview, notes, reason } =
      req.body || {};

    const cleanReason = String(reason || '').trim();
    if (!cleanReason) {
      throw new AppError(
        400,
        'REASON_REQUIRED',
        'A reason is required to edit an attendance record.',
        'Provide a clear explanation for this attendance correction.'
      );
    }

    const record = await Attendance.findById(req.params.id);
    if (!record) {
      throw new AppError(
        404,
        'ATTENDANCE_NOT_FOUND',
        'Attendance record not found.',
        'Refresh the attendance table and try again.'
      );
    }

    const oldSnapshot = {
      date: record.date,
      checkIn: record.checkIn,
      checkOut: record.checkOut,
      arrivalStatus: record.arrivalStatus,
      status: record.status,
      needsReview: record.needsReview,
      regularHours: record.regularHours,
      extraHours: record.extraHours,
      approvedExtraHours: record.approvedExtraHours,
      extraHoursStatus: record.extraHoursStatus,
      notes: record.notes,
    };

    const settings = await getSettings();

    if (checkIn !== undefined) {
      const parsedIn = new Date(checkIn);
      if (Number.isNaN(parsedIn.getTime())) {
        throw new AppError(
          400,
          'INVALID_CHECK_IN',
          'Invalid check-in timestamp.',
          'Enter a valid date and time for check-in.'
        );
      }
      record.checkIn = parsedIn;
      record.date = formatDateKey(parsedIn, settings.timezone);
      if (arrivalStatus === undefined) {
        record.arrivalStatus = evaluateArrivalStatus(parsedIn, {
          shiftStartTime: settings.shiftStartTime,
          gracePeriodMinutes: settings.gracePeriodMinutes,
          timezone: settings.timezone,
        });
      }
    }

    if (checkOut !== undefined) {
      if (checkOut === null || checkOut === '') {
        const conflictingOpen = await Attendance.findOne({
          _id: { $ne: record._id },
          staff: record.staff,
          checkOut: null,
        });
        if (conflictingOpen) {
          throw new AppError(
            409,
            'ALREADY_CHECKED_IN',
            `${record.staffName} (${record.staffId}) already has another open session.`,
            'Close the other open session first or keep a check-out time on this record.'
          );
        }
        record.checkOut = null;
        record.status = 'checked_in';
        record.totalMinutes = 0;
        record.regularMinutes = 0;
        record.extraMinutes = 0;
        record.regularHours = 0;
        record.extraHours = 0;
        record.approvedExtraHours = null;
        record.extraHoursStatus = 'none';
      } else {
        const parsedOut = new Date(checkOut);
        if (Number.isNaN(parsedOut.getTime())) {
          throw new AppError(
            400,
            'INVALID_CHECK_OUT',
            'Invalid check-out timestamp.',
            'Enter a valid date and time for check-out.'
          );
        }
        record.checkOut = parsedOut;
      }
    }

    if (record.checkOut) {
      if (record.checkOut < record.checkIn) {
        throw new AppError(
          400,
          'CHECK_OUT_BEFORE_CHECK_IN',
          'Check-out time cannot be earlier than check-in time.',
          'Adjust the check-in or check-out timestamp.'
        );
      }
      const split = calculateDurationSplit(record.checkIn, record.checkOut, {
        standardWorkHours: settings.standardWorkHours || 12,
        allowExtraHours: true,
      });
      record.totalMinutes = split.totalMinutes;
      record.regularMinutes = split.regularMinutes;
      record.extraMinutes = split.extraMinutes;
      record.regularHours = split.regularHours;
      record.extraHours = split.extraHours;
      record.status = 'checked_out';
      if (split.extraMinutes > 0) {
        if (record.extraHoursStatus === 'none') {
          record.extraHoursStatus = 'pending';
          record.approvedExtraHours = null;
        }
      } else {
        record.extraHoursStatus = 'none';
        record.approvedExtraHours = 0;
      }
    }

    if (arrivalStatus === 'on_time' || arrivalStatus === 'late') {
      record.arrivalStatus = arrivalStatus;
    }

    if (needsReview !== undefined) {
      record.needsReview = Boolean(needsReview);
    } else {
      // Editing an auto-closed flagged record resolves review by default
      record.needsReview = false;
    }

    if (notes !== undefined) {
      record.notes = String(notes);
    }

    const staffDoc =
      (await Staff.findById(record.staff)) ||
      (await Staff.findOne({ staffId: record.staffId }));
    const fallbackMonthly = staffDoc ? Number(staffDoc.totalSalary || 0) : 0;
    const fallbackRate = staffDoc ? Number(staffDoc.salaryPerMinute || 0) : 0;
    record.monthlyTotalSalary = resolveSnapshotMonthlySalary(
      fallbackMonthly,
      record.monthlyTotalSalary
    );
    record.salaryPerMinute = resolveSnapshotRate(
      fallbackRate,
      record.salaryPerMinute
    );
    const salaryCalc = calculateAttendanceSalary(record, {
      fallbackMonthlySalary: fallbackMonthly,
      fallbackSalaryPerMinute: fallbackRate,
      standardWorkHours: settings.standardWorkHours || 12,
    });
    record.payableMinutes = salaryCalc.payableMinutes;
    record.totalSalary = salaryCalc.totalSalary;

    await record.save();

    const newSnapshot = {
      date: record.date,
      checkIn: record.checkIn,
      checkOut: record.checkOut,
      arrivalStatus: record.arrivalStatus,
      status: record.status,
      needsReview: record.needsReview,
      regularHours: record.regularHours,
      extraHours: record.extraHours,
      approvedExtraHours: record.approvedExtraHours,
      extraHoursStatus: record.extraHoursStatus,
      payableMinutes: record.payableMinutes,
      totalSalary: record.totalSalary,
      notes: record.notes,
    };

    await recordAudit({
      admin: req.admin.username,
      action: 'ATTENDANCE_EDITED',
      targetType: 'attendance',
      targetId: String(record._id),
      oldValue: oldSnapshot,
      newValue: newSnapshot,
      reason: cleanReason,
    });

    const { records: enriched } = await enrichAttendanceRecordsWithSalary([
      record,
    ]);

    res.json({
      success: true,
      attendance: enriched[0],
      serverTime: now(),
    });
  })
);

// Phase 8 Admin: Extra Hours — approve, reject, or adjust
router.patch(
  '/attendance/:id/extra-hours',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { decision, adjustedHours, reason = '' } = req.body || {};
    const record = await Attendance.findById(req.params.id);
    if (!record) {
      throw new AppError(
        404,
        'ATTENDANCE_NOT_FOUND',
        'Attendance record not found.',
        'Refresh the attendance list and try again.'
      );
    }

    const oldState = {
      extraHours: record.extraHours,
      approvedExtraHours: record.approvedExtraHours,
      extraHoursStatus: record.extraHoursStatus,
    };

    if (decision === 'approve') {
      record.extraHoursStatus = 'approved';
      record.approvedExtraHours = record.extraHours;
    } else if (decision === 'reject') {
      record.extraHoursStatus = 'rejected';
      record.approvedExtraHours = 0;
    } else if (decision === 'adjust') {
      const cleanReason = String(reason || '').trim();
      if (!cleanReason) {
        throw new AppError(
          400,
          'REASON_REQUIRED',
          'A reason is required when adjusting extra hours.',
          'Explain why the extra hours amount was adjusted.'
        );
      }
      const parsed = Number(adjustedHours);
      if (Number.isNaN(parsed) || parsed < 0 || parsed > 24) {
        throw new AppError(
          400,
          'INVALID_ADJUSTED_HOURS',
          'Adjusted extra hours must be a number between 0 and 24.',
          'Enter a valid non-negative number of hours.'
        );
      }
      record.extraHoursStatus = 'adjusted';
      record.approvedExtraHours = Number(parsed.toFixed(2));
    } else {
      throw new AppError(
        400,
        'INVALID_DECISION',
        'Decision must be "approve", "reject", or "adjust".',
        'Choose Approve, Reject, or Adjust.'
      );
    }

    const [staffDoc, settings] = await Promise.all([
      Staff.findById(record.staff).then(
        (doc) => doc || Staff.findOne({ staffId: record.staffId })
      ),
      getSettings(),
    ]);
    const fallbackMonthly = staffDoc ? Number(staffDoc.totalSalary || 0) : 0;
    const fallbackRate = staffDoc ? Number(staffDoc.salaryPerMinute || 0) : 0;
    record.monthlyTotalSalary = resolveSnapshotMonthlySalary(
      fallbackMonthly,
      record.monthlyTotalSalary
    );
    record.salaryPerMinute = resolveSnapshotRate(
      fallbackRate,
      record.salaryPerMinute
    );
    const salaryCalc = calculateAttendanceSalary(record, {
      fallbackMonthlySalary: fallbackMonthly,
      fallbackSalaryPerMinute: fallbackRate,
      standardWorkHours: settings.standardWorkHours || 12,
    });
    record.payableMinutes = salaryCalc.payableMinutes;
    record.totalSalary = salaryCalc.totalSalary;

    await record.save();

    await recordAudit({
      admin: req.admin.username,
      action: 'EXTRA_HOURS_UPDATED',
      targetType: 'attendance',
      targetId: String(record._id),
      oldValue: oldState,
      newValue: {
        staffId: record.staffId,
        extraHours: record.extraHours,
        approvedExtraHours: record.approvedExtraHours,
        extraHoursStatus: record.extraHoursStatus,
        payableMinutes: record.payableMinutes,
        totalSalary: record.totalSalary,
      },
      reason:
        String(reason || '').trim() || `Extra hours ${decision}d by admin`,
    });

    const { records: enriched } = await enrichAttendanceRecordsWithSalary(
      [record],
      settings
    );

    res.json({
      success: true,
      attendance: enriched[0],
      serverTime: now(),
    });
  })
);

// Record / Update Advance Payment on an Attendance Session
router.patch(
  '/attendance/:id/advance-pay',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { advancePaid, note = '', notes = '', reason = '' } = req.body || {};
    const nextAdvance = parseAdvanceAmount(advancePaid);

    const record = await Attendance.findById(req.params.id);
    if (!record) {
      throw new AppError(
        404,
        'ATTENDANCE_NOT_FOUND',
        'Attendance record not found.',
        'Refresh the attendance list and try again.'
      );
    }

    const oldAdvance = Number(record.advancePaid || 0);
    record.advancePaid = nextAdvance;
    record.advanceNote = String(note || notes || '').trim();
    record.advanceUpdatedAt = now();
    await record.save();

    const settings = await getSettings();
    const { records: enriched } = await enrichAttendanceRecordsWithSalary(
      [record],
      settings
    );
    const enrichedRecord = enriched[0];

    await recordAudit({
      admin: req.admin.username,
      action: 'ADVANCE_PAY_UPDATED',
      targetType: 'attendance',
      targetId: String(record._id),
      oldValue: { advancePaid: oldAdvance },
      newValue: {
        staffId: record.staffId,
        advancePaid: enrichedRecord.advancePaid,
        totalSalary: enrichedRecord.totalSalary,
        advanceStatus: enrichedRecord.advanceStatus,
        extraAdvancePaid: enrichedRecord.extraAdvancePaid,
      },
      reason:
        String(reason || note || notes || '').trim() ||
        `Advance payment set to ${enrichedRecord.advancePaid}`,
    });

    res.json({
      success: true,
      attendance: enrichedRecord,
      serverTime: now(),
    });
  })
);

// Phase 8 Reports Preview (Detailed + Summary from current filters)
router.get(
  '/reports/preview',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const filter = buildAttendanceFilter(req.query);
    const rawRecords = await Attendance.find(filter).sort({
      date: -1,
      checkIn: -1,
    });
    const { records } = await enrichAttendanceRecordsWithSalary(rawRecords);

    const byStaff = new Map();
    for (const r of records) {
      if (!byStaff.has(r.staffId)) {
        byStaff.set(r.staffId, {
          staffId: r.staffId,
          staffName: r.staffName,
          joiningDate: r.joiningDate || '',
          monthlySalary: Number(r.monthlySalary || 0),
          salaryPerMinute: Number(r.salaryPerMinute || 0),
          weeklyPayDate: r.weeklyPayDate || '',
          monthlyPayDate: r.monthlyPayDate || '',
          totalSessions: 0,
          completedSessions: 0,
          lateCount: 0,
          autoClosedCount: 0,
          needsReviewCount: 0,
          regularMinutes: 0,
          rawExtraHours: 0,
          approvedExtraHours: 0,
          totalPayableMinutes: 0,
          totalSalary: 0,
          totalAdvancePaid: 0,
          totalExtraAdvancePaid: 0,
        });
      }
      const agg = byStaff.get(r.staffId);
      if (!agg.monthlySalary && Number(r.monthlySalary || 0) > 0) {
        agg.monthlySalary = Number(r.monthlySalary);
      }
      if (!agg.salaryPerMinute && Number(r.salaryPerMinute || 0) > 0) {
        agg.salaryPerMinute = Number(r.salaryPerMinute);
      }
      if (!agg.joiningDate && r.joiningDate) agg.joiningDate = r.joiningDate;
      if (!agg.weeklyPayDate && r.weeklyPayDate) agg.weeklyPayDate = r.weeklyPayDate;
      if (!agg.monthlyPayDate && r.monthlyPayDate) agg.monthlyPayDate = r.monthlyPayDate;
      agg.totalSessions += 1;
      if (r.status === 'checked_out') agg.completedSessions += 1;
      if (r.arrivalStatus === 'late') agg.lateCount += 1;
      if (r.status === 'auto_closed') agg.autoClosedCount += 1;
      if (r.needsReview) agg.needsReviewCount += 1;
      agg.regularMinutes += Number(r.regularMinutes || 0);
      agg.rawExtraHours += Number(r.extraHours || 0);
      if (
        (r.extraHoursStatus === 'approved' || r.extraHoursStatus === 'adjusted') &&
        r.approvedExtraHours !== null &&
        r.approvedExtraHours !== undefined
      ) {
        agg.approvedExtraHours += Number(r.approvedExtraHours || 0);
      }
      agg.totalPayableMinutes += Number(r.payableMinutes || 0);
      agg.totalSalary += Number(r.totalSalary || 0);
      agg.totalAdvancePaid += Number(r.advancePaid || 0);
      agg.totalExtraAdvancePaid += Number(r.extraAdvancePaid || 0);
    }

    const summary = Array.from(byStaff.values())
      .sort((a, b) => a.staffId.localeCompare(b.staffId))
      .map((s) => ({
        ...s,
        totalRegularHours: Number((s.regularMinutes / 60).toFixed(2)),
        totalRawExtraHours: Number(s.rawExtraHours.toFixed(2)),
        totalApprovedExtraHours: Number(s.approvedExtraHours.toFixed(2)),
        totalSalary: Number(s.totalSalary.toFixed(2)),
        totalAdvancePaid: Number(s.totalAdvancePaid.toFixed(2)),
        totalExtraAdvancePaid: Number(s.totalExtraAdvancePaid.toFixed(2)),
      }));

    res.json({
      success: true,
      detailedCount: records.length,
      summaryCount: summary.length,
      detailed: records,
      summary,
      serverTime: now(),
    });
  })
);

// Phase 8 CSV Download: detailed or summary, built by server from current filters, and logged
router.get(
  '/reports/export-csv',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const type = req.query.type === 'summary' ? 'summary' : 'detailed';
    const filter = buildAttendanceFilter(req.query);
    const settings = await getSettings();
    const rawRecords = await Attendance.find(filter).sort({
      date: -1,
      checkIn: -1,
    });
    const { records } = await enrichAttendanceRecordsWithSalary(rawRecords);

    const csvContent =
      type === 'summary'
        ? buildSummaryAttendanceCsv(records)
        : buildDetailedAttendanceCsv(records, settings.timezone);

    await recordAudit({
      admin: req.admin.username,
      action: 'CSV_EXPORT',
      targetType: 'report',
      targetId: type,
      oldValue: null,
      newValue: {
        reportType: type,
        filters: filter,
        recordCount: records.length,
      },
      reason: `Downloaded ${type} attendance CSV report`,
    });

    const stamp = formatDateKey(now(), settings.timezone);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="attendance-${type}-${stamp}.csv"`
    );
    res.status(200).send(csvContent);
  })
);

// Settings Read & Update
router.get(
  '/settings',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const settings = await getSettings();
    res.json({
      success: true,
      settings,
      serverTime: now(),
    });
  })
);

router.put(
  '/settings',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { reason = '', ...updates } = req.body || {};
    const settings = await updateSettings(updates, {
      adminUsername: req.admin.username,
      reason,
    });
    res.json({
      success: true,
      settings,
      serverTime: now(),
    });
  })
);

// Manual trigger for Nightly Auto-Close & Token Cleanup
router.post(
  '/maintenance/nightly-close',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await runNightlyMaintenance({
      triggeredBy: req.admin.username,
      cutoffBefore: req.body && req.body.cutoffBefore ? req.body.cutoffBefore : null,
    });
    res.json({
      success: true,
      ...result,
    });
  })
);

// Phase 8 Audit Log (Read-Only, Immutable)
router.get(
  '/audit-log',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const query = {};
    if (req.query.action) {
      query.action = String(req.query.action).trim();
    }
    if (req.query.admin) {
      query.admin = String(req.query.admin).trim();
    }
    if (req.query.from || req.query.to) {
      query.time = {};
      if (req.query.from) query.time.$gte = new Date(String(req.query.from));
      if (req.query.to) {
        const end = new Date(String(req.query.to));
        if (String(req.query.to).length === 10) {
          end.setUTCHours(23, 59, 59, 999);
        }
        query.time.$lte = end;
      }
    }
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    const logs = await AuditLog.find(query).sort({ time: -1 }).limit(limit);
    res.json({
      success: true,
      count: logs.length,
      logs,
      serverTime: now(),
    });
  })
);

// Block any attempt to mutate or delete audit log entries over HTTP
router.use('/audit-log', (req, _res, next) => {
  if (req.method !== 'GET') {
    return next(
      new AppError(
        403,
        'AUDIT_LOG_IMMUTABLE',
        'Audit log records are permanent and cannot be modified or deleted.',
        'Audit logs are strictly read-only.'
      )
    );
  }
  return next();
});

module.exports = router;
