const Attendance = require('../models/Attendance');
const QrToken = require('../models/QrToken');
const ScanPass = require('../models/ScanPass');
const { getSettings } = require('./settingsService');
const { recordAudit } = require('./auditService');
const { now, calculateDurationSplit } = require('../utils/time');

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
      standardWorkHours: settings.standardWorkHours || 8,
      allowExtraHours: false,
    });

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
