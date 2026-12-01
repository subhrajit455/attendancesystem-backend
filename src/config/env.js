const path = require('path');
const dotenv = require('dotenv');

// Load workspace-specific backend/.env first so it takes precedence over root .env,
// while preserving any explicit environment variables passed via CLI/process.
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const rawStaffUrl =
  process.env.STAFF_APP_URL ||
  process.env.PUBLIC_APP_URL ||
  'http://localhost:5173';

const rawAdminUrl = process.env.ADMIN_APP_URL || 'http://localhost:5174';

const staffAppUrl = rawStaffUrl.replace(/\/+$/, '');
const adminAppUrl = rawAdminUrl.replace(/\/+$/, '');

const configuredCors = (
  process.env.CORS_ORIGINS ||
  'http://localhost:5173,http://localhost:5174,http://localhost:5000'
)
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const corsSet = new Set([
  ...configuredCors,
  staffAppUrl,
  adminAppUrl,
]);

const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: Number(process.env.PORT || 5000),
  MONGODB_URI:
    process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/attendance_system',
  ALLOW_MEMORY_DB_FALLBACK:
    process.env.ALLOW_MEMORY_DB_FALLBACK !== 'false',
  JWT_ADMIN_SECRET:
    process.env.JWT_ADMIN_SECRET ||
    'attendance-admin-jwt-secret-change-in-production-2026!',
  JWT_STAFF_SECRET:
    process.env.JWT_STAFF_SECRET ||
    'attendance-staff-jwt-secret-change-in-production-2026!',
  BCRYPT_SALT_ROUNDS: Number(process.env.BCRYPT_SALT_ROUNDS || 10),
  STAFF_APP_URL: staffAppUrl,
  ADMIN_APP_URL: adminAppUrl,
  PUBLIC_APP_URL: staffAppUrl, // Backward-compatible alias for QR target URL
  HAS_EXPLICIT_STAFF_APP_URL: Boolean(
    process.env.STAFF_APP_URL || process.env.PUBLIC_APP_URL
  ),
  CORS_ORIGINS: Array.from(corsSet),
  DEFAULT_ADMIN_USERNAME: process.env.DEFAULT_ADMIN_USERNAME || 'admin',
  DEFAULT_ADMIN_PASSWORD: process.env.DEFAULT_ADMIN_PASSWORD || 'Admin@123456',
  DEFAULT_ADMIN_NAME:
    process.env.DEFAULT_ADMIN_NAME || 'Entrance Administrator',
  NIGHTLY_CRON_SCHEDULE: process.env.NIGHTLY_CRON_SCHEDULE || '59 23 * * *',
  TIMEZONE: process.env.TIMEZONE || 'Asia/Kolkata',
};

module.exports = { env };
