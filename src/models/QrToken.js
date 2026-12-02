const mongoose = require('mongoose');

const qrTokenSchema = new mongoose.Schema(
  {
    token: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    createdAt: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    used: {
      type: Boolean,
      default: false,
      index: true,
    },
    usedAt: {
      type: Date,
      default: null,
    },
    usedByDevice: {
      type: String,
      default: null,
    },
    usedByStaff: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      default: null,
    },
  },
  {
    collection: 'qr_tokens',
    versionKey: false,
  }
);

module.exports = mongoose.models.QrToken || mongoose.model('QrToken', qrTokenSchema);
