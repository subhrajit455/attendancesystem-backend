const Admin = require('../models/Admin');
const { env } = require('../config/env');
const { AppError, asyncHandler } = require('../utils/errors');
const {
  verifyJwtWithServerClock,
  resolveValidStaffSession,
  requireValidStaffFromToken,
} = require('../services/staffAuthService');

function extractBearerOrCookie(req, cookieName) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.cookies && req.cookies[cookieName]) {
    return req.cookies[cookieName];
  }
  return null;
}

function extractDeviceAndPass(req) {
  const deviceId =
    req.headers['x-device-id'] ||
    (req.body && req.body.deviceId) ||
    (req.query && req.query.deviceId) ||
    (req.cookies && req.cookies.attendance_device_id) ||
    '';

  const passId =
    req.headers['x-scan-pass'] ||
    (req.body && req.body.passId) ||
    (req.query && req.query.passId) ||
    '';

  return {
    deviceId: String(deviceId).trim(),
    passId: String(passId).trim(),
  };
}

const requireAdmin = asyncHandler(async (req, _res, next) => {
  const token = extractBearerOrCookie(req, 'admin_session');
  if (!token) {
    throw new AppError(
      401,
      'ADMIN_AUTH_REQUIRED',
      'Administrator authentication is required.',
      'Please sign in to the Admin Panel.'
    );
  }

  let decoded;
  try {
    decoded = verifyJwtWithServerClock(token, env.JWT_ADMIN_SECRET);
  } catch {
    throw new AppError(
      401,
      'ADMIN_SESSION_EXPIRED',
      'Admin session has expired. Please sign in again.',
      'Log in again with your administrator credentials.'
    );
  }

  if (decoded.purpose !== 'admin_session') {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Invalid administrator token.',
      'Sign in through the Admin Panel login page.'
    );
  }

  const admin = await Admin.findById(decoded.sub);
  if (!admin) {
    throw new AppError(
      401,
      'ADMIN_NOT_FOUND',
      'Administrator account not found.',
      'Sign in again with a valid administrator account.'
    );
  }

  req.admin = admin;
  next();
});

const optionalStaffAuth = asyncHandler(async (req, _res, next) => {
  const token = extractBearerOrCookie(req, 'staff_session');
  req.staff = await resolveValidStaffSession(token);
  next();
});

const requireStaffAuth = asyncHandler(async (req, _res, next) => {
  const token = extractBearerOrCookie(req, 'staff_session');
  const { staff, settings } = await requireValidStaffFromToken(token);
  req.staff = staff;
  req.settings = settings;
  next();
});

module.exports = {
  extractBearerOrCookie,
  extractDeviceAndPass,
  requireAdmin,
  optionalStaffAuth,
  requireStaffAuth,
};
