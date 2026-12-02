const mongoose = require('mongoose');

const staffSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    phone: {
      type: String,
      default: '',
      trim: true,
    },
    totalSalary: {
      type: Number,
      default: 0,
      min: 0,
    },
    salaryPerMinute: {
      type: Number,
      default: 0,
      min: 0,
    },
    joiningDate: {
      type: String,
      default: null,
      trim: true,
    },
    staffId: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active',
      index: true,
    },
    mustChangePassword: {
      type: Boolean,
      default: true,
    },
    failedAttempts: {
      type: Number,
      default: 0,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    sessionVersion: {
      type: Number,
      default: 1,
    },
    hasCheckedInBefore: {
      type: Boolean,
      default: false,
    },
    passwordChangedAt: {
      type: Date,
      default: null,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    // Reserved for future WebAuthn / Passkey upgrade path
    passkeyCredentials: {
      type: Array,
      default: [],
    },
  },
  {
    collection: 'staff',
    timestamps: true,
  }
);

staffSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.passwordHash;
    delete ret.passkeyCredentials;
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.models.Staff || mongoose.model('Staff', staffSchema);
