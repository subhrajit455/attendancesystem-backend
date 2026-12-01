const jwt = require('jsonwebtoken');
const Staff = require('../models/Staff');
const Attendance = require('../models/Attendance');
const { env } = require('../config/env');
const { now } = require('../utils/time');
const { AppError } = require('../utils/errors');
const {
  verifyPassword,
  hashPassword,
  validateNewPasswordPolicy,
} = require('../utils/password');
const { getSettings } = require('./settingsService');
const { verifyActiveScanPass } = require('./qrService');

function signJwtWithServerClock(payload, secret, ttlSeconds) {
  const iat = Math.floor(now().getTime() / 1000);
  const exp = iat + Math.max(1, Math.floor(ttlSeconds));
  const token = jwt.sign({ ...payload, iat, exp }, secret);
  return { token, expiresAt: new Date(exp * 1000) };
}

function verifyJwtWithServerClock(token, secret) {
  const clockTimestamp = Math.floor(now().getTime() / 1000);
  return jwt.verify(token, secret, { clockTimestamp });
}

function assertStaffEligible(staff, settings, { allowPasswordChangePending = false } = {}) {
  const currentNow = now();

  if (!staff) {
    throw new AppError(
      401,
      'STAFF_NOT_FOUND',
      'Staff account not found.',
      'Check your Staff ID or contact the entrance administrator.'
    );
  }

  if (staff.status !== 'active') {
    throw new AppError(
      403,
      'ACCOUNT_INACTIVE',
      'Your account is inactive and login is refused.',
      'Please contact HR or the administrator for assistance.'
    );
  }

  if (staff.lockedUntil && staff.lockedUntil > currentNow) {
    const minsLeft = Math.max(
      1,
      Math.ceil((staff.lockedUntil.getTime() - currentNow.getTime()) / 60000)
    );
    throw new AppError(
      423,
      'ACCOUNT_LOCKED',
      `Your account is locked due to repeated wrong password attempts.`,
      `Please wait ${minsLeft} minute${minsLeft === 1 ? '' : 's'} or ask the admin to unlock your account.`,
      { lockedUntil: staff.lockedUntil }
    );
  }

  const mustChange = Boolean(
    staff.mustChangePassword && settings.requireFirstLoginPasswordChange
  );
  if (!allowPasswordChangePending && mustChange) {
    throw new AppError(
      403,
      'PASSWORD_CHANGE_REQUIRED',
      'You must set a new password before checking in or out.',
      'Complete the password change form on screen to continue.'
    );
  }
}

async function resolveValidStaffSession(sessionToken) {
  if (!sessionToken) return null;
  try {
    const decoded = verifyJwtWithServerClock(sessionToken, env.JWT_STAFF_SECRET);
    if (decoded.purpose !== 'staff_session') return null;

    const [staff, settings] = await Promise.all([
      Staff.findById(decoded.sub),
      getSettings(),
    ]);
    if (!staff) return null;
    if (staff.sessionVersion !== decoded.sessionVersion) return null;

    // Validate account is still active, unlocked, and does not require password change
    assertStaffEligible(staff, settings, { allowPasswordChangePending: false });
    return staff;
  } catch {
    return null;
  }
}

async function requireValidStaffFromToken(sessionToken) {
  if (!sessionToken) {
    throw new AppError(
      401,
      'AUTH_REQUIRED',
      'Your login session has expired. Please sign in with your Staff ID and password.',
      'Enter your Staff ID and password to continue.'
    );
  }

  let decoded;
  try {
    decoded = verifyJwtWithServerClock(sessionToken, env.JWT_STAFF_SECRET);
  } catch {
    throw new AppError(
      401,
      'SESSION_EXPIRED',
      'Your login session has expired. Please sign in again.',
      'Enter your Staff ID and password to continue.'
    );
  }

  if (decoded.purpose !== 'staff_session') {
    throw new AppError(
      401,
      'INVALID_SESSION',
      'Invalid login session. Please sign in again.',
      'Enter your Staff ID and password to continue.'
    );
  }

  const [staff, settings] = await Promise.all([
    Staff.findById(decoded.sub),
    getSettings(),
  ]);

  if (!staff || staff.sessionVersion !== decoded.sessionVersion) {
    throw new AppError(
      401,
      'SESSION_REVOKED',
      'Your login session is no longer valid. Please sign in again.',
      'Enter your Staff ID and current password.'
    );
  }

  assertStaffEligible(staff, settings, { allowPasswordChangePending: false });
  return { staff, settings };
}

async function getNextAttendanceActionForStaff(staffObjectId) {
  const openSession = await Attendance.findOne({
    staff: staffObjectId,
    checkOut: null,
  });
  return {
    nextAction: openSession ? 'CHECK_OUT' : 'CHECK_IN',
    openSession,
  };
}

async function loginStaffWithScanPass({ staffId, password, passId, deviceId }) {
  // Phase 6 check #2: Scan pass must be valid on login
  const scanPass = await verifyActiveScanPass({ passId, deviceId });
  const settings = await getSettings();
  const currentNow = now();

  const normalizedId = String(staffId || '')
    .trim()
    .toUpperCase();
  if (!normalizedId || !password) {
    throw new AppError(
      400,
      'MISSING_CREDENTIALS',
      'Please enter both your Staff ID and password.',
      'Fill in your Staff ID (for example S-014) and your password.'
    );
  }

  const staff = await Staff.findOne({ staffId: normalizedId });
  if (!staff) {
    throw new AppError(
      401,
      'INVALID_CREDENTIALS',
      'Incorrect Staff ID or password.',
      'Double-check your Staff ID and password, or ask the admin for assistance.'
    );
  }

  if (staff.status !== 'active') {
    throw new AppError(
      403,
      'ACCOUNT_INACTIVE',
      'Your account is inactive and cannot sign in.',
      'Please speak with the administrator or HR desk.'
    );
  }

  if (staff.lockedUntil && staff.lockedUntil > currentNow) {
    const minsLeft = Math.max(
      1,
      Math.ceil((staff.lockedUntil.getTime() - currentNow.getTime()) / 60000)
    );
    throw new AppError(
      423,
      'ACCOUNT_LOCKED',
      `Account locked due to repeated wrong password attempts.`,
      `Wait ${minsLeft} minute${minsLeft === 1 ? '' : 's'} before trying again, or ask the admin to unlock your account.`,
      { lockedUntil: staff.lockedUntil }
    );
  }

  // Clear expired historical lockout window before counting fresh attempts
  if (staff.lockedUntil && staff.lockedUntil <= currentNow) {
    staff.failedAttempts = 0;
    staff.lockedUntil = null;
  }

  const isPasswordValid = await verifyPassword(password, staff.passwordHash);
  if (!isPasswordValid) {
    staff.failedAttempts = (staff.failedAttempts || 0) + 1;
    const maxAttempts = settings.maxFailedAttempts || 5;
    const lockMins = settings.lockoutDurationMinutes || 15;

    if (staff.failedAttempts >= maxAttempts) {
      staff.lockedUntil = new Date(currentNow.getTime() + lockMins * 60 * 1000);
      await staff.save();
      throw new AppError(
        423,
        'ACCOUNT_LOCKED',
        `Account locked for ${lockMins} minutes after ${maxAttempts} wrong password attempts.`,
        `Wait ${lockMins} minutes and try again, or ask the admin to unlock your account.`,
        { lockedUntil: staff.lockedUntil }
      );
    }

    await staff.save();
    const remaining = maxAttempts - staff.failedAttempts;
    throw new AppError(
      401,
      'INVALID_CREDENTIALS',
      'Incorrect Staff ID or password.',
      `Please try again carefully (${remaining} attempt${remaining === 1 ? '' : 's'} left before ${lockMins}-minute lock).`
    );
  }

  // Successful credential check
  staff.failedAttempts = 0;
  staff.lockedUntil = null;
  staff.lastLoginAt = currentNow;
  await staff.save();

  // Bind the active scan pass to this authenticated staff member
  scanPass.staff = staff._id;
  await scanPass.save();

  const mustChange = Boolean(
    staff.mustChangePassword && settings.requireFirstLoginPasswordChange
  );

  if (mustChange) {
    const { token: passwordChangeToken, expiresAt } = signJwtWithServerClock(
      {
        sub: String(staff._id),
        staffId: staff.staffId,
        sessionVersion: staff.sessionVersion,
        purpose: 'password_change',
      },
      env.JWT_STAFF_SECRET,
      600
    );

    return {
      mustChangePassword: true,
      passwordChangeToken,
      passwordChangeExpiresAt: expiresAt,
      minPasswordLength: settings.minPasswordLength || 8,
      staff: staff.toJSON(),
      serverTime: currentNow,
    };
  }

  const sessionTtlSeconds = (settings.staffSessionHours || 12) * 3600;
  const { token: sessionToken, expiresAt: sessionExpiresAt } =
    signJwtWithServerClock(
      {
        sub: String(staff._id),
        staffId: staff.staffId,
        sessionVersion: staff.sessionVersion,
        purpose: 'staff_session',
      },
      env.JWT_STAFF_SECRET,
      sessionTtlSeconds
    );

  const { nextAction, openSession } = await getNextAttendanceActionForStaff(
    staff._id
  );

  return {
    mustChangePassword: false,
    sessionToken,
    sessionExpiresAt,
    staff: staff.toJSON(),
    nextAction,
    openSession,
    serverTime: currentNow,
  };
}

async function changeFirstLoginPassword({
  passwordChangeToken,
  newPassword,
  confirmPassword,
  passId,
  deviceId,
}) {
  // Scan pass must still be valid
  const scanPass = await verifyActiveScanPass({ passId, deviceId });
  const settings = await getSettings();
  const currentNow = now();

  if (!passwordChangeToken) {
    throw new AppError(
      401,
      'PASSWORD_TOKEN_MISSING',
      'Password change session missing. Please sign in again.',
      'Enter your Staff ID and temporary password again.'
    );
  }

  let decoded;
  try {
    decoded = verifyJwtWithServerClock(passwordChangeToken, env.JWT_STAFF_SECRET);
  } catch {
    throw new AppError(
      401,
      'PASSWORD_TOKEN_EXPIRED',
      'Password change step timed out. Please sign in again.',
      'Re-enter your Staff ID and temporary password.'
    );
  }

  if (decoded.purpose !== 'password_change') {
    throw new AppError(
      401,
      'INVALID_TOKEN_PURPOSE',
      'Invalid password change session.',
      'Sign in again with your Staff ID and temporary password.'
    );
  }

  const staff = await Staff.findById(decoded.sub);
  assertStaffEligible(staff, settings, { allowPasswordChangePending: true });

  if (staff.sessionVersion !== decoded.sessionVersion) {
    throw new AppError(
      401,
      'SESSION_SUPERSEDED',
      'Your password state changed. Please sign in again.',
      'Ask the admin if your password was recently reset.'
    );
  }

  if (confirmPassword !== undefined && newPassword !== confirmPassword) {
    throw new AppError(
      400,
      'PASSWORD_MISMATCH',
      'New password and confirmation do not match.',
      'Type the exact same new password in both fields.'
    );
  }

  validateNewPasswordPolicy(newPassword, settings.minPasswordLength || 8);

  const isSameAsCurrent = await verifyPassword(newPassword, staff.passwordHash);
  if (isSameAsCurrent) {
    throw new AppError(
      400,
      'PASSWORD_SAME_AS_OLD',
      'New password cannot be the same as your temporary password.',
      'Choose a brand-new secret password that is different from the temporary one.'
    );
  }

  staff.passwordHash = await hashPassword(newPassword);
  staff.mustChangePassword = false;
  staff.passwordChangedAt = currentNow;
  staff.sessionVersion += 1;
  await staff.save();

  scanPass.staff = staff._id;
  await scanPass.save();

  const sessionTtlSeconds = (settings.staffSessionHours || 12) * 3600;
  const { token: sessionToken, expiresAt: sessionExpiresAt } =
    signJwtWithServerClock(
      {
        sub: String(staff._id),
        staffId: staff.staffId,
        sessionVersion: staff.sessionVersion,
        purpose: 'staff_session',
      },
      env.JWT_STAFF_SECRET,
      sessionTtlSeconds
    );

  const { nextAction, openSession } = await getNextAttendanceActionForStaff(
    staff._id
  );

  return {
    mustChangePassword: false,
    sessionToken,
    sessionExpiresAt,
    staff: staff.toJSON(),
    nextAction,
    openSession,
    serverTime: currentNow,
  };
}

module.exports = {
  signJwtWithServerClock,
  verifyJwtWithServerClock,
  assertStaffEligible,
  resolveValidStaffSession,
  requireValidStaffFromToken,
  getNextAttendanceActionForStaff,
  loginStaffWithScanPass,
  changeFirstLoginPassword,
};
