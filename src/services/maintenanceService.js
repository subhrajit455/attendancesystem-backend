const Attendance = require('../models/Attendance');
const Staff = require('../models/Staff');
const QrToken = require('../models/QrToken');
const ScanPass = require('../models/ScanPass');
const { getSettings } = require('./settingsService');
const { recordAudit } = require('./auditService');
const { now, calculateDurationSplit } = require('../utils/time');
const {
  resolveSnapshotMonthlySalary,
  resolveSnapshotRate,
  calculateAttendanceSalary,
} = require('../utils/salary');

/**
 * Phase 8 Nightly Automatic Maintenance:
 * 1. Finds all open sessions that were never checked out, closes them,
 *    marks them "auto-closed, needs review", and NEVER counts extra time on them.
 * 2. Cleans up old/expired QR tokens and expired scan passes.
 */
async function runNightlyMaintenance({
  triggeredBy = 'SYSTEM_CRON',
  cutoffBefore = null,
} = {}) {
  const currentNow = now();
  const settings = await getSettings();

  const openQuery = { checkOut: null };
  if (cutoffBefore) {
    openQuery.checkIn = { $lte: new Date(cutoffBefore) };
  }

  const openSessions = await Attendance.find(openQuery);
  const openStaffIds = Array.from(
    new Set(openSessions.map((s) => s.staffId).filter(Boolean))
  );
  const staffDocs =
    openStaffIds.length > 0
      ? await Staff.find({ staffId: { $in: openStaffIds } })
      : [];
  const staffByStaffId = new Map(staffDocs.map((s) => [s.staffId, s]));
  let autoClosedCount = 0;

  for (const session of openSessions) {
    const oldSnapshot = {
      status: session.status,
      checkIn: session.checkIn,
      checkOut: session.checkOut,
      needsReview: session.needsReview,
    };

    // Never count extra time on auto-closed forgotten check-outs
    const closeTime = currentNow > session.checkIn ? currentNow : session.checkIn;
    const split = calculateDurationSplit(session.checkIn, closeTime, {
      standardWorkHours: settings.standardWorkHours || 12,
      allowExtraHours: false,
    });
    const staffDoc = staffByStaffId.get(session.staffId) || null;
    const fallbackMonthly = staffDoc ? Number(staffDoc.totalSalary || 0) : 0;
    const fallbackRate = staffDoc ? Number(staffDoc.salaryPerMinute || 0) : 0;
    const snapshotMonthly = resolveSnapshotMonthlySalary(
      fallbackMonthly,
      session.monthlyTotalSalary
    );
    const snapshotRate = resolveSnapshotRate(
      fallbackRate,
      session.salaryPerMinute
    );
    const salaryCalc = calculateAttendanceSalary(
      {
        date: session.date,
        checkIn: session.checkIn,
        checkOut: closeTime,
        status: 'auto_closed',
        totalMinutes: split.totalMinutes,
        regularMinutes: split.regularMinutes,
        extraMinutes: 0,
        extraHoursStatus: 'none',
        approvedExtraHours: 0,
        monthlyTotalSalary: snapshotMonthly,
        salaryPerMinute: snapshotRate,
      },
      {
        fallbackMonthlySalary: fallbackMonthly,
        fallbackSalaryPerMinute: fallbackRate,
        standardWorkHours: settings.standardWorkHours || 12,
      }
    );

    session.checkOut = closeTime;
    session.status = 'auto_closed';
    session.needsReview = true;
    session.totalMinutes = split.totalMinutes;
    session.regularMinutes = split.regularMinutes;
    session.extraMinutes = 0;
    session.regularHours = split.regularHours;
    session.extraHours = 0;
    session.approvedExtraHours = 0;
    session.extraHoursStatus = 'none';
    session.monthlyTotalSalary = snapshotMonthly;
    session.salaryPerMinute = snapshotRate;
    session.payableMinutes = salaryCalc.payableMinutes;
    session.totalSalary = salaryCalc.totalSalary;
    session.notes = session.notes
      ? `${session.notes} | Auto-closed overnight, needs review`
      : 'Auto-closed, needs review';

    await session.save();
    autoClosedCount += 1;

    await recordAudit({
      admin: triggeredBy,
      action: 'AUTO_CLOSE_ATTENDANCE',
      targetType: 'attendance',
      targetId: String(session._id),
      oldValue: oldSnapshot,
      newValue: {
        staffId: session.staffId,
        checkOut: session.checkOut,
        status: 'auto_closed',
        needsReview: true,
        regularHours: session.regularHours,
        extraHours: 0,
      },
      reason: 'Auto-closed by nightly job (session never checked out)',
    });
  }

  // Clean up expired or already-used QR tokens and expired scan passes
  const [deletedQrResult, deletedPassResult] = await Promise.all([
    QrToken.deleteMany({
      $or: [{ expiresAt: { $lte: currentNow } }, { used: true }],
    }),
    ScanPass.deleteMany({
      expiresAt: { $lte: currentNow },
    }),
  ]);

  return {
    ranAt: currentNow,
    autoClosedCount,
    deletedQrTokens: deletedQrResult.deletedCount || 0,
    deletedScanPasses: deletedPassResult.deletedCount || 0,
  };
}

module.exports = {
  runNightlyMaintenance,
};
