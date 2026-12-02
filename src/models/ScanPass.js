const mongoose = require('mongoose');

const scanPassSchema = new mongoose.Schema(
  {
    passId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    qrToken: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'QrToken',
      default: null,
    },
    deviceId: {
      type: String,
      required: true,
      index: true,
    },
    staff: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
    issuedAt: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    consumedAction: {
      type: String,
      enum: ['check_in', 'check_out', null],
      default: null,
    },
  },
  {
    collection: 'scan_passes',
    versionKey: false,
  }
);

module.exports = mongoose.models.ScanPass || mongoose.model('ScanPass', scanPassSchema);
