const AuditLog = require('../models/AuditLog');
const { now } = require('../utils/time');

async function recordAudit({
  admin,
  action,
  targetType = '',
  targetId = '',
  oldValue = null,
  newValue = null,
  reason = '',
}) {
  return AuditLog.create({
    time: now(),
    admin: String(admin || 'SYSTEM'),
    action: String(action),
    targetType: String(targetType || ''),
    targetId: String(targetId || ''),
    oldValue,
    newValue,
    reason: String(reason || ''),
  });
}

module.exports = { recordAudit };
