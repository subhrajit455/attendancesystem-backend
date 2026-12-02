const mongoose = require('mongoose');

const attendanceSchema = new mongoose.Schema(
  {
    staff: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Staff',
      required: true,
      index: true,
    },
    staffId: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    staffName: {
      type: String,
      required: true,
      trim: true,
    },
    date: {
      type: String,
      required: true,
      index: true,
    },
    checkIn: {
      type: Date,
      required: true,
    },
    checkOut: {
      type: Date,
      default: null,
    },
    totalMinutes: {
      type: Number,
      default: 0,
    },
    regularMinutes: {
      type: Number,
      default: 0,
    },
    extraMinutes: {
      type: Number,
      default: 0,
    },
    regularHours: {
      type: Number,
      default: 0,
    },
    extraHours: {
      type: Number,
      default: 0,
    },
    salaryPerMinute: {
      type: Number,
      default: null,
      min: 0,
    },
    payableMinutes: {
      type: Number,
      default: 0,
    },
    totalSalary: {
      type: Number,
      default: 0,
    },
    approvedExtraHours: {
      type: Number,
      default: null,
    },
    extraHoursStatus: {
      type: String,
      enum: ['none', 'pending', 'approved', 'rejected', 'adjusted'],
      default: 'none',
      index: true,
    },
    arrivalStatus: {
      type: String,
      enum: ['on_time', 'late'],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['checked_in', 'checked_out', 'auto_closed'],
      default: 'checked_in',
      index: true,
    },
    needsReview: {
      type: Boolean,
      default: false,
      index: true,
    },
    source: {
      type: String,
      enum: ['qr_scan', 'desk_entry', 'manual_admin'],
      required: true,
      index: true,
    },
    notes: {
      type: String,
      default: '',
    },
  },
  {
    collection: 'attendance',
    timestamps: true,
  }
);

// Strictly enforce ONE open session (checkOut === null) per staff member at the DB engine level
attendanceSchema.index(
  { staff: 1 },
  {
    unique: true,
    partialFilterExpression: { checkOut: null },
    name: 'uniq_open_session_per_staff',
  }
);

module.exports =
  mongoose.models.Attendance || mongoose.model('Attendance', attendanceSchema);
