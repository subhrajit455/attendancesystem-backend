const crypto = require('crypto');
const express = require('express');
const { asyncHandler } = require('../utils/errors');
const { getCookieOptions } = require('../utils/cookies');
const { now } = require('../utils/time');
const {
  extractDeviceAndPass,
  optionalStaffAuth,
  requireStaffAuth,
} = require('../middleware/authMiddleware');
const {
  redeemQrTokenForScanPass,
  verifyActiveScanPass,
} = require('../services/qrService');
const {
  loginStaffWithScanPass,
  changeFirstLoginPassword,
  getNextAttendanceActionForStaff,
} = require('../services/staffAuthService');
const {
  staffCheckIn,
  staffCheckOut,
} = require('../services/attendanceService');

const router = express.Router();

function setStaffSessionCookie(res, sessionToken, sessionExpiresAt) {
  const maxAgeMs = Math.max(
    1000,
    new Date(sessionExpiresAt).getTime() - now().getTime()
  );
  res.cookie(
    'staff_session',
    sessionToken,
    getCookieOptions({ httpOnly: true, maxAge: maxAgeMs })
  );
}

// Phase 3.2 / Phase 4.2 / Phase 5.1: Redeem single-use QR token for a 3-min scan pass
router.post(
  '/qr/redeem',
  optionalStaffAuth,
  asyncHandler(async (req, res) => {
    const token = req.body && req.body.token;
    const extracted = extractDeviceAndPass(req);
    const deviceId = extracted.deviceId || crypto.randomBytes(16).toString('hex');

    const { scanPass, serverTime, scanPassTtlSeconds } =
      await redeemQrTokenForScanPass({
        token,
        deviceId,
        authenticatedStaff: req.staff || null,
      });

    res.cookie(
      'attendance_device_id',
      deviceId,
      getCookieOptions({ httpOnly: false, maxAge: 365 * 24 * 3600 * 1000 })
    );

    if (req.staff) {
      const { nextAction, openSession } =
        await getNextAttendanceActionForStaff(req.staff._id);
      return res.json({
        success: true,
        deviceId,
        scanPass: {
          passId: scanPass.passId,
          expiresAt: scanPass.expiresAt,
          ttlSeconds: scanPassTtlSeconds,
        },
        authenticated: true,
        mustChangePassword: false,
        staff: req.staff.toJSON(),
        nextAction,
        openSession,
        serverTime,
      });
    }

    return res.json({
      success: true,
      deviceId,
      scanPass: {
        passId: scanPass.passId,
        expiresAt: scanPass.expiresAt,
        ttlSeconds: scanPassTtlSeconds,
      },
      authenticated: false,
      mustChangePassword: false,
      staff: null,
      nextAction: 'LOGIN',
      openSession: null,
      serverTime,
    });
  })
);

// Inspect current session + active scan pass (e.g. if user reloads within 3-min pass)
router.get(
  '/session',
  optionalStaffAuth,
  asyncHandler(async (req, res) => {
    const { deviceId, passId } = extractDeviceAndPass(req);
    let activePass = null;
    if (passId && deviceId) {
      try {
        activePass = await verifyActiveScanPass({
          passId,
          deviceId,
          staffId: req.staff ? req.staff._id : null,
        });
      } catch {
        activePass = null;
      }
    }

    if (req.staff) {
      const { nextAction, openSession } =
        await getNextAttendanceActionForStaff(req.staff._id);
      return res.json({
        success: true,
        authenticated: true,
        staff: req.staff.toJSON(),
        nextAction,
        openSession,
        scanPassValid: Boolean(activePass),
        scanPassExpiresAt: activePass ? activePass.expiresAt : null,
        serverTime: now(),
      });
    }

    return res.json({
      success: true,
      authenticated: false,
      staff: null,
      nextAction: 'LOGIN',
      openSession: null,
      scanPassValid: Boolean(activePass),
      scanPassExpiresAt: activePass ? activePass.expiresAt : null,
      serverTime: now(),
    });
  })
);

// Phase 3.4-5 / Phase 4.3: Staff login with Staff ID + password + active scan pass
router.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const { staffId, password } = req.body || {};
    const { deviceId, passId } = extractDeviceAndPass(req);

    const result = await loginStaffWithScanPass({
      staffId,
      password,
      passId,
      deviceId,
    });

    if (!result.mustChangePassword && result.sessionToken) {
      setStaffSessionCookie(res, result.sessionToken, result.sessionExpiresAt);
    }

    return res.json({
      success: true,
      ...result,
    });
  })
);

// Phase 3.6-7: Mandatory first-login (or post-reset) password change
router.post(
  '/auth/change-password',
  asyncHandler(async (req, res) => {
    const { passwordChangeToken, newPassword, confirmPassword } = req.body || {};
    const { deviceId, passId } = extractDeviceAndPass(req);

    const result = await changeFirstLoginPassword({
      passwordChangeToken,
      newPassword,
      confirmPassword,
      passId,
      deviceId,
    });

    setStaffSessionCookie(res, result.sessionToken, result.sessionExpiresAt);

    return res.json({
      success: true,
      ...result,
    });
  })
);

// Switch account / sign out on shared or borrowed phone
router.post(
  '/auth/logout',
  asyncHandler(async (_req, res) => {
    res.clearCookie('staff_session', getCookieOptions({ httpOnly: true }));
    res.json({
      success: true,
      serverTime: now(),
    });
  })
);

// Phase 3.8-10 / Phase 4.5-7: Staff Check-In (server clock ONLY)
router.post(
  '/attendance/check-in',
  requireStaffAuth,
  asyncHandler(async (req, res) => {
    const { deviceId, passId } = extractDeviceAndPass(req);
    const result = await staffCheckIn({
      staff: req.staff,
      settings: req.settings,
      passId,
      deviceId,
    });

    res.status(201).json({
      success: true,
      ...result,
    });
  })
);

// Phase 5.3-6: Staff Check-Out (server clock ONLY)
router.post(
  '/attendance/check-out',
  requireStaffAuth,
  asyncHandler(async (req, res) => {
    const { deviceId, passId } = extractDeviceAndPass(req);
    const result = await staffCheckOut({
      staff: req.staff,
      settings: req.settings,
      passId,
      deviceId,
    });

    res.json({
      success: true,
      ...result,
    });
  })
);

module.exports = router;
