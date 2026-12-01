const Settings = require('../models/Settings');
const { recordAudit } = require('./auditService');
const { AppError } = require('../utils/errors');

async function getSettings() {
  const doc = await Settings.findOneAndUpdate(
    { key: 'global' },
    { $setOnInsert: { key: 'global' } },
    { upsert: true, new: true }
  );
  return doc;
}

async function updateSettings(updates, { adminUsername, reason = '' }) {
  const existing = await getSettings();
  const oldSnapshot = existing.toObject();
  delete oldSnapshot._id;
  delete oldSnapshot.__v;

  const allowedFields = [
    'qrTokenTtlSeconds',
    'scanPassTtlSeconds',
    'staffSessionHours',
    'requireFirstLoginPasswordChange',
    'minPasswordLength',
    'maxFailedAttempts',
    'lockoutDurationMinutes',
    'shiftStartTime',
    'gracePeriodMinutes',
    'standardWorkHours',
    'timezone',
  ];

  for (const field of allowedFields) {
    if (updates[field] !== undefined) {
      if (field === 'shiftStartTime') {
        if (!/^\d{2}:\d{2}$/.test(String(updates[field]).trim())) {
          throw new AppError(
            400,
            'INVALID_SHIFT_TIME',
            'Shift start time must be in HH:MM 24-hour format (e.g. 09:00).',
            'Enter a valid shift start time between 00:00 and 23:59.'
          );
        }
        existing[field] = String(updates[field]).trim();
      } else if (field === 'timezone') {
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: String(updates[field]).trim() });
        } catch {
          throw new AppError(
            400,
            'INVALID_TIMEZONE',
            `Invalid IANA timezone "${updates[field]}".`,
            'Use a valid timezone identifier such as Asia/Kolkata or UTC.'
          );
        }
        existing[field] = String(updates[field]).trim();
      } else if (field === 'requireFirstLoginPasswordChange') {
        existing[field] = Boolean(updates[field]);
      } else {
        const num = Number(updates[field]);
        if (Number.isNaN(num)) {
          throw new AppError(
            400,
            'INVALID_SETTING_VALUE',
            `Invalid numeric value for ${field}.`,
            'Check the entered setting values and try again.'
          );
        }
        existing[field] = num;
      }
    }
  }

  await existing.save();

  const newSnapshot = existing.toObject();
  delete newSnapshot._id;
  delete newSnapshot.__v;

  await recordAudit({
    admin: adminUsername,
    action: 'SETTINGS_UPDATED',
    targetType: 'settings',
    targetId: 'global',
    oldValue: oldSnapshot,
    newValue: newSnapshot,
    reason: reason || 'System policy configuration updated',
  });

  return existing;
}

module.exports = {
  getSettings,
  updateSettings,
};
