const mongoose = require('mongoose');
const { env } = require('../config/env');

const settingsSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      default: 'global',
      unique: true,
    },
    qrTokenTtlSeconds: {
      type: Number,
      default: 30,
      min: 15,
      max: 600,
    },
    scanPassTtlSeconds: {
      type: Number,
      default: 180,
      min: 60,
      max: 900,
    },
    staffSessionHours: {
      type: Number,
      default: 12,
      min: 1,
      max: 24,
    },
    requireFirstLoginPasswordChange: {
      type: Boolean,
      default: true,
    },
    minPasswordLength: {
      type: Number,
      default: 8,
      min: 6,
      max: 64,
    },
    maxFailedAttempts: {
      type: Number,
      default: 5,
      min: 3,
      max: 20,
    },
    lockoutDurationMinutes: {
      type: Number,
      default: 15,
      min: 1,
      max: 1440,
    },
    shiftStartTime: {
      type: String,
      default: '09:00',
    },
    gracePeriodMinutes: {
      type: Number,
      default: 0,
      min: 0,
      max: 120,
    },
    standardWorkHours: {
      type: Number,
      default: 12,
      min: 1,
      max: 16,
    },
    timezone: {
      type: String,
      default: env.TIMEZONE || 'Asia/Kolkata',
    },
  },
  {
    collection: 'settings',
    timestamps: true,
  }
);

module.exports =
  mongoose.models.Settings || mongoose.model('Settings', settingsSchema);
