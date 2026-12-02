const crypto = require('crypto');
const QrToken = require('../models/QrToken');
const ScanPass = require('../models/ScanPass');
const { getSettings } = require('./settingsService');
const { now } = require('../utils/time');
const { AppError } = require('../utils/errors');
const { generateQrSvgAndDataUrl } = require('../utils/qrSvg');
const { env } = require('../config/env');

function parseHttpOrigin(candidate) {
  if (!candidate || typeof candidate !== 'string') return null;
  try {
    const parsed = new URL(candidate.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed;
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

function isLoopbackHost(hostname) {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '0.0.0.0'
  );
}

function resolveStaffScanBaseUrl({ staffOrigin, adminOrigin, baseUrl } = {}) {
  const explicitStaff = parseHttpOrigin(staffOrigin || baseUrl);
  if (explicitStaff) {
    return `${explicitStaff.protocol}//${explicitStaff.host}`;
  }

  const configuredStaff =
    parseHttpOrigin(env.STAFF_APP_URL) || new URL('http://localhost:5173');

  const parsedAdmin = parseHttpOrigin(adminOrigin);
  if (parsedAdmin) {
    const adminPort =
      parsedAdmin.port || (parsedAdmin.protocol === 'https:' ? '443' : '80');

    // Single-server production mode when Admin UI is served on backend PORT without an explicit external STAFF_APP_URL
    if (
      env.NODE_ENV === 'production' &&
      !env.HAS_EXPLICIT_STAFF_APP_URL &&
      adminPort === String(env.PORT)
    ) {
      return `${parsedAdmin.protocol}//${parsedAdmin.host}`;
    }

    // LAN Wi-Fi convenience: if STAFF_APP_URL is localhost:5173 and Admin opened the
    // Admin Frontend over a LAN IP (e.g. http://192.168.1.50:5174), map QR scanUrl
    // to that same LAN IP on the Staff Frontend's port (http://192.168.1.50:5173).
    if (
      isLoopbackHost(configuredStaff.hostname) &&
      !isLoopbackHost(parsedAdmin.hostname)
    ) {
      const staffPortPart = configuredStaff.port
        ? `:${configuredStaff.port}`
        : '';
      return `${configuredStaff.protocol}//${parsedAdmin.hostname}${staffPortPart}`;
    }
  }

  return `${configuredStaff.protocol}//${configuredStaff.host}`;
}

async function getOrCreateDisplayQrToken({
  staffOrigin,
  adminOrigin,
  baseUrl,
  forceRotate = false,
} = {}) {
  const currentNow = now();
  const settings = await getSettings();
  const ttlSeconds = settings.qrTokenTtlSeconds || 60;

  let qrDoc = null;
  if (!forceRotate) {
    // Reuse current active token only if unused and has >1.5s remaining
    const minExpiry = new Date(currentNow.getTime() + 1500);
    qrDoc = await QrToken.findOne({
      used: false,
      expiresAt: { $gt: minExpiry },
    }).sort({ createdAt: -1 });
  }

  if (!qrDoc) {
    const token = crypto.randomBytes(24).toString('hex');
    const expiresAt = new Date(currentNow.getTime() + ttlSeconds * 1000);
    qrDoc = await QrToken.create({
      token,
      createdAt: currentNow,
      expiresAt,
      used: false,
    });
  }

  const cleanOrigin = resolveStaffScanBaseUrl({
    staffOrigin,
    adminOrigin,
    baseUrl,
  });
  const scanUrl = `${cleanOrigin}/scan?t=${encodeURIComponent(qrDoc.token)}`;
  const { svg, dataUrl } = await generateQrSvgAndDataUrl(scanUrl, {
    margin: 4,
    pixelSize: 320,
  });

  return {
    token: qrDoc.token,
    scanUrl,
    qrSvg: svg,
    qrDataUrl: dataUrl,
    createdAt: qrDoc.createdAt,
    expiresAt: qrDoc.expiresAt,
    serverTime: currentNow,
    ttlSeconds,
  };
}

async function redeemQrTokenForScanPass({
  token,
  deviceId,
  authenticatedStaff = null,
}) {
  if (!token || !String(token).trim()) {
    throw new AppError(
      400,
      'QR_MISSING',
      'Missing QR token. Please scan the code again.',
      'Open your phone camera and scan the QR code on the entrance screen.'
    );
  }
  if (!deviceId || !String(deviceId).trim()) {
    throw new AppError(
      400,
      'DEVICE_ID_MISSING',
      'Browser session identifier missing. Please refresh and scan again.',
      'Ensure browser storage is enabled and scan the entrance QR code again.'
    );
  }

  const cleanToken = String(token).trim();
  const cleanDeviceId = String(deviceId).trim();
  const currentNow = now();
  const settings = await getSettings();

  // Single atomic MongoDB operation guarantees strictly one phone wins
  const redeemed = await QrToken.findOneAndUpdate(
    {
      token: cleanToken,
      used: false,
      expiresAt: { $gt: currentNow },
    },
    {
      $set: {
        used: true,
        usedAt: currentNow,
        usedByDevice: cleanDeviceId,
        usedByStaff: authenticatedStaff ? authenticatedStaff._id : null,
      },
    },
    { new: true }
  );

  if (!redeemed) {
    const existing = await QrToken.findOne({ token: cleanToken });
    if (!existing) {
      throw new AppError(
        400,
        'QR_INVALID',
        'Invalid QR code. Please scan the new code on the entrance screen.',
        'Point your camera at the live QR display at the entrance.'
      );
    }
    if (existing.used) {
      throw new AppError(
        409,
        'QR_ALREADY_USED',
        'This QR code has already been used. Please scan the new code on the screen.',
        'Wait a moment for the entrance screen to refresh and scan the new QR code.'
      );
    }
    throw new AppError(
      410,
      'QR_EXPIRED',
      'This QR code has expired. Please scan the new code on the screen.',
      'Look at the entrance screen and scan the newly refreshed QR code.'
    );
  }

  const passId = crypto.randomBytes(24).toString('hex');
  const passExpiresAt = new Date(
    currentNow.getTime() + (settings.scanPassTtlSeconds || 180) * 1000
  );

  const scanPass = await ScanPass.create({
    passId,
    qrToken: redeemed._id,
    deviceId: cleanDeviceId,
    staff: authenticatedStaff ? authenticatedStaff._id : null,
    issuedAt: currentNow,
    expiresAt: passExpiresAt,
    consumedAt: null,
    consumedAction: null,
  });

  return {
    scanPass,
    serverTime: currentNow,
    scanPassTtlSeconds: settings.scanPassTtlSeconds || 180,
  };
}

async function verifyActiveScanPass({ passId, deviceId, staffId = null }) {
  const currentNow = now();

  if (!passId || !String(passId).trim()) {
    throw new AppError(
      401,
      'SCAN_PASS_MISSING',
      'Please scan the code again.',
      'Walk to the entrance screen and scan the current QR code with your phone camera.'
    );
  }

  const pass = await ScanPass.findOne({ passId: String(passId).trim() });

  if (
    !pass ||
    pass.deviceId !== String(deviceId || '').trim() ||
    pass.consumedAt !== null ||
    pass.expiresAt <= currentNow
  ) {
    throw new AppError(
      401,
      'SCAN_PASS_EXPIRED',
      'Please scan the code again.',
      'Your entrance scan pass has expired or was already used. Scan the new QR code on the entrance screen.'
    );
  }

  if (staffId && pass.staff && String(pass.staff) !== String(staffId)) {
    throw new AppError(
      403,
      'SCAN_PASS_MISMATCH',
      'Please scan the code again.',
      'This scan pass is bound to another login. Scan a fresh QR code on the entrance screen.'
    );
  }

  return pass;
}

async function consumeScanPassAtomically({ passId, deviceId, staffId, action }) {
  const currentNow = now();
  const query = {
    passId: String(passId || '').trim(),
    deviceId: String(deviceId || '').trim(),
    consumedAt: null,
    expiresAt: { $gt: currentNow },
    $or: [{ staff: null }, { staff: staffId }],
  };

  const consumed = await ScanPass.findOneAndUpdate(
    query,
    {
      $set: {
        consumedAt: currentNow,
        consumedAction: action,
        staff: staffId,
      },
    },
    { new: true }
  );

  if (!consumed) {
    throw new AppError(
      401,
      'SCAN_PASS_EXPIRED',
      'Please scan the code again.',
      'Your entrance scan pass expired or was already used. Scan the current QR code on the entrance screen.'
    );
  }

  return consumed;
}

module.exports = {
  resolveStaffScanBaseUrl,
  getOrCreateDisplayQrToken,
  redeemQrTokenForScanPass,
  verifyActiveScanPass,
  consumeScanPassAtomically,
};
