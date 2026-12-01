const mongoose = require('mongoose');
const { AppError } = require('../utils/errors');

const auditLogSchema = new mongoose.Schema(
  {
    time: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
      index: true,
    },
    admin: {
      type: String,
      required: true,
      immutable: true,
      index: true,
    },
    action: {
      type: String,
      required: true,
      immutable: true,
      index: true,
    },
    targetType: {
      type: String,
      default: '',
      immutable: true,
    },
    targetId: {
      type: String,
      default: '',
      immutable: true,
    },
    oldValue: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      immutable: true,
    },
    newValue: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
      immutable: true,
    },
    reason: {
      type: String,
      default: '',
      immutable: true,
    },
  },
  {
    collection: 'audit_log',
    versionKey: false,
  }
);

function rejectMutation() {
  throw new AppError(
    403,
    'AUDIT_LOG_IMMUTABLE',
    'Audit log records are permanent and cannot be changed or deleted.',
    'Create a new corrective action with a reason instead.'
  );
}

auditLogSchema.pre('save', function preSave() {
  if (!this.isNew) {
    rejectMutation();
  }
});

const blockedOps = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
];

for (const op of blockedOps) {
  auditLogSchema.pre(op, function blockOp() {
    rejectMutation();
  });
}

module.exports =
  mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
